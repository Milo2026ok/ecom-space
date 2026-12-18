#!/usr/bin/env node
/**
 * workers/alipay-store-api Stage 1 后端专项隔离自测（item 41：飞书新单/低库存 1 秒推送 + 上游采购链接与成本毛利管理）：
 * - 0008_upstream_sourcing_and_feishu_notify.sql 幂等迁移与存量 15 表无损
 * - 未跑 0008 时只读降级不崩溃，写入 sourcing 返回 503 SOURCING_SCHEMA_NOT_READY
 * - store_sku_sourcing 四路由读写、局部更新、校验 400 与商品级毛利/毛利率精确核算
 * - 公开接口（catalog / terms / member-check / account/lookup / lookup / manual / orders）0 泄露采购链接与成本价
 * - 管理端订单列表/详情返回 sourcing、预估成本与预估毛利（含普通单与顺手加购年度会员组合单口径）
 * - 飞书 Webhook SSRF 白名单严格校验、GET 脱敏不回传明文凭据、Env Secret 兜底与开关语义
 * - 飞书 HMAC-SHA256 签名（timestamp + "\n" + secret）精确核验
 * - 支付宝异步回调（RSA2 验签）触发飞书付款卡片（含待充账号与上游采购按钮）+ 重放回调幂等不重复发
 * - 飞书 500 / 超时（AbortError）绝不阻塞支付宝回调返回 success，且失败日志严格脱敏
 * - 人工预约单（order_manual）、人工核款（confirm_paid）、低库存/缺货预警（low_stock）触发与去重
 * - 测试推送接口（POST /api/admin/notify/test）未配置 400、成功 200 与飞书业务错/网络错 502 日志
 * - 401 未鉴权 / CORS 403 / 405 方法限制
 * ---------------------------------------------------------------------------
 * 零外部依赖、零真实网络请求（node:sqlite 内存库 + MemoryKV + mock fetch）。
 * 运行：node workers/alipay-store-api/tests/upstream-feishu-notify-test.mjs
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import worker from '../src/index.ts';
import { buildNotifySignContent, signRsa2 } from '../src/alipay.ts';
import { computeFeishuSign, flushFeishuNotifications, maskFeishuWebhook } from '../src/feishu-notify.ts';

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
    console.error(`        ${error && error.stack ? error.stack.split('\n').slice(0, 12).join('\n        ') : error}`);
  }
}

function section(title) {
  console.log(`\n== ${title} ==`);
}

const MIGRATION_0001_SQL = readFileSync(new URL('../migrations/0001_store_core.sql', import.meta.url), 'utf8');
const MIGRATION_0002_SQL = readFileSync(new URL('../migrations/0002_manual_trade_no_unique.sql', import.meta.url), 'utf8');
const MIGRATION_0003_SQL = readFileSync(new URL('../migrations/0003_membership_codes.sql', import.meta.url), 'utf8');
const MIGRATION_0004_SQL = readFileSync(new URL('../migrations/0004_store_catalog_promo.sql', import.meta.url), 'utf8');
const MIGRATION_0005_SQL = readFileSync(new URL('../migrations/0005_store_contact_lookup_and_terms.sql', import.meta.url), 'utf8');
const MIGRATION_0006_SQL = readFileSync(new URL('../migrations/0006_member_quota_and_checkout.sql', import.meta.url), 'utf8');
const MIGRATION_0007_SQL = readFileSync(new URL('../migrations/0007_spu_multi_sku.sql', import.meta.url), 'utf8');
const MIGRATION_0008_SQL = readFileSync(
  new URL('../migrations/0008_upstream_sourcing_and_feishu_notify.sql', import.meta.url),
  'utf8'
);

const PRE_0008_SQL = [
  MIGRATION_0001_SQL,
  MIGRATION_0002_SQL,
  MIGRATION_0003_SQL,
  MIGRATION_0004_SQL,
  MIGRATION_0005_SQL,
  MIGRATION_0006_SQL,
  MIGRATION_0007_SQL,
].join('\n');
const FULL_SQL = [PRE_0008_SQL, MIGRATION_0008_SQL].join('\n');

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

class SqliteD1 {
  constructor(sql = FULL_SQL) {
    this.db = new DatabaseSync(':memory:');
    this.db.exec(sql);
  }

  prepare(sql) {
    return new SqliteStatement(this, sql);
  }

  async exec(sql) {
    this.db.exec(sql);
  }

  async batch(statements) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const results = [];
      for (const stmt of statements) {
        results.push(await stmt.run());
      }
      this.db.exec('COMMIT');
      return results;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw error;
    }
  }

  rows(sql, ...params) {
    return this.db.prepare(sql).all(...params.map(normalizeBindValue)).map((row) => ({ ...row }));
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
    if (!entry) return null;
    if (entry.expiresAt > 0 && entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  async put(key, value, options = {}) {
    const ttl = options && Number(options.expirationTtl) > 0 ? Number(options.expirationTtl) : 0;
    this.store.set(key, { value: String(value), expiresAt: ttl > 0 ? Date.now() + ttl * 1000 : 0 });
  }

  async delete(key) {
    this.store.delete(key);
  }

  async list(options = {}) {
    const prefix = options.prefix || '';
    const keys = [...this.store.keys()].filter((k) => k.startsWith(prefix)).sort();
    return { keys: keys.map((name) => ({ name })), list_complete: true, cursor: undefined };
  }
}

function generateRsaKeyPair() {
  return crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

const appKeys = generateRsaKeyPair();
const alipayKeys = generateRsaKeyPair();

const ADMIN_TOKEN = 'notify-sourcing-admin-token-2026';
const BASE = 'https://api.example.com';
const ALLOWED_ORIGIN = 'https://shop.example.com';
const EVIL_ORIGIN = 'https://evil.example.com';
const DEFAULT_IP = '198.51.100.41';
const VALID_FEISHU_WEBHOOK = 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-hook-token-9f8e7d6c';
const VALID_LARK_WEBHOOK = 'https://open.larksuite.com/open-apis/bot/v2/hook/lark-bot-token-abcd1234';
const VALID_SIGNING_SECRET = 'feishu-signing-secret-topsecret-2026';

function makeEnv(overrides = {}) {
  return {
    STORE_KV: new MemoryKV(),
    STORE_DB: new SqliteD1(FULL_SQL),
    PAYMENT_MODE: 'demo',
    PUBLIC_SITE_URL: 'https://shop.example.com',
    ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    ALLOWED_RETURN_ORIGINS: ALLOWED_ORIGIN,
    ADMIN_TOKEN,
    STORE_ONLINE_ENABLED: 'true',
    STORE_ONLINE_SKUS: '*',
    ...overrides,
  };
}

function makeSandboxEnv(overrides = {}) {
  return makeEnv({
    PAYMENT_MODE: 'sandbox',
    ALIPAY_ENV: 'sandbox',
    ALIPAY_APP_ID: '2021000000000041',
    ALIPAY_PRIVATE_KEY: appKeys.privateKey,
    ALIPAY_PUBLIC_KEY: alipayKeys.publicKey,
    WORKER_PUBLIC_URL: BASE,
    ...overrides,
  });
}

function adminHeaders(extra = {}) {
  return {
    Authorization: `Bearer ${ADMIN_TOKEN}`,
    Origin: ALLOWED_ORIGIN,
    ...extra,
  };
}

function createWaitUntilTracker() {
  const promises = [];
  return {
    ctx: {
      waitUntil(promise) {
        promises.push(Promise.resolve(promise));
      },
    },
    get count() {
      return promises.length;
    },
    async flush() {
      while (promises.length > 0) {
        const batch = promises.splice(0, promises.length);
        await Promise.allSettled(batch);
      }
      await flushFeishuNotifications();
    },
  };
}

async function call(env, method, path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (!headers.has('CF-Connecting-IP')) headers.set('CF-Connecting-IP', options.ip || DEFAULT_IP);
  let body;
  if (options.rawBody !== undefined) {
    body = options.rawBody;
  } else if (options.body !== undefined) {
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    body = JSON.stringify(options.body);
  }
  const req = new Request(`${BASE}${path}`, { method, headers, body });
  const res = await worker.fetch(req, env, options.ctx);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

async function postAlipayNotify(env, order, overrides = {}, ctx = undefined) {
  const params = {
    notify_id: `notify_${order.orderNo}_${Date.now()}`,
    notify_type: 'trade_status_sync',
    app_id: env.ALIPAY_APP_ID,
    out_trade_no: order.orderNo,
    trade_no: overrides.trade_no || `20261218220014${order.orderNo.slice(-8)}`,
    trade_status: overrides.trade_status || 'TRADE_SUCCESS',
    total_amount: overrides.total_amount || order.amount,
    gmt_payment: '2026-12-18 18:00:00',
    charset: 'utf-8',
    version: '1.0',
    sign_type: 'RSA2',
    ...overrides,
  };
  const content = buildNotifySignContent(params);
  params.sign = await signRsa2(content, alipayKeys.privateKey);
  const form = new URLSearchParams(params).toString();
  return call(env, 'POST', '/api/alipay/notify', {
    rawBody: form,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    ctx,
  });
}

async function withMockFetch(handler, fn) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const rawBody = typeof init.body === 'string' ? init.body : '';
    let jsonBody = null;
    try {
      jsonBody = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      jsonBody = null;
    }
    const record = { url, method: init.method || 'GET', headers: init.headers || {}, rawBody, jsonBody, signal: init.signal };
    calls.push(record);
    return handler(record, calls.length);
  };
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const FORBIDDEN_PUBLIC_KEYS = new Set([
  'sourcing',
  'upstreamUrl',
  'upstreamName',
  'costCents',
  'sourcingNote',
  'regularProfitCents',
  'regularMarginPct',
  'memberProfitCents',
  'memberMarginPct',
  'estimatedCostCents',
  'estimatedProfitCents',
  'estimatedProfitBasis',
]);

function assertNoForbiddenKeys(obj, pathLabel = '$') {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => assertNoForbiddenKeys(item, `${pathLabel}[${idx}]`));
    return;
  }
  for (const [k, v] of Object.entries(obj)) {
    assert.equal(FORBIDDEN_PUBLIC_KEYS.has(k), false, `公开接口泄露敏感字段 ${pathLabel}.${k}`);
    assertNoForbiddenKeys(v, `${pathLabel}.${k}`);
  }
}

function extractCardText(cardPayload) {
  assert.equal(cardPayload?.msg_type, 'interactive');
  const title = cardPayload?.card?.header?.title?.content || '';
  const elements = Array.isArray(cardPayload?.card?.elements) ? cardPayload.card.elements : [];
  const mdParts = elements
    .filter((el) => el.tag === 'div' && el.text?.content)
    .map((el) => el.text.content);
  const buttons = [];
  for (const el of elements) {
    if (el.tag === 'action' && Array.isArray(el.actions)) {
      for (const action of el.actions) {
        if (action.tag === 'button') {
          buttons.push({ text: action.text?.content || '', url: action.url || '' });
        }
      }
    }
  }
  return {
    template: cardPayload?.card?.header?.template || '',
    title,
    body: mdParts.join('\n'),
    buttons,
  };
}

/* -------------------------------------------------------------------------- */
/* 1. 0008 迁移幂等与存量 15 表无损 + 未迁移降级                                  */
/* -------------------------------------------------------------------------- */

section('1. 0008 幂等迁移、存量 15 表无损与旧库降级');

await test('0008 迁移幂等执行两次且存量 15 表（14 应用表 + D1 d1_migrations）结构与数据 100% 无损', async () => {
  const db = new SqliteD1(PRE_0008_SQL);
  const preTables = db
    .rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .map((r) => r.name);
  assert.equal(preTables.length, 14, `期望 0001~0007 共 14 张应用表（线上另含 d1_migrations 共 15 表），实际 ${preTables.length}: ${preTables.join(', ')}`);

  // 写入存量商品、人工订单、履约元数据与设置数据，验证 0008 不破坏任何既有行
  const env = makeEnv({ STORE_DB: db });
  const seedList = await call(env, 'GET', '/api/admin/products', { headers: adminHeaders() });
  assert.equal(seedList.status, 200);
  const preManual = await call(env, 'POST', '/api/store/manual', {
    body: {
      skuId: 'claude-pro',
      quantity: 1,
      requestId: 'req-pre0008-snapshot-1',
      contact: 'snapshot-before-0008@example.com',
      queryPassword: '1234',
      accountInfo: 'snapshot-account',
    },
  });
  assert.equal(preManual.status, 200, preManual.text);
  await flushFeishuNotifications();
  const preUpdate = await call(env, 'PUT', '/api/admin/products/chatgpt-plus', {
    headers: adminHeaders(),
    body: { subtitle: '0008 迁移前存量副标题', sortOrder: 7 },
  });
  assert.equal(preUpdate.status, 200, preUpdate.text);
  const beforeProductCount = db.row('SELECT COUNT(*) AS c FROM store_products').c;
  assert.ok(beforeProductCount >= 7);

  const snapshotAllPreTables = () => {
    const snap = new Map();
    for (const table of preTables) {
      const schema = db.row(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
        table
      )?.sql;
      const rows = db
        .rows(`SELECT * FROM "${table}"`)
        .map((row) => JSON.stringify(row))
        .sort();
      snap.set(table, { schema, rows });
    }
    return snap;
  };
  const beforeSnap = snapshotAllPreTables();
  assert.ok(beforeSnap.get('store_products').rows.length >= 7);
  assert.equal(beforeSnap.get('store_orders').rows.length, 1);
  assert.equal(beforeSnap.get('store_order_meta').rows.length, 1);
  assert.ok(beforeSnap.get('store_order_access').rows.length >= 1);
  assert.ok(beforeSnap.get('store_settings').rows.length >= 1);

  // 幂等应用 0008 两次
  await db.exec(MIGRATION_0008_SQL);
  await db.exec(MIGRATION_0008_SQL);

  const postTables = db
    .rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .map((r) => r.name);
  assert.equal(postTables.length, 16);
  for (const t of preTables) {
    assert.ok(postTables.includes(t), `存量表 ${t} 丢失`);
  }
  assert.ok(postTables.includes('store_sku_sourcing'));
  assert.ok(postTables.includes('store_notify_logs'));

  const indexes = db
    .rows("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'store_notify_logs'")
    .map((r) => r.name);
  assert.ok(indexes.includes('idx_store_notify_logs_created'));

  // 全部存量 14 张应用表（线上另含 D1 自带 d1_migrations，共 15 表）：表结构 SQL 与所有行逐表逐行完全一致
  const afterSnap = snapshotAllPreTables();
  for (const table of preTables) {
    assert.equal(
      afterSnap.get(table).schema,
      beforeSnap.get(table).schema,
      `存量表 ${table} 结构被 0008 改动`
    );
    assert.deepEqual(
      afterSnap.get(table).rows,
      beforeSnap.get(table).rows,
      `存量表 ${table} 数据被 0008 改动`
    );
  }
  const afterProductCount = db.row('SELECT COUNT(*) AS c FROM store_products').c;
  assert.equal(afterProductCount, beforeProductCount);
});

await test('未跑 0008 时只读降级不崩溃；无 sourcing 字段改品正常；写 sourcing 返回 503', async () => {
  const env = makeEnv({ STORE_DB: new SqliteD1(PRE_0008_SQL) });

  // 管理端商品列表只读降级
  const list = await call(env, 'GET', '/api/admin/products', { headers: adminHeaders() });
  assert.equal(list.status, 200, list.text);
  const first = list.json.products[0];
  assert.deepEqual(first.sourcing, {
    upstreamUrl: '',
    upstreamName: '',
    costCents: 0,
    sourcingNote: '',
    updatedAt: '',
  });
  assert.equal(first.regularProfitCents, null);
  assert.equal(first.regularMarginPct, null);
  assert.equal(first.memberProfitCents, null);
  assert.equal(first.memberMarginPct, null);

  // 未传 sourcing 字段更新商品照常成功
  const updateNoSourcing = await call(env, 'PUT', `/api/admin/products/${first.skuId}`, {
    headers: adminHeaders(),
    body: { subtitle: '旧库无 0008 也可正常编辑副标题' },
  });
  assert.equal(updateNoSourcing.status, 200, updateNoSourcing.text);

  // 传 sourcing 字段返回 503 SOURCING_SCHEMA_NOT_READY
  const updateWithSourcing = await call(env, 'PUT', `/api/admin/products/${first.skuId}`, {
    headers: adminHeaders(),
    body: { costYuan: 88.5 },
  });
  assert.equal(updateWithSourcing.status, 503);
  assert.equal(updateWithSourcing.json.code, 'SOURCING_SCHEMA_NOT_READY');

  // 飞书推送配置 GET 降级返回 recentLogs=[]
  const notifyCfg = await call(env, 'GET', '/api/admin/notify/config', { headers: adminHeaders() });
  assert.equal(notifyCfg.status, 200);
  assert.deepEqual(notifyCfg.json.recentLogs, []);

  // 管理端订单列表与详情只读降级
  const manual = await call(env, 'POST', '/api/store/manual', {
    body: {
      skuId: 'chatgpt-plus',
      quantity: 1,
      requestId: 'req-pre0008-manual-1',
      contact: 'legacy@example.com',
      queryPassword: '1234',
    },
  });
  assert.equal(manual.status, 200, manual.text);
  await flushFeishuNotifications();

  const orders = await call(env, 'POST', '/api/admin/console/orders', {
    headers: adminHeaders(),
    body: { source: 'store' },
  });
  assert.equal(orders.status, 200);
  const orderItem = orders.json.orders.find((o) => o.orderId === manual.json.orderId);
  assert.ok(orderItem);
  assert.equal(orderItem.sourcing, null);
  assert.equal(orderItem.estimatedCostCents, null);
  assert.equal(orderItem.estimatedProfitCents, null);
});

/* -------------------------------------------------------------------------- */
/* 2. store_sku_sourcing 读写、局部更新、校验与毛利/毛利率精确核算                */
/* -------------------------------------------------------------------------- */

section('2. 上游采购链接与成本毛利读写、局部更新与参数校验');

await test('商品读写（POST/PUT/upsert/SPU新增SKU）+ 局部更新不覆盖 + 毛利毛利率精确计算', async () => {
  const env = makeEnv();

  // 先通过 GET 触发默认种子
  const initList = await call(env, 'GET', '/api/admin/products', { headers: adminHeaders() });
  assert.equal(initList.status, 200);

  // 1) PUT /api/admin/products/:skuId 写入 sourcing（costCents）
  // chatgpt-plus 默认价 168.00（16800分），会员价 138.00（13800分），设成本 11500 分（115.00元）
  // 常规毛利 = 5300分，常规毛利率 = round(5300/16800 * 1000)/10 = 31.5%
  // 会员毛利 = 2300分，会员毛利率 = round(2300/13800 * 1000)/10 = 16.7%
  const putRes = await call(env, 'PUT', '/api/admin/products/chatgpt-plus', {
    headers: adminHeaders(),
    body: {
      upstreamUrl: 'https://supplier.example.com/item/chatgpt-plus?ref=vip',
      upstreamName: '星辰直充供货商',
      costCents: 11500,
      sourcingNote: '需核对买家邮箱，高峰期 20 分钟内到账',
    },
  });
  assert.equal(putRes.status, 200, putRes.text);
  assert.equal(putRes.json.product.sourcing.upstreamUrl, 'https://supplier.example.com/item/chatgpt-plus?ref=vip');
  assert.equal(putRes.json.product.sourcing.upstreamName, '星辰直充供货商');
  assert.equal(putRes.json.product.sourcing.costCents, 11500);
  assert.equal(putRes.json.product.sourcing.sourcingNote, '需核对买家邮箱，高峰期 20 分钟内到账');
  assert.ok(putRes.json.product.sourcing.updatedAt);
  assert.equal(putRes.json.product.regularProfitCents, 5300);
  assert.equal(putRes.json.product.regularMarginPct, 31.5);
  assert.equal(putRes.json.product.memberProfitCents, 2300);
  assert.equal(putRes.json.product.memberMarginPct, 16.7);

  // 2) 局部更新：POST /api/admin/products/upsert 不传任何 sourcing 字段 -> 保留已有采购信息
  const partialNoSourcing = await call(env, 'POST', '/api/admin/products/upsert', {
    headers: adminHeaders(),
    body: { skuId: 'chatgpt-plus', subtitle: '更新副标题不影响采购配置' },
  });
  assert.equal(partialNoSourcing.status, 200, partialNoSourcing.text);
  assert.equal(
    partialNoSourcing.json.product.sourcing.upstreamUrl,
    'https://supplier.example.com/item/chatgpt-plus?ref=vip'
  );
  assert.equal(partialNoSourcing.json.product.sourcing.costCents, 11500);

  // 3) 局部更新：只传 sourcingNote -> 保留 upstreamUrl / upstreamName / costCents
  const partialNote = await call(env, 'PUT', '/api/admin/products/chatgpt-plus', {
    headers: adminHeaders(),
    body: { sourcingNote: '仅更新备注' },
  });
  assert.equal(partialNote.status, 200);
  assert.equal(partialNote.json.product.sourcing.upstreamUrl, 'https://supplier.example.com/item/chatgpt-plus?ref=vip');
  assert.equal(partialNote.json.product.sourcing.upstreamName, '星辰直充供货商');
  assert.equal(partialNote.json.product.sourcing.costCents, 11500);
  assert.equal(partialNote.json.product.sourcing.sourcingNote, '仅更新备注');

  // 4) POST /api/admin/products 创建新商品（使用 costYuan）
  const createRes = await call(env, 'POST', '/api/admin/products', {
    headers: adminHeaders(),
    body: {
      skuId: 'new-tool-card',
      name: '效率工具月卡',
      priceCents: 10000,
      memberPriceCents: 8000,
      checkoutMode: 'online',
      fulfillmentKind: 'voucher_topup',
      upstreamUrl: 'http://vendor.example.org/sku/100',
      upstreamName: '批发卡盟',
      costYuan: '65.50',
      sourcingNote: '支持自动提卡',
    },
  });
  assert.equal(createRes.status, 200, createRes.text);
  assert.equal(createRes.json.product.sourcing.costCents, 6550);
  assert.equal(createRes.json.product.regularProfitCents, 3450);
  assert.equal(createRes.json.product.regularMarginPct, 34.5);
  // member: (8000 - 6550) / 8000 = 1450 / 8000 = 18.125% -> 18.1
  assert.equal(createRes.json.product.memberProfitCents, 1450);
  assert.equal(createRes.json.product.memberMarginPct, 18.1);

  // 5) POST /api/admin/spus/:spuId/skus 创建子规格附带 sourcing，并在 products 与 spuGroups[].skus[] 中同步可见
  const spuSkuRes = await call(env, 'POST', '/api/admin/spus/us-apple-gift/skus', {
    headers: adminHeaders(),
    body: {
      skuId: 'us-apple-gift-25',
      specLabel: '$25 美区礼品卡',
      priceCents: 19000,
      memberPriceCents: 17500,
      checkoutMode: 'online',
      fulfillmentKind: 'voucher_topup',
      upstreamUrl: 'https://gift-upstream.example.com/us-25',
      upstreamName: '美区直供通道',
      costYuan: 162.5,
      sourcingNote: '实时汇率波动',
    },
  });
  assert.equal(spuSkuRes.status, 200, spuSkuRes.text);
  assert.equal(spuSkuRes.json.product.sourcing.costCents, 16250);
  assert.equal(spuSkuRes.json.product.regularProfitCents, 2750);
  assert.equal(spuSkuRes.json.product.regularMarginPct, 14.5);
  assert.equal(spuSkuRes.json.product.memberProfitCents, 1250);
  assert.equal(spuSkuRes.json.product.memberMarginPct, 7.1);

  // 6) GET /api/admin/products 与 POST /api/admin/products/list 均返回 products 与 spuGroups[].skus[] 的 sourcing & margin
  const listPost = await call(env, 'POST', '/api/admin/products/list', {
    headers: adminHeaders(),
    body: {},
  });
  assert.equal(listPost.status, 200);
  const giftSpu = listPost.json.spuGroups.find((g) => g.spuId === 'us-apple-gift');
  assert.ok(giftSpu);
  const childSku = giftSpu.skus.find((s) => s.skuId === 'us-apple-gift-25');
  assert.ok(childSku);
  assert.equal(childSku.sourcing.upstreamUrl, 'https://gift-upstream.example.com/us-25');
  assert.equal(childSku.sourcing.costCents, 16250);
  assert.equal(childSku.regularProfitCents, 2750);

  // 7) 清空 upstreamUrl 与重置成本为 0 -> 毛利字段恢复 null
  const clearRes = await call(env, 'PUT', '/api/admin/products/new-tool-card', {
    headers: adminHeaders(),
    body: { upstreamUrl: '', costCents: 0 },
  });
  assert.equal(clearRes.status, 200);
  assert.equal(clearRes.json.product.sourcing.upstreamUrl, '');
  assert.equal(clearRes.json.product.sourcing.costCents, 0);
  assert.equal(clearRes.json.product.regularProfitCents, null);
  assert.equal(clearRes.json.product.regularMarginPct, null);
  assert.equal(clearRes.json.product.memberProfitCents, null);
  assert.equal(clearRes.json.product.memberMarginPct, null);

  // 8) 删除商品时级联清理 store_sku_sourcing
  const delRes = await call(env, 'POST', '/api/admin/products/delete', {
    headers: adminHeaders(),
    body: { skuId: 'new-tool-card' },
  });
  assert.equal(delRes.status, 200);
  assert.equal(env.STORE_DB.row('SELECT * FROM store_sku_sourcing WHERE sku_id = ?', 'new-tool-card'), null);
});

await test('sourcing 字段校验：非法 upstreamUrl / costCents / costYuan / 超长字段均返回 400', async () => {
  const env = makeEnv();
  await call(env, 'GET', '/api/admin/products', { headers: adminHeaders() });

  const badUrls = [
    'javascript:alert(1)',
    'ftp://supplier.example.com/a',
    'not-a-url',
    'https://user:pass@supplier.example.com/a',
    `https://supplier.example.com/${'a'.repeat(500)}`,
    'https://supplier.example.com/a b',
    12345,
  ];
  for (const upstreamUrl of badUrls) {
    const res = await call(env, 'PUT', '/api/admin/products/chatgpt-plus', {
      headers: adminHeaders(),
      body: { upstreamUrl },
    });
    assert.equal(res.status, 400, `期望非法 upstreamUrl=${String(upstreamUrl)} 返回 400`);
    assert.equal(res.json.code, 'INVALID_UPSTREAM_URL');
  }

  const badCosts = [
    { costCents: -1 },
    { costCents: 12.5 },
    { costCents: '100' },
    { costCents: 1e20 },
    { costYuan: -5 },
    { costYuan: '12.345' },
    { costYuan: 'abc' },
    { costYuan: '' },
    { costYuan: 1e300 },
    { costYuan: Number.MAX_SAFE_INTEGER },
  ];
  for (const body of badCosts) {
    const res = await call(env, 'PUT', '/api/admin/products/chatgpt-plus', {
      headers: adminHeaders(),
      body,
    });
    assert.equal(res.status, 400, `期望非法成本 ${JSON.stringify(body)} 返回 400`);
    assert.equal(res.json.code, 'INVALID_COST_PRICE');
  }

  const longName = await call(env, 'PUT', '/api/admin/products/chatgpt-plus', {
    headers: adminHeaders(),
    body: { upstreamName: 'A'.repeat(65) },
  });
  assert.equal(longName.status, 400);
  assert.equal(longName.json.code, 'INVALID_UPSTREAM_NAME');

  const longNote = await call(env, 'PUT', '/api/admin/products/chatgpt-plus', {
    headers: adminHeaders(),
    body: { sourcingNote: 'B'.repeat(301) },
  });
  assert.equal(longNote.status, 400);
  assert.equal(longNote.json.code, 'INVALID_SOURCING_NOTE');
});

/* -------------------------------------------------------------------------- */
/* 3. 公开接口 0 泄露红线验证                                                   */
/* -------------------------------------------------------------------------- */

section('3. 公开接口 0 泄露采购链接与成本毛利（安全红线）');

await test('所有公开接口（catalog/terms/member-check/account-lookup/lookup/manual/orders）0 泄露', async () => {
  const env = makeEnv();
  const SECRET_URL = 'https://internal-wholesale.secret.example/sku/99999';
  const SECRET_SUPPLIER = 'SECRET_SUPPLIER_ALPHA_999';
  const SECRET_NOTE = 'SECRET_MARGIN_NOTE_DO_NOT_EXPOSE';

  // 给多个 SKU 及子规格配置敏感采购信息
  const put1 = await call(env, 'PUT', '/api/admin/products/chatgpt-plus', {
    headers: adminHeaders(),
    body: {
      checkoutMode: 'online',
      upstreamUrl: SECRET_URL,
      upstreamName: SECRET_SUPPLIER,
      costYuan: 98.76,
      sourcingNote: SECRET_NOTE,
    },
  });
  assert.equal(put1.status, 200);

  const put2 = await call(env, 'POST', '/api/admin/spus/us-apple-gift/skus', {
    headers: adminHeaders(),
    body: {
      skuId: 'us-apple-gift-50',
      specLabel: '$50 美区礼品卡',
      priceCents: 36000,
      memberPriceCents: 34000,
      checkoutMode: 'online',
      fulfillmentKind: 'voucher_topup',
      upstreamUrl: SECRET_URL,
      upstreamName: SECRET_SUPPLIER,
      costYuan: 310.12,
      sourcingNote: SECRET_NOTE,
    },
  });
  assert.equal(put2.status, 200, put2.text);

  // 同时给 manual 模式商品 claude-pro 也配置敏感采购信息，便于测 /api/store/manual
  const putManual = await call(env, 'PUT', '/api/admin/products/claude-pro', {
    headers: adminHeaders(),
    body: {
      checkoutMode: 'manual',
      upstreamUrl: SECRET_URL,
      upstreamName: SECRET_SUPPLIER,
      costYuan: 98.76,
      sourcingNote: SECRET_NOTE,
    },
  });
  assert.equal(putManual.status, 200);

  // 导入库存以便创建在线订单
  await call(env, 'POST', '/api/admin/stock/import', {
    headers: adminHeaders(),
    body: { skuId: 'chatgpt-plus', codes: ['VOUCHER-PUB-1', 'VOUCHER-PUB-2'] },
  });

  // 创建人工预约单与在线订单
  const manual = await call(env, 'POST', '/api/store/manual', {
    body: {
      skuId: 'claude-pro',
      quantity: 1,
      requestId: 'req-pub-manual-1',
      contact: 'buyer-pub@example.com',
      queryPassword: '5678',
      accountInfo: 'my-claude@example.com',
    },
  });
  assert.equal(manual.status, 200, manual.text);

  const online = await call(env, 'POST', '/api/orders/create', {
    body: {
      skuId: 'chatgpt-plus',
      bizType: 'store',
      quantity: 1,
      contact: 'buyer-pub@example.com',
      queryPassword: '5678',
    },
  });
  assert.equal(online.status, 200, online.text);

  const publicResponses = [
    ['GET /api/store/catalog', await call(env, 'GET', '/api/store/catalog', { headers: { Origin: ALLOWED_ORIGIN } })],
    ['GET /api/store/terms', await call(env, 'GET', '/api/store/terms', { headers: { Origin: ALLOWED_ORIGIN } })],
    ['GET /api/health', await call(env, 'GET', '/api/health', { headers: { Origin: ALLOWED_ORIGIN } })],
    [
      'POST /api/store/checkout/member-check',
      await call(env, 'POST', '/api/store/checkout/member-check', {
        headers: { Origin: ALLOWED_ORIGIN },
        body: { skuId: 'chatgpt-plus', quantity: 1, contact: 'buyer-pub@example.com', queryPassword: '5678' },
      }),
    ],
    [
      'POST /api/store/account/lookup',
      await call(env, 'POST', '/api/store/account/lookup', {
        headers: { Origin: ALLOWED_ORIGIN },
        body: { contact: 'buyer-pub@example.com', queryPassword: '5678' },
      }),
    ],
    [
      'POST /api/store/lookup',
      await call(env, 'POST', '/api/store/lookup', {
        body: { orderId: manual.json.orderId, queryToken: manual.json.queryToken },
      }),
    ],
    [
      'GET /api/orders/status',
      await call(
        env,
        'GET',
        `/api/orders/status?orderNo=${encodeURIComponent(online.json.orderNo)}&token=${encodeURIComponent(online.json.queryToken)}`
      ),
    ],
    ['POST /api/store/manual', manual],
    ['POST /api/orders/create', online],
  ];

  for (const [label, res] of publicResponses) {
    assert.equal(res.status, 200, `${label} 应返回 200: ${res.text}`);
    assertNoForbiddenKeys(res.json, label);
    assert.equal(res.text.includes(SECRET_URL), false, `${label} 泄露了 upstreamUrl`);
    assert.equal(res.text.includes(SECRET_SUPPLIER), false, `${label} 泄露了 upstreamName`);
    assert.equal(res.text.includes(SECRET_NOTE), false, `${label} 泄露了 sourcingNote`);
    assert.equal(res.text.includes('9876'), false, `${label} 泄露了 costCents`);
  }
  await flushFeishuNotifications();
});

/* -------------------------------------------------------------------------- */
/* 4. 管理端订单视图：关联上游链接与预估成本/毛利                                 */
/* -------------------------------------------------------------------------- */

section('4. 管理端订单列表与详情关联上游链接及预估毛利');

await test('普通单与含加购年度会员组合单均按清晰口径返回 sourcing 与 estimatedCost/Profit', async () => {
  const env = makeEnv();
  await call(env, 'GET', '/api/admin/products', { headers: adminHeaders() });

  // 设置 chatgpt-plus 成本 100.00 元（10000 分），常规价 168.00 元，会员价 138.00 元
  const put = await call(env, 'PUT', '/api/admin/products/chatgpt-plus', {
    headers: adminHeaders(),
    body: {
      upstreamUrl: 'https://vendor.example.com/gpt-plus',
      upstreamName: 'GPT官方直充',
      costCents: 10000,
      sourcingNote: '工作日秒处理',
    },
  });
  assert.equal(put.status, 200);

  // 1) 普通人工订单（quantity = 2，常规价 168 * 2 = 33600 分）
  const normalOrder = await call(env, 'POST', '/api/store/manual', {
    body: {
      skuId: 'chatgpt-plus',
      quantity: 2,
      requestId: 'req-profit-normal-1',
      contact: 'order-profit@example.com',
      queryPassword: '1122',
    },
  });
  assert.equal(normalOrder.status, 200, normalOrder.text);

  // 2) 含顺手加购年度会员组合单（quantity = 1，会员价 13800 + 年卡 9900 = 23700 分）
  const bundleOrder = await call(env, 'POST', '/api/store/manual', {
    body: {
      skuId: 'chatgpt-plus',
      quantity: 1,
      requestId: 'req-profit-bundle-1',
      includeMembership: true,
      contact: 'bundle-profit@example.com',
      queryPassword: '3344',
    },
  });
  assert.equal(bundleOrder.status, 200, bundleOrder.text);

  // 3) 未配置 sourcing 的商品订单
  const noSourcingOrder = await call(env, 'POST', '/api/store/manual', {
    body: {
      skuId: 'claude-pro',
      quantity: 1,
      requestId: 'req-profit-nosrc-1',
      contact: 'nosrc@example.com',
      queryPassword: '5566',
    },
  });
  assert.equal(noSourcingOrder.status, 200, noSourcingOrder.text);
  await flushFeishuNotifications();

  // 检查 POST /api/admin/console/orders
  const consoleList = await call(env, 'POST', '/api/admin/console/orders', {
    headers: adminHeaders(),
    body: { source: 'store' },
  });
  assert.equal(consoleList.status, 200);

  const normalItem = consoleList.json.orders.find((o) => o.orderId === normalOrder.json.orderId);
  assert.ok(normalItem);
  assert.equal(normalItem.sourcing.upstreamUrl, 'https://vendor.example.com/gpt-plus');
  assert.equal(normalItem.sourcing.costCents, 10000);
  assert.equal(normalItem.estimatedCostCents, 20000);
  assert.equal(normalItem.estimatedProfitCents, 13600); // 33600 - 20000
  assert.equal(normalItem.estimatedProfitBasis, 'order');

  const bundleItem = consoleList.json.orders.find((o) => o.orderId === bundleOrder.json.orderId);
  assert.ok(bundleItem);
  assert.equal(bundleItem.estimatedCostCents, 10000);
  assert.equal(bundleItem.estimatedProfitCents, 3800); // 商品部分 13800 - 10000（剔除 9900 年卡）
  assert.equal(bundleItem.estimatedProfitBasis, 'product');

  const noSrcItem = consoleList.json.orders.find((o) => o.orderId === noSourcingOrder.json.orderId);
  assert.ok(noSrcItem);
  assert.equal(noSrcItem.sourcing, null);
  assert.equal(noSrcItem.estimatedCostCents, null);
  assert.equal(noSrcItem.estimatedProfitCents, null);

  // 检查 POST /api/admin/console/order-detail 详情
  const detail = await call(env, 'POST', '/api/admin/console/order-detail', {
    headers: adminHeaders(),
    body: { orderId: bundleOrder.json.orderId },
  });
  assert.equal(detail.status, 200);
  assert.equal(detail.json.order.sourcing.upstreamUrl, 'https://vendor.example.com/gpt-plus');
  assert.equal(detail.json.order.estimatedCostCents, 10000);
  assert.equal(detail.json.order.estimatedProfitCents, 3800);
  assert.equal(detail.json.order.estimatedProfitBasis, 'product');

  // 检查 POST /api/admin/orders 列表同样携带 sourcing 与预估毛利
  const adminOrders = await call(env, 'POST', '/api/admin/orders', {
    headers: adminHeaders(),
    body: {},
  });
  assert.equal(adminOrders.status, 200);
  const aoNormal = adminOrders.json.orders.find((o) => o.orderId === normalOrder.json.orderId);
  assert.equal(aoNormal.estimatedCostCents, 20000);
  assert.equal(aoNormal.estimatedProfitCents, 13600);
});

/* -------------------------------------------------------------------------- */
/* 5. 飞书推送配置、SSRF 白名单、脱敏、Env 兜底与签名算法                         */
/* -------------------------------------------------------------------------- */

section('5. 飞书推送配置、SSRF 防护、凭据脱敏与 HMAC-SHA256 签名');

await test('SSRF 白名单严格拦截非法域名/HTTP/内网IP/凭据/端口/查询串/路径穿越', async () => {
  const env = makeEnv();
  const rejected = [
    'http://open.feishu.cn/open-apis/bot/v2/hook/abc12345',
    'https://evil.example.com/open-apis/bot/v2/hook/abc12345',
    'https://open.feishu.cn.evil.com/open-apis/bot/v2/hook/abc12345',
    'https://127.0.0.1/open-apis/bot/v2/hook/abc12345',
    'https://169.254.169.254/open-apis/bot/v2/hook/abc12345',
    'https://10.0.0.1/open-apis/bot/v2/hook/abc12345',
    'https://[::1]/open-apis/bot/v2/hook/abc12345',
    'https://user:pass@open.feishu.cn/open-apis/bot/v2/hook/abc12345',
    'https://open.feishu.cn:8443/open-apis/bot/v2/hook/abc12345',
    'https://open.feishu.cn/open-apis/bot/v2/hook/abc12345?foo=bar',
    'https://open.feishu.cn/open-apis/bot/v2/hook/abc12345#frag',
    'https://open.feishu.cn/open-apis/bot/v2/hook/',
    'https://open.feishu.cn/open-apis/bot/v2/hook/abc/def',
    'https://open.feishu.cn/open-apis/other/abc12345',
    'not-a-url',
  ];

  for (const webhookUrl of rejected) {
    const res = await call(env, 'PUT', '/api/admin/notify/config', {
      headers: adminHeaders(),
      body: { webhookUrl },
    });
    assert.equal(res.status, 400, `期望拒绝非法 Webhook=${webhookUrl}，实际 ${res.status}`);
    assert.equal(res.json.code, 'INVALID_FEISHU_WEBHOOK_URL');
  }

  // 飞书与 Lark 合法地址均放行
  const okFeishu = await call(env, 'PUT', '/api/admin/notify/config', {
    headers: adminHeaders(),
    body: { webhookUrl: VALID_FEISHU_WEBHOOK, signingSecret: VALID_SIGNING_SECRET },
  });
  assert.equal(okFeishu.status, 200, okFeishu.text);
  assert.equal(okFeishu.json.config.webhookConfigured, true);
  assert.equal(okFeishu.json.config.enabled, true);
  assert.equal(okFeishu.json.config.source, 'settings');
  assert.equal(okFeishu.json.config.hasSigningSecret, true);
  assert.equal(okFeishu.json.config.webhookMasked, 'https://open.feishu.cn/open-apis/bot/v2/hook/****7d6c');
  // 严格脱敏：响应绝不包含完整 Webhook 或签名密钥明文
  assert.equal(okFeishu.text.includes(VALID_FEISHU_WEBHOOK), false);
  assert.equal(okFeishu.text.includes('secret-hook-token'), false);
  assert.equal(okFeishu.text.includes(VALID_SIGNING_SECRET), false);

  const okLark = await call(env, 'POST', '/api/admin/notify/config/update', {
    headers: adminHeaders(),
    body: { webhookUrl: VALID_LARK_WEBHOOK },
  });
  assert.equal(okLark.status, 200, okLark.text);
  assert.equal(okLark.json.config.webhookMasked, 'https://open.larksuite.com/open-apis/bot/v2/hook/****1234');
  assert.equal(okLark.text.includes(VALID_LARK_WEBHOOK), false);

  // 短 token 不泄露完整 token
  assert.equal(
    maskFeishuWebhook('https://open.feishu.cn/open-apis/bot/v2/hook/abc'),
    'https://open.feishu.cn/open-apis/bot/v2/hook/****'
  );

  // GET /api/admin/notify/config 与 POST /api/admin/notify/config/get 均严格脱敏
  for (const [m, p] of [
    ['GET', '/api/admin/notify/config'],
    ['POST', '/api/admin/notify/config/get'],
  ]) {
    const res = await call(env, m, p, { headers: adminHeaders(), body: m === 'POST' ? {} : undefined });
    assert.equal(res.status, 200);
    assert.equal(res.json.config.webhookMasked, 'https://open.larksuite.com/open-apis/bot/v2/hook/****1234');
    assert.equal(res.json.config.hasSigningSecret, true);
    assert.equal(res.text.includes(VALID_LARK_WEBHOOK), false);
    assert.equal(res.text.includes(VALID_SIGNING_SECRET), false);
  }

  // /api/admin/settings/get 绝不泄露 store_settings 中的 feishu_notify_config
  const settingsRes = await call(env, 'POST', '/api/admin/settings/get', {
    headers: adminHeaders(),
    body: {},
  });
  assert.equal(settingsRes.status, 200);
  assert.equal(settingsRes.text.includes('feishu_notify_config'), false);
  assert.equal(settingsRes.text.includes(VALID_LARK_WEBHOOK), false);
  assert.equal(settingsRes.text.includes(VALID_SIGNING_SECRET), false);
});

await test('Env Secret 兜底、source 标识、子开关局部更新不误关总开关、clearWebhook/clearSigningSecret', async () => {
  const env = makeEnv({
    FEISHU_BOT_WEBHOOK_URL: VALID_FEISHU_WEBHOOK,
    FEISHU_BOT_SIGNING_SECRET: VALID_SIGNING_SECRET,
  });

  // 初始回退 Env Secret
  const init = await call(env, 'GET', '/api/admin/notify/config', { headers: adminHeaders() });
  assert.equal(init.status, 200);
  assert.equal(init.json.config.source, 'env');
  assert.equal(init.json.config.enabled, true);
  assert.equal(init.json.config.webhookConfigured, true);
  assert.equal(init.json.config.hasSigningSecret, true);
  assert.equal(init.json.config.webhookMasked, 'https://open.feishu.cn/open-apis/bot/v2/hook/****7d6c');
  assert.equal(init.text.includes(VALID_FEISHU_WEBHOOK), false);
  assert.equal(init.text.includes(VALID_SIGNING_SECRET), false);

  // 仅关闭 notifyOnLowStock，不传 enabled -> 绝不误关总开关
  const toggleSub = await call(env, 'PUT', '/api/admin/notify/config', {
    headers: adminHeaders(),
    body: { notifyOnLowStock: false },
  });
  assert.equal(toggleSub.status, 200);
  assert.equal(toggleSub.json.config.source, 'env');
  assert.equal(toggleSub.json.config.enabled, true);
  assert.equal(toggleSub.json.config.notifyOnLowStock, false);
  assert.equal(toggleSub.json.config.notifyOnPaid, true);

  // settings 配置覆盖 env
  const override = await call(env, 'PUT', '/api/admin/notify/config', {
    headers: adminHeaders(),
    body: { webhookUrl: VALID_LARK_WEBHOOK, signingSecret: 'settings-secret-8888' },
  });
  assert.equal(override.status, 200);
  assert.equal(override.json.config.source, 'settings');
  assert.equal(override.json.config.webhookMasked, 'https://open.larksuite.com/open-apis/bot/v2/hook/****1234');
  assert.equal(override.json.config.hasSigningSecret, true);

  // clearSigningSecret 清空 settings 签名密钥
  const clearSecret = await call(env, 'PUT', '/api/admin/notify/config', {
    headers: adminHeaders(),
    body: { clearSigningSecret: true },
  });
  assert.equal(clearSecret.status, 200);
  assert.equal(clearSecret.json.config.source, 'settings');
  assert.equal(clearSecret.json.config.hasSigningSecret, false);

  // clearWebhook 清空 settings webhook 后自动回退 env
  const clearHook = await call(env, 'PUT', '/api/admin/notify/config', {
    headers: adminHeaders(),
    body: { clearWebhook: true },
  });
  assert.equal(clearHook.status, 200);
  assert.equal(clearHook.json.config.source, 'env');
  assert.equal(clearHook.json.config.hasSigningSecret, true);
});

await test('飞书 HMAC-SHA256 加签算法与官方规范（Node crypto createHmac）逐字节一致', async () => {
  const ts = '1766048400';
  const secret = 'feishu-bot-secret-xyz-123';
  const expected = crypto.createHmac('sha256', `${ts}\n${secret}`).update('').digest('base64');
  const actual = await computeFeishuSign(ts, secret);
  assert.equal(actual, expected);
});

/* -------------------------------------------------------------------------- */
/* 6. 支付回调、重放去重、超时代充卡片与 500/超时绝不阻塞收款主流程               */
/* -------------------------------------------------------------------------- */

section('6. 支付宝异步回调推送、幂等去重与故障容错');

await test('支付宝异步回调触发绿头付款卡片（含签名/待充账号/毛利/上游采购按钮）+ 重放幂等不重发', async () => {
  const env = makeSandboxEnv();
  await call(env, 'GET', '/api/admin/products', { headers: adminHeaders() });

  // 配置飞书 Webhook + 签名密钥
  await call(env, 'PUT', '/api/admin/notify/config', {
    headers: adminHeaders(),
    body: { webhookUrl: VALID_FEISHU_WEBHOOK, signingSecret: VALID_SIGNING_SECRET, enabled: true },
  });

  // 给 chatgpt-plus 配置上游链接与成本，开启在线收款，并导入代充凭证库存
  const upstreamUrl = 'https://supplier.example.com/gpt-plus-order';
  await call(env, 'PUT', '/api/admin/products/chatgpt-plus', {
    headers: adminHeaders(),
    body: {
      checkoutMode: 'online',
      upstreamUrl,
      upstreamName: 'GPT直充渠道',
      costCents: 10800,
      sourcingNote: '注意邮箱大小写',
    },
  });
  await call(env, 'POST', '/api/admin/stock/import', {
    headers: adminHeaders(),
    body: { skuId: 'chatgpt-plus', codes: ['VOUCHER-GPT-001', 'VOUCHER-GPT-002', 'VOUCHER-GPT-003', 'VOUCHER-GPT-004', 'VOUCHER-GPT-005', 'VOUCHER-GPT-006', 'VOUCHER-GPT-007'] },
  });

  // 创建在线订单（带待充账号 accountInfo）
  const created = await call(env, 'POST', '/api/orders/create', {
    body: {
      skuId: 'chatgpt-plus',
      bizType: 'store',
      quantity: 1,
      contact: 'vip-buyer@example.com',
      queryPassword: '2468',
      accountInfo: 'target-openai-account@gmail.com',
    },
  });
  assert.equal(created.status, 200, created.text);

  const tracker = createWaitUntilTracker();
  await withMockFetch(
    async () =>
      new Response(JSON.stringify({ code: 0, msg: 'success' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    async (fetchCalls) => {
      // 首次支付宝异步通知
      const notify1 = await postAlipayNotify(env, created.json, {}, tracker.ctx);
      assert.equal(notify1.status, 200);
      assert.equal(notify1.text, 'success');
      assert.ok(tracker.count >= 1, '应通过 ctx.waitUntil 非阻塞调度飞书推送');
      await tracker.flush();

      assert.equal(fetchCalls.length, 1, `应恰好触发 1 次飞书付款卡片，实际 ${fetchCalls.length}`);
      const req = fetchCalls[0];
      assert.equal(req.url, VALID_FEISHU_WEBHOOK);
      assert.equal(req.method, 'POST');

      // 校验顶层 timestamp + sign 签名
      assert.match(String(req.jsonBody.timestamp || ''), /^\d{10}$/);
      const expectedSign = crypto
        .createHmac('sha256', `${req.jsonBody.timestamp}\n${VALID_SIGNING_SECRET}`)
        .update('')
        .digest('base64');
      assert.equal(req.jsonBody.sign, expectedSign);

      // 校验交互卡片内容
      const card = extractCardText(req.jsonBody);
      assert.equal(card.template, 'green');
      assert.ok(card.title.includes('新订单已付款'));
      assert.ok(card.title.includes('168.00'));
      assert.ok(card.body.includes(created.json.orderNo));
      assert.ok(card.body.includes('vip-buyer@example.com'));
      assert.ok(card.body.includes('target-openai-account@gmail.com'));
      assert.ok(card.body.includes('¥108.00'));
      assert.ok(card.body.includes('¥60.00'));
      assert.ok(card.body.includes('待人工代充'));
      assert.ok(card.body.includes('Asia/Shanghai'));
      assert.equal(card.buttons.length, 1);
      assert.equal(card.buttons[0].text, '前往上游采购');
      assert.equal(card.buttons[0].url, upstreamUrl);

      // 重放支付宝异步通知：必须返回 success 且绝不重复推送飞书
      const notify2 = await postAlipayNotify(env, created.json, {}, tracker.ctx);
      assert.equal(notify2.status, 200);
      assert.equal(notify2.text, 'success');
      await tracker.flush();
      assert.equal(fetchCalls.length, 1, '重放支付宝回调不得重复推送飞书');
    }
  );

  // 检查审计日志表
  const logRow = env.STORE_DB.row(
    'SELECT * FROM store_notify_logs WHERE dedup_key = ?',
    `paid:${created.json.orderNo}`
  );
  assert.ok(logRow);
  assert.equal(logRow.event_type, 'order_paid');
  assert.equal(logRow.status, 'sent');
  assert.equal(logRow.http_status, 200);
});

await test('飞书 500 与超时（AbortError）绝不阻塞支付宝回调返回 success，且失败日志严格脱敏', async () => {
  const env = makeSandboxEnv();
  await call(env, 'GET', '/api/admin/products', { headers: adminHeaders() });
  await call(env, 'PUT', '/api/admin/notify/config', {
    headers: adminHeaders(),
    body: { webhookUrl: VALID_FEISHU_WEBHOOK, signingSecret: VALID_SIGNING_SECRET, enabled: true },
  });
  await call(env, 'POST', '/api/admin/stock/import', {
    headers: adminHeaders(),
    body: { skuId: 'cursor-pro', codes: ['CURSOR-1', 'CURSOR-2', 'CURSOR-3', 'CURSOR-4', 'CURSOR-5', 'CURSOR-6', 'CURSOR-7', 'CURSOR-8'] },
  });
  await call(env, 'PUT', '/api/admin/products/cursor-pro', {
    headers: adminHeaders(),
    body: { checkoutMode: 'online', fulfillmentKind: 'voucher_topup' },
  });

  // 场景 A：飞书返回 HTTP 500（响应体故意包含敏感 token 与 secret）
  const order500 = await call(env, 'POST', '/api/orders/create', {
    body: { skuId: 'cursor-pro', bizType: 'store', quantity: 1, contact: 'err500@example.com', queryPassword: '1234' },
  });
  assert.equal(order500.status, 200, order500.text);

  const trackerA = createWaitUntilTracker();
  await withMockFetch(
    async () =>
      new Response(
        JSON.stringify({
          msg: `upstream crash at ${VALID_FEISHU_WEBHOOK} with ${VALID_SIGNING_SECRET}`,
        }),
        { status: 500, headers: { 'Content-Type': 'application/json' } }
      ),
    async () => {
      const notify = await postAlipayNotify(env, order500.json, {}, trackerA.ctx);
      assert.equal(notify.status, 200);
      assert.equal(notify.text, 'success');
      await trackerA.flush();
    }
  );

  // 订单仍必须 100% 完成支付与发码（voucher_topup 发代充凭证进入 PENDING_FULFILLMENT）
  const dbOrderA = env.STORE_DB.row('SELECT status, fulfillment_status, voucher_code FROM store_orders WHERE order_id = ?', order500.json.orderNo);
  assert.equal(dbOrderA.status, 'PAID');
  assert.equal(dbOrderA.fulfillment_status, 'PENDING_FULFILLMENT');
  assert.ok(dbOrderA.voucher_code);

  const logA = env.STORE_DB.row('SELECT * FROM store_notify_logs WHERE dedup_key = ?', `paid:${order500.json.orderNo}`);
  assert.equal(logA.status, 'failed');
  assert.equal(logA.http_status, 500);
  assert.equal(logA.error_message.includes('secret-hook-token'), false, '失败日志不得包含 webhook token');
  assert.equal(logA.error_message.includes(VALID_SIGNING_SECRET), false, '失败日志不得包含 signingSecret');

  // 场景 B：飞书请求抛出 AbortError（模拟超时）
  const orderTimeout = await call(env, 'POST', '/api/orders/create', {
    body: { skuId: 'cursor-pro', bizType: 'store', quantity: 1, contact: 'timeout@example.com', queryPassword: '1234' },
  });
  assert.equal(orderTimeout.status, 200, orderTimeout.text);

  const trackerB = createWaitUntilTracker();
  await withMockFetch(
    async () => {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      throw err;
    },
    async () => {
      const notify = await postAlipayNotify(env, orderTimeout.json, {}, trackerB.ctx);
      assert.equal(notify.status, 200);
      assert.equal(notify.text, 'success');
      await trackerB.flush();
    }
  );

  const dbOrderB = env.STORE_DB.row('SELECT status, fulfillment_status FROM store_orders WHERE order_id = ?', orderTimeout.json.orderNo);
  assert.equal(dbOrderB.status, 'PAID');
  assert.equal(dbOrderB.fulfillment_status, 'PENDING_FULFILLMENT');

  const logB = env.STORE_DB.row('SELECT * FROM store_notify_logs WHERE dedup_key = ?', `paid:${orderTimeout.json.orderNo}`);
  assert.equal(logB.status, 'failed');
  assert.equal(logB.http_status, 0);
  assert.ok(logB.error_message.includes('超时'));
});

/* -------------------------------------------------------------------------- */
/* 7. 人工预约单、后台核款、低库存/缺货预警与去重                                 */
/* -------------------------------------------------------------------------- */

section('7. 人工预约单、后台核款与低库存/缺货预警');

await test('人工预约单触发蓝头卡片 + 后台 confirm_paid 触发绿头付款卡片（幂等不重发）', async () => {
  const env = makeEnv();
  await call(env, 'GET', '/api/admin/products', { headers: adminHeaders() });
  await call(env, 'PUT', '/api/admin/notify/config', {
    headers: adminHeaders(),
    body: { webhookUrl: VALID_FEISHU_WEBHOOK, enabled: true },
  });
  await call(env, 'PUT', '/api/admin/products/claude-pro', {
    headers: adminHeaders(),
    body: { upstreamUrl: 'https://supplier.example.com/claude', costYuan: 120 },
  });
  await call(env, 'POST', '/api/admin/stock/import', {
    headers: adminHeaders(),
    body: { skuId: 'claude-pro', codes: ['CL-1', 'CL-2', 'CL-3', 'CL-4', 'CL-5', 'CL-6', 'CL-7'] },
  });

  const tracker = createWaitUntilTracker();
  await withMockFetch(
    async () =>
      new Response(JSON.stringify({ code: 0, msg: 'ok' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    async (fetchCalls) => {
      // 1) 创建人工预约单 -> 触发 order_manual 蓝色卡片
      const manual = await call(env, 'POST', '/api/store/manual', {
        body: {
          skuId: 'claude-pro',
          quantity: 1,
          requestId: 'req-manual-card-1',
          contact: 'manual-user@example.com',
          queryPassword: '7788',
          accountInfo: 'claude-checkout-link-123',
        },
        ctx: tracker.ctx,
      });
      assert.equal(manual.status, 200, manual.text);
      await tracker.flush();

      assert.equal(fetchCalls.length, 1);
      const manualCard = extractCardText(fetchCalls[0].jsonBody);
      assert.equal(manualCard.template, 'blue');
      assert.ok(manualCard.title.includes('新人工订单待核款'));
      assert.ok(manualCard.body.includes(manual.json.orderId));
      assert.ok(manualCard.body.includes('manual-user@example.com'));
      assert.ok(manualCard.body.includes('claude-checkout-link-123'));

      // 2) 后台人工确认收款（confirm_paid）-> 触发 order_paid 绿色卡片
      const confirm = await call(env, 'POST', '/api/admin/fulfill', {
        headers: adminHeaders(),
        body: {
          orderId: manual.json.orderId,
          action: 'confirm_paid',
          requestId: 'req-confirm-paid-feishu-1',
          note: '微信核款成功',
          receivedAmount: manual.json.amount,
          channel: 'wechat',
          reference: 'WX202612180001',
        },
        ctx: tracker.ctx,
      });
      assert.equal(confirm.status, 200, confirm.text);
      await tracker.flush();

      assert.equal(fetchCalls.length, 2);
      const paidCard = extractCardText(fetchCalls[1].jsonBody);
      assert.equal(paidCard.template, 'green');
      assert.ok(paidCard.title.includes('新订单已付款'));
      assert.equal(paidCard.buttons[0].text, '前往上游采购');
      assert.equal(paidCard.buttons[0].url, 'https://supplier.example.com/claude');

      // 3) 幂等重放 confirm_paid 不再重复发飞书
      const confirmReplay = await call(env, 'POST', '/api/admin/fulfill', {
        headers: adminHeaders(),
        body: {
          orderId: manual.json.orderId,
          action: 'confirm_paid',
          requestId: 'req-confirm-paid-feishu-1',
          note: '微信核款成功',
          receivedAmount: manual.json.amount,
          channel: 'wechat',
          reference: 'WX202612180001',
        },
        ctx: tracker.ctx,
      });
      assert.equal(confirmReplay.status, 200);
      await tracker.flush();
      assert.equal(fetchCalls.length, 2);
    }
  );
});

await test('低库存预警与缺货 WAIT_RESTOCK 预警触发（含上游补货按钮）+ 同小时同余量去重', async () => {
  const env = makeEnv();
  await call(env, 'GET', '/api/admin/products', { headers: adminHeaders() });
  await call(env, 'PUT', '/api/admin/notify/config', {
    headers: adminHeaders(),
    body: {
      webhookUrl: VALID_FEISHU_WEBHOOK,
      enabled: true,
      notifyOnPaid: false, // 仅观察 low_stock 推送
      notifyOnManualOrder: false,
      notifyOnLowStock: true,
    },
  });

  // 配置带价格的在线可扣库存商品（stockThreshold = 2），导入 2 张卡密/凭证
  const restockUrl = 'https://supplier.example.com/restock/apple';
  await call(env, 'PUT', '/api/admin/products/cursor-pro', {
    headers: adminHeaders(),
    body: {
      checkoutMode: 'online',
      fulfillmentKind: 'voucher_topup',
      stockThreshold: 2,
      upstreamUrl: restockUrl,
    },
  });
  await call(env, 'POST', '/api/admin/stock/import', {
    headers: adminHeaders(),
    body: { skuId: 'cursor-pro', codes: ['LOW-CODE-1', 'LOW-CODE-2'] },
  });

  const tracker = createWaitUntilTracker();
  await withMockFetch(
    async () =>
      new Response(JSON.stringify({ code: 0, msg: 'ok' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    async (fetchCalls) => {
      // 第 1 单扣 1 张 -> 剩余 1 <= 阈值 2 -> 触发橙色低库存预警
      const o1 = await call(env, 'POST', '/api/orders/create', {
        body: { skuId: 'cursor-pro', bizType: 'store', quantity: 1, contact: 'low1@example.com', queryPassword: '1234' },
      });
      assert.equal(o1.status, 200, o1.text);
      const p1 = await call(env, 'POST', '/api/orders/demo-confirm', {
        body: { orderNo: o1.json.orderNo, token: o1.json.queryToken },
        ctx: tracker.ctx,
      });
      assert.equal(p1.status, 200);
      await tracker.flush();

      assert.equal(fetchCalls.length, 1);
      const card1 = extractCardText(fetchCalls[0].jsonBody);
      assert.equal(card1.template, 'orange');
      assert.ok(card1.title.includes('库存预警'));
      assert.ok(card1.body.includes('**剩余库存**：1'));
      assert.ok(card1.body.includes('**预警阈值**：2'));
      assert.equal(card1.buttons[0].text, '前往上游补货');
      assert.equal(card1.buttons[0].url, restockUrl);

      // 第 2 单与第 3 单在剩余 1 张时同时下单：第 2 单支付消耗最后 1 张（剩余 0），第 3 单支付触发缺货 WAIT_RESTOCK
      const o2 = await call(env, 'POST', '/api/orders/create', {
        body: { skuId: 'cursor-pro', bizType: 'store', quantity: 1, contact: 'low2@example.com', queryPassword: '1234' },
      });
      assert.equal(o2.status, 200, o2.text);
      const o3 = await call(env, 'POST', '/api/orders/create', {
        body: { skuId: 'cursor-pro', bizType: 'store', quantity: 1, contact: 'low3@example.com', queryPassword: '1234' },
      });
      assert.equal(o3.status, 200, o3.text);

      // 第 2 单支付 -> 剩余 0 <= 阈值 2 -> 触发红色低库存预警（余量变化 1->0，不与上一条冲突）
      const p2 = await call(env, 'POST', '/api/orders/demo-confirm', {
        body: { orderNo: o2.json.orderNo, token: o2.json.queryToken },
        ctx: tracker.ctx,
      });
      assert.equal(p2.status, 200);
      await tracker.flush();

      assert.equal(fetchCalls.length, 2);
      const card2 = extractCardText(fetchCalls[1].jsonBody);
      assert.equal(card2.template, 'red');
      assert.ok(card2.body.includes('**剩余库存**：0'));

      // 第 3 单支付 -> 无库存转 WAIT_RESTOCK，余量仍为 0，同小时去重不再刷屏
      const p3 = await call(env, 'POST', '/api/orders/demo-confirm', {
        body: { orderNo: o3.json.orderNo, token: o3.json.queryToken },
        ctx: tracker.ctx,
      });
      assert.equal(p3.status, 200);
      assert.equal(p3.json.status, 'PAID_WAIT_RESTOCK');
      await tracker.flush();
      assert.equal(fetchCalls.length, 2, '同小时同余量（0）低库存预警应幂等去重不重复刷屏');
    }
  );

  // 另外独立验证：直接无库存进入 WAIT_RESTOCK 时会发送红色缺货卡片
  const envShort = makeEnv();
  await call(envShort, 'GET', '/api/admin/products', { headers: adminHeaders() });
  await call(envShort, 'PUT', '/api/admin/notify/config', {
    headers: adminHeaders(),
    body: {
      webhookUrl: VALID_FEISHU_WEBHOOK,
      enabled: true,
      notifyOnPaid: false,
      notifyOnManualOrder: false,
      notifyOnLowStock: true,
    },
  });
  await call(envShort, 'PUT', '/api/admin/products/cloud-api', {
    headers: adminHeaders(),
    body: { fulfillmentKind: 'voucher_topup', upstreamUrl: 'https://supplier.example.com/hk-restock' },
  });
  const mShort = await call(envShort, 'POST', '/api/store/manual', {
    body: { skuId: 'cloud-api', quantity: 1, requestId: 'req-short-1', contact: 'short@example.com', queryPassword: '1234' },
  });
  assert.equal(mShort.status, 200, mShort.text);
  const trackerShort = createWaitUntilTracker();
  await withMockFetch(
    async () =>
      new Response(JSON.stringify({ code: 0, msg: 'ok' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    async (fetchCalls) => {
      const cShort = await call(envShort, 'POST', '/api/admin/fulfill', {
        headers: adminHeaders(),
        body: {
          orderId: mShort.json.orderId,
          action: 'confirm_paid',
          requestId: 'req-short-card-1',
          note: '无库存直接缺货',
          receivedAmount: mShort.json.amount,
          channel: 'wechat',
          reference: 'WX202612180010',
        },
        ctx: trackerShort.ctx,
      });
      assert.equal(cShort.status, 200);
      assert.equal(cShort.json.fulfillmentStatus, 'WAIT_RESTOCK');
      await trackerShort.flush();

      assert.equal(fetchCalls.length, 1);
      const shortCard = extractCardText(fetchCalls[0].jsonBody);
      assert.equal(shortCard.template, 'red');
      assert.ok(shortCard.title.includes('库存不足待补发'));
      assert.ok(shortCard.body.includes('WAIT_RESTOCK'));
      assert.equal(shortCard.buttons[0].text, '前往上游补货');
      assert.equal(shortCard.buttons[0].url, 'https://supplier.example.com/hk-restock');
    }
  );
});

/* -------------------------------------------------------------------------- */
/* 8. 测试推送接口（成功 / 未配置 400 / 飞书错误 502 / 日志记录）                  */
/* -------------------------------------------------------------------------- */

section('8. 测试推送接口 POST /api/admin/notify/test');

await test('未配置返回 400；成功返回 200 并写入 test 日志；飞书非 0 code 返回 502 并记 failed 日志', async () => {
  const env = makeEnv();

  // 未配置 Webhook
  const unconfigured = await call(env, 'POST', '/api/admin/notify/test', {
    headers: adminHeaders(),
    body: {},
  });
  assert.equal(unconfigured.status, 400);
  assert.equal(unconfigured.json.code, 'FEISHU_WEBHOOK_NOT_CONFIGURED');

  // 配置 Webhook 与签名密钥
  await call(env, 'PUT', '/api/admin/notify/config', {
    headers: adminHeaders(),
    body: { webhookUrl: VALID_FEISHU_WEBHOOK, signingSecret: VALID_SIGNING_SECRET, enabled: false },
  });

  // 成功发送（即使 enabled=false，测试推送也允许触发连通性校验）
  await withMockFetch(
    async () =>
      new Response(JSON.stringify({ code: 0, msg: 'success' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    async (fetchCalls) => {
      const okTest = await call(env, 'POST', '/api/admin/notify/test', {
        headers: adminHeaders(),
        body: {},
      });
      assert.equal(okTest.status, 200, okTest.text);
      assert.equal(okTest.json.ok, true);
      assert.equal(okTest.json.sent, true);
      assert.equal(okTest.json.httpStatus, 200);
      assert.equal(typeof okTest.json.latencyMs, 'number');
      assert.equal(okTest.json.feishuCode, 0);
      assert.equal(okTest.json.feishuMsg, 'success');

      assert.equal(fetchCalls.length, 1);
      const card = extractCardText(fetchCalls[0].jsonBody);
      assert.equal(card.title, '独立商店飞书推送连通测试成功');
      assert.ok(fetchCalls[0].jsonBody.sign);
    }
  );

  // 飞书返回业务错误（StatusCode: 19021）
  await withMockFetch(
    async () =>
      new Response(JSON.stringify({ StatusCode: 19021, StatusMessage: 'sign match fail' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    async () => {
      const failTest = await call(env, 'POST', '/api/admin/notify/test', {
        headers: adminHeaders(),
        body: {},
      });
      assert.equal(failTest.status, 502);
      assert.equal(failTest.json.code, 'FEISHU_SEND_FAILED');
      assert.equal(failTest.json.sent, false);
      assert.equal(failTest.json.feishuCode, 19021);
      assert.equal(failTest.json.feishuMsg, 'sign match fail');
    }
  );

  // GET /api/admin/notify/config 返回最近 2 条 test 日志（1 sent + 1 failed）
  const cfg = await call(env, 'GET', '/api/admin/notify/config', { headers: adminHeaders() });
  assert.equal(cfg.status, 200);
  assert.equal(cfg.json.recentLogs.length, 2);
  const statuses = cfg.json.recentLogs.map((l) => l.status).sort();
  assert.deepEqual(statuses, ['failed', 'sent']);
  assert.ok(cfg.json.recentLogs.every((l) => l.eventType === 'test'));
});

await test('关闭总开关或对应事件开关时跳过外部请求并记录 skipped 审计日志', async () => {
  const env = makeEnv();
  await call(env, 'GET', '/api/admin/products', { headers: adminHeaders() });
  await call(env, 'PUT', '/api/admin/notify/config', {
    headers: adminHeaders(),
    body: {
      webhookUrl: VALID_FEISHU_WEBHOOK,
      enabled: true,
      notifyOnManualOrder: false,
      notifyOnPaid: true,
      notifyOnLowStock: true,
    },
  });

  const tracker = createWaitUntilTracker();
  await withMockFetch(
    async () => {
      throw new Error('事件开关关闭时不应发出外部请求');
    },
    async (fetchCalls) => {
      const manual = await call(env, 'POST', '/api/store/manual', {
        body: {
          skuId: 'claude-pro',
          quantity: 1,
          requestId: 'req-skip-manual-1',
          contact: 'skip@example.com',
          queryPassword: '1234',
        },
        ctx: tracker.ctx,
      });
      assert.equal(manual.status, 200, manual.text);
      await tracker.flush();
      assert.equal(fetchCalls.length, 0);

      const logRow = env.STORE_DB.row(
        'SELECT * FROM store_notify_logs WHERE dedup_key = ?',
        `manual:${manual.json.orderId}`
      );
      assert.ok(logRow);
      assert.equal(logRow.status, 'skipped');
      assert.equal(logRow.http_status, 0);
    }
  );
});

await test('飞书响应体读取阶段触发 5s 超时：绝不误判成功，返回 502 并记录超时失败日志', async () => {
  const env = makeEnv();
  await call(env, 'GET', '/api/admin/products', { headers: adminHeaders() });
  const saveCfg = await call(env, 'PUT', '/api/admin/notify/config', {
    headers: adminHeaders(),
    body: { webhookUrl: VALID_FEISHU_WEBHOOK, signingSecret: VALID_SIGNING_SECRET, enabled: true },
  });
  assert.equal(saveCfg.status, 200, saveCfg.text);

  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  try {
    // 将 5s 超时定时器压缩到 0ms，模拟 fetch 已返回 200 响应头但读取响应体时被 AbortController 中止
    globalThis.setTimeout = (fn, ms, ...args) =>
      ms === 5000 ? originalSetTimeout(fn, 0, ...args) : originalSetTimeout(fn, ms, ...args);
    globalThis.fetch = async (_input, init = {}) => {
      const signal = init.signal;
      return {
        status: 200,
        ok: true,
        json: () =>
          new Promise((_resolve, reject) => {
            const abort = () => {
              const err = new Error('The operation was aborted');
              err.name = 'AbortError';
              reject(err);
            };
            if (signal?.aborted) abort();
            else signal?.addEventListener('abort', abort, { once: true });
          }),
      };
    };
    const res = await call(env, 'POST', '/api/admin/notify/test', {
      headers: adminHeaders(),
      body: {},
    });
    assert.equal(res.status, 502, res.text);
    assert.equal(res.json.code, 'FEISHU_SEND_FAILED');
    assert.equal(res.json.sent, false);
    assert.equal(res.json.httpStatus, 200);
    assert.ok(String(res.json.error || '').includes('超时'), `期望超时错误，实际：${res.text}`);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.setTimeout = originalSetTimeout;
  }

  await flushFeishuNotifications();
  const log = env.STORE_DB.row(
    "SELECT status, http_status, error_message FROM store_notify_logs WHERE event_type = 'test' ORDER BY id DESC LIMIT 1"
  );
  assert.ok(log);
  assert.equal(log.status, 'failed');
  assert.equal(log.http_status, 200);
  assert.ok(String(log.error_message || '').includes('超时'));
});

/* -------------------------------------------------------------------------- */
/* 9. 鉴权 401 / CORS 403 / 405 方法限制                                       */
/* -------------------------------------------------------------------------- */

section('9. 鉴权 401 / CORS 403 / 405 方法限制');

await test('未带 ADMIN_TOKEN 返回 401；非白名单 Origin 返回 403；非法 HTTP 方法返回 405', async () => {
  const env = makeEnv();

  // 401
  const noAuthEndpoints = [
    ['GET', '/api/admin/notify/config'],
    ['PUT', '/api/admin/notify/config'],
    ['POST', '/api/admin/notify/config/get'],
    ['POST', '/api/admin/notify/config/update'],
    ['POST', '/api/admin/notify/test'],
  ];
  for (const [m, p] of noAuthEndpoints) {
    const res = await call(env, m, p, {
      headers: { Origin: ALLOWED_ORIGIN },
      body: m === 'GET' ? undefined : {},
    });
    assert.equal(res.status, 401, `${m} ${p} 未鉴权应返回 401，实际 ${res.status}`);
  }

  // CORS 403
  for (const [m, p] of noAuthEndpoints) {
    const res = await call(env, m, p, {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, Origin: EVIL_ORIGIN },
      body: m === 'GET' ? undefined : {},
    });
    assert.equal(res.status, 403, `${m} ${p} 非法 Origin 应返回 403，实际 ${res.status}`);
    assert.equal(res.json.code, 'CORS_FORBIDDEN');
  }

  // 405
  const badMethods = [
    ['DELETE', '/api/admin/notify/config'],
    ['POST', '/api/admin/notify/config'],
    ['GET', '/api/admin/notify/config/get'],
    ['GET', '/api/admin/notify/config/update'],
    ['GET', '/api/admin/notify/test'],
  ];
  for (const [m, p] of badMethods) {
    const res = await call(env, m, p, { headers: adminHeaders() });
    assert.equal(res.status, 405, `${m} ${p} 应返回 405，实际 ${res.status}`);
    assert.equal(res.json.code, 'METHOD_NOT_ALLOWED');
  }
});

/* -------------------------------------------------------------------------- */
/* 汇总                                                                        */
/* -------------------------------------------------------------------------- */

console.log(`\n========================================`);
console.log(`upstream-feishu-notify-test: ${passed} passed, ${failed} failed`);
console.log(`========================================`);
if (failed > 0) {
  for (const f of failures) {
    console.error(` - ${f.name}`);
  }
  process.exit(1);
}
