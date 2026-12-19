#!/usr/bin/env node
/**
 * workers/alipay-store-api Stage 1b 隔离自测：
 * 「商店会员权益」改版、0005 查单凭据迁移、邮箱/QQ + 查单密码查单、
 * memberContact/memberQueryPin 会员价、管理端重置查单密码、/store/terms/ 条款接口。
 * ---------------------------------------------------------------------------
 * 零外部依赖、零真实网络请求：
 *   - node:sqlite 内存库模拟 Cloudflare D1（支持故障注入以验证事务原子回滚）；
 *   - MemoryKV 模拟 Cloudflare KV（支持 TTL 观测）；
 *   - 覆盖：
 *     1) 0005 迁移静态与 schema 检查、可重复执行、旧库原地无损升级、schema 门禁；
 *     2) 「商店会员权益」默认价格/目录/设置与正式条款默认文案；
 *     3) 联系人规范化、PBKDF2 查单密码哈希与接口校验错误矩阵；
 *     4) 查单凭据写入、旧客户端兼容、人工单幂等重放不覆盖、落库失败原子回滚；
 *     5) 账号查单完整流程（订单字段、卡密/交付码可见性、会员凭证、限流计数清理）；
 *     6) PAID+UNFULFILLED 查单触发幂等补偿履约；
 *     7) 反枚举、IP/联系人双维度 5 次 15 分钟限流、与管理员鉴权限流隔离、CORS/方法/JSON 封装；
 *     8) 每联系人最多返回最新 50 单；
 *     9) memberContact/memberQueryPin 会员价（在线/人工/预览）与失效、撤销、未支付拒绝；
 *    10) 管理端订单视图 hasQueryPin/buyerContact、控制台 q/search 搜索、旧表结构兼容；
 *    11) POST /api/admin/orders/reset-pin 校验、鉴权限流、CORS、重置结果、旧密码失效与敏感信息不泄露；
 *    12) GET /api/store/terms 默认条款、设置局部更新/转义/截断/校验原子性、CORS 与方法。
 *
 * 运行：node workers/alipay-store-api/tests/account-lookup-terms-test.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import worker from '../src/index.ts';
import { DEFAULT_CATALOG } from '../src/catalog.ts';
import {
  DEFAULT_SETTINGS,
  DEFAULT_TERMS_CONTENT,
  DEFAULT_TERMS_TITLE,
} from '../src/catalog-promo.ts';
import { ApiError } from '../src/errors.ts';
import {
  QUERY_PIN_PATTERN,
  QUERY_PIN_SALT_BYTES,
  QUERY_PIN_ITERATIONS,
  QUERY_PIN_HASH_BITS,
  LOOKUP_FAIL_PREFIX,
  LOOKUP_MAX_FAILURES,
  LOOKUP_LOCK_SECONDS,
  normalizeBuyerContact,
  requireBuyerContact,
  requireQueryPin,
  parseOptionalQueryPin,
  hasMemberContactCredential,
  sha256Hex,
  deriveQueryPinHash,
  constantTimeEqualText,
  createQueryPinDigest,
  verifyQueryPin,
  lookupFailContactKey,
  lookupFailIpKey,
  buildLookupFailKeys,
} from '../src/store-access.ts';
import {
  AUTH_LOCK_SECONDS,
  AUTH_MAX_FAILURES,
  getAuthFailKey,
  hashClientIp,
} from '../src/console.ts';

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
    console.error(`        ${error && error.stack ? error.stack.split('\n').slice(0, 10).join('\n        ') : error}`);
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

const OLD_SCHEMA_SQL = [MIGRATION_0001_SQL, MIGRATION_0002_SQL, MIGRATION_0003_SQL].join('\n');
const MIGRATION_0004_BASE_SQL = [OLD_SCHEMA_SQL, MIGRATION_0004_SQL].join('\n');
const MIGRATION_SQL = [OLD_SCHEMA_SQL, MIGRATION_0004_SQL, MIGRATION_0005_SQL].join('\n');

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
  constructor(sql = MIGRATION_SQL) {
    this.db = new DatabaseSync(':memory:');
    this.db.exec(sql);
    this.batchCount = 0;
    this.failNextBatchAt = -1;
    this.failNextBatchLast = false;
  }

  prepare(sql) {
    return new SqliteStatement(this, sql);
  }

  async exec(sql) {
    this.db.exec(sql);
  }

  async batch(statements) {
    let failIndex = -1;
    if (this.failNextBatchLast) {
      failIndex = statements.length - 1;
      this.failNextBatchLast = false;
    } else if (this.failNextBatchAt >= 0) {
      failIndex = this.failNextBatchAt;
      this.failNextBatchAt = -1;
    }
    this.batchCount += 1;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const results = [];
      for (let i = 0; i < statements.length; i += 1) {
        if (i === failIndex) throw new Error('simulated batch failure');
        results.push(await statements[i].run());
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
    /** @type {Map<string, { value: string | Uint8Array, expiresAt: number }>} */
    this.store = new Map();
  }

  async get(key, options = {}) {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAt > 0 && entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return null;
    }
    if (options && options.type === 'arrayBuffer') {
      if (typeof entry.value === 'string') {
        return new TextEncoder().encode(entry.value).buffer;
      }
      if (entry.value instanceof Uint8Array) {
        return entry.value.buffer.slice(
          entry.value.byteOffset,
          entry.value.byteOffset + entry.value.byteLength
        );
      }
      return null;
    }
    if (typeof entry.value === 'string') return entry.value;
    if (entry.value instanceof Uint8Array) return new TextDecoder().decode(entry.value);
    return entry.value;
  }

  async put(key, value, options = {}) {
    const ttl = options && Number(options.expirationTtl) > 0 ? Number(options.expirationTtl) : 0;
    let stored;
    if (typeof value === 'string') stored = value;
    else if (value instanceof ArrayBuffer) stored = new Uint8Array(value.slice(0));
    else if (ArrayBuffer.isView(value)) {
      stored = new Uint8Array(
        value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
      );
    } else stored = String(value);
    this.store.set(key, { value: stored, expiresAt: ttl > 0 ? Date.now() + ttl * 1000 : 0 });
  }

  async delete(key) {
    this.store.delete(key);
  }

  async list(options = {}) {
    const prefix = options.prefix || '';
    const keys = [...this.store.keys()].filter((key) => key.startsWith(prefix)).sort();
    return { keys: keys.map((name) => ({ name })), list_complete: true, cursor: undefined };
  }
}

const ADMIN_TOKEN = 'catalog-promo-admin-token-9f3a';
const CONSOLE_SLUG = 'c0n50le-9f3a7b2c1d';
const BASE = 'https://api.example.com';
const ALLOWED_ORIGIN = 'https://shop.example.com';
const EVIL_ORIGIN = 'https://evil.example.com';
const TEST_IP = '198.51.100.10';
const DAY_MS = 24 * 60 * 60 * 1000;

const BASE_ORDER_KEYS = [
  'orderId',
  'skuId',
  'skuName',
  'quantity',
  'amount',
  'subtotal',
  'discount',
  'couponCode',
  'status',
  'fulfillmentStatus',
  'fulfillmentKind',
  'accountInfo',
  'createdAt',
  'paidAt',
  'deliveredAt',
  'expiresAt',
  'items',
  'itemCount',
  'userIdBound',
].sort();
const PAID_ORDER_KEYS = [...BASE_ORDER_KEYS, 'voucherCode', 'deliveryCode'].sort();

const EXTENDED_SETTINGS_KEYS = [
  'accountsEnabled',
  'cartMaxQtyPerSku',
  'cartMaxSkus',
  'confirmedSkus',
  'cookieMode',
  'guestCheckoutEnabled',
  'memberQuotaPolicy',
  'onlineEnabled',
  'requireEmailVerification',
  'tutorialsEnabled',
];
const pickCoreSettings = (settings) => {
  const core = {};
  for (const key of Object.keys(settings)) {
    if (!EXTENDED_SETTINGS_KEYS.includes(key)) core[key] = settings[key];
  }
  return core;
};

const SETTINGS_KEYS = [
  'afterSaleNotice',
  'contactWechat',
  'memberAnnualOrderLimit',
  'memberMonthlyOrderLimit',
  'promoBanner',
  'showLowStockBadge',
  'showSoldCount',
  'termsContent',
  'termsTitle',
  ...EXTENDED_SETTINGS_KEYS,
].sort();
const DB_SETTING_KEY_MAP = {
  promoBanner: 'promo_banner',
  contactWechat: 'contact_wechat',
  afterSaleNotice: 'after_sale_notice',
  showSoldCount: 'show_sold_count',
  showLowStockBadge: 'show_low_stock_badge',
  termsTitle: 'terms_title',
  termsContent: 'terms_content',
  memberMonthlyOrderLimit: 'member_monthly_order_limit',
  memberAnnualOrderLimit: 'member_annual_order_limit',
};
const DB_SETTING_KEYS = Object.values(DB_SETTING_KEY_MAP).sort();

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
    RESTOCK_THRESHOLD: '2',
    CONSOLE_PATH: CONSOLE_SLUG,
    ...overrides,
  };
}

const adminHeaders = (token = ADMIN_TOKEN, ip = TEST_IP) => ({
  Authorization: `Bearer ${token}`,
  'CF-Connecting-IP': ip,
});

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

async function adminCall(env, path, body, options = {}) {
  const { token = ADMIN_TOKEN, ip = TEST_IP, origin, headers = {}, method = 'POST', rawBody } = options;
  return call(env, method, path, {
    headers: { ...adminHeaders(token, ip), ...headers },
    body,
    rawBody,
    origin,
  });
}

function assertLegacyError(res, status, code) {
  assert.equal(res.status, status, `期望 ${status}，实际 ${res.status}：${res.text}`);
  assert.equal(res.json && res.json.ok, false, `旧接口错误应带 ok:false：${res.text}`);
  assert.equal(typeof res.json.error, 'string');
  assert.ok(res.json.error.length > 0);
  assert.match(res.json.error, /[一-鿿]/, `错误消息应为中文：${res.json.error}`);
  if (code) assert.equal(res.json.code, code, `期望错误码 ${code}，实际 ${res.json && res.json.code}`);
}

function assertContractError(res, status, code) {
  assert.equal(res.status, status, `期望 ${status}，实际 ${res.status}：${res.text}`);
  assert.equal(res.json && res.json.ok, undefined, `契约接口错误不应带外层 ok 包装：${res.text}`);
  assert.equal(typeof res.json.error, 'string');
  assert.ok(res.json.error.length > 0);
  if (code) assert.equal(res.json.code, code, `期望错误码 ${code}，实际 ${res.json && res.json.code}`);
}

async function expectApiError(operation, status, code, message) {
  let error = null;
  try {
    await operation();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error instanceof ApiError, `期望抛出 ApiError，实际：${error}`);
  assert.equal(error.status, status);
  assert.equal(error.code, code);
  assert.equal(error.message, message);
  return error;
}

function dbRow(env, sql, ...params) {
  return env.STORE_DB.row(sql, ...params);
}

function dbRows(env, sql, ...params) {
  return env.STORE_DB.rows(sql, ...params);
}

function dbCount(env, table, where = '', ...params) {
  const row = dbRow(env, `SELECT COUNT(*) AS c FROM ${table}${where ? ` WHERE ${where}` : ''}`, ...params);
  return Number(row?.c ?? 0);
}

function rawExec(env, sql, ...params) {
  return env.STORE_DB.db.prepare(sql).run(...params.map(normalizeBindValue));
}

function kvKeys(env, prefix) {
  return [...env.STORE_KV.store.keys()].filter((key) => key.startsWith(prefix)).sort();
}

function kvSnapshot(env, prefix = '') {
  return [...env.STORE_KV.store.entries()]
    .filter(([key]) => key.startsWith(prefix))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, entry]) => ({
      key,
      value: typeof entry.value === 'string' ? entry.value : `bytes:${entry.value.length}`,
      expiresAt: entry.expiresAt,
    }));
}

function orderDbSnapshot(env) {
  return {
    orders: dbRows(env, 'SELECT * FROM store_orders ORDER BY order_id'),
    access: dbRows(env, 'SELECT * FROM store_order_access ORDER BY order_id'),
    events: dbRows(env, 'SELECT * FROM store_order_events ORDER BY id'),
    metas: dbRows(env, 'SELECT * FROM store_order_meta ORDER BY order_id'),
    memberships: dbRows(env, 'SELECT * FROM store_memberships ORDER BY order_id'),
    couponUsed: dbRows(env, 'SELECT code, used_count FROM store_coupons ORDER BY code'),
  };
}

function orderStateSnapshot(env) {
  return { ...orderDbSnapshot(env), kv: kvSnapshot(env) };
}

function assertNoSecretsInTexts(values, secrets) {
  const texts = values.map((value) => (typeof value === 'string' ? value : JSON.stringify(value)));
  for (const secret of secrets) {
    assert.ok(typeof secret === 'string' && secret.length > 0, '测试敏感值必须是非空字符串');
    for (const text of texts) {
      assert.equal(
        text.includes(secret),
        false,
        `响应/审计文本泄露敏感值（长度 ${secret.length}）：${secret.slice(0, 4)}…`
      );
    }
  }
}

async function importStock(env, skuId, codes, ip = TEST_IP) {
  const res = await adminCall(env, '/api/admin/stock/import', { skuId, codes }, { ip });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  return res.json;
}

async function upsertProduct(env, payload, options = {}) {
  return adminCall(env, '/api/admin/products/upsert', payload, options);
}

async function upsertProductOk(env, payload) {
  const res = await upsertProduct(env, payload);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.ok(res.json.product);
  return res.json.product;
}

async function upsertCoupon(env, payload, options = {}) {
  return adminCall(env, '/api/admin/coupons/upsert', payload, options);
}

async function upsertCouponOk(env, payload) {
  const res = await upsertCoupon(env, payload);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.ok(res.json.coupon);
  return res.json.coupon;
}

async function manualOrder(env, payload, options = {}) {
  return call(env, 'POST', '/api/store/manual', { body: payload, ...options });
}

async function onlineOrder(env, payload, options = {}) {
  return call(env, 'POST', '/api/orders/create', { body: payload, ...options });
}

async function demoConfirm(env, orderNo, token) {
  return call(env, 'POST', '/api/orders/demo-confirm', { body: { orderNo, token } });
}

async function lookupOrder(env, orderId, queryToken) {
  return call(env, 'POST', '/api/store/lookup', { body: { orderId, queryToken } });
}

async function memberOf(env, payload) {
  return call(env, 'POST', '/api/store/member', { body: payload });
}

async function adminOrders(env, body = {}, options = {}) {
  return adminCall(env, '/api/admin/orders', body, options);
}

async function consoleOrders(env, body, options = {}) {
  return adminCall(env, '/api/admin/console/orders', body, options);
}

async function consoleDetail(env, orderId, options = {}) {
  return adminCall(env, '/api/admin/console/order-detail', { orderId }, options);
}

async function resetPin(env, body, options = {}) {
  return adminCall(env, '/api/admin/orders/reset-pin', body, options);
}

async function accountLookup(env, body, options = {}) {
  const { ip = TEST_IP, origin = ALLOWED_ORIGIN, headers = {} } = options;
  return call(env, 'POST', '/api/store/account/lookup', {
    body,
    origin,
    headers: { 'CF-Connecting-IP': ip, ...headers },
  });
}

async function previewCoupon(env, body, options = {}) {
  return call(env, 'POST', '/api/store/coupon/preview', { body, origin: ALLOWED_ORIGIN, ...options });
}

async function publicTerms(env, options = {}) {
  return call(env, 'GET', '/api/store/terms', { origin: ALLOWED_ORIGIN, ...options });
}

/** 下单（在线）→ demo 支付确认，返回 { order, confirm } */
async function createPaidOnlineOrder(env, payload) {
  const created = await onlineOrder(env, payload);
  assert.equal(created.status, 200, created.text);
  assert.equal(created.json.ok, true);
  assert.equal(created.json.mode, 'demo');
  const confirm = await demoConfirm(env, created.json.orderNo, created.json.queryToken);
  assert.equal(confirm.status, 200, confirm.text);
  assert.equal(confirm.json.ok, true);
  return { order: created.json, confirm: confirm.json };
}

async function createManualOrderOk(env, payload) {
  const res = await manualOrder(env, payload);
  assert.equal(res.status, 200, res.text);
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
  assert.equal(res.json.status, 'PENDING');
  return res.json;
}

/* -------------------------------------------------------------------------- */
/* 1. 0005 迁移静态检查 / schema / 升级 / 门禁                                  */
/* -------------------------------------------------------------------------- */

section('1. 0005 迁移静态检查、schema、可重复执行、旧库无损升级与 schema 门禁');

await test('0005 仅含 2 条 IF NOT EXISTS 语句，无破坏性关键字，不改 store_orders', async () => {
  const stripped = MIGRATION_0005_SQL.replace(/--[^\n]*/g, ' ');
  const statements = stripped
    .split(';')
    .map((stmt) => stmt.trim())
    .filter(Boolean);
  assert.equal(statements.length, 2, `应仅含 CREATE TABLE + CREATE INDEX 两条语句，实际 ${statements.length}`);
  assert.match(statements[0], /^CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+store_order_access\b/i);
  assert.match(statements[1], /^CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_store_order_access_contact\b/i);

  const creates = [...stripped.matchAll(/CREATE\s+(TABLE|INDEX)\b[^;]*/gi)].map((m) => m[0]);
  assert.equal(creates.length, 2);
  for (const stmt of creates) {
    assert.match(stmt, /CREATE\s+(TABLE|INDEX)\s+IF\s+NOT\s+EXISTS/i);
  }
  for (const pattern of [
    /\bDROP\s+(TABLE|INDEX)\b/i,
    /\bALTER\s+TABLE\b/i,
    /\bDELETE\s+FROM\b/i,
    /\bUPDATE\s+\w+\s+SET\b/i,
    /\bTRUNCATE\b/i,
    /\bINSERT\s+(OR\s+\w+\s+)?INTO\b/i,
    /\bREPLACE\s+INTO\b/i,
    /\bPRAGMA\b/i,
    /CREATE\s+TRIGGER/i,
  ]) {
    assert.equal(pattern.test(stripped), false, `不得包含 ${pattern}`);
  }
  assert.equal(/\bstore_orders\b/.test(stripped), false, '0005 不得改写/引用 store_orders 表结构');
});

await test('全量迁移后 store_order_access 列/索引精确，且重复执行 0005 幂等保留数据', async () => {
  const fresh = new SqliteD1();
  const cols = fresh.rows('PRAGMA table_info(store_order_access)');
  assert.deepEqual(
    cols.map((col) => col.name),
    ['order_id', 'buyer_contact_norm', 'buyer_contact_raw', 'pin_salt', 'pin_hash', 'created_at', 'updated_at']
  );
  for (const col of cols) {
    assert.equal(col.type, 'TEXT', `${col.name} 应为 TEXT`);
    assert.equal(col.notnull, 1, `${col.name} 应为 NOT NULL`);
    assert.equal(col.dflt_value, null, `${col.name} 不应有默认值`);
    assert.equal(col.pk, col.name === 'order_id' ? 1 : 0, `${col.name} 主键标记不正确`);
  }
  const idxInfo = fresh.rows("PRAGMA index_info('idx_store_order_access_contact')");
  assert.deepEqual(idxInfo.map((row) => row.name), ['buyer_contact_norm', 'created_at']);
  const idxSql = fresh.row(
    "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_store_order_access_contact'"
  ).sql;
  assert.match(idxSql, /ON\s+store_order_access\s*\(\s*buyer_contact_norm\s*,\s*created_at\s+DESC\s*\)/i);

  const ordersSqlFresh = fresh.row(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'store_orders'"
  ).sql;
  const base = new SqliteD1(OLD_SCHEMA_SQL);
  const ordersSqlOld = base.row(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'store_orders'"
  ).sql;
  assert.equal(ordersSqlFresh, ordersSqlOld, '0004/0005 不应改动 store_orders 表结构');

  fresh.db.prepare(
    `INSERT INTO store_order_access
      (order_id, buyer_contact_norm, buyer_contact_raw, pin_salt, pin_hash, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run('IDEM-0005', 'email:idem@example.com', 'Idem@Example.com', 'a'.repeat(32), 'b'.repeat(64), '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  const schemaBefore = fresh.rows("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name");
  const rowBefore = fresh.row("SELECT * FROM store_order_access WHERE order_id = 'IDEM-0005'");

  fresh.db.exec(MIGRATION_0005_SQL);
  fresh.db.exec(MIGRATION_0005_SQL);

  assert.deepEqual(
    fresh.rows("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name"),
    schemaBefore,
    '重复执行 0005 不应改动 sqlite_master'
  );
  assert.deepEqual(fresh.row("SELECT * FROM store_order_access WHERE order_id = 'IDEM-0005'"), rowBefore);
  assert.equal(
    fresh.row("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'store_orders'").sql,
    ordersSqlFresh
  );
});

await test('旧库 0001-0003 原地升级 0004→0005、0001-0004 升级 0005 均无损且可重复执行', async () => {
  const old = new SqliteD1(OLD_SCHEMA_SQL);
  old.db.exec(`
    INSERT INTO store_orders
      (order_id, query_token, sku_id, sku_name, quantity, unit_price_cents, amount_cents, kind, mode,
       status, fulfillment_status, fulfillment_kind, contact, created_at, updated_at)
    VALUES
      ('LEGACY-ORDER-1', 'tok-legacy-1', 'store-pro', '旧年卡', 1, 9900, 9900, 'manual', 'manual',
       'PAID', 'COMPLETED', 'membership_annual', 'legacy@example.com', '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z');
    INSERT INTO store_order_events
      (order_id, action, note, actor, to_status, to_fulfillment, created_at)
    VALUES
      ('LEGACY-ORDER-1', 'create_manual', '旧订单', 'system', 'PENDING', 'UNFULFILLED', '2025-01-01T00:00:00.000Z');
    INSERT INTO store_memberships
      (order_id, sku_id, active, starts_at, expires_at, created_at, updated_at)
    VALUES
      ('LEGACY-ORDER-1', 'store-pro', 1, '2025-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z');
    INSERT INTO store_stock_codes (sku_id, code, status, created_at)
    VALUES ('chatgpt-plus', 'CODE-LEGACY-1', 'AVAILABLE', '2025-01-01T00:00:00.000Z');
  `);
  const legacySnap = () => ({
    orders: old.rows('SELECT * FROM store_orders ORDER BY order_id'),
    events: old.rows('SELECT * FROM store_order_events ORDER BY id'),
    memberships: old.rows('SELECT * FROM store_memberships ORDER BY order_id'),
    stock: old.rows('SELECT * FROM store_stock_codes ORDER BY id'),
  });
  const before = legacySnap();
  const ordersSqlBefore = old.row(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'store_orders'"
  ).sql;

  old.db.exec(MIGRATION_0004_SQL);
  old.db.exec(MIGRATION_0005_SQL);
  old.db.exec(MIGRATION_0005_SQL);

  assert.deepEqual(legacySnap(), before, '旧库升级不得丢失/修改存量数据');
  assert.equal(
    old.row("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'store_orders'").sql,
    ordersSqlBefore,
    '升级不得改动 store_orders'
  );
  assert.equal(old.row('SELECT COUNT(*) AS c FROM store_order_access').c, 0);

  const base4 = new SqliteD1(MIGRATION_0004_BASE_SQL);
  base4.db.exec(`
    INSERT INTO store_products
      (sku_id, name, price_cents, checkout_mode, fulfillment_kind, created_at, updated_at)
    VALUES ('dyn-legacy', '旧库动态商品', 1200, 'manual', 'manual_service', '2025-02-01T00:00:00.000Z', '2025-02-01T00:00:00.000Z');
    INSERT INTO store_coupons
      (code, title, discount_type, discount_value, created_at, updated_at)
    VALUES ('LEG3', '旧库券', 'fixed_cents', 100, '2025-02-01T00:00:00.000Z', '2025-02-01T00:00:00.000Z');
    INSERT INTO store_settings (key, value_json, updated_at)
    VALUES ('contact_wechat', '"legacy-wx"', '2025-02-01T00:00:00.000Z');
    INSERT INTO store_orders
      (order_id, query_token, sku_id, sku_name, quantity, unit_price_cents, amount_cents, kind, mode,
       status, fulfillment_status, fulfillment_kind, contact, created_at, updated_at)
    VALUES
      ('LEGACY-ORDER-2', 'tok-legacy-2', 'dyn-legacy', '旧库动态商品', 1, 1200, 1200, 'manual', 'manual',
       'PENDING', 'UNFULFILLED', 'voucher_topup', 'legacy2@example.com', '2025-02-01T00:00:00.000Z', '2025-02-01T00:00:00.000Z');
    INSERT INTO store_order_meta
      (order_id, fulfillment_kind, subtotal_cents, discount_cents, coupon_code, account_info, created_at, updated_at)
    VALUES ('LEGACY-ORDER-2', 'manual_service', 1200, 0, '', 'acct-legacy', '2025-02-01T00:00:00.000Z', '2025-02-01T00:00:00.000Z');
  `);
  const base4Snap = () => ({
    orders: base4.rows('SELECT * FROM store_orders ORDER BY order_id'),
    events: base4.rows('SELECT * FROM store_order_events ORDER BY id'),
    memberships: base4.rows('SELECT * FROM store_memberships ORDER BY order_id'),
    stock: base4.rows('SELECT * FROM store_stock_codes ORDER BY id'),
    products: base4.rows('SELECT * FROM store_products ORDER BY sku_id'),
    coupons: base4.rows('SELECT * FROM store_coupons ORDER BY code'),
    settings: base4.rows('SELECT * FROM store_settings ORDER BY key'),
    metas: base4.rows('SELECT * FROM store_order_meta ORDER BY order_id'),
  });
  const before4 = base4Snap();
  const ordersSqlBefore4 = base4.row(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'store_orders'"
  ).sql;

  base4.db.exec(MIGRATION_0005_SQL);
  base4.db.exec(MIGRATION_0005_SQL);

  assert.deepEqual(base4Snap(), before4, '0004 库升级 0005 不得改动既有数据');
  assert.equal(
    base4.row("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'store_orders'").sql,
    ordersSqlBefore4
  );
  assert.equal(base4.row('SELECT COUNT(*) AS c FROM store_order_access').c, 0);
});

await test('schema 门禁：旧库缺 0004/0005 → 503 STORE_SCHEMA_NOT_READY；补迁移后恢复；未绑定 D1 → 500', async () => {
  const envOld = makeEnv({ STORE_DB: new SqliteD1(OLD_SCHEMA_SQL) });
  const termsOld = await publicTerms(envOld);
  assertLegacyError(termsOld, 503, 'STORE_SCHEMA_NOT_READY');
  assert.match(termsOld.json.error, /0004_store_catalog_promo\.sql/);
  const lookupOld = await accountLookup(envOld, { contact: 'none@example.com', queryPin: 'Ab12' }, { ip: '203.0.113.5' });
  assertLegacyError(lookupOld, 503, 'STORE_SCHEMA_NOT_READY');
  assert.match(lookupOld.json.error, /0004_store_catalog_promo\.sql/);

  const envBase4 = makeEnv({ STORE_DB: new SqliteD1(MIGRATION_0004_BASE_SQL) });
  const terms4 = await publicTerms(envBase4);
  assertLegacyError(terms4, 503, 'STORE_SCHEMA_NOT_READY');
  assert.match(terms4.json.error, /0005_store_contact_lookup_and_terms\.sql/);
  const lookup4 = await accountLookup(envBase4, { contact: 'none@example.com', queryPin: 'Ab12' }, { ip: '203.0.113.6' });
  assertLegacyError(lookup4, 503, 'STORE_SCHEMA_NOT_READY');
  assert.match(lookup4.json.error, /0005_store_contact_lookup_and_terms\.sql/);

  // 原地补 0005 后（正向缓存不应污染失败结果）：接口立即恢复
  envBase4.STORE_DB.db.exec(MIGRATION_0005_SQL);
  const termsAfter = await publicTerms(envBase4);
  assert.equal(termsAfter.status, 200, termsAfter.text);
  assert.equal(termsAfter.json.ok, true);
  assert.equal(termsAfter.json.termsTitle, DEFAULT_TERMS_TITLE);
  const lookupAfter = await accountLookup(
    envBase4,
    { contact: 'unknown@example.com', queryPin: 'Ab12' },
    { ip: '203.0.113.7' }
  );
  assertLegacyError(lookupAfter, 404, 'ACCOUNT_ORDERS_NOT_FOUND');

  const envNoDb = makeEnv({ STORE_DB: undefined });
  const termsNoDb = await publicTerms(envNoDb);
  assertLegacyError(termsNoDb, 500, 'STORE_NOT_CONFIGURED');
  assert.equal(termsNoDb.json.error, '服务端未绑定 D1 数据库 STORE_DB');
  const lookupNoDb = await accountLookup(envNoDb, { contact: 'a@example.com', queryPin: 'Ab12' });
  assertLegacyError(lookupNoDb, 500, 'STORE_NOT_CONFIGURED');
  assert.equal(lookupNoDb.json.error, '服务端未绑定 D1 数据库 STORE_DB');
});

/* -------------------------------------------------------------------------- */
/* 2. 默认会员权益 / 目录 / 设置 / 条款默认文案                                  */
/* -------------------------------------------------------------------------- */

section('2. 「商店会员权益」默认价格/目录/设置与正式条款默认文案');

const EXPECTED_TERMS_CONTENT =
  '欢迎使用本商店。为保障您的会员权益与售后体验，请在购买前仔细阅读以下说明：\n' +
  '1. 商店会员权益（¥99/年）：自付款开通之日起 365 天内有效，享全店商品会员专享价、优先稳妥渠道与专属售后保障；到期前可按年续费。每个年度会员每月限享会员权益订单 3 单，全年上限 18 单，超限后仍可正常下单并自动按非会员价结算；商店会员权益仅限本人合理自用，禁止共享或用于商业代购，违规平台有权收回权益。\n' +
  '2. 会员专属售后保障（除 Claude 外）：仅限有效期内「商店会员权益」会员，在正常使用前提下，除 Claude 相关商品外：下单 7 天内（自下单付款起算 7×24 小时内）出现渠道异常，支持全额退款；超过 7 天出现渠道异常，根据订单下单时间按剩余未使用天数比例折算退款（单笔退款上限不超过该笔订单实付金额）。\n' +
  '3. Claude 商品特别说明：受上游平台风控策略限制，Claude 相关商品不适用上述 7 天全额退款及超过 7 天按剩余时间比例退款条款，具体售后口径以商品详情及客服人工核对为准。\n' +
  '4. 正常使用前提与不适用情形：上述保障仅适用于合规个人正常自用引发的渠道端异常；因多人共享账号、违反官方服务条款、滥用/违规脚本或高危节点触发封号，或拒绝配合提供异常截图/录屏核验的情形，不适用本保障。\n' +
  '5. 订单查询与售后申请方式：本商店不在用户浏览器本地保存订单与卡密，请务必在下单时填写本人常用邮箱或 QQ 号并牢记自设的 4–6 位查单密码；随时可在商店页凭「邮箱/QQ 号 + 查单密码」查询名下订单、卡密与会员到期日。申请售后请携带订单号联系页面公示客服微信处理。';

const EXPECTED_AFTER_SALE_NOTICE =
  '商店会员权益（¥99/年）：除 Claude 外，正常使用下单 7 天内异常退全款，超过 7 天根据订单时间按剩余使用时间比例退款，具体以 /store/terms/ 说明为准。';

const legacyCatalogTerms = [
  '下单延长质保',
  '商店 Pro',
  '延保',
  '示例面额',
  '官方订阅助手',
  '输入会员码开通',
  '店员微信',
];

await test('DEFAULT_CATALOG store-pro、DEFAULT_SETTINGS 与正式条款默认文案精确匹配', async () => {
  const storePro = DEFAULT_CATALOG.find((item) => item.skuId === 'store-pro');
  assert.ok(storePro);
  assert.equal(storePro.name, '商店会员权益');
  assert.equal(storePro.bizType, 'store');
  assert.equal(storePro.category, '商店会员');
  assert.equal(storePro.spec, '365 天年度会员 · 全店会员专享价与专属售后保障');
  assert.deepEqual(storePro.badges, ['独立商店', '年度会员', '会员直供']);
  assert.equal(storePro.memberPrice, 99);
  assert.equal(storePro.referencePrice, 199);
  assert.equal(storePro.active, true);
  assert.equal(
    storePro.description,
    '¥99/年（365 天有效），解锁全店会员专享价、会员稳妥渠道与专属售后保障。开通后凭下单邮箱/QQ 号与自设 4–6 位查单密码在商店页随时查单与恢复会员专享价；仅限独立商店权益，不含主站知识与工具卡密。'
  );
  assert.ok(storePro.instructions.includes('/store/#lookup'));
  assert.ok(storePro.instructions.includes('查单密码'));
  assert.ok(storePro.instructions.includes('恢复会员专享价'));
  for (const term of legacyCatalogTerms) {
    assert.equal(JSON.stringify(DEFAULT_CATALOG).includes(term), false, `DEFAULT_CATALOG 不应包含旧词「${term}」`);
    assert.equal(DEFAULT_TERMS_CONTENT.includes(term), false, `DEFAULT_TERMS_CONTENT 不应包含旧词「${term}」`);
    assert.equal(DEFAULT_SETTINGS.afterSaleNotice.includes(term), false, `afterSaleNotice 不应包含旧词「${term}」`);
  }

  assert.equal(DEFAULT_TERMS_TITLE, '商店会员权益与售后保障说明');
  assert.equal(DEFAULT_TERMS_CONTENT, EXPECTED_TERMS_CONTENT);
  const termsLines = DEFAULT_TERMS_CONTENT.split('\n');
  assert.equal(termsLines.length, 6);
  assert.ok(termsLines[1].startsWith('1. 商店会员权益（¥99/年）'));
  assert.ok(termsLines[2].includes('7 天内'));
  assert.ok(termsLines[2].includes('按剩余未使用天数比例'));
  assert.ok(termsLines[3].includes('Claude 商品特别说明'));
  assert.ok(termsLines[4].includes('正常使用前提与不适用情形'));
  assert.ok(termsLines[5].includes('查单密码'));
  assert.ok(termsLines[5].includes('客服微信'));
  assert.doesNotMatch(DEFAULT_TERMS_CONTENT, /TODO|FIXME|占位|开发|测试|商店 Pro|下单延长质保|¥199\/年/);

  assert.equal(DEFAULT_SETTINGS.contactWechat, 'zhangfacai_ecom');
  assert.equal(DEFAULT_SETTINGS.afterSaleNotice, EXPECTED_AFTER_SALE_NOTICE);
  assert.equal(DEFAULT_SETTINGS.showSoldCount, false);
  assert.equal(DEFAULT_SETTINGS.showLowStockBadge, true);
  assert.equal(DEFAULT_SETTINGS.termsTitle, DEFAULT_TERMS_TITLE);
  assert.equal(DEFAULT_SETTINGS.termsContent, DEFAULT_TERMS_CONTENT);
  assert.deepEqual(DEFAULT_SETTINGS.promoBanner, {
    enabled: false,
    text: '',
    endsAt: '',
    ctaText: '',
    ctaSku: '',
  });
  assert.doesNotMatch(DEFAULT_SETTINGS.afterSaleNotice, /商店 Pro|下单延长质保/);
});

await test('新库 GET /api/store/catalog：store-pro 为 ¥99 年卡（原价 ¥199）、7 个种子商品与默认设置一致', async () => {
  const env = makeEnv();
  const res = await call(env, 'GET', '/api/store/catalog', { origin: ALLOWED_ORIGIN });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.equal(res.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
  assert.deepEqual(pickCoreSettings(res.json.settings), DEFAULT_SETTINGS);
  assert.equal(res.json.onlineGlobalEnabled, false);
  assert.equal(res.json.products.length, 7);
  assert.deepEqual(
    res.json.products.map((product) => product.skuId),
    ['store-pro', 'chatgpt-plus', 'claude-pro', 'cursor-pro', 'cloud-api', 'us-apple-gift', 'hk-apple-gift']
  );
  const storePro = res.json.products.find((product) => product.skuId === 'store-pro');
  assert.ok(storePro);
  assert.equal(storePro.name, '商店会员权益');
  assert.equal(storePro.category, 'membership');
  assert.equal(storePro.checkoutMode, 'online');
  assert.equal(storePro.onlineEnabled, false);
  assert.equal(storePro.fulfillmentKind, 'membership_annual');
  assert.equal(storePro.price, 99);
  assert.equal(storePro.priceCents, 9900);
  assert.equal(storePro.memberPrice, 99);
  assert.equal(storePro.memberPriceCents, 9900);
  assert.equal(storePro.originalPrice, 199);
  assert.equal(storePro.originalPriceCents, 19900);
  assert.equal(storePro.subtotal ?? '', '');
  assert.equal(
    storePro.description,
    '¥99/年（365 天有效），解锁全店会员专享价、会员稳妥渠道与专属售后保障。开通后凭下单邮箱/QQ 号与自设 4–6 位查单密码在商店页随时查单与恢复会员专享价；仅限独立商店权益，不含主站知识与工具卡密。'
  );
  assert.ok(Array.isArray(storePro.features) && storePro.features.length >= 1);
  assert.doesNotMatch(res.text, /¥199\/年/);
  for (const term of legacyCatalogTerms) {
    assert.equal(res.text.includes(term), false, `/api/store/catalog 不应包含旧词「${term}」`);
  }

  const row = dbRow(env, "SELECT * FROM store_products WHERE sku_id = 'store-pro'");
  assert.ok(row);
  assert.equal(row.name, '商店会员权益');
  assert.equal(row.price_cents, 9900);
  assert.equal(row.member_price_cents, 9900);
  assert.equal(row.original_price_cents, 19900);
  assert.equal(row.checkout_mode, 'online');
  assert.equal(row.fulfillment_kind, 'membership_annual');
});

/* -------------------------------------------------------------------------- */
/* 3. 联系人规范化 / 查单密码哈希 / 校验错误矩阵                                */
/* -------------------------------------------------------------------------- */

section('3. 联系人规范化、PBKDF2 查单密码哈希与校验错误矩阵');

await test('常量与 normalizeBuyerContact / requireBuyerContact / requireQueryPin / parseOptionalQueryPin', async () => {
  assert.equal(QUERY_PIN_SALT_BYTES, 16);
  assert.equal(QUERY_PIN_ITERATIONS, 10000);
  assert.equal(QUERY_PIN_HASH_BITS, 256);
  assert.equal(LOOKUP_FAIL_PREFIX, 'lookup_fail:');
  assert.equal(LOOKUP_MAX_FAILURES, 5);
  assert.equal(LOOKUP_LOCK_SECONDS, 900);
  assert.equal(AUTH_MAX_FAILURES, 5);
  assert.equal(AUTH_LOCK_SECONDS, 900);
  assert.equal(QUERY_PIN_PATTERN.source, '^[A-Za-z0-9]{4,6}$');

  const validContacts = [
    {
      input: '  Buyer@Example.COM  ',
      raw: 'Buyer@Example.COM',
      normalized: 'email:buyer@example.com',
      kind: 'email',
    },
    {
      input: ' \tUser.Name+tag@Sub.Example.co\n ',
      raw: 'User.Name+tag@Sub.Example.co',
      normalized: 'email:user.name+tag@sub.example.co',
      kind: 'email',
    },
    {
      input: '\u0007a@b.co\u0000',
      raw: 'a@b.co',
      normalized: 'email:a@b.co',
      kind: 'email',
    },
    { input: 'QQ 123456', raw: 'QQ 123456', normalized: 'qq:123456', kind: 'qq' },
    { input: 'qq:123456', raw: 'qq:123456', normalized: 'qq:123456', kind: 'qq' },
    { input: 'QQ：123456', raw: 'QQ：123456', normalized: 'qq:123456', kind: 'qq' },
    { input: 'qq: 12345', raw: 'qq: 12345', normalized: 'qq:12345', kind: 'qq' },
    { input: 'qq12345', raw: 'qq12345', normalized: 'qq:12345', kind: 'qq' },
    { input: ' qq 12345 ', raw: 'qq 12345', normalized: 'qq:12345', kind: 'qq' },
    { input: '123456789012', raw: '123456789012', normalized: 'qq:123456789012', kind: 'qq' },
    { input: '10000', raw: '10000', normalized: 'qq:10000', kind: 'qq' },
  ];
  for (const item of validContacts) {
    assert.deepEqual(normalizeBuyerContact(item.input), {
      raw: item.raw,
      normalized: item.normalized,
      kind: item.kind,
    });
  }

  const invalidContacts = [
    null,
    undefined,
    '',
    '   ',
    123456,
    true,
    {},
    ['a@b.co'],
    'not-an-email',
    'a@b.c',
    'a@b',
    'user@example.com extra',
    '012345',
    'QQ 012345',
    '1234',
    '1234567890123',
    'abc12345',
    'qq 1234',
    'user@@example.com',
    'user @example.com',
    'user@example .com',
    `${'a'.repeat(120)}@example.com`,
  ];
  for (const value of invalidContacts) {
    assert.equal(normalizeBuyerContact(value), null, `应判为无效联系人：${JSON.stringify(value)}`);
  }
  await expectApiError(
    () => requireBuyerContact('not-an-email'),
    400,
    'INVALID_BUYER_CONTACT',
    '请填写有效的邮箱地址或 QQ 号'
  );
  assert.equal(requireBuyerContact('QQ 123456').normalized, 'qq:123456');

  for (const pin of ['Ab12', 'abcd', '1234', '123456', 'A1b2C3', '0000', 'zzzzzz']) {
    assert.equal(requireQueryPin(pin), pin);
    assert.equal(parseOptionalQueryPin(pin), pin);
  }
  assert.equal(parseOptionalQueryPin(undefined), null);
  assert.equal(parseOptionalQueryPin(null), null);
  assert.equal(parseOptionalQueryPin(''), null);
  for (const badPin of ['123', '1234567', 'ab-cd', 'Ab 12', 'abcd!', '中文12', '１２３４', 1234, true, 0, false]) {
    await expectApiError(
      () => requireQueryPin(badPin),
      400,
      'INVALID_QUERY_PIN',
      '查单密码必须为 4–6 位数字或字母'
    );
    if (badPin !== undefined && badPin !== null && badPin !== '') {
      await expectApiError(
        () => parseOptionalQueryPin(badPin),
        400,
        'INVALID_QUERY_PIN',
        '查单密码必须为 4–6 位数字或字母'
      );
    }
  }

  assert.equal(hasMemberContactCredential({}), false);
  assert.equal(hasMemberContactCredential({ memberContact: undefined, memberQueryPin: null }), false);
  assert.equal(hasMemberContactCredential({ memberContact: '', memberQueryPin: '' }), false);
  assert.equal(hasMemberContactCredential({ other: 'x' }), false);
  assert.equal(hasMemberContactCredential({ memberContact: 'a@b.co' }), true);
  assert.equal(hasMemberContactCredential({ memberQueryPin: 'Ab12' }), true);
  assert.equal(hasMemberContactCredential({ memberContact: 0 }), true);
  assert.equal(hasMemberContactCredential({ memberQueryPin: 0 }), true);
  assert.equal(hasMemberContactCredential({ memberContact: '  ' }), true);
});

await test('sha256Hex / PBKDF2 派生 / 随机盐 / 常量时间比较 / 查单失败限流 key 格式', async () => {
  assert.equal(await sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');

  const salt = '00112233445566778899aabbccddeeff';
  const hash1 = await deriveQueryPinHash('Ab12', salt);
  assert.match(hash1, /^[0-9a-f]{64}$/);
  assert.equal(await deriveQueryPinHash('Ab12', salt), hash1, '同盐同密码应可复现');
  assert.notEqual(await deriveQueryPinHash('ab12', salt), hash1, '密码区分大小写');
  assert.notEqual(
    await deriveQueryPinHash('Ab12', 'ffeeddccbbaa99887766554433221100'),
    hash1,
    '不同盐应得不同哈希'
  );
  assert.notEqual(
    await deriveQueryPinHash('Ab12', salt, 1000),
    hash1,
    '不同迭代次数应得不同哈希'
  );
  for (const badSalt of ['', 'abc', 'zz', '0']) {
    assert.equal(await deriveQueryPinHash('Ab12', badSalt), null, `非法盐应返回 null：${badSalt}`);
  }

  const digestA = await createQueryPinDigest('Ab12');
  const digestB = await createQueryPinDigest('Ab12');
  assert.match(digestA.pinSalt, /^[0-9a-f]{32}$/);
  assert.match(digestA.pinHash, /^[0-9a-f]{64}$/);
  assert.match(digestB.pinSalt, /^[0-9a-f]{32}$/);
  assert.notEqual(digestA.pinSalt, digestB.pinSalt, '随机盐每次应不同');
  assert.notEqual(digestA.pinHash, digestB.pinHash);
  assert.equal(await deriveQueryPinHash('Ab12', digestA.pinSalt), digestA.pinHash);
  assert.equal(await verifyQueryPin('Ab12', digestA.pinSalt, digestA.pinHash), true);
  assert.equal(await verifyQueryPin('Ab12', digestA.pinSalt, digestA.pinHash.toUpperCase()), true);
  assert.equal(await verifyQueryPin('ab12', digestA.pinSalt, digestA.pinHash), false);
  assert.equal(await verifyQueryPin('Ab12', '', digestA.pinHash), false);
  assert.equal(await verifyQueryPin('Ab12', digestA.pinSalt, ''), false);
  assert.equal(await verifyQueryPin('Ab12', digestA.pinSalt, 'not-hex'), false);
  assert.equal(await verifyQueryPin('Ab12', 'zz', digestA.pinHash), false);

  assert.equal(constantTimeEqualText('abc', 'abc'), true);
  assert.equal(constantTimeEqualText('abc', 'ABC'), true);
  assert.equal(constantTimeEqualText('abc', 'abd'), false);
  assert.equal(constantTimeEqualText('abc', 'ab'), false);
  assert.equal(constantTimeEqualText('', ''), true);
  assert.equal(constantTimeEqualText('a', ''), false);

  const contactKey = await lookupFailContactKey('email:a@example.com');
  assert.equal(contactKey, `lookup_fail:contact:${await sha256Hex('email:a@example.com')}`);
  const ipKey = await lookupFailIpKey('203.0.113.1');
  assert.equal(ipKey, `lookup_fail:ip:${await sha256Hex('203.0.113.1')}`);
  assert.match(contactKey, /^lookup_fail:contact:[0-9a-f]{64}$/);
  assert.match(ipKey, /^lookup_fail:ip:[0-9a-f]{64}$/);
  assert.equal(await lookupFailIpKey(''), await lookupFailIpKey('unknown'));
  assert.deepEqual(await buildLookupFailKeys('203.0.113.1', 'email:a@example.com'), {
    ipKey,
    contactKey,
  });
  assert.notEqual(ipKey, contactKey);
});

await test('无效 queryPin / 联系人校验矩阵：在线与人工接口均 400 且零落库、零 KV 写入', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-invalid-manual',
    name: '无效校验人工商品',
    priceCents: 1000,
    checkoutMode: 'manual',
    fulfillmentKind: 'manual_service',
  });

  const badPins = [
    '123',
    '1234567',
    'ab-cd',
    'Ab 12',
    'abcd!',
    '中文12',
    '１２３４',
    '    ',
    'ab_cd',
    1234,
    true,
    ['Ab12'],
    { pin: 'Ab12' },
  ];
  for (let i = 0; i < badPins.length; i += 1) {
    const pin = badPins[i];
    const online = await onlineOrder(env, {
      skuId: 'store-pro',
      quantity: 1,
      contact: 'valid@example.com',
      queryPin: pin,
    });
    assertLegacyError(online, 400, 'INVALID_QUERY_PIN');
    assert.equal(online.json.error, '查单密码必须为 4–6 位数字或字母');

    const manual = await manualOrder(env, {
      skuId: 'dyn-invalid-manual',
      quantity: 1,
      requestId: `req-invalid-pin-${i}`,
      contact: 'valid@example.com',
      queryPin: pin,
    });
    assertContractError(manual, 400, 'INVALID_QUERY_PIN');
    assert.equal(manual.json.error, '查单密码必须为 4–6 位数字或字母');
  }

  const badContacts = [
    'not-an-email',
    '',
    '   ',
    'a@b.c',
    'a@b',
    '012345',
    'QQ 012345',
    '1234',
    '1234567890123',
    12345,
    undefined,
  ];
  for (let i = 0; i < badContacts.length; i += 1) {
    const contact = badContacts[i];
    const online = await onlineOrder(env, {
      skuId: 'store-pro',
      quantity: 1,
      contact,
      queryPin: 'Ab12',
    });
    assertLegacyError(online, 400, 'INVALID_BUYER_CONTACT');
    assert.equal(online.json.error, '请填写有效的邮箱地址或 QQ 号');

    const manual = await manualOrder(env, {
      skuId: 'dyn-invalid-manual',
      quantity: 1,
      requestId: `req-invalid-contact-${i}`,
      contact,
      queryPin: 'Ab12',
    });
    assertContractError(manual, 400, 'INVALID_BUYER_CONTACT');
    assert.equal(manual.json.error, '请填写有效的邮箱地址或 QQ 号');
  }

  assert.equal(dbCount(env, 'store_orders'), 0);
  assert.equal(dbCount(env, 'store_order_access'), 0);
  assert.equal(dbCount(env, 'store_order_events'), 0);
  assert.equal(kvKeys(env, '').length, 0, '无效校验请求不应写入任何 KV');
});

/* -------------------------------------------------------------------------- */
/* 4. 写入 / 兼容 / 幂等 / 回滚                                                 */
/* -------------------------------------------------------------------------- */

section('4. 查单凭据写入、旧客户端兼容、人工单幂等重放与落库失败原子回滚');

await test('在线/人工下单写入 store_order_access；缺省 queryPin 保持旧行为；人工幂等重放不覆盖凭据', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-write-on',
    name: '写入在线商品',
    priceCents: 2000,
    checkoutMode: 'online',
    fulfillmentKind: 'voucher_topup',
  });
  await upsertProductOk(env, {
    skuId: 'dyn-write-m',
    name: '写入人工商品',
    priceCents: 3000,
    checkoutMode: 'manual',
    fulfillmentKind: 'manual_service',
  });
  await upsertCouponOk(env, {
    code: 'RB5',
    title: '回滚测试券',
    discountType: 'fixed_cents',
    discountValue: 500,
    applicableSkus: ['dyn-write-on', 'dyn-write-m'],
    maxUses: 3,
  });

  const secretLog = [];

  // 在线下单：邮箱
  const onlineEmail = await onlineOrder(env, {
    skuId: 'dyn-write-on',
    quantity: 1,
    contact: 'One@Example.com',
    queryPin: 'Ab12',
  });
  assert.equal(onlineEmail.status, 200, onlineEmail.text);
  assert.equal(onlineEmail.json.ok, true);
  const onlineEmailId = onlineEmail.json.orderNo;
  const onlineEmailRow = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', onlineEmailId);
  const accessOnlineEmail = dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', onlineEmailId);
  assert.ok(accessOnlineEmail);
  assert.equal(accessOnlineEmail.buyer_contact_norm, 'email:one@example.com');
  assert.equal(accessOnlineEmail.buyer_contact_raw, 'One@Example.com');
  assert.match(accessOnlineEmail.pin_salt, /^[0-9a-f]{32}$/);
  assert.match(accessOnlineEmail.pin_hash, /^[0-9a-f]{64}$/);
  assert.equal(await verifyQueryPin('Ab12', accessOnlineEmail.pin_salt, accessOnlineEmail.pin_hash), true);
  assert.equal(await verifyQueryPin('Ab13', accessOnlineEmail.pin_salt, accessOnlineEmail.pin_hash), false);
  assert.equal(accessOnlineEmail.created_at, onlineEmailRow.created_at);
  assert.equal(accessOnlineEmail.updated_at, onlineEmailRow.updated_at);
  secretLog.push(onlineEmail.text);

  // 在线下单：qq:12345 / QQ 123456 两种 QQ 写法
  const onlineQqColon = await onlineOrder(env, {
    skuId: 'dyn-write-on',
    quantity: 1,
    contact: 'qq:12345',
    queryPin: 'Ab123',
  });
  assert.equal(onlineQqColon.status, 200, onlineQqColon.text);
  const accessQqColon = dbRow(
    env,
    'SELECT * FROM store_order_access WHERE order_id = ?',
    onlineQqColon.json.orderNo
  );
  assert.equal(accessQqColon.buyer_contact_norm, 'qq:12345');
  assert.equal(accessQqColon.buyer_contact_raw, 'qq:12345');
  assert.equal(await verifyQueryPin('Ab123', accessQqColon.pin_salt, accessQqColon.pin_hash), true);

  const onlineQqPrefix = await onlineOrder(env, {
    skuId: 'dyn-write-on',
    quantity: 1,
    contact: 'QQ 123456',
    queryPin: 'Ab1234',
  });
  assert.equal(onlineQqPrefix.status, 200, onlineQqPrefix.text);
  const accessQqPrefix = dbRow(
    env,
    'SELECT * FROM store_order_access WHERE order_id = ?',
    onlineQqPrefix.json.orderNo
  );
  assert.equal(accessQqPrefix.buyer_contact_norm, 'qq:123456');
  assert.equal(accessQqPrefix.buyer_contact_raw, 'QQ 123456');
  assert.equal(await verifyQueryPin('Ab1234', accessQqPrefix.pin_salt, accessQqPrefix.pin_hash), true);

  // 人工下单：邮箱（带首尾空格）与 QQ（带首尾空格）
  const manualEmailRes = await manualOrder(env, {
    skuId: 'dyn-write-m',
    quantity: 1,
    requestId: 'req-write-man-1',
    contact: '  Manual@Example.COM  ',
    queryPin: 'M4nu',
  });
  assert.equal(manualEmailRes.status, 200, manualEmailRes.text);
  assert.deepEqual(Object.keys(manualEmailRes.json).sort(), [
    'amount',
    'amountCents',
    'bundleMembershipIncluded',
    'orderId',
    'pricingTier',
    'queryToken',
    'quotaFallbackReason',
    'status',
  ]);
  assert.equal(manualEmailRes.json.amount, 30);
  assert.equal(typeof manualEmailRes.json.amount, 'number');
  const manualEmailId = manualEmailRes.json.orderId;
  const manualEmailRow = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', manualEmailId);
  const accessManualEmail = dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', manualEmailId);
  assert.equal(accessManualEmail.buyer_contact_norm, 'email:manual@example.com');
  assert.equal(accessManualEmail.buyer_contact_raw, 'Manual@Example.COM');
  assert.equal(await verifyQueryPin('M4nu', accessManualEmail.pin_salt, accessManualEmail.pin_hash), true);
  assert.equal(accessManualEmail.created_at, manualEmailRow.created_at);
  assert.equal(accessManualEmail.updated_at, manualEmailRow.updated_at);
  secretLog.push(manualEmailRes.text);

  const manualQqRes = await manualOrder(env, {
    skuId: 'dyn-write-m',
    quantity: 1,
    requestId: 'req-write-man-2',
    contact: ' QQ 543210 ',
    queryPin: 'Qq1234',
  });
  assert.equal(manualQqRes.status, 200, manualQqRes.text);
  assert.equal(manualQqRes.json.amount, 30);
  const manualQqId = manualQqRes.json.orderId;
  const manualQqRow = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', manualQqId);
  const accessManualQq = dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', manualQqId);
  assert.equal(accessManualQq.buyer_contact_norm, 'qq:543210');
  assert.equal(accessManualQq.buyer_contact_raw, 'QQ 543210');
  assert.equal(await verifyQueryPin('Qq1234', accessManualQq.pin_salt, accessManualQq.pin_hash), true);
  assert.equal(accessManualQq.created_at, manualQqRow.created_at);
  assert.equal(accessManualQq.updated_at, manualQqRow.updated_at);

  // 兼容旧客户端：queryPin 缺省/null/'' 时允许无效联系人，不写 access
  const compatOnlineBodies = [
    { skuId: 'dyn-write-on', quantity: 1, contact: 'not-an-email' },
    { skuId: 'dyn-write-on', quantity: 1, contact: 'not-an-email', queryPin: null },
    { skuId: 'dyn-write-on', quantity: 1, contact: 'not-an-email', queryPin: '' },
  ];
  for (const body of compatOnlineBodies) {
    const res = await onlineOrder(env, body);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.orderNo.length > 0, true);
  }
  const compatManualBodies = [
    { requestId: 'req-compat-man-1', contact: 'not-an-email' },
    { requestId: 'req-compat-man-2', contact: 'not-an-email', queryPin: null },
    { requestId: 'req-compat-man-3', contact: 'not-an-email', queryPin: '' },
  ];
  for (const extra of compatManualBodies) {
    const res = await manualOrder(env, {
      skuId: 'dyn-write-m',
      quantity: 1,
      ...extra,
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.status, 'PENDING');
  }
  assert.equal(dbCount(env, 'store_order_access'), 5, '仅 3 个带密码订单 + 2 个明确写入人工单');

  // 人工幂等重放：即使带不同的合法联系人与密码，也返回原单且绝不覆盖 access
  const idemFirst = await manualOrder(env, {
    skuId: 'dyn-write-m',
    quantity: 1,
    requestId: 'req-idem-1',
    contact: 'Idem@Example.com',
    queryPin: 'Id3m',
  });
  assert.equal(idemFirst.status, 200, idemFirst.text);
  const idemId = idemFirst.json.orderId;
  const idemToken = idemFirst.json.queryToken;
  const idemAccessBefore = dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', idemId);
  assert.ok(idemAccessBefore);
  assert.equal(dbCount(env, 'store_order_events', 'order_id = ?', idemId), 1);

  const idemReplayDifferent = await manualOrder(env, {
    skuId: 'dyn-write-m',
    quantity: 1,
    requestId: 'req-idem-1',
    contact: 'replay@example.com',
    queryPin: 'Repl9',
  });
  assert.equal(idemReplayDifferent.status, 200, idemReplayDifferent.text);
  assert.deepEqual(idemReplayDifferent.json, {
    orderId: idemId,
    queryToken: idemToken,
    amount: 30,
    amountCents: 3000,
    status: 'PENDING',
    pricingTier: 'non_member',
    quotaFallbackReason: null,
    bundleMembershipIncluded: false,
  });
  assert.deepEqual(
    dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', idemId),
    idemAccessBefore,
    '幂等重放不得覆盖原有查单凭据'
  );
  assert.equal(dbCount(env, 'store_orders', 'request_id = ?', 'req-idem-1'), 1);
  assert.equal(dbCount(env, 'store_order_events', 'order_id = ?', idemId), 1);

  const idemReplayNoCreds = await manualOrder(env, {
    skuId: 'dyn-write-m',
    quantity: 1,
    requestId: 'req-idem-1',
  });
  assert.equal(idemReplayNoCreds.status, 200, idemReplayNoCreds.text);
  assert.equal(idemReplayNoCreds.json.orderId, idemId);

  // 重放仍先做入参校验：非法 pin 应 400，而不会返回已有订单
  const idemReplayBadPin = await manualOrder(env, {
    skuId: 'dyn-write-m',
    quantity: 1,
    requestId: 'req-idem-1',
    contact: 'replay@example.com',
    queryPin: 'bad!',
  });
  assertContractError(idemReplayBadPin, 400, 'INVALID_QUERY_PIN');

  // 写入路径的响应/事件/明细均不得泄露密码、盐或哈希
  const allAccessRows = dbRows(env, 'SELECT * FROM store_order_access');
  const dbAuditTexts = [
    JSON.stringify(dbRows(env, 'SELECT detail_json FROM store_order_events')),
    JSON.stringify(dbRows(env, 'SELECT * FROM store_order_meta')),
    JSON.stringify(dbRows(env, 'SELECT * FROM store_orders')),
  ];
  const writeSecrets = ['Ab12', 'Ab123', 'Ab1234', 'M4nu', 'Qq1234', 'Id3m'];
  for (const row of allAccessRows) {
    writeSecrets.push(row.pin_salt, row.pin_hash);
  }
  assertNoSecretsInTexts([...secretLog, ...dbAuditTexts], writeSecrets);
  for (const key of ['pin_salt', 'pin_hash', 'pinSalt', 'pinHash', 'queryPin', 'newPin']) {
    for (const text of secretLog) {
      assert.equal(text.includes(key), false, `下单响应不应包含字段 ${key}`);
    }
  }

  // 失败注入回滚：下单落库 batch 失败不得遗留订单/access/meta/事件，优惠券次数回补，KV 订单键清理
  const snapBeforeRollbacks = orderStateSnapshot(env);
  const origConsoleError = console.error;
  console.error = () => {};
  try {
    // 在线：第 2 条语句失败
    env.STORE_DB.failNextBatchAt = 1;
    const onlineFail1 = await onlineOrder(env, {
      skuId: 'dyn-write-on',
      quantity: 1,
      contact: 'rollback-on@example.com',
      queryPin: 'Rb12',
      couponCode: 'RB5',
    });
    assertLegacyError(onlineFail1, 500, 'STORE_PERSIST_FAILED');
    assert.equal(onlineFail1.json.error, '订单保存失败，请稍后重试');
    assert.deepEqual(orderStateSnapshot(env), snapBeforeRollbacks, '在线下单自动回滚应完全无副作用');

    // 在线：最后一条语句（access）失败
    env.STORE_DB.failNextBatchLast = true;
    const onlineFail2 = await onlineOrder(env, {
      skuId: 'dyn-write-on',
      quantity: 1,
      contact: 'rollback-on2@example.com',
      queryPin: 'Rb34',
      couponCode: 'RB5',
    });
    assertLegacyError(onlineFail2, 500, 'STORE_PERSIST_FAILED');
    assert.equal(onlineFail2.json.error, '订单保存失败，请稍后重试');
    assert.deepEqual(orderStateSnapshot(env), snapBeforeRollbacks, '在线下单 access 失败同样整体回滚');

    // 人工：第 2 条语句失败
    env.STORE_DB.failNextBatchAt = 1;
    const manualFail1 = await manualOrder(env, {
      skuId: 'dyn-write-m',
      quantity: 1,
      requestId: 'req-rb-manual-1',
      contact: 'rollback-m@example.com',
      queryPin: 'Rm12',
      couponCode: 'RB5',
    });
    assertContractError(manualFail1, 500, 'INTERNAL_ERROR');
    assert.equal(manualFail1.json.error, '服务器内部错误');
    assert.deepEqual(orderStateSnapshot(env), snapBeforeRollbacks, '人工下单自动回滚应完全无副作用');

    // 人工：最后一条语句（access）失败
    env.STORE_DB.failNextBatchLast = true;
    const manualFail2 = await manualOrder(env, {
      skuId: 'dyn-write-m',
      quantity: 1,
      requestId: 'req-rb-manual-2',
      contact: 'rollback-m2@example.com',
      queryPin: 'Rm34',
      couponCode: 'RB5',
    });
    assertContractError(manualFail2, 500, 'INTERNAL_ERROR');
    assert.equal(manualFail2.json.error, '服务器内部错误');
    assert.deepEqual(orderStateSnapshot(env), snapBeforeRollbacks, '人工下单 access 失败同样整体回滚');
  } finally {
    console.error = origConsoleError;
  }

  for (const failedReq of ['req-rb-manual-1', 'req-rb-manual-2']) {
    assert.equal(dbCount(env, 'store_orders', 'request_id = ?', failedReq), 0);
  }
  assert.equal(dbCount(env, 'store_order_access'), 6, '4 次失败不应产生任何 access 行');
  assert.equal(dbRow(env, "SELECT used_count FROM store_coupons WHERE code = 'RB5'").used_count, 0);
  assert.equal(
    kvKeys(env, 'order:').length,
    6,
    '失败的在线订单不得残留 KV 订单键（此前 6 笔成功在线单保留）'
  );

  // 正常下单成功：凭证落表、优惠券扣减、meta 记录小计与折扣
  const okManual = await manualOrder(env, {
    skuId: 'dyn-write-m',
    quantity: 1,
    requestId: 'req-rb-manual-3',
    contact: 'rollback-ok@example.com',
    queryPin: 'Rm56',
    couponCode: 'RB5',
  });
  assert.equal(okManual.status, 200, okManual.text);
  assert.equal(okManual.json.amount, 25);
  const okId = okManual.json.orderId;
  const okAccess = dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', okId);
  assert.equal(okAccess.buyer_contact_norm, 'email:rollback-ok@example.com');
  assert.equal(await verifyQueryPin('Rm56', okAccess.pin_salt, okAccess.pin_hash), true);
  assert.equal(dbRow(env, "SELECT used_count FROM store_coupons WHERE code = 'RB5'").used_count, 1);
  const okMeta = dbRow(env, 'SELECT * FROM store_order_meta WHERE order_id = ?', okId);
  assert.equal(okMeta.subtotal_cents, 3000);
  assert.equal(okMeta.discount_cents, 500);
  assert.equal(okMeta.coupon_code, 'RB5');
  const okOrder = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', okId);
  assert.equal(okOrder.unit_price_cents, 3000);
  assert.equal(okOrder.amount_cents, 2500);
  assert.equal(okAccess.created_at, okOrder.created_at);
  assert.equal(okAccess.updated_at, okOrder.updated_at);
  assert.equal(dbCount(env, 'store_order_access'), 7);
});

/* -------------------------------------------------------------------------- */
/* 5. 账号查单完整流程                                                         */
/* -------------------------------------------------------------------------- */

section('5. 账号查单完整流程：多订单排序、卡密/交付码可见性、会员凭证与旧接口回归');

await test('邮箱/QQ + 查单密码返回订单与会员凭证；REFUNDED/REVOKED 不暴露卡密；旧 /lookup /member 兼容', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-lookup-m',
    name: '查单人工服务',
    priceCents: 5000,
    checkoutMode: 'manual',
    fulfillmentKind: 'manual_service',
  });
  await upsertProductOk(env, {
    skuId: 'dyn-lookup-v',
    name: '查单在线凭证',
    priceCents: 3000,
    checkoutMode: 'online',
    fulfillmentKind: 'voucher_topup',
  });
  await upsertCouponOk(env, {
    code: 'ACC5',
    title: '查单立减券',
    discountType: 'fixed_cents',
    discountValue: 500,
    applicableSkus: ['dyn-lookup-m'],
  });
  await importStock(env, 'dyn-lookup-v', ['LOOK-V-1', 'LOOK-V-2', 'LOOK-V-3']);

  const o1 = await createPaidOnlineOrder(env, {
    skuId: 'store-pro',
    quantity: 1,
    contact: 'Buyer@Example.COM',
    queryPin: 'A1b2',
  });
  const o2 = await createPaidOnlineOrder(env, {
    skuId: 'dyn-lookup-v',
    quantity: 1,
    contact: 'buyer@example.com',
    queryPin: 'A1b2',
    accountInfo: 'acct-online-2',
  });
  const o3Res = await manualOrder(env, {
    skuId: 'dyn-lookup-m',
    quantity: 1,
    requestId: 'req-lookup-o3',
    contact: 'BUYER@example.com',
    queryPin: 'A1b2',
    couponCode: 'ACC5',
    accountInfo: 'acct-456',
  });
  assert.equal(o3Res.status, 200, o3Res.text);
  assert.equal(o3Res.json.amount, 45);
  const o3 = { order: { orderNo: o3Res.json.orderId, queryToken: o3Res.json.queryToken } };
  const o4 = await createPaidOnlineOrder(env, {
    skuId: 'dyn-lookup-v',
    quantity: 1,
    contact: 'Buyer@example.com',
    queryPin: 'A1b2',
    accountInfo: 'acct-refunded',
  });
  const o5 = await createPaidOnlineOrder(env, {
    skuId: 'dyn-lookup-v',
    quantity: 1,
    contact: '  Buyer@Example.COM  ',
    queryPin: 'A1b2',
    accountInfo: 'acct-revoked',
  });

  const o1Id = o1.order.orderNo;
  const o2Id = o2.order.orderNo;
  const o3Id = o3.order.orderNo;
  const o4Id = o4.order.orderNo;
  const o5Id = o5.order.orderNo;

  rawExec(env, "UPDATE store_orders SET status = 'REFUNDED' WHERE order_id = ?", o4Id);
  rawExec(env, "UPDATE store_orders SET fulfillment_status = 'REVOKED' WHERE order_id = ?", o5Id);

  const createdTimes = [
    [o1Id, '2026-11-01T00:00:00.000Z'],
    [o2Id, '2026-11-01T00:01:00.000Z'],
    [o3Id, '2026-11-01T00:02:00.000Z'],
    [o4Id, '2026-11-01T00:03:00.000Z'],
    [o5Id, '2026-11-01T00:04:00.000Z'],
  ];
  for (const [id, ts] of createdTimes) {
    rawExec(env, 'UPDATE store_orders SET created_at = ?, updated_at = ? WHERE order_id = ?', ts, ts, id);
  }

  const accessRows = dbRows(env, 'SELECT * FROM store_order_access ORDER BY order_id');
  assert.equal(accessRows.length, 5);
  for (const row of accessRows) {
    assert.equal(row.buyer_contact_norm, 'email:buyer@example.com');
  }
  assert.equal(
    dbRow(env, 'SELECT buyer_contact_raw FROM store_order_access WHERE order_id = ?', o5Id).buyer_contact_raw,
    'Buyer@Example.COM'
  );

  const membershipO1 = dbRow(env, 'SELECT * FROM store_memberships WHERE order_id = ?', o1Id);
  assert.ok(membershipO1);
  const expectedMemberProof = `${o1Id}.${o1.order.queryToken}`;

  const res = await accountLookup(
    env,
    { contact: '  buyer@example.com  ', queryPin: 'A1b2' },
    { ip: '203.0.113.10' }
  );
  assert.equal(res.status, 200, res.text);
  assert.equal(res.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
  assert.equal(res.json.ok, true);
  assert.deepEqual(Object.keys(res.json).sort(), ['contact', 'membership', 'ok', 'orders', 'userIdBound']);
  assert.equal(res.json.contact, 'Buyer@Example.COM');
  assert.deepEqual(Object.keys(res.json.membership).sort(), [
    'active',
    'expiresAt',
    'memberOrderId',
    'memberProof',
    'quota',
  ]);
  assert.deepEqual(res.json.membership, {
    active: true,
    expiresAt: membershipO1.expires_at,
    memberOrderId: o1Id,
    memberProof: expectedMemberProof,
    quota: {
      monthlyUsed: 0,
      monthlyLimit: 3,
      monthlyRemaining: 3,
      annualUsed: 2,
      annualLimit: 18,
      annualRemaining: 16,
      eligible: true,
      exceededType: null,
    },
  });
  assert.equal(
    Date.parse(membershipO1.expires_at) - Date.parse(membershipO1.starts_at),
    365 * DAY_MS,
    '会员权益应自付款起 365 天有效'
  );

  assert.equal(res.json.orders.length, 5);
  assert.deepEqual(
    res.json.orders.map((order) => order.orderId),
    [o5Id, o4Id, o3Id, o2Id, o1Id],
    '订单应按创建时间倒序返回'
  );

  const byId = new Map(res.json.orders.map((order) => [order.orderId, order]));
  const v1 = byId.get(o1Id);
  const v2 = byId.get(o2Id);
  const v3 = byId.get(o3Id);
  const v4 = byId.get(o4Id);
  const v5 = byId.get(o5Id);

  assert.deepEqual(Object.keys(v1).sort(), PAID_ORDER_KEYS);
  assert.equal(v1.skuId, 'store-pro');
  assert.equal(v1.skuName, '商店会员权益');
  assert.equal(v1.quantity, 1);
  assert.equal(v1.amount, 99);
  assert.equal(v1.subtotal, 99);
  assert.equal(v1.discount, 0);
  assert.equal(v1.couponCode, '');
  assert.equal(v1.status, 'PAID');
  assert.equal(v1.fulfillmentStatus, 'COMPLETED');
  assert.equal(v1.fulfillmentKind, 'membership_annual');
  assert.equal(v1.accountInfo, '');
  assert.equal(v1.voucherCode, `SPRO-${o1Id}`);
  assert.equal(v1.deliveryCode, '');
  assert.equal(v1.paidAt.length > 0, true);
  assert.equal(v1.deliveredAt.length > 0, true);
  assert.equal(v1.expiresAt, o1.order.expiresAt);
  assert.equal(v1.createdAt, '2026-11-01T00:00:00.000Z');

  assert.deepEqual(Object.keys(v2).sort(), PAID_ORDER_KEYS);
  assert.equal(v2.skuId, 'dyn-lookup-v');
  assert.equal(v2.skuName, '查单在线凭证');
  assert.equal(v2.amount, 30);
  assert.equal(v2.subtotal, 30);
  assert.equal(v2.discount, 0);
  assert.equal(v2.couponCode, '');
  assert.equal(v2.status, 'PAID');
  assert.equal(v2.fulfillmentStatus, 'PENDING_FULFILLMENT');
  assert.equal(v2.fulfillmentKind, 'voucher_topup');
  assert.equal(v2.accountInfo, 'acct-online-2');
  assert.equal(v2.voucherCode, 'LOOK-V-1');
  assert.equal(v2.deliveryCode, '');
  assert.equal(v2.paidAt.length > 0, true);
  assert.equal(v2.deliveredAt, '');
  assert.equal(v2.expiresAt, o2.order.expiresAt);
  assert.equal(v2.createdAt, '2026-11-01T00:01:00.000Z');

  assert.deepEqual(Object.keys(v3).sort(), BASE_ORDER_KEYS);
  assert.equal(v3.skuId, 'dyn-lookup-m');
  assert.equal(v3.skuName, '查单人工服务');
  assert.equal(v3.amount, 45);
  assert.equal(v3.subtotal, 50);
  assert.equal(v3.discount, 5);
  assert.equal(v3.couponCode, 'ACC5');
  assert.equal(v3.status, 'PENDING');
  assert.equal(v3.fulfillmentStatus, 'UNFULFILLED');
  assert.equal(v3.fulfillmentKind, 'manual_service');
  assert.equal(v3.accountInfo, 'acct-456');
  assert.equal(v3.paidAt, '');
  assert.equal(v3.deliveredAt, '');
  assert.equal(v3.expiresAt, '');
  assert.equal(v3.createdAt, '2026-11-01T00:02:00.000Z');
  assert.equal(Object.hasOwn(v3, 'voucherCode'), false);
  assert.equal(Object.hasOwn(v3, 'deliveryCode'), false);

  assert.deepEqual(Object.keys(v4).sort(), BASE_ORDER_KEYS, 'REFUNDED 订单不得返回卡密/交付码');
  assert.equal(v4.status, 'REFUNDED');
  assert.equal(v4.fulfillmentStatus, 'PENDING_FULFILLMENT');
  assert.equal(v4.fulfillmentKind, 'voucher_topup');
  assert.equal(v4.accountInfo, 'acct-refunded');
  assert.equal(v4.amount, 30);
  assert.equal(v4.subtotal, 30);
  assert.equal(v4.paidAt.length > 0, true);
  assert.equal(v4.deliveredAt, '');
  assert.equal(v4.expiresAt, o4.order.expiresAt);
  assert.equal(v4.createdAt, '2026-11-01T00:03:00.000Z');
  assert.equal(Object.hasOwn(v4, 'voucherCode'), false);
  assert.equal(Object.hasOwn(v4, 'deliveryCode'), false);

  assert.deepEqual(Object.keys(v5).sort(), BASE_ORDER_KEYS, 'REVOKED 履约不得返回卡密/交付码');
  assert.equal(v5.status, 'PAID');
  assert.equal(v5.fulfillmentStatus, 'REVOKED');
  assert.equal(v5.fulfillmentKind, 'voucher_topup');
  assert.equal(v5.accountInfo, 'acct-revoked');
  assert.equal(v5.amount, 30);
  assert.equal(v5.subtotal, 30);
  assert.equal(v5.paidAt.length > 0, true);
  assert.equal(v5.deliveredAt, '');
  assert.equal(v5.expiresAt, o5.order.expiresAt);
  assert.equal(v5.createdAt, '2026-11-01T00:04:00.000Z');
  assert.equal(Object.hasOwn(v5, 'voucherCode'), false);
  assert.equal(Object.hasOwn(v5, 'deliveryCode'), false);

  const lookupSecrets = ['A1b2', 'email:buyer@example.com', 'pin_salt', 'pin_hash', 'pinSalt', 'pinHash'];
  for (const row of accessRows) lookupSecrets.push(row.pin_salt, row.pin_hash);
  assertNoSecretsInTexts([res.text], lookupSecrets);

  // 旧 /api/store/lookup 与 /api/store/member 兼容行为保持
  const oldLookup = await lookupOrder(env, o1Id, o1.order.queryToken);
  assert.equal(oldLookup.status, 200, oldLookup.text);
  assert.equal(oldLookup.json.ok, undefined, '契约接口成功响应无外层 ok');
  assert.deepEqual(oldLookup.json, {
    orderId: o1Id,
    skuId: 'store-pro',
    quantity: 1,
    amount: 99,
    status: 'PAID',
    fulfillmentStatus: 'COMPLETED',
    expiresAt: membershipO1.expires_at,
  });
  const memberByProof = await memberOf(env, { memberProof: expectedMemberProof });
  assert.equal(memberByProof.status, 200, memberByProof.text);
  assert.deepEqual(memberByProof.json, { active: true, expiresAt: membershipO1.expires_at });
  const memberByOrder = await memberOf(env, { orderId: o1Id, queryToken: o1.order.queryToken });
  assert.equal(memberByOrder.status, 200, memberByOrder.text);
  assert.deepEqual(memberByOrder.json, { active: true, expiresAt: membershipO1.expires_at });

  // 无会员订单：membership 返回 inactive；联系人仍原样返回
  const o6Res = await manualOrder(env, {
    skuId: 'dyn-lookup-m',
    quantity: 1,
    requestId: 'req-lookup-nomem',
    contact: 'nomem@example.com',
    queryPin: 'NoM3m',
  });
  assert.equal(o6Res.status, 200, o6Res.text);
  const o6Id = o6Res.json.orderId;
  const res6 = await accountLookup(
    env,
    { contact: 'NOMEM@example.com', queryPin: 'NoM3m' },
    { ip: '203.0.113.11' }
  );
  assert.equal(res6.status, 200, res6.text);
  assert.deepEqual(res6.json.membership, { active: false, expiresAt: null });
  assert.equal(res6.json.orders.length, 1);
  assert.equal(res6.json.orders[0].orderId, o6Id);
  assert.deepEqual(Object.keys(res6.json.orders[0]).sort(), BASE_ORDER_KEYS);
  assert.equal(res6.json.orders[0].amount, 50);
  assert.equal(res6.json.orders[0].subtotal, 50);
  assert.equal(res6.json.orders[0].discount, 0);
  assert.equal(res6.json.orders[0].couponCode, '');
  assert.equal(res6.json.orders[0].fulfillmentKind, 'manual_service');
  assert.equal(res6.json.orders[0].accountInfo, '');

  // QQ 联系人查单
  const o7Res = await manualOrder(env, {
    skuId: 'dyn-lookup-m',
    quantity: 1,
    requestId: 'req-lookup-qq',
    contact: 'QQ 778899',
    queryPin: 'Qq1x',
  });
  assert.equal(o7Res.status, 200, o7Res.text);
  const o7Id = o7Res.json.orderId;
  const res7 = await accountLookup(
    env,
    { contact: ' qq:778899 ', queryPin: 'Qq1x' },
    { ip: '203.0.113.12' }
  );
  assert.equal(res7.status, 200, res7.text);
  assert.equal(res7.json.contact, 'QQ 778899');
  assert.deepEqual(res7.json.membership, { active: false, expiresAt: null });
  assert.equal(res7.json.orders.length, 1);
  assert.equal(res7.json.orders[0].orderId, o7Id);
  assert.equal(res7.json.orders[0].amount, 50);
  assert.equal(res7.json.orders[0].subtotal, 50);
  assert.equal(res7.json.orders[0].discount, 0);
  assert.equal(res7.json.orders[0].fulfillmentKind, 'manual_service');

  // 会员过期：membership 回落 inactive，订单仍全部返回
  rawExec(
    env,
    "UPDATE store_memberships SET expires_at = '2020-01-01T00:00:00.000Z' WHERE order_id = ?",
    o1Id
  );
  const expiredRes = await accountLookup(
    env,
    { contact: 'buyer@example.com', queryPin: 'A1b2' },
    { ip: '203.0.113.13' }
  );
  assert.equal(expiredRes.status, 200, expiredRes.text);
  assert.deepEqual(expiredRes.json.membership, { active: false, expiresAt: null });
  assert.equal(expiredRes.json.contact, 'Buyer@Example.COM');
  assert.deepEqual(
    expiredRes.json.orders.map((order) => order.orderId),
    [o5Id, o4Id, o3Id, o2Id, o1Id]
  );
});

/* -------------------------------------------------------------------------- */
/* 6. PAID + UNFULFILLED 查单补偿                                               */
/* -------------------------------------------------------------------------- */

section('6. 查单触发 PAID + UNFULFILLED 幂等补偿（人工核款后未履约的会员单）');

await test('PAID+UNFULFILLED 会员单查单时自动开通并落库，重复查单幂等', async () => {
  const env = makeEnv();
  const catalog = await call(env, 'GET', '/api/store/catalog', { origin: ALLOWED_ORIGIN });
  assert.equal(catalog.status, 200, catalog.text);
  const override = await upsertProductOk(env, { skuId: 'store-pro', checkoutMode: 'manual' });
  assert.equal(override.name, '商店会员权益');
  assert.equal(override.priceCents, 9900);
  assert.equal(override.checkoutMode, 'manual');

  const created = await manualOrder(env, {
    skuId: 'store-pro',
    quantity: 1,
    requestId: 'req-restore-1',
    contact: 'restore@example.com',
    queryPin: 'R3st',
  });
  assert.equal(created.status, 200, created.text);
  const orderId = created.json.orderId;
  const queryToken = created.json.queryToken;
  assert.equal(created.json.amount, 99);

  const paidAt = '2026-12-01T08:00:00.000Z';
  rawExec(
    env,
    `UPDATE store_orders
     SET status = 'PAID', paid_at = ?, paid_amount_cents = amount_cents,
         trade_no = 'RESTORE-TRADE-1', payment_confirmed_by = 'system', updated_at = ?
     WHERE order_id = ?`,
    paidAt,
    paidAt,
    orderId
  );
  assert.equal(
    dbRow(env, 'SELECT fulfillment_status FROM store_orders WHERE order_id = ?', orderId).fulfillment_status,
    'UNFULFILLED'
  );

  const first = await accountLookup(
    env,
    { contact: 'restore@example.com', queryPin: 'R3st' },
    { ip: '203.0.113.120' }
  );
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.ok, true);
  const expectedExpiresAt = '2027-12-01T08:00:00.000Z';
  assert.deepEqual(first.json.membership, {
    active: true,
    expiresAt: expectedExpiresAt,
    memberOrderId: orderId,
    memberProof: `${orderId}.${queryToken}`,
    quota: {
      monthlyUsed: 0,
      monthlyLimit: 3,
      monthlyRemaining: 3,
      annualUsed: 0,
      annualLimit: 18,
      annualRemaining: 18,
      eligible: true,
      exceededType: null,
    },
  });
  assert.equal(first.json.orders.length, 1);
  const order = first.json.orders[0];
  assert.deepEqual(Object.keys(order).sort(), PAID_ORDER_KEYS);
  assert.equal(order.orderId, orderId);
  assert.equal(order.skuId, 'store-pro');
  assert.equal(order.skuName, '商店会员权益');
  assert.equal(order.quantity, 1);
  assert.equal(order.amount, 99);
  assert.equal(order.subtotal, 99);
  assert.equal(order.discount, 0);
  assert.equal(order.couponCode, '');
  assert.equal(order.status, 'PAID');
  assert.equal(order.fulfillmentStatus, 'COMPLETED');
  assert.equal(order.fulfillmentKind, 'membership_annual');
  assert.equal(order.accountInfo, '');
  assert.equal(order.voucherCode, `SPRO-${orderId}`);
  assert.equal(order.deliveryCode, '');
  assert.equal(order.paidAt, paidAt);
  assert.equal(order.deliveredAt.length > 0, true);
  assert.equal(order.expiresAt, '');
  assert.equal(order.createdAt, created.json ? dbRow(env, 'SELECT created_at FROM store_orders WHERE order_id = ?', orderId).created_at : '');

  const memberRow = dbRow(env, 'SELECT * FROM store_memberships WHERE order_id = ?', orderId);
  assert.ok(memberRow);
  assert.equal(memberRow.sku_id, 'store-pro');
  assert.equal(memberRow.active, 1);
  assert.equal(memberRow.starts_at, paidAt);
  assert.equal(memberRow.expires_at, expectedExpiresAt);
  const orderRowAfterFirst = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', orderId);
  assert.equal(orderRowAfterFirst.fulfillment_status, 'COMPLETED');
  assert.equal(orderRowAfterFirst.voucher_code, `SPRO-${orderId}`);
  assert.equal(orderRowAfterFirst.delivered_at.length > 0, true);
  assert.equal(
    dbCount(env, 'store_order_events', "order_id = ? AND action = 'membership_granted'", orderId),
    1
  );

  const oldMember = await memberOf(env, { memberProof: `${orderId}.${queryToken}` });
  assert.equal(oldMember.status, 200, oldMember.text);
  assert.deepEqual(oldMember.json, { active: true, expiresAt: expectedExpiresAt });

  const second = await accountLookup(
    env,
    { contact: 'restore@example.com', queryPin: 'R3st' },
    { ip: '203.0.113.121' }
  );
  assert.equal(second.status, 200, second.text);
  assert.deepEqual(second.json.membership, first.json.membership);
  assert.deepEqual(second.json.orders, first.json.orders);
  assert.equal(dbCount(env, 'store_memberships', 'order_id = ?', orderId), 1);
  assert.equal(dbCount(env, 'store_order_events', 'order_id = ?', orderId), 2);
  assert.equal(
    dbCount(env, 'store_order_events', "order_id = ? AND action = 'membership_granted'", orderId),
    1
  );
  assert.deepEqual(
    dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', orderId),
    orderRowAfterFirst,
    '重复查单不得重复更新订单'
  );

  const detail = await consoleDetail(env, orderId);
  assert.equal(detail.status, 200, detail.text);
  assert.equal(detail.json.ok, true);
  assert.equal(detail.json.source, 'store');
  assert.equal(detail.json.orderId, orderId);
  assert.equal(detail.json.order.buyerContact, 'restore@example.com');
  assert.equal(detail.json.order.hasQueryPin, true);
  assert.equal(detail.json.order.status, 'PAID');
  assert.equal(detail.json.order.fulfillmentStatus, 'COMPLETED');
  assert.equal(
    detail.json.events.some((event) => event.action === 'membership_granted'),
    true
  );
});

/* -------------------------------------------------------------------------- */
/* 7. 反枚举 / 限流 / 封装                                                      */
/* -------------------------------------------------------------------------- */

section('7. 反枚举、双维度 5 次限流（15 分钟）、管理员限流隔离与接口封装');

await test('反枚举 404 统一文案与 KV 哈希计数 TTL；输入/方法/JSON/CORS 错误封装', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-rate-real',
    name: '反枚举商品',
    priceCents: 1000,
    checkoutMode: 'manual',
    fulfillmentKind: 'manual_service',
  });
  const realOrder = await manualOrder(env, {
    skuId: 'dyn-rate-real',
    quantity: 1,
    requestId: 'req-rate-real',
    contact: 'real@example.com',
    queryPin: 'Good1',
  });
  assert.equal(realOrder.status, 200, realOrder.text);
  const realId = realOrder.json.orderId;

  // 入参校验与封装
  const invalidContact = await accountLookup(env, { contact: 'bad-contact', queryPin: 'Good1' });
  assertLegacyError(invalidContact, 400, 'INVALID_BUYER_CONTACT');
  assert.equal(invalidContact.json.error, '请填写有效的邮箱地址或 QQ 号');

  const invalidPin = await accountLookup(env, { contact: 'real@example.com', queryPin: 'ab' });
  assertLegacyError(invalidPin, 400, 'INVALID_QUERY_PIN');
  assert.equal(invalidPin.json.error, '查单密码必须为 4–6 位数字或字母');

  const badJson = await call(env, 'POST', '/api/store/account/lookup', {
    rawBody: '{bad json',
    origin: ALLOWED_ORIGIN,
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.30' },
  });
  assertLegacyError(badJson, 400, 'INVALID_JSON');
  assert.equal(badJson.json.error, '请求体不是合法 JSON');

  const wrongMethod = await call(env, 'GET', '/api/store/account/lookup', { origin: ALLOWED_ORIGIN });
  assertLegacyError(wrongMethod, 405, 'METHOD_NOT_ALLOWED');
  assert.equal(wrongMethod.json.error, '该接口仅支持 POST JSON');

  const evilOrigin = await accountLookup(
    env,
    { contact: 'real@example.com', queryPin: 'Good1' },
    { ip: '203.0.113.30', origin: EVIL_ORIGIN }
  );
  assertLegacyError(evilOrigin, 403, 'CORS_FORBIDDEN');
  assert.equal(evilOrigin.json.error, '不允许的跨域来源');
  assert.equal(evilOrigin.headers.get('access-control-allow-origin'), null);

  assert.equal(kvKeys(env, 'lookup_fail:').length, 0, '参数/方法/CORS 错误不计入查单失败');
  assert.equal(dbCount(env, 'store_orders'), 1);

  // 反枚举：错误密码（IP A）与不存在联系人（IP B）返回完全一致的 404
  const t0 = Date.now();
  const ipA = '203.0.113.10';
  const ipB = '203.0.113.11';
  const wrongPinRes = await accountLookup(
    env,
    { contact: 'real@example.com', queryPin: 'Wrong1' },
    { ip: ipA }
  );
  const ghostRes = await accountLookup(
    env,
    { contact: 'ghost@example.com', queryPin: 'Nope1' },
    { ip: ipB }
  );
  const nowAfter = Date.now();
  for (const res of [wrongPinRes, ghostRes]) {
    assertLegacyError(res, 404, 'ACCOUNT_ORDERS_NOT_FOUND');
    assert.equal(
      res.json.error,
      '未查到匹配的订单，请核对邮箱/QQ 号与查单密码，或联系客服人工核查。'
    );
  }
  assert.equal(wrongPinRes.status, ghostRes.status);
  assert.equal(wrongPinRes.text, ghostRes.text, '密码错误与联系人不存在响应应完全一致');

  const expectKeys = [
    await lookupFailIpKey(ipA),
    await lookupFailIpKey(ipB),
    await lookupFailContactKey('email:real@example.com'),
    await lookupFailContactKey('email:ghost@example.com'),
  ].sort();
  assert.deepEqual(kvKeys(env, 'lookup_fail:'), expectKeys);
  for (const key of expectKeys) {
    assert.match(key, /^lookup_fail:(ip|contact):[0-9a-f]{64}$/);
    assert.equal(key.includes('203.0.113'), false);
    assert.equal(key.includes('example.com'), false);
    assert.equal(await env.STORE_KV.get(key), '1');
    const entry = env.STORE_KV.store.get(key);
    assert.ok(entry.expiresAt >= t0 + LOOKUP_LOCK_SECONDS * 1000, '失败计数 TTL 应为 900 秒');
    assert.ok(entry.expiresAt <= nowAfter + LOOKUP_LOCK_SECONDS * 1000);
  }

  // 成功查单：清理自身 IP 与命中联系人计数，不影响其他计数
  const okRes = await accountLookup(
    env,
    { contact: 'REAL@example.com', queryPin: 'Good1' },
    { ip: '203.0.113.12' }
  );
  assert.equal(okRes.status, 200, okRes.text);
  assert.equal(okRes.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
  assert.equal(okRes.json.ok, true);
  assert.equal(okRes.json.orders.length, 1);
  assert.equal(okRes.json.orders[0].orderId, realId);
  const expectAfterSuccess = [
    await lookupFailIpKey(ipA),
    await lookupFailIpKey(ipB),
    await lookupFailContactKey('email:ghost@example.com'),
  ].sort();
  assert.deepEqual(kvKeys(env, 'lookup_fail:'), expectAfterSuccess);
  assert.equal(await env.STORE_KV.get(await lookupFailContactKey('email:real@example.com')), null);
  assert.equal(await env.STORE_KV.get(await lookupFailIpKey('203.0.113.12')), null);
  assert.equal(await env.STORE_KV.get(await lookupFailIpKey(ipA)), '1');
  assert.equal(await env.STORE_KV.get(await lookupFailIpKey(ipB)), '1');
  assert.equal(await env.STORE_KV.get(await lookupFailContactKey('email:ghost@example.com')), '1');
});

await test('同一 IP 连续 5 次失败后锁定 15 分钟（含第 6 次正确密码），其他 IP 不受影响；恢复需重登', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-rate-ip',
    name: '限流IP商品',
    priceCents: 1000,
    checkoutMode: 'manual',
    fulfillmentKind: 'manual_service',
  });
  const order = await manualOrder(env, {
    skuId: 'dyn-rate-ip',
    quantity: 1,
    requestId: 'req-rate-ip',
    contact: 'c2@example.com',
    queryPin: 'Good1',
  });
  assert.equal(order.status, 200, order.text);

  const lockedIp = '203.0.113.20';
  const ghostContactKeys = [];
  for (let i = 0; i < 5; i += 1) {
    const ghost = `ghost${i}@example.com`;
    const res = await accountLookup(
      env,
      { contact: ghost, queryPin: 'Bad99' },
      { ip: lockedIp }
    );
    assertLegacyError(res, 404, 'ACCOUNT_ORDERS_NOT_FOUND');
    ghostContactKeys.push(await lookupFailContactKey(`email:${ghost}`));
  }
  const lockedIpKey = await lookupFailIpKey(lockedIp);
  assert.equal(await env.STORE_KV.get(lockedIpKey), '5');
  assert.deepEqual(kvKeys(env, 'lookup_fail:'), [lockedIpKey, ...ghostContactKeys].sort());
  for (const key of ghostContactKeys) assert.equal(await env.STORE_KV.get(key), '1');

  const snapshot = kvSnapshot(env, 'lookup_fail:');
  const sixth = await accountLookup(
    env,
    { contact: 'c2@example.com', queryPin: 'Good1' },
    { ip: lockedIp }
  );
  assertLegacyError(sixth, 429, 'TOO_MANY_ATTEMPTS');
  assert.equal(sixth.json.error, '查询尝试次数过多，请 15 分钟后再试');
  assert.equal(sixth.headers.get('retry-after'), '900');
  assert.deepEqual(kvSnapshot(env, 'lookup_fail:'), snapshot, '429 请求不得写入/修改任何计数');
  assert.equal(await env.STORE_KV.get(await lookupFailContactKey('email:c2@example.com')), null);

  // 其他 IP 仍可正常查单
  const otherIp = '203.0.113.21';
  const otherIpRes = await accountLookup(
    env,
    { contact: 'c2@example.com', queryPin: 'Good1' },
    { ip: otherIp }
  );
  assert.equal(otherIpRes.status, 200, otherIpRes.text);
  assert.equal(otherIpRes.json.orders.length, 1);
  assert.equal(await env.STORE_KV.get(await lookupFailIpKey(otherIp)), null);
  assert.equal(await env.STORE_KV.get(await lookupFailContactKey('email:c2@example.com')), null);
  assert.equal(await env.STORE_KV.get(lockedIpKey), '5');

  const lockedRetry = await accountLookup(
    env,
    { contact: 'c2@example.com', queryPin: 'Good1' },
    { ip: lockedIp }
  );
  assertLegacyError(lockedRetry, 429, 'TOO_MANY_ATTEMPTS');
  assert.equal(lockedRetry.headers.get('retry-after'), '900');

  // 管理员鉴权限流是独立维度：同一 IP 仍可尝试登录，错误一次记 auth_fail，成功清 auth_fail，不影响查单计数
  const wrongAdmin = await adminCall(
    env,
    '/api/admin/settings/get',
    {},
    { token: 'wrong-token', ip: lockedIp }
  );
  assertLegacyError(wrongAdmin, 401, 'UNAUTHORIZED');
  assert.equal(wrongAdmin.json.error, '管理员令牌无效或缺失');
  const authKey = getAuthFailKey(await hashClientIp(lockedIp));
  assert.equal(await env.STORE_KV.get(authKey), '1');
  assert.equal(await env.STORE_KV.get(lockedIpKey), '5');

  const rightAdmin = await adminCall(env, '/api/admin/settings/get', {}, { ip: lockedIp });
  assert.equal(rightAdmin.status, 200, rightAdmin.text);
  assert.equal(rightAdmin.json.ok, true);
  assert.equal(await env.STORE_KV.get(authKey), null, '管理员鉴权成功后应清除 auth_fail');
  assert.equal(await env.STORE_KV.get(lockedIpKey), '5', '不得误清查单 IP 计数');
});

await test('同一联系人被 5 次失败后 15 分钟锁定（跨 IP），其他联系人不受影响', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-rate-contact',
    name: '限流联系人商品',
    priceCents: 1000,
    checkoutMode: 'manual',
    fulfillmentKind: 'manual_service',
  });
  const victimOrder = await manualOrder(env, {
    skuId: 'dyn-rate-contact',
    quantity: 1,
    requestId: 'req-rate-contact-victim',
    contact: 'victim@example.com',
    queryPin: 'Good1',
  });
  assert.equal(victimOrder.status, 200, victimOrder.text);
  const cleanOrder = await manualOrder(env, {
    skuId: 'dyn-rate-contact',
    quantity: 1,
    requestId: 'req-rate-contact-clean',
    contact: 'otherclean@example.com',
    queryPin: 'Good1',
  });
  assert.equal(cleanOrder.status, 200, cleanOrder.text);
  const cleanId = cleanOrder.json.orderId;

  const victimContactKey = await lookupFailContactKey('email:victim@example.com');
  const ipKeys = [];
  for (let i = 0; i < 5; i += 1) {
    const ip = `203.0.113.${30 + i}`;
    ipKeys.push(await lookupFailIpKey(ip));
    const res = await accountLookup(env, { contact: 'victim@example.com', queryPin: 'Bad99' }, { ip });
    assertLegacyError(res, 404, 'ACCOUNT_ORDERS_NOT_FOUND');
  }
  const expectedKeys = [victimContactKey, ...ipKeys].sort();
  assert.equal(await env.STORE_KV.get(victimContactKey), '5');
  for (const key of ipKeys) assert.equal(await env.STORE_KV.get(key), '1');
  assert.deepEqual(kvKeys(env, 'lookup_fail:'), expectedKeys);

  const snapshot = kvSnapshot(env, 'lookup_fail:');
  const freshIp35 = '203.0.113.35';
  const sixth = await accountLookup(
    env,
    { contact: 'victim@example.com', queryPin: 'Good1' },
    { ip: freshIp35 }
  );
  assertLegacyError(sixth, 429, 'TOO_MANY_ATTEMPTS');
  assert.equal(sixth.json.error, '查询尝试次数过多，请 15 分钟后再试');
  assert.equal(sixth.headers.get('retry-after'), '900');
  assert.equal(await env.STORE_KV.get(await lookupFailIpKey(freshIp35)), null);
  assert.deepEqual(kvSnapshot(env, 'lookup_fail:'), snapshot);

  // 其他联系人 + 其他 IP 正常
  const cleanRes = await accountLookup(
    env,
    { contact: 'otherclean@example.com', queryPin: 'Good1' },
    { ip: '203.0.113.36' }
  );
  assert.equal(cleanRes.status, 200, cleanRes.text);
  assert.equal(cleanRes.json.orders.length, 1);
  assert.equal(cleanRes.json.orders[0].orderId, cleanId);
  assert.equal(await env.STORE_KV.get(await lookupFailIpKey('203.0.113.36')), null);
  assert.equal(await env.STORE_KV.get(await lookupFailContactKey('email:otherclean@example.com')), null);
  assert.equal(await env.STORE_KV.get(victimContactKey), '5');
  assert.deepEqual(kvKeys(env, 'lookup_fail:'), expectedKeys);

  const victimFreshIp = '203.0.113.37';
  const seventh = await accountLookup(
    env,
    { contact: 'victim@example.com', queryPin: 'Good1' },
    { ip: victimFreshIp }
  );
  assertLegacyError(seventh, 429, 'TOO_MANY_ATTEMPTS');
  assert.equal(await env.STORE_KV.get(await lookupFailIpKey(victimFreshIp)), null);
  assert.deepEqual(kvKeys(env, 'lookup_fail:'), expectedKeys);
  for (const key of expectedKeys) {
    assert.match(key, /^lookup_fail:(ip|contact):[0-9a-f]{64}$/);
    assert.equal(key.includes('victim@example.com'), false);
    assert.equal(key.includes('203.0.113.'), false);
  }
});

/* -------------------------------------------------------------------------- */
/* 8. 每联系人最多返回最新 50 单                                                */
/* -------------------------------------------------------------------------- */

section('8. 同一联系人订单大量存在时仅返回最新 50 单');

await test('60 个可匹配订单仅返回最新 50 个（BULK0059..BULK0010），更早订单与真实单仍保留在库', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-bulk',
    name: '批量查单商品',
    priceCents: 1000,
    checkoutMode: 'manual',
    fulfillmentKind: 'manual_service',
  });
  const realRes = await manualOrder(env, {
    skuId: 'dyn-bulk',
    quantity: 1,
    requestId: 'req-bulk-real',
    contact: 'bulk@example.com',
    queryPin: 'Bu1k',
  });
  assert.equal(realRes.status, 200, realRes.text);
  const realId = realRes.json.orderId;

  const realTs = '2026-01-01T00:00:00.000Z';
  rawExec(env, 'UPDATE store_orders SET created_at = ?, updated_at = ? WHERE order_id = ?', realTs, realTs, realId);
  const realAccess = dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', realId);
  assert.ok(realAccess);

  const baseMs = Date.parse('2026-02-01T00:00:00.000Z');
  const norm = 'email:bulk@example.com';
  for (let i = 1; i <= 59; i += 1) {
    const id = `BULK${String(i).padStart(4, '0')}`;
    const ts = new Date(baseMs + i * 1000).toISOString();
    rawExec(
      env,
      `INSERT INTO store_orders
        (order_id, query_token, sku_id, sku_name, quantity, unit_price_cents, amount_cents, kind, mode,
         status, fulfillment_status, fulfillment_kind, contact, created_at, updated_at)
       VALUES (?, ?, 'dyn-bulk', '批量查单商品', 1, 1000, 1000, 'manual', 'manual',
         'PENDING', 'UNFULFILLED', 'voucher_topup', 'bulk@example.com', ?, ?)`,
      id,
      `tok-bulk-${i}`,
      ts,
      ts
    );
    rawExec(
      env,
      `INSERT INTO store_order_access
        (order_id, buyer_contact_norm, buyer_contact_raw, pin_salt, pin_hash, created_at, updated_at)
       VALUES (?, ?, 'bulk@example.com', ?, ?, ?, ?)`,
      id,
      norm,
      realAccess.pin_salt,
      realAccess.pin_hash,
      ts,
      ts
    );
  }
  const realRowBefore = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', realId);

  const res = await accountLookup(
    env,
    { contact: 'BULK@example.com', queryPin: 'Bu1k' },
    { ip: '203.0.113.40' }
  );
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.contact, 'bulk@example.com');
  assert.deepEqual(res.json.membership, { active: false, expiresAt: null });
  assert.equal(res.json.orders.length, 50);
  const returnedIds = res.json.orders.map((order) => order.orderId);
  assert.deepEqual(
    returnedIds,
    Array.from({ length: 50 }, (_, idx) => `BULK${String(59 - idx).padStart(4, '0')}`)
  );
  assert.equal(returnedIds.includes(realId), false);
  assert.equal(returnedIds.includes('BULK0009'), false);
  for (const order of res.json.orders) {
    assert.deepEqual(Object.keys(order).sort(), BASE_ORDER_KEYS);
    assert.equal(order.skuId, 'dyn-bulk');
    assert.equal(order.skuName, '批量查单商品');
    assert.equal(order.quantity, 1);
    assert.equal(order.amount, 10);
    assert.equal(order.subtotal, 10);
    assert.equal(order.discount, 0);
    assert.equal(order.couponCode, '');
    assert.equal(order.status, 'PENDING');
    assert.equal(order.fulfillmentStatus, 'UNFULFILLED');
    assert.equal(order.fulfillmentKind, 'voucher_topup');
    assert.equal(order.accountInfo, '');
    assert.equal(order.paidAt, '');
    assert.equal(order.deliveredAt, '');
    assert.equal(order.expiresAt, '');
  }
  const first = res.json.orders[0];
  const last = res.json.orders[49];
  assert.equal(first.createdAt, new Date(baseMs + 59 * 1000).toISOString());
  assert.equal(last.createdAt, new Date(baseMs + 10 * 1000).toISOString());

  assert.equal(dbCount(env, 'store_orders'), 60);
  assert.equal(dbCount(env, 'store_order_access', 'buyer_contact_norm = ?', norm), 60);
  assert.deepEqual(dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', realId), realRowBefore);
});

/* -------------------------------------------------------------------------- */
/* 9. memberContact / memberQueryPin 会员价                                     */
/* -------------------------------------------------------------------------- */

section('9. memberContact + memberQueryPin 会员价（在线下单/人工下单/券预览）与失效拒绝');

await test('会员联系人/查单密码核验会员价、优惠券叠加、预览，及过期/撤销/未支付拒绝', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-mem-manual',
    name: '会员价人工商品',
    priceCents: 10000,
    memberPriceCents: 8000,
    checkoutMode: 'manual',
    fulfillmentKind: 'manual_service',
  });
  await upsertProductOk(env, {
    skuId: 'dyn-mem-online',
    name: '会员价在线商品',
    priceCents: 10000,
    memberPriceCents: 8000,
    checkoutMode: 'online',
    fulfillmentKind: 'manual_service',
  });
  await upsertCouponOk(env, {
    code: 'MEM5',
    title: '会员九折券',
    discountType: 'percent',
    discountValue: 10,
    applicableSkus: ['dyn-mem-manual'],
  });

  const oEmail = await createPaidOnlineOrder(env, {
    skuId: 'store-pro',
    quantity: 1,
    contact: 'Member@Example.com',
    queryPin: 'M3mb3r',
  });
  const oQq = await createPaidOnlineOrder(env, {
    skuId: 'store-pro',
    quantity: 1,
    contact: 'qq 654321',
    queryPin: 'QqM3mb',
  });
  const oEmailId = oEmail.order.orderNo;
  const oQqId = oQq.order.orderNo;
  const oEmailAccess = dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', oEmailId);
  const oQqAccess = dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', oQqId);
  assert.equal(oEmailAccess.buyer_contact_norm, 'email:member@example.com');
  assert.equal(oEmailAccess.buyer_contact_raw, 'Member@Example.com');
  assert.equal(await verifyQueryPin('M3mb3r', oEmailAccess.pin_salt, oEmailAccess.pin_hash), true);
  assert.equal(oQqAccess.buyer_contact_norm, 'qq:654321');
  assert.equal(oQqAccess.buyer_contact_raw, 'qq 654321');
  assert.equal(await verifyQueryPin('QqM3mb', oQqAccess.pin_salt, oQqAccess.pin_hash), true);

  const sensitiveTexts = [];

  // 在线下单：会员联系人（邮箱）享会员价
  const onlineMember = await onlineOrder(env, {
    skuId: 'dyn-mem-online',
    quantity: 1,
    contact: 'buyer-on@example.com',
    memberContact: '  member@example.com ',
    memberQueryPin: 'M3mb3r',
  });
  assert.equal(onlineMember.status, 200, onlineMember.text);
  assert.equal(onlineMember.json.ok, true);
  assert.equal(onlineMember.json.isStorePro, true);
  assert.equal(onlineMember.json.unitPrice, '80.00');
  assert.equal(onlineMember.json.amount, '80.00');
  const onlineMemberId = onlineMember.json.orderNo;
  const onlineMemberRow = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', onlineMemberId);
  assert.equal(onlineMemberRow.member_priced, 1);
  assert.equal(onlineMemberRow.member_proof_order_id, oEmailId);
  assert.equal(onlineMemberRow.unit_price_cents, 8000);
  assert.equal(onlineMemberRow.amount_cents, 8000);
  assert.equal(dbCount(env, 'store_order_access', 'order_id = ?', onlineMemberId), 0);
  sensitiveTexts.push(onlineMember.text);

  // 人工下单：邮箱会员 + 自设查单凭据
  const manualMemberEmail = await manualOrder(env, {
    skuId: 'dyn-mem-manual',
    quantity: 1,
    requestId: 'req-mem-manual-email',
    contact: 'manual-buyer@example.com',
    queryPin: 'Ord3r1',
    memberContact: 'MEMBER@EXAMPLE.COM',
    memberQueryPin: 'M3mb3r',
  });
  assert.equal(manualMemberEmail.status, 200, manualMemberEmail.text);
  assert.deepEqual(Object.keys(manualMemberEmail.json).sort(), [
    'amount',
    'amountCents',
    'bundleMembershipIncluded',
    'orderId',
    'pricingTier',
    'queryToken',
    'quota',
    'quotaFallbackReason',
    'status',
  ]);
  assert.equal(manualMemberEmail.json.amount, 80);
  const manualMemberEmailId = manualMemberEmail.json.orderId;
  const mmEmailRow = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', manualMemberEmailId);
  assert.equal(mmEmailRow.member_priced, 1);
  assert.equal(mmEmailRow.member_proof_order_id, oEmailId);
  assert.equal(mmEmailRow.unit_price_cents, 8000);
  assert.equal(mmEmailRow.amount_cents, 8000);
  assert.equal(mmEmailRow.sku_name, '会员价人工商品');
  const mmEmailAccess = dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', manualMemberEmailId);
  assert.equal(mmEmailAccess.buyer_contact_norm, 'email:manual-buyer@example.com');
  assert.equal(mmEmailAccess.buyer_contact_raw, 'manual-buyer@example.com');
  assert.equal(await verifyQueryPin('Ord3r1', mmEmailAccess.pin_salt, mmEmailAccess.pin_hash), true);
  sensitiveTexts.push(manualMemberEmail.text);

  // 人工下单：QQ 会员 + MEM5 九折（8000 → 7200）
  const manualMemberQq = await manualOrder(env, {
    skuId: 'dyn-mem-manual',
    quantity: 1,
    requestId: 'req-mem-manual-qq',
    contact: 'qq-manual@example.com',
    queryPin: 'Ordqq1',
    memberContact: 'qq 654321',
    memberQueryPin: 'QqM3mb',
    couponCode: 'MEM5',
  });
  assert.equal(manualMemberQq.status, 200, manualMemberQq.text);
  assert.equal(manualMemberQq.json.amount, 72);
  const manualMemberQqId = manualMemberQq.json.orderId;
  const mmQqRow = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', manualMemberQqId);
  assert.equal(mmQqRow.member_priced, 1);
  assert.equal(mmQqRow.member_proof_order_id, oQqId);
  assert.equal(mmQqRow.unit_price_cents, 8000);
  assert.equal(mmQqRow.amount_cents, 7200);
  assert.equal(mmQqRow.fulfillment_kind, 'voucher_topup');
  const mmQqMeta = dbRow(env, 'SELECT * FROM store_order_meta WHERE order_id = ?', manualMemberQqId);
  assert.equal(mmQqMeta.fulfillment_kind, 'manual_service');
  assert.equal(mmQqMeta.subtotal_cents, 8000);
  assert.equal(mmQqMeta.discount_cents, 800);
  assert.equal(mmQqMeta.coupon_code, 'MEM5');
  assert.equal(dbRow(env, "SELECT used_count FROM store_coupons WHERE code = 'MEM5'").used_count, 1);
  const mmQqAccess = dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', manualMemberQqId);
  assert.equal(mmQqAccess.buyer_contact_norm, 'email:qq-manual@example.com');
  assert.equal(mmQqAccess.buyer_contact_raw, 'qq-manual@example.com');
  assert.equal(await verifyQueryPin('Ordqq1', mmQqAccess.pin_salt, mmQqAccess.pin_hash), true);
  sensitiveTexts.push(manualMemberQq.text);

  // 预览：无凭证 → 原价；邮箱/QQ 有效会员凭证 → 会员价叠加九折
  const previewBase = await previewCoupon(env, { code: 'MEM5', skuId: 'dyn-mem-manual', quantity: 1 });
  assert.equal(previewBase.status, 200, previewBase.text);
  assert.equal(previewBase.json.ok, true);
  assert.equal(previewBase.json.valid, true);
  assert.equal(previewBase.json.isMember, false);
  assert.equal(previewBase.json.subtotalCents, 10000);
  assert.equal(previewBase.json.discountCents, 1000);
  assert.equal(previewBase.json.finalCents, 9000);
  assert.equal(previewBase.json.subtotal, 100);
  assert.equal(previewBase.json.discount, 10);
  assert.equal(previewBase.json.finalAmount, 90);

  for (const credentials of [
    { memberContact: 'member@example.com', memberQueryPin: 'M3mb3r' },
    { memberContact: 'qq 654321', memberQueryPin: 'QqM3mb' },
  ]) {
    const previewMember = await previewCoupon(env, {
      code: 'MEM5',
      skuId: 'dyn-mem-manual',
      quantity: 1,
      ...credentials,
    });
    assert.equal(previewMember.status, 200, previewMember.text);
    assert.equal(previewMember.json.ok, true);
    assert.equal(previewMember.json.valid, true);
    assert.equal(previewMember.json.isMember, true);
    assert.equal(previewMember.json.subtotalCents, 8000);
    assert.equal(previewMember.json.discountCents, 800);
    assert.equal(previewMember.json.finalCents, 7200);
    assert.equal(previewMember.json.subtotal, 80);
    assert.equal(previewMember.json.discount, 8);
    assert.equal(previewMember.json.finalAmount, 72);
  }

  // 非法/缺失会员凭证组合：在线下单、人工下单、券预览均 403 且零状态变更
  const snapBeforeInvalid = orderStateSnapshot(env);
  const invalidCombos = [
    { memberContact: 'member@example.com', memberQueryPin: 'Wrong9' },
    { memberContact: 'not-an-email', memberQueryPin: 'M3mb3r' },
    { memberContact: 'member@example.com' },
    { memberContact: 'member@example.com', memberQueryPin: 'ab' },
    { memberQueryPin: 'M3mb3r' },
    { memberContact: 'qq 012345', memberQueryPin: 'QqM3mb' },
  ];
  for (let i = 0; i < invalidCombos.length; i += 1) {
    const combo = invalidCombos[i];
    const onlineInvalid = await onlineOrder(env, {
      skuId: 'dyn-mem-online',
      quantity: 1,
      contact: 'buyer-invalid@example.com',
      ...combo,
    });
    assertLegacyError(onlineInvalid, 403, 'INVALID_MEMBER_PROOF');
    assert.equal(onlineInvalid.json.error, '会员凭证无效或已过期');

    const manualInvalid = await manualOrder(env, {
      skuId: 'dyn-mem-manual',
      quantity: 1,
      requestId: `req-mem-invalid-${i}`,
      contact: 'manual-invalid@example.com',
      ...combo,
    });
    assertContractError(manualInvalid, 403, 'INVALID_MEMBER_PROOF');
    assert.equal(manualInvalid.json.error, '会员凭证无效或已过期');

    const previewInvalid = await previewCoupon(env, {
      code: 'MEM5',
      skuId: 'dyn-mem-manual',
      ...combo,
    });
    assertLegacyError(previewInvalid, 403, 'INVALID_MEMBER_PROOF');
    assert.equal(previewInvalid.json.error, '会员凭证无效或已过期');
  }
  assert.deepEqual(orderStateSnapshot(env), snapBeforeInvalid, '无效会员凭证不得产生任何写入');

  // 会员过期：邮箱凭证三处均拒绝
  const oEmailMemberBefore = dbRow(env, 'SELECT * FROM store_memberships WHERE order_id = ?', oEmailId);
  rawExec(
    env,
    "UPDATE store_memberships SET expires_at = '2020-01-01T00:00:00.000Z' WHERE order_id = ?",
    oEmailId
  );
  const snapExpiredEmail = orderStateSnapshot(env);
  const emailCreds = { memberContact: 'member@example.com', memberQueryPin: 'M3mb3r' };
  assertLegacyError(
    await onlineOrder(env, { skuId: 'dyn-mem-online', quantity: 1, contact: 'buyer-exp@example.com', ...emailCreds }),
    403,
    'INVALID_MEMBER_PROOF'
  );
  assertContractError(
    await manualOrder(env, {
      skuId: 'dyn-mem-manual',
      quantity: 1,
      requestId: 'req-mem-exp-email',
      contact: 'manual-exp@example.com',
      ...emailCreds,
    }),
    403,
    'INVALID_MEMBER_PROOF'
  );
  assertLegacyError(
    await previewCoupon(env, { code: 'MEM5', skuId: 'dyn-mem-manual', ...emailCreds }),
    403,
    'INVALID_MEMBER_PROOF'
  );
  assert.deepEqual(orderStateSnapshot(env), snapExpiredEmail, '过期会员拒绝时不得写入');
  rawExec(env, 'UPDATE store_memberships SET expires_at = ? WHERE order_id = ?', oEmailMemberBefore.expires_at, oEmailId);
  assert.deepEqual(dbRow(env, 'SELECT * FROM store_memberships WHERE order_id = ?', oEmailId), oEmailMemberBefore);

  // 会员过期：QQ 凭证三处均拒绝
  const oQqMemberBefore = dbRow(env, 'SELECT * FROM store_memberships WHERE order_id = ?', oQqId);
  rawExec(
    env,
    "UPDATE store_memberships SET expires_at = '2020-01-01T00:00:00.000Z' WHERE order_id = ?",
    oQqId
  );
  const snapExpiredQq = orderStateSnapshot(env);
  const qqCreds = { memberContact: 'qq 654321', memberQueryPin: 'QqM3mb' };
  assertLegacyError(
    await onlineOrder(env, { skuId: 'dyn-mem-online', quantity: 1, contact: 'buyer-exp-qq@example.com', ...qqCreds }),
    403,
    'INVALID_MEMBER_PROOF'
  );
  assertContractError(
    await manualOrder(env, {
      skuId: 'dyn-mem-manual',
      quantity: 1,
      requestId: 'req-mem-exp-qq',
      contact: 'manual-exp-qq@example.com',
      ...qqCreds,
    }),
    403,
    'INVALID_MEMBER_PROOF'
  );
  assertLegacyError(
    await previewCoupon(env, { code: 'MEM5', skuId: 'dyn-mem-manual', ...qqCreds }),
    403,
    'INVALID_MEMBER_PROOF'
  );
  assert.deepEqual(orderStateSnapshot(env), snapExpiredQq, '过期会员拒绝时不得写入');
  rawExec(env, 'UPDATE store_memberships SET expires_at = ? WHERE order_id = ?', oQqMemberBefore.expires_at, oQqId);
  assert.deepEqual(dbRow(env, 'SELECT * FROM store_memberships WHERE order_id = ?', oQqId), oQqMemberBefore);

  // 会员被撤销（active=0/revoked_at 非空）：QQ 凭证三处均拒绝
  rawExec(
    env,
    "UPDATE store_memberships SET active = 0, revoked_at = '2026-12-01T00:00:00.000Z', revoke_reason = 'test' WHERE order_id = ?",
    oQqId
  );
  const snapRevoked = orderStateSnapshot(env);
  assertLegacyError(
    await onlineOrder(env, { skuId: 'dyn-mem-online', quantity: 1, contact: 'buyer-rev-qq@example.com', ...qqCreds }),
    403,
    'INVALID_MEMBER_PROOF'
  );
  assertContractError(
    await manualOrder(env, {
      skuId: 'dyn-mem-manual',
      quantity: 1,
      requestId: 'req-mem-rev-qq',
      contact: 'manual-rev-qq@example.com',
      ...qqCreds,
    }),
    403,
    'INVALID_MEMBER_PROOF'
  );
  assertLegacyError(
    await previewCoupon(env, { code: 'MEM5', skuId: 'dyn-mem-manual', ...qqCreds }),
    403,
    'INVALID_MEMBER_PROOF'
  );
  assert.deepEqual(orderStateSnapshot(env), snapRevoked, '撤销会员拒绝时不得写入');
  rawExec(
    env,
    'UPDATE store_memberships SET active = ?, revoked_at = ?, revoke_reason = ? WHERE order_id = ?',
    oQqMemberBefore.active,
    oQqMemberBefore.revoked_at,
    oQqMemberBefore.revoke_reason,
    oQqId
  );
  assert.deepEqual(dbRow(env, 'SELECT * FROM store_memberships WHERE order_id = ?', oQqId), oQqMemberBefore);

  // 未支付订单：邮箱凭证三处均拒绝（即使会员行仍 active）
  const oEmailRowBefore = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', oEmailId);
  rawExec(env, "UPDATE store_orders SET status = 'PENDING' WHERE order_id = ?", oEmailId);
  const snapUnpaid = orderStateSnapshot(env);
  assertLegacyError(
    await onlineOrder(env, { skuId: 'dyn-mem-online', quantity: 1, contact: 'buyer-unpaid@example.com', ...emailCreds }),
    403,
    'INVALID_MEMBER_PROOF'
  );
  assertContractError(
    await manualOrder(env, {
      skuId: 'dyn-mem-manual',
      quantity: 1,
      requestId: 'req-mem-unpaid',
      contact: 'manual-unpaid@example.com',
      ...emailCreds,
    }),
    403,
    'INVALID_MEMBER_PROOF'
  );
  assertLegacyError(
    await previewCoupon(env, { code: 'MEM5', skuId: 'dyn-mem-manual', ...emailCreds }),
    403,
    'INVALID_MEMBER_PROOF'
  );
  assert.deepEqual(orderStateSnapshot(env), snapUnpaid, '未支付会员拒绝时不得写入');
  rawExec(env, "UPDATE store_orders SET status = 'PAID' WHERE order_id = ?", oEmailId);
  assert.deepEqual(dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', oEmailId), oEmailRowBefore);

  // 既有 memberProof 通道仍享会员价
  const proofOrder = await onlineOrder(env, {
    skuId: 'dyn-mem-online',
    quantity: 1,
    contact: 'buyer-proof@example.com',
    memberProof: `${oEmailId}.${oEmail.order.queryToken}`,
  });
  assert.equal(proofOrder.status, 200, proofOrder.text);
  assert.equal(proofOrder.json.ok, true);
  assert.equal(proofOrder.json.isStorePro, true);
  assert.equal(proofOrder.json.unitPrice, '80.00');
  assert.equal(proofOrder.json.amount, '80.00');
  const proofOrderId = proofOrder.json.orderNo;
  const proofRow = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', proofOrderId);
  assert.equal(proofRow.member_priced, 1);
  assert.equal(proofRow.member_proof_order_id, oEmailId);
  assert.equal(proofRow.unit_price_cents, 8000);
  assert.equal(proofRow.amount_cents, 8000);
  assert.equal(dbCount(env, 'store_order_access', 'order_id = ?', proofOrderId), 0);
  sensitiveTexts.push(proofOrder.text);

  const tokenSecrets = [
    oEmail.order.queryToken,
    oQq.order.queryToken,
    'M3mb3r',
    'QqM3mb',
    oEmailAccess.pin_salt,
    oEmailAccess.pin_hash,
    oQqAccess.pin_salt,
    oQqAccess.pin_hash,
    mmEmailAccess.pin_salt,
    mmEmailAccess.pin_hash,
    mmQqAccess.pin_salt,
    mmQqAccess.pin_hash,
  ];
  assertNoSecretsInTexts(sensitiveTexts, tokenSecrets);
});

/* -------------------------------------------------------------------------- */
/* 10. 管理端视图 / 搜索 / 旧表结构兼容                                         */
/* -------------------------------------------------------------------------- */

section('10. 管理端订单视图 hasQueryPin/buyerContact、控制台搜索别名与旧表结构兼容');

await test('人工单带密码后改写 row.contact：管理视图优先 access 原始联系人；控制台 q/search 命中 raw/norm', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-admin-v',
    name: '管理视图商品',
    priceCents: 1000,
    checkoutMode: 'manual',
    fulfillmentKind: 'manual_service',
  });
  const o1Res = await manualOrder(env, {
    skuId: 'dyn-admin-v',
    quantity: 1,
    requestId: 'req-admin-o1',
    contact: '  Access@Example.COM  ',
    queryPin: 'Adm1n',
  });
  assert.equal(o1Res.status, 200, o1Res.text);
  const o1Id = o1Res.json.orderId;
  rawExec(env, "UPDATE store_orders SET contact = 'row-different@example.com' WHERE order_id = ?", o1Id);

  const o2Res = await manualOrder(env, {
    skuId: 'dyn-admin-v',
    quantity: 1,
    requestId: 'req-admin-o2',
    contact: 'row-fallback@example.com',
  });
  assert.equal(o2Res.status, 200, o2Res.text);
  const o2Id = o2Res.json.orderId;

  // GET /api/admin/orders：契约裸对象无 ok
  const listRes = await adminOrders(env);
  assert.equal(listRes.status, 200, listRes.text);
  assert.equal(listRes.json.ok, undefined);
  assert.equal(listRes.json.orders.length, 2);
  const listById = new Map(listRes.json.orders.map((item) => [item.orderId, item]));
  const l1 = listById.get(o1Id);
  const l2 = listById.get(o2Id);
  assert.equal(l1.hasQueryPin, true);
  assert.equal(l1.buyerContact, 'Access@Example.COM');
  assert.equal(l1.contact, 'row-different@example.com');
  assert.equal(l2.hasQueryPin, false);
  assert.equal(l2.buyerContact, 'row-fallback@example.com');
  assert.equal(l2.contact, 'row-fallback@example.com');

  // 控制台列表
  const consoleList = await consoleOrders(env, { limit: 50 });
  assert.equal(consoleList.status, 200, consoleList.text);
  assert.equal(consoleList.json.ok, true);
  assert.equal(consoleList.json.orders.length, 2);
  const cById = new Map(consoleList.json.orders.map((item) => [item.orderId, item]));
  assert.equal(cById.get(o1Id).hasQueryPin, true);
  assert.equal(cById.get(o1Id).buyerContact, 'Access@Example.COM');
  assert.equal(cById.get(o1Id).contact, 'row-different@example.com');
  assert.equal(cById.get(o2Id).hasQueryPin, false);
  assert.equal(cById.get(o2Id).buyerContact, 'row-fallback@example.com');

  // 控制台搜索：search 与 q 别名均支持 access raw / norm / row.contact
  const searchCases = [
    [{ q: 'Access@Example.COM' }, [o1Id]],
    [{ search: 'access@example.com' }, [o1Id]],
    [{ search: 'email:access@example.com' }, [o1Id]],
    [{ q: 'email:access@example.com' }, [o1Id]],
    [{ q: 'row-different@example.com' }, [o1Id]],
    [{ search: 'row-fallback@example.com' }, [o2Id]],
    [{ q: 'access', search: 'row-fallback@example.com' }, [o2Id]],
  ];
  for (const [body, expectedIds] of searchCases) {
    const res = await consoleOrders(env, body);
    assert.equal(res.status, 200, `${JSON.stringify(body)} → ${res.text}`);
    assert.equal(res.json.ok, true);
    assert.deepEqual(
      res.json.orders.map((item) => item.orderId).sort(),
      expectedIds.slice().sort(),
      `搜索条件 ${JSON.stringify(body)} 命中不符`
    );
    assert.equal(res.json.total, expectedIds.length);
  }
  for (const badBody of [{ search: 123 }, { q: 123 }]) {
    const res = await consoleOrders(env, badBody);
    assertLegacyError(res, 400, 'INVALID_SEARCH');
    assert.equal(res.json.error, 'search 必须为字符串');
  }

  // 控制台订单详情
  const detail1 = await consoleDetail(env, o1Id);
  assert.equal(detail1.status, 200, detail1.text);
  assert.equal(detail1.json.ok, true);
  assert.equal(detail1.json.source, 'store');
  assert.equal(detail1.json.order.hasQueryPin, true);
  assert.equal(detail1.json.order.buyerContact, 'Access@Example.COM');
  assert.equal(detail1.json.order.contact, 'row-different@example.com');
  const detail2 = await consoleDetail(env, o2Id);
  assert.equal(detail2.status, 200, detail2.text);
  assert.equal(detail2.json.order.hasQueryPin, false);
  assert.equal(detail2.json.order.buyerContact, 'row-fallback@example.com');
});

await test('旧库（0001-0004 无 store_order_access）：下单/查单视图/控制台搜索详情均优雅降级', async () => {
  const envOld = makeEnv({ STORE_DB: new SqliteD1(MIGRATION_0004_BASE_SQL) });
  const created = await manualOrder(envOld, {
    skuId: 'chatgpt-plus',
    quantity: 1,
    requestId: 'req-old-schema-10',
    contact: 'old@example.com',
  });
  assert.equal(created.status, 200, created.text);
  const oldId = created.json.orderId;

  const listRes = await adminOrders(envOld);
  assert.equal(listRes.status, 200, listRes.text);
  assert.equal(listRes.json.ok, undefined);
  assert.equal(listRes.json.orders.length, 1);
  const item = listRes.json.orders[0];
  assert.equal(item.orderId, oldId);
  assert.equal(item.hasQueryPin, false);
  assert.equal(item.buyerContact, 'old@example.com');
  assert.equal(item.contact, 'old@example.com');

  const searchRes = await consoleOrders(envOld, { search: 'old@example.com' });
  assert.equal(searchRes.status, 200, searchRes.text);
  assert.equal(searchRes.json.ok, true);
  assert.equal(searchRes.json.orders.length, 1);
  assert.equal(searchRes.json.orders[0].orderId, oldId);
  assert.equal(searchRes.json.orders[0].hasQueryPin, false);
  assert.equal(searchRes.json.orders[0].buyerContact, 'old@example.com');

  const detailRes = await consoleDetail(envOld, oldId);
  assert.equal(detailRes.status, 200, detailRes.text);
  assert.equal(detailRes.json.ok, true);
  assert.equal(detailRes.json.order.hasQueryPin, false);
  assert.equal(detailRes.json.order.buyerContact, 'old@example.com');
});

/* -------------------------------------------------------------------------- */
/* 11. 管理员重置查单密码                                                       */
/* -------------------------------------------------------------------------- */

section('11. POST /api/admin/orders/reset-pin：鉴权/限流/CORS/校验/轮换/联系人限流清理');

await test('重置查单密码完整流程：旧密码失效、旧联系人查单失效、敏感信息不落响应与审计', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-reset',
    name: '重置查单密码商品',
    priceCents: 1000,
    checkoutMode: 'manual',
    fulfillmentKind: 'manual_service',
  });

  const o1Res = await manualOrder(env, {
    skuId: 'dyn-reset',
    quantity: 1,
    requestId: 'req-reset-o1',
    contact: 'OldBuyer@Example.com',
    queryPin: 'Old1',
  });
  assert.equal(o1Res.status, 200, o1Res.text);
  const o1Id = o1Res.json.orderId;
  const oldAccess = dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', o1Id);
  assert.ok(oldAccess);
  assert.equal(await verifyQueryPin('Old1', oldAccess.pin_salt, oldAccess.pin_hash), true);
  rawExec(env, "UPDATE store_orders SET contact = 'row-other@example.com' WHERE order_id = ?", o1Id);

  const oBadRes = await manualOrder(env, {
    skuId: 'dyn-reset',
    quantity: 1,
    requestId: 'req-reset-obad',
    contact: 'not-an-email',
  });
  assert.equal(oBadRes.status, 200, oBadRes.text);
  const oBadId = oBadRes.json.orderId;

  const oFbRes = await manualOrder(env, {
    skuId: 'dyn-reset',
    quantity: 1,
    requestId: 'req-reset-ofb',
    contact: 'not-an-email',
  });
  assert.equal(oFbRes.status, 200, oFbRes.text);
  const oFbId = oFbRes.json.orderId;

  const oRowRes = await manualOrder(env, {
    skuId: 'dyn-reset',
    quantity: 1,
    requestId: 'req-reset-orow',
    contact: 'RowOnly@Example.com',
  });
  assert.equal(oRowRes.status, 200, oRowRes.text);
  const oRowId = oRowRes.json.orderId;

  assert.equal(dbCount(env, 'store_order_access'), 1);
  const resetTexts = [];

  // 方法校验先于鉴权（允许来源 GET → 405 旧封装）
  const getRes = await call(env, 'GET', '/api/admin/orders/reset-pin', { origin: ALLOWED_ORIGIN });
  assertLegacyError(getRes, 405, 'METHOD_NOT_ALLOWED');
  assert.equal(getRes.json.error, '该接口仅支持 POST JSON');

  const dbSnapBeforeAuth = orderDbSnapshot(env);

  // 缺失/错误管理员令牌、恶意来源与管理员鉴权限流
  const missingAuth = await resetPin(
    env,
    { orderId: o1Id, newPin: 'Boot9' },
    { ip: '203.0.113.60', headers: { Authorization: '' } }
  );
  assertLegacyError(missingAuth, 401, 'UNAUTHORIZED');
  assert.equal(missingAuth.json.error, '管理员令牌无效或缺失');

  const wrongToken = await resetPin(
    env,
    { orderId: o1Id, newPin: 'Boot9' },
    { token: 'wrong-token', ip: '203.0.113.61' }
  );
  assertLegacyError(wrongToken, 401, 'UNAUTHORIZED');
  assert.equal(wrongToken.json.error, '管理员令牌无效或缺失');

  const authKeysBeforeEvil = kvKeys(env, 'auth_fail:');
  const evilOriginRes = await resetPin(
    env,
    { orderId: o1Id, newPin: 'Boot9' },
    { ip: '203.0.113.62', origin: EVIL_ORIGIN }
  );
  assertLegacyError(evilOriginRes, 403, 'CORS_FORBIDDEN');
  assert.equal(evilOriginRes.json.error, '不允许的跨域来源');
  assert.deepEqual(kvKeys(env, 'auth_fail:'), authKeysBeforeEvil, 'CORS 拒绝应在鉴权前，不记 auth_fail');
  assert.deepEqual(orderDbSnapshot(env), dbSnapBeforeAuth);

  const limitIp = '203.0.113.63';
  for (let i = 0; i < 5; i += 1) {
    const badAttempt = await resetPin(
      env,
      { orderId: o1Id, newPin: 'Boot9' },
      { token: 'wrong-token', ip: limitIp }
    );
    assertLegacyError(badAttempt, 401, 'UNAUTHORIZED');
  }
  const limitIpAuthKey = getAuthFailKey(await hashClientIp(limitIp));
  assert.equal(await env.STORE_KV.get(limitIpAuthKey), '5');
  const lockedReset = await resetPin(
    env,
    { orderId: o1Id, newPin: 'Boot9' },
    { ip: limitIp }
  );
  assertLegacyError(lockedReset, 429, 'TOO_MANY_ATTEMPTS');
  assert.equal(lockedReset.json.error, '尝试次数过多，请 15 分钟后再试');
  assert.equal(lockedReset.headers.get('retry-after'), '900');
  assert.deepEqual(orderDbSnapshot(env), dbSnapBeforeAuth);
  assert.equal(kvKeys(env, 'lookup_fail:').length, 0);

  const validIp = '203.0.113.80';

  // 不存在的订单优先 404
  const missingOrder = await resetPin(
    env,
    { orderId: 'NONEXISTENT_ORDER_1', newPin: 'bad!' },
    { ip: validIp }
  );
  assertLegacyError(missingOrder, 404, 'ORDER_NOT_FOUND');
  assert.equal(missingOrder.json.error, '订单不存在');

  // 非法 newPin 矩阵
  const badPins = [undefined, null, '', '123', '1234567', 'bad!', 'Ab 12', '中文12', 123456, [], {}, true];
  for (const pin of badPins) {
    const body = pin === undefined ? { orderId: o1Id } : { orderId: o1Id, newPin: pin };
    const res = await resetPin(env, body, { ip: validIp });
    assertLegacyError(res, 400, 'INVALID_QUERY_PIN');
    assert.equal(res.json.error, '查单密码必须为 4–6 位数字或字母');
  }
  assert.deepEqual(orderDbSnapshot(env), dbSnapBeforeAuth, '非法 newPin 不得产生写入');
  assert.deepEqual(dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', o1Id), oldAccess);

  // 指定非法 contact
  for (const contact of ['not-an-email', 123, '  ']) {
    const res = await resetPin(
      env,
      { orderId: o1Id, newPin: 'Boot9', contact },
      { ip: validIp }
    );
    assertLegacyError(res, 400, 'INVALID_BUYER_CONTACT');
    assert.equal(res.json.error, '请填写有效的邮箱地址或 QQ 号');
  }
  assert.deepEqual(orderDbSnapshot(env), dbSnapBeforeAuth);
  assert.deepEqual(dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', o1Id), oldAccess);

  // 无 access 记录且 row.contact 非法 → 400，不插入/不记事件
  const badNoContact = await resetPin(
    env,
    { orderId: oBadId, newPin: 'Boot9' },
    { ip: validIp }
  );
  assertLegacyError(badNoContact, 400, 'INVALID_BUYER_CONTACT');
  assert.equal(badNoContact.json.error, '请填写有效的邮箱地址或 QQ 号');

  // 显式传入非法 contact 覆盖 row 中的联系人 → 400
  const badFallback = await resetPin(
    env,
    { orderId: oFbId, newPin: 'New4', contact: 'bad@' },
    { ip: validIp }
  );
  assertLegacyError(badFallback, 400, 'INVALID_BUYER_CONTACT');
  assert.equal(badFallback.json.error, '请填写有效的邮箱地址或 QQ 号');
  assert.deepEqual(orderDbSnapshot(env), dbSnapBeforeAuth);

  // 预先构造联系人维度查单限流（oldbuyer@example.com 已 5 次失败），验证重置会清理该计数
  const limiterIps = ['203.0.113.91', '203.0.113.92', '203.0.113.93', '203.0.113.94', '203.0.113.95'];
  for (const ip of limiterIps) {
    const failRes = await accountLookup(env, { contact: 'oldbuyer@example.com', queryPin: 'Bad9' }, { ip });
    assertLegacyError(failRes, 404, 'ACCOUNT_ORDERS_NOT_FOUND');
  }
  const oldContactFailKey = await lookupFailContactKey('email:oldbuyer@example.com');
  assert.equal(await env.STORE_KV.get(oldContactFailKey), '5');
  const limiterIpKeys = [];
  for (const ip of limiterIps) {
    const key = await lookupFailIpKey(ip);
    limiterIpKeys.push(key);
    assert.equal(await env.STORE_KV.get(key), '1');
  }
  const kvAfterLimiter = kvSnapshot(env, 'lookup_fail:');
  const blockedBeforeReset = await accountLookup(
    env,
    { contact: 'oldbuyer@example.com', queryPin: 'Old1' },
    { ip: '203.0.113.96' }
  );
  assertLegacyError(blockedBeforeReset, 429, 'TOO_MANY_ATTEMPTS');
  assert.equal(blockedBeforeReset.headers.get('retry-after'), '900');
  assert.equal(await env.STORE_KV.get(await lookupFailIpKey('203.0.113.96')), null);
  assert.deepEqual(kvSnapshot(env, 'lookup_fail:'), kvAfterLimiter);

  // 第一次重置：不传 contact → 沿用既有 access raw（OldBuyer@Example.com），轮换盐/哈希，保留 created_at
  const reset1 = await resetPin(env, { orderId: o1Id, newPin: 'New9' }, { ip: validIp });
  assert.equal(reset1.status, 200, reset1.text);
  assert.equal(reset1.json.ok, true);
  assert.deepEqual(Object.keys(reset1.json).sort(), ['contact', 'ok', 'orderId', 'updatedAt']);
  assert.equal(reset1.json.orderId, o1Id);
  assert.equal(reset1.json.contact, 'OldBuyer@Example.com');
  const reset1At = reset1.json.updatedAt;
  assert.equal(typeof reset1At, 'string');
  assert.equal(Number.isFinite(Date.parse(reset1At)), true);
  resetTexts.push(reset1.text);

  const newAccess1 = dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', o1Id);
  assert.equal(newAccess1.buyer_contact_norm, 'email:oldbuyer@example.com');
  assert.equal(newAccess1.buyer_contact_raw, 'OldBuyer@Example.com');
  assert.match(newAccess1.pin_salt, /^[0-9a-f]{32}$/);
  assert.match(newAccess1.pin_hash, /^[0-9a-f]{64}$/);
  assert.notEqual(newAccess1.pin_salt, oldAccess.pin_salt);
  assert.notEqual(newAccess1.pin_hash, oldAccess.pin_hash);
  assert.equal(await verifyQueryPin('New9', newAccess1.pin_salt, newAccess1.pin_hash), true);
  assert.equal(await verifyQueryPin('Old1', newAccess1.pin_salt, newAccess1.pin_hash), false);
  assert.equal(newAccess1.created_at, oldAccess.created_at, '重置应保留原 created_at');
  assert.equal(newAccess1.updated_at, reset1At);

  assert.equal(await env.STORE_KV.get(oldContactFailKey), null, '重置应清除该联系人的查单失败计数');
  assert.deepEqual(kvKeys(env, 'lookup_fail:'), limiterIpKeys.slice().sort());
  for (const key of limiterIpKeys) assert.equal(await env.STORE_KV.get(key), '1');

  const o1EventsAfter1 = dbRows(env, 'SELECT * FROM store_order_events WHERE order_id = ? ORDER BY id', o1Id);
  assert.equal(o1EventsAfter1.length, 2);
  const resetEvent1 = o1EventsAfter1.find((event) => event.action === 'reset_query_pin');
  assert.ok(resetEvent1);
  assert.equal(resetEvent1.note, '管理员重置订单查单密码');
  assert.equal(resetEvent1.actor, 'admin');
  assert.equal(resetEvent1.detail_json, '{"hasQueryPin":true}');
  assert.equal(resetEvent1.created_at, reset1At);

  // 旧密码查单失败（并重新累计：ip .97 = 1、旧联系人 = 1）
  const oldPinLookup = await accountLookup(
    env,
    { contact: 'oldbuyer@example.com', queryPin: 'Old1' },
    { ip: '203.0.113.97' }
  );
  assertLegacyError(oldPinLookup, 404, 'ACCOUNT_ORDERS_NOT_FOUND');

  // 新密码查单成功（证明联系人计数已清理），返回原订单
  const newPinLookup = await accountLookup(
    env,
    { contact: 'oldbuyer@example.com', queryPin: 'New9' },
    { ip: '203.0.113.98' }
  );
  assert.equal(newPinLookup.status, 200, newPinLookup.text);
  resetTexts.push(newPinLookup.text);
  assert.equal(newPinLookup.json.contact, 'OldBuyer@Example.com');
  assert.deepEqual(newPinLookup.json.membership, { active: false, expiresAt: null });
  assert.equal(newPinLookup.json.orders.length, 1);
  assert.equal(newPinLookup.json.orders[0].orderId, o1Id);
  const expectedKeysAfterNewLookup = [
    ...limiterIpKeys,
    await lookupFailIpKey('203.0.113.97'),
  ].sort();
  assert.deepEqual(kvKeys(env, 'lookup_fail:'), expectedKeysAfterNewLookup);

  // 第二次重置：同时更换联系人与密码
  const reset2 = await resetPin(
    env,
    { orderId: o1Id, newPin: 'Chg7', contact: '  NewBuyer@Example.COM  ' },
    { ip: validIp }
  );
  assert.equal(reset2.status, 200, reset2.text);
  assert.equal(reset2.json.ok, true);
  assert.deepEqual(Object.keys(reset2.json).sort(), ['contact', 'ok', 'orderId', 'updatedAt']);
  assert.equal(reset2.json.contact, 'NewBuyer@Example.COM');
  const reset2At = reset2.json.updatedAt;
  assert.equal(Number.isFinite(Date.parse(reset2At)), true);
  resetTexts.push(reset2.text);

  const newAccess2 = dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', o1Id);
  assert.equal(newAccess2.buyer_contact_norm, 'email:newbuyer@example.com');
  assert.equal(newAccess2.buyer_contact_raw, 'NewBuyer@Example.COM');
  assert.match(newAccess2.pin_salt, /^[0-9a-f]{32}$/);
  assert.match(newAccess2.pin_hash, /^[0-9a-f]{64}$/);
  assert.notEqual(newAccess2.pin_salt, newAccess1.pin_salt);
  assert.notEqual(newAccess2.pin_hash, newAccess1.pin_hash);
  assert.equal(await verifyQueryPin('Chg7', newAccess2.pin_salt, newAccess2.pin_hash), true);
  assert.equal(await verifyQueryPin('New9', newAccess2.pin_salt, newAccess2.pin_hash), false);
  assert.equal(newAccess2.created_at, oldAccess.created_at);
  assert.equal(newAccess2.updated_at, reset2At);
  assert.equal(
    dbCount(env, 'store_order_events', "order_id = ? AND action = 'reset_query_pin'", o1Id),
    2
  );
  assert.deepEqual(kvKeys(env, 'lookup_fail:'), expectedKeysAfterNewLookup);

  // 旧联系人 + 新密码查单失败
  const oldContactLookup = await accountLookup(
    env,
    { contact: 'oldbuyer@example.com', queryPin: 'New9' },
    { ip: '203.0.113.101' }
  );
  assertLegacyError(oldContactLookup, 404, 'ACCOUNT_ORDERS_NOT_FOUND');

  // 新联系人 + 新密码查单成功
  const newContactLookup = await accountLookup(
    env,
    { contact: 'newbuyer@example.com', queryPin: 'Chg7' },
    { ip: '203.0.113.102' }
  );
  assert.equal(newContactLookup.status, 200, newContactLookup.text);
  resetTexts.push(newContactLookup.text);
  assert.equal(newContactLookup.json.contact, 'NewBuyer@Example.COM');
  assert.equal(newContactLookup.json.orders.length, 1);
  assert.equal(newContactLookup.json.orders[0].orderId, o1Id);

  // 无 access 但有合法 row.contact 的订单（RowOnly）：重置直接落新 access
  const resetRow = await resetPin(env, { orderId: oRowId, newPin: 'Row1' }, { ip: validIp });
  assert.equal(resetRow.status, 200, resetRow.text);
  assert.equal(resetRow.json.ok, true);
  assert.equal(resetRow.json.contact, 'RowOnly@Example.com');
  const resetRowAt = resetRow.json.updatedAt;
  resetTexts.push(resetRow.text);
  const rowAccess = dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', oRowId);
  assert.ok(rowAccess);
  assert.equal(rowAccess.buyer_contact_norm, 'email:rowonly@example.com');
  assert.equal(rowAccess.buyer_contact_raw, 'RowOnly@Example.com');
  assert.match(rowAccess.pin_salt, /^[0-9a-f]{32}$/);
  assert.match(rowAccess.pin_hash, /^[0-9a-f]{64}$/);
  assert.equal(await verifyQueryPin('Row1', rowAccess.pin_salt, rowAccess.pin_hash), true);
  assert.equal(rowAccess.created_at, resetRowAt);
  assert.equal(rowAccess.updated_at, resetRowAt);
  assert.equal(
    dbCount(env, 'store_order_events', "order_id = ? AND action = 'reset_query_pin'", oRowId),
    1
  );
  const rowDetail = dbRow(
    env,
    "SELECT * FROM store_order_events WHERE order_id = ? AND action = 'reset_query_pin'",
    oRowId
  );
  assert.equal(rowDetail.detail_json, '{"hasQueryPin":true}');
  const rowLookup = await accountLookup(
    env,
    { contact: 'rowonly@example.com', queryPin: 'Row1' },
    { ip: '203.0.113.103' }
  );
  assert.equal(rowLookup.status, 200, rowLookup.text);
  resetTexts.push(rowLookup.text);
  assert.equal(rowLookup.json.orders.length, 1);
  assert.equal(rowLookup.json.orders[0].orderId, oRowId);

  // 无 access 且 row.contact 非法（oBad 已 400 验证）；显式传合法 contact 的订单（oFallback）
  const resetFallback = await resetPin(
    env,
    { orderId: oFbId, newPin: 'New4', contact: '  Fallback@Example.COM  ' },
    { ip: validIp }
  );
  assert.equal(resetFallback.status, 200, resetFallback.text);
  assert.equal(resetFallback.json.ok, true);
  assert.equal(resetFallback.json.contact, 'Fallback@Example.COM');
  const resetFbAt = resetFallback.json.updatedAt;
  resetTexts.push(resetFallback.text);
  const fbAccess = dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', oFbId);
  assert.ok(fbAccess);
  assert.equal(fbAccess.buyer_contact_norm, 'email:fallback@example.com');
  assert.equal(fbAccess.buyer_contact_raw, 'Fallback@Example.COM');
  assert.equal(await verifyQueryPin('New4', fbAccess.pin_salt, fbAccess.pin_hash), true);
  assert.equal(fbAccess.created_at, resetFbAt);
  assert.equal(fbAccess.updated_at, resetFbAt);
  assert.equal(
    dbCount(env, 'store_order_events', "order_id = ? AND action = 'reset_query_pin'", oFbId),
    1
  );
  const fbLookup = await accountLookup(
    env,
    { contact: 'fallback@example.com', queryPin: 'New4' },
    { ip: '203.0.113.104' }
  );
  assert.equal(fbLookup.status, 200, fbLookup.text);
  resetTexts.push(fbLookup.text);
  assert.equal(fbLookup.json.orders.length, 1);
  assert.equal(fbLookup.json.orders[0].orderId, oFbId);

  // oBad 始终没有 access，也只有一个 create_manual 事件
  assert.equal(dbRow(env, 'SELECT * FROM store_order_access WHERE order_id = ?', oBadId), null);
  assert.equal(dbCount(env, 'store_order_events', 'order_id = ?', oBadId), 1);
  assert.equal(dbCount(env, 'store_order_events', "order_id = ? AND action = 'reset_query_pin'", oBadId), 0);
  assert.equal(dbCount(env, 'store_order_access'), 3);

  // 控制台详情与搜索反映最终联系人/密码状态；审计/响应均不含明文密码、盐或哈希
  const finalDetail = await consoleDetail(env, o1Id);
  assert.equal(finalDetail.status, 200, finalDetail.text);
  assert.equal(finalDetail.json.order.buyerContact, 'NewBuyer@Example.COM');
  assert.equal(finalDetail.json.order.hasQueryPin, true);
  assert.equal(finalDetail.json.order.contact, 'row-other@example.com');
  assert.equal(
    finalDetail.json.events.filter((event) => event.action === 'reset_query_pin').length,
    2
  );
  const finalSearch = await consoleOrders(env, { search: 'newbuyer@example.com' });
  assert.equal(finalSearch.status, 200, finalSearch.text);
  assert.deepEqual(finalSearch.json.orders.map((item) => item.orderId), [o1Id]);

  const eventRows = dbRows(env, 'SELECT * FROM store_order_events ORDER BY id');
  for (const event of eventRows) {
    if (event.action === 'reset_query_pin') {
      assert.equal(event.detail_json, '{"hasQueryPin":true}');
    }
  }
  const secrets = [
    'Old1',
    'New9',
    'Chg7',
    'Row1',
    'New4',
    'Boot9',
    'Bad9',
    oldAccess.pin_salt,
    oldAccess.pin_hash,
    newAccess1.pin_salt,
    newAccess1.pin_hash,
    newAccess2.pin_salt,
    newAccess2.pin_hash,
    rowAccess.pin_salt,
    rowAccess.pin_hash,
    fbAccess.pin_salt,
    fbAccess.pin_hash,
  ];
  assertNoSecretsInTexts(
    [...resetTexts, finalDetail.text, finalSearch.text, JSON.stringify(eventRows)],
    secrets
  );
  for (const json of [reset1.json, reset2.json, resetRow.json, resetFallback.json]) {
    for (const key of ['newPin', 'queryPin', 'pinSalt', 'pinHash', 'pin_salt', 'pin_hash']) {
      assert.equal(Object.hasOwn(json, key), false, `重置响应不应包含字段 ${key}`);
    }
  }
});

/* -------------------------------------------------------------------------- */
/* 12. /store/terms 条款与设置                                                  */
/* -------------------------------------------------------------------------- */

section('12. GET /api/store/terms 与设置更新：默认条款、局部更新、转义/截断、原子校验、CORS');

await test('默认条款与设置读取；公开条款接口只读、同源保护与无 Origin 可访问', async () => {
  const env = makeEnv();
  const terms = await publicTerms(env);
  assert.equal(terms.status, 200, terms.text);
  assert.equal(terms.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
  assert.equal(terms.json.ok, true);
  assert.deepEqual(Object.keys(terms.json).sort(), [
    'afterSaleNotice',
    'contactWechat',
    'memberQuotaPolicy',
    'ok',
    'termsContent',
    'termsTitle',
    'updatedAt',
  ]);
  assert.equal(terms.json.termsTitle, DEFAULT_TERMS_TITLE);
  assert.equal(terms.json.termsContent, DEFAULT_TERMS_CONTENT);
  assert.equal(terms.json.afterSaleNotice, EXPECTED_AFTER_SALE_NOTICE);
  assert.equal(terms.json.contactWechat, DEFAULT_SETTINGS.contactWechat);
  assert.equal(Number.isFinite(Date.parse(terms.json.updatedAt)), true);

  const catalog = await call(env, 'GET', '/api/store/catalog', { origin: ALLOWED_ORIGIN });
  assert.equal(catalog.status, 200, catalog.text);
  assert.deepEqual(pickCoreSettings(catalog.json.settings), DEFAULT_SETTINGS);

  const adminGet = await adminCall(env, '/api/admin/settings/get', {});
  assert.equal(adminGet.status, 200, adminGet.text);
  assert.equal(adminGet.json.ok, true);
  assert.deepEqual(pickCoreSettings(adminGet.json.settings), DEFAULT_SETTINGS);

  const rows = dbRows(env, 'SELECT key, value_json, updated_at FROM store_settings ORDER BY key');
  assert.deepEqual(rows.map((row) => row.key), DB_SETTING_KEYS);
  const dbMap = new Map(rows.map((row) => [row.key, JSON.parse(row.value_json)]));
  assert.deepEqual(dbMap.get(DB_SETTING_KEY_MAP.promoBanner), DEFAULT_SETTINGS.promoBanner);
  assert.equal(dbMap.get(DB_SETTING_KEY_MAP.contactWechat), DEFAULT_SETTINGS.contactWechat);
  assert.equal(dbMap.get(DB_SETTING_KEY_MAP.afterSaleNotice), DEFAULT_SETTINGS.afterSaleNotice);
  assert.equal(dbMap.get(DB_SETTING_KEY_MAP.showSoldCount), DEFAULT_SETTINGS.showSoldCount);
  assert.equal(dbMap.get(DB_SETTING_KEY_MAP.showLowStockBadge), DEFAULT_SETTINGS.showLowStockBadge);
  assert.equal(dbMap.get(DB_SETTING_KEY_MAP.termsTitle), DEFAULT_TERMS_TITLE);
  assert.equal(dbMap.get(DB_SETTING_KEY_MAP.termsContent), DEFAULT_TERMS_CONTENT);

  const postTerms = await call(env, 'POST', '/api/store/terms', { origin: ALLOWED_ORIGIN, body: {} });
  assertLegacyError(postTerms, 405, 'METHOD_NOT_ALLOWED');
  assert.equal(postTerms.json.error, '该接口仅支持 GET');

  const evilTerms = await call(env, 'GET', '/api/store/terms', { origin: EVIL_ORIGIN });
  assertLegacyError(evilTerms, 403, 'CORS_FORBIDDEN');
  assert.equal(evilTerms.json.error, '不允许的跨域来源');
  assert.equal(evilTerms.text.includes('termsContent'), false);
  assert.equal(evilTerms.text.includes(DEFAULT_TERMS_TITLE), false);
  assert.equal(evilTerms.headers.get('access-control-allow-origin'), null);

  const noOrigin = await call(env, 'GET', '/api/store/terms');
  assert.equal(noOrigin.status, 200, noOrigin.text);
  assert.equal(noOrigin.json.ok, true);
  assert.equal(noOrigin.json.termsTitle, DEFAULT_TERMS_TITLE);
});

await test('设置局部更新条款：去控制字符保留换行、嵌套 settings、长度截断与 DB/公开接口同步', async () => {
  const env = makeEnv();
  const firstPublic = await publicTerms(env);
  assert.equal(firstPublic.status, 200, firstPublic.text);

  // 顶层局部更新：只改 termsTitle / termsContent，清理控制字符（保留 \n），其他设置不动
  const dirtyContent = '第一段：会员权益说明\u0000\n第二段：售后保障\u0007\n第三段：查单方式\u001f';
  const cleanContent = '第一段：会员权益说明\n第二段：售后保障\n第三段：查单方式';
  const update1 = await adminCall(env, '/api/admin/settings/update', {
    termsTitle: '  新条款标题  ',
    termsContent: dirtyContent,
  });
  assert.equal(update1.status, 200, update1.text);
  assert.equal(update1.json.ok, true);
  assert.deepEqual(Object.keys(update1.json.settings).sort(), SETTINGS_KEYS);
  assert.equal(update1.json.settings.termsTitle, '新条款标题');
  assert.equal(update1.json.settings.termsContent, cleanContent);
  assert.equal(update1.json.settings.termsContent.includes('\n'), true);
  assert.equal(update1.json.settings.contactWechat, DEFAULT_SETTINGS.contactWechat);
  assert.equal(update1.json.settings.afterSaleNotice, DEFAULT_SETTINGS.afterSaleNotice);
  assert.deepEqual(update1.json.settings.promoBanner, DEFAULT_SETTINGS.promoBanner);
  assert.equal(update1.json.settings.showSoldCount, DEFAULT_SETTINGS.showSoldCount);
  assert.equal(update1.json.settings.showLowStockBadge, DEFAULT_SETTINGS.showLowStockBadge);

  const settingsRows = () => dbRows(env, 'SELECT key, value_json, updated_at FROM store_settings ORDER BY key');
  const readDbSettings = () => {
    const map = new Map();
    for (const row of settingsRows()) map.set(row.key, JSON.parse(row.value_json));
    return map;
  };
  const rowsAfter1 = settingsRows();
  assert.equal(new Set(rowsAfter1.map((row) => row.updated_at)).size, 1, '一次更新应统一 updated_at');
  const dbAfter1 = readDbSettings();
  assert.equal(dbAfter1.get('terms_title'), '新条款标题');
  assert.equal(dbAfter1.get('terms_content'), cleanContent);
  assert.equal(dbAfter1.get('contact_wechat'), DEFAULT_SETTINGS.contactWechat);
  assert.equal(dbAfter1.get('after_sale_notice'), DEFAULT_SETTINGS.afterSaleNotice);
  assert.equal(dbAfter1.get('show_sold_count'), DEFAULT_SETTINGS.showSoldCount);
  assert.equal(dbAfter1.get('show_low_stock_badge'), DEFAULT_SETTINGS.showLowStockBadge);
  assert.deepEqual(dbAfter1.get('promo_banner'), DEFAULT_SETTINGS.promoBanner);

  const publicAfter1 = await publicTerms(env);
  assert.equal(publicAfter1.status, 200, publicAfter1.text);
  assert.equal(publicAfter1.json.termsTitle, '新条款标题');
  assert.equal(publicAfter1.json.termsContent, cleanContent);
  assert.equal(publicAfter1.json.afterSaleNotice, DEFAULT_SETTINGS.afterSaleNotice);
  assert.equal(publicAfter1.json.contactWechat, DEFAULT_SETTINGS.contactWechat);
  assert.equal(publicAfter1.json.updatedAt, rowsAfter1[0].updated_at);
  const catalogAfter1 = await call(env, 'GET', '/api/store/catalog', { origin: ALLOWED_ORIGIN });
  assert.equal(catalogAfter1.json.settings.termsTitle, '新条款标题');
  assert.equal(catalogAfter1.json.settings.termsContent, cleanContent);
  const adminAfter1 = await adminCall(env, '/api/admin/settings/get', {});
  assert.deepEqual(adminAfter1.json.settings, update1.json.settings);

  // 嵌套 { settings: {...} } 局部更新
  const update2 = await adminCall(env, '/api/admin/settings/update', {
    settings: { termsTitle: '嵌套标题' },
  });
  assert.equal(update2.status, 200, update2.text);
  assert.equal(update2.json.ok, true);
  assert.equal(update2.json.settings.termsTitle, '嵌套标题');
  assert.equal(update2.json.settings.termsContent, cleanContent, '嵌套局部更新应保留其他字段');
  assert.equal(update2.json.settings.contactWechat, DEFAULT_SETTINGS.contactWechat);
  const dbAfter2 = readDbSettings();
  assert.equal(dbAfter2.get('terms_title'), '嵌套标题');
  assert.equal(dbAfter2.get('terms_content'), cleanContent);
  const rowsAfter2 = settingsRows();
  assert.equal(new Set(rowsAfter2.map((row) => row.updated_at)).size, 1);
  const publicAfter2 = await publicTerms(env);
  assert.equal(publicAfter2.json.termsTitle, '嵌套标题');
  assert.equal(publicAfter2.json.termsContent, cleanContent);
  assert.equal(publicAfter2.json.updatedAt, rowsAfter2[0].updated_at);

  // 长度截断：标题 120 字符、正文 12000 字符（保留换行）
  const longTitle = '标'.repeat(130);
  const longContentRaw = '行甲\n行乙'.repeat(3000);
  const expectedLongContent = longContentRaw.trim().slice(0, 12000).trimEnd();
  assert.equal(expectedLongContent.length, 12000);
  assert.ok(expectedLongContent.startsWith('行甲\n行乙'));
  assert.ok(expectedLongContent.includes('\n'));
  const update3 = await adminCall(env, '/api/admin/settings/update', {
    termsTitle: longTitle,
    termsContent: longContentRaw,
  });
  assert.equal(update3.status, 200, update3.text);
  assert.equal(update3.json.ok, true);
  assert.equal(update3.json.settings.termsTitle, '标'.repeat(120));
  assert.equal(update3.json.settings.termsTitle.length, 120);
  assert.equal(update3.json.settings.termsContent, expectedLongContent);
  assert.equal(update3.json.settings.termsContent.length, 12000);
  const dbAfter3 = readDbSettings();
  assert.equal(dbAfter3.get('terms_title'), '标'.repeat(120));
  assert.equal(dbAfter3.get('terms_content'), expectedLongContent);
  const rowsAfter3 = settingsRows();
  const publicAfter3 = await publicTerms(env);
  assert.equal(publicAfter3.status, 200, publicAfter3.text);
  assert.equal(publicAfter3.json.termsTitle, '标'.repeat(120));
  assert.equal(publicAfter3.json.termsContent, expectedLongContent);
  assert.equal(publicAfter3.json.updatedAt, rowsAfter3[0].updated_at);
  const catalogAfter3 = await call(env, 'GET', '/api/store/catalog', { origin: ALLOWED_ORIGIN });
  assert.equal(catalogAfter3.json.settings.termsTitle, '标'.repeat(120));
  assert.equal(catalogAfter3.json.settings.termsContent, expectedLongContent);
});

await test('条款设置非法输入 400 且整批原子不落库；contactWechat 等字段同步校验', async () => {
  const env = makeEnv();
  await adminCall(env, '/api/admin/settings/update', { termsTitle: '基准标题', termsContent: '基准正文' });
  const dbSettingsSnap = () => dbRows(env, 'SELECT key, value_json, updated_at FROM store_settings ORDER BY key');
  const beforeDb = dbSettingsSnap();
  const beforePublic = await publicTerms(env);
  assert.equal(beforePublic.status, 200, beforePublic.text);

  const invalidCases = [
    { body: { termsTitle: 123 }, code: 'INVALID_TERMS_TITLE', message: 'termsTitle 必须为字符串' },
    { body: { termsTitle: null }, code: 'INVALID_TERMS_TITLE', message: 'termsTitle 必须为字符串' },
    { body: { settings: { termsTitle: 123 } }, code: 'INVALID_TERMS_TITLE', message: 'termsTitle 必须为字符串' },
    { body: { termsContent: 123 }, code: 'INVALID_TERMS_CONTENT', message: 'termsContent 必须为字符串' },
    { body: { termsContent: null }, code: 'INVALID_TERMS_CONTENT', message: 'termsContent 必须为字符串' },
    { body: { settings: { termsContent: null } }, code: 'INVALID_TERMS_CONTENT', message: 'termsContent 必须为字符串' },
    {
      body: { contactWechat: 'should-not-write', termsTitle: 123 },
      code: 'INVALID_TERMS_TITLE',
      message: 'termsTitle 必须为字符串',
    },
    {
      body: { contactWechat: 'should-not-write', termsContent: 123 },
      code: 'INVALID_TERMS_CONTENT',
      message: 'termsContent 必须为字符串',
    },
  ];
  for (const item of invalidCases) {
    const res = await adminCall(env, '/api/admin/settings/update', item.body);
    assertLegacyError(res, 400, item.code);
    assert.equal(res.json.error, item.message);
    assert.deepEqual(dbSettingsSnap(), beforeDb, `非法设置更新不得落库：${JSON.stringify(item.body)}`);
    const pub = await publicTerms(env);
    assert.equal(pub.text, beforePublic.text, '非法设置更新不得影响公开条款');
    assert.equal(JSON.parse(pub.text).termsTitle, '基准标题');
    assert.equal(JSON.parse(pub.text).termsContent, '基准正文');
    const wechatRow = dbRow(env, "SELECT value_json FROM store_settings WHERE key = 'contact_wechat'");
    assert.notEqual(JSON.parse(wechatRow.value_json), 'should-not-write');
  }
});

/* -------------------------------------------------------------------------- */
/* 汇总                                                                        */
/* -------------------------------------------------------------------------- */

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) {
  for (const item of failures) {
    console.error(`\n[FAILED] ${item.name}\n${item.error && item.error.stack ? item.error.stack : item.error}`);
  }
  process.exit(1);
}
