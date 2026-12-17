#!/usr/bin/env node
/**
 * workers/alipay-store-api 主站会员自动签发 / 线上兑换 / 退款撤销 隔离自测
 * ---------------------------------------------------------------------------
 * 零外部依赖、零真实网络请求：
 *   - 用 node:sqlite 内存库模拟 Cloudflare D1，执行 migrations/0001+0002+0003；
 *   - 用 MemoryKV 模拟 Cloudflare KV；
 *   - 覆盖：会员订单自动签发（无 KV 库存不再 409）、并发幂等、KV 库存优先、
 *     卡密碰撞回退、/api/redeem 首次兑换与跨设备幂等回显、年卡/永久档、
 *     过期/撤销/不存在/格式错误/演示码拒绝、全额退款自动撤销与部分退款不撤销、
 *     幂等重放修复、CORS、健康检查、生产红线与非白名单商店 SKU 不变。
 *
 * 运行：node workers/alipay-store-api/tests/membership-test.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import worker from '../src/index.ts';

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
    console.error(`        ${error && error.stack ? error.stack.split('\n').slice(0, 6).join('\n        ') : error}`);
  }
}

function section(title) {
  console.log(`\n== ${title} ==`);
}

const MIGRATION_0003_SQL = readFileSync(new URL('../migrations/0003_membership_codes.sql', import.meta.url), 'utf8');
const MIGRATION_0001_SQL = readFileSync(new URL('../migrations/0001_store_core.sql', import.meta.url), 'utf8');
const MIGRATION_0002_SQL = readFileSync(new URL('../migrations/0002_manual_trade_no_unique.sql', import.meta.url), 'utf8');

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
  constructor() {
    this.db = new DatabaseSync(':memory:');
    this.db.exec(MIGRATION_0001_SQL);
    this.db.exec(MIGRATION_0002_SQL);
    this.db.exec(MIGRATION_0003_SQL);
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

  async put(key, value) {
    this.store.set(key, { value: String(value) });
  }

  async delete(key) {
    this.store.delete(key);
  }

  async list(options = {}) {
    const prefix = options.prefix || '';
    const all = [...this.store.keys()].filter((key) => key.startsWith(prefix)).sort();
    return { keys: all.map((name) => ({ name })), list_complete: true, cursor: undefined };
  }
}

const ADMIN_TOKEN = 'membership-test-admin-token';
const BASE = 'https://api.quceku-worker.example.com';
const ALLOWED_ORIGIN = 'https://quceku.app';
const adminHeaders = (token = ADMIN_TOKEN) => ({ Authorization: `Bearer ${token}` });

function makeEnv(overrides = {}) {
  return {
    STORE_KV: new MemoryKV(),
    STORE_DB: new SqliteD1(),
    PAYMENT_MODE: 'demo',
    ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    ALLOWED_RETURN_ORIGINS: ALLOWED_ORIGIN,
    PUBLIC_SITE_URL: ALLOWED_ORIGIN,
    ADMIN_TOKEN,
    ORDER_TTL_SECONDS: '900',
    ...overrides,
  };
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

function assertLegacyError(res, status, code) {
  assert.equal(res.status, status, `期望 ${status}，实际 ${res.status}：${res.text}`);
  assert.equal(res.json && res.json.ok, false, `旧接口错误应带 ok:false：${res.text}`);
  assert.equal(typeof res.json.error, 'string');
  assert.ok(res.json.error.length > 0);
  assert.match(res.json.error, /[一-鿿]/, `错误消息应为中文：${res.json.error}`);
  if (code) assert.equal(res.json.code, code, `期望错误码 ${code}，实际 ${res.json && res.json.code}`);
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

async function createMembershipOrder(env, skuId = 'pro-lifetime', extra = {}) {
  const res = await call(env, 'POST', '/api/orders/create', {
    body: { skuId, quantity: 1, bizType: 'membership', ...extra },
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.bizType, 'membership');
  assert.equal(res.json.mode, 'demo');
  return res.json;
}

async function demoPay(env, orderNo, token) {
  const res = await call(env, 'POST', '/api/orders/demo-confirm', { body: { orderNo, token } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  return res;
}

async function paidMembershipOrder(env, skuId = 'pro-lifetime') {
  const created = await createMembershipOrder(env, skuId);
  const paid = await demoPay(env, created.orderNo, created.queryToken);
  assert.equal(paid.json.status, 'PAID');
  assert.equal(typeof paid.json.activationCode, 'string');
  assert.ok(paid.json.activationCode.length > 0);
  return { orderNo: created.orderNo, queryToken: created.queryToken, paid, code: paid.json.activationCode };
}

async function redeem(env, code, options = {}) {
  return call(env, 'POST', '/api/redeem', { body: { code }, ...options });
}

function codeRow(env, code) {
  return env.STORE_DB.row('SELECT * FROM membership_codes WHERE code = ?', code);
}

function rowsByOrder(env, orderId) {
  return env.STORE_DB.rows('SELECT * FROM membership_codes WHERE order_id = ?', orderId);
}

const CANONICAL_RE = /^ECOM-PRO(?:-[A-HJ-NP-Z2-9]{4}){4}$/;

/* -------------------------------------------------------------------------- */
/* 1. 迁移与健康检查                                                           */
/* -------------------------------------------------------------------------- */

section('1. 迁移 0003 与健康检查');

await test('迁移 0003：幂等建表 + order_id 唯一索引 + 关键字段齐全', async () => {
  const d1 = new SqliteD1();
  // 重复执行不报错（幂等）
  await d1.exec(MIGRATION_0003_SQL);
  const table = d1.row(`SELECT name FROM sqlite_master WHERE type='table' AND name='membership_codes'`);
  assert.ok(table, 'membership_codes 表应存在');
  const cols = d1.rows(`PRAGMA table_info(membership_codes)`).map((c) => c.name);
  for (const col of [
    'code',
    'order_id',
    'sku_id',
    'tier',
    'status',
    'source',
    'issued_at',
    'expires_at',
    'redeemed_at',
    'last_redeemed_at',
    'redeem_count',
    'revoked_at',
    'revoke_reason',
    'created_at',
    'updated_at',
  ]) {
    assert.ok(cols.includes(col), `缺少字段 ${col}`);
  }
  const indexes = d1.rows(`PRAGMA index_list(membership_codes)`);
  const orderIdx = indexes.find((i) => i.name === 'ux_membership_codes_order');
  assert.ok(orderIdx, '缺少 order_id 唯一索引');
  assert.equal(orderIdx.unique, 1);
  const idxCols = d1.rows(`PRAGMA index_info(ux_membership_codes_order)`).map((c) => c.name);
  assert.deepEqual(idxCols, ['order_id']);
});

await test('迁移 0003：从 0001+0002 升级不丢失既有订单与商店库存数据', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(MIGRATION_0001_SQL);
  db.exec(MIGRATION_0002_SQL);
  db.exec(
    `INSERT INTO store_orders
       (order_id, query_token, sku_id, sku_name, quantity, unit_price_cents, amount_cents, kind, status,
        fulfillment_status, fulfillment_kind, created_at, updated_at)
     VALUES ('SOUPGRADE0001', 'upgrade-token-000000000000000000000000', 'chatgpt-plus', 'ChatGPT Plus', 1,
        16800, 16800, 'manual', 'PAID', 'UNFULFILLED', 'voucher_topup',
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`
  );
  db.exec(
    `INSERT INTO store_stock_codes (sku_id, code, status, created_at)
     VALUES ('chatgpt-plus', 'OLD-STOCK-001', 'AVAILABLE', '2026-01-01T00:00:00.000Z')`
  );
  db.exec(MIGRATION_0003_SQL);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM store_orders').get().c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM store_stock_codes').get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM membership_codes").get().c, 0);
  assert.equal(db.prepare('SELECT sku_id FROM store_orders LIMIT 1').get().sku_id, 'chatgpt-plus');
});

await test('健康检查：membership 字段无敏感信息，绑定/未绑定 D1 状态正确', async () => {
  const env = makeEnv();
  const health = await call(env, 'GET', '/api/health');
  assert.equal(health.status, 200, health.text);
  assert.equal(health.json.ok, true);
  assert.equal(health.json.membership.dbConfigured, true);
  assert.equal(health.json.membership.autoIssue, true);
  assert.equal(health.json.membership.redeemEnabled, true);
  assert.equal(health.json.membership.redeemPath, '/api/redeem');
  assert.equal(health.json.membership.demoCodeAccepted, false);
  assert.equal(health.json.membership.codeFormat, 'ECOM-PRO-XXXX-XXXX-XXXX-XXXX');
  assert.deepEqual(health.json.membership.membershipSkus, ['pro-annual', 'pro-lifetime', 'pro-lifetime-regular']);
  for (const secret of [ADMIN_TOKEN, 'STORE_DB', 'database_id']) {
    assert.ok(!health.text.includes(secret), `health 不应泄露 ${secret}`);
  }

  const legacyEnv = makeEnv({ STORE_DB: undefined });
  const legacyHealth = await call(legacyEnv, 'GET', '/api/health');
  assert.equal(legacyHealth.status, 200);
  assert.equal(legacyHealth.json.membership.dbConfigured, false);
  assert.equal(legacyHealth.json.membership.autoIssue, false);
  assert.equal(legacyHealth.json.membership.redeemEnabled, false);
  // 旧商店健康字段仍在
  assert.equal(health.json.store.dbConfigured, true);
});

/* -------------------------------------------------------------------------- */
/* 2. 下单不再因空库存 409，付款自动签发                                        */
/* -------------------------------------------------------------------------- */

section('2. 会员下单 / 自动签发');

await test('会员下单：D1 绑定且 KV 库存为空时不再 409 OUT_OF_STOCK（三档 SKU）', async () => {
  const env = makeEnv();
  for (const skuId of ['pro-annual', 'pro-lifetime', 'pro-lifetime-regular']) {
    assert.deepEqual(await kvStock(env, skuId), []);
    const created = await createMembershipOrder(env, skuId);
    assert.match(created.orderNo, /^EC[A-Z0-9]+$/);
    assert.ok(created.queryToken.length >= 32);
    assert.equal(created.status, 'PENDING');
    assert.equal(created.activationCode, undefined);
    const order = await kvOrder(env, created.orderNo);
    assert.equal(order.status, 'PENDING');
    assert.equal(order.bizType, 'membership');
    assert.equal(order.activationCode, undefined);
    // 会员订单不写入 store_orders
    assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM store_orders WHERE order_id = ?', created.orderNo).c, 0);
  }

  // 会员每单仅限 1 份
  assertLegacyError(
    await call(env, 'POST', '/api/orders/create', {
      body: { skuId: 'pro-lifetime', quantity: 2, bizType: 'membership' },
    }),
    400,
    'INVALID_QUANTITY'
  );
  // bizType 不匹配仍拒绝
  assertLegacyError(
    await call(env, 'POST', '/api/orders/create', {
      body: { skuId: 'pro-lifetime', quantity: 1, bizType: 'store' },
    }),
    400,
    'BIZ_TYPE_MISMATCH'
  );
  assertLegacyError(
    await call(env, 'POST', '/api/orders/create', {
      body: { skuId: 'chatgpt-plus', quantity: 1, bizType: 'membership' },
    }),
    400,
    'BIZ_TYPE_MISMATCH'
  );
});

await test('永久档自动签发：CSPRNG 卡密落 D1、写回订单、并发 demo-confirm 幂等只签一张', async () => {
  const env = makeEnv();
  const created = await createMembershipOrder(env, 'pro-lifetime');
  const { orderNo, queryToken } = created;

  // 未支付前不签发
  assert.equal(rowsByOrder(env, orderNo).length, 0);

  const results = await Promise.all(
    Array.from({ length: 6 }, () =>
      call(env, 'POST', '/api/orders/demo-confirm', { body: { orderNo, token: queryToken } })
    )
  );
  const codes = new Set();
  for (const r of results) {
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.status, 'PAID');
    assert.equal(r.json.bizType, 'membership');
    codes.add(r.json.activationCode);
  }
  assert.equal(codes.size, 1, '并发确认必须返回同一张卡密');
  const code = [...codes][0];
  assert.match(code, CANONICAL_RE, `自动签发格式不符：${code}`);

  const rows = rowsByOrder(env, orderNo);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.code, code);
  assert.equal(row.sku_id, 'pro-lifetime');
  assert.equal(row.tier, 'lifetime');
  assert.equal(row.status, 'ACTIVE');
  assert.equal(row.source, 'auto');
  assert.equal(row.expires_at, null);
  assert.equal(row.redeemed_at, null);
  assert.equal(row.redeem_count, 0);
  assert.equal(row.revoked_at, null);
  assert.ok(row.issued_at);

  const order = await kvOrder(env, orderNo);
  assert.equal(order.status, 'PAID');
  assert.equal(order.activationCode, code);
  assert.equal(order.paidAt, row.issued_at);

  // 旧查单接口返回同一卡密；重复确认不新增记录
  const status = await call(env, 'GET', `/api/orders/status?orderNo=${orderNo}&token=${queryToken}`);
  assert.equal(status.status, 200, status.text);
  assert.equal(status.json.status, 'PAID');
  assert.equal(status.json.activationCode, code);
  await demoPay(env, orderNo, queryToken);
  assert.equal(rowsByOrder(env, orderNo).length, 1);
  assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM membership_codes').c, 1);
  assert.deepEqual(await kvStock(env, 'pro-lifetime'), []);
});

await test('自动签发卡密全局唯一：多订单各自独立高熵卡密', async () => {
  const env = makeEnv();
  const issued = [];
  for (let i = 0; i < 6; i += 1) {
    const { code } = await paidMembershipOrder(env, 'pro-lifetime');
    issued.push(code);
  }
  assert.equal(new Set(issued).size, 6);
  for (const code of issued) assert.match(code, CANONICAL_RE);
  assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM membership_codes').c, 6);
});

await test('年度档自动签发：tier=annual、expires_at=签发时间+365天（可配 STORE_MEMBER_DURATION_DAYS）', async () => {
  const env = makeEnv();
  const { code, paid } = await paidMembershipOrder(env, 'pro-annual');
  const row = codeRow(env, code);
  assert.equal(row.tier, 'annual');
  assert.equal(row.sku_id, 'pro-annual');
  assert.ok(row.expires_at);
  const diffMs = Date.parse(row.expires_at) - Date.parse(row.issued_at);
  assert.equal(diffMs, 365 * 24 * 60 * 60 * 1000);
  assert.equal(paid.json.activationCode, code);

  const env30 = makeEnv({ STORE_MEMBER_DURATION_DAYS: '30' });
  const custom = await paidMembershipOrder(env30, 'pro-annual');
  const row30 = codeRow(env30, custom.code);
  assert.equal(Date.parse(row30.expires_at) - Date.parse(row30.issued_at), 30 * 24 * 60 * 60 * 1000);
});

/* -------------------------------------------------------------------------- */
/* 3. KV 预导入库存优先与碰撞回退                                              */
/* -------------------------------------------------------------------------- */

section('3. 人工预导入 KV 库存优先 / 回退自动签发');

await test('KV 有库存时优先消费一条并登记为 kv_stock，库存空后自动签发', async () => {
  const env = makeEnv();
  await env.STORE_KV.put('stock:pro-lifetime', JSON.stringify(['MAIN-PRO-STOCK-001', 'MAIN-PRO-STOCK-002']));

  const first = await paidMembershipOrder(env, 'pro-lifetime');
  assert.equal(first.code, 'MAIN-PRO-STOCK-001');
  const row1 = codeRow(env, 'MAIN-PRO-STOCK-001');
  assert.equal(row1.source, 'kv_stock');
  assert.equal(row1.tier, 'lifetime');
  assert.equal(row1.status, 'ACTIVE');
  assert.deepEqual(await kvStock(env, 'pro-lifetime'), ['MAIN-PRO-STOCK-002']);

  // 重复确认不重复扣库存
  await demoPay(env, first.orderNo, first.queryToken);
  assert.deepEqual(await kvStock(env, 'pro-lifetime'), ['MAIN-PRO-STOCK-002']);

  const second = await paidMembershipOrder(env, 'pro-lifetime');
  assert.equal(second.code, 'MAIN-PRO-STOCK-002');
  assert.equal(codeRow(env, 'MAIN-PRO-STOCK-002').source, 'kv_stock');
  assert.deepEqual(await kvStock(env, 'pro-lifetime'), []);

  const third = await paidMembershipOrder(env, 'pro-lifetime');
  assert.match(third.code, CANONICAL_RE);
  assert.equal(codeRow(env, third.code).source, 'auto');
  assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM membership_codes').c, 3);
});

await test('KV 预导入卡密与其他订单碰撞时回退自动签发，不抢占他人卡密', async () => {
  const env = makeEnv();
  const sharedCode = 'SHARED-MANUAL-CODE-01';
  await env.STORE_KV.put('stock:pro-lifetime', JSON.stringify([sharedCode]));
  await env.STORE_KV.put('stock:pro-annual', JSON.stringify([sharedCode]));

  const first = await paidMembershipOrder(env, 'pro-lifetime');
  assert.equal(first.code, sharedCode);
  assert.equal(codeRow(env, sharedCode).order_id, first.orderNo);

  const second = await paidMembershipOrder(env, 'pro-annual');
  assert.notEqual(second.code, sharedCode);
  assert.match(second.code, CANONICAL_RE);
  const row2 = codeRow(env, second.code);
  assert.equal(row2.source, 'auto');
  assert.equal(row2.order_id, second.orderNo);
  // 原订单卡密归属不变
  assert.equal(codeRow(env, sharedCode).order_id, first.orderNo);
  // 碰撞的 KV 库存被消费掉，避免下一单重复碰撞
  assert.deepEqual(await kvStock(env, 'pro-annual'), []);
});

await test('KV 中的演示码 DEMO-ECOM-2026 绝不登记为真实卡密，直接自动签发', async () => {
  const env = makeEnv();
  await env.STORE_KV.put('stock:pro-lifetime', JSON.stringify(['DEMO-ECOM-2026']));
  const { code } = await paidMembershipOrder(env, 'pro-lifetime');
  assert.notEqual(code, 'DEMO-ECOM-2026');
  assert.match(code, CANONICAL_RE);
  assert.equal(codeRow(env, 'DEMO-ECOM-2026'), null);
  assert.deepEqual(await kvStock(env, 'pro-lifetime'), []);
});

await test('两单共享单条 KV 库存并并发确认：一单消费库存、一单自动签发，卡密不重复', async () => {
  const env = makeEnv();
  await env.STORE_KV.put('stock:pro-lifetime', JSON.stringify(['ONLY-STOCK-CODE-01']));
  const a = await createMembershipOrder(env, 'pro-lifetime');
  const b = await createMembershipOrder(env, 'pro-lifetime');
  const [ra, rb] = await Promise.all([
    call(env, 'POST', '/api/orders/demo-confirm', { body: { orderNo: a.orderNo, token: a.queryToken } }),
    call(env, 'POST', '/api/orders/demo-confirm', { body: { orderNo: b.orderNo, token: b.queryToken } }),
  ]);
  assert.equal(ra.status, 200, ra.text);
  assert.equal(rb.status, 200, rb.text);
  const codeA = ra.json.activationCode;
  const codeB = rb.json.activationCode;
  assert.notEqual(codeA, codeB);
  const all = [codeA, codeB].sort();
  assert.ok(all.includes('ONLY-STOCK-CODE-01'));
  const autoCode = all.find((c) => c !== 'ONLY-STOCK-CODE-01');
  assert.match(autoCode, CANONICAL_RE);
  assert.deepEqual(await kvStock(env, 'pro-lifetime'), []);
  assert.equal(codeRow(env, 'ONLY-STOCK-CODE-01').source, 'kv_stock');
  assert.equal(codeRow(env, autoCode).source, 'auto');
  assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM membership_codes').c, 2);
});

/* -------------------------------------------------------------------------- */
/* 4. POST /api/redeem 线上兑换                                                */
/* -------------------------------------------------------------------------- */

section('4. /api/redeem 线上兑换');

await test('永久档兑换：首次记录 redeemed_at、递增计数、返回解锁页契约字段；重复兑换幂等回显', async () => {
  const env = makeEnv();
  const { code } = await paidMembershipOrder(env, 'pro-lifetime');

  const first = await redeem(env, code, { origin: ALLOWED_ORIGIN });
  assert.equal(first.status, 200, first.text);
  assert.equal(first.headers.get('Access-Control-Allow-Origin'), ALLOWED_ORIGIN);
  const data = first.json;
  assert.equal(data.ok, true);
  assert.equal(data.tier, 'lifetime');
  assert.equal(data.skuId, 'pro-lifetime');
  assert.equal(data.planLabel, '永久买断 · 五大岗位权益');
  assert.equal(data.expiresAt, '永久有效');
  assert.equal(data.expiresAtIso, null);
  assert.equal(data.redeemCount, 1);
  assert.ok(Number.isFinite(Date.parse(data.redeemedAt)));
  const lastGroup = code.split('-').pop();
  assert.equal(data.maskedCode, `ECOM-PRO-****-****-****-${lastGroup}`);
  assert.ok(!JSON.stringify(data).includes(code), '响应不应回显完整卡密');
  assert.equal(data.remainingRedeems, undefined);

  // downloads 与解锁页 DEMO_UNLOCK_MANIFEST 字段契约一致
  assert.equal(Array.isArray(data.downloads), true);
  assert.equal(data.downloads.length, 2);
  for (const item of data.downloads) {
    assert.deepEqual(
      Object.keys(item).sort(),
      ['filename', 'id', 'note', 'roleLabel', 'sizeLabel', 'title', 'version']
    );
    assert.equal(item.downloadUrl, undefined);
  }
  assert.equal(data.downloads[0].id, 'job-hunter-ops-pkg');
  assert.equal(data.downloads[1].id, 'five-roles-early-sync');

  const row1 = codeRow(env, code);
  assert.equal(row1.redeem_count, 1);
  assert.ok(row1.redeemed_at);
  assert.equal(row1.redeemed_at, row1.last_redeemed_at);

  // 模拟跨设备/刷新重复兑换：小写 + 空格输入仍幂等回显，首次兑换时间不变
  await new Promise((resolve) => setTimeout(resolve, 5));
  const second = await redeem(env, `  ${code.toLowerCase()}  `, { origin: ALLOWED_ORIGIN });
  assert.equal(second.status, 200, second.text);
  assert.equal(second.json.ok, true);
  assert.equal(second.json.maskedCode, data.maskedCode);
  assert.equal(second.json.planLabel, data.planLabel);
  assert.equal(second.json.expiresAt, data.expiresAt);
  assert.equal(second.json.expiresAtIso, data.expiresAtIso);
  assert.equal(second.json.redeemedAt, data.redeemedAt, '首次兑换时间应保持不变');
  assert.equal(second.json.redeemCount, 2);
  assert.equal(second.json.tier, 'lifetime');

  const row2 = codeRow(env, code);
  assert.equal(row2.redeem_count, 2);
  assert.equal(row2.redeemed_at, row1.redeemed_at);
  assert.ok(Date.parse(row2.last_redeemed_at) >= Date.parse(row2.redeemed_at));
});

await test('年度档兑换：返回年度套餐、北京时间到期日与有效期 ISO', async () => {
  const env = makeEnv();
  const { code, orderNo } = await paidMembershipOrder(env, 'pro-annual');
  const row = codeRow(env, code);
  const res = await redeem(env, code);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.tier, 'annual');
  assert.equal(res.json.skuId, 'pro-annual');
  assert.equal(res.json.planLabel, '年度会员 · 五大岗位权益');
  assert.equal(res.json.expiresAtIso, row.expires_at);
  assert.match(res.json.expiresAt, /^\d{4}-\d{2}-\d{2} 到期$/);
  assert.equal(res.json.maskedCode, `ECOM-PRO-****-****-****-${code.split('-').pop()}`);
  assert.equal(res.json.downloads.length, 2);
  assert.equal(codeRow(env, code).order_id, orderNo);
});

await test('不可用卡密：不存在 / 格式错误 / 演示码 / 已撤销 / 已过期 全部明确 4xx，绝不假成功', async () => {
  const env = makeEnv();

  // 缺失/空/非字符串
  assertLegacyError(await call(env, 'POST', '/api/redeem', { body: {} }), 400, 'MISSING_CODE');
  assertLegacyError(await redeem(env, '   '), 400, 'MISSING_CODE');
  assertLegacyError(await redeem(env, 123456), 400, 'INVALID_CODE');
  assertLegacyError(await call(env, 'POST', '/api/redeem', { body: { code: null } }), 400, 'MISSING_CODE');

  // 演示码永不接受（即使 D1 中被人为塞入同名记录）
  for (const demo of ['DEMO-ECOM-2026', 'demo-ecom-2026', '  DEMO-ECOM-2026  ']) {
    assertLegacyError(await redeem(env, demo), 400, 'DEMO_CODE_NOT_ACCEPTED');
  }
  env.STORE_DB.db
    .prepare(
      `INSERT INTO membership_codes (code, order_id, sku_id, tier, status, source, issued_at, created_at, updated_at)
       VALUES ('DEMO-ECOM-2026', 'EC-MANUAL-DEMO', 'pro-lifetime', 'lifetime', 'ACTIVE', 'kv_stock', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`
    )
    .run();
  assertLegacyError(await redeem(env, 'DEMO-ECOM-2026'), 400, 'DEMO_CODE_NOT_ACCEPTED');
  assert.equal(
    env.STORE_DB.row("SELECT redeem_count FROM membership_codes WHERE code='DEMO-ECOM-2026'").redeem_count,
    0
  );

  // 格式非法
  assertLegacyError(await redeem(env, 'bad code!!'), 400, 'INVALID_CODE');
  assertLegacyError(await redeem(env, 'a'.repeat(200)), 400, 'INVALID_CODE');
  assertLegacyError(await redeem(env, '中文卡密'), 400, 'INVALID_CODE');

  // 合法格式但不存在
  assertLegacyError(await redeem(env, 'ECOM-PRO-AAAA-BBBB-CCCC-DDDD'), 404, 'CODE_NOT_FOUND');

  // 已撤销
  const revokedOrder = await paidMembershipOrder(env, 'pro-lifetime');
  env.STORE_DB.db
    .prepare("UPDATE membership_codes SET status='REVOKED', revoked_at='2026-02-01T00:00:00.000Z', revoke_reason='测试撤销' WHERE code=?")
    .run(revokedOrder.code);
  assertLegacyError(await redeem(env, revokedOrder.code), 403, 'CODE_REVOKED');
  assert.equal(codeRow(env, revokedOrder.code).redeem_count, 0);

  // 已过期（显式 EXPIRED 状态）
  const expiredOrder = await paidMembershipOrder(env, 'pro-annual');
  env.STORE_DB.db.prepare("UPDATE membership_codes SET status='EXPIRED' WHERE code=?").run(expiredOrder.code);
  assertLegacyError(await redeem(env, expiredOrder.code), 410, 'CODE_EXPIRED');
  assert.equal(codeRow(env, expiredOrder.code).redeem_count, 0);

  // 超过 expires_at 的 ACTIVE 卡密（到期时间已过）→ 410 并落库 EXPIRED
  const staleOrder = await paidMembershipOrder(env, 'pro-annual');
  env.STORE_DB.db
    .prepare("UPDATE membership_codes SET expires_at='2020-01-01T00:00:00.000Z' WHERE code=?")
    .run(staleOrder.code);
  assertLegacyError(await redeem(env, staleOrder.code), 410, 'CODE_EXPIRED');
  const staleRow = codeRow(env, staleOrder.code);
  assert.equal(staleRow.status, 'EXPIRED');
  assert.equal(staleRow.redeem_count, 0);
  assertLegacyError(await redeem(env, staleOrder.code), 410, 'CODE_EXPIRED');
});

await test('/api/redeem：未绑定 D1 返回 503，仅允许 POST，CORS 遵守白名单', async () => {
  const envNoDb = makeEnv({ STORE_DB: undefined });
  assertLegacyError(await redeem(envNoDb, 'ECOM-PRO-AAAA-BBBB-CCCC-DDDD'), 503, 'REDEEM_NOT_CONFIGURED');
  // 演示码校验先于配置检查
  assertLegacyError(await redeem(envNoDb, 'DEMO-ECOM-2026'), 400, 'DEMO_CODE_NOT_ACCEPTED');

  const env = makeEnv();
  const get = await call(env, 'GET', '/api/redeem');
  assertLegacyError(get, 405, 'METHOD_NOT_ALLOWED');

  // 预检：允许来源回显 ACAO；不允许来源 403 CORS_FORBIDDEN
  const preflightOk = await call(env, 'OPTIONS', '/api/redeem', { origin: ALLOWED_ORIGIN });
  assert.equal(preflightOk.status, 204);
  assert.equal(preflightOk.headers.get('Access-Control-Allow-Origin'), ALLOWED_ORIGIN);
  assert.match(preflightOk.headers.get('Access-Control-Allow-Methods') || '', /POST/);

  const preflightBad = await call(env, 'OPTIONS', '/api/redeem', { origin: 'https://evil.example.com' });
  assert.equal(preflightBad.status, 403);
  assert.equal(preflightBad.json.code, 'CORS_FORBIDDEN');

  // 非法来源 POST 不返回 ACAO，但校验逻辑仍生效
  const { code } = await paidMembershipOrder(env, 'pro-lifetime');
  const badOrigin = await redeem(env, code, { origin: 'https://evil.example.com' });
  assert.equal(badOrigin.status, 200, badOrigin.text);
  assert.equal(badOrigin.headers.get('Access-Control-Allow-Origin'), null);
});

/* -------------------------------------------------------------------------- */
/* 5. 退款撤销                                                                 */
/* -------------------------------------------------------------------------- */

section('5. 退款撤销激活卡密');

await test('部分退款不撤销；补退至全额后自动撤销并记录时间与原因；兑换立即拒绝', async () => {
  const env = makeEnv();
  const { orderNo, code } = await paidMembershipOrder(env, 'pro-lifetime');

  // 先兑换一次
  const before = await redeem(env, code);
  assert.equal(before.status, 200);

  // 部分退款 10 元
  const partial = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo, outRequestNo: 'RF-PART-0001', refundAmount: '10.00', reason: '部分补偿' },
  });
  assert.equal(partial.status, 200, partial.text);
  assert.equal(partial.json.ok, true);
  assert.equal(partial.json.status, 'PAID');
  assert.equal(partial.json.refundStatus, 'SUCCESS');
  assert.equal(partial.json.refundedAmount, '10.00');
  assert.equal(partial.json.remainingRefundable, '89.00');
  const rowAfterPartial = codeRow(env, code);
  assert.equal(rowAfterPartial.status, 'ACTIVE');
  assert.equal(rowAfterPartial.revoked_at, null);
  assert.equal(rowAfterPartial.revoke_reason, null);
  // 部分退款后仍可兑换
  const mid = await redeem(env, code);
  assert.equal(mid.status, 200, mid.text);
  assert.equal(mid.json.redeemCount, 2);

  // 退剩余全部（89 元）→ REFUNDED + 自动撤销
  const rest = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo, outRequestNo: 'RF-FULL-0002', reason: '用户申请全额退款' },
  });
  assert.equal(rest.status, 200, rest.text);
  assert.equal(rest.json.ok, true);
  assert.equal(rest.json.status, 'REFUNDED');
  assert.equal(rest.json.refundStatus, 'SUCCESS');
  assert.equal(rest.json.refundedAmount, '99.00');
  assert.equal(rest.json.remainingRefundable, '0.00');

  const revokedRow = codeRow(env, code);
  assert.equal(revokedRow.status, 'REVOKED');
  assert.ok(revokedRow.revoked_at);
  assert.equal(revokedRow.revoke_reason, '用户申请全额退款');
  // 撤销保留历史兑换记录
  assert.equal(revokedRow.redeem_count, 2);
  assert.ok(revokedRow.redeemed_at);

  const after = await redeem(env, code);
  assertLegacyError(after, 403, 'CODE_REVOKED');
  assert.equal(codeRow(env, code).redeem_count, 2, '撤销后的兑换不得再递增计数');
});

await test('一次性全额退款（不传金额）默认撤销，原因缺省写入默认中文原因', async () => {
  const env = makeEnv();
  const { orderNo, code } = await paidMembershipOrder(env, 'pro-annual');
  const res = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo },
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.status, 'REFUNDED');
  assert.equal(res.json.refundAmount, '199.00');
  const row = codeRow(env, code);
  assert.equal(row.status, 'REVOKED');
  assert.ok(row.revoked_at);
  assert.equal(row.revoke_reason, '订单全额退款，自动撤销激活卡密');
  assertLegacyError(await redeem(env, code), 403, 'CODE_REVOKED');
});

await test('全额退款幂等重放：不重复撤销、保留首次撤销信息；可修复异常中断的漏撤销', async () => {
  const env = makeEnv();
  const { orderNo, code } = await paidMembershipOrder(env, 'pro-lifetime');
  const first = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo, outRequestNo: 'RF-IDEMP-0001', reason: '重复申请' },
  });
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.status, 'REFUNDED');
  const firstRevokedAt = codeRow(env, code).revoked_at;
  assert.ok(firstRevokedAt);

  await new Promise((resolve) => setTimeout(resolve, 5));
  const replay = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo, outRequestNo: 'RF-IDEMP-0001', reason: '另一个原因' },
  });
  assert.equal(replay.status, 200, replay.text);
  assert.equal(replay.json.idempotent, true);
  assert.equal(replay.json.status, 'REFUNDED');
  const rowAfterReplay = codeRow(env, code);
  assert.equal(rowAfterReplay.status, 'REVOKED');
  assert.equal(rowAfterReplay.revoked_at, firstRevokedAt, '重放不应覆盖首次撤销时间');
  assert.equal(rowAfterReplay.revoke_reason, '重复申请');

  // 模拟此前撤销写入失败：将卡密强行恢复 ACTIVE 后用同一 outRequestNo 重放 → 自动补撤销
  env.STORE_DB.db
    .prepare("UPDATE membership_codes SET status='ACTIVE', revoked_at=NULL, revoke_reason=NULL WHERE code=?")
    .run(code);
  const repair = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo, outRequestNo: 'RF-IDEMP-0001', reason: '重放修复' },
  });
  assert.equal(repair.status, 200, repair.text);
  assert.equal(repair.json.idempotent, true);
  const repairedRow = codeRow(env, code);
  assert.equal(repairedRow.status, 'REVOKED');
  assert.ok(repairedRow.revoked_at);
  assert.equal(repairedRow.revoke_reason, '重放修复');
  assertLegacyError(await redeem(env, code), 403, 'CODE_REVOKED');
});

await test('撤销历史：无 D1 卡密记录的旧会员订单退款不报错、不影响卡密表', async () => {
  const env = makeEnv();
  const legacyNo = 'EC20260101000000LEGACY';
  const nowIso = new Date().toISOString();
  await env.STORE_KV.put(
    `order:${legacyNo}`,
    JSON.stringify({
      orderNo: legacyNo,
      queryToken: 'legacy-token-xxxxxxxxxxxxxxxxxxxx',
      skuId: 'pro-lifetime',
      skuName: '电商策库 · 早鸟永久买断',
      skuTitle: '电商策库 · 早鸟永久买断',
      bizType: 'membership',
      quantity: 1,
      unitPriceCents: 9900,
      amountCents: 9900,
      amount: '99.00',
      contact: '',
      isStorePro: false,
      status: 'PAID',
      createdAt: nowIso,
      paidAt: nowIso,
      expiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
      mode: 'demo',
      payMethod: 'alipay_page_pay',
      activationCode: 'LEGACY-OLD-CODE-01',
    })
  );
  const res = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo: legacyNo, reason: '旧单退款' },
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.status, 'REFUNDED');
  assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM membership_codes').c, 0);
});

/* -------------------------------------------------------------------------- */
/* 6. 生产红线与商店 SKU 契约不变                                              */
/* -------------------------------------------------------------------------- */

section('6. 生产红线 / 商店 SKU 不变');

await test('生产环境：demo-confirm 403 DEMO_DISABLED、mock-pay 404 MOCK_DISABLED、会员缺支付宝配置拒绝下单', async () => {
  const env = makeEnv({
    ENVIRONMENT: 'production',
    PAYMENT_MODE: 'demo',
    MOCK_MODE: 'true',
    STORE_ONLINE_CONFIRMED_SKUS: '',
  });
  assertLegacyError(
    await call(env, 'POST', '/api/orders/demo-confirm', { body: { orderNo: 'EC20260101000000TEST', token: 'x' } }),
    403,
    'DEMO_DISABLED'
  );
  assertLegacyError(
    await call(env, 'POST', '/api/orders/mock-pay', { body: { orderNo: 'EC20260101000000TEST', token: 'x' } }),
    404,
    'MOCK_DISABLED'
  );
  const create = await call(env, 'POST', '/api/orders/create', {
    body: { skuId: 'pro-lifetime', quantity: 1, bizType: 'membership' },
  });
  assertLegacyError(create, 500, 'PAYMENT_NOT_CONFIGURED');
  assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM membership_codes').c, 0);
  assert.equal((await env.STORE_KV.list({ prefix: 'order:' })).keys.length, 0);

  // 生产健康检查不因 DEMO 环境变量误报 demo
  const health = await call(env, 'GET', '/api/health');
  assert.equal(health.json.mode, 'production');
  assert.equal(health.json.membership.autoIssue, true);
  assert.equal(health.json.membership.demoCodeAccepted, false);
});

await test('生产环境 /api/redeem：有效 D1 卡密可兑换，演示码永不接受', async () => {
  const env = makeEnv({ ENVIRONMENT: 'production' });
  // 预置一张由非生产签发流程产生并落库的真实卡密（模拟已售出年卡迁移/签发）
  env.STORE_DB.db
    .prepare(
      `INSERT INTO membership_codes (code, order_id, sku_id, tier, status, source, issued_at, expires_at, created_at, updated_at)
       VALUES ('ECOM-PRO-ABCD-EFGH-JKLM-NPQR', 'EC-PROD-ORDER-001', 'pro-annual', 'annual', 'ACTIVE', 'auto', '2026-12-01T00:00:00.000Z', '2027-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`
    )
    .run();
  const ok = await redeem(env, 'ECOM-PRO-ABCD-EFGH-JKLM-NPQR', { origin: ALLOWED_ORIGIN });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.tier, 'annual');
  assert.equal(ok.json.planLabel, '年度会员 · 五大岗位权益');

  assertLegacyError(await redeem(env, 'DEMO-ECOM-2026'), 400, 'DEMO_CODE_NOT_ACCEPTED');
});

await test('商店 SKU 契约不变：store-pro 与非白名单 6 个 AI 代充/礼品卡 SKU 仍受白名单约束', async () => {
  const env = makeEnv({
    ENVIRONMENT: 'production',
    PAYMENT_MODE: 'demo',
    STORE_ONLINE_CONFIRMED_SKUS: 'store-pro',
    ALIPAY_APP_ID: '',
    ALIPAY_PRIVATE_KEY: '',
  });
  const deniedSkus = ['chatgpt-plus', 'claude-pro', 'cursor-pro', 'us-apple-gift', 'hk-apple-gift', 'cloud-api'];
  for (const skuId of deniedSkus) {
    const res = await call(env, 'POST', '/api/orders/create', {
      body: { skuId, quantity: 1, bizType: 'store' },
    });
    assertLegacyError(res, 403, 'ONLINE_SKU_NOT_CONFIRMED');
  }
  // store-pro 已确认：进入支付配置校验（而非白名单拒绝）
  const storePro = await call(env, 'POST', '/api/orders/create', {
    body: { skuId: 'store-pro', quantity: 1, bizType: 'store' },
  });
  assert.equal(storePro.status, 500, storePro.text);
  assert.equal(storePro.json.code, 'PAYMENT_NOT_CONFIGURED');

  // 非生产 demo 环境下，已确认商店订单照常下单/付款，不写 membership_codes
  const demoEnv = makeEnv({ STORE_ONLINE_CONFIRMED_SKUS: 'store-pro,chatgpt-plus' });
  for (const skuId of deniedSkus.filter((s) => s !== 'chatgpt-plus')) {
    const res = await call(demoEnv, 'POST', '/api/orders/create', {
      body: { skuId, quantity: 1, bizType: 'store' },
    });
    assertLegacyError(res, 403, 'ONLINE_SKU_NOT_CONFIRMED');
  }
  await demoEnv.STORE_KV.put('stock:store-pro', JSON.stringify(['STORE-PRO-CODE-01']));
  const storeProCreate = await call(demoEnv, 'POST', '/api/orders/create', {
    body: { skuId: 'store-pro', quantity: 1, bizType: 'store' },
  });
  assert.equal(storeProCreate.status, 200, storeProCreate.text);
  const storeProPaid = await call(demoEnv, 'POST', '/api/orders/demo-confirm', {
    body: { orderNo: storeProCreate.json.orderNo, token: storeProCreate.json.queryToken },
  });
  assert.equal(storeProPaid.status, 200, storeProPaid.text);
  assert.equal(storeProPaid.json.status, 'PAID');
  assert.equal(demoEnv.STORE_DB.row('SELECT COUNT(*) AS c FROM membership_codes').c, 0);
});

await test('未绑定 D1 的旧流程保持原行为：空库存 409 OUT_OF_STOCK，有库存按旧逻辑发码', async () => {
  const env = makeEnv({ STORE_DB: undefined });
  const noStock = await call(env, 'POST', '/api/orders/create', {
    body: { skuId: 'pro-lifetime', quantity: 1, bizType: 'membership' },
  });
  assertLegacyError(noStock, 409, 'OUT_OF_STOCK');

  await env.STORE_KV.put('stock:pro-lifetime', JSON.stringify(['LEGACY-KV-CODE-01', 'LEGACY-KV-CODE-02']));
  const created = await createMembershipOrder(env, 'pro-lifetime');
  const paid = await demoPay(env, created.orderNo, created.queryToken);
  assert.equal(paid.json.status, 'PAID');
  assert.equal(paid.json.activationCode, 'LEGACY-KV-CODE-01');
  assert.deepEqual(await kvStock(env, 'pro-lifetime'), ['LEGACY-KV-CODE-02']);
  assertLegacyError(await redeem(env, 'LEGACY-KV-CODE-01'), 503, 'REDEEM_NOT_CONFIGURED');
});

/* -------------------------------------------------------------------------- */
/* 汇总                                                                        */
/* -------------------------------------------------------------------------- */

console.log(`\n[membership-test] ${passed} passed, ${failed} failed`);
if (failed > 0) {
  for (const f of failures) {
    console.error(`- ${f.name}`);
  }
  process.exit(1);
}
