#!/usr/bin/env node
/**
 * workers/alipay-store-api 商店核心后端隔离自测
 * ---------------------------------------------------------------------------
 * 零外部依赖、零真实网络请求：
 *   - 用 node:sqlite 内存库模拟 Cloudflare D1，并直接执行 migrations/0001_store_core.sql；
 *   - 用 MemoryKV 模拟 Cloudflare KV；
 *   - 覆盖：人工接单全流程（核款/履约/售后/审计/幂等）、库存不足待补发、
 *     代充凭证与实际交付分离、年卡跨设备恢复/到期/退款撤权/会员价服务端校验、
 *     隔离 demo 完整在线交易（重复/并发回调、旧查单镜像、退款）、
 *     生产仅人工接单负测（禁用 demo/未确认在线单品/旧接口不产生假到账）、
 *     管理端分页/筛选/鉴权、新契约错误格式（无外层包装）。
 *
 * 运行：node workers/alipay-store-api/tests/store-core-test.mjs
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

import worker, { getPaymentMode } from '../src/index.ts';
import { buildNotifySignContent, signRsa2 } from '../src/alipay.ts';

/* -------------------------------------------------------------------------- */
/* 测试基础设施                                                                */
/* -------------------------------------------------------------------------- */

let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    failed += 1;
    failures.push({ name, error });
    console.error(`  FAIL  ${name}`);
    console.error(`        ${error && error.stack ? error.stack.split('\n').slice(0, 5).join('\n        ') : error}`);
  }
}

function section(title) {
  console.log(`\n== ${title} ==`);
}

const appKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const alipayKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const APP_PRIVATE_KEY = appKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const ALIPAY_PRIVATE_KEY = alipayKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const ALIPAY_PUBLIC_KEY = alipayKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const MIGRATION_SQL = readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith('.sql'))
  .sort()
  .map((name) => readFileSync(new URL(name, MIGRATIONS_DIR), 'utf8'))
  .join('\n');

function normalizeBindValue(value) {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

class SqliteStatement {
  constructor(d1, sql, params = []) {
    this.d1 = d1;
    this.sql = sql;
    this.params = params;
  }

  bind(...params) {
    return new SqliteStatement(this.d1, this.sql, params);
  }

  async first(colName) {
    const stmt = this.d1.db.prepare(this.sql);
    const row = stmt.get(...this.params.map(normalizeBindValue));
    if (!row) return null;
    if (colName !== undefined) return row[colName] ?? null;
    return { ...row };
  }

  async all() {
    const stmt = this.d1.db.prepare(this.sql);
    const rows = stmt.all(...this.params.map(normalizeBindValue));
    return { results: rows.map((row) => ({ ...row })), success: true };
  }

  async run() {
    const stmt = this.d1.db.prepare(this.sql);
    const info = stmt.run(...this.params.map(normalizeBindValue));
    return {
      success: true,
      meta: { changes: Number(info.changes ?? 0), last_row_id: Number(info.lastInsertRowid ?? 0) },
    };
  }
}

/** 极简 D1 适配器：只实现 queue/store.ts 用到的 prepare/bind/first/all/run/batch/exec */
class SqliteD1 {
  constructor() {
    this.db = new DatabaseSync(':memory:');
    this.db.exec(MIGRATION_SQL);
    this.batchCount = 0;
  }

  prepare(sql) {
    return new SqliteStatement(this, sql);
  }

  async exec(sql) {
    this.db.exec(sql);
  }

  async batch(statements) {
    this.batchCount += 1;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const results = [];
      for (const statement of statements) {
        results.push(await statement.run());
      }
      this.db.exec('COMMIT');
      return results;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw error;
    }
  }

  /** 测试直接查询辅助 */
  rows(sql, ...params) {
    const stmt = this.db.prepare(sql);
    return stmt.all(...params.map(normalizeBindValue)).map((row) => ({ ...row }));
  }

  row(sql, ...params) {
    return this.rows(sql, ...params)[0] ?? null;
  }
}

class MemoryKV {
  constructor() {
    this.store = new Map();
  }

  async get(key) {
    const entry = this.store.get(key);
    return entry ? entry.value : null;
  }

  async put(key, value, options) {
    const expiresAt = options && options.expirationTtl ? Date.now() + options.expirationTtl * 1000 : undefined;
    this.store.set(key, { value: String(value), expiresAt });
  }

  async delete(key) {
    this.store.delete(key);
  }

  async list(options = {}) {
    const prefix = options.prefix || '';
    const limit = options.limit || 1000;
    const all = [...this.store.keys()].filter((key) => key.startsWith(prefix)).sort();
    const start = options.cursor ? Number(options.cursor) : 0;
    const slice = all.slice(start, start + limit);
    const next = start + slice.length;
    return {
      keys: slice.map((name) => ({ name })),
      list_complete: next >= all.length,
      cursor: next < all.length ? String(next) : undefined,
    };
  }
}

const ADMIN_TOKEN = 'store-core-admin-token';
const BASE = 'https://api.example.com';
const adminHeaders = (token = ADMIN_TOKEN) => ({ Authorization: `Bearer ${token}` });

function makeBaseEnv(overrides = {}) {
  return {
    STORE_KV: new MemoryKV(),
    STORE_DB: new SqliteD1(),
    ALIPAY_APP_ID: '2021000000000001',
    ALIPAY_PRIVATE_KEY: APP_PRIVATE_KEY,
    ALIPAY_PUBLIC_KEY: ALIPAY_PUBLIC_KEY,
    ADMIN_TOKEN,
    ALIPAY_ENV: 'sandbox',
    ALLOWED_ORIGINS: 'https://shop.example.com,http://localhost:4321',
    ORDER_TTL_SECONDS: '900',
    RESTOCK_THRESHOLD: '2',
    ...overrides,
  };
}

function makeStoreEnv(overrides = {}) {
  return makeBaseEnv(overrides);
}

function makeDemoStoreEnv(overrides = {}) {
  return makeBaseEnv({
    ALIPAY_APP_ID: '',
    ALIPAY_PRIVATE_KEY: '',
    ALIPAY_PUBLIC_KEY: '',
    ALIPAY_ENV: '',
    ...overrides,
  });
}

async function call(env, method, path, options = {}) {
  const { body, rawBody, headers = {}, origin } = options;
  const init = { method, headers: { ...headers } };
  if (origin) init.headers.Origin = origin;
  if (rawBody !== undefined) {
    init.body = rawBody;
  } else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const request = new Request(`${BASE}${path}`, init);
  const response = await worker.fetch(request, env);
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, headers: response.headers, text, json };
}

function assertNewError(res, status, code) {
  assert.equal(res.status, status, `期望 ${status}，实际 ${res.status}：${res.text}`);
  assert.equal(res.json && res.json.ok, undefined, `新契约错误不应有 ok 包装：${res.text}`);
  assert.equal(typeof res.json.error, 'string');
  assert.ok(res.json.error.length > 0);
  if (code) assert.equal(res.json.code, code, `期望错误码 ${code}，实际 ${res.json && res.json.code}`);
}

function assertLegacyError(res, status, code) {
  assert.equal(res.status, status, `期望 ${status}，实际 ${res.status}：${res.text}`);
  assert.equal(res.json && res.json.ok, false, `旧接口错误应带 ok:false：${res.text}`);
  assert.equal(typeof res.json.error, 'string');
  assert.ok(res.json.error.length > 0);
  if (code) assert.equal(res.json.code, code, `期望错误码 ${code}，实际 ${res.json && res.json.code}`);
}

async function importStock(env, skuId, codes) {
  const res = await call(env, 'POST', '/api/admin/stock/import', {
    headers: adminHeaders(),
    body: { skuId, codes },
  });
  assert.equal(res.status, 200, `导入库存失败：${res.text}`);
  return res.json;
}

async function kvStock(env, skuId) {
  const raw = await env.STORE_KV.get(`stock:${skuId}`);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function kvOrder(env, orderNo) {
  const raw = await env.STORE_KV.get(`order:${orderNo}`);
  return raw ? JSON.parse(raw) : null;
}

async function manualOrder(env, body) {
  return call(env, 'POST', '/api/store/manual', { body });
}

async function lookup(env, orderId, queryToken) {
  return call(env, 'POST', '/api/store/lookup', { body: { orderId, queryToken } });
}

async function adminFulfill(env, body, headers = adminHeaders()) {
  return call(env, 'POST', '/api/admin/fulfill', { headers, body });
}

/* -------------------------------------------------------------------------- */
/* 1. 人工接单：一件商品完整流程（核款 / 履约 / 售后 / 审计 / 幂等）             */
/* -------------------------------------------------------------------------- */

section('1. 人工接单完整流程（chatgpt-plus）+ 审计与幂等');

await test('manual：下单返回裸对象、服务端定价、requestId 幂等与冲突、lookup 鉴权', async () => {
  const env = makeStoreEnv();
  const res = await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, requestId: 'req-manual-001' });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, undefined);
  assert.deepEqual(Object.keys(res.json).sort(), [
    'amount',
    'amountCents',
    'bundleMembershipIncluded',
    'orderId',
    'pricingTier',
    'queryToken',
    'quotaFallbackReason',
    'status',
  ]);
  assert.match(res.json.orderId, /^SO[A-Z0-9]+$/);
  assert.equal(res.json.amount, 168);
  assert.equal(typeof res.json.amount, 'number');
  assert.equal(res.json.status, 'PENDING');
  assert.ok(res.json.queryToken.length >= 32);

  // 重复 requestId 同内容 → 返回同一订单
  const replay = await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, requestId: 'req-manual-001' });
  assert.equal(replay.status, 200);
  assert.equal(replay.json.orderId, res.json.orderId);
  assert.equal(replay.json.queryToken, res.json.queryToken);

  // 重复 requestId 不同内容 → 409
  const conflict = await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 2, requestId: 'req-manual-001' });
  assertNewError(conflict, 409, 'REQUEST_ID_CONFLICT');

  // 参数校验
  assertNewError(await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1 }), 400, 'MISSING_REQUEST_ID');
  assertNewError(await manualOrder(env, { skuId: 'pro-annual', quantity: 1, requestId: 'req-biz' }), 400, 'STORE_SKU_REQUIRED');
  assertNewError(await manualOrder(env, { skuId: 'no-such', quantity: 1, requestId: 'req-nosku' }), 404, 'SKU_NOT_FOUND');

  // lookup 鉴权与返回结构（未支付绝不出现卡密/凭证字段）
  assertNewError(await lookup(env, res.json.orderId, 'wrong-token'), 403, 'FORBIDDEN');
  assertNewError(await lookup(env, 'SO-NOT-EXIST', res.json.queryToken), 404, 'ORDER_NOT_FOUND');
  const view = await lookup(env, res.json.orderId, res.json.queryToken);
  assert.equal(view.status, 200, view.text);
  assert.equal(view.json.ok, undefined);
  assert.deepEqual(view.json, {
    orderId: res.json.orderId,
    skuId: 'chatgpt-plus',
    quantity: 1,
    amount: 168,
    status: 'PENDING',
    fulfillmentStatus: 'UNFULFILLED',
  });
  assert.equal(view.json.voucherCode, undefined);
  assert.equal(view.json.deliveryCode, undefined);
});

await test('未核款不发货：start/complete 拒绝；确认收款需管理员鉴权；核款后发凭证（待履约）', async () => {
  const env = makeStoreEnv();
  await importStock(env, 'chatgpt-plus', ['GPT-CLAIM-001', 'GPT-CLAIM-002']);
  const created = (await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, requestId: 'req-flow-001' })).json;
  const { orderId, queryToken } = created;

  // 未付款（PENDING）：禁止 start / complete / after_sale
  assertNewError(
    await adminFulfill(env, { orderId, action: 'start', note: '未付款不能开始', requestId: 'op-unpaid-start' }),
    409,
    'ORDER_NOT_PAID'
  );
  assertNewError(
    await adminFulfill(env, { orderId, action: 'complete', note: '未付款不能完成', requestId: 'op-unpaid-complete' }),
    409,
    'ORDER_NOT_PAID'
  );
  assertNewError(
    await adminFulfill(env, { orderId, action: 'after_sale', note: '未付款不能售后', requestId: 'op-unpaid-after' }),
    409,
    'ORDER_NOT_PAID'
  );

  // 管理员鉴权沿用 Bearer ADMIN_TOKEN
  const noAuth = await call(env, 'POST', '/api/admin/fulfill', {
    body: { orderId, action: 'confirm_paid', note: '', requestId: 'op-no-auth' },
  });
  assertNewError(noAuth, 401, 'UNAUTHORIZED');
  const wrongAuth = await adminFulfill(
    env,
    { orderId, action: 'confirm_paid', note: '', requestId: 'op-wrong-auth' },
    adminHeaders('bad-token')
  );
  assertNewError(wrongAuth, 401, 'UNAUTHORIZED');
  const noAdminEnv = makeStoreEnv({ ADMIN_TOKEN: '' });
  assertNewError(
    await adminFulfill(noAdminEnv, { orderId, action: 'confirm_paid', note: '', requestId: 'x' }, adminHeaders()),
    503,
    'ADMIN_NOT_CONFIGURED'
  );

  // 管理员核款：人工核账须保留备注、实收金额、渠道与流水，日志可追溯
  const confirm = await adminFulfill(env, {
    orderId,
    action: 'confirm_paid',
    note: '已核对微信转账截图 2026-12-17 10:30',
    receivedAmount: 168,
    channel: 'wechat',
    reference: 'REF-FLOW-001',
    requestId: 'op-confirm-001',
  });
  assert.equal(confirm.status, 200, confirm.text);
  assert.equal(confirm.json.ok, undefined);
  assert.equal(confirm.json.status, 'PAID');
  assert.equal(confirm.json.fulfillmentStatus, 'PENDING_FULFILLMENT');
  assert.equal(confirm.json.voucherCode, 'GPT-CLAIM-001');
  assert.equal(confirm.json.deliveryCode, undefined);
  assert.equal(confirm.json.deliveredAt, undefined);
  assert.equal(confirm.json.paymentConfirmedBy, 'admin');
  assert.equal(confirm.json.paymentConfirmedNote, '已核对微信转账截图 2026-12-17 10:30');
  assert.equal(confirm.json.paidAmount, 168);
  assert.equal(confirm.json.tradeNo, 'REF-FLOW-001');
  assert.equal(confirm.json.paymentChannel, 'wechat');
  assert.equal(confirm.json.paymentReference, 'REF-FLOW-001');
  assert.equal(confirm.json.idempotent, false);
  const confirmEvent = confirm.json.events.find((e) => e.action === 'confirm_paid');
  assert.ok(confirmEvent && confirmEvent.note.includes('微信转账截图') && confirmEvent.actor === 'admin');
  assert.equal(confirmEvent.detail.channel, 'wechat');
  assert.equal(confirmEvent.detail.reference, 'REF-FLOW-001');
  assert.equal(confirmEvent.detail.receivedAmountCents, 16800);
  assert.ok(confirm.json.events.some((e) => e.action === 'voucher_issued'));
  assert.equal(confirm.json.voucherCode.includes('GPT-CLAIM-002'), false);

  // 幂等重放：同一 requestId 不再发码、不新增事件（即使重放载荷不完整也按原回执返回）
  const eventsBefore = confirm.json.events.length;
  const confirmReplay = await adminFulfill(env, {
    orderId,
    action: 'confirm_paid',
    note: '重复点击',
    requestId: 'op-confirm-001',
  });
  assert.equal(confirmReplay.status, 200, confirmReplay.text);
  assert.equal(confirmReplay.json.idempotent, true);
  assert.equal(confirmReplay.json.fulfillmentStatus, 'PENDING_FULFILLMENT');
  assert.equal(confirmReplay.json.tradeNo, 'REF-FLOW-001');
  assert.equal(confirmReplay.json.events.length, eventsBefore);

  // 仅扣减 1 条库存
  assert.deepEqual(await kvStock(env, 'chatgpt-plus'), ['GPT-CLAIM-002']);
  assert.equal(env.STORE_DB.row(`SELECT COUNT(*) AS c FROM store_stock_codes WHERE sku_id='chatgpt-plus' AND status='ALLOCATED'`).c, 1);

  // 开始履约前先看 lookup
  const mid = await lookup(env, orderId, queryToken);
  assert.equal(mid.json.status, 'PAID');
  assert.equal(mid.json.fulfillmentStatus, 'PENDING_FULFILLMENT');
  assert.equal(mid.json.voucherCode, undefined);

  // start
  const start = await adminFulfill(env, { orderId, action: 'start', note: '已提交代充渠道', requestId: 'op-start-001' });
  assert.equal(start.status, 200, start.text);
  assert.equal(start.json.fulfillmentStatus, 'IN_PROGRESS');

  // 不同动作复用同一 requestId → 409
  assertNewError(
    await adminFulfill(env, { orderId, action: 'complete', note: '复用请求号', requestId: 'op-start-001' }),
    409,
    'REQUEST_ID_CONFLICT'
  );

  // complete：实际交付与代充凭证分离（voucherCode 保留，deliveryCode 不写入）
  const complete = await adminFulfill(env, {
    orderId,
    action: 'complete',
    note: '代充已到账，客户确认',
    requestId: 'op-complete-001',
  });
  assert.equal(complete.status, 200, complete.text);
  assert.equal(complete.json.fulfillmentStatus, 'COMPLETED');
  assert.equal(complete.json.voucherCode, 'GPT-CLAIM-001');
  assert.equal(complete.json.deliveryCode, undefined);
  assert.ok(complete.json.deliveredAt);
  assert.equal(complete.json.fulfillmentNote, '代充已到账，客户确认');
  const startEvent = complete.json.events.find((e) => e.action === 'start');
  assert.equal(startEvent.note, '已提交代充渠道');
  assert.equal(startEvent.requestId, 'op-start-001');
  const completeEvent = complete.json.events.find((e) => e.action === 'complete');
  assert.equal(completeEvent.note, '代充已到账，客户确认');

  // 已完成后再 complete（新 requestId）→ 409
  assertNewError(
    await adminFulfill(env, { orderId, action: 'complete', note: '重复完成', requestId: 'op-complete-002' }),
    409,
    'ALREADY_COMPLETED'
  );

  // after_sale 登记售后，保留审计与原凭证
  const after = await adminFulfill(env, {
    orderId,
    action: 'after_sale',
    note: '客户反馈账号需换绑，登记售后',
    requestId: 'op-after-001',
  });
  assert.equal(after.status, 200, after.text);
  assert.equal(after.json.status, 'PAID');
  assert.equal(after.json.fulfillmentStatus, 'AFTER_SALE');
  assert.equal(after.json.voucherCode, 'GPT-CLAIM-001');
  assert.ok(after.json.afterSaleAt);
  assert.ok(after.json.events.some((e) => e.action === 'after_sale' && e.note.includes('换绑')));

  // 售后后不可再 complete
  assertNewError(
    await adminFulfill(env, { orderId, action: 'complete', note: '售后后完成', requestId: 'op-complete-003' }),
    409,
    'INVALID_STATE'
  );

  const finalLookup = await lookup(env, orderId, queryToken);
  assert.deepEqual(finalLookup.json, {
    orderId,
    skuId: 'chatgpt-plus',
    quantity: 1,
    amount: 168,
    status: 'PAID',
    fulfillmentStatus: 'AFTER_SALE',
  });
});

await test('管理端 /api/admin/orders：orderId 查询、状态筛选、事件与备注可追溯、错误格式', async () => {
  const env = makeStoreEnv();
  await importStock(env, 'chatgpt-plus', ['GPT-LIST-001']);
  const created = (await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, requestId: 'req-list-001' })).json;
  await adminFulfill(env, {
    orderId: created.orderId,
    action: 'confirm_paid',
    note: '对账通过',
    receivedAmount: '168.00',
    channel: 'bank',
    reference: 'BANK-LIST-001',
    requestId: 'list-confirm',
  });

  const list = await call(env, 'POST', '/api/admin/orders', {
    headers: adminHeaders(),
    body: { orderId: created.orderId },
  });
  assert.equal(list.status, 200, list.text);
  assert.equal(list.json.ok, undefined);
  assert.equal(list.json.orders.length, 1);
  const view = list.json.orders[0];
  assert.equal(view.orderId, created.orderId);
  assert.equal(view.kind, 'manual');
  assert.equal(view.status, 'PAID');
  assert.equal(view.fulfillmentStatus, 'PENDING_FULFILLMENT');
  assert.equal(view.amount, 168);
  assert.equal(view.paymentConfirmedNote, '对账通过');
  assert.ok(Array.isArray(view.events) && view.events.length >= 3);
  assert.equal(view.queryToken, undefined);

  // status 筛选同时支持订单状态与履约状态
  const byFulfillment = await call(env, 'POST', '/api/admin/orders', {
    headers: adminHeaders(),
    body: { status: 'pending_fulfillment' },
  });
  assert.equal(byFulfillment.status, 200);
  assert.equal(byFulfillment.json.orders.length, 1);
  const byStatus = await call(env, 'POST', '/api/admin/orders', {
    headers: adminHeaders(),
    body: { status: 'PENDING' },
  });
  assert.equal(byStatus.status, 200);
  assert.equal(byStatus.json.orders.length, 0);

  // 不存在的 orderId 返回空数组而非报错
  const missing = await call(env, 'POST', '/api/admin/orders', {
    headers: adminHeaders(),
    body: { orderId: 'SO-NOT-FOUND-1' },
  });
  assert.equal(missing.status, 200);
  assert.deepEqual(missing.json.orders, []);

  // 校验与鉴权（新契约错误格式）
  assertNewError(await call(env, 'POST', '/api/admin/orders', { headers: adminHeaders(), body: { status: 'BOGUS' } }), 400, 'INVALID_STATUS');
  assertNewError(await call(env, 'POST', '/api/admin/orders', { headers: adminHeaders(), body: { cursor: '!!!' } }), 400, 'INVALID_CURSOR');
  assertNewError(await call(env, 'POST', '/api/admin/orders', { body: {} }), 401, 'UNAUTHORIZED');
  assertNewError(await call(env, 'GET', '/api/admin/orders'), 405, 'METHOD_NOT_ALLOWED');
  assertNewError(await call(env, 'GET', '/api/store/lookup'), 405, 'METHOD_NOT_ALLOWED');
});

/* -------------------------------------------------------------------------- */
/* 2. 库存不足待补发 / 凭证与交付分离 / 直发卡密                                 */
/* -------------------------------------------------------------------------- */

section('2. 库存不足 WAIT_RESTOCK、补发与直发卡密');

await test('人工订单无库存：核款后 WAIT_RESTOCK，start/complete 拒绝；补货后 start 重新分配成功，禁止跳过 start 直接完工', async () => {
  const env = makeStoreEnv();
  const created = (await manualOrder(env, { skuId: 'claude-pro', quantity: 1, requestId: 'req-restock-001' })).json;
  const confirm = await adminFulfill(env, {
    orderId: created.orderId,
    action: 'confirm_paid',
    note: '已确认收款',
    receivedAmount: 180,
    channel: 'alipay',
    reference: 'RESTOCK-PAY-001',
    requestId: 'restock-confirm',
  });
  assert.equal(confirm.status, 200, confirm.text);
  assert.equal(confirm.json.status, 'PAID');
  assert.equal(confirm.json.fulfillmentStatus, 'WAIT_RESTOCK');
  assert.equal(confirm.json.voucherCode, undefined);

  const view = await lookup(env, created.orderId, created.queryToken);
  assert.equal(view.json.status, 'PAID');
  assert.equal(view.json.fulfillmentStatus, 'WAIT_RESTOCK');

  assertNewError(
    await adminFulfill(env, { orderId: created.orderId, action: 'start', note: '', requestId: 'restock-start' }),
    409,
    'STOCK_NOT_READY'
  );
  assertNewError(
    await adminFulfill(env, { orderId: created.orderId, action: 'complete', note: '补发', requestId: 'restock-complete-short' }),
    409,
    'INVALID_STATE'
  );

  await importStock(env, 'claude-pro', ['CLAUDE-CODE-001']);
  // 补货后未 start 仍不能直接 complete，且不得因失败请求提前扣库存
  assertNewError(
    await adminFulfill(env, { orderId: created.orderId, action: 'complete', note: '跳过 start', requestId: 'restock-complete-skip' }),
    409,
    'INVALID_STATE'
  );
  assert.deepEqual(await kvStock(env, 'claude-pro'), ['CLAUDE-CODE-001']);
  assert.equal(
    env.STORE_DB.row(`SELECT COUNT(*) AS c FROM store_stock_codes WHERE sku_id='claude-pro' AND status='AVAILABLE'`).c,
    1
  );
  assert.equal(
    env.STORE_DB.row(`SELECT COUNT(*) AS c FROM store_stock_codes WHERE sku_id='claude-pro' AND status='ALLOCATED'`).c,
    0
  );

  // 补货后 start 重新分配成功并进入 IN_PROGRESS
  const start = await adminFulfill(env, {
    orderId: created.orderId,
    action: 'start',
    note: '补货后重新分派',
    requestId: 'restock-start-ok',
  });
  assert.equal(start.status, 200, start.text);
  assert.equal(start.json.fulfillmentStatus, 'IN_PROGRESS');
  assert.equal(start.json.voucherCode, 'CLAUDE-CODE-001');
  assert.ok(start.json.events.some((e) => e.action === 'voucher_issued'));

  // 重复 start（新 requestId）被拒且不重复扣库存
  assertNewError(
    await adminFulfill(env, { orderId: created.orderId, action: 'start', note: '重复分派', requestId: 'restock-start-dup' }),
    409,
    'INVALID_STATE'
  );
  const stockCountAfterStart = env.STORE_DB.row(`SELECT COUNT(*) AS c FROM store_stock_codes WHERE sku_id='claude-pro' AND status='ALLOCATED'`).c;
  assert.equal(stockCountAfterStart, 1);

  const complete = await adminFulfill(env, {
    orderId: created.orderId,
    action: 'complete',
    note: '补货后完成代充',
    requestId: 'restock-complete-ok',
  });
  assert.equal(complete.status, 200, complete.text);
  assert.equal(complete.json.fulfillmentStatus, 'COMPLETED');
  assert.equal(complete.json.voucherCode, 'CLAUDE-CODE-001');
  assert.equal(complete.json.deliveryCode, undefined);
  assert.ok(complete.json.deliveredAt);
  assert.equal(complete.json.fulfillmentNote, '补货后完成代充');
  assert.deepEqual(await kvStock(env, 'claude-pro'), []);
  assert.ok(complete.json.events.some((e) => e.action === 'wait_restock'));
  assert.equal(env.STORE_DB.row(`SELECT COUNT(*) AS c FROM store_stock_codes WHERE sku_id='claude-pro' AND status='ALLOCATED'`).c, 1);
});

await test('询价礼卡仅支持询价：us-apple-gift/hk-apple-gift 人工与在线下单均拒绝，不落单', async () => {
  const env = makeDemoStoreEnv({ STORE_ONLINE_CONFIRMED_SKUS: 'us-apple-gift,hk-apple-gift,chatgpt-plus' });
  await importStock(env, 'us-apple-gift', ['US-GIFT-001']);
  await importStock(env, 'hk-apple-gift', ['HK-GIFT-001']);

  for (const skuId of ['us-apple-gift', 'hk-apple-gift']) {
    assertNewError(
      await manualOrder(env, { skuId, quantity: 1, requestId: `req-quote-manual-${skuId}` }),
      400,
      'SKU_QUOTE_ONLY'
    );
    assertLegacyError(
      await call(env, 'POST', '/api/orders/create', { body: { skuId, quantity: 1 } }),
      400,
      'SKU_QUOTE_ONLY'
    );
  }
  // 库存未被触碰、无订单落库
  assert.deepEqual(await kvStock(env, 'us-apple-gift'), ['US-GIFT-001']);
  assert.deepEqual(await kvStock(env, 'hk-apple-gift'), ['HK-GIFT-001']);
  assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM store_stock_codes').c, 2);
  assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM store_orders').c, 0);
});

await test('年卡只允许 1 份：store-pro 人工/在线 quantity=2 均拒绝，不扣款不落单', async () => {
  const env = makeDemoStoreEnv({ STORE_ONLINE_CONFIRMED_SKUS: 'store-pro' });
  assertNewError(
    await manualOrder(env, { skuId: 'store-pro', quantity: 2, requestId: 'req-annual-manual-2' }),
    400,
    'INVALID_QUANTITY'
  );
  assertLegacyError(
    await call(env, 'POST', '/api/orders/create', { body: { skuId: 'store-pro', quantity: 2 } }),
    400,
    'INVALID_QUANTITY'
  );
  assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM store_orders').c, 0);
});

/* -------------------------------------------------------------------------- */
/* 3. 年卡：跨设备恢复、到期、会员价服务端校验、退款撤权                          */
/* -------------------------------------------------------------------------- */

section('3. 年卡会员权益、会员价服务端校验与退款撤权');

await test('store-pro 人工订单：核款即生效、跨设备恢复、到期边界、memberProof 校验', async () => {
  const env = makeStoreEnv();
  const created = (await manualOrder(env, { skuId: 'store-pro', quantity: 1, requestId: 'req-member-001' })).json;
  assert.equal(created.amount, 99);
  assert.equal(created.status, 'PENDING');

  // 未核款前：member 返回未生效，lookup 无 expiresAt
  const before = await call(env, 'POST', '/api/store/member', {
    body: { orderId: created.orderId, queryToken: created.queryToken },
  });
  assert.equal(before.status, 200, before.text);
  assert.deepEqual(before.json, { active: false, expiresAt: null });
  const beforeLookup = await lookup(env, created.orderId, created.queryToken);
  assert.equal(beforeLookup.json.expiresAt, undefined);

  // 未支付不是有效会员价凭证
  const earlyProof = `${created.orderId}.${created.queryToken}`;
  assertNewError(
    await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, requestId: 'req-early-member', memberProof: earlyProof }),
    403,
    'INVALID_MEMBER_PROOF'
  );

  const confirm = await adminFulfill(env, {
    orderId: created.orderId,
    action: 'confirm_paid',
    note: '年卡人工核款',
    receivedAmount: 99,
    channel: 'alipay',
    reference: 'MEMBER-CONFIRM-001',
    requestId: 'member-confirm-001',
  });
  assert.equal(confirm.status, 200, confirm.text);
  assert.equal(confirm.json.status, 'PAID');
  assert.equal(confirm.json.fulfillmentStatus, 'COMPLETED');
  assert.ok(confirm.json.member && confirm.json.member.active === true);
  const expiresAt = confirm.json.member.expiresAt;
  assert.ok(Date.parse(expiresAt) > Date.now() + 360 * 24 * 3600 * 1000);

  // 凭据恢复（设备 A / 设备 B 用同一 orderId+queryToken 各自查询）
  const memberA = await call(env, 'POST', '/api/store/member', {
    body: { orderId: created.orderId, queryToken: created.queryToken },
  });
  assert.equal(memberA.status, 200, memberA.text);
  assert.deepEqual(Object.keys(memberA.json).sort(), ['active', 'expiresAt']);
  assert.deepEqual(memberA.json, { active: true, expiresAt });

  // 只带 memberProof（跨设备只需保存该凭证）
  const proof = `${created.orderId}.${created.queryToken}`;
  const memberB = await call(env, 'POST', '/api/store/member', { body: { memberProof: proof } });
  assert.equal(memberB.status, 200, memberB.text);
  assert.deepEqual(memberB.json, { active: true, expiresAt });

  // 冒号形式也接受
  const memberColon = await call(env, 'POST', '/api/store/member', {
    body: { memberProof: `${created.orderId}:${created.queryToken}` },
  });
  assert.deepEqual(memberColon.json, { active: true, expiresAt });

  // lookup 返回 expiresAt 且与会员一致，仍不泄露卡密
  const paidLookup = await lookup(env, created.orderId, created.queryToken);
  assert.deepEqual(paidLookup.json, {
    orderId: created.orderId,
    skuId: 'store-pro',
    quantity: 1,
    amount: 99,
    status: 'PAID',
    fulfillmentStatus: 'COMPLETED',
    expiresAt,
  });

  // 错误凭证 / 非年卡订单
  assertNewError(await call(env, 'POST', '/api/store/member', { body: { memberProof: 'SO-BAD.xxx' } }), 403, 'INVALID_MEMBER_PROOF');
  assertNewError(
    await call(env, 'POST', '/api/store/member', { body: { memberProof: `${created.orderId}.wrong` } }),
    403,
    'INVALID_MEMBER_PROOF'
  );
  assertNewError(
    await call(env, 'POST', '/api/store/member', { body: { orderId: created.orderId, queryToken: 'wrong' } }),
    403,
    'FORBIDDEN'
  );
  const nonMember = (await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, requestId: 'req-nonmember-001' })).json;
  assertNewError(
    await call(env, 'POST', '/api/store/member', { body: { orderId: nonMember.orderId, queryToken: nonMember.queryToken } }),
    400,
    'NOT_MEMBERSHIP_ORDER'
  );
  assertNewError(
    await call(env, 'POST', '/api/store/member', { body: { memberProof: `${nonMember.orderId}.${nonMember.queryToken}` } }),
    403,
    'INVALID_MEMBER_PROOF'
  );

  // 会员价服务端校验（人工单）
  const memberManual = await manualOrder(env, {
    skuId: 'chatgpt-plus',
    quantity: 1,
    requestId: 'req-member-price-manual',
    memberProof: proof,
  });
  assert.equal(memberManual.status, 200, memberManual.text);
  assert.equal(memberManual.json.amount, 138);
  const adminRows = await call(env, 'POST', '/api/admin/orders', {
    headers: adminHeaders(),
    body: { orderId: memberManual.json.orderId },
  });
  assert.equal(adminRows.json.orders[0].memberPriced, true);
  assert.equal(adminRows.json.orders[0].memberProofOrderId, created.orderId);

  // 到期后自动失效（直接调整 D1 到期时间模拟）
  const past = new Date(Date.now() - 1000).toISOString();
  env.STORE_DB.db.prepare('UPDATE store_memberships SET expires_at = ? WHERE order_id = ?').run(past, created.orderId);
  const expiredMember = await call(env, 'POST', '/api/store/member', {
    body: { orderId: created.orderId, queryToken: created.queryToken },
  });
  assert.deepEqual(expiredMember.json, { active: false, expiresAt: past });
  const expiredProof = await call(env, 'POST', '/api/store/member', { body: { memberProof: proof } });
  assert.deepEqual(expiredProof.json, { active: false, expiresAt: past });
  assertNewError(
    await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, requestId: 'req-expired-proof', memberProof: proof }),
    403,
    'INVALID_MEMBER_PROOF'
  );
});

await test('人工订单退款：部分退款不撤权，全额退款撤权并保留到期记录；同 outRequestNo 重放不重复撤权/记账', async () => {
  const env = makeStoreEnv();
  const created = (await manualOrder(env, { skuId: 'store-pro', quantity: 1, requestId: 'req-revoke-001' })).json;
  const confirm = await adminFulfill(env, {
    orderId: created.orderId,
    action: 'confirm_paid',
    note: '核款',
    receivedAmount: 99,
    channel: 'wechat',
    reference: 'REVOKE-PAY-001',
    requestId: 'revoke-confirm',
  });
  assert.equal(confirm.status, 200, confirm.text);

  const partial = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo: created.orderId, refundAmount: '10', reason: '协商部分补偿', outRequestNo: 'MANUAL-RF-001' },
  });
  assert.equal(partial.status, 200, partial.text);
  assert.equal(partial.json.status, 'PAID');
  assert.equal(partial.json.refundStatus, 'SUCCESS');
  assert.equal(partial.json.mode, 'manual');
  assert.equal(partial.json.refundAmount, '10.00');
  const stillActive = await call(env, 'POST', '/api/store/member', {
    body: { orderId: created.orderId, queryToken: created.queryToken },
  });
  assert.equal(stillActive.json.active, true);

  // 幂等重放（载荷可变化，按已登记回执返回）
  const replay = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo: created.orderId, refundAmount: '10', reason: '协商部分补偿', outRequestNo: 'MANUAL-RF-001' },
  });
  assert.equal(replay.status, 200, replay.text);
  assert.equal(replay.json.idempotent, true);
  assert.equal(replay.json.refundAmount, '10.00');
  assert.equal(replay.json.refundedAmount, '10.00');
  assert.equal(replay.json.status, 'PAID');

  const rest = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo: created.orderId, reason: '剩余退款', outRequestNo: 'MANUAL-RF-002' },
  });
  assert.equal(rest.status, 200, rest.text);
  assert.equal(rest.json.status, 'REFUNDED');
  assert.equal(rest.json.refundedAmount, '99.00');
  assert.equal(rest.json.refundAmount, '89.00');

  const revoked = await call(env, 'POST', '/api/store/member', {
    body: { orderId: created.orderId, queryToken: created.queryToken },
  });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.json.active, false);
  assert.ok(revoked.json.expiresAt, '撤权后仍保留原到期时间');
  const proof = `${created.orderId}.${created.queryToken}`;
  const revokedProof = await call(env, 'POST', '/api/store/member', { body: { memberProof: proof } });
  assert.equal(revokedProof.json.active, false);
  assertNewError(
    await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, requestId: 'req-revoked-proof', memberProof: proof }),
    403,
    'INVALID_MEMBER_PROOF'
  );

  const lookupAfter = await lookup(env, created.orderId, created.queryToken);
  assert.equal(lookupAfter.json.status, 'REFUNDED');
  assert.equal(lookupAfter.json.expiresAt, revoked.json.expiresAt);
  const adminView = await call(env, 'POST', '/api/admin/orders', {
    headers: adminHeaders(),
    body: { orderId: created.orderId },
  });
  const view = adminView.json.orders[0];
  assert.equal(view.refundedAmount, 99);
  assert.ok(view.member && view.member.active === false && view.member.revokedAt);
  assert.ok(view.events.some((e) => e.action === 'revoke_membership'));
  const refundEventsBefore = view.events.filter((e) => e.action === 'refund' || e.action === 'refund_partial').length;
  const revokeEventsBefore = view.events.filter((e) => e.action === 'revoke_membership').length;
  assert.equal(refundEventsBefore, 2);
  assert.equal(view.events.filter((e) => e.action === 'refund_partial').length, 1);
  assert.equal(view.events.filter((e) => e.action === 'refund').length, 1);
  assert.equal(revokeEventsBefore, 1);
  const revokedAtBefore = view.member.revokedAt;

  // 全额退款后同 outRequestNo 重放仍幂等 200，不新增退款/撤权事件、不改撤权时间/累计金额
  const restReplay = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo: created.orderId, refundAmount: '89.00', reason: '重复点击', outRequestNo: 'MANUAL-RF-002' },
  });
  assert.equal(restReplay.status, 200, restReplay.text);
  assert.equal(restReplay.json.idempotent, true);
  assert.equal(restReplay.json.status, 'REFUNDED');
  assert.equal(restReplay.json.refundAmount, '89.00');
  assert.equal(restReplay.json.refundedAmount, '99.00');
  assert.equal(restReplay.json.refund.reason, '剩余退款');
  // 已全部退完后重放早先的部分退款 outRequestNo：仍返回原回执，不重复扣减
  const partialReplayAfterFull = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo: created.orderId, refundAmount: '10', reason: '补发重放', outRequestNo: 'MANUAL-RF-001' },
  });
  assert.equal(partialReplayAfterFull.status, 200, partialReplayAfterFull.text);
  assert.equal(partialReplayAfterFull.json.idempotent, true);
  assert.equal(partialReplayAfterFull.json.refundAmount, '10.00');
  assert.equal(partialReplayAfterFull.json.refundedAmount, '99.00');
  assert.equal(partialReplayAfterFull.json.status, 'REFUNDED');
  // 同一 outRequestNo 用于其他订单被拒
  const other = (await manualOrder(env, { skuId: 'store-pro', quantity: 1, requestId: 'req-revoke-other' })).json;
  const crossOrder = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo: other.orderId, reason: '跨单复用', outRequestNo: 'MANUAL-RF-001' },
  });
  assert.equal(crossOrder.status, 409);
  assert.equal(crossOrder.json.code, 'REQUEST_ID_CONFLICT');

  const adminViewAfterReplay = await call(env, 'POST', '/api/admin/orders', {
    headers: adminHeaders(),
    body: { orderId: created.orderId },
  });
  const viewAfter = adminViewAfterReplay.json.orders[0];
  assert.equal(viewAfter.refundedAmount, 99);
  assert.equal(viewAfter.member.revokedAt, revokedAtBefore);
  assert.equal(viewAfter.events.filter((e) => e.action === 'refund' || e.action === 'refund_partial').length, refundEventsBefore);
  assert.equal(viewAfter.events.filter((e) => e.action === 'revoke_membership').length, revokeEventsBefore);

  // 已全额退款不可再退（旧接口保持旧错误格式 {ok:false}）
  const repeatRefund = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo: created.orderId, reason: '重复退款' },
  });
  assert.equal(repeatRefund.status, 409);
  assert.equal(repeatRefund.json.ok, false);
  assert.equal(repeatRefund.json.code, 'ORDER_NOT_REFUNDABLE');
});

await test('售后登记不等于撤权：after_sale 后年卡会员仍有效、仍享会员价；退款才撤权', async () => {
  const env = makeStoreEnv();
  const created = (await manualOrder(env, { skuId: 'store-pro', quantity: 1, requestId: 'req-after-member' })).json;
  const confirm = await adminFulfill(env, {
    orderId: created.orderId,
    action: 'confirm_paid',
    note: '年卡核款',
    receivedAmount: 99,
    channel: 'alipay',
    reference: 'AFTER-MEMBER-001',
    requestId: 'after-member-confirm',
  });
  assert.equal(confirm.status, 200, confirm.text);
  const after = await adminFulfill(env, {
    orderId: created.orderId,
    action: 'after_sale',
    note: '仅登记售后咨询',
    requestId: 'after-member-sale',
  });
  assert.equal(after.status, 200, after.text);
  assert.equal(after.json.fulfillmentStatus, 'AFTER_SALE');
  assert.equal(after.json.status, 'PAID');
  const member = await call(env, 'POST', '/api/store/member', {
    body: { orderId: created.orderId, queryToken: created.queryToken },
  });
  assert.equal(member.status, 200, member.text);
  assert.equal(member.json.active, true);
  const proof = `${created.orderId}.${created.queryToken}`;
  const priced = await manualOrder(env, {
    skuId: 'chatgpt-plus',
    quantity: 1,
    requestId: 'req-after-member-price',
    memberProof: proof,
  });
  assert.equal(priced.status, 200, priced.text);
  assert.equal(priced.json.amount, 138);
  const adminView = await call(env, 'POST', '/api/admin/orders', {
    headers: adminHeaders(),
    body: { orderId: created.orderId },
  });
  assert.equal(adminView.json.orders[0].events.some((e) => e.action === 'revoke_membership'), false);
  // 退款后撤权，且该次 after_sale 不影响退款可用性
  const refund = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo: created.orderId, reason: '售后协商全额退款', outRequestNo: 'AFTER-MEMBER-RF' },
  });
  assert.equal(refund.status, 200, refund.text);
  const revoked = await call(env, 'POST', '/api/store/member', {
    body: { orderId: created.orderId, queryToken: created.queryToken },
  });
  assert.equal(revoked.json.active, false);
});

/* -------------------------------------------------------------------------- */
/* 4. 隔离 demo 完整在线交易                                                    */
/* -------------------------------------------------------------------------- */

section('4. 隔离模拟完整在线交易（demo 模式 + D1）');

await test('在线代充单：下单→并发重复 demo-confirm→旧查单镜像→履约→售后；凭证与交付分离', async () => {
  const env = makeDemoStoreEnv({ STORE_ONLINE_CONFIRMED_SKUS: 'chatgpt-plus,us-apple-gift,claude-pro,store-pro' });
  await importStock(env, 'chatgpt-plus', ['ONLINE-GPT-001', 'ONLINE-GPT-002']);
  // 库存同时镜像进 D1（管理导入即双写）
  assert.equal(env.STORE_DB.row(`SELECT COUNT(*) AS c FROM store_stock_codes WHERE sku_id='chatgpt-plus' AND status='AVAILABLE'`).c, 2);

  const create = await call(env, 'POST', '/api/orders/create', {
    body: { skuId: 'chatgpt-plus', quantity: 1, bizType: 'store', contact: 'buyer@example.com' },
  });
  assert.equal(create.status, 200, create.text);
  assert.equal(create.json.ok, true);
  assert.equal(create.json.mode, 'demo');
  assert.equal(create.json.amount, '168.00');
  assert.equal(create.json.isStorePro, false);
  const { orderNo, queryToken } = create.json;

  const pending = await lookup(env, orderNo, queryToken);
  assert.equal(pending.status, 200, pending.text);
  assert.equal(pending.json.status, 'PENDING');
  assert.equal(pending.json.fulfillmentStatus, 'UNFULFILLED');
  assert.ok(pending.json.expiresAt, '在线待支付订单返回支付过期时间');
  assert.equal(pending.json.amount, 168);

  // 重复/并发回调：5 个并发 demo-confirm 只发一次码
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      call(env, 'POST', '/api/orders/demo-confirm', { body: { orderNo, token: queryToken } })
    )
  );
  for (const r of results) {
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.status, 'PAID');
  }
  const orderRow = env.STORE_DB.row('SELECT * FROM store_orders WHERE order_id = ?', orderNo);
  assert.equal(orderRow.status, 'PAID');
  assert.equal(orderRow.fulfillment_status, 'PENDING_FULFILLMENT');
  assert.equal(orderRow.voucher_code, 'ONLINE-GPT-001');
  assert.equal(orderRow.delivery_code, null);
  assert.equal(orderRow.paid_amount_cents, 16800);
  assert.equal(orderRow.trade_no, `DEMO-${orderNo}`);
  assert.equal(env.STORE_DB.row(`SELECT COUNT(*) AS c FROM store_order_events WHERE order_id = ? AND action = 'payment_confirmed'`, orderNo).c, 1);
  assert.equal(env.STORE_DB.row(`SELECT COUNT(*) AS c FROM store_order_events WHERE order_id = ? AND action = 'voucher_issued'`, orderNo).c, 1);
  assert.deepEqual(await kvStock(env, 'chatgpt-plus'), ['ONLINE-GPT-002']);
  assert.equal(env.STORE_DB.row(`SELECT COUNT(*) AS c FROM store_stock_codes WHERE sku_id='chatgpt-plus' AND status='ALLOCATED'`).c, 1);

  // 再次重复 demo-confirm 仍幂等
  const again = await call(env, 'POST', '/api/orders/demo-confirm', { body: { orderNo, token: queryToken } });
  assert.equal(again.status, 200);
  assert.equal(again.json.status, 'PAID');
  assert.deepEqual(await kvStock(env, 'chatgpt-plus'), ['ONLINE-GPT-002']);

  // 旧查单接口返回镜像后的已支付状态与代充凭证
  const status = await call(env, 'GET', `/api/orders/status?orderNo=${orderNo}&token=${queryToken}`);
  assert.equal(status.status, 200, status.text);
  assert.equal(status.json.status, 'PAID');
  assert.equal(status.json.activationCode, 'ONLINE-GPT-001');

  // 新 lookup 不泄露凭证；管理端可见凭证；实际交付需 start→complete
  const lookupPaid = await lookup(env, orderNo, queryToken);
  assert.equal(lookupPaid.json.status, 'PAID');
  assert.equal(lookupPaid.json.fulfillmentStatus, 'PENDING_FULFILLMENT');
  assert.equal(lookupPaid.json.voucherCode, undefined);
  const start = await adminFulfill(env, { orderId: orderNo, action: 'start', note: '渠道处理中', requestId: 'online-start-1' });
  assert.equal(start.status, 200, start.text);
  assert.equal(start.json.fulfillmentStatus, 'IN_PROGRESS');
  assert.equal(start.json.kind, 'online');
  assert.equal(start.json.contact, 'buyer@example.com');
  const complete = await adminFulfill(env, { orderId: orderNo, action: 'complete', note: '已代充到账', requestId: 'online-complete-1' });
  assert.equal(complete.status, 200, complete.text);
  assert.equal(complete.json.fulfillmentStatus, 'COMPLETED');
  assert.equal(complete.json.voucherCode, 'ONLINE-GPT-001');
  assert.equal(complete.json.deliveryCode, undefined);
  assert.ok(complete.json.deliveredAt);
  assert.equal(complete.json.fulfillmentNote, '已代充到账');
  const after = await adminFulfill(env, { orderId: orderNo, action: 'after_sale', note: '客户咨询使用方式', requestId: 'online-after-1' });
  assert.equal(after.status, 200);
  assert.equal(after.json.fulfillmentStatus, 'AFTER_SALE');
  assert.equal(after.json.voucherCode, 'ONLINE-GPT-001');
});

await test('在线询价礼卡：即使上线清单显式放行且有库存，仍拒绝直接下单（SKU_QUOTE_ONLY）', async () => {
  for (const skuId of ['us-apple-gift', 'hk-apple-gift']) {
    const env = makeDemoStoreEnv({ STORE_ONLINE_CONFIRMED_SKUS: skuId });
    await importStock(env, skuId, ['ONLINE-GIFT-001']);
    const create = await call(env, 'POST', '/api/orders/create', { body: { skuId, quantity: 1 } });
    assertLegacyError(create, 400, 'SKU_QUOTE_ONLY');
    assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM store_orders').c, 0);
    assert.deepEqual(await kvStock(env, skuId), ['ONLINE-GIFT-001']);
  }
});

await test('在线缺货：下单不被库存拦截→支付后 PAID_WAIT_RESTOCK→导入库存→旧 fulfill 补发→新履约完成', async () => {
  const env = makeDemoStoreEnv({ STORE_ONLINE_CONFIRMED_SKUS: 'claude-pro' });
  const create = await call(env, 'POST', '/api/orders/create', { body: { skuId: 'claude-pro', quantity: 1 } });
  assert.equal(create.status, 200, create.text);
  assert.equal(create.json.mode, 'demo');
  const { orderNo, queryToken } = create.json;

  const paid = await call(env, 'POST', '/api/orders/demo-confirm', { body: { orderNo, token: queryToken } });
  assert.equal(paid.status, 200, paid.text);
  assert.equal(paid.json.status, 'PAID_WAIT_RESTOCK');
  assert.equal(paid.json.activationCode, undefined);
  const lk = await lookup(env, orderNo, queryToken);
  assert.equal(lk.json.status, 'PAID');
  assert.equal(lk.json.fulfillmentStatus, 'WAIT_RESTOCK');

  // 库存不足时新接口 complete 拒绝（必须经 start 分派，不可跳步）
  assertNewError(
    await adminFulfill(env, { orderId: orderNo, action: 'complete', note: '缺货', requestId: 'online-restock-short' }),
    409,
    'INVALID_STATE'
  );

  await importStock(env, 'claude-pro', ['ONLINE-CLAUDE-001']);
  // 补货后未分派仍禁止直接 complete，也不能顺带分配/扣减库存
  assertNewError(
    await adminFulfill(env, { orderId: orderNo, action: 'complete', note: '补货跳过分派', requestId: 'online-restock-skip-start' }),
    409,
    'INVALID_STATE'
  );
  assert.deepEqual(await kvStock(env, 'claude-pro'), ['ONLINE-CLAUDE-001']);
  assert.equal(env.STORE_DB.row(`SELECT COUNT(*) AS c FROM store_stock_codes WHERE sku_id='claude-pro' AND status='AVAILABLE'`).c, 1);
  assert.equal(env.STORE_DB.row(`SELECT COUNT(*) AS c FROM store_stock_codes WHERE sku_id='claude-pro' AND status='ALLOCATED'`).c, 0);

  // 旧版补发接口同样走 D1 库存池
  const legacyFulfill = await call(env, 'POST', '/api/admin/orders/fulfill', {
    headers: adminHeaders(),
    body: { orderNo },
  });
  assert.equal(legacyFulfill.status, 200, legacyFulfill.text);
  assert.equal(legacyFulfill.json.ok, true);
  assert.equal(legacyFulfill.json.status, 'PAID');
  assert.equal(legacyFulfill.json.activationCode, 'ONLINE-CLAUDE-001');
  const row = env.STORE_DB.row('SELECT * FROM store_orders WHERE order_id = ?', orderNo);
  assert.equal(row.status, 'PAID');
  assert.equal(row.fulfillment_status, 'PENDING_FULFILLMENT');
  assert.equal(row.voucher_code, 'ONLINE-CLAUDE-001');
  assert.deepEqual(await kvStock(env, 'claude-pro'), []);
  const summary = await call(env, 'GET', '/api/admin/stock/summary', { headers: adminHeaders() });
  assert.equal(summary.json.waitRestockOrders.length, 0);
  assert.equal(summary.json.stocks.find((s) => s.skuId === 'claude-pro').remaining, 0);

  // 旧接口不能重复补发（KV 已 PAID 幂等返回原码）
  const legacyAgain = await call(env, 'POST', '/api/admin/orders/fulfill', {
    headers: adminHeaders(),
    body: { orderNo },
  });
  assert.equal(legacyAgain.status, 200);
  assert.equal(legacyAgain.json.activationCode, 'ONLINE-CLAUDE-001');

  const start = await adminFulfill(env, { orderId: orderNo, action: 'start', note: '开始代充', requestId: 'online-restock-start' });
  assert.equal(start.status, 200, start.text);
  assert.equal(start.json.fulfillmentStatus, 'IN_PROGRESS');
  const complete = await adminFulfill(env, { orderId: orderNo, action: 'complete', note: '补发完成', requestId: 'online-restock-complete' });
  assert.equal(complete.status, 200, complete.text);
  assert.equal(complete.json.fulfillmentStatus, 'COMPLETED');
  assert.equal(complete.json.voucherCode, 'ONLINE-CLAUDE-001');
  assert.equal(complete.json.events.find((e) => e.action === 'wait_restock').note.includes('库存不足'), true);
});

await test('在线年卡单：支付后会员生效、会员价在线下单服务端校验、全额退款撤权', async () => {
  const env = makeDemoStoreEnv({ STORE_ONLINE_CONFIRMED_SKUS: 'store-pro,chatgpt-plus' });
  const createAnnual = await call(env, 'POST', '/api/orders/create', { body: { skuId: 'store-pro', quantity: 1 } });
  assert.equal(createAnnual.status, 200, createAnnual.text);
  assert.equal(createAnnual.json.amount, '99.00');
  const annual = createAnnual.json;
  const paid = await call(env, 'POST', '/api/orders/demo-confirm', { body: { orderNo: annual.orderNo, token: annual.queryToken } });
  assert.equal(paid.status, 200, paid.text);
  assert.equal(paid.json.status, 'PAID');

  const member = await call(env, 'POST', '/api/store/member', {
    body: { orderId: annual.orderNo, queryToken: annual.queryToken },
  });
  assert.equal(member.status, 200, member.text);
  assert.equal(member.json.active, true);
  const expiresAt = member.json.expiresAt;
  assert.ok(expiresAt);
  const proof = `${annual.orderNo}.${annual.queryToken}`;

  // 在线下单：无凭证冒称会员 → 403；错误凭证 → 403；有效凭证 → 会员价 138
  const spoof = await call(env, 'POST', '/api/orders/create', {
    body: { skuId: 'chatgpt-plus', quantity: 1, isStorePro: true },
  });
  assert.equal(spoof.status, 403, spoof.text);
  assert.equal(spoof.json.code, 'MEMBER_PROOF_REQUIRED');
  const badProof = await call(env, 'POST', '/api/orders/create', {
    body: { skuId: 'chatgpt-plus', quantity: 1, memberProof: 'SO-XYZ.bad' },
  });
  assert.equal(badProof.status, 403, badProof.text);
  assert.equal(badProof.json.code, 'INVALID_MEMBER_PROOF');
  const memberOrder = await call(env, 'POST', '/api/orders/create', {
    body: { skuId: 'chatgpt-plus', quantity: 1, memberProof: proof },
  });
  assert.equal(memberOrder.status, 200, memberOrder.text);
  assert.equal(memberOrder.json.amount, '138.00');
  assert.equal(memberOrder.json.isStorePro, true);
  assert.equal(env.STORE_DB.row('SELECT member_priced, member_proof_order_id FROM store_orders WHERE order_id = ?', memberOrder.json.orderNo).member_priced, 1);
  assert.equal(env.STORE_DB.row('SELECT member_proof_order_id FROM store_orders WHERE order_id = ?', memberOrder.json.orderNo).member_proof_order_id, annual.orderNo);

  // 常规价对照
  const regularOrder = await call(env, 'POST', '/api/orders/create', {
    body: { skuId: 'chatgpt-plus', quantity: 1 },
  });
  assert.equal(regularOrder.status, 200, regularOrder.text);
  assert.equal(regularOrder.json.amount, '168.00');
  assert.equal(regularOrder.json.isStorePro, false);

  // 旧退款接口全额退款 → D1 REFUNDED + 年卡撤权
  const refund = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo: annual.orderNo, reason: '全额退款测试' },
  });
  assert.equal(refund.status, 200, refund.text);
  assert.equal(refund.json.ok, true);
  assert.equal(refund.json.status, 'REFUNDED');
  const revoked = await call(env, 'POST', '/api/store/member', { body: { memberProof: proof } });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.json.active, false);
  assert.equal(revoked.json.expiresAt, expiresAt);
  const status = await call(env, 'GET', `/api/orders/status?orderNo=${annual.orderNo}&token=${annual.queryToken}`);
  assert.equal(status.json.status, 'REFUNDED');
  const row = env.STORE_DB.row('SELECT * FROM store_orders WHERE order_id = ?', annual.orderNo);
  assert.equal(row.status, 'REFUNDED');
  assert.equal(row.refunded_amount_cents, 9900);
  const adminView = await call(env, 'POST', '/api/admin/orders', { headers: adminHeaders(), body: { orderId: annual.orderNo } });
  assert.ok(adminView.json.orders[0].events.some((e) => e.action === 'revoke_membership'));
});

await test('在线支付通知（sandbox RSA2）：验签通过落库发凭证、重复通知幂等、金额不符拒绝', async () => {
  const env = makeStoreEnv({
    ALIPAY_ENV: 'sandbox',
    STORE_ONLINE_CONFIRMED_SKUS: 'chatgpt-plus',
  });
  await importStock(env, 'chatgpt-plus', ['NOTIFY-GPT-001', 'NOTIFY-GPT-002']);
  const create = await call(env, 'POST', '/api/orders/create', { body: { skuId: 'chatgpt-plus', quantity: 1 } });
  assert.equal(create.status, 200, create.text);
  assert.equal(create.json.mode, 'sandbox');
  const { orderNo, queryToken } = create.json;
  assert.equal(env.STORE_DB.row('SELECT status FROM store_orders WHERE order_id = ?', orderNo).status, 'PENDING');

  async function notify(overrides = {}, mutateSign) {
    const params = {
      notify_time: '2026-12-17 10:00:00',
      notify_type: 'trade_status_sync',
      notify_id: `N${Date.now()}`,
      app_id: env.ALIPAY_APP_ID,
      charset: 'utf-8',
      version: '1.0',
      sign_type: 'RSA2',
      trade_no: '2026121722001400000000000001',
      out_trade_no: orderNo,
      trade_status: 'TRADE_SUCCESS',
      total_amount: '168.00',
      seller_id: '2088000000000001',
      buyer_id: '2088100000000001',
      ...overrides,
    };
    params.sign = await signRsa2(buildNotifySignContent(params), ALIPAY_PRIVATE_KEY);
    if (mutateSign) params.sign = 'bad-sign';
    return call(env, 'POST', '/api/alipay/notify', {
      rawBody: new URLSearchParams(params).toString(),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
  }

  // 金额不符 / 验签失败：拒绝且不落库
  const badAmount = await notify({ total_amount: '1.00' });
  assert.equal(badAmount.status, 400);
  assert.equal(badAmount.text, 'failure');
  const badSign = await notify({}, true);
  assert.equal(badSign.status, 400);
  assert.equal(env.STORE_DB.row('SELECT status FROM store_orders WHERE order_id = ?', orderNo).status, 'PENDING');

  // 正常通知
  const ok = await notify();
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.text, 'success');
  const row = env.STORE_DB.row('SELECT * FROM store_orders WHERE order_id = ?', orderNo);
  assert.equal(row.status, 'PAID');
  assert.equal(row.fulfillment_status, 'PENDING_FULFILLMENT');
  assert.equal(row.voucher_code, 'NOTIFY-GPT-001');
  assert.equal(row.payment_confirmed_by, 'alipay_notify');
  assert.equal(row.trade_no, '2026121722001400000000000001');

  // 重复通知：幂等 success，不再扣库存、不再新增事件
  const dup = await notify();
  assert.equal(dup.status, 200);
  assert.equal(dup.text, 'success');
  assert.equal(env.STORE_DB.row(`SELECT COUNT(*) AS c FROM store_order_events WHERE order_id = ? AND action = 'payment_confirmed'`, orderNo).c, 1);
  assert.deepEqual(await kvStock(env, 'chatgpt-plus'), ['NOTIFY-GPT-002']);
  const status = await call(env, 'GET', `/api/orders/status?orderNo=${orderNo}&token=${queryToken}`);
  assert.equal(status.json.status, 'PAID');
  assert.equal(status.json.activationCode, 'NOTIFY-GPT-001');

  const adminView = await call(env, 'POST', '/api/admin/orders', { headers: adminHeaders(), body: { orderId: orderNo } });
  assert.equal(adminView.json.orders[0].paymentConfirmedBy, 'alipay_notify');
});

/* -------------------------------------------------------------------------- */
/* 5. 生产安全与“仅人工接单”部署验收                                            */
/* -------------------------------------------------------------------------- */

section('5. 生产默认禁用演示/未确认收款，缺支付宝配置可仅人工接单');

await test('生产环境：PAYMENT_MODE=demo/MOCK_MODE=true 一律忽略；缺凭证不再回落 demo', async () => {
  assert.equal(getPaymentMode(makeBaseEnv({ ENVIRONMENT: 'production' })), 'production');
  assert.equal(getPaymentMode(makeBaseEnv({ ENVIRONMENT: 'production', ALIPAY_ENV: 'sandbox', PAYMENT_MODE: 'sandbox' })), 'production');
  assert.equal(
    getPaymentMode(
      makeBaseEnv({ ENVIRONMENT: 'production', PAYMENT_MODE: 'demo', MOCK_MODE: 'true', ALIPAY_APP_ID: '', ALIPAY_PRIVATE_KEY: '' })
    ),
    'production'
  );
  assert.equal(
    getPaymentMode(makeBaseEnv({ ENVIRONMENT: 'production', PAYMENT_MODE: 'demo', MOCK_MODE: 'true' })),
    'production'
  );
  // 未设 ENVIRONMENT，但 PAYMENT_MODE/ALIPAY_ENV 显式为 production 且缺凭证：同样不得回落 demo
  assert.equal(
    getPaymentMode(makeBaseEnv({ PAYMENT_MODE: 'production', ALIPAY_APP_ID: '', ALIPAY_PRIVATE_KEY: '', ALIPAY_ENV: '' })),
    'production'
  );
  assert.equal(
    getPaymentMode(makeBaseEnv({ PAYMENT_MODE: '', ALIPAY_ENV: 'production', ALIPAY_APP_ID: '', ALIPAY_PRIVATE_KEY: '' })),
    'production'
  );
  // 非生产环境保持旧行为
  assert.equal(getPaymentMode(makeDemoStoreEnv()), 'demo');
  assert.equal(getPaymentMode(makeDemoStoreEnv({ PAYMENT_MODE: 'demo' })), 'demo');
});

await test('生产仅人工接单（无支付宝配置 + 空上线清单 + 强制 demo 变量）：人工单/查单/核款运营可用', async () => {
  const env = makeStoreEnv({
    ENVIRONMENT: 'production',
    PAYMENT_MODE: 'demo',
    MOCK_MODE: 'true',
    ALIPAY_APP_ID: '',
    ALIPAY_PRIVATE_KEY: '',
    ALIPAY_PUBLIC_KEY: '',
    ALIPAY_ENV: '',
    STORE_ONLINE_CONFIRMED_SKUS: '',
    PUBLIC_STORE_ONLINE_ENABLED: 'false',
  });
  const health = await call(env, 'GET', '/api/health');
  assert.equal(health.status, 200, health.text);
  assert.equal(health.json.mode, 'production');
  assert.equal(health.json.paymentConfigured, false);
  assert.equal(health.json.store.dbConfigured, true);
  assert.equal(health.json.store.online.enabled, false);
  assert.equal(health.json.store.online.allowlistEnforced, true);
  assert.deepEqual(health.json.store.online.confirmedSkus, []);
  assert.equal(health.json.store.simulationAllowed, false);

  // 人工接单落 D1 → 查单 → 核款 → 年卡生效 → 管理端可查
  const created = await manualOrder(env, { skuId: 'store-pro', quantity: 1, requestId: 'prod-manual-001' });
  assert.equal(created.status, 200, created.text);
  assert.equal(created.json.amount, 99);
  assert.equal(created.json.status, 'PENDING');
  const lk = await lookup(env, created.json.orderId, created.json.queryToken);
  assert.equal(lk.status, 200, lk.text);
  assert.equal(lk.json.status, 'PENDING');
  const confirm = await adminFulfill(env, {
    orderId: created.json.orderId,
    action: 'confirm_paid',
    note: '生产人工核款',
    receivedAmount: 99,
    channel: 'wechat',
    reference: 'PROD-MANUAL-001',
    requestId: 'prod-confirm-001',
  });
  assert.equal(confirm.status, 200, confirm.text);
  assert.equal(confirm.json.status, 'PAID');
  assert.equal(confirm.json.fulfillmentStatus, 'COMPLETED');
  const member = await call(env, 'POST', '/api/store/member', {
    body: { orderId: created.json.orderId, queryToken: created.json.queryToken },
  });
  assert.equal(member.status, 200, member.text);
  assert.equal(member.json.active, true);
  const list = await call(env, 'POST', '/api/admin/orders', {
    headers: adminHeaders(),
    body: { status: 'PAID' },
  });
  assert.equal(list.status, 200, list.text);
  assert.equal(list.json.orders.length, 1);
  assert.equal(list.json.orders[0].orderId, created.json.orderId);
});

await test('生产负测：空上线清单/缺支付宝配置拒绝在线下单，不产生 demo 订单', async () => {
  const env = makeStoreEnv({
    ENVIRONMENT: 'production',
    PAYMENT_MODE: 'demo',
    MOCK_MODE: 'true',
    ALIPAY_APP_ID: '',
    ALIPAY_PRIVATE_KEY: '',
    ALIPAY_PUBLIC_KEY: '',
    ALIPAY_ENV: '',
    STORE_ONLINE_CONFIRMED_SKUS: '',
  });
  // 商店商品：空上线清单直接拒绝
  for (const skuId of ['chatgpt-plus', 'store-pro', 'us-apple-gift']) {
    const res = await call(env, 'POST', '/api/orders/create', { body: { skuId, quantity: 1 } });
    assert.equal(res.status, 403, `${skuId}: ${res.text}`);
    assert.equal(res.json.code, 'ONLINE_SKU_NOT_CONFIRMED');
    assert.equal(res.json.mode, undefined);
  }
  // 上线清单未定义（生产默认）同样全部拒绝
  const envUndefined = makeStoreEnv({
    ENVIRONMENT: 'production',
    ALIPAY_APP_ID: '',
    ALIPAY_PRIVATE_KEY: '',
    ALIPAY_PUBLIC_KEY: '',
    ALIPAY_ENV: '',
    STORE_ONLINE_CONFIRMED_SKUS: undefined,
  });
  const denied = await call(envUndefined, 'POST', '/api/orders/create', { body: { skuId: 'chatgpt-plus', quantity: 1 } });
  assert.equal(denied.status, 403);
  assert.equal(denied.json.code, 'ONLINE_SKU_NOT_CONFIRMED');
  // 非商店主站商品（有库存）在缺支付宝配置时也不会回落 demo
  await importStock(env, 'pro-annual', ['MAIN-PRO-STOCK-001']);
  const membership = await call(env, 'POST', '/api/orders/create', { body: { skuId: 'pro-annual', quantity: 1 } });
  assert.equal(membership.status, 500, membership.text);
  assert.equal(membership.json.code, 'PAYMENT_NOT_CONFIGURED');
  assert.equal(membership.json.mode, undefined);

  // KV / D1 均无订单写入
  assert.equal((await env.STORE_KV.list({ prefix: 'order:' })).keys.length, 0);
  assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM store_orders').c, 0);

  // 显式确认单品但未配置支付宝：拒绝在线支付（非 demo）
  const envConfirmedNoKeys = makeStoreEnv({
    ENVIRONMENT: 'production',
    PAYMENT_MODE: 'demo',
    MOCK_MODE: 'true',
    ALIPAY_APP_ID: '',
    ALIPAY_PRIVATE_KEY: '',
    ALIPAY_PUBLIC_KEY: '',
    ALIPAY_ENV: '',
    STORE_ONLINE_CONFIRMED_SKUS: 'chatgpt-plus',
  });
  const noKeys = await call(envConfirmedNoKeys, 'POST', '/api/orders/create', { body: { skuId: 'chatgpt-plus', quantity: 1 } });
  assert.equal(noKeys.status, 500, noKeys.text);
  assert.equal(noKeys.json.code, 'PAYMENT_NOT_CONFIGURED');
  assert.equal((await envConfirmedNoKeys.STORE_KV.list({ prefix: 'order:' })).keys.length, 0);
  assert.equal(envConfirmedNoKeys.STORE_DB.row('SELECT COUNT(*) AS c FROM store_orders').c, 0);
});

await test('生产负测：demo-confirm / mock-pay / demo 支付页全部拒绝，旧 demo 订单与旧接口不会产生假到账', async () => {
  const env = makeStoreEnv({
    ENVIRONMENT: 'production',
    PAYMENT_MODE: 'demo',
    MOCK_MODE: 'true',
    ALIPAY_APP_ID: '',
    ALIPAY_PRIVATE_KEY: '',
    ALIPAY_PUBLIC_KEY: '',
    ALIPAY_ENV: '',
    STORE_ONLINE_CONFIRMED_SKUS: '',
  });
  // 模拟升级前遗留的旧 KV demo 待支付订单
  const legacyNo = 'EC20261217000000LEGACY';
  const legacyToken = 'legacy-token-0123456789abcdef0123456789abcdef';
  const legacyOrder = {
    orderNo: legacyNo,
    queryToken: legacyToken,
    skuId: 'chatgpt-plus',
    skuName: 'ChatGPT Plus',
    skuTitle: 'ChatGPT Plus',
    bizType: 'store',
    quantity: 1,
    unitPriceCents: 16800,
    amountCents: 16800,
    amount: '168.00',
    contact: '',
    isStorePro: false,
    status: 'PENDING',
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
    mode: 'demo',
    payMethod: 'alipay_page_pay',
  };
  await env.STORE_KV.put(`order:${legacyNo}`, JSON.stringify(legacyOrder));

  const demoConfirm = await call(env, 'POST', '/api/orders/demo-confirm', {
    body: { orderNo: legacyNo, token: legacyToken },
  });
  assert.equal(demoConfirm.status, 403, demoConfirm.text);
  assert.equal(demoConfirm.json.code, 'DEMO_DISABLED');

  const mockPay = await call(env, 'POST', '/api/orders/mock-pay', {
    body: { orderNo: legacyNo, token: legacyToken },
  });
  assert.equal(mockPay.status, 404, mockPay.text);
  assert.equal(mockPay.json.code, 'MOCK_DISABLED');

  const payPage = await call(env, 'GET', `/api/orders/pay?orderNo=${legacyNo}&token=${legacyToken}`);
  assert.equal(payPage.status, 403, payPage.text);
  assert.equal(payPage.json.code, 'DEMO_DISABLED');

  // 旧异步通知（无公钥/无签名）不能把订单变成已支付
  const notify = await call(env, 'POST', '/api/alipay/notify', {
    rawBody: `out_trade_no=${legacyNo}&trade_status=TRADE_SUCCESS&total_amount=168.00&sign=x&sign_type=RSA2&app_id=2021`,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(notify.status, 400);
  assert.equal(notify.text, 'failure');

  // 旧补发接口不能对未支付订单发码；旧退款接口也不能把 PENDING 变 REFUNDED
  const legacyFulfill = await call(env, 'POST', '/api/admin/orders/fulfill', {
    headers: adminHeaders(),
    body: { orderNo: legacyNo },
  });
  assert.equal(legacyFulfill.status, 409);
  assert.equal(legacyFulfill.json.code, 'ORDER_NOT_PAID');
  const legacyRefund = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo: legacyNo, reason: '负测' },
  });
  assert.equal(legacyRefund.status, 409);
  assert.equal(legacyRefund.json.code, 'ORDER_NOT_REFUNDABLE');

  const still = await kvOrder(env, legacyNo);
  assert.equal(still.status, 'PENDING');
  assert.equal(still.paidAt, undefined);
  assert.equal(still.activationCode, undefined);
  assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM store_orders').c, 0);

  // 旧查单接口保持 PENDING，不会假到账
  const status = await call(env, 'GET', `/api/orders/status?orderNo=${legacyNo}&token=${legacyToken}`);
  assert.equal(status.status, 200);
  assert.equal(status.json.status, 'PENDING');
});

/* -------------------------------------------------------------------------- */
/* 5b. 核款凭据、跨单流水去重、expectedAmount 与生产上线清单                    */
/* -------------------------------------------------------------------------- */

section('5b. 核款凭据强制校验、流水去重、expectedAmount 与生产单品清单');

await test('confirm_paid 强制核款凭据：note/实收金额=应收/渠道/流水缺一不可，失败不改单不扣库存', async () => {
  const env = makeStoreEnv();
  await importStock(env, 'chatgpt-plus', ['EVIDENCE-STOCK-001']);
  const created = (await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, requestId: 'req-evidence-001' })).json;
  const base = {
    orderId: created.orderId,
    action: 'confirm_paid',
    note: '已核对转账截图',
    receivedAmount: 168,
    channel: 'wechat',
    reference: 'EVIDENCE-PAY-001',
    requestId: 'ev-base-invalid',
  };
  const invalidCases = [
    [{ ...base, note: '   ' }, 400, 'MISSING_PAYMENT_NOTE', 'note-empty'],
    [{ orderId: created.orderId, action: 'confirm_paid', note: '已确认收款', requestId: 'ev-1' }, 400, 'MISSING_RECEIVED_AMOUNT', 'ev-2'],
    [{ ...base, receivedAmount: 'abc' }, 400, 'INVALID_RECEIVED_AMOUNT', 'ev-3'],
    [{ ...base, receivedAmount: 0 }, 400, 'INVALID_RECEIVED_AMOUNT', 'ev-4'],
    [{ ...base, receivedAmount: 167.99 }, 409, 'RECEIVED_AMOUNT_MISMATCH', 'ev-5'],
    [{ ...base, channel: '   ' }, 400, 'MISSING_PAYMENT_CHANNEL', 'ev-6'],
    [{ ...base, channel: 123 }, 400, 'INVALID_PAYMENT_CHANNEL', 'ev-7'],
    [{ ...base, reference: '' }, 400, 'MISSING_PAYMENT_REFERENCE', 'ev-8'],
    [{ ...base, reference: 123 }, 400, 'INVALID_PAYMENT_REFERENCE', 'ev-9'],
  ];
  for (const [payload, status, code] of invalidCases) {
    assertNewError(await adminFulfill(env, payload), status, code);
  }
  // 所有失败请求均未改变订单/库存/事件
  const pendingRow = env.STORE_DB.row('SELECT * FROM store_orders WHERE order_id = ?', created.orderId);
  assert.equal(pendingRow.status, 'PENDING');
  assert.equal(pendingRow.paid_at, null);
  assert.equal(pendingRow.trade_no, null);
  assert.equal(env.STORE_DB.row(`SELECT COUNT(*) AS c FROM store_order_events WHERE order_id = ? AND action = 'confirm_paid'`, created.orderId).c, 0);
  assert.equal(env.STORE_DB.row(`SELECT COUNT(*) AS c FROM store_stock_codes WHERE sku_id='chatgpt-plus' AND status='AVAILABLE'`).c, 1);
  assert.deepEqual(await kvStock(env, 'chatgpt-plus'), ['EVIDENCE-STOCK-001']);

  // 正确凭据：空白裁剪、记录实收/渠道/流水与可追溯事件
  const ok = await adminFulfill(env, {
    ...base,
    note: '  已核对微信转账截图 2026-12-17  ',
    receivedAmount: '168.00',
    channel: '  wechat  ',
    reference: '  EVIDENCE-PAY-001  ',
    requestId: 'ev-ok',
  });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.status, 'PAID');
  assert.equal(ok.json.paidAmount, 168);
  assert.equal(ok.json.paymentChannel, 'wechat');
  assert.equal(ok.json.paymentReference, 'EVIDENCE-PAY-001');
  assert.equal(ok.json.tradeNo, 'EVIDENCE-PAY-001');
  assert.equal(ok.json.paymentConfirmedNote, '已核对微信转账截图 2026-12-17');
  const ev = ok.json.events.find((e) => e.action === 'confirm_paid');
  assert.equal(ev.source, undefined);
  assert.equal(ev.detail.source, 'manual_reconciliation');
  assert.equal(ev.detail.channel, 'wechat');
  assert.equal(ev.detail.reference, 'EVIDENCE-PAY-001');
  assert.equal(ev.detail.tradeNo, 'EVIDENCE-PAY-001');
  assert.equal(ev.detail.receivedAmountCents, 16800);
  assert.equal(ev.detail.expectedAmountCents, 16800);
  assert.equal(env.STORE_DB.row(`SELECT COUNT(*) AS c FROM store_stock_codes WHERE sku_id='chatgpt-plus' AND status='ALLOCATED'`).c, 1);
});

await test('跨订单流水号去重：同一 reference 不得为第二笔订单核款，重放首单请求仍幂等', async () => {
  const env = makeStoreEnv();
  await importStock(env, 'chatgpt-plus', ['DUP-STOCK-001', 'DUP-STOCK-002']);
  const first = (await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, requestId: 'req-dup-001' })).json;
  const second = (await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, requestId: 'req-dup-002' })).json;

  assert.ok(
    env.STORE_DB.row(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_store_orders_manual_trade_no'`),
    '迁移 0002 应创建人工订单 trade_no 唯一索引'
  );

  const firstConfirm = await adminFulfill(env, {
    orderId: first.orderId,
    action: 'confirm_paid',
    note: '首单核款',
    receivedAmount: 168,
    channel: 'bank',
    reference: 'DUP-FLOW-001',
    requestId: 'dup-confirm-1',
  });
  assert.equal(firstConfirm.status, 200, firstConfirm.text);
  const firstEvents = firstConfirm.json.events.length;

  // 不同订单复用同一流水号 → 409，且第二单仍 PENDING、未扣第二份库存
  assertNewError(
    await adminFulfill(env, {
      orderId: second.orderId,
      action: 'confirm_paid',
      note: '第二单复用流水',
      receivedAmount: 168,
      channel: 'bank',
      reference: 'DUP-FLOW-001',
      requestId: 'dup-confirm-2',
    }),
    409,
    'PAYMENT_REFERENCE_DUPLICATE'
  );
  assert.equal(env.STORE_DB.row('SELECT status FROM store_orders WHERE order_id = ?', second.orderId).status, 'PENDING');
  assert.equal(env.STORE_DB.row(`SELECT COUNT(*) AS c FROM store_stock_codes WHERE sku_id='chatgpt-plus' AND status='ALLOCATED'`).c, 1);
  assert.deepEqual(await kvStock(env, 'chatgpt-plus'), ['DUP-STOCK-002']);

  // 首单同 requestId 用同一流水重放：幂等不新增事件
  const replay = await adminFulfill(env, {
    orderId: first.orderId,
    action: 'confirm_paid',
    note: '首单核款',
    receivedAmount: 168,
    channel: 'bank',
    reference: 'DUP-FLOW-001',
    requestId: 'dup-confirm-1',
  });
  assert.equal(replay.status, 200, replay.text);
  assert.equal(replay.json.idempotent, true);
  assert.equal(replay.json.events.length, firstEvents);
  assert.equal(replay.json.paymentReference, 'DUP-FLOW-001');

  // 第二单换独立流水号可正常核款
  const okSecond = await adminFulfill(env, {
    orderId: second.orderId,
    action: 'confirm_paid',
    note: '第二单独立流水',
    receivedAmount: 168,
    channel: 'bank',
    reference: 'DUP-FLOW-002',
    requestId: 'dup-confirm-3',
  });
  assert.equal(okSecond.status, 200, okSecond.text);
  assert.equal(okSecond.json.tradeNo, 'DUP-FLOW-002');
  assert.equal(env.STORE_DB.row(`SELECT COUNT(*) AS c FROM store_stock_codes WHERE sku_id='chatgpt-plus' AND status='ALLOCATED'`).c, 2);
  // 失败请求号未被占用：同 requestId 换流水重试应成功（用新订单验证）
  const third = (await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, requestId: 'req-dup-003' })).json;
  await importStock(env, 'chatgpt-plus', ['DUP-STOCK-003']);
  assertNewError(
    await adminFulfill(env, {
      orderId: third.orderId,
      action: 'confirm_paid',
      note: '第三单冲突流水',
      receivedAmount: 168,
      channel: 'bank',
      reference: 'DUP-FLOW-002',
      requestId: 'dup-confirm-4',
    }),
    409,
    'PAYMENT_REFERENCE_DUPLICATE'
  );
  const thirdRetry = await adminFulfill(env, {
    orderId: third.orderId,
    action: 'confirm_paid',
    note: '第三单独立流水',
    receivedAmount: 168,
    channel: 'bank',
    reference: 'DUP-FLOW-003',
    requestId: 'dup-confirm-4',
  });
  assert.equal(thirdRetry.status, 200, thirdRetry.text);
  assert.equal(thirdRetry.json.tradeNo, 'DUP-FLOW-003');
});

await test('人工下单 expectedAmount（元）：落单前校验、匹配成功、不符/非法拒绝不落单、幂等重放与会员价', async () => {
  const env = makeStoreEnv();
  const beforeCount = env.STORE_DB.row('SELECT COUNT(*) AS c FROM store_orders').c;
  // 金额不符（服务端应付 168）→ 409，不落单
  assertNewError(
    await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, expectedAmount: 167.99, requestId: 'req-exp-mismatch' }),
    409,
    'EXPECTED_AMOUNT_MISMATCH'
  );
  assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM store_orders').c, beforeCount);
  // 非法金额 → 400
  for (const bad of ['abc', 0, -1, '1.234', true]) {
    assertNewError(
      await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, expectedAmount: bad, requestId: `req-exp-bad-${String(bad)}` }),
      400,
      'INVALID_EXPECTED_AMOUNT'
    );
  }
  // 失败请求号未被占用，可修正后成功落单（字符串两位小数）
  const ok = await manualOrder(env, {
    skuId: 'chatgpt-plus',
    quantity: 1,
    expectedAmount: '168.00',
    requestId: 'req-exp-mismatch',
  });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.amount, 168);
  assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM store_orders').c, beforeCount + 1);

  // 同 requestId 幂等：省略 expectedAmount 返回原单；给匹配值返回原单；给不符值 409
  const replayOmitted = await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, requestId: 'req-exp-mismatch' });
  assert.equal(replayOmitted.status, 200, replayOmitted.text);
  assert.equal(replayOmitted.json.orderId, ok.json.orderId);
  const replayMatch = await manualOrder(env, {
    skuId: 'chatgpt-plus',
    quantity: 1,
    expectedAmount: 168,
    requestId: 'req-exp-mismatch',
  });
  assert.equal(replayMatch.status, 200, replayMatch.text);
  assert.equal(replayMatch.json.orderId, ok.json.orderId);
  assertNewError(
    await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, expectedAmount: 138, requestId: 'req-exp-mismatch' }),
    409,
    'EXPECTED_AMOUNT_MISMATCH'
  );
  assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM store_orders').c, beforeCount + 1);

  // 会员价订单：expectedAmount 需等于会员价 138，传常规价 168 被拒
  const annual = (await manualOrder(env, { skuId: 'store-pro', quantity: 1, requestId: 'req-exp-annual' })).json;
  const paid = await adminFulfill(env, {
    orderId: annual.orderId,
    action: 'confirm_paid',
    note: '年卡核款',
    receivedAmount: 99,
    channel: 'alipay',
    reference: 'EXP-MEMBER-001',
    requestId: 'exp-member-confirm',
  });
  assert.equal(paid.status, 200, paid.text);
  const proof = `${annual.orderId}.${annual.queryToken}`;
  const countBeforeMember = env.STORE_DB.row('SELECT COUNT(*) AS c FROM store_orders').c;
  assertNewError(
    await manualOrder(env, {
      skuId: 'chatgpt-plus',
      quantity: 1,
      expectedAmount: 168,
      memberProof: proof,
      requestId: 'req-exp-member-bad',
    }),
    409,
    'EXPECTED_AMOUNT_MISMATCH'
  );
  assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM store_orders').c, countBeforeMember);
  const memberOk = await manualOrder(env, {
    skuId: 'chatgpt-plus',
    quantity: 1,
    expectedAmount: 138,
    memberProof: proof,
    requestId: 'req-exp-member-ok',
  });
  assert.equal(memberOk.status, 200, memberOk.text);
  assert.equal(memberOk.json.amount, 138);
});

await test('生产上线清单不接受通配符 *：仅精确 SKU 生效，未确认商品仍 403', async () => {
  const env = makeStoreEnv({
    ENVIRONMENT: 'production',
    PAYMENT_MODE: 'demo',
    MOCK_MODE: 'true',
    ALIPAY_APP_ID: '',
    ALIPAY_PRIVATE_KEY: '',
    ALIPAY_PUBLIC_KEY: '',
    ALIPAY_ENV: '',
    STORE_ONLINE_CONFIRMED_SKUS: '*',
  });
  const health = await call(env, 'GET', '/api/health');
  assert.equal(health.status, 200, health.text);
  assert.deepEqual(health.json.store.online.confirmedSkus, []);
  assert.equal(health.json.store.online.allowlistEnforced, true);
  for (const skuId of ['chatgpt-plus', 'store-pro', 'us-apple-gift']) {
    assertLegacyError(
      await call(env, 'POST', '/api/orders/create', { body: { skuId, quantity: 1 } }),
      403,
      'ONLINE_SKU_NOT_CONFIRMED'
    );
  }
  assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM store_orders').c, 0);

  // 通配符与精确值混用：仅精确 SKU 生效
  const mixed = makeStoreEnv({
    ENVIRONMENT: 'production',
    ALIPAY_APP_ID: '',
    ALIPAY_PRIVATE_KEY: '',
    ALIPAY_PUBLIC_KEY: '',
    ALIPAY_ENV: '',
    STORE_ONLINE_CONFIRMED_SKUS: '*, chatgpt-plus, chatgpt-plus, ,not a sku',
  });
  const mixedHealth = await call(mixed, 'GET', '/api/health');
  assert.deepEqual(mixedHealth.json.store.online.confirmedSkus, ['chatgpt-plus']);
  assertLegacyError(
    await call(mixed, 'POST', '/api/orders/create', { body: { skuId: 'claude-pro', quantity: 1 } }),
    403,
    'ONLINE_SKU_NOT_CONFIRMED'
  );
  // chatgpt-plus 已确认但未配置支付宝：进入支付配置校验而非 allowlist 拒绝
  const confirmed = await call(mixed, 'POST', '/api/orders/create', { body: { skuId: 'chatgpt-plus', quantity: 1 } });
  assert.equal(confirmed.status, 500, confirmed.text);
  assert.equal(confirmed.json.code, 'PAYMENT_NOT_CONFIGURED');
});

/* -------------------------------------------------------------------------- */
/* 6. 管理端订单列表分页                                                       */
/* -------------------------------------------------------------------------- */

section('6. 管理端订单游标分页');

await test('/api/admin/orders：22 单分页 20+2、无重复、nextCursor 游标稳定、状态筛选', async () => {
  const env = makeStoreEnv();
  const createdIds = [];
  for (let i = 1; i <= 22; i += 1) {
    const res = await manualOrder(env, {
      skuId: 'store-pro',
      quantity: 1,
      requestId: `req-page-${String(i).padStart(3, '0')}`,
    });
    assert.equal(res.status, 200, res.text);
    createdIds.push(res.json.orderId);
  }
  // 确认其中一单参与状态筛选
  await adminFulfill(env, {
    orderId: createdIds[0],
    action: 'confirm_paid',
    note: '分页核款',
    receivedAmount: 99,
    channel: 'wechat',
    reference: 'PAGE-CONFIRM-001',
    requestId: 'page-confirm-1',
  });

  const page1 = await call(env, 'POST', '/api/admin/orders', { headers: adminHeaders(), body: {} });
  assert.equal(page1.status, 200, page1.text);
  assert.equal(page1.json.orders.length, 20);
  assert.ok(page1.json.nextCursor);
  const ids1 = page1.json.orders.map((o) => o.orderId);
  assert.equal(new Set(ids1).size, 20);

  const page2 = await call(env, 'POST', '/api/admin/orders', {
    headers: adminHeaders(),
    body: { cursor: page1.json.nextCursor },
  });
  assert.equal(page2.status, 200, page2.text);
  assert.equal(page2.json.orders.length, 2);
  assert.equal(page2.json.nextCursor, undefined);
  const ids2 = page2.json.orders.map((o) => o.orderId);
  const all = [...ids1, ...ids2];
  assert.equal(new Set(all).size, 22);
  assert.deepEqual([...all].sort(), [...createdIds].sort());

  // 新订单插入后旧游标仍稳定（keyset 不受影响）
  const extra = await manualOrder(env, { skuId: 'store-pro', quantity: 1, requestId: 'req-page-extra' });
  assert.equal(extra.status, 200);
  const page2Again = await call(env, 'POST', '/api/admin/orders', {
    headers: adminHeaders(),
    body: { cursor: page1.json.nextCursor },
  });
  assert.deepEqual(page2Again.json.orders.map((o) => o.orderId), ids2);

  const paidList = await call(env, 'POST', '/api/admin/orders', { headers: adminHeaders(), body: { status: 'PAID' } });
  assert.equal(paidList.status, 200);
  assert.equal(paidList.json.orders.length, 1);
  assert.equal(paidList.json.orders[0].orderId, createdIds[0]);
  assert.equal(paidList.json.orders[0].events.find((e) => e.action === 'confirm_paid').note, '分页核款');
});

/* -------------------------------------------------------------------------- */
/* 汇总                                                                        */
/* -------------------------------------------------------------------------- */

console.log(`\n通过 ${passed} 项，失败 ${failed} 项`);
if (failed > 0) {
  console.error('\n失败明细：');
  for (const item of failures) {
    console.error(`- ${item.name}`);
    console.error(item.error && item.error.stack ? item.error.stack : item.error);
  }
  process.exitCode = 1;
} else {
  console.log('全部通过（PASS）');
}
