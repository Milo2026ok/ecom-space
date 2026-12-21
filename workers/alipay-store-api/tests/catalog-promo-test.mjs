#!/usr/bin/env node
/**
 * workers/alipay-store-api 独立商店完整化 Stage 1 隔离自测
 * ---------------------------------------------------------------------------
 * 零外部依赖、零真实网络请求：
 *   - node:sqlite 内存库模拟 Cloudflare D1，按需执行 0001+0002+0003（旧库）或 0001..0004（新库）；
 *   - MemoryKV 模拟 Cloudflare KV（支持 arrayBuffer 读取与 TTL）；
 *   - 覆盖：
 *     1) 0004 迁移静态检查（幂等、仅 IF NOT EXISTS、无破坏性语句）与魔数识别；
 *     2) 旧库（0001-0003）503 STORE_SCHEMA_NOT_READY + 0004 原地升级后旧订单保留；未绑定 D1 报错；
 *     3) 种子商品 / 公开目录 / 在线开关 / 白名单初始化 / CORS / 库存与已售统计；
 *     4) 管理端商品 CRUD 与字段校验矩阵；
 *     5) 显式保存商品后 D1 checkout_mode/价格/上下架的权威性（人工/在线/询价 + 生产开关 + 白名单）；
 *     6) 媒体上传（JSON base64 / 原始二进制 / 魔数 / 大小 / 类型混淆）与公开安全读取；
 *     7) 优惠券 CRUD、试算预览（固定/百分比/门槛/适用范围/有效期/会员价）；
 *     8) 优惠券在下单中的原子核销、并发抢占、失败回补、会员价与期望金额校验；
 *     9) 人工核款凭据、发货/履约/售后/组合包/退款撤权幂等闭环；
 *    10) 运营设置、管理端鉴权与限流、CORS、生产红线与隐藏路径回归。
 *
 * 运行：node workers/alipay-store-api/tests/catalog-promo-test.mjs
 */

import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import worker from '../src/index.ts';
import { DEFAULT_SETTINGS, detectImageType, MAX_MEDIA_BYTES } from '../src/catalog-promo.ts';
import {
  CLAUDE_WARRANTY_CLAUSE,
  DEFAULT_CATALOG,
  MEMBER_WARRANTY_CLAUSE,
  REGULAR_WARRANTY_CLAUSE,
  UNKNOWN_WARRANTY_CLAUSE,
  resolveOrderInstructions,
} from '../src/catalog.ts';
import { AUTH_LOCK_SECONDS, AUTH_MAX_FAILURES } from '../src/console.ts';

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
    console.error(`        ${error && error.stack ? error.stack.split('\n').slice(0, 8).join('\n        ') : error}`);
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
    this.failNextBatch = false;
  }

  prepare(sql) {
    return new SqliteStatement(this, sql);
  }

  async exec(sql) {
    this.db.exec(sql);
  }

  async batch(statements) {
    if (this.failNextBatch) {
      this.failNextBatch = false;
      throw new Error('simulated batch failure');
    }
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

const appKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const alipayKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const APP_PRIVATE_KEY = appKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const ALIPAY_PUBLIC_KEY = alipayKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

const ADMIN_TOKEN = 'catalog-promo-admin-token-9f3a';
const CONSOLE_SLUG = 'c0n50le-9f3a7b2c1d';
const BASE = 'https://api.example.com';
const ALLOWED_ORIGIN = 'https://shop.example.com';
const EVIL_ORIGIN = 'https://evil.example.com';
const TEST_IP = '198.51.100.10';
const DAY_MS = 24 * 60 * 60 * 1000;

const PUBLIC_PRODUCT_KEYS = [
  'accountInputLabel',
  'active',
  'badge',
  'badges',
  'bundleTargetSku',
  'category',
  'checkoutMode',
  'content',
  'deliveryLabel',
  'description',
  'features',
  'fulfillmentKind',
  'imageUrl',
  'inventoryMode',
  'isDefaultSpec',
  'lowStock',
  'memberOnly',
  'memberPrice',
  'memberPriceCents',
  'name',
  'onlineEnabled',
  'originalPrice',
  'originalPriceCents',
  'price',
  'priceCents',
  'promoTag',
  'purchaseMode',
  'requiresAccountInput',
  'serviceQuota',
  'skuId',
  'soldCount',
  'sortOrder',
  'spec',
  'specLabel',
  'specSortOrder',
  'spuId',
  'stockRemaining',
  'stockStatus',
  'subtitle',
  'tutorialSlug',
  'tutorials',
].sort();
const ADMIN_PRODUCT_KEYS = [...new Set([...PUBLIC_PRODUCT_KEYS, 'createdAt', 'stockThreshold', 'updatedAt', 'sourcing', 'regularProfitCents', 'regularMarginPct', 'memberProfitCents', 'memberMarginPct'])].sort();
const EXTENDED_SETTINGS_KEYS = ['accountsEnabled', 'cartMaxQtyPerSku', 'cartMaxSkus', 'confirmedSkus', 'cookieMode', 'guestCheckoutEnabled', 'memberQuotaPolicy', 'onlineEnabled', 'requireEmailVerification', 'tutorialsEnabled'];
const EXTENDED_SETTINGS_DEFAULTS = {
  accountsEnabled: true,
  guestCheckoutEnabled: true,
  cartMaxSkus: 20,
  cartMaxQtyPerSku: 20,
  tutorialsEnabled: true,
  requireEmailVerification: false,
  memberQuotaPolicy: { monthlyLimit: 3, annualLimit: 18 },
  onlineEnabled: false,
  cookieMode: 'cookie',
};
function pickCoreSettings(settings) {
  const out = { ...settings };
  for (const key of EXTENDED_SETTINGS_KEYS) delete out[key];
  return out;
}
const COUPON_KEYS = [
  'active',
  'applicableSkus',
  'code',
  'createdAt',
  'discountType',
  'discountValue',
  'exhausted',
  'expiresAt',
  'maxUses',
  'minAmount',
  'minAmountCents',
  'remainingUses',
  'startsAt',
  'title',
  'updatedAt',
  'usedCount',
].sort();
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
].sort();
const PROMO_BANNER_KEYS = ['ctaSku', 'ctaText', 'enabled', 'endsAt', 'text'].sort();

const LEGACY_COPY_TERMS = [
  '下单延长质保',
  '商店 Pro',
  '延保',
  '示例面额',
  '官方订阅助手',
  '输入会员码开通',
  '店员微信',
];

const EXPECTED_STORE_DESCRIPTIONS = {
  'store-pro':
    '¥99/年（365 天有效），解锁全店会员专享价、会员稳妥渠道与专属售后保障。开通后凭下单邮箱/QQ 号与自设 4–6 位查单密码在商店页随时查单与恢复会员专享价；仅限独立商店权益，不含主站知识与工具卡密。',
  'chatgpt-plus': '仅协助本人自有账号正规订阅，不接触主邮箱密码。',
  'claude-pro': '优先官方支付链接代付，尽量避免密码交接；适用独立售后口径，详见说明页。',
  'cursor-pro': '支持独立开发者与小型团队账号，按官方账单核验。',
  'us-apple-gift': '卡密文本一对一交付，附美区 App Store 兑换指引，面额与当日报价请先咨询客服。',
  'hk-apple-gift': '适合港区 App Store 订阅，无需提供 Apple ID 密码，面额与当日报价请先咨询客服。',
  'cloud-api': '协助核对官方账单、额度上限与绑卡流程。',
};

function assertNoLegacyCopyTerms(text, label = '') {
  for (const term of LEGACY_COPY_TERMS) {
    assert.ok(!text.includes(term), `${label} 不应包含旧词「${term}」`);
  }
}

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

function makeProdEnv(overrides = {}) {
  return makeEnv({
    ENVIRONMENT: 'production',
    PAYMENT_MODE: 'production',
    ALIPAY_ENV: 'production',
    ALIPAY_APP_ID: '2021000000000001',
    ALIPAY_PRIVATE_KEY: APP_PRIVATE_KEY,
    ALIPAY_PUBLIC_KEY: ALIPAY_PUBLIC_KEY,
    PUBLIC_STORE_ONLINE_ENABLED: 'true',
    ...overrides,
  });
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
  const buffer = await response.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const text = new TextDecoder().decode(bytes);
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, headers: response.headers, bytes, text, json };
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

function assertPlain404(res) {
  assert.equal(res.status, 404);
  assert.equal(res.text, '404 Not Found');
  assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8');
}

function toBase64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

function fromBase64(b64) {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

function utf8(text) {
  return new TextEncoder().encode(text);
}

function iso(offsetMs) {
  return new Date(Date.now() + offsetMs).toISOString();
}

function dbRow(env, sql, ...params) {
  return env.STORE_DB.row(sql, ...params);
}

function dbRows(env, sql, ...params) {
  return env.STORE_DB.rows(sql, ...params);
}

function kvKeys(env, prefix) {
  return [...env.STORE_KV.store.keys()].filter((key) => key.startsWith(prefix)).sort();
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
  assert.deepEqual(Object.keys(res.json.product).sort(), ADMIN_PRODUCT_KEYS);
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
  assert.deepEqual(Object.keys(res.json.coupon).sort(), COUPON_KEYS);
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

async function fulfill(env, body, options = {}) {
  return adminCall(env, '/api/admin/fulfill', body, options);
}

async function adminOrders(env, body = {}, options = {}) {
  return adminCall(env, '/api/admin/orders', body, options);
}

async function refundOrder(env, body, options = {}) {
  return adminCall(env, '/api/admin/orders/refund', body, options);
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

/** 人工订单 → confirm_paid（核款） */
async function confirmManualOrderOk(env, orderId, { receivedAmount, channel, reference, requestId, note = '已核对到账' }) {
  const res = await fulfill(env, {
    orderId,
    action: 'confirm_paid',
    requestId,
    note,
    receivedAmount,
    channel,
    reference,
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.idempotent, false);
  assert.equal(res.json.action, 'confirm_paid');
  return res.json;
}

/* 二进制夹具（仅需合法文件头即可通过魔数校验） */
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
]);
const JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
]);
const GIF_BYTES = new Uint8Array([...utf8('GIF89a'), 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x3b]);
const GIF87_BYTES = new Uint8Array([...utf8('GIF87a'), 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x3b]);
const WEBP_BYTES = new Uint8Array([...utf8('RIFF'), 0x1a, 0x00, 0x00, 0x00, ...utf8('WEBP'), ...utf8('VP8 '), 0x00]);
const SVG_BYTES = utf8('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const HTML_BYTES = utf8('<!doctype html><html><body><script>alert(1)</script></body></html>');

/* -------------------------------------------------------------------------- */
/* 1. 迁移静态检查与魔数识别                                                    */
/* -------------------------------------------------------------------------- */

section('1. 0004 迁移幂等静态检查 + detectImageType 魔数');

await test('0004_store_catalog_promo.sql 仅使用 IF NOT EXISTS，无破坏性语句，可重复执行', async () => {
  const stripped = MIGRATION_0004_SQL.replace(/--[^\n]*/g, ' ');
  const creates = [...stripped.matchAll(/CREATE\s+(TABLE|INDEX)\b[^;]*/gi)].map((m) => m[0]);
  assert.ok(creates.length >= 9, `应包含 5 张表与若干索引，实际 ${creates.length}`);
  for (const stmt of creates) {
    assert.match(stmt, /CREATE\s+(TABLE|INDEX)\s+IF\s+NOT\s+EXISTS/i, `必须使用 IF NOT EXISTS：${stmt.slice(0, 80)}`);
  }
  assert.equal(/\bDROP\s+(TABLE|INDEX)\b/i.test(stripped), false, '不得包含 DROP');
  assert.equal(/\bALTER\s+TABLE\b/i.test(stripped), false, '不得包含 ALTER TABLE');
  assert.equal(/\bDELETE\s+FROM\b/i.test(stripped), false, '不得包含 DELETE');
  assert.equal(/\bUPDATE\s+\w+\s+SET\b/i.test(stripped), false, '不得包含 UPDATE');
  assert.equal(/\bTRUNCATE\b/i.test(stripped), false, '不得包含 TRUNCATE');
  assert.equal(/CREATE\s+TRIGGER/i.test(stripped), false);

  // 全量迁移可执行，且重复执行 0004 幂等
  const fresh = new SqliteD1();
  const tableNames = fresh
    .rows("SELECT name FROM sqlite_master WHERE type = 'table'")
    .map((row) => row.name);
  for (const table of [
    'store_products',
    'store_coupons',
    'store_settings',
    'store_order_meta',
    'store_product_overrides',
    'store_orders',
    'store_order_events',
    'store_stock_codes',
    'store_memberships',
  ]) {
    assert.ok(tableNames.includes(table), `缺少表 ${table}`);
  }
  const before = fresh.rows("SELECT COUNT(*) AS c FROM sqlite_master").c;
  fresh.db.exec(MIGRATION_0004_SQL);
  fresh.db.exec(MIGRATION_0004_SQL);
  const after = fresh.rows("SELECT COUNT(*) AS c FROM sqlite_master").c;
  assert.equal(after, before, '重复执行 0004 不应改变 schema 对象数量');

  // 0004 不重建 store_orders（旧约束仍保持）
  const ordersSql = fresh.row("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'store_orders'").sql;
  assert.match(ordersSql, /CREATE TABLE/i);
  assert.doesNotMatch(ordersSql, /bundle_pro_plus_sku/, '0004 不得改写 store_orders 表结构');

  // 关键列存在性
  const cols = (table) => fresh.rows(`PRAGMA table_info(${table})`).map((r) => r.name);
  for (const col of [
    'sku_id', 'name', 'subtitle', 'category', 'badge', 'promo_tag', 'description', 'features_json',
    'image_url', 'price_cents', 'member_price_cents', 'original_price_cents', 'checkout_mode',
    'fulfillment_kind', 'bundle_target_sku', 'requires_account_input', 'account_input_label',
    'stock_threshold', 'sort_order', 'active', 'created_at', 'updated_at',
  ]) {
    assert.ok(cols('store_products').includes(col), `store_products 缺少列 ${col}`);
  }
  for (const col of [
    'code', 'title', 'discount_type', 'discount_value', 'min_amount_cents', 'applicable_skus_json',
    'max_uses', 'used_count', 'starts_at', 'expires_at', 'active', 'created_at', 'updated_at',
  ]) {
    assert.ok(cols('store_coupons').includes(col), `store_coupons 缺少列 ${col}`);
  }
  for (const col of ['key', 'value_json', 'updated_at']) {
    assert.ok(cols('store_settings').includes(col), `store_settings 缺少列 ${col}`);
  }
  for (const col of [
    'order_id', 'fulfillment_kind', 'bundle_target_sku', 'subtotal_cents', 'discount_cents',
    'coupon_code', 'account_info', 'created_at', 'updated_at',
  ]) {
    assert.ok(cols('store_order_meta').includes(col), `store_order_meta 缺少列 ${col}`);
  }
  for (const col of ['sku_id', 'updated_at']) {
    assert.ok(cols('store_product_overrides').includes(col), `store_product_overrides 缺少列 ${col}`);
  }
});

await test('detectImageType 仅识别 PNG / JPEG / GIF / WebP 魔数，拒绝 SVG / HTML / 未知', async () => {
  assert.deepEqual(detectImageType(PNG_BYTES), { contentType: 'image/png', ext: 'png' });
  assert.deepEqual(detectImageType(JPEG_BYTES), { contentType: 'image/jpeg', ext: 'jpg' });
  assert.deepEqual(detectImageType(GIF_BYTES), { contentType: 'image/gif', ext: 'gif' });
  assert.deepEqual(detectImageType(GIF87_BYTES), { contentType: 'image/gif', ext: 'gif' });
  assert.deepEqual(detectImageType(WEBP_BYTES), { contentType: 'image/webp', ext: 'webp' });

  assert.equal(detectImageType(SVG_BYTES), null);
  assert.equal(detectImageType(HTML_BYTES), null);
  assert.equal(detectImageType(utf8('<?xml version="1.0"?><svg/>')), null);
  assert.equal(detectImageType(utf8('plain text')), null);
  assert.equal(detectImageType(new Uint8Array(0)), null);
  assert.equal(detectImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), null, '4 字节 PNG 前缀不算合法');
  assert.equal(
    detectImageType(new Uint8Array([...utf8('RIFF'), 0x00, 0x00, 0x00, 0x00, ...utf8('WAVE')])),
    null,
    'RIFF/WAVE 不是 WebP'
  );
});

/* -------------------------------------------------------------------------- */
/* 2. 旧库兼容 / 0004 升级 / 未绑定 D1                                          */
/* -------------------------------------------------------------------------- */

section('2. 旧库（0001-0003）503 → 0004 原地升级；未绑定 D1');

await test('旧库下目录/券/设置/媒体接口 503 STORE_SCHEMA_NOT_READY，人工下单与查询向后兼容', async () => {
  const env = makeEnv({ STORE_DB: new SqliteD1(OLD_SCHEMA_SQL) });

  const catalog = await call(env, 'GET', '/api/store/catalog');
  assertLegacyError(catalog, 503, 'STORE_SCHEMA_NOT_READY');
  assert.match(catalog.json.error, /0004_store_catalog_promo\.sql/);

  assertLegacyError(await adminCall(env, '/api/admin/products/list', {}), 503, 'STORE_SCHEMA_NOT_READY');
  assertLegacyError(
    await upsertProduct(env, { skuId: 'x-old', name: '旧库商品', priceCents: 100 }),
    503,
    'STORE_SCHEMA_NOT_READY'
  );
  assertLegacyError(
    await adminCall(env, '/api/admin/products/delete', { skuId: 'chatgpt-plus' }),
    503,
    'STORE_SCHEMA_NOT_READY'
  );
  assertLegacyError(
    await adminCall(env, '/api/admin/media/upload', { dataBase64: toBase64(PNG_BYTES), contentType: 'image/png' }),
    503,
    'STORE_SCHEMA_NOT_READY'
  );
  assertLegacyError(await adminCall(env, '/api/admin/coupons/list', {}), 503, 'STORE_SCHEMA_NOT_READY');
  assertLegacyError(
    await upsertCoupon(env, { code: 'OLDCODE', title: '旧库券', discountType: 'fixed_cents', discountValue: 100 }),
    503,
    'STORE_SCHEMA_NOT_READY'
  );
  assertLegacyError(await adminCall(env, '/api/admin/coupons/toggle', { code: 'OLDCODE' }), 503, 'STORE_SCHEMA_NOT_READY');
  assertLegacyError(await adminCall(env, '/api/admin/settings/get', {}), 503, 'STORE_SCHEMA_NOT_READY');
  assertLegacyError(
    await adminCall(env, '/api/admin/settings/update', { contactWechat: 'old' }),
    503,
    'STORE_SCHEMA_NOT_READY'
  );
  assertLegacyError(
    await call(env, 'POST', '/api/store/coupon/preview', { body: { code: 'OLDCODE', skuId: 'chatgpt-plus' } }),
    503,
    'STORE_SCHEMA_NOT_READY'
  );

  // 旧库仍可创建人工订单（不写 store_order_meta）
  const manual = await manualOrder(env, {
    skuId: 'chatgpt-plus',
    quantity: 1,
    contact: 'legacy-buyer',
    requestId: 'req-old-schema-001',
  });
  assert.equal(manual.status, 200, manual.text);
  assert.deepEqual(Object.keys(manual.json).sort(), [
    'amount',
    'amountCents',
    'bundleMembershipIncluded',
    'orderId',
    'pricingTier',
    'queryToken',
    'quotaFallbackReason',
    'status',
  ]);
  assert.equal(manual.json.amount, 168);
  assert.equal(manual.json.status, 'PENDING');
  const orderId = manual.json.orderId;
  const rowBefore = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', orderId);
  assert.equal(rowBefore.sku_id, 'chatgpt-plus');
  assert.equal(rowBefore.kind, 'manual');
  assert.equal(rowBefore.request_id, 'req-old-schema-001');

  // lookup 旧库可用
  const lookup = await lookupOrder(env, orderId, manual.json.queryToken);
  assert.equal(lookup.status, 200, lookup.text);
  assert.equal(lookup.json.status, 'PENDING');
  assert.equal(lookup.json.fulfillmentStatus, 'UNFULFILLED');
  assert.equal(lookup.json.amount, 168);

  // 原地升级 0004（重复执行两次验证幂等），旧订单保留
  env.STORE_DB.db.exec(MIGRATION_0004_SQL);
  env.STORE_DB.db.exec(MIGRATION_0004_SQL);
  assert.equal(dbRow(env, 'SELECT COUNT(*) AS c FROM store_orders WHERE order_id = ?', orderId).c, 1);

  const upgradedCatalog = await call(env, 'GET', '/api/store/catalog');
  assert.equal(upgradedCatalog.status, 200, upgradedCatalog.text);
  assert.equal(upgradedCatalog.json.ok, true);
  assert.equal(upgradedCatalog.json.products.length, 7);

  const adminList = await adminCall(env, '/api/admin/products/list', {});
  assert.equal(adminList.status, 200, adminList.text);
  assert.equal(adminList.json.total, 7);

  // 升级后旧订单可见，无 meta 时不带 subtotalCents 等字段
  const listed = await adminOrders(env, { orderId });
  assert.equal(listed.status, 200, listed.text);
  assert.equal(listed.json.ok, undefined);
  assert.equal(listed.json.orders.length, 1);
  assert.equal(listed.json.orders[0].orderId, orderId);
  assert.equal(listed.json.orders[0].status, 'PENDING');
  assert.equal(listed.json.orders[0].subtotalCents, undefined);
  assert.equal(listed.json.orders[0].couponCode, undefined);

  // 升级后旧订单仍可查询/核款（meta 缺失时按列上的 fulfillment_kind）
  const lookupAfter = await lookupOrder(env, orderId, manual.json.queryToken);
  assert.equal(lookupAfter.status, 200, lookupAfter.text);
  assert.equal(lookupAfter.json.status, 'PENDING');
});

await test('未绑定 D1：目录/管理端/试算 500 STORE_NOT_CONFIGURED，人工/订单接口契约错误无 ok 包装', async () => {
  const env = makeEnv({ STORE_DB: undefined });

  const catalog = await call(env, 'GET', '/api/store/catalog');
  assertLegacyError(catalog, 500, 'STORE_NOT_CONFIGURED');
  assert.match(catalog.json.error, /STORE_DB/);

  assertLegacyError(await adminCall(env, '/api/admin/products/list', {}), 500, 'STORE_NOT_CONFIGURED');
  assertLegacyError(
    await upsertProduct(env, { skuId: 'nodb-item', name: '无库商品', priceCents: 100 }),
    500,
    'STORE_NOT_CONFIGURED'
  );
  assertLegacyError(await adminCall(env, '/api/admin/coupons/list', {}), 500, 'STORE_NOT_CONFIGURED');
  assertLegacyError(await adminCall(env, '/api/admin/settings/get', {}), 500, 'STORE_NOT_CONFIGURED');
  assertLegacyError(
    await adminCall(env, '/api/admin/media/upload', { dataBase64: toBase64(PNG_BYTES), contentType: 'image/png' }),
    500,
    'STORE_NOT_CONFIGURED'
  );
  assertLegacyError(
    await call(env, 'POST', '/api/store/coupon/preview', { body: { code: 'ANYCODE1', skuId: 'chatgpt-plus' } }),
    500,
    'STORE_NOT_CONFIGURED'
  );

  assertContractError(
    await manualOrder(env, { skuId: 'chatgpt-plus', requestId: 'req-nodb-1' }),
    500,
    'STORE_NOT_CONFIGURED'
  );
  assertContractError(
    await call(env, 'POST', '/api/store/lookup', { body: { orderId: 'SO00000001', queryToken: 'x' } }),
    500,
    'STORE_NOT_CONFIGURED'
  );
  assertContractError(
    await call(env, 'POST', '/api/store/member', { body: { orderId: 'SO00000001', queryToken: 'x' } }),
    500,
    'STORE_NOT_CONFIGURED'
  );
  assertContractError(await adminOrders(env, {}), 500, 'STORE_NOT_CONFIGURED');
  assertContractError(
    await fulfill(env, { orderId: 'SO00000001', action: 'start', requestId: 'req-nodb-2' }),
    500,
    'STORE_NOT_CONFIGURED'
  );

  // 未绑定 D1 时健康检查仍 200 且标记 dbConfigured=false
  const health = await call(env, 'GET', '/api/health');
  assert.equal(health.status, 200, health.text);
  assert.equal(health.json.store.dbConfigured, false);
});

/* -------------------------------------------------------------------------- */
/* 3. 种子商品、公开目录、开关与 CORS                                            */
/* -------------------------------------------------------------------------- */

section('3. 种子目录 / 公开视图 / 开关 / CORS / 库存与已售');

await test('首次读取自动种子 7 个商品、公开视图精确 27 键、默认设置与顺序', async () => {
  const env = makeEnv();
  const res = await call(env, 'GET', '/api/store/catalog');
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.deepEqual(Object.keys(res.json).sort(), [
    'memberQuotaPolicy',
    'ok',
    'onlineGlobalEnabled',
    'products',
    'promos',
    'settings',
    'spuGroups',
  ]);
  assert.equal(res.json.onlineGlobalEnabled, false);
  assert.equal(res.json.products.length, 7);
  assert.deepEqual(
    res.json.products.map((p) => p.skuId),
    ['store-pro', 'chatgpt-plus', 'claude-pro', 'cursor-pro', 'cloud-api', 'us-apple-gift', 'hk-apple-gift']
  );

  for (const product of res.json.products) {
    assert.deepEqual(Object.keys(product).sort(), PUBLIC_PRODUCT_KEYS, `公开视图字段漂移：${product.skuId}`);
    assert.equal(product.active, true);
    assert.equal(product.stockThreshold, undefined);
    assert.equal(product.createdAt, undefined);
    assert.equal(product.updatedAt, undefined);
    if (product.skuId === 'store-pro') {
      assert.equal(product.inventoryMode, 'unlimited');
      assert.equal(product.serviceQuota, 0);
      assert.equal(product.stockRemaining, 999);
      assert.equal(product.lowStock, false);
      assert.equal(product.stockStatus, 'unlimited');
    } else {
      assert.equal(product.inventoryMode, 'card_pool');
      assert.equal(product.serviceQuota, 0);
      assert.equal(product.stockRemaining, 0);
      assert.equal(product.lowStock, true);
    }
    assert.equal(product.soldCount, 0);
    assert.equal(product.onlineEnabled, false, '默认未开启 PUBLIC_STORE_ONLINE_ENABLED');
    assert.equal(product.imageUrl, '');
    assert.equal(product.promoTag, '');
    assert.equal(typeof product.name, 'string');
    assert.ok(product.name.length > 0);
    assert.equal(typeof product.description, 'string');
    assert.ok(Array.isArray(product.features) && product.features.length >= 1);
    assert.ok(product.badge.length > 0);
  }
  const bySku = Object.fromEntries(res.json.products.map((p) => [p.skuId, p]));

  for (const [skuId, expectedDescription] of Object.entries(EXPECTED_STORE_DESCRIPTIONS)) {
    assert.equal(bySku[skuId].description, expectedDescription, `${skuId} 货架描述`);
    assertNoLegacyCopyTerms(JSON.stringify(bySku[skuId]), skuId);
  }
  assert.equal(bySku['us-apple-gift'].name, '美区 Apple ID 礼品卡');
  assert.deepEqual(bySku['claude-pro'].features, ['会员专享价', '官方渠道', '适用独立售后口径']);
  assertNoLegacyCopyTerms(res.text, 'GET /api/store/catalog');

  assert.equal(bySku['store-pro'].priceCents, 9900);
  assert.equal(bySku['store-pro'].price, 99);
  assert.equal(bySku['store-pro'].memberPriceCents, 9900);
  assert.equal(bySku['store-pro'].memberPrice, 99);
  assert.equal(bySku['store-pro'].originalPriceCents, 19900);
  assert.equal(bySku['store-pro'].originalPrice, 199);
  assert.equal(bySku['store-pro'].category, 'membership');
  assert.equal(bySku['store-pro'].checkoutMode, 'online');
  assert.equal(bySku['store-pro'].fulfillmentKind, 'membership_annual');
  assert.equal(bySku['store-pro'].bundleTargetSku, '');
  assert.equal(bySku['store-pro'].requiresAccountInput, false);
  assert.equal(bySku['store-pro'].accountInputLabel, '');
  assert.equal(bySku['store-pro'].sortOrder, 10);

  const aiManual = [
    ['chatgpt-plus', 16800, 13800, 20],
    ['claude-pro', 18000, 14800, 30],
    ['cursor-pro', 14000, 11800, 40],
  ];
  for (const [sku, price, memberPrice, sort] of aiManual) {
    const p = bySku[sku];
    assert.equal(p.category, 'ai');
    assert.equal(p.checkoutMode, 'manual');
    assert.equal(p.fulfillmentKind, 'voucher_topup');
    assert.equal(p.requiresAccountInput, true);
    assert.equal(p.accountInputLabel, '代充账号 / 官方链接');
    assert.equal(p.priceCents, price);
    assert.equal(p.memberPriceCents, memberPrice);
    assert.equal(p.originalPriceCents, 0);
    assert.equal(p.sortOrder, sort);
  }

  assert.equal(bySku['cloud-api'].category, 'other');
  assert.equal(bySku['cloud-api'].priceCents, 12900);
  assert.equal(bySku['cloud-api'].memberPriceCents, 9900);
  assert.equal(bySku['cloud-api'].checkoutMode, 'manual');
  assert.equal(bySku['cloud-api'].requiresAccountInput, true);
  assert.equal(bySku['cloud-api'].sortOrder, 50);

  for (const [sku, price, memberPrice, sort] of [
    ['us-apple-gift', 8800, 7500, 60],
    ['hk-apple-gift', 9200, 7800, 70],
  ]) {
    const p = bySku[sku];
    assert.equal(p.category, 'gift');
    assert.equal(p.checkoutMode, 'inquiry');
    assert.equal(p.fulfillmentKind, 'voucher_topup');
    assert.equal(p.requiresAccountInput, false);
    assert.equal(p.accountInputLabel, '');
    assert.equal(p.priceCents, price);
    assert.equal(p.memberPriceCents, memberPrice);
    assert.equal(p.sortOrder, sort);
  }

  // 默认设置与公开视图一致
  assert.deepEqual(pickCoreSettings(res.json.settings), DEFAULT_SETTINGS);
  assert.deepEqual(Object.keys(res.json.settings).sort(), [...SETTINGS_KEYS, ...EXTENDED_SETTINGS_KEYS].sort());
  assert.deepEqual(
    { ...Object.fromEntries(EXTENDED_SETTINGS_KEYS.filter((k) => k !== 'confirmedSkus').map((k) => [k, res.json.settings[k]])) },
    EXTENDED_SETTINGS_DEFAULTS
  );
  assert.ok(Array.isArray(res.json.settings.confirmedSkus));
  assert.deepEqual(Object.keys(res.json.settings.promoBanner).sort(), PROMO_BANNER_KEYS);

  // 种子不会写入 store_product_overrides（未显式保存，兼容旧目录分支）
  assert.equal(dbRow(env, 'SELECT COUNT(*) AS c FROM store_product_overrides').c, 0);
  assert.equal(dbRow(env, 'SELECT COUNT(*) AS c FROM store_products').c, 7);

  // 管理端列表：29 键、active/stockThreshold/时间戳齐全
  const adminList = await adminCall(env, '/api/admin/products/list', {});
  assert.equal(adminList.status, 200, adminList.text);
  assert.equal(adminList.json.ok, true);
  assert.equal(adminList.json.total, 7);
  assert.equal(adminList.json.products.length, 7);
  assert.deepEqual(
    adminList.json.products.map((p) => p.skuId),
    ['store-pro', 'chatgpt-plus', 'claude-pro', 'cursor-pro', 'cloud-api', 'us-apple-gift', 'hk-apple-gift']
  );
  for (const product of adminList.json.products) {
    assert.deepEqual(Object.keys(product).sort(), ADMIN_PRODUCT_KEYS);
    assert.equal(product.active, true);
    assert.equal(product.stockThreshold, 5);
    assert.ok(Number.isFinite(Date.parse(product.createdAt)));
    assert.ok(Number.isFinite(Date.parse(product.updatedAt)));
  }

  // 方法限制
  const wrongMethod = await call(env, 'POST', '/api/store/catalog', { body: {} });
  assertLegacyError(wrongMethod, 405, 'METHOD_NOT_ALLOWED');
  assert.equal(wrongMethod.json.error, '该接口仅支持 GET');
  const wrongPreview = await call(env, 'GET', '/api/store/coupon/preview');
  assertLegacyError(wrongPreview, 405, 'METHOD_NOT_ALLOWED');
  assert.equal(wrongPreview.json.error, '该接口仅支持 POST JSON');
});

await test('默认商店目录与在线新单 instructions 零旧禁词，普通/会员/Claude 售后口径正确', async () => {
  const storeDefaults = DEFAULT_CATALOG.filter((item) => item.bizType === 'store');
  assert.equal(storeDefaults.length, 7);
  for (const item of storeDefaults) {
    assertNoLegacyCopyTerms(JSON.stringify(item), `DEFAULT_CATALOG/${item.skuId}`);
    for (const isStorePro of [false, true, undefined]) {
      const resolved = resolveOrderInstructions({
        skuId: item.skuId,
        bizType: item.bizType,
        isStorePro,
        instructions: item.instructions,
      });
      const label = `${item.skuId}/${String(isStorePro)}`;
      assertNoLegacyCopyTerms(resolved, label);
      if (item.skuId === 'store-pro') {
        assert.equal(resolved, item.instructions, label);
        assert.ok(resolved.includes('/store/#lookup'), label);
        assert.ok(resolved.includes('查单密码'), label);
      } else if (item.skuId === 'claude-pro') {
        assert.ok(resolved.includes(CLAUDE_WARRANTY_CLAUSE), label);
        assert.ok(!resolved.includes(MEMBER_WARRANTY_CLAUSE), label);
        assert.ok(!resolved.includes(REGULAR_WARRANTY_CLAUSE), label);
      } else if (isStorePro === true) {
        assert.ok(resolved.includes(MEMBER_WARRANTY_CLAUSE), label);
        assert.ok(!resolved.includes(REGULAR_WARRANTY_CLAUSE), label);
      } else if (isStorePro === false) {
        assert.ok(resolved.includes(REGULAR_WARRANTY_CLAUSE), label);
        assert.ok(!resolved.includes(MEMBER_WARRANTY_CLAUSE), label);
      } else {
        assert.ok(resolved.includes(UNKNOWN_WARRANTY_CLAUSE), label);
      }
      const twice = resolveOrderInstructions({
        skuId: item.skuId,
        bizType: item.bizType,
        isStorePro,
        instructions: resolved,
      });
      assert.equal(twice, resolved, `${label} 幂等`);
    }
  }

  const env = makeEnv({
    STORE_ONLINE_CONFIRMED_SKUS: 'store-pro,chatgpt-plus,claude-pro,cursor-pro,cloud-api',
  });
  for (const skuId of ['store-pro', 'chatgpt-plus', 'claude-pro', 'cursor-pro', 'cloud-api']) {
    const created = await onlineOrder(env, {
      skuId,
      quantity: 1,
      contact: `${skuId}@example.com`,
    });
    assert.equal(created.status, 200, `${skuId}: ${created.text}`);
    assertNoLegacyCopyTerms(created.text, `order-create/${skuId}`);
    const kvOrder = kvOrderJson(env, created.json.orderNo);
    assert.ok(kvOrder && typeof kvOrder.instructions === 'string', `${skuId} KV instructions`);
    assertNoLegacyCopyTerms(kvOrder.instructions, `kv-order/${skuId}`);
    if (skuId === 'store-pro') {
      assert.ok(kvOrder.instructions.includes('/store/#lookup'), skuId);
      assert.ok(!kvOrder.instructions.includes(REGULAR_WARRANTY_CLAUSE), skuId);
    } else if (skuId === 'claude-pro') {
      assert.ok(kvOrder.instructions.includes(CLAUDE_WARRANTY_CLAUSE), skuId);
      assert.ok(!kvOrder.instructions.includes(REGULAR_WARRANTY_CLAUSE), skuId);
    } else {
      assert.ok(kvOrder.instructions.includes(REGULAR_WARRANTY_CLAUSE), skuId);
    }
  }
});

await test('PUBLIC_STORE_ONLINE_ENABLED 控制 onlineGlobalEnabled 与 onlineEnabled', async () => {
  const envOn = makeEnv({ PUBLIC_STORE_ONLINE_ENABLED: 'true' });
  const onCatalog = await call(envOn, 'GET', '/api/store/catalog');
  assert.equal(onCatalog.status, 200, onCatalog.text);
  assert.equal(onCatalog.json.onlineGlobalEnabled, true);
  const onBySku = Object.fromEntries(onCatalog.json.products.map((p) => [p.skuId, p]));
  assert.equal(onBySku['store-pro'].onlineEnabled, true);
  assert.equal(onBySku['chatgpt-plus'].onlineEnabled, false);
  assert.equal(onBySku['us-apple-gift'].onlineEnabled, false);

  const envOff = makeEnv({ PUBLIC_STORE_ONLINE_ENABLED: 'false' });
  const offCatalog = await call(envOff, 'GET', '/api/store/catalog');
  assert.equal(offCatalog.json.onlineGlobalEnabled, false);
  for (const p of offCatalog.json.products) assert.equal(p.onlineEnabled, false);

  // 非 'true' 字符串一律视为未开启
  for (const raw of ['TRUE ', '1', 'yes', '']) {
    const e = makeEnv({ PUBLIC_STORE_ONLINE_ENABLED: raw });
    const c = await call(e, 'GET', '/api/store/catalog');
    assert.equal(c.json.onlineGlobalEnabled, raw.trim().toLowerCase() === 'true', `raw=${JSON.stringify(raw)}`);
  }
});

await test('种子 checkout_mode 随 STORE_ONLINE_CONFIRMED_SKUS 初始化（显式白名单 / 空串）', async () => {
  const envAllow = makeEnv({ STORE_ONLINE_CONFIRMED_SKUS: 'chatgpt-plus, claude-pro' });
  const allowCatalog = await call(envAllow, 'GET', '/api/store/catalog');
  assert.equal(allowCatalog.status, 200, allowCatalog.text);
  const byAllow = Object.fromEntries(allowCatalog.json.products.map((p) => [p.skuId, p.checkoutMode]));
  assert.equal(byAllow['chatgpt-plus'], 'online');
  assert.equal(byAllow['claude-pro'], 'online');
  assert.equal(byAllow['store-pro'], 'manual', '显式白名单未列出 store-pro 时也回落 manual');
  assert.equal(byAllow['cursor-pro'], 'manual');
  assert.equal(byAllow['cloud-api'], 'manual');
  assert.equal(byAllow['us-apple-gift'], 'inquiry');
  assert.equal(byAllow['hk-apple-gift'], 'inquiry');

  // 显式空串：非询价种子全部回落 manual，询价保持 inquiry
  const envEmpty = makeEnv({ STORE_ONLINE_CONFIRMED_SKUS: '' });
  const emptyCatalog = await call(envEmpty, 'GET', '/api/store/catalog');
  assert.equal(emptyCatalog.status, 200, emptyCatalog.text);
  const byEmpty = Object.fromEntries(emptyCatalog.json.products.map((p) => [p.skuId, p.checkoutMode]));
  assert.equal(byEmpty['store-pro'], 'manual');
  assert.equal(byEmpty['chatgpt-plus'], 'manual');
  assert.equal(byEmpty['claude-pro'], 'manual');
  assert.equal(byEmpty['cloud-api'], 'manual');
  assert.equal(byEmpty['us-apple-gift'], 'inquiry');
  assert.equal(byEmpty['hk-apple-gift'], 'inquiry');

  // '*' 通配不视为确认
  const envStar = makeEnv({ STORE_ONLINE_CONFIRMED_SKUS: '*' });
  const starCatalog = await call(envStar, 'GET', '/api/store/catalog');
  const byStar = Object.fromEntries(starCatalog.json.products.map((p) => [p.skuId, p.checkoutMode]));
  assert.equal(byStar['chatgpt-plus'], 'manual');
  assert.equal(byStar['store-pro'], 'manual');
});

await test('来源校验：公开敏感接口/管理端跨站 403 CORS_FORBIDDEN，白名单与 OPTIONS 预检', async () => {
  const env = makeEnv();
  assert.equal((await call(env, 'GET', '/api/store/catalog')).status, 200);

  // 跨站 403（即使管理端未带 token 也先被来源网关拦截，旧信封）
  assertLegacyError(await call(env, 'GET', '/api/store/catalog', { origin: EVIL_ORIGIN }), 403, 'CORS_FORBIDDEN');
  const evilHealth = await call(env, 'GET', '/api/health', { origin: EVIL_ORIGIN });
  assertLegacyError(evilHealth, 403, 'CORS_FORBIDDEN');
  const evilPreview = await call(env, 'POST', '/api/store/coupon/preview', {
    body: { code: 'ANYCODE1', skuId: 'chatgpt-plus' },
    origin: EVIL_ORIGIN,
  });
  assertLegacyError(evilPreview, 403, 'CORS_FORBIDDEN');
  assertLegacyError(
    await adminCall(env, '/api/admin/products/list', {}, { origin: EVIL_ORIGIN }),
    403,
    'CORS_FORBIDDEN'
  );
  assertLegacyError(
    await call(env, 'POST', '/api/admin/products/list', { body: {}, origin: EVIL_ORIGIN }),
    403,
    'CORS_FORBIDDEN'
  );
  assertLegacyError(await adminOrders(env, {}, { origin: EVIL_ORIGIN }), 403, 'CORS_FORBIDDEN');

  // 白名单来源放行并回显 ACAO
  const allowed = await call(env, 'GET', '/api/store/catalog', { origin: ALLOWED_ORIGIN });
  assert.equal(allowed.status, 200, allowed.text);
  assert.equal(allowed.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
  const sameOrigin = await call(env, 'GET', '/api/store/catalog', { origin: BASE });
  assert.equal(sameOrigin.status, 200, sameOrigin.text);
  const noOrigin = await call(env, 'GET', '/api/store/catalog');
  assert.equal(noOrigin.status, 200, noOrigin.text);
  assert.equal(noOrigin.headers.get('access-control-allow-origin'), null);
  const evilRes = await call(env, 'GET', '/api/store/catalog', { origin: EVIL_ORIGIN });
  assert.equal(evilRes.headers.get('access-control-allow-origin'), null);

  const allowedPreview = await call(env, 'POST', '/api/store/coupon/preview', {
    body: { code: 'NOPE99', skuId: 'chatgpt-plus' },
    origin: ALLOWED_ORIGIN,
  });
  assert.equal(allowedPreview.status, 200, allowedPreview.text);
  assert.equal(allowedPreview.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
  assert.equal(allowedPreview.json.valid, false);

  // OPTIONS 预检
  const preflight = await call(env, 'OPTIONS', '/api/admin/products/list', { origin: ALLOWED_ORIGIN });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.text, '');
  assert.equal(preflight.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
  assert.equal(preflight.headers.get('access-control-allow-methods'), 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'Content-Type, Authorization, X-AI-Actor, X-Store-Require-Review');
  assert.equal(preflight.headers.get('access-control-max-age'), '86400');
  assert.match(String(preflight.headers.get('vary') || ''), /Origin/i);

  const evilPreflight = await call(env, 'OPTIONS', '/api/admin/products/list', { origin: EVIL_ORIGIN });
  assertLegacyError(evilPreflight, 403, 'CORS_FORBIDDEN');
  const plainPreflight = await call(env, 'OPTIONS', '/api/store/manual');
  assert.equal(plainPreflight.status, 204);
});

await test('库存导入、低库存阈值、已售统计与草稿商品上下架', async () => {
  const env = makeEnv();
  const initial = await call(env, 'GET', '/api/store/catalog');
  assert.equal(initial.status, 200, initial.text);

  const imported = await importStock(env, 'chatgpt-plus', ['SEED-A1', 'SEED-A2', 'SEED-A3']);
  assert.equal(imported.added, 3);
  let catalog = await call(env, 'GET', '/api/store/catalog');
  let cp = catalog.json.products.find((p) => p.skuId === 'chatgpt-plus');
  assert.equal(cp.stockRemaining, 3);
  assert.equal(cp.lowStock, true);

  await importStock(env, 'chatgpt-plus', ['SEED-A4', 'SEED-A5', 'SEED-A6']);
  catalog = await call(env, 'GET', '/api/store/catalog');
  cp = catalog.json.products.find((p) => p.skuId === 'chatgpt-plus');
  assert.equal(cp.stockRemaining, 6);
  assert.equal(cp.lowStock, false, '6 > 阈值 5 不应低库存');
  assert.equal(dbRow(env, "SELECT COUNT(*) AS c FROM store_stock_codes WHERE sku_id = 'chatgpt-plus' AND status = 'AVAILABLE'").c, 6);

  // 人工下单（PENDING）不计入已售
  const pendingOrder = await manualOrder(env, {
    skuId: 'chatgpt-plus',
    quantity: 1,
    contact: 'sold-buyer',
    requestId: 'req-seed-sold-1',
  });
  assert.equal(pendingOrder.status, 200, pendingOrder.text);
  catalog = await call(env, 'GET', '/api/store/catalog');
  cp = catalog.json.products.find((p) => p.skuId === 'chatgpt-plus');
  assert.equal(cp.soldCount, 0);
  assert.equal(cp.stockRemaining, 6);

  // 核款后发放凭证并扣减可用库存：stock 6 → 5（低库存边界 5<=5），soldCount 1
  const confirmed = await confirmManualOrderOk(env, pendingOrder.json.orderId, {
    receivedAmount: '168',
    channel: '微信商户号',
    reference: 'SEED-REF-001',
    requestId: 'seed-cp-001',
  });
  assert.equal(confirmed.status, 'PAID');
  assert.equal(confirmed.fulfillmentStatus, 'PENDING_FULFILLMENT');
  catalog = await call(env, 'GET', '/api/store/catalog');
  cp = catalog.json.products.find((p) => p.skuId === 'chatgpt-plus');
  assert.equal(cp.stockRemaining, 5);
  assert.equal(cp.lowStock, true, '5 <= 阈值 5 应为低库存');
  assert.equal(cp.soldCount, 1);

  // 另一笔仍待核款，不增加已售
  const pending2 = await manualOrder(env, {
    skuId: 'chatgpt-plus',
    quantity: 1,
    contact: 'sold-buyer-2',
    requestId: 'req-seed-sold-2',
  });
  assert.equal(pending2.status, 200, pending2.text);
  catalog = await call(env, 'GET', '/api/store/catalog');
  cp = catalog.json.products.find((p) => p.skuId === 'chatgpt-plus');
  assert.equal(cp.soldCount, 1);

  // 新建下架商品：公开目录不出现，管理端可见
  const hidden = await upsertProductOk(env, {
    skuId: 'hidden-flag',
    name: '下架草稿商品',
    priceCents: 100,
    checkoutMode: 'manual',
    active: false,
  });
  assert.equal(hidden.active, false);
  catalog = await call(env, 'GET', '/api/store/catalog');
  assert.equal(catalog.json.products.length, 7);
  assert.equal(catalog.json.products.find((p) => p.skuId === 'hidden-flag'), undefined);
  const adminList = await adminCall(env, '/api/admin/products/list', {});
  assert.equal(adminList.json.total, 8);
  const hiddenView = adminList.json.products.find((p) => p.skuId === 'hidden-flag');
  assert.ok(hiddenView);
  assert.equal(hiddenView.active, false);
});

/* -------------------------------------------------------------------------- */
/* 4. 管理端商品 CRUD 与校验矩阵                                                */
/* -------------------------------------------------------------------------- */

section('4. 管理端商品 CRUD / 价格字段优先级 / 校验矩阵 / 删除保护');

await test('创建商品：全字段清洗、金额解析、管理视图 29 键、目录按 sortOrder 插入并可局部更新', async () => {
  const env = makeEnv();
  const created = await upsertProduct(env, {
    skuId: 'dyn-manual-1',
    name: ' 动态人工商品 ',
    subtitle: ' 人工核单 ',
    category: ' custom ',
    badge: ' 自定义 ',
    promoTag: ' 新品 ',
    description: ' 描述文字 ',
    features: [' 官方渠道 ', '', '   ', '人工核单'],
    imageUrl: 'https://cdn.example.com/a.png',
    price: '199.5',
    memberPrice: '¥99',
    originalPrice: '299.00',
    checkoutMode: 'manual',
    fulfillmentKind: 'manual_service',
    requiresAccountInput: true,
    accountInputLabel: ' 充值账号 ',
    stockThreshold: 2,
    sortOrder: 15,
    active: true,
  });
  assert.equal(created.status, 200, created.text);
  assert.equal(created.json.ok, true);
  assert.equal(created.json.created, true);
  const p = created.json.product;
  assert.deepEqual(Object.keys(p).sort(), ADMIN_PRODUCT_KEYS);
  assert.equal(p.skuId, 'dyn-manual-1');
  assert.equal(p.name, '动态人工商品');
  assert.equal(p.subtitle, '人工核单');
  assert.equal(p.category, 'custom');
  assert.equal(p.badge, '自定义');
  assert.equal(p.promoTag, '新品');
  assert.equal(p.description, '描述文字');
  assert.deepEqual(p.features, ['官方渠道', '人工核单']);
  assert.equal(p.imageUrl, 'https://cdn.example.com/a.png');
  assert.equal(p.priceCents, 19950);
  assert.equal(p.price, 199.5);
  assert.equal(p.memberPriceCents, 9900);
  assert.equal(p.memberPrice, 99);
  assert.equal(p.originalPriceCents, 29900);
  assert.equal(p.originalPrice, 299);
  assert.equal(p.checkoutMode, 'manual');
  assert.equal(p.fulfillmentKind, 'manual_service');
  assert.equal(p.bundleTargetSku, '');
  assert.equal(p.requiresAccountInput, true);
  assert.equal(p.accountInputLabel, '充值账号');
  assert.equal(p.stockThreshold, 2);
  assert.equal(p.sortOrder, 15);
  assert.equal(p.active, true);
  assert.equal(p.onlineEnabled, false);
  assert.equal(p.stockRemaining, 0);
  assert.equal(p.lowStock, true);
  assert.equal(p.soldCount, 0);

  // 公开目录按 sortOrder 排序：store-pro(10) → dyn-manual-1(15) → chatgpt-plus(20)
  const catalog = await call(env, 'GET', '/api/store/catalog');
  assert.equal(catalog.status, 200, catalog.text);
  assert.equal(catalog.json.products.length, 8);
  const order = catalog.json.products.map((item) => item.skuId);
  assert.equal(order[0], 'store-pro');
  assert.equal(order[1], 'dyn-manual-1');
  assert.equal(order[2], 'chatgpt-plus');
  const pub = catalog.json.products.find((item) => item.skuId === 'dyn-manual-1');
  assert.deepEqual(Object.keys(pub).sort(), PUBLIC_PRODUCT_KEYS);
  assert.equal(pub.checkoutMode, 'manual');
  assert.equal(pub.priceCents, 19950);

  // 局部更新：只传 priceCents，其余字段保留
  const updated = await upsertProduct(env, { skuId: 'dyn-manual-1', priceCents: 18000 });
  assert.equal(updated.status, 200, updated.text);
  assert.equal(updated.json.created, false);
  assert.equal(updated.json.product.priceCents, 18000);
  assert.equal(updated.json.product.price, 180);
  assert.equal(updated.json.product.name, '动态人工商品');
  assert.equal(updated.json.product.memberPriceCents, 9900);
  assert.equal(updated.json.product.checkoutMode, 'manual');
  assert.deepEqual(updated.json.product.features, ['官方渠道', '人工核单']);
  assert.equal(updated.json.product.imageUrl, 'https://cdn.example.com/a.png');

  // 会员价置 0：公开视图回退到普通价
  const cleared = await upsertProduct(env, { skuId: 'dyn-manual-1', memberPriceCents: 0 });
  assert.equal(cleared.status, 200, cleared.text);
  assert.equal(cleared.json.product.memberPriceCents, 18000);
  assert.equal(cleared.json.product.memberPrice, 180);
  assert.equal(dbRow(env, "SELECT member_price_cents FROM store_products WHERE sku_id = 'dyn-manual-1'").member_price_cents, 0);

  // 上下架切换
  const offlined = await upsertProduct(env, { skuId: 'dyn-manual-1', active: 0 });
  assert.equal(offlined.status, 200, offlined.text);
  assert.equal(offlined.json.product.active, false);
  const catalogAfter = await call(env, 'GET', '/api/store/catalog');
  assert.equal(catalogAfter.json.products.length, 7);
  assert.equal(catalogAfter.json.products.find((item) => item.skuId === 'dyn-manual-1'), undefined);
  const adminList = await adminCall(env, '/api/admin/products/list', {});
  assert.equal(adminList.json.total, 8);
  assert.equal(adminList.json.products.find((item) => item.skuId === 'dyn-manual-1').active, false);
});

await test('金额字段优先级、featuresJson、布尔 0/1、图片 URL 白名单与负排序', async () => {
  const env = makeEnv();

  const p1 = await upsertProductOk(env, {
    skuId: 'dyn-price-1',
    name: '价格优先',
    priceCents: 100,
    price: '999',
    memberPriceCents: 0,
  });
  assert.equal(p1.priceCents, 100);
  assert.equal(p1.price, 1);
  assert.equal(p1.memberPriceCents, 100, 'memberPriceCents=0 时公开视图回退普通价');

  const p2 = await upsertProductOk(env, { skuId: 'dyn-price-zero', name: '零价', priceCents: 0 });
  assert.equal(p2.priceCents, 0);
  assert.equal(p2.price, 0);
  assert.equal(p2.memberPriceCents, 0);

  const p3 = await upsertProductOk(env, {
    skuId: 'dyn-feat',
    name: '特性商品',
    priceCents: 500,
    features: ['a', 'b', ' ', 'a'],
  });
  assert.deepEqual(p3.features, ['a', 'b', 'a'], 'features 清洗空白项并保持原顺序');

  // 传入 features 时忽略 featuresJson；仅传 featuresJson（非数组）则拒绝
  const p4 = await upsertProductOk(env, {
    skuId: 'dyn-feat-2',
    name: '特性优先',
    priceCents: 500,
    features: ['数组优先'],
    featuresJson: '["json忽略"]',
  });
  assert.deepEqual(p4.features, ['数组优先']);
  const p4b = await upsertProduct(env, { skuId: 'dyn-feat-2', featuresJson: '["仅json"]' });
  assertLegacyError(p4b, 400, 'INVALID_FEATURES');
  assert.equal(p4b.json.error, 'features 必须为字符串数组');

  // 文本字段超长按上限截断清洗（不报错）
  const p10 = await upsertProductOk(env, {
    skuId: 'dyn-limit',
    name: 'n'.repeat(121),
    subtitle: 's'.repeat(161),
    category: 'c'.repeat(41),
    badge: 'b'.repeat(61),
    promoTag: 'p'.repeat(61),
    description: 'd'.repeat(5001),
    accountInputLabel: 'l'.repeat(121),
    priceCents: 100,
  });
  assert.equal(p10.name.length, 120);
  assert.equal(p10.subtitle.length, 160);
  assert.equal(p10.category.length, 40);
  assert.equal(p10.badge.length, 60);
  assert.equal(p10.promoTag.length, 60);
  assert.equal(p10.description.length, 5000);
  assert.equal(p10.accountInputLabel.length, 120);

  const p5 = await upsertProductOk(env, {
    skuId: 'dyn-bool',
    name: '布尔',
    priceCents: 100,
    requiresAccountInput: 1,
    active: 1,
    checkoutMode: null,
  });
  assert.equal(p5.requiresAccountInput, true);
  assert.equal(p5.active, true);
  assert.equal(p5.checkoutMode, 'manual');
  const p6 = await upsertProductOk(env, { skuId: 'dyn-bool', requiresAccountInput: 0, active: false });
  assert.equal(p6.requiresAccountInput, false);
  assert.equal(p6.active, false);

  const p7 = await upsertProductOk(env, { skuId: 'dyn-cat', name: '类目', priceCents: 100, category: '   ' });
  assert.equal(p7.category, 'ai');

  const p8 = await upsertProductOk(env, {
    skuId: 'dyn-media-url',
    name: '媒体地址',
    priceCents: 100,
    imageUrl: '/api/store/media/abcdefgh1234',
    bundleTargetSku: 'chatgpt-plus',
    accountInputLabel: '',
    sortOrder: -5,
  });
  assert.equal(p8.imageUrl, '/api/store/media/abcdefgh1234');
  assert.equal(p8.bundleTargetSku, 'chatgpt-plus');
  assert.equal(p8.sortOrder, -5);
  const p9 = await upsertProductOk(env, { skuId: 'dyn-media-url', imageUrl: '' });
  assert.equal(p9.imageUrl, '');

  // 负排序排在最前
  const catalog = await call(env, 'GET', '/api/store/catalog');
  assert.equal(catalog.json.products[0].skuId, 'dyn-media-url');

  // 图片 URL 仅允许空、/api/store/media/<id> 或 https://
  for (const bad of [
    'http://cdn.example.com/a.png',
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
    '/api/store/media/short',
    '/api/store/media/abcdefgh1234/extra',
    '//cdn.example.com/a.png',
    'https://',
  ]) {
    const res = await upsertProduct(env, { skuId: 'dyn-media-url', imageUrl: bad });
    assertLegacyError(res, 400, 'INVALID_IMAGE_URL');
    assert.equal(res.json.error, 'imageUrl 仅支持空值、/api/store/media/<id> 或 https:// 地址', bad);
  }
  const tooLongUrl = await upsertProduct(env, {
    skuId: 'dyn-media-url',
    imageUrl: `https://cdn.example.com/${'a'.repeat(2050)}`,
  });
  assertLegacyError(tooLongUrl, 400, 'INVALID_IMAGE_URL');
  assert.equal(tooLongUrl.json.error, 'imageUrl 过长');
});

await test('商品 upsert 字段校验矩阵（旧信封 400 + 精确错误码与中文消息）', async () => {
  const env = makeEnv();
  assert.equal((await adminCall(env, '/api/admin/products/list', {})).status, 200);

  const expectErr = async (payload, code, messagePart) => {
    const res = await upsertProduct(env, payload);
    assertLegacyError(res, 400, code);
    if (messagePart) assert.ok(res.json.error.includes(messagePart), `期望包含「${messagePart}」，实际「${res.json.error}」`);
    return res;
  };

  // skuId
  await expectErr({}, 'MISSING_SKU', '缺少 skuId');
  await expectErr({ skuId: 123, name: 'x', priceCents: 1 }, 'MISSING_SKU');
  await expectErr({ skuId: '   ', name: 'x', priceCents: 1 }, 'MISSING_SKU');
  for (const badSku of ['A', 'a', '-bad', 'Bad_Upper', 'a b', 'ab.c', 'a'.repeat(49), '_abc']) {
    await expectErr({ skuId: badSku, name: 'x', priceCents: 1 }, 'INVALID_SKU_ID');
  }

  // name
  await expectErr({ skuId: 'matrix-bad' }, 'MISSING_NAME');
  await expectErr({ skuId: 'matrix-bad', name: null, priceCents: 1 }, 'MISSING_NAME');
  await expectErr({ skuId: 'matrix-bad', name: 123, priceCents: 1 }, 'INVALID_NAME');
  await expectErr({ skuId: 'matrix-bad', name: '', priceCents: 1 }, 'INVALID_NAME');
  await expectErr({ skuId: 'matrix-bad', name: '   ', priceCents: 1 }, 'INVALID_NAME');

  const base = { skuId: 'matrix-bad', name: '矩阵', priceCents: 100 };

  // 文本字段类型校验（超长由 sanitizeText 截断，另测）
  await expectErr({ ...base, subtitle: 5 }, 'INVALID_SUBTITLE', 'subtitle 必须为字符串');
  await expectErr({ ...base, category: 5 }, 'INVALID_CATEGORY', 'category 必须为字符串');
  await expectErr({ ...base, badge: 5 }, 'INVALID_BADGE', 'badge 必须为字符串');
  await expectErr({ ...base, promoTag: 5 }, 'INVALID_PROMO_TAG', 'promoTag 必须为字符串');
  await expectErr({ ...base, description: 5 }, 'INVALID_DESCRIPTION', 'description 必须为字符串');

  // features
  await expectErr({ ...base, features: 'a,b' }, 'INVALID_FEATURES', 'features 必须为字符串数组');
  await expectErr({ ...base, features: ['ok', 123] }, 'INVALID_FEATURES', 'features 必须为字符串数组');
  await expectErr({ ...base, features: Array.from({ length: 21 }, (_, i) => `f${i}`) }, 'INVALID_FEATURES', 'features 最多 20 项');
  await expectErr({ ...base, featuresJson: '{"a":1}' }, 'INVALID_FEATURES', 'features 必须为字符串数组');

  // imageUrl
  await expectErr({ ...base, imageUrl: 5 }, 'INVALID_IMAGE_URL', 'imageUrl 必须为字符串');

  // price / memberPrice / originalPrice
  await expectErr({ ...base, priceCents: '100' }, 'INVALID_PRICE');
  await expectErr({ ...base, priceCents: -1 }, 'INVALID_PRICE');
  await expectErr({ ...base, priceCents: 1.5 }, 'INVALID_PRICE');
  const noCents = { skuId: 'matrix-bad', name: '矩阵' };
  await expectErr({ ...noCents, price: '12.345' }, 'INVALID_PRICE', '必须为大于等于 0 且最多两位小数的金额（元）');
  await expectErr({ ...noCents, price: '-5' }, 'INVALID_PRICE');
  await expectErr({ ...noCents, price: '' }, 'INVALID_PRICE');
  await expectErr({ ...noCents, price: 1.234 }, 'INVALID_PRICE');
  await expectErr({ ...noCents }, 'INVALID_PRICE', '缺少 priceCents');
  await expectErr({ ...base, memberPriceCents: -1 }, 'INVALID_MEMBER_PRICE', 'memberPriceCents 必须为非负整数（单位：分）');
  await expectErr({ ...base, memberPriceCents: 'x' }, 'INVALID_MEMBER_PRICE');
  await expectErr({ ...base, memberPrice: '1.234' }, 'INVALID_MEMBER_PRICE');
  await expectErr({ ...base, originalPriceCents: 1.5 }, 'INVALID_ORIGINAL_PRICE', 'originalPriceCents 必须为非负整数（单位：分）');
  await expectErr({ ...base, originalPrice: 'abc' }, 'INVALID_ORIGINAL_PRICE');

  // 枚举
  await expectErr({ ...base, checkoutMode: 'pay' }, 'INVALID_CHECKOUT_MODE', 'checkoutMode 仅支持 online / manual / inquiry');
  await expectErr({ ...base, checkoutMode: 5 }, 'INVALID_CHECKOUT_MODE');
  await expectErr({ ...base, fulfillmentKind: 'instant_code' }, 'INVALID_FULFILLMENT_KIND', 'fulfillmentKind 仅支持 voucher_topup / membership_annual / manual_service / bundle_pro_plus_sku');
  await expectErr({ ...base, fulfillmentKind: 5 }, 'INVALID_FULFILLMENT_KIND');

  // bundleTargetSku
  await expectErr({ ...base, bundleTargetSku: 5 }, 'INVALID_BUNDLE_TARGET_SKU', 'bundleTargetSku 必须为字符串');
  await expectErr({ ...base, bundleTargetSku: 'Bad Sku' }, 'INVALID_BUNDLE_TARGET_SKU', 'bundleTargetSku 必须为空或合法 SKU');
  await expectErr({ ...base, bundleTargetSku: 'a'.repeat(49) }, 'INVALID_BUNDLE_TARGET_SKU');

  // requiresAccountInput / accountInputLabel
  await expectErr({ ...base, requiresAccountInput: 'yes' }, 'INVALID_REQUIRES_ACCOUNT_INPUT', 'requiresAccountInput 必须为布尔值');
  await expectErr({ ...base, requiresAccountInput: 2 }, 'INVALID_REQUIRES_ACCOUNT_INPUT');
  await expectErr({ ...base, accountInputLabel: 5 }, 'INVALID_ACCOUNT_INPUT_LABEL', 'accountInputLabel 必须为字符串');

  // stockThreshold / sortOrder / active
  for (const bad of [-1, 1.5, '5']) {
    await expectErr({ ...base, stockThreshold: bad }, 'INVALID_STOCK_THRESHOLD', 'stockThreshold 必须为非负整数');
  }
  await expectErr({ ...base, stockThreshold: 1000001 }, 'INVALID_STOCK_THRESHOLD', 'stockThreshold 过大');
  for (const bad of [1.5, '10', 1000001, -1000001]) {
    await expectErr({ ...base, sortOrder: bad }, 'INVALID_SORT_ORDER', 'sortOrder 必须为整数');
  }
  for (const bad of ['true', 2]) {
    await expectErr({ ...base, active: bad }, 'INVALID_ACTIVE', 'active 必须为布尔值');
  }

  // 全部失败后 matrix-bad 不应被创建
  assert.equal(dbRow(env, "SELECT COUNT(*) AS c FROM store_products WHERE sku_id = 'matrix-bad'").c, 0);
});

await test('删除商品：参数校验、404、历史订单 409 保护与联动清理 override', async () => {
  const env = makeEnv();
  assert.equal((await adminCall(env, '/api/admin/products/list', {})).status, 200);

  assertLegacyError(await adminCall(env, '/api/admin/products/delete', {}), 400, 'MISSING_SKU');
  assertLegacyError(await adminCall(env, '/api/admin/products/delete', { skuId: 123 }), 400, 'MISSING_SKU');
  assertLegacyError(await adminCall(env, '/api/admin/products/delete', { skuId: '  ' }), 400, 'MISSING_SKU');
  const missing = await adminCall(env, '/api/admin/products/delete', { skuId: 'no-such-product' });
  assertLegacyError(missing, 404, 'SKU_NOT_FOUND');
  assert.equal(missing.json.error, '商品不存在');

  await upsertProductOk(env, { skuId: 'dyn-del-1', name: '待删除', priceCents: 100 });
  assert.equal(dbRow(env, "SELECT COUNT(*) AS c FROM store_product_overrides WHERE sku_id = 'dyn-del-1'").c, 1);
  const deleted = await adminCall(env, '/api/admin/products/delete', { skuId: 'dyn-del-1' });
  assert.equal(deleted.status, 200, deleted.text);
  assert.deepEqual(deleted.json, { ok: true, skuId: 'dyn-del-1', deleted: true });
  assert.equal(dbRow(env, "SELECT COUNT(*) AS c FROM store_products WHERE sku_id = 'dyn-del-1'").c, 0);
  assert.equal(dbRow(env, "SELECT COUNT(*) AS c FROM store_product_overrides WHERE sku_id = 'dyn-del-1'").c, 0);

  // 有历史订单的商品禁止物理删除（即使订单仍 PENDING）
  const order = await manualOrder(env, {
    skuId: 'chatgpt-plus',
    quantity: 1,
    contact: 'del-guard',
    requestId: 'req-del-guard-1',
  });
  assert.equal(order.status, 200, order.text);
  const blocked = await adminCall(env, '/api/admin/products/delete', { skuId: 'chatgpt-plus' });
  assertLegacyError(blocked, 409, 'SKU_HAS_ORDERS');
  assert.equal(dbRow(env, "SELECT COUNT(*) AS c FROM store_products WHERE sku_id = 'chatgpt-plus'").c, 1);
});

/* -------------------------------------------------------------------------- */
/* 5. 显式保存后的收款模式 / 定价权威性                                           */
/* -------------------------------------------------------------------------- */

section('5. 动态收款模式 / 价格 / 上下架权威性（demo 与 production 开关）');

await test('未显式保存的种子商品保持旧目录行为：在线下单与人工下单并存', async () => {
  const env = makeEnv();
  const online = await onlineOrder(env, { skuId: 'chatgpt-plus', quantity: 1, contact: 'legacy-online' });
  assert.equal(online.status, 200, online.text);
  assert.equal(online.json.ok, true);
  assert.equal(online.json.mode, 'demo');
  assert.equal(online.json.amount, '168.00');
  assert.equal(online.json.unitPrice, '168.00');
  assert.equal(online.json.status, 'PENDING');
  assert.equal(online.json.payMethod, 'alipay_page_pay');
  assert.equal(online.json.isStorePro, false);
  assert.equal(online.json.subtotalCents, undefined);
  assert.ok(online.json.payFormHtml.includes('demo-pay-form'));

  const row = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', online.json.orderNo);
  assert.ok(row, '在线商店订单应登记进 D1');
  assert.equal(row.kind, 'online');
  assert.equal(row.sku_id, 'chatgpt-plus');
  assert.equal(row.status, 'PENDING');
  assert.equal(row.mode, 'demo');
  assert.equal(row.amount_cents, 16800);
  assert.equal(dbRow(env, 'SELECT COUNT(*) AS c FROM store_product_overrides').c, 0);

  const lookup = await lookupOrder(env, online.json.orderNo, online.json.queryToken);
  assert.equal(lookup.status, 200, lookup.text);
  assert.equal(lookup.json.status, 'PENDING');
  assert.equal(lookup.json.fulfillmentStatus, 'UNFULFILLED');
  assert.equal(lookup.json.amount, 168);

  const manual = await manualOrder(env, {
    skuId: 'chatgpt-plus',
    quantity: 1,
    contact: 'legacy-manual',
    requestId: 'req-s5-1',
  });
  assert.equal(manual.status, 200, manual.text);
  assert.equal(manual.json.amount, 168);
  assert.equal(manual.json.status, 'PENDING');
  assert.equal(dbRow(env, 'SELECT kind FROM store_orders WHERE order_id = ?', manual.json.orderId).kind, 'manual');

  const manualPro = await manualOrder(env, {
    skuId: 'store-pro',
    quantity: 1,
    contact: 'legacy-pro',
    requestId: 'req-s5-pro-1',
  });
  assert.equal(manualPro.status, 200, manualPro.text);
  assert.equal(manualPro.json.amount, 99);
});

await test('显式保存后 D1 权威：人工 ↔ 在线 ↔ 询价 ↔ 下架，错误分支按优先级返回', async () => {
  const env = makeEnv();
  const first = await upsertProduct(env, { skuId: 'chatgpt-plus', checkoutMode: 'manual' });
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.created, false, '种子商品已存在，upsert 为更新');
  assert.equal(first.json.product.checkoutMode, 'manual');
  assert.equal(dbRow(env, 'SELECT COUNT(*) AS c FROM store_product_overrides').c, 1);

  const deniedOnline = await onlineOrder(env, { skuId: 'chatgpt-plus', quantity: 1 });
  assertLegacyError(deniedOnline, 403, 'ONLINE_SKU_NOT_CONFIRMED');
  assert.equal(deniedOnline.json.error, '该商品仅支持人工核单，请使用人工接单入口');

  const manualOk = await manualOrder(env, {
    skuId: 'chatgpt-plus',
    quantity: 1,
    contact: 'explicit-manual',
    requestId: 'req-s5-2a',
  });
  assert.equal(manualOk.status, 200, manualOk.text);
  assert.equal(manualOk.json.amount, 168);

  // 切换为在线并更名：D1 名称/价格为权威
  const toOnline = await upsertProduct(env, {
    skuId: 'chatgpt-plus',
    checkoutMode: 'online',
    priceCents: 16800,
    memberPriceCents: 13800,
    name: 'ChatGPT Plus 官方代充',
  });
  assert.equal(toOnline.status, 200, toOnline.text);
  const onlineOk = await onlineOrder(env, { skuId: 'chatgpt-plus', quantity: 1, contact: 'explicit-online' });
  assert.equal(onlineOk.status, 200, onlineOk.text);
  assert.equal(onlineOk.json.ok, true);
  assert.equal(onlineOk.json.skuTitle, 'ChatGPT Plus 官方代充');
  assert.equal(onlineOk.json.skuName, 'ChatGPT Plus 官方代充');
  assert.equal(onlineOk.json.amount, '168.00');
  assert.equal(onlineOk.json.unitPrice, '168.00');
  assert.equal(onlineOk.json.mode, 'demo');

  const deniedManual = await manualOrder(env, {
    skuId: 'chatgpt-plus',
    quantity: 1,
    requestId: 'req-s5-2b',
  });
  assertContractError(deniedManual, 403, 'ONLINE_SKU_NOT_CONFIRMED');
  assert.equal(deniedManual.json.error, '该商品仅支持在线支付下单，请使用在线支付入口');

  // 切换为询价
  const toInquiry = await upsertProduct(env, { skuId: 'chatgpt-plus', checkoutMode: 'inquiry' });
  assert.equal(toInquiry.status, 200, toInquiry.text);
  const inquiryOnline = await onlineOrder(env, { skuId: 'chatgpt-plus', quantity: 1 });
  assertLegacyError(inquiryOnline, 403, 'SKU_INQUIRY_ONLY');
  assert.equal(inquiryOnline.json.error, '该商品仅支持询价，暂不支持直接下单');
  const inquiryManual = await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, requestId: 'req-s5-2c' });
  assertContractError(inquiryManual, 403, 'SKU_INQUIRY_ONLY');
  assert.equal(inquiryManual.json.error, '该商品仅支持询价，暂不支持直接下单');

  // 下架
  const toOffline = await upsertProduct(env, { skuId: 'chatgpt-plus', active: false });
  assert.equal(toOffline.status, 200, toOffline.text);
  const catalog = await call(env, 'GET', '/api/store/catalog');
  assert.equal(catalog.json.products.length, 6);
  assert.equal(catalog.json.products.find((p) => p.skuId === 'chatgpt-plus'), undefined);
  const adminList = await adminCall(env, '/api/admin/products/list', {});
  assert.equal(adminList.json.total, 7);
  assert.equal(adminList.json.products.find((p) => p.skuId === 'chatgpt-plus').active, false);

  const offlineOnline = await onlineOrder(env, { skuId: 'chatgpt-plus', quantity: 1 });
  assertLegacyError(offlineOnline, 400, 'SKU_INACTIVE');
  assert.equal(offlineOnline.json.error, '商品已下架，暂不可购买');
  const offlineManual = await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, requestId: 'req-s5-2d' });
  assertContractError(offlineManual, 400, 'SKU_INACTIVE');
  assert.equal(offlineManual.json.error, '商品已下架，暂不可购买');
});

await test('自定义显式商品上架即生效：inquiry / online / manual 分支 + 目录 onlineEnabled 受总开关约束', async () => {
  const env = makeEnv();

  const onlineProd = await upsertProductOk(env, {
    skuId: 'dyn-online',
    name: '动态在线商品',
    priceCents: 5000,
    memberPriceCents: 4000,
    originalPriceCents: 6000,
    checkoutMode: 'online',
    fulfillmentKind: 'voucher_topup',
    sortOrder: 5,
  });
  assert.equal(onlineProd.checkoutMode, 'online');
  assert.equal(onlineProd.onlineEnabled, false, 'demo 环境未开 PUBLIC 开关时 onlineEnabled 仍为 false');

  const catalog = await call(env, 'GET', '/api/store/catalog');
  assert.equal(catalog.json.products[0].skuId, 'dyn-online');
  assert.equal(catalog.json.products[0].checkoutMode, 'online');
  assert.equal(catalog.json.products[0].onlineEnabled, false);
  assert.equal(catalog.json.products[0].price, 50);
  assert.equal(catalog.json.products[0].memberPrice, 40);
  assert.equal(catalog.json.products[0].originalPrice, 60);

  const online = await onlineOrder(env, { skuId: 'dyn-online', quantity: 1, contact: 'dyn-buyer' });
  assert.equal(online.status, 200, online.text);
  assert.equal(online.json.ok, true);
  assert.equal(online.json.amount, '50.00');
  assert.equal(online.json.unitPrice, '50.00');
  assert.equal(online.json.skuTitle, '动态在线商品');
  assert.equal(online.json.mode, 'demo');
  assert.equal(online.json.bizType, 'store');
  assert.ok(online.json.payRedirectUrl.includes('/api/orders/pay?orderNo='));
  assert.equal(online.json.subtotalCents, undefined);

  const manualDenied = await manualOrder(env, { skuId: 'dyn-online', quantity: 1, requestId: 'req-s5-3a' });
  assertContractError(manualDenied, 403, 'ONLINE_SKU_NOT_CONFIRMED');
  assert.equal(manualDenied.json.error, '该商品仅支持在线支付下单，请使用在线支付入口');

  // 询价
  await upsertProductOk(env, { skuId: 'dyn-inquiry', name: '动态询价商品', priceCents: 800, checkoutMode: 'inquiry' });
  const inquiryOnline = await onlineOrder(env, { skuId: 'dyn-inquiry', quantity: 1 });
  assertLegacyError(inquiryOnline, 403, 'SKU_INQUIRY_ONLY');
  const inquiryManual = await manualOrder(env, { skuId: 'dyn-inquiry', quantity: 1, requestId: 'req-s5-3b' });
  assertContractError(inquiryManual, 403, 'SKU_INQUIRY_ONLY');
  const catalog2 = await call(env, 'GET', '/api/store/catalog');
  assert.equal(catalog2.json.products.find((p) => p.skuId === 'dyn-inquiry').checkoutMode, 'inquiry');

  // 人工
  await upsertProductOk(env, {
    skuId: 'dyn-offline',
    name: '动态人工商品',
    priceCents: 1200,
    checkoutMode: 'manual',
    fulfillmentKind: 'manual_service',
  });
  const manualOnline = await onlineOrder(env, { skuId: 'dyn-offline', quantity: 1 });
  assertLegacyError(manualOnline, 403, 'ONLINE_SKU_NOT_CONFIRMED');
  assert.equal(manualOnline.json.error, '该商品仅支持人工核单，请使用人工接单入口');
  const manualOk = await manualOrder(env, {
    skuId: 'dyn-offline',
    quantity: 1,
    contact: 'dyn-manual-buyer',
    requestId: 'req-s5-3c',
  });
  assert.equal(manualOk.status, 200, manualOk.text);
  assert.equal(manualOk.json.amount, 12);
  const meta = dbRow(env, 'SELECT * FROM store_order_meta WHERE order_id = ?', manualOk.json.orderId);
  assert.equal(meta.fulfillment_kind, 'manual_service');
  assert.equal(
    dbRow(env, 'SELECT fulfillment_kind FROM store_orders WHERE order_id = ?', manualOk.json.orderId).fulfillment_kind,
    'voucher_topup',
    '旧 CHECK 列映射为 voucher_topup'
  );
});

await test('生产环境：online 显式商品受 PUBLIC_STORE_ONLINE_ENABLED 开关控制；开启后生成真实支付宝表单', async () => {
  // 开关关闭：显式 online 商品仍被拒绝
  const envProdOff = makeProdEnv({ PUBLIC_STORE_ONLINE_ENABLED: 'false' });
  await upsertProductOk(envProdOff, {
    skuId: 'dyn-online',
    name: '生产在线商品',
    priceCents: 5000,
    checkoutMode: 'online',
  });
  const offRes = await onlineOrder(envProdOff, { skuId: 'dyn-online', quantity: 1 });
  assertLegacyError(offRes, 403, 'ONLINE_SKU_NOT_CONFIRMED');
  assert.equal(offRes.json.error, '线上支付总开关未开启，暂不可在线下单');

  // 开关开启：生产真实网关表单
  const envProdOn = makeProdEnv();
  await upsertProductOk(envProdOn, {
    skuId: 'dyn-online',
    name: '生产在线商品',
    priceCents: 5000,
    checkoutMode: 'online',
  });
  const catalog = await call(envProdOn, 'GET', '/api/store/catalog');
  assert.equal(catalog.json.onlineGlobalEnabled, true);
  assert.equal(catalog.json.products.find((p) => p.skuId === 'dyn-online').onlineEnabled, true);
  const onRes = await onlineOrder(envProdOn, { skuId: 'dyn-online', quantity: 1, contact: 'prod-buyer' });
  assert.equal(onRes.status, 200, onRes.text);
  assert.equal(onRes.json.ok, true);
  assert.equal(onRes.json.mode, 'production');
  assert.equal(onRes.json.amount, '50.00');
  assert.equal(onRes.json.payMethod, 'alipay_page_pay');
  assert.ok(onRes.json.payFormHtml.includes('<form'), '应输出自动提交表单');
  assert.ok(onRes.json.payFormHtml.includes('openapi.alipay.com'), '应指向支付宝生产网关');
  assert.equal(onRes.json.payFormHtml.includes('demo-confirm'), false);
});

await test('生产环境旧目录兼容分支：未确认白名单默认拒绝，显式确认后放行', async () => {
  const envNoList = makeProdEnv();
  const denied = await onlineOrder(envNoList, { skuId: 'chatgpt-plus', quantity: 1 });
  assertLegacyError(denied, 403, 'ONLINE_SKU_NOT_CONFIRMED');
  assert.equal(denied.json.error, '该商品尚未确认开放线上支付，请使用人工接单');

  const envAllow = makeProdEnv({ STORE_ONLINE_CONFIRMED_SKUS: 'chatgpt-plus' });
  const allowed = await onlineOrder(envAllow, { skuId: 'chatgpt-plus', quantity: 1, contact: 'prod-legacy' });
  assert.equal(allowed.status, 200, allowed.text);
  assert.equal(allowed.json.ok, true);
  assert.equal(allowed.json.mode, 'production');
  assert.equal(allowed.json.amount, '168.00');
  assert.equal(allowed.json.skuTitle, 'ChatGPT Plus 官方月度代充');
  assert.ok(allowed.json.payFormHtml.includes('openapi.alipay.com'));

  // 白名单外商品仍拒绝
  const deniedOther = await onlineOrder(envAllow, { skuId: 'claude-pro', quantity: 1 });
  assertLegacyError(deniedOther, 403, 'ONLINE_SKU_NOT_CONFIRMED');
});

await test('显式在线/人工下单参数边界：数量、账号信息、期望金额、bizType、优惠码/会员凭证类型', async () => {
  const env = makeEnv();
  await upsertProductOk(env, { skuId: 'dyn-online', name: '动态在线商品', priceCents: 5000, checkoutMode: 'online' });
  await upsertProductOk(env, { skuId: 'dyn-offline', name: '动态人工商品', priceCents: 1200, checkoutMode: 'manual' });

  // 年卡每单 1 份（显式 store-pro 设为 online）
  await upsertProductOk(env, { skuId: 'store-pro', checkoutMode: 'online' });
  const tooMany = await onlineOrder(env, { skuId: 'store-pro', quantity: 2 });
  assertLegacyError(tooMany, 400, 'INVALID_QUANTITY');
  assert.equal(tooMany.json.error, '年卡会员每单仅限购买 1 份');

  // accountInfo 类型/长度（在线）
  const badAcctOnline = await onlineOrder(env, { skuId: 'dyn-online', quantity: 1, accountInfo: 123 });
  assertLegacyError(badAcctOnline, 400, 'INVALID_ACCOUNT_INFO');
  assert.equal(badAcctOnline.json.error, 'accountInfo 必须为字符串');
  const longAcctOnline = await onlineOrder(env, { skuId: 'dyn-online', quantity: 1, accountInfo: 'a'.repeat(801) });
  assertLegacyError(longAcctOnline, 400, 'INVALID_ACCOUNT_INFO');
  assert.equal(longAcctOnline.json.error, 'accountInfo 不能超过 200 字符');

  // accountInfo（人工，契约接口无外层 ok）
  const badAcctManual = await manualOrder(env, {
    skuId: 'dyn-offline',
    quantity: 1,
    requestId: 'req-s5-4a',
    accountInfo: 123,
  });
  assertContractError(badAcctManual, 400, 'INVALID_ACCOUNT_INFO');
  const longAcctManual = await manualOrder(env, {
    skuId: 'dyn-offline',
    quantity: 1,
    requestId: 'req-s5-4b',
    accountInfo: 'a'.repeat(801),
  });
  assertContractError(longAcctManual, 400, 'INVALID_ACCOUNT_INFO');

  // 500 字符合法输入截断保存为 200
  const acctOrder = await manualOrder(env, {
    skuId: 'dyn-offline',
    quantity: 1,
    contact: 'acct-buyer',
    requestId: 'req-s5-4c',
    accountInfo: `  ${'a'.repeat(500)}  `,
  });
  assert.equal(acctOrder.status, 200, acctOrder.text);
  const ordersView = await adminOrders(env, { orderId: acctOrder.json.orderId });
  assert.equal(ordersView.status, 200, ordersView.text);
  assert.equal(ordersView.json.orders[0].accountInfo, 'a'.repeat(200));
  assert.equal(
    dbRow(env, 'SELECT fulfillment_note FROM store_orders WHERE order_id = ?', acctOrder.json.orderId).fulfillment_note,
    'a'.repeat(200)
  );

  // 优惠码 / 会员凭证类型
  const badCouponOnline = await onlineOrder(env, { skuId: 'dyn-online', quantity: 1, couponCode: 123 });
  assertLegacyError(badCouponOnline, 400, 'COUPON_INVALID');
  assert.equal(badCouponOnline.json.error, 'couponCode 必须为字符串');
  const badCouponManual = await manualOrder(env, { skuId: 'dyn-offline', quantity: 1, requestId: 'req-s5-4d', couponCode: 123 });
  assertContractError(badCouponManual, 400, 'INVALID_COUPON_CODE');
  assert.equal(badCouponManual.json.error, 'couponCode 必须为字符串');
  const badProofManual = await manualOrder(env, { skuId: 'dyn-offline', quantity: 1, requestId: 'req-s5-4e', memberProof: 123 });
  assertContractError(badProofManual, 400, 'INVALID_MEMBER_PROOF');
  assert.equal(badProofManual.json.error, 'memberProof 必须为字符串');
  const badProofOnline = await onlineOrder(env, { skuId: 'dyn-online', quantity: 1, memberProof: 123 });
  assertLegacyError(badProofOnline, 403, 'INVALID_MEMBER_PROOF');

  // bizType
  const badBiz = await onlineOrder(env, { skuId: 'dyn-online', quantity: 1, bizType: 'vip' });
  assertLegacyError(badBiz, 400, 'INVALID_BIZ_TYPE');
  assert.equal(badBiz.json.error, 'bizType 必须为 membership 或 store');
  const mismatchBiz = await onlineOrder(env, { skuId: 'dyn-online', quantity: 1, bizType: 'membership' });
  assertLegacyError(mismatchBiz, 400, 'BIZ_TYPE_MISMATCH');
  assert.ok(mismatchBiz.json.error.includes('与传入 bizType=membership 不一致'));

  // expectedAmount
  const emptyExpectedOnline = await onlineOrder(env, { skuId: 'dyn-online', quantity: 1, expectedAmount: '' });
  assert.equal(emptyExpectedOnline.status, 200, emptyExpectedOnline.text);
  const okExpectedOnline = await onlineOrder(env, { skuId: 'dyn-online', quantity: 1, expectedAmount: '50.00' });
  assert.equal(okExpectedOnline.status, 200, okExpectedOnline.text);
  const mismatchOnline = await onlineOrder(env, { skuId: 'dyn-online', quantity: 1, expectedAmount: '90' });
  assertLegacyError(mismatchOnline, 409, 'EXPECTED_AMOUNT_MISMATCH');
  assert.equal(mismatchOnline.json.error, '订单应付金额 50.00 元与 expectedAmount 90.00 元不一致');
  const zeroExpectedOnline = await onlineOrder(env, { skuId: 'dyn-online', quantity: 1, expectedAmount: '0' });
  assertLegacyError(zeroExpectedOnline, 400, 'INVALID_EXPECTED_AMOUNT');

  const emptyExpectedManual = await manualOrder(env, {
    skuId: 'dyn-offline',
    quantity: 1,
    requestId: 'req-s5-4f',
    expectedAmount: '',
  });
  assertContractError(emptyExpectedManual, 400, 'INVALID_EXPECTED_AMOUNT');
  const mismatchManual = await manualOrder(env, {
    skuId: 'dyn-offline',
    quantity: 1,
    requestId: 'req-s5-4g',
    expectedAmount: '99',
  });
  assertContractError(mismatchManual, 409, 'EXPECTED_AMOUNT_MISMATCH');
  assert.equal(mismatchManual.json.error, '订单应付金额 12.00 元与 expectedAmount 99.00 元不一致');
  const okExpectedManual = await manualOrder(env, {
    skuId: 'dyn-offline',
    quantity: 1,
    requestId: 'req-s5-4h',
    expectedAmount: '12.00',
  });
  assert.equal(okExpectedManual.status, 200, okExpectedManual.text);
  assert.equal(okExpectedManual.json.amount, 12);

  // 主站会员 SKU 不能使用商店优惠券 / 人工接单入口
  const memberCoupon = await onlineOrder(env, { skuId: 'pro-annual', quantity: 1, couponCode: 'ANYCODE1' });
  assertLegacyError(memberCoupon, 400, 'COUPON_INVALID');
  assert.equal(memberCoupon.json.error, '优惠券仅支持商店商品使用');
  const memberManual = await manualOrder(env, { skuId: 'pro-annual', quantity: 1, requestId: 'req-s5-4i' });
  assertContractError(memberManual, 400, 'STORE_SKU_REQUIRED');
  assert.equal(memberManual.json.error, '人工接单仅支持商店商品');
});

/* -------------------------------------------------------------------------- */
/* 6. 媒体上传（JSON Base64 / 原始二进制）与安全下发                             */
/* -------------------------------------------------------------------------- */

section('6. 媒体上传魔数校验 / 大小上限 / 安全响应头 / 产品图片流程');

const mediaUploadJson = (env, body, options = {}) =>
  adminCall(env, '/api/admin/media/upload', body, options);
const mediaUploadRaw = (env, bytes, headers = {}, options = {}) =>
  adminCall(env, '/api/admin/media/upload', undefined, { rawBody: bytes, headers, ...options });
const mediaDataUrl = (bytes, mime = 'image/png') => `data:${mime};base64,${toBase64(bytes)}`;

await test('JSON Base64 上传：四种格式魔数识别、data URL/声明类型、精确响应与 KV 编码', async () => {
  const env = makeEnv();
  const fixtures = [
    [PNG_BYTES, 'image/png'],
    [JPEG_BYTES, 'image/jpeg'],
    [WEBP_BYTES, 'image/webp'],
    [GIF_BYTES, 'image/gif'],
    [GIF87_BYTES, 'image/gif'],
  ];
  const uploaded = [];
  for (const [bytes, expectedType] of fixtures) {
    const res = await mediaUploadJson(env, { dataBase64: toBase64(bytes) });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(Object.keys(res.json).sort(), ['contentType', 'id', 'ok', 'size', 'url']);
    assert.equal(res.json.ok, true);
    assert.match(res.json.id, /^[a-f0-9]{32}$/);
    assert.equal(res.json.url, `/api/store/media/${res.json.id}`);
    assert.equal(res.json.contentType, expectedType);
    assert.equal(res.json.size, bytes.length);
    const stored = env.STORE_KV.store.get(`media:${res.json.id}`);
    assert.ok(stored, '应写入 KV media:<id>');
    assert.equal(stored.value, `CCMEDIA1:${toBase64(bytes)}`);
    assert.equal(stored.expiresAt, 0, '媒体不应设置过期时间');
    uploaded.push({ ...res.json, bytes });
  }

  // data URL 前缀（含空白换行）+ 声明类型覆盖
  const b64 = toBase64(WEBP_BYTES);
  const withDataUrl = await mediaUploadJson(env, { dataBase64: `data:image/webp;base64,${b64.slice(0, 12)}\n ${b64.slice(12)}` });
  assert.equal(withDataUrl.status, 200, withDataUrl.text);
  assert.equal(withDataUrl.json.contentType, 'image/webp');
  const decodedStored = fromBase64(env.STORE_KV.store.get(`media:${withDataUrl.json.id}`).value.slice('CCMEDIA1:'.length));
  assert.deepEqual([...decodedStored], [...WEBP_BYTES], '空白字符应被剥离并还原原始字节');

  // data URL 类型与实际一致可接受；contentType 字段覆盖 data URL 声明但仍须与魔数一致
  const dataUrlPng = await mediaUploadJson(env, { dataBase64: mediaDataUrl(PNG_BYTES, 'image/png') });
  assert.equal(dataUrlPng.status, 200, dataUrlPng.text);
  const overrideOk = await mediaUploadJson(env, {
    dataBase64: mediaDataUrl(PNG_BYTES, 'image/jpeg'),
    contentType: 'image/png',
  });
  assert.equal(overrideOk.status, 200, overrideOk.text);
  assert.equal(overrideOk.json.contentType, 'image/png');

  // 声明类型与实际文件头不一致
  const mismatch = await mediaUploadJson(env, { dataBase64: toBase64(PNG_BYTES), contentType: 'image/jpeg' });
  assertLegacyError(mismatch, 400, 'UNSUPPORTED_MEDIA_TYPE');
  assert.equal(mismatch.json.error, '图片声明类型与实际文件头不一致');
  const mismatchDataUrl = await mediaUploadJson(env, { dataBase64: mediaDataUrl(PNG_BYTES, 'image/gif') });
  assertLegacyError(mismatchDataUrl, 400, 'UNSUPPORTED_MEDIA_TYPE');
  assert.equal(mismatchDataUrl.json.error, '图片声明类型与实际文件头不一致');

  // application/octet-stream 声明不参与一致性判断
  const octet = await mediaUploadJson(env, { dataBase64: toBase64(JPEG_BYTES), contentType: 'application/octet-stream' });
  assert.equal(octet.status, 200, octet.text);
  assert.equal(octet.json.contentType, 'image/jpeg');

  // 允许的 contentType 字段带参数会被截取根类型
  const withParam = await mediaUploadJson(env, {
    dataBase64: toBase64(GIF_BYTES),
    contentType: 'image/gif; charset=binary',
  });
  assert.equal(withParam.status, 200, withParam.text);
  assert.equal(withParam.json.contentType, 'image/gif');

  // 后续上传不应互相覆盖
  const ids = new Set(uploaded.map((item) => item.id));
  assert.equal(ids.size, uploaded.length);
});

await test('JSON Base64 上传：危险声明类型、SVG/HTML 内容、非法 Base64 与参数校验', async () => {
  const env = makeEnv();
  const expectJsonErr = async (body, status, code, messagePart) => {
    const res = await mediaUploadJson(env, body);
    assertLegacyError(res, status, code);
    if (messagePart) assert.ok(res.json.error.includes(messagePart), `实际「${res.json.error}」`);
    return res;
  };

  // 声明的危险/不支持类型（即使内容是合法 PNG 也拒绝）
  for (const badType of ['image/svg+xml', 'text/html', 'application/xhtml+xml', 'text/plain', 'image/bmp', 'image/jpg', 'application/pdf']) {
    await expectJsonErr(
      { dataBase64: toBase64(PNG_BYTES), contentType: badType },
      400,
      'UNSUPPORTED_MEDIA_TYPE',
      '仅支持 PNG / JPEG / WebP / GIF 图片'
    );
    await expectJsonErr(
      { dataBase64: mediaDataUrl(PNG_BYTES, badType) },
      400,
      'UNSUPPORTED_MEDIA_TYPE',
      '仅支持 PNG / JPEG / WebP / GIF 图片'
    );
  }

  // SVG / HTML 魔数拒绝
  for (const bytes of [SVG_BYTES, HTML_BYTES, utf8('<html><script>alert(1)</script></html>'), new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7])]) {
    await expectJsonErr(
      { dataBase64: toBase64(bytes) },
      400,
      'UNSUPPORTED_MEDIA_TYPE',
      '图片文件头校验失败：仅支持 PNG / JPEG / WebP / GIF（禁止 SVG / HTML）'
    );
  }
  // 合法 Base64 但解码后字节不足/未知魔数
  await expectJsonErr({ dataBase64: 'AAAA' }, 400, 'UNSUPPORTED_MEDIA_TYPE', '图片文件头校验失败');

  // dataBase64 缺失或类型错误
  await expectJsonErr({}, 400, 'MISSING_MEDIA_DATA', '缺少图片数据 dataBase64');
  await expectJsonErr({ dataBase64: '' }, 400, 'MISSING_MEDIA_DATA');
  await expectJsonErr({ dataBase64: '   ' }, 400, 'MISSING_MEDIA_DATA');
  await expectJsonErr({ dataBase64: 123 }, 400, 'MISSING_MEDIA_DATA');
  await expectJsonErr({ dataBase64: null }, 400, 'MISSING_MEDIA_DATA');

  // 非法 Base64
  for (const badB64 of ['!!!', 'a', 'ab=c', 'abc$def', '====', 'data:image/png;base64,!!!', 'data:image/png;base64,']) {
    const res = await mediaUploadJson(env, { dataBase64: badB64 });
    assertLegacyError(res, 400, 'INVALID_MEDIA_DATA');
    assert.equal(res.json.error, 'dataBase64 不是合法 Base64', badB64);
  }

  // JSON 解析与对象形状（原始请求体）
  const jsonHeaders = { 'Content-Type': 'application/json' };
  const badJson = await adminCall(env, '/api/admin/media/upload', undefined, {
    rawBody: '{bad json',
    headers: jsonHeaders,
  });
  assertLegacyError(badJson, 400, 'INVALID_JSON');
  assert.equal(badJson.json.error, '请求体不是合法 JSON');

  for (const badBody of [[1, 2], 'text', 123, null, true]) {
    const res = await mediaUploadJson(env, badBody);
    assertLegacyError(res, 400, 'INVALID_BODY');
    assert.equal(res.json.error, '请求体必须为 JSON 对象');
  }

  // 空 JSON 请求体按 {} 处理 → 缺少 dataBase64
  const emptyJson = await adminCall(env, '/api/admin/media/upload', undefined, {
    rawBody: '   ',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
  assertLegacyError(emptyJson, 400, 'MISSING_MEDIA_DATA');

  // 失败上传不写入任何 KV
  assert.equal(env.STORE_KV.store.size, 0);
});

await test('JSON 上传大小限制：3 MB 文本上限与 1.5 MB 解码上限（413 MEDIA_TOO_LARGE）', async () => {
  const env = makeEnv();

  const hugeText = await adminCall(env, '/api/admin/media/upload', undefined, {
    rawBody: `{"dataBase64":"${'A'.repeat(3 * 1024 * 1024)}"}`,
    headers: { 'Content-Type': 'application/json' },
  });
  assertLegacyError(hugeText, 413, 'MEDIA_TOO_LARGE');
  assert.equal(hugeText.json.error, '图片数据过大（上限 1.5 MB）');

  const tooBig = new Uint8Array(MAX_MEDIA_BYTES + 1);
  tooBig.set(PNG_BYTES);
  const tooBigRes = await mediaUploadJson(env, { dataBase64: toBase64(tooBig) });
  assertLegacyError(tooBigRes, 413, 'MEDIA_TOO_LARGE');
  assert.equal(tooBigRes.json.error, '图片超过 1.5 MB 上限');

  // 恰好 1.5 MB（JSON 路径）应成功
  const exact = new Uint8Array(MAX_MEDIA_BYTES);
  exact.set(PNG_BYTES);
  const exactRes = await mediaUploadJson(env, { dataBase64: toBase64(exact) });
  assert.equal(exactRes.status, 200, exactRes.text);
  assert.equal(exactRes.json.size, MAX_MEDIA_BYTES);
  assert.equal(exactRes.json.contentType, 'image/png');
  const serve = await call(env, 'GET', exactRes.json.url);
  assert.equal(serve.status, 200);
  assert.equal(serve.bytes.length, MAX_MEDIA_BYTES);
  assert.match(serve.headers.get('content-type'), /^image\/png/);
});

await test('原始二进制上传：内容类型忽略（危险类型前置拒绝）、空体、1.5 MB 边界、无 Content-Type', async () => {
  const env = makeEnv();
  const expectRawErr = async (bytes, headers, status, code, messagePart) => {
    const res = await mediaUploadRaw(env, bytes, headers);
    assertLegacyError(res, status, code);
    if (messagePart) assert.ok(res.json.error.includes(messagePart), `实际「${res.json.error}」`);
    return res;
  };

  // 正常上传各类图片
  for (const [bytes, headerType, expectedType] of [
    [PNG_BYTES, 'image/png', 'image/png'],
    [JPEG_BYTES, 'image/jpeg', 'image/jpeg'],
    [GIF87_BYTES, 'image/gif', 'image/gif'],
    [WEBP_BYTES, 'image/webp', 'image/webp'],
  ]) {
    const res = await mediaUploadRaw(env, bytes, { 'Content-Type': headerType });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.contentType, expectedType);
    assert.equal(res.json.size, bytes.length);
  }

  // 原始分支不校验声明的图片类型，以真实魔数为准
  const declaredWrong = await mediaUploadRaw(env, PNG_BYTES, { 'Content-Type': 'image/jpeg' });
  assert.equal(declaredWrong.status, 200, declaredWrong.text);
  assert.equal(declaredWrong.json.contentType, 'image/png');

  // 无 Content-Type / octet-stream / 带参数类型
  const noType = await mediaUploadRaw(env, JPEG_BYTES, {});
  assert.equal(noType.status, 200, noType.text);
  assert.equal(noType.json.contentType, 'image/jpeg');
  const octet = await mediaUploadRaw(env, GIF_BYTES, { 'Content-Type': 'application/octet-stream' });
  assert.equal(octet.status, 200, octet.text);
  const paramType = await mediaUploadRaw(env, WEBP_BYTES, { 'Content-Type': 'image/png; charset=binary' });
  assert.equal(paramType.status, 200, paramType.text);
  assert.equal(paramType.json.contentType, 'image/webp');

  // 危险/文本 Content-Type 前置拒绝（即便字节是合法 PNG）
  for (const badType of [
    'image/svg+xml',
    'text/html',
    'text/html; charset=utf-8',
    'application/xhtml+xml',
    'text/plain',
    'text/css',
    'text/javascript',
  ]) {
    await expectRawErr(PNG_BYTES, { 'Content-Type': badType }, 400, 'UNSUPPORTED_MEDIA_TYPE', '仅支持 PNG / JPEG / WebP / GIF 图片');
  }

  // 危险内容伪装为图片/二进制类型 → 魔数拒绝
  await expectRawErr(SVG_BYTES, { 'Content-Type': 'image/png' }, 400, 'UNSUPPORTED_MEDIA_TYPE', '图片文件头校验失败');
  await expectRawErr(HTML_BYTES, { 'Content-Type': 'application/octet-stream' }, 400, 'UNSUPPORTED_MEDIA_TYPE', '图片文件头校验失败');
  await expectRawErr(SVG_BYTES, {}, 400, 'UNSUPPORTED_MEDIA_TYPE', '图片文件头校验失败');

  // 空请求体
  const empty = await mediaUploadRaw(env, new Uint8Array(0), { 'Content-Type': 'application/octet-stream' });
  assertLegacyError(empty, 400, 'EMPTY_MEDIA');
  assert.equal(empty.json.error, '图片内容为空');

  // 超过 1.5 MB 拒绝；恰好 1.5 MB 接受
  const tooBig = new Uint8Array(MAX_MEDIA_BYTES + 1);
  tooBig.set(PNG_BYTES);
  await expectRawErr(tooBig, { 'Content-Type': 'image/png' }, 413, 'MEDIA_TOO_LARGE', '图片超过 1.5 MB 上限');

  const exact = new Uint8Array(MAX_MEDIA_BYTES);
  exact.set(GIF87_BYTES);
  const exactRes = await mediaUploadRaw(env, exact, { 'Content-Type': 'image/gif' });
  assert.equal(exactRes.status, 200, exactRes.text);
  assert.equal(exactRes.json.size, MAX_MEDIA_BYTES);
  assert.equal(exactRes.json.contentType, 'image/gif');
  const serve = await call(env, 'GET', exactRes.json.url);
  assert.equal(serve.status, 200);
  assert.equal(serve.bytes.length, MAX_MEDIA_BYTES);
  assert.equal(serve.headers.get('content-type'), 'image/gif');
});

await test('GET/HEAD /api/store/media/:id 精确安全响应头、字节透传、非法/损坏 404 与 405', async () => {
  const env = makeEnv();
  const uploaded = (await mediaUploadJson(env, { dataBase64: toBase64(PNG_BYTES) })).json;

  // GET 无需鉴权、无 Origin
  const got = await call(env, 'GET', uploaded.url);
  assert.equal(got.status, 200);
  assert.equal(got.headers.get('content-type'), 'image/png');
  assert.equal(got.headers.get('content-length'), String(PNG_BYTES.length));
  assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(got.headers.get('content-security-policy'), "default-src 'none'");
  assert.equal(got.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.deepEqual([...got.bytes], [...PNG_BYTES], '应逐字节返回原图');

  // 带允许来源仍返回同样的头；带跨站 Origin 为公开只读图片，不反射 ACAO
  const allowedOriginRes = await call(env, 'GET', uploaded.url, { origin: ALLOWED_ORIGIN });
  assert.equal(allowedOriginRes.status, 200);
  assert.equal(allowedOriginRes.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
  const evilOriginRes = await call(env, 'GET', uploaded.url, { origin: EVIL_ORIGIN });
  assert.equal(evilOriginRes.status, 200);
  assert.equal(evilOriginRes.headers.get('access-control-allow-origin'), null);
  assert.equal(evilOriginRes.headers.get('vary'), 'Origin');

  // HEAD：同样的头、空体
  const head = await call(env, 'HEAD', uploaded.url);
  assert.equal(head.status, 200);
  assert.equal(head.bytes.length, 0);
  assert.equal(head.headers.get('content-type'), 'image/png');
  assert.equal(head.headers.get('content-length'), String(PNG_BYTES.length));
  assert.equal(head.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(head.headers.get('content-security-policy'), "default-src 'none'");
  assert.equal(head.headers.get('cache-control'), 'public, max-age=31536000, immutable');

  const assertMedia404 = (res) => {
    assert.equal(res.status, 404);
    assert.equal(res.text, 'Not Found');
    assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('content-security-policy'), null);
  };

  // 不存在 / 非法 id（长度、字符集、点号、下划线）
  for (const badId of [
    '0'.repeat(32),
    'short',
    'a'.repeat(65),
    'abc.def12345',
    'abc%20def12345',
    'abc/def12345',
    'abc$def12345',
  ]) {
    assertMedia404(await call(env, 'GET', `/api/store/media/${badId}`));
  }
  assertMedia404(await call(env, 'HEAD', `/api/store/media/${'0'.repeat(32)}`));

  // KV 中损坏记录：非前缀非法 Base64、前缀内非法 Base64、SVG/HTML 内容
  const kv = env.STORE_KV;
  for (const [id, value] of [
    ['a'.repeat(32), '!!!notbase64!!!'],
    [`${'b'.repeat(32)}`, 'CCMEDIA1:!!!'],
    [`${'c'.repeat(32)}`, `CCMEDIA1:${toBase64(SVG_BYTES)}`],
    [`${'d'.repeat(32)}`, toBase64(HTML_BYTES)],
    [`${'e'.repeat(32)}`, ''],
  ]) {
    await kv.put(`media:${id}`, value);
    assertMedia404(await call(env, 'GET', `/api/store/media/${id}`));
  }

  // 历史/直接写入二进制（无 CCMEDIA1: 前缀）也按原字节兼容读取
  const legacyId = 'f'.repeat(32);
  await kv.put(`media:${legacyId}`, JPEG_BYTES);
  const legacy = await call(env, 'GET', `/api/store/media/${legacyId}`);
  assert.equal(legacy.status, 200);
  assert.equal(legacy.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual([...legacy.bytes], [...JPEG_BYTES]);

  // 无前缀纯 Base64 文本经 KV arrayBuffer 读取仍是文本字节，魔数校验拒绝
  const rawTextId = '0'.repeat(31) + 'a';
  await kv.put(`media:${rawTextId}`, toBase64(JPEG_BYTES));
  assertMedia404(await call(env, 'GET', `/api/store/media/${rawTextId}`));

  // KV 中保存带前缀的字节数组（模拟真实 KV 二进制读取）也能解码
  const binId = '1'.repeat(32);
  const withPrefixBytes = utf8(`CCMEDIA1:${toBase64(WEBP_BYTES)}`);
  await kv.put(`media:${binId}`, withPrefixBytes);
  const binRes = await call(env, 'GET', `/api/store/media/${binId}`);
  assert.equal(binRes.status, 200);
  assert.equal(binRes.headers.get('content-type'), 'image/webp');
  assert.deepEqual([...binRes.bytes], [...WEBP_BYTES]);

  // 非 GET/HEAD 方法 405（旧信封）
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const res = await call(env, method, uploaded.url, { body: {} });
    assertLegacyError(res, 405, 'METHOD_NOT_ALLOWED');
    assert.equal(res.json.error, '该接口仅支持 GET / HEAD');
  }

  // 未绑定 KV：读取返回 404（普通 404 样式），不抛 500
  const noKvEnv = makeEnv({ STORE_KV: undefined });
  assertMedia404(await call(noKvEnv, 'GET', uploaded.url));
});

await test('媒体上传鉴权/方法/缺 KV 与上传后商品目录联动', async () => {
  const env = makeEnv();

  // 方法限制先于鉴权
  const getUpload = await call(env, 'GET', '/api/admin/media/upload');
  assertLegacyError(getUpload, 405, 'METHOD_NOT_ALLOWED');
  assert.equal(getUpload.json.error, '该接口仅支持 POST JSON');

  // 缺少/错误令牌（JSON 与原始二进制两条路径）
  const noAuth = await mediaUploadJson(env, { dataBase64: toBase64(PNG_BYTES) }, { token: '' });
  assertLegacyError(noAuth, 401, 'UNAUTHORIZED');
  const wrongAuthRaw = await mediaUploadRaw(env, PNG_BYTES, { 'Content-Type': 'image/png' }, { token: 'wrong-token' });
  assertLegacyError(wrongAuthRaw, 401, 'UNAUTHORIZED');
  assert.equal([...env.STORE_KV.store.keys()].filter((key) => key.startsWith('media:')).length, 0, '失败上传不得写入媒体');

  // 跨站来源在鉴权前被拒
  const evil = await mediaUploadJson(env, { dataBase64: toBase64(PNG_BYTES) }, { origin: EVIL_ORIGIN });
  assertLegacyError(evil, 403, 'CORS_FORBIDDEN');

  // 未绑定 KV → 500 KV_NOT_CONFIGURED
  const noKvEnv = makeEnv({ STORE_KV: undefined });
  const noKv = await mediaUploadJson(noKvEnv, { dataBase64: toBase64(PNG_BYTES) });
  assertLegacyError(noKv, 500, 'KV_NOT_CONFIGURED');
  assert.equal(noKv.json.error, '服务端未绑定 KV 命名空间 STORE_KV');

  // 上传 → 商品 imageUrl → 公开目录/管理视图 → 读取图片
  const up = await mediaUploadRaw(env, WEBP_BYTES, { 'Content-Type': 'image/webp' });
  assert.equal(up.status, 200, up.text);
  const mediaUrl = up.json.url;
  const prod = await upsertProductOk(env, {
    skuId: 'dyn-media-prod',
    name: '带图商品',
    priceCents: 1990,
    checkoutMode: 'online',
    imageUrl: mediaUrl,
  });
  assert.equal(prod.imageUrl, mediaUrl);
  const catalog = await call(env, 'GET', '/api/store/catalog');
  const pub = catalog.json.products.find((p) => p.skuId === 'dyn-media-prod');
  assert.equal(pub.imageUrl, mediaUrl);
  assert.equal(pub.checkoutMode, 'online');
  const fetched = await call(env, 'GET', mediaUrl);
  assert.equal(fetched.status, 200);
  assert.equal(fetched.headers.get('content-type'), 'image/webp');
  assert.equal(fetched.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual([...fetched.bytes], [...WEBP_BYTES]);
});

/* -------------------------------------------------------------------------- */
/* 7. 优惠券 CRUD 与试算预览                                                    */
/* -------------------------------------------------------------------------- */

section('7. 管理端优惠券 CRUD、切换状态与 /api/store/coupon/preview 试算');

const PREVIEW_VALID_KEYS = [
  'code', 'discount', 'discountCents', 'discountType', 'discountValue',
  'finalAmount', 'finalCents', 'isMember', 'ok', 'quantity', 'skuId', 'subtotal',
  'subtotalCents', 'title', 'valid',
].sort();

await test('管理端优惠券：创建/更新校验矩阵、归一化、列表与切换状态', async () => {
  const env = makeEnv();

  // 初始列表为空
  const initial = await adminCall(env, '/api/admin/coupons/list', {});
  assert.equal(initial.status, 200, initial.text);
  assert.deepEqual(initial.json, { ok: true, coupons: [], total: 0 });

  // code 缺失/非法
  assertLegacyError(await upsertCoupon(env, {}), 400, 'MISSING_COUPON_CODE');
  assertLegacyError(await upsertCoupon(env, { code: 123 }), 400, 'MISSING_COUPON_CODE');
  assertLegacyError(await upsertCoupon(env, { code: '   ' }), 400, 'MISSING_COUPON_CODE');
  const badCode = await upsertCoupon(env, { code: 'a' });
  assertLegacyError(badCode, 400, 'INVALID_COUPON_CODE');
  assert.equal(badCode.json.error, '优惠码必须为 3–32 位大写字母、数字、连字符或下划线');
  assertLegacyError(
    await upsertCoupon(env, { code: 'ab' }),
    400,
    'INVALID_COUPON_CODE'
  );
  assertLegacyError(
    await upsertCoupon(env, { code: 'A'.repeat(33) }),
    400,
    'INVALID_COUPON_CODE'
  );
  assertLegacyError(
    await upsertCoupon(env, { code: 'BAD CODE' }),
    400,
    'INVALID_COUPON_CODE'
  );

  // creating 必填字段
  assertLegacyError(await upsertCoupon(env, { code: 'NEW-1' }), 400, 'MISSING_COUPON_TITLE');
  const blankTitle = await upsertCoupon(env, {
    code: 'NEW-1', title: '   ', discountType: 'fixed_cents', discountValue: 100,
  });
  assertLegacyError(blankTitle, 400, 'INVALID_COUPON_TITLE');
  assert.equal(blankTitle.json.error, '优惠券标题 title 必须为非空字符串');
  assertLegacyError(await upsertCoupon(env, { code: 'NEW-1', title: '新券' }), 400, 'MISSING_DISCOUNT_TYPE');
  const illegalType = await upsertCoupon(env, {
    code: 'NEW-1', title: '新券', discountType: 'bogus', discountValue: 10,
  });
  assertLegacyError(illegalType, 400, 'INVALID_DISCOUNT_TYPE');
  assert.equal(illegalType.json.error, 'discountType 仅支持 fixed_cents 或 percent');
  assertLegacyError(
    await upsertCoupon(env, { code: 'NEW-1', title: '新券', discountType: 'fixed_cents' }),
    400,
    'MISSING_DISCOUNT_VALUE'
  );

  // discountValue 校验
  const baseNew = { code: 'NEW-2', title: '校验券', discountType: 'fixed_cents', discountValue: 500 };
  const strValue = await upsertCoupon(env, { ...baseNew, discountValue: '500' });
  assertLegacyError(strValue, 400, 'INVALID_DISCOUNT_VALUE');
  assert.equal(strValue.json.error, 'discountValue 必须为整数');
  const fracValue = await upsertCoupon(env, { ...baseNew, discountValue: 1.5 });
  assertLegacyError(fracValue, 400, 'INVALID_DISCOUNT_VALUE');
  assert.equal(fracValue.json.error, 'discountValue 必须为整数');
  const fixedZero = await upsertCoupon(env, { ...baseNew, discountValue: 0 });
  assertLegacyError(fixedZero, 400, 'INVALID_DISCOUNT_VALUE');
  assert.equal(fixedZero.json.error, '固定立减金额必须为 ≥ 1 的整数（单位：分）');
  const fixedHuge = await upsertCoupon(env, { ...baseNew, discountValue: 100000001 });
  assertLegacyError(fixedHuge, 400, 'INVALID_DISCOUNT_VALUE');
  const pctZero = await upsertCoupon(env, {
    ...baseNew, discountType: 'percent', discountValue: 0,
  });
  assertLegacyError(pctZero, 400, 'INVALID_DISCOUNT_VALUE');
  assert.equal(
    pctZero.json.error,
    '百分比折扣（减免百分比）必须为 1–95 的整数，例如 10 表示立减 10%'
  );
  const pctHigh = await upsertCoupon(env, {
    ...baseNew, discountType: 'percent', discountValue: 96,
  });
  assertLegacyError(pctHigh, 400, 'INVALID_DISCOUNT_VALUE');

  // minAmount / maxUses 校验
  const negMin = await upsertCoupon(env, { ...baseNew, minAmountCents: -1 });
  assertLegacyError(negMin, 400, 'INVALID_MIN_AMOUNT');
  assert.equal(negMin.json.error, 'minAmountCents 必须为非负整数（单位：分）');
  const fracMin = await upsertCoupon(env, { ...baseNew, minAmountCents: 1.5 });
  assertLegacyError(fracMin, 400, 'INVALID_MIN_AMOUNT');
  const badMin = await upsertCoupon(env, { ...baseNew, minAmount: '12.345' });
  assertLegacyError(badMin, 400, 'INVALID_MIN_AMOUNT');
  assert.equal(badMin.json.error, 'minAmount 必须为大于等于 0 且最多两位小数的金额（元）');
  const negMax = await upsertCoupon(env, { ...baseNew, maxUses: -1 });
  assertLegacyError(negMax, 400, 'INVALID_MAX_USES');
  assert.equal(negMax.json.error, 'maxUses 必须为非负整数（0 表示不限次）');

  // applicableSkus / applicableSkusJson 校验
  const arrNotArr = await upsertCoupon(env, { ...baseNew, applicableSkus: 'chatgpt-plus' });
  assertLegacyError(arrNotArr, 400, 'INVALID_APPLICABLE_SKUS');
  assert.equal(arrNotArr.json.error, 'applicableSkus 必须为 SKU 字符串数组或 null');
  const arrBadItem = await upsertCoupon(env, { ...baseNew, applicableSkus: [123] });
  assertLegacyError(arrBadItem, 400, 'INVALID_APPLICABLE_SKUS');
  assert.equal(arrBadItem.json.error, 'applicableSkus 必须为 SKU 字符串数组');
  const arrBlank = await upsertCoupon(env, { ...baseNew, applicableSkus: ['  '] });
  assertLegacyError(arrBlank, 400, 'INVALID_APPLICABLE_SKUS');
  const arrIllegal = await upsertCoupon(env, { ...baseNew, applicableSkus: ['ok-sku', 'bad sku'] });
  assertLegacyError(arrIllegal, 400, 'INVALID_APPLICABLE_SKUS');
  assert.equal(arrIllegal.json.error, 'applicableSkus 包含非法 SKU：bad sku');
  const jsonNumber = await upsertCoupon(env, { ...baseNew, applicableSkusJson: 123 });
  assertLegacyError(jsonNumber, 400, 'INVALID_APPLICABLE_SKUS');
  assert.equal(jsonNumber.json.error, 'applicableSkusJson 必须为 JSON 字符串或 null');
  const jsonNotArr = await upsertCoupon(env, { ...baseNew, applicableSkusJson: '{"a":1}' });
  assertLegacyError(jsonNotArr, 400, 'INVALID_APPLICABLE_SKUS');
  assert.equal(jsonNotArr.json.error, 'applicableSkusJson 必须为 JSON 字符串数组');
  const jsonIllegal = await upsertCoupon(env, { ...baseNew, applicableSkusJson: '["ok","bad%"]' });
  assertLegacyError(jsonIllegal, 400, 'INVALID_APPLICABLE_SKUS');
  assert.equal(jsonIllegal.json.error, 'applicableSkusJson 包含非法 SKU：bad%');

  // 有效期校验
  const startsBadType = await upsertCoupon(env, { ...baseNew, startsAt: 123 });
  assertLegacyError(startsBadType, 400, 'INVALID_STARTS_AT');
  assert.equal(startsBadType.json.error, 'startsAt 必须为 ISO 时间字符串或 null');
  const startsInvalid = await upsertCoupon(env, { ...baseNew, startsAt: 'not-a-date' });
  assertLegacyError(startsInvalid, 400, 'INVALID_STARTS_AT');
  assert.equal(startsInvalid.json.error, 'startsAt 必须为合法 ISO 时间字符串');
  const expiresBadType = await upsertCoupon(env, { ...baseNew, expiresAt: 123 });
  assertLegacyError(expiresBadType, 400, 'INVALID_EXPIRES_AT');
  const expiresInvalid = await upsertCoupon(env, { ...baseNew, expiresAt: 'x'.repeat(65) });
  assertLegacyError(expiresInvalid, 400, 'INVALID_EXPIRES_AT');
  const orderBad = await upsertCoupon(env, {
    ...baseNew, startsAt: iso(DAY_MS * 2), expiresAt: iso(DAY_MS),
  });
  assertLegacyError(orderBad, 400, 'INVALID_EXPIRES_AT');
  assert.equal(orderBad.json.error, 'expiresAt 必须晚于 startsAt');
  const equalDates = await upsertCoupon(env, {
    ...baseNew, startsAt: iso(DAY_MS), expiresAt: iso(DAY_MS),
  });
  assertLegacyError(equalDates, 400, 'INVALID_EXPIRES_AT');
  const activeBad = await upsertCoupon(env, { ...baseNew, active: 'yes' });
  assertLegacyError(activeBad, 400, 'INVALID_ACTIVE');
  assert.equal(activeBad.json.error, 'active 必须为布尔值');

  // 正常创建（小写 code 归一化、applicableSkus 去重、去空）
  const created = await upsertCoupon(env, {
    code: ' save-20 ',
    title: '满减券',
    discountType: 'fixed_cents',
    discountValue: 2000,
    minAmount: '99.50',
    applicableSkus: ['chatgpt-plus', 'chatgpt-plus', 'claude-pro'],
    maxUses: 5,
  });
  assert.equal(created.status, 200, created.text);
  assert.equal(created.json.ok, true);
  assert.equal(created.json.created, true);
  assert.deepEqual(Object.keys(created.json.coupon).sort(), COUPON_KEYS);
  assert.deepEqual(created.json.coupon, {
    code: 'SAVE-20',
    title: '满减券',
    discountType: 'fixed_cents',
    discountValue: 2000,
    minAmountCents: 9950,
    minAmount: 99.5,
    applicableSkus: ['chatgpt-plus', 'claude-pro'],
    maxUses: 5,
    usedCount: 0,
    remainingUses: 5,
    exhausted: false,
    startsAt: null,
    expiresAt: null,
    active: true,
    createdAt: created.json.coupon.createdAt,
    updatedAt: created.json.coupon.updatedAt,
  });

  // 百分比 + 空 applicableSkus → null + applicableSkusJson 归一化
  const pct = await upsertCoupon(env, {
    code: 'PCT-10',
    title: '九折券',
    discountType: 'percent',
    discountValue: 10,
    applicableSkus: [],
  });
  assert.equal(pct.status, 200, pct.text);
  assert.equal(pct.json.created, true);
  assert.equal(pct.json.coupon.applicableSkus, null);
  assert.equal(pct.json.coupon.minAmountCents, 0);
  assert.equal(pct.json.coupon.minAmount, 0);
  assert.equal(pct.json.coupon.maxUses, 0);
  assert.equal(pct.json.coupon.remainingUses, null);
  assert.equal(pct.json.coupon.exhausted, false);
  assert.equal(pct.json.coupon.active, true);

  const jsonSku = await upsertCoupon(env, {
    code: 'JSON-SKU',
    title: 'JSON范围券',
    discountType: 'fixed_cents',
    discountValue: 100,
    applicableSkusJson: '["chatgpt-plus","chatgpt-plus"," claude-pro "]',
  });
  assert.equal(jsonSku.status, 200, jsonSku.text);
  assert.deepEqual(jsonSku.json.coupon.applicableSkus, ['chatgpt-plus', 'claude-pro']);
  const nullSku = await upsertCoupon(env, {
    code: 'JSON-SKU', applicableSkus: null,
  });
  assert.equal(nullSku.status, 200, nullSku.text);
  assert.equal(nullSku.json.created, false);
  assert.equal(nullSku.json.coupon.applicableSkus, null);
  assert.equal(nullSku.json.coupon.title, 'JSON范围券', '局部更新应保留未提供字段');
  assert.equal(nullSku.json.coupon.discountValue, 100);

  // usedCount 保留 + remainingUses / exhausted 计算
  env.STORE_DB.db.prepare('UPDATE store_coupons SET used_count = ? WHERE code = ?').run(2, 'SAVE-20');
  const listed = await adminCall(env, '/api/admin/coupons/list', {});
  assert.equal(listed.status, 200, listed.text);
  assert.equal(listed.json.ok, true);
  assert.equal(listed.json.total, 3);
  assert.equal(listed.json.coupons.length, 3);
  for (const coupon of listed.json.coupons) {
    assert.deepEqual(Object.keys(coupon).sort(), COUPON_KEYS);
  }
  const saveListed = listed.json.coupons.find((c) => c.code === 'SAVE-20');
  assert.equal(saveListed.usedCount, 2);
  assert.equal(saveListed.remainingUses, 3);
  assert.equal(saveListed.exhausted, false);

  // 更新 maxUses 为 2 → exhausted true；usedCount 保持
  const updated = await upsertCoupon(env, { code: 'save-20', maxUses: 2, title: '改名满减券' });
  assert.equal(updated.status, 200, updated.text);
  assert.equal(updated.json.created, false);
  assert.equal(updated.json.coupon.title, '改名满减券');
  assert.equal(updated.json.coupon.usedCount, 2);
  assert.equal(updated.json.coupon.remainingUses, 0);
  assert.equal(updated.json.coupon.exhausted, true);
  assert.equal(updated.json.coupon.maxUses, 2);
  assert.equal(updated.json.coupon.applicableSkus.length, 2, '未更新 applicableSkus 应保留原值');
  assert.equal(updated.json.coupon.createdAt, created.json.coupon.createdAt);

  // 更新为 0 值 / 局部非法值仍拦截
  const badUpdate = await upsertCoupon(env, { code: 'SAVE-20', discountValue: 0 });
  assertLegacyError(badUpdate, 400, 'INVALID_DISCOUNT_VALUE');
  const badUpdateType = await upsertCoupon(env, { code: 'SAVE-20', discountType: 'weird' });
  assertLegacyError(badUpdateType, 400, 'INVALID_DISCOUNT_TYPE');

  // toggle 校验与行为
  assertLegacyError(await adminCall(env, '/api/admin/coupons/toggle', {}), 400, 'MISSING_COUPON_CODE');
  assertLegacyError(await adminCall(env, '/api/admin/coupons/toggle', { code: 'x' }), 400, 'INVALID_COUPON_CODE');
  assertLegacyError(await adminCall(env, '/api/admin/coupons/toggle', { code: 'NO-SUCH' }), 404, 'COUPON_NOT_FOUND');
  assertLegacyError(
    await adminCall(env, '/api/admin/coupons/toggle', { code: 'PCT-10', active: 'yes' }),
    400,
    'INVALID_ACTIVE'
  );
  assertLegacyError(
    await adminCall(env, '/api/admin/coupons/toggle', { code: 'PCT-10', enabled: 1.5 }),
    400,
    'INVALID_ACTIVE'
  );

  const toggledOff = await adminCall(env, '/api/admin/coupons/toggle', { code: 'pct-10' });
  assert.equal(toggledOff.status, 200, toggledOff.text);
  assert.equal(toggledOff.json.ok, true);
  assert.equal(toggledOff.json.code, 'PCT-10');
  assert.equal(toggledOff.json.active, false);
  assert.equal(toggledOff.json.coupon.active, false);
  assert.deepEqual(Object.keys(toggledOff.json.coupon).sort(), COUPON_KEYS);

  const enabledFalse = await adminCall(env, '/api/admin/coupons/toggle', { code: 'PCT-10', enabled: false });
  assert.equal(enabledFalse.status, 200, enabledFalse.text);
  assert.equal(enabledFalse.json.active, false);
  const toggledOn = await adminCall(env, '/api/admin/coupons/toggle', { code: 'PCT-10', active: true });
  assert.equal(toggledOn.status, 200, toggledOn.text);
  assert.equal(toggledOn.json.active, true);
  const toggledBack = await adminCall(env, '/api/admin/coupons/toggle', { code: 'PCT-10' });
  assert.equal(toggledBack.status, 200, toggledBack.text);
  assert.equal(toggledBack.json.active, false);
});

function previewCoupon(env, body, options = {}) {
  return call(env, 'POST', '/api/store/coupon/preview', { body, ...options });
}

await test('优惠券试算预览：参数校验、固定/百分比/封顶、门槛/范围/时效/次数/会员价', async () => {
  const env = makeEnv();
  const preview = (body, options) => previewCoupon(env, body, options);

  // 方法与 JSON 体
  assertLegacyError(await call(env, 'GET', '/api/store/coupon/preview'), 405, 'METHOD_NOT_ALLOWED');
  const badJson = await call(env, 'POST', '/api/store/coupon/preview', {
    rawBody: '{bad',
    headers: { 'Content-Type': 'application/json' },
  });
  assertLegacyError(badJson, 400, 'INVALID_JSON');
  const notObject = await call(env, 'POST', '/api/store/coupon/preview', {
    rawBody: '[1,2]',
    headers: { 'Content-Type': 'application/json' },
  });
  assertLegacyError(notObject, 400, 'INVALID_BODY');
  assert.equal(notObject.json.error, '请求体必须为 JSON 对象');

  // 参数校验
  assertLegacyError(await preview({}), 400, 'MISSING_COUPON_CODE');
  assert.equal((await preview({})).json.error, '缺少优惠码 code');
  assertLegacyError(await preview({ code: 123 }), 400, 'INVALID_COUPON_CODE');
  assert.equal((await preview({ code: 123 })).json.error, '优惠码必须为字符串');
  assertLegacyError(await preview({ code: '   ' }), 400, 'INVALID_COUPON_CODE');
  assert.equal((await preview({ code: '   ' })).json.error, '优惠码格式不合法');
  assertLegacyError(await preview({ code: 'A'.repeat(65) }), 400, 'INVALID_COUPON_CODE');
  assertLegacyError(await preview({ code: 'FIX-10' }), 400, 'MISSING_SKU');
  assert.equal((await preview({ code: 'FIX-10' })).json.error, '缺少 skuId');
  assertLegacyError(await preview({ code: 'FIX-10', skuId: 123 }), 400, 'INVALID_SKU');
  assert.equal((await preview({ code: 'FIX-10', skuId: 123 })).json.error, 'skuId 必须为字符串');
  assertLegacyError(await preview({ code: 'FIX-10', skuId: '   ' }), 400, 'INVALID_SKU');
  assert.equal((await preview({ code: 'FIX-10', skuId: '   ' })).json.error, 'skuId 格式不合法');
  for (const quantity of [0, 21, 1.5, -1, '2']) {
    const badQty = await preview({ code: 'FIX-10', skuId: 'chatgpt-plus', quantity });
    assertLegacyError(badQty, 400, 'INVALID_QUANTITY');
    assert.equal(badQty.json.error, 'quantity 必须为 1–20 的整数');
  }

  // 非法格式/不存在的券 → 200 valid:false（无 title）
  const badPattern = await preview({ code: 'ab', skuId: 'chatgpt-plus' });
  assert.equal(badPattern.status, 200, badPattern.text);
  assert.deepEqual(badPattern.json, {
    ok: true, valid: false, code: 'AB', error: '优惠券不存在',
  });
  const unknownCoupon = await preview({ code: 'nope-1', skuId: 'chatgpt-plus' });
  assert.equal(unknownCoupon.status, 200, unknownCoupon.text);
  assert.deepEqual(unknownCoupon.json, {
    ok: true, valid: false, code: 'NOPE-1', error: '优惠券不存在',
  });

  // 准备优惠券
  await upsertCouponOk(env, { code: 'FIX-10', title: '立减10元', discountType: 'fixed_cents', discountValue: 1000 });
  await upsertCouponOk(env, { code: 'BIG', title: '大额券', discountType: 'fixed_cents', discountValue: 100000 });
  await upsertCouponOk(env, {
    code: 'PCT-33', title: '33%券', discountType: 'percent', discountValue: 33,
    applicableSkus: ['chatgpt-plus'],
  });
  await upsertCouponOk(env, {
    code: 'PCT-10', title: '九折', discountType: 'percent', discountValue: 10,
  });
  await upsertCouponOk(env, {
    code: 'MIN-200', title: '满200券', discountType: 'fixed_cents', discountValue: 500,
    minAmount: '200',
  });
  await upsertCouponOk(env, {
    code: 'FUTURE', title: '未来券', discountType: 'fixed_cents', discountValue: 100,
    startsAt: iso(DAY_MS),
  });
  await upsertCouponOk(env, {
    code: 'PAST', title: '过期券', discountType: 'fixed_cents', discountValue: 100,
    expiresAt: iso(-DAY_MS),
  });
  await upsertCouponOk(env, {
    code: 'OFF', title: '停用券', discountType: 'fixed_cents', discountValue: 100,
  });
  await adminCall(env, '/api/admin/coupons/toggle', { code: 'OFF', active: false });
  await upsertCouponOk(env, {
    code: 'EXHAUST', title: '次数券', discountType: 'fixed_cents', discountValue: 100, maxUses: 1,
  });
  env.STORE_DB.db.prepare('UPDATE store_coupons SET used_count = 1 WHERE code = ?').run('EXHAUST');
  await upsertCouponOk(env, {
    code: 'DATES', title: '有效期内', discountType: 'fixed_cents', discountValue: 100,
    startsAt: iso(-DAY_MS), expiresAt: iso(DAY_MS),
  });

  // 固定立减 + 完整字段
  const fixed = await preview({ code: 'fix-10', skuId: 'chatgpt-plus' });
  assert.equal(fixed.status, 200, fixed.text);
  assert.deepEqual(Object.keys(fixed.json).sort(), PREVIEW_VALID_KEYS);
  assert.deepEqual(fixed.json, {
    ok: true,
    valid: true,
    code: 'FIX-10',
    title: '立减10元',
    discountType: 'fixed_cents',
    discountValue: 1000,
    subtotalCents: 16800,
    discountCents: 1000,
    finalCents: 15800,
    subtotal: 168,
    discount: 10,
    finalAmount: 158,
    skuId: 'chatgpt-plus',
    quantity: 1,
    isMember: false,
  });

  // 数量 2 + 显式 quantity:null 默认 1
  const qty2 = await preview({ code: 'FIX-10', skuId: 'chatgpt-plus', quantity: 2 });
  assert.equal(qty2.status, 200, qty2.text);
  assert.equal(qty2.json.subtotalCents, 33600);
  assert.equal(qty2.json.discountCents, 1000);
  assert.equal(qty2.json.finalCents, 32600);
  assert.equal(qty2.json.quantity, 2);
  const qtyNull = await preview({ code: 'FIX-10', skuId: 'chatgpt-plus', quantity: null });
  assert.equal(qtyNull.status, 200, qtyNull.text);
  assert.equal(qtyNull.json.quantity, 1);

  // 大额立减封顶 subtotal - 1
  const big = await preview({ code: 'BIG', skuId: 'chatgpt-plus' });
  assert.equal(big.status, 200, big.text);
  assert.equal(big.json.discountCents, 16799);
  assert.equal(big.json.finalCents, 1);
  const bigSmall = await preview({ code: 'BIG', skuId: 'store-pro' });
  assert.equal(bigSmall.json.subtotalCents, 9900);
  assert.equal(bigSmall.json.discountCents, 9899);
  assert.equal(bigSmall.json.finalCents, 1);

  // 百分比向下取整 + 多件取整
  const pct = await preview({ code: 'PCT-33', skuId: 'chatgpt-plus' });
  assert.equal(pct.status, 200, pct.text);
  assert.equal(pct.json.subtotalCents, 16800);
  assert.equal(pct.json.discountCents, 5544);
  assert.equal(pct.json.finalCents, 11256);
  assert.equal(pct.json.discountType, 'percent');
  assert.equal(pct.json.discountValue, 33);
  const pctQty2 = await preview({ code: 'PCT-33', skuId: 'chatgpt-plus', quantity: 2 });
  assert.equal(pctQty2.json.subtotalCents, 33600);
  assert.equal(pctQty2.json.discountCents, 11088, '33600 * 33 / 100 = 11088 向下取整');
  assert.equal(pctQty2.json.finalCents, 22512);

  // 门槛不满足（含 title）
  const minFail = await preview({ code: 'MIN-200', skuId: 'chatgpt-plus' });
  assert.equal(minFail.status, 200, minFail.text);
  assert.deepEqual(minFail.json, {
    ok: true,
    valid: false,
    code: 'MIN-200',
    title: '满200券',
    error: '订单金额未满 ¥200.00 使用门槛',
  });
  const minOk = await preview({ code: 'MIN-200', skuId: 'chatgpt-plus', quantity: 2 });
  assert.equal(minOk.json.valid, true);
  assert.equal(minOk.json.discountCents, 500);
  assert.equal(minOk.json.finalCents, 33100);

  // 适用范围不满足
  const scopeFail = await preview({ code: 'PCT-33', skuId: 'claude-pro' });
  assert.equal(scopeFail.status, 200, scopeFail.text);
  assert.equal(scopeFail.json.ok, true);
  assert.equal(scopeFail.json.valid, false);
  assert.equal(scopeFail.json.code, 'PCT-33');
  assert.equal(scopeFail.json.title, '33%券');
  assert.equal(scopeFail.json.error, '该优惠券不适用于当前商品');
  const pctClaude = await preview({ code: 'PCT-10', skuId: 'claude-pro' });
  assert.equal(pctClaude.json.valid, true);
  assert.equal(pctClaude.json.discountCents, 1800);
  assert.equal(pctClaude.json.finalCents, 16200);

  // 状态：停用 / 未生效 / 过期 / 次数达上限
  const off = await preview({ code: 'OFF', skuId: 'chatgpt-plus' });
  assert.equal(off.status, 200, off.text);
  assert.equal(off.json.valid, false);
  assert.equal(off.json.error, '优惠券已停用');
  assert.equal(off.json.title, '停用券');
  const future = await preview({ code: 'FUTURE', skuId: 'chatgpt-plus' });
  assert.equal(future.json.valid, false);
  assert.equal(future.json.error, '优惠券尚未生效');
  assert.equal(future.json.title, '未来券');
  const past = await preview({ code: 'PAST', skuId: 'chatgpt-plus' });
  assert.equal(past.json.valid, false);
  assert.equal(past.json.error, '优惠券已过期');
  assert.equal(past.json.title, '过期券');
  const exhaust = await preview({ code: 'EXHAUST', skuId: 'chatgpt-plus' });
  assert.equal(exhaust.json.valid, false);
  assert.equal(exhaust.json.error, '优惠券使用次数已达上限');
  assert.equal(exhaust.json.title, '次数券');
  const dates = await preview({ code: 'DATES', skuId: 'chatgpt-plus' });
  assert.equal(dates.json.valid, true);
  assert.equal(dates.json.discountCents, 100);
  assert.equal(dates.json.finalCents, 16700);

  // 商品不存在/已下架/价格异常
  const noSku = await preview({ code: 'FIX-10', skuId: 'no-such-sku' });
  assert.equal(noSku.status, 200, noSku.text);
  assert.deepEqual(noSku.json, {
    ok: true, valid: false, code: 'FIX-10', error: '商品不存在或已下架',
  });
  await upsertProductOk(env, { skuId: 'dyn-off-preview', name: '下架预览商品', priceCents: 1000, active: false });
  const offSku = await preview({ code: 'FIX-10', skuId: 'dyn-off-preview' });
  assert.equal(offSku.status, 200, offSku.text);
  assert.equal(offSku.json.valid, false);
  assert.equal(offSku.json.error, '商品不存在或已下架');
  assert.equal(offSku.json.title, undefined);

  await upsertProductOk(env, {
    skuId: 'dyn-zero', name: '零价商品', priceCents: 1000,
    memberPriceCents: 800, fulfillmentKind: 'manual_service',
  });
  env.STORE_DB.db.prepare(
    'UPDATE store_products SET price_cents = 0, member_price_cents = 0 WHERE sku_id = ?'
  ).run('dyn-zero');
  const zero = await preview({ code: 'FIX-10', skuId: 'dyn-zero' });
  assert.equal(zero.status, 200, zero.text);
  assert.equal(zero.json.valid, false);
  assert.equal(zero.json.error, '商品价格异常，暂不支持使用优惠券');

  // 会员价：isMember 仅接受布尔 true
  const memberPct = await preview({ code: 'PCT-33', skuId: 'chatgpt-plus', isMember: true });
  assert.equal(memberPct.status, 200, memberPct.text);
  assert.equal(memberPct.json.isMember, true);
  assert.equal(memberPct.json.subtotalCents, 13800);
  assert.equal(memberPct.json.discountCents, 4554);
  assert.equal(memberPct.json.finalCents, 9246);
  const memberString = await preview({ code: 'PCT-33', skuId: 'chatgpt-plus', isMember: 'true' });
  assert.equal(memberString.json.isMember, false);
  assert.equal(memberString.json.subtotalCents, 16800);
  const memberOne = await preview({ code: 'PCT-33', skuId: 'chatgpt-plus', isMember: 1 });
  assert.equal(memberOne.json.isMember, false);

  await upsertProductOk(env, {
    skuId: 'dyn-mem', name: '会员价商品', priceCents: 10000,
    memberPriceCents: 8000, fulfillmentKind: 'manual_service',
  });
  const dynMember = await preview({ code: 'PCT-10', skuId: 'dyn-mem', isMember: true });
  assert.equal(dynMember.json.valid, true);
  assert.equal(dynMember.json.subtotalCents, 8000);
  assert.equal(dynMember.json.discountCents, 800);
  assert.equal(dynMember.json.finalCents, 7200);
  const dynRegular = await preview({ code: 'PCT-10', skuId: 'dyn-mem' });
  assert.equal(dynRegular.json.subtotalCents, 10000);
  assert.equal(dynRegular.json.discountCents, 1000);
  assert.equal(dynRegular.json.finalCents, 9000);

  // memberProof：有效凭证强制 isMember=true；无效凭证仅在未传 isMember 时降级
  const { order: proOrder } = await createPaidOnlineOrder(env, {
    skuId: 'store-pro', quantity: 1, contact: 'preview-member',
  });
  const proof = `${proOrder.orderNo}.${proOrder.queryToken}`;
  const proofValid = await preview({
    code: 'PCT-33', skuId: 'chatgpt-plus', memberProof: proof,
  });
  assert.equal(proofValid.status, 200, proofValid.text);
  assert.equal(proofValid.json.valid, true);
  assert.equal(proofValid.json.isMember, true);
  assert.equal(proofValid.json.subtotalCents, 13800);
  const proofInvalid = await preview({
    code: 'PCT-33', skuId: 'chatgpt-plus', memberProof: 'BAD-ORDER.bad-token',
  });
  assert.equal(proofInvalid.status, 200, proofInvalid.text);
  assert.equal(proofInvalid.json.valid, true);
  assert.equal(proofInvalid.json.isMember, false);
  assert.equal(proofInvalid.json.subtotalCents, 16800);
  const proofIgnored = await preview({
    code: 'PCT-33', skuId: 'chatgpt-plus', isMember: true, memberProof: 'BAD-ORDER.bad-token',
  });
  assert.equal(proofIgnored.json.isMember, true, '显式 isMember:true 不被无效凭证降级（仅试算，下单仍会强校验）');
  assert.equal(proofIgnored.json.subtotalCents, 13800);
  const proofNonString = await preview({
    code: 'PCT-33', skuId: 'chatgpt-plus', memberProof: 123,
  });
  assert.equal(proofNonString.json.isMember, false);

  // 券配置损坏
  env.STORE_DB.db.prepare(
    'UPDATE store_coupons SET discount_type = ?, discount_value = 150 WHERE code = ?'
  ).run('percent', 'DATES');
  const corrupt = await preview({ code: 'DATES', skuId: 'chatgpt-plus' });
  assert.equal(corrupt.status, 200, corrupt.text);
  assert.equal(corrupt.json.valid, false);
  assert.equal(corrupt.json.error, '优惠券配置无效');
  assert.equal(corrupt.json.title, '有效期内');

  // CORS：非白名单来源 403
  const evil = await preview(
    { code: 'FIX-10', skuId: 'chatgpt-plus' },
    { origin: EVIL_ORIGIN }
  );
  assertLegacyError(evil, 403, 'CORS_FORBIDDEN');
});

/* -------------------------------------------------------------------------- */
/* 8. 优惠券核销、会员价与失败回补                                               */
/* -------------------------------------------------------------------------- */

section('8. 优惠券下单核销 / 幂等 / 并发原子性 / 失败回补 / 会员价');

async function adminOrderById(env, orderId) {
  const res = await adminOrders(env, { orderId });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, undefined, '管理端订单列表为裸契约对象');
  assert.equal(res.json.orders.length, 1, `应查到订单 ${orderId}：${res.text}`);
  return res.json.orders[0];
}

await test('优惠券核销：人工/在线金额与元数据、门槛/范围/失效透传、幂等不重复扣次', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-cp', name: '券测试人工', priceCents: 10000, memberPriceCents: 8000,
    checkoutMode: 'manual', fulfillmentKind: 'manual_service',
  });
  await upsertProductOk(env, {
    skuId: 'dyn-cp-on', name: '券测试在线', priceCents: 10000, memberPriceCents: 8000,
    checkoutMode: 'online', fulfillmentKind: 'manual_service',
  });
  await upsertProductOk(env, {
    skuId: 'dyn-cp-2', name: '券测试人工其他', priceCents: 10000,
    checkoutMode: 'manual', fulfillmentKind: 'manual_service',
  });
  await upsertCouponOk(env, {
    code: 'FIX-15', title: '立减15元', discountType: 'fixed_cents', discountValue: 1500, maxUses: 10,
  });
  await upsertCouponOk(env, {
    code: 'PCT-20', title: '八折券', discountType: 'percent', discountValue: 20,
    applicableSkus: ['dyn-cp'],
  });
  await upsertCouponOk(env, {
    code: 'MAX1', title: '单次券', discountType: 'fixed_cents', discountValue: 1000, maxUses: 1,
  });
  await upsertCouponOk(env, {
    code: 'PASTORD', title: '过期券', discountType: 'fixed_cents', discountValue: 100, expiresAt: iso(-DAY_MS),
  });

  const usedOf = (code) =>
    dbRow(env, 'SELECT used_count FROM store_coupons WHERE code = ?', code).used_count;

  // 人工下单使用固定立减券
  const manual = await manualOrder(env, {
    skuId: 'dyn-cp',
    quantity: 1,
    requestId: 'req-c1',
    couponCode: 'fix-15',
    expectedAmount: '85.00',
    contact: '券买家',
  });
  assert.equal(manual.status, 200, manual.text);
  assert.equal(manual.json.ok, undefined, '人工下单为裸契约对象');
  assert.deepEqual(Object.keys(manual.json).sort(), [
    'amount',
    'amountCents',
    'bundleMembershipIncluded',
    'orderId',
    'pricingTier',
    'queryToken',
    'quotaFallbackReason',
    'status',
  ]);
  assert.equal(manual.json.amount, 85);
  assert.equal(manual.json.status, 'PENDING');
  assert.equal(usedOf('FIX-15'), 1);

  const orderRow = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', manual.json.orderId);
  assert.equal(orderRow.amount_cents, 8500);
  assert.equal(orderRow.unit_price_cents, 10000);
  const metaRow = dbRow(env, 'SELECT * FROM store_order_meta WHERE order_id = ?', manual.json.orderId);
  assert.equal(metaRow.subtotal_cents, 10000);
  assert.equal(metaRow.discount_cents, 1500);
  assert.equal(metaRow.coupon_code, 'FIX-15');
  const createEvent = dbRow(
    env,
    "SELECT * FROM store_order_events WHERE order_id = ? AND action = 'create_manual'",
    manual.json.orderId
  );
  const createDetail = JSON.parse(createEvent.detail_json);
  assert.equal(createDetail.subtotalCents, 10000);
  assert.equal(createDetail.discountCents, 1500);
  assert.equal(createDetail.couponCode, 'FIX-15');
  assert.equal(createDetail.memberPriced, false);

  const manualView = await adminOrderById(env, manual.json.orderId);
  assert.equal(manualView.subtotalCents, 10000);
  assert.equal(manualView.subtotal, 100);
  assert.equal(manualView.discountCents, 1500);
  assert.equal(manualView.discount, 15);
  assert.equal(manualView.couponCode, 'FIX-15');
  assert.equal(manualView.amount, 85);
  assert.equal(manualView.requestId, 'req-c1');

  // 同 requestId 重放：返回原订单，不重复扣次
  const replay = await manualOrder(env, {
    skuId: 'dyn-cp',
    quantity: 1,
    requestId: 'req-c1',
    couponCode: 'FIX-15',
    expectedAmount: '85.00',
  });
  assert.equal(replay.status, 200, replay.text);
  assert.equal(replay.json.orderId, manual.json.orderId);
  assert.equal(replay.json.queryToken, manual.json.queryToken);
  assert.equal(replay.json.amount, 85);
  assert.equal(usedOf('FIX-15'), 1, '幂等重放不得重复核销优惠券');

  // 幂等重放时 expectedAmount 与既有订单不一致 → 409；也不扣次
  const replayMismatch = await manualOrder(env, {
    skuId: 'dyn-cp',
    quantity: 1,
    requestId: 'req-c1',
    couponCode: 'FIX-15',
    expectedAmount: '100',
  });
  assertContractError(replayMismatch, 409, 'EXPECTED_AMOUNT_MISMATCH');
  assert.equal(
    replayMismatch.json.error,
    '订单应付金额 85.00 元与 expectedAmount 100.00 元不一致'
  );
  assert.equal(usedOf('FIX-15'), 1);
  const replayConflict = await manualOrder(env, {
    skuId: 'dyn-cp', quantity: 2, requestId: 'req-c1', couponCode: 'FIX-15',
  });
  assertContractError(replayConflict, 409, 'REQUEST_ID_CONFLICT');

  // 新请求 expectedAmount 与实际应付（折后）不一致 → 409，且在核销前失败
  const mismatch = await manualOrder(env, {
    skuId: 'dyn-cp',
    quantity: 1,
    requestId: 'req-c2',
    couponCode: 'FIX-15',
    expectedAmount: '100',
  });
  assertContractError(mismatch, 409, 'EXPECTED_AMOUNT_MISMATCH');
  assert.equal(mismatch.json.error, '订单应付金额 85.00 元与 expectedAmount 100.00 元不一致');
  assert.equal(usedOf('FIX-15'), 1, '金额不匹配时不得先核销');
  assert.equal(dbRow(env, 'SELECT COUNT(*) AS c FROM store_orders WHERE request_id = ?', 'req-c2').c, 0);

  // 百分比券 + 数量 2（人工）：20000 - 4000 = 16000
  const pctOrder = await manualOrder(env, {
    skuId: 'dyn-cp', quantity: 2, requestId: 'req-c3', couponCode: 'PCT-20',
  });
  assert.equal(pctOrder.status, 200, pctOrder.text);
  assert.equal(pctOrder.json.amount, 160);
  assert.equal(usedOf('PCT-20'), 1);

  // 券失效 / 范围 / 不存在 / 类型错误 透传
  const pastManual = await manualOrder(env, {
    skuId: 'dyn-cp', quantity: 1, requestId: 'req-c4', couponCode: 'PASTORD',
  });
  assertContractError(pastManual, 400, 'COUPON_INVALID');
  assert.equal(pastManual.json.error, '优惠券已过期');
  const scopeManual = await manualOrder(env, {
    skuId: 'dyn-cp-2', quantity: 1, requestId: 'req-c5', couponCode: 'PCT-20',
  });
  assertContractError(scopeManual, 400, 'COUPON_INVALID');
  assert.equal(scopeManual.json.error, '该优惠券不适用于当前商品');
  const unknownManual = await manualOrder(env, {
    skuId: 'dyn-cp', quantity: 1, requestId: 'req-c6', couponCode: 'NO-SUCH',
  });
  assertContractError(unknownManual, 400, 'COUPON_INVALID');
  assert.equal(unknownManual.json.error, '优惠券不存在');
  const typeManual = await manualOrder(env, {
    skuId: 'dyn-cp', quantity: 1, requestId: 'req-c7', couponCode: 123,
  });
  assertContractError(typeManual, 400, 'INVALID_COUPON_CODE');
  assert.equal(typeManual.json.error, 'couponCode 必须为字符串');

  // 次数上限：人工第一单成功，第二单 409 裸契约
  const max1First = await manualOrder(env, {
    skuId: 'dyn-cp', quantity: 1, requestId: 'req-max1-a', couponCode: 'MAX1',
  });
  assert.equal(max1First.status, 200, max1First.text);
  assert.equal(max1First.json.amount, 90);
  assert.equal(usedOf('MAX1'), 1);
  const max1Second = await manualOrder(env, {
    skuId: 'dyn-cp', quantity: 1, requestId: 'req-max1-b', couponCode: 'MAX1',
  });
  assertContractError(max1Second, 409, 'COUPON_EXHAUSTED');
  assert.equal(max1Second.json.error, '优惠券使用次数已达上限');
  assert.equal(usedOf('MAX1'), 1);
  assert.equal(dbRow(env, 'SELECT COUNT(*) AS c FROM store_orders WHERE request_id = ?', 'req-max1-b').c, 0);
  const previewExhausted = await previewCoupon(env, { code: 'MAX1', skuId: 'dyn-cp' });
  assert.equal(previewExhausted.status, 200, previewExhausted.text);
  assert.equal(previewExhausted.json.valid, false);
  assert.equal(previewExhausted.json.error, '优惠券使用次数已达上限');

  // 在线下单使用优惠券：响应增加小计/优惠字段，KV/D1/meta 一致
  const kvBefore = kvKeys(env, 'order:').length;
  const online = await onlineOrder(env, {
    skuId: 'dyn-cp-on', quantity: 1, contact: '在线券买家', couponCode: 'fix-15',
  });
  assert.equal(online.status, 200, online.text);
  assert.equal(online.json.ok, true);
  assert.equal(online.json.unitPrice, '100.00');
  assert.equal(online.json.amount, '85.00');
  assert.equal(online.json.subtotalCents, 10000);
  assert.equal(online.json.subtotal, '100.00');
  assert.equal(online.json.discountCents, 1500);
  assert.equal(online.json.discount, '15.00');
  assert.equal(online.json.couponCode, 'FIX-15');
  assert.equal(online.json.isStorePro, false);
  assert.equal(usedOf('FIX-15'), 2);
  assert.equal(kvKeys(env, 'order:').length, kvBefore + 1);
  const kvOrder = JSON.parse(env.STORE_KV.store.get('order:' + online.json.orderNo).value);
  assert.equal(kvOrder.amountCents, 8500);
  assert.equal(kvOrder.unitPriceCents, 10000);
  const onlineRow = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', online.json.orderNo);
  assert.equal(onlineRow.amount_cents, 8500);
  assert.equal(onlineRow.request_id, null);
  const onlineMeta = dbRow(env, 'SELECT * FROM store_order_meta WHERE order_id = ?', online.json.orderNo);
  assert.equal(onlineMeta.subtotal_cents, 10000);
  assert.equal(onlineMeta.discount_cents, 1500);
  assert.equal(onlineMeta.coupon_code, 'FIX-15');
  const onlineEvent = dbRow(
    env,
    "SELECT * FROM store_order_events WHERE order_id = ? AND action = 'create_online'",
    online.json.orderNo
  );
  const onlineDetail = JSON.parse(onlineEvent.detail_json);
  assert.equal(onlineDetail.subtotalCents, 10000);
  assert.equal(onlineDetail.discountCents, 1500);
  assert.equal(onlineDetail.couponCode, 'FIX-15');

  // 在线无券：不出现 subtotal/discount 字段
  const onlineNoCoupon = await onlineOrder(env, { skuId: 'dyn-cp-on', quantity: 1 });
  assert.equal(onlineNoCoupon.status, 200, onlineNoCoupon.text);
  assert.equal(onlineNoCoupon.json.subtotalCents, undefined);
  assert.equal(onlineNoCoupon.json.discountCents, undefined);
  assert.equal(onlineNoCoupon.json.couponCode, undefined);
  assert.equal(onlineNoCoupon.json.amount, '100.00');

  // 在线券失效 / 范围 / 不存在 / 类型 / 期望金额不匹配 / 次数上限
  const usedBeforeOnlineErrors = usedOf('FIX-15');
  const kvCountBefore = kvKeys(env, 'order:').length;
  const onlinePast = await onlineOrder(env, {
    skuId: 'dyn-cp-on', quantity: 1, couponCode: 'PASTORD',
  });
  assertLegacyError(onlinePast, 400, 'COUPON_INVALID');
  assert.equal(onlinePast.json.error, '优惠券已过期');
  const onlineScope = await onlineOrder(env, {
    skuId: 'dyn-cp-on', quantity: 1, couponCode: 'PCT-20',
  });
  assertLegacyError(onlineScope, 400, 'COUPON_INVALID');
  assert.equal(onlineScope.json.error, '该优惠券不适用于当前商品');
  const onlineUnknown = await onlineOrder(env, {
    skuId: 'dyn-cp-on', quantity: 1, couponCode: 'NO-SUCH',
  });
  assertLegacyError(onlineUnknown, 400, 'COUPON_INVALID');
  assert.equal(onlineUnknown.json.error, '优惠券不存在');
  const onlineType = await onlineOrder(env, {
    skuId: 'dyn-cp-on', quantity: 1, couponCode: 123,
  });
  assertLegacyError(onlineType, 400, 'COUPON_INVALID');
  assert.equal(onlineType.json.error, 'couponCode 必须为字符串');
  const onlineMismatch = await onlineOrder(env, {
    skuId: 'dyn-cp-on', quantity: 1, couponCode: 'FIX-15', expectedAmount: '100',
  });
  assertLegacyError(onlineMismatch, 409, 'EXPECTED_AMOUNT_MISMATCH');
  assert.equal(onlineMismatch.json.error, '订单应付金额 85.00 元与 expectedAmount 100.00 元不一致');
  const onlineExhaust = await onlineOrder(env, {
    skuId: 'dyn-cp-on', quantity: 1, couponCode: 'MAX1',
  });
  assertLegacyError(onlineExhaust, 409, 'COUPON_EXHAUSTED');
  assert.equal(onlineExhaust.json.error, '优惠券使用次数已达上限');
  assert.equal(usedOf('FIX-15'), usedBeforeOnlineErrors, '在线失败路径不得扣次');
  assert.equal(kvKeys(env, 'order:').length, kvCountBefore, '在线失败路径不得残留 KV 订单');

  // 在线空串 couponCode 视为无券
  const emptyCoupon = await onlineOrder(env, {
    skuId: 'dyn-cp-on', quantity: 1, couponCode: '',
  });
  assert.equal(emptyCoupon.status, 200, emptyCoupon.text);
  assert.equal(emptyCoupon.json.amount, '100.00');
  assert.equal(emptyCoupon.json.couponCode, undefined);

  // 主站会员订单不能使用商店优惠券
  const memberCoupon = await onlineOrder(env, {
    skuId: 'pro-annual', quantity: 1, couponCode: 'FIX-15',
  });
  assertLegacyError(memberCoupon, 400, 'COUPON_INVALID');
  assert.equal(memberCoupon.json.error, '优惠券仅支持商店商品使用');
  assert.equal(usedOf('FIX-15'), usedBeforeOnlineErrors);
});

await test('并发抢占原子核销 + D1/KV 失败回补优惠券次数', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-con', name: '并发人工商品', priceCents: 5000, checkoutMode: 'manual',
    fulfillmentKind: 'manual_service',
  });
  await upsertProductOk(env, {
    skuId: 'dyn-con-on', name: '并发在线商品', priceCents: 5000, checkoutMode: 'online',
    fulfillmentKind: 'manual_service',
  });
  await upsertCouponOk(env, {
    code: 'ONCE', title: '仅一次', discountType: 'fixed_cents', discountValue: 500, maxUses: 1,
  });
  await upsertCouponOk(env, {
    code: 'FAILFIX', title: '回补券', discountType: 'fixed_cents', discountValue: 500, maxUses: 5,
  });
  const usedOf = (code) =>
    dbRow(env, 'SELECT used_count FROM store_coupons WHERE code = ?', code).used_count;

  // 并发三个请求抢同一张单次券：只允许一个成功
  const raceResponses = await Promise.all([
    manualOrder(env, { skuId: 'dyn-con', quantity: 1, requestId: 'req-race-a', couponCode: 'ONCE' }),
    manualOrder(env, { skuId: 'dyn-con', quantity: 1, requestId: 'req-race-b', couponCode: 'ONCE' }),
    manualOrder(env, { skuId: 'dyn-con', quantity: 1, requestId: 'req-race-c', couponCode: 'ONCE' }),
  ]);
  const statuses = raceResponses.map((r) => r.status).sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409, 409], raceResponses.map((r) => r.text).join(' | '));
  for (const res of raceResponses) {
    if (res.status === 409) {
      assertContractError(res, 409, 'COUPON_EXHAUSTED');
    } else {
      assert.equal(res.json.amount, 45);
    }
  }
  assert.equal(usedOf('ONCE'), 1);
  assert.equal(
    dbRow(env, 'SELECT COUNT(*) AS c FROM store_order_meta WHERE coupon_code = ?', 'ONCE').c,
    1,
    '并发失败者不得写出订单元数据'
  );

  // 人工订单 D1 batch 失败：整批回滚 + 回补优惠券次数
  env.STORE_DB.failNextBatch = true;
  const failManual = await manualOrder(env, {
    skuId: 'dyn-con', quantity: 1, requestId: 'req-fail-1', couponCode: 'FAILFIX',
  });
  assertContractError(failManual, 500, 'INTERNAL_ERROR');
  assert.equal(failManual.json.error, '服务器内部错误');
  assert.equal(usedOf('FAILFIX'), 0, 'D1 写失败后必须回补优惠券次数');
  assert.equal(dbRow(env, 'SELECT COUNT(*) AS c FROM store_orders WHERE request_id = ?', 'req-fail-1').c, 0);
  assert.equal(dbRow(env, 'SELECT COUNT(*) AS c FROM store_order_events WHERE request_id = ?', 'req-fail-1').c, 0);
  assert.equal(
    dbRow(env, 'SELECT COUNT(*) AS c FROM store_order_meta WHERE coupon_code = ?', 'FAILFIX').c,
    0
  );

  // 同一 requestId 重试成功（失败未占用幂等键）
  const retryManual = await manualOrder(env, {
    skuId: 'dyn-con', quantity: 1, requestId: 'req-fail-1', couponCode: 'FAILFIX',
  });
  assert.equal(retryManual.status, 200, retryManual.text);
  assert.equal(retryManual.json.amount, 45);
  assert.equal(usedOf('FAILFIX'), 1);

  // 在线订单 D1 登记失败：删除 KV 订单 + 回补次数 + 500 STORE_PERSIST_FAILED
  const kvOrderKeys = () => kvKeys(env, 'order:').length;
  const kvBefore = kvOrderKeys();
  const rowsBefore = dbRow(env, 'SELECT COUNT(*) AS c FROM store_orders').c;
  env.STORE_DB.failNextBatch = true;
  const failOnline = await onlineOrder(env, {
    skuId: 'dyn-con-on', quantity: 1, couponCode: 'FAILFIX',
  });
  assertLegacyError(failOnline, 500, 'STORE_PERSIST_FAILED');
  assert.equal(failOnline.json.error, '订单保存失败，请稍后重试');
  assert.equal(usedOf('FAILFIX'), 1, '在线 D1 登记失败后必须回补优惠券次数');
  assert.equal(kvOrderKeys(), kvBefore, '在线登记失败必须清理 KV 订单键');
  assert.equal(dbRow(env, 'SELECT COUNT(*) AS c FROM store_orders').c, rowsBefore);

  const retryOnline = await onlineOrder(env, {
    skuId: 'dyn-con-on', quantity: 1, couponCode: 'FAILFIX',
  });
  assert.equal(retryOnline.status, 200, retryOnline.text);
  assert.equal(retryOnline.json.amount, '45.00');
  assert.equal(usedOf('FAILFIX'), 2);
  assert.equal(kvOrderKeys(), kvBefore + 1);

  // KV saveOrder 失败：回补次数且不残留订单键
  const originalPut = env.STORE_KV.put.bind(env.STORE_KV);
  let failNextOrderPut = true;
  env.STORE_KV.put = async (key, value, options) => {
    if (failNextOrderPut && String(key).startsWith('order:')) {
      failNextOrderPut = false;
      throw new Error('simulated kv put failure');
    }
    return originalPut(key, value, options);
  };
  const kvBefore2 = kvOrderKeys();
  const failKv = await onlineOrder(env, {
    skuId: 'dyn-con-on', quantity: 1, couponCode: 'FAILFIX',
  });
  env.STORE_KV.put = originalPut;
  assertLegacyError(failKv, 500, 'INTERNAL_ERROR');
  assert.equal(failKv.json.error, '服务器内部错误');
  assert.equal(usedOf('FAILFIX'), 2, 'KV 保存失败后必须回补优惠券次数');
  assert.equal(kvOrderKeys(), kvBefore2);
  assert.equal(dbRow(env, 'SELECT COUNT(*) AS c FROM store_orders').c, rowsBefore + 1);
});

await test('会员价：D1 绑定后只认 memberProof，isStorePro 不能单独生效，失效凭证被拒', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-mem-manual', name: '会员价人工', priceCents: 10000, memberPriceCents: 8000,
    checkoutMode: 'manual', fulfillmentKind: 'manual_service',
  });
  await upsertProductOk(env, {
    skuId: 'dyn-mem-on', name: '会员价在线', priceCents: 10000, memberPriceCents: 8000,
    checkoutMode: 'online', fulfillmentKind: 'manual_service',
  });

  // 先开通真实年卡会员，取得有效 memberProof
  const { order: proOrder } = await createPaidOnlineOrder(env, {
    skuId: 'store-pro', quantity: 1, contact: '会员买家',
  });
  const proof = `${proOrder.orderNo}.${proOrder.queryToken}`;
  const proOrderId = proOrder.orderNo;

  // 人工订单：有效凭证享会员价并记录凭证来源
  const memManual = await manualOrder(env, {
    skuId: 'dyn-mem-manual', quantity: 1, requestId: 'req-mem-1', memberProof: proof,
  });
  assert.equal(memManual.status, 200, memManual.text);
  assert.equal(memManual.json.amount, 80);
  const memRow = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', memManual.json.orderId);
  assert.equal(memRow.member_priced, 1);
  assert.equal(memRow.member_proof_order_id, proOrderId);
  assert.equal(memRow.unit_price_cents, 8000);
  assert.equal(memRow.amount_cents, 8000);
  const memView = await adminOrderById(env, memManual.json.orderId);
  assert.equal(memView.memberPriced, true);
  assert.equal(memView.memberProofOrderId, proOrderId);
  assert.equal(memView.unitPrice, 80);
  assert.equal(memView.amount, 80);

  // 未携带凭证：原价
  const regularManual = await manualOrder(env, {
    skuId: 'dyn-mem-manual', quantity: 1, requestId: 'req-mem-reg',
  });
  assert.equal(regularManual.status, 200, regularManual.text);
  assert.equal(regularManual.json.amount, 100);
  const regRow = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', regularManual.json.orderId);
  assert.equal(regRow.member_priced, 0);
  assert.equal(regRow.member_proof_order_id, null);

  // 人工订单无效凭证 / 类型错误
  const badManualProof = await manualOrder(env, {
    skuId: 'dyn-mem-manual', quantity: 1, requestId: 'req-mem-bad', memberProof: 'BAD-ORDER.bad-token',
  });
  assertContractError(badManualProof, 403, 'INVALID_MEMBER_PROOF');
  assert.equal(badManualProof.json.error, '会员凭证无效或已过期');
  const typeManualProof = await manualOrder(env, {
    skuId: 'dyn-mem-manual', quantity: 1, requestId: 'req-mem-type', memberProof: 123,
  });
  assertContractError(typeManualProof, 400, 'INVALID_MEMBER_PROOF');
  assert.equal(typeManualProof.json.error, 'memberProof 必须为字符串');

  // 在线订单：有效凭证（无需 isStorePro 标记）享会员价
  const memOnline = await onlineOrder(env, {
    skuId: 'dyn-mem-on', quantity: 1, memberProof: proof, contact: '在线会员',
  });
  assert.equal(memOnline.status, 200, memOnline.text);
  assert.equal(memOnline.json.isStorePro, true);
  assert.equal(memOnline.json.unitPrice, '80.00');
  assert.equal(memOnline.json.amount, '80.00');
  const memOnlineRow = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', memOnline.json.orderNo);
  assert.equal(memOnlineRow.member_priced, 1);
  assert.equal(memOnlineRow.member_proof_order_id, proOrderId);

  // 在线不带凭证：原价、isStorePro=false
  const regOnline = await onlineOrder(env, { skuId: 'dyn-mem-on', quantity: 1 });
  assert.equal(regOnline.status, 200, regOnline.text);
  assert.equal(regOnline.json.isStorePro, false);
  assert.equal(regOnline.json.unitPrice, '100.00');
  assert.equal(regOnline.json.amount, '100.00');

  // 仅传 isStorePro:true 不能获得会员价；带无效凭证也不行
  const spoofOnline = await onlineOrder(env, {
    skuId: 'dyn-mem-on', quantity: 1, isStorePro: true,
  });
  assertLegacyError(spoofOnline, 403, 'MEMBER_PROOF_REQUIRED');
  assert.equal(spoofOnline.json.error, '会员价需提供有效的会员凭证 memberProof');
  const badOnlineProof = await onlineOrder(env, {
    skuId: 'dyn-mem-on', quantity: 1, isStorePro: true, memberProof: 'BAD-ORDER.bad-token',
  });
  assertLegacyError(badOnlineProof, 403, 'INVALID_MEMBER_PROOF');
  assert.equal(badOnlineProof.json.error, '会员凭证无效或已过期');
  const malformedProof = await onlineOrder(env, {
    skuId: 'dyn-mem-on', quantity: 1, memberProof: 'malformed-proof',
  });
  assertLegacyError(malformedProof, 403, 'INVALID_MEMBER_PROOF');
  assert.equal(malformedProof.json.error, '会员凭证无效或已过期');
  const typeOnlineProof = await onlineOrder(env, {
    skuId: 'dyn-mem-on', quantity: 1, memberProof: 123,
  });
  assertLegacyError(typeOnlineProof, 403, 'INVALID_MEMBER_PROOF');
  assert.equal(typeOnlineProof.json.error, '会员凭证无效');
  assert.equal(
    dbRow(env, 'SELECT COUNT(*) AS c FROM store_orders WHERE sku_id = ?', 'dyn-mem-on').c,
    2,
    '被拒绝的会员凭证下单不得落库'
  );

  // 会员凭证失效（停用 / 到期）后被拒
  env.STORE_DB.db.prepare('UPDATE store_memberships SET active = 0 WHERE order_id = ?').run(proOrderId);
  const inactiveProof = await onlineOrder(env, {
    skuId: 'dyn-mem-on', quantity: 1, memberProof: proof,
  });
  assertLegacyError(inactiveProof, 403, 'INVALID_MEMBER_PROOF');
  const inactivePreview = await previewCoupon(env, {
    code: 'FIX-15', skuId: 'dyn-mem-on', memberProof: proof,
  });
  // 该环境未建 FIX-15 券；仅验证不抛 500（券不存在 200 invalid）
  assert.equal(inactivePreview.status, 200, inactivePreview.text);
  env.STORE_DB.db.prepare('UPDATE store_memberships SET active = 1 WHERE order_id = ?').run(proOrderId);

  env.STORE_DB.db.prepare('UPDATE store_memberships SET expires_at = ? WHERE order_id = ?').run(
    iso(-DAY_MS),
    proOrderId
  );
  const expiredProof = await manualOrder(env, {
    skuId: 'dyn-mem-manual', quantity: 1, requestId: 'req-mem-exp', memberProof: proof,
  });
  assertContractError(expiredProof, 403, 'INVALID_MEMBER_PROOF');
  assert.equal(expiredProof.json.error, '会员凭证无效或已过期');
});

/* -------------------------------------------------------------------------- */
/* 9. 核款凭据 / 履约 / 会员 / 组合包 / 退款 / 关单 / 订单列表                    */
/* -------------------------------------------------------------------------- */

section('9. 人工核款凭据 / 履约动作 / 会员与组合包 / 库存分配 / 退款关单 / 订单列表');

function kvOrderRaw(env, orderNo) {
  const entry = env.STORE_KV.store.get(`order:${orderNo}`);
  if (!entry) return null;
  return typeof entry.value === 'string' ? entry.value : new TextDecoder().decode(entry.value);
}

function kvOrderJson(env, orderNo) {
  const raw = kvOrderRaw(env, orderNo);
  return raw ? JSON.parse(raw) : null;
}

function adminEvent(view, action) {
  return view.events.find((event) => event.action === action);
}

async function approveManual(env, orderId, overrides = {}) {
  const res = await fulfill(env, {
    orderId,
    action: 'confirm_paid',
    requestId: overrides.requestId || `req-approve-${orderId}`,
    note: overrides.note || '已核对到账',
    receivedAmount: overrides.receivedAmount,
    channel: overrides.channel || '微信',
    reference: overrides.reference || `REF-${orderId}`,
    ...(overrides.extra || {}),
  });
  return res;
}

await test('在线年卡 store-pro：demo 支付自动开通会员、KV 镜像、查询/会员视图与管理端审计', async () => {
  const env = makeEnv();
  const { order, confirm } = await createPaidOnlineOrder(env, {
    skuId: 'store-pro',
    quantity: 1,
    contact: 'buyer@example.com',
  });
  const orderNo = order.orderNo;
  assert.equal(order.amount, '99.00');
  assert.equal(confirm.status, 'PAID');
  assert.equal(confirm.ok, true);
  assert.equal(confirm.activationCode, `SPRO-${orderNo}`);
  assert.equal(confirm.mode, 'demo');

  const kvOrder = kvOrderJson(env, orderNo);
  assert.ok(kvOrder, 'KV 订单镜像应存在');
  assert.equal(kvOrder.status, 'PAID');
  assert.equal(kvOrder.activationCode, `SPRO-${orderNo}`);
  assert.equal(kvOrder.tradeNo, `DEMO-${orderNo}`);
  assert.equal(kvOrder.paidAmountCents, 9900);

  const row = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', orderNo);
  assert.equal(row.kind, 'online');
  assert.equal(row.mode, 'demo');
  assert.equal(row.status, 'PAID');
  assert.equal(row.fulfillment_status, 'COMPLETED');
  assert.equal(row.fulfillment_kind, 'membership_annual');
  assert.equal(row.voucher_code, `SPRO-${orderNo}`);
  assert.equal(row.delivery_code, null);
  assert.equal(row.paid_amount_cents, 9900);
  assert.equal(row.trade_no, `DEMO-${orderNo}`);
  assert.equal(row.payment_confirmed_by, 'demo');
  assert.ok(row.paid_at);
  assert.ok(row.delivered_at);

  const membership = dbRow(env, 'SELECT * FROM store_memberships WHERE order_id = ?', orderNo);
  assert.ok(membership, '应创建会员权益记录');
  assert.equal(membership.sku_id, 'store-pro');
  assert.equal(membership.active, 1);
  assert.equal(membership.starts_at, row.paid_at);
  assert.equal(membership.revoked_at, null);
  assert.equal(Date.parse(membership.expires_at) - Date.parse(membership.starts_at), 365 * DAY_MS);

  const lookup = await lookupOrder(env, orderNo, order.queryToken);
  assert.equal(lookup.status, 200, lookup.text);
  assert.deepEqual(lookup.json, {
    orderId: orderNo,
    skuId: 'store-pro',
    quantity: 1,
    amount: 99,
    status: 'PAID',
    fulfillmentStatus: 'COMPLETED',
    expiresAt: membership.expires_at,
  });

  const memberByOrder = await memberOf(env, { orderId: orderNo, queryToken: order.queryToken });
  assert.equal(memberByOrder.status, 200, memberByOrder.text);
  assert.deepEqual(memberByOrder.json, { active: true, expiresAt: membership.expires_at });

  const proof = `${orderNo}.${order.queryToken}`;
  const memberByProof = await memberOf(env, { memberProof: proof });
  assert.equal(memberByProof.status, 200, memberByProof.text);
  assert.deepEqual(memberByProof.json, { active: true, expiresAt: membership.expires_at });

  const memberByColon = await memberOf(env, { memberProof: `${orderNo}:${order.queryToken}` });
  assert.deepEqual(memberByColon.json, { active: true, expiresAt: membership.expires_at });

  const view = await adminOrderById(env, orderNo);
  assert.equal(view.status, 'PAID');
  assert.equal(view.fulfillmentStatus, 'COMPLETED');
  assert.equal(view.fulfillmentKind, 'membership_annual');
  assert.equal(view.paidAmount, 99);
  assert.equal(view.tradeNo, `DEMO-${orderNo}`);
  assert.equal(view.paymentConfirmedBy, 'demo');
  assert.equal(view.voucherCode, `SPRO-${orderNo}`);
  assert.ok(view.deliveredAt);
  assert.equal(view.member.active, true);
  assert.equal(view.member.expiresAt, membership.expires_at);
  assert.equal(view.member.startsAt, membership.starts_at);
  assert.equal(view.member.revokedAt, undefined);
  assert.deepEqual(view.events.map((event) => event.action), [
    'create_online',
    'payment_confirmed',
    'membership_granted',
  ]);
  const granted = adminEvent(view, 'membership_granted');
  assert.equal(granted.detail.startsAt, membership.starts_at);
  assert.equal(granted.detail.expiresAt, membership.expires_at);
  assert.match(granted.note, /^年卡权益已生效，到期时间 /);

  const status = await call(env, 'GET', `/api/orders/status?orderNo=${orderNo}&token=${order.queryToken}`);
  assert.equal(status.status, 200, status.text);
  assert.equal(status.json.status, 'PAID');
  assert.equal(status.json.activationCode, `SPRO-${orderNo}`);
});

await test('组合包 bundle_pro_plus_sku：开通会员+待履约，start/complete 状态机、幂等冲突与退款撤权', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-bundle',
    name: 'Pro 组合包',
    priceCents: 19900,
    memberPriceCents: 16900,
    checkoutMode: 'online',
    fulfillmentKind: 'bundle_pro_plus_sku',
    bundleTargetSku: 'chatgpt-plus',
  });
  const { order, confirm } = await createPaidOnlineOrder(env, {
    skuId: 'dyn-bundle',
    quantity: 1,
    contact: 'bundle@example.com',
    accountInfo: '账号 bundle@example.com',
  });
  const orderNo = order.orderNo;
  assert.equal(order.amount, '199.00');
  assert.equal(confirm.status, 'PAID');

  const startRow = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', orderNo);
  assert.equal(startRow.status, 'PAID');
  assert.equal(startRow.fulfillment_status, 'PENDING_FULFILLMENT');
  assert.equal(startRow.voucher_code, `SPRO-${orderNo}`);
  assert.equal(startRow.delivered_at, null);
  assert.equal(startRow.fulfillment_kind, 'membership_annual', '存储列按旧 CHECK 映射为 membership_annual');

  const membership = dbRow(env, 'SELECT * FROM store_memberships WHERE order_id = ?', orderNo);
  assert.equal(membership.active, 1);
  const proof = `${orderNo}.${order.queryToken}`;
  const memberByProof = await memberOf(env, { memberProof: proof });
  assert.deepEqual(memberByProof.json, { active: true, expiresAt: membership.expires_at });

  const view0 = await adminOrderById(env, orderNo);
  assert.equal(view0.fulfillmentKind, 'bundle_pro_plus_sku');
  assert.equal(view0.bundleTargetSku, 'chatgpt-plus');
  assert.equal(view0.accountInfo, '账号 bundle@example.com');
  assert.equal(view0.member.active, true);
  const granted = adminEvent(view0, 'membership_granted');
  assert.equal(granted.detail.bundle, true);
  assert.equal(granted.detail.bundleTargetSku, 'chatgpt-plus');
  assert.equal(granted.detail.targetFulfillment, 'PENDING_FULFILLMENT');
  assert.match(granted.note, /待履约交付/);

  const earlyComplete = await fulfill(env, {
    orderId: orderNo,
    action: 'complete',
    requestId: 'req-bundle-early',
    note: '未 start 直接完成',
  });
  assertContractError(earlyComplete, 409, 'INVALID_STATE');
  assert.equal(earlyComplete.json.error, '订单尚未分派（需先 start 进入 IN_PROGRESS），禁止直接完成履约');

  const start = await fulfill(env, {
    orderId: orderNo,
    action: 'start',
    requestId: 'req-bundle-start',
    note: '开始交付附带商品',
  });
  assert.equal(start.status, 200, start.text);
  assert.equal(start.json.ok, undefined);
  assert.equal(start.json.action, 'start');
  assert.equal(start.json.requestId, 'req-bundle-start');
  assert.equal(start.json.idempotent, false);
  assert.equal(start.json.fulfillmentStatus, 'IN_PROGRESS');
  const startEvent = adminEvent(start.json, 'start');
  assert.equal(startEvent.fromFulfillment, 'PENDING_FULFILLMENT');
  assert.equal(startEvent.toFulfillment, 'IN_PROGRESS');

  const startReplay = await fulfill(env, {
    orderId: orderNo,
    action: 'start',
    requestId: 'req-bundle-start',
  });
  assert.equal(startReplay.status, 200, startReplay.text);
  assert.equal(startReplay.json.idempotent, true);
  assert.equal(startReplay.json.action, 'start');
  assert.equal(startReplay.json.fulfillmentStatus, 'IN_PROGRESS');

  const conflictAction = await fulfill(env, {
    orderId: orderNo,
    action: 'complete',
    requestId: 'req-bundle-start',
  });
  assertContractError(conflictAction, 409, 'REQUEST_ID_CONFLICT');
  assert.equal(conflictAction.json.error, 'requestId 已用于其他订单或操作');

  const complete = await fulfill(env, {
    orderId: orderNo,
    action: 'complete',
    requestId: 'req-bundle-complete',
    note: '已交付 chatgpt-plus 月卡',
  });
  assert.equal(complete.status, 200, complete.text);
  assert.equal(complete.json.action, 'complete');
  assert.equal(complete.json.idempotent, false);
  assert.equal(complete.json.fulfillmentStatus, 'COMPLETED');
  assert.ok(complete.json.deliveredAt);
  assert.equal(complete.json.fulfillmentNote, '账号 bundle@example.com\n已交付 chatgpt-plus 月卡');
  assert.equal(complete.json.member.active, true);
  const completeEvent = adminEvent(complete.json, 'complete');
  assert.equal(completeEvent.fromFulfillment, 'IN_PROGRESS');
  assert.equal(completeEvent.toFulfillment, 'COMPLETED');
  assert.deepEqual(completeEvent.detail, { reissuedFromRestock: false });

  const completeAgain = await fulfill(env, {
    orderId: orderNo,
    action: 'complete',
    requestId: 'req-bundle-complete-2',
  });
  assertContractError(completeAgain, 409, 'ALREADY_COMPLETED');
  assert.equal(completeAgain.json.error, '订单履约已完成');

  const startCompleted = await fulfill(env, {
    orderId: orderNo,
    action: 'start',
    requestId: 'req-bundle-start-2',
  });
  assertContractError(startCompleted, 409, 'INVALID_STATE');
  assert.equal(startCompleted.json.error, '仅待履约订单可以开始履约');

  const partial = await refundOrder(env, {
    orderNo,
    refundAmount: '50',
    reason: '部分退款',
    outRequestNo: 'RF-BUNDLE-P1',
  });
  assert.equal(partial.status, 200, partial.text);
  assert.equal(partial.json.ok, true);
  assert.equal(partial.json.refundAmount, '50.00');
  assert.equal(partial.json.refundedAmount, '50.00');
  assert.equal(partial.json.remainingRefundable, '149.00');
  assert.equal(partial.json.status, 'PAID');
  assert.equal(partial.json.mode, 'demo');
  assert.equal(partial.json.idempotent, undefined);
  const afterPartial = await adminOrderById(env, orderNo);
  assert.equal(afterPartial.status, 'PAID');
  assert.equal(afterPartial.refundedAmount, 50);
  assert.equal(afterPartial.refundedAt, undefined);
  assert.equal(afterPartial.member.active, true, '部分退款不撤销会员权益');
  assert.equal(afterPartial.fulfillmentStatus, 'COMPLETED');
  const partialEvent = adminEvent(afterPartial, 'refund_partial');
  assert.equal(partialEvent.requestId, 'refund:RF-BUNDLE-P1');
  assert.equal(partialEvent.detail.full, false);
  assert.equal(partialEvent.detail.amountCents, 5000);

  const full = await refundOrder(env, {
    orderNo,
    reason: '协商全额退款',
    outRequestNo: 'RF-BUNDLE-FULL',
  });
  assert.equal(full.status, 200, full.text);
  assert.equal(full.json.ok, true);
  assert.equal(full.json.refundAmount, '149.00');
  assert.equal(full.json.refundedAmount, '199.00');
  assert.equal(full.json.remainingRefundable, '0.00');
  assert.equal(full.json.refundStatus, 'SUCCESS');
  assert.equal(full.json.fundChange, 'Y');
  assert.equal(full.json.status, 'REFUNDED');
  assert.equal(full.json.mode, 'demo');
  assert.equal(full.json.refund.outRequestNo, 'RF-BUNDLE-FULL');
  assert.equal(full.json.refund.amountCents, 14900);

  const afterFull = await adminOrderById(env, orderNo);
  assert.equal(afterFull.status, 'REFUNDED');
  assert.equal(afterFull.refundedAmount, 199);
  assert.ok(afterFull.refundedAt);
  assert.equal(afterFull.member.active, false);
  assert.ok(afterFull.member.revokedAt);
  assert.equal(afterFull.member.revokeReason, '协商全额退款');
  assert.ok(adminEvent(afterFull, 'revoke_membership'));
  assert.equal(adminEvent(afterFull, 'refund').detail.amountCents, 14900);
  assert.equal(adminEvent(afterFull, 'refund').requestId, 'refund:RF-BUNDLE-FULL');

  const revokedMember = await memberOf(env, { memberProof: proof });
  assert.equal(revokedMember.status, 200, revokedMember.text);
  assert.deepEqual(revokedMember.json, { active: false, expiresAt: membership.expires_at });
  const kvOrder = kvOrderJson(env, orderNo);
  assert.equal(kvOrder.status, 'REFUNDED');
  assert.equal(kvOrder.activationCode, undefined);
  assert.equal(kvOrder.refundedAmountCents, 19900);

  const replayFull = await refundOrder(env, {
    orderNo,
    reason: '协商全额退款',
    outRequestNo: 'RF-BUNDLE-FULL',
  });
  assert.equal(replayFull.status, 200, replayFull.text);
  assert.equal(replayFull.json.idempotent, true);
  assert.equal(replayFull.json.refundAmount, '149.00');
  assert.equal(replayFull.json.refundedAmount, '199.00');
  assert.equal(replayFull.json.remainingRefundable, '0.00');
  assert.equal(replayFull.json.status, 'REFUNDED');
  assert.equal((await adminOrderById(env, orderNo)).refundedAmount, 199);
});

await test('凭证类库存：核款即分配凭证、KV 镜像、start/complete 交付、缺货转 WAIT_RESTOCK 与补货重试', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-vch',
    name: '代充凭证商品',
    priceCents: 5000,
    checkoutMode: 'manual',
    fulfillmentKind: 'voucher_topup',
  });
  await importStock(env, 'dyn-vch', ['VCH-1', 'VCH-2', 'VCH-3']);

  const created = await manualOrder(env, {
    skuId: 'dyn-vch',
    quantity: 2,
    requestId: 'req-vch-1',
    contact: 'v@example.com',
    accountInfo: 'acct: user@example.com',
  });
  assert.equal(created.status, 200, created.text);
  assert.equal(created.json.amount, 100);
  const orderId = created.json.orderId;

  const confirmed = await approveManual(env, orderId, {
    requestId: 'req-vch-confirm-1',
    receivedAmount: '100.00',
    channel: '微信',
    reference: 'WX-VCH-1',
  });
  assert.equal(confirmed.status, 200, confirmed.text);
  assert.equal(confirmed.json.status, 'PAID');
  assert.equal(confirmed.json.fulfillmentStatus, 'PENDING_FULFILLMENT');
  assert.equal(confirmed.json.voucherCode, 'VCH-1\nVCH-2');
  assert.equal(confirmed.json.deliveryCode, undefined);
  assert.equal(confirmed.json.deliveredAt, undefined);
  assert.equal(confirmed.json.fulfillmentKind, 'voucher_topup');
  assert.equal(confirmed.json.accountInfo, 'acct: user@example.com');
  assert.equal(confirmed.json.paymentChannel, '微信');
  assert.equal(confirmed.json.paymentReference, 'WX-VCH-1');

  const issued = adminEvent(confirmed.json, 'voucher_issued');
  assert.ok(issued, '应记录 voucher_issued 事件');
  assert.equal(issued.note, '已发放 2 条代充凭证（实际交付仍需人工履约完成）');
  assert.deepEqual(issued.detail, { count: 2, purpose: 'voucher' });
  assert.equal(issued.fromFulfillment, 'UNFULFILLED');
  assert.equal(issued.toFulfillment, 'PENDING_FULFILLMENT');

  const stockRows = dbRows(env, 'SELECT * FROM store_stock_codes WHERE sku_id = ? ORDER BY id ASC', 'dyn-vch');
  assert.deepEqual(
    stockRows.map((r) => [r.code, r.status, r.order_id, r.purpose]),
    [
      ['VCH-1', 'ALLOCATED', orderId, 'voucher'],
      ['VCH-2', 'ALLOCATED', orderId, 'voucher'],
      ['VCH-3', 'AVAILABLE', null, null],
    ]
  );

  // 人工订单只写 D1；KV 中不存在镜像订单，查询走 D1 回退
  assert.equal(kvOrderJson(env, orderId), null);

  const lookup = await lookupOrder(env, orderId, created.json.queryToken);
  assert.equal(lookup.status, 200, lookup.text);
  assert.equal(lookup.json.amount, 100);
  assert.equal(lookup.json.status, 'PAID');
  assert.equal(lookup.json.fulfillmentStatus, 'PENDING_FULFILLMENT');
  assert.equal(lookup.json.expiresAt, undefined);

  const notMember = await memberOf(env, { orderId, queryToken: created.json.queryToken });
  assertContractError(notMember, 400, 'NOT_MEMBERSHIP_ORDER');
  assert.equal(notMember.json.error, '该订单不是年卡会员订单');
  const badProof = await memberOf(env, { memberProof: `${orderId}.${created.json.queryToken}` });
  assertContractError(badProof, 403, 'INVALID_MEMBER_PROOF');
  assert.equal(badProof.json.error, '会员凭证无效');

  const started = await fulfill(env, {
    orderId,
    action: 'start',
    requestId: 'req-vch-start-1',
    note: '已开始代充',
  });
  assert.equal(started.status, 200, started.text);
  assert.equal(started.json.fulfillmentStatus, 'IN_PROGRESS');
  assert.equal(adminEvent(started.json, 'start').fromFulfillment, 'PENDING_FULFILLMENT');
  assert.equal(adminEvent(started.json, 'start').toFulfillment, 'IN_PROGRESS');

  const completed = await fulfill(env, {
    orderId,
    action: 'complete',
    requestId: 'req-vch-complete-1',
    note: '已代充完成',
  });
  assert.equal(completed.status, 200, completed.text);
  assert.equal(completed.json.fulfillmentStatus, 'COMPLETED');
  assert.ok(completed.json.deliveredAt);
  assert.equal(completed.json.fulfillmentNote, 'acct: user@example.com\n已代充完成');
  assert.equal(completed.json.voucherCode, 'VCH-1\nVCH-2');

  // 缺货：仅剩 1 条可用库存，下单 2 件 → 核款后转 WAIT_RESTOCK
  const shortage = await manualOrder(env, {
    skuId: 'dyn-vch',
    quantity: 2,
    requestId: 'req-vch-2',
  });
  assert.equal(shortage.status, 200, shortage.text);
  const shortId = shortage.json.orderId;
  const shortConfirm = await approveManual(env, shortId, {
    requestId: 'req-vch-confirm-2',
    receivedAmount: '100.00',
    channel: '支付宝',
    reference: 'ALI-VCH-2',
  });
  assert.equal(shortConfirm.status, 200, shortConfirm.text);
  assert.equal(shortConfirm.json.status, 'PAID');
  assert.equal(shortConfirm.json.fulfillmentStatus, 'WAIT_RESTOCK');
  assert.equal(shortConfirm.json.voucherCode, undefined);
  const waitEvent = adminEvent(shortConfirm.json, 'wait_restock');
  assert.equal(waitEvent.note, '库存不足：需要 2 条，当前可用 1 条，已转待补发');
  assert.deepEqual(waitEvent.detail, { required: 2, available: 1 });
  assert.equal(waitEvent.actor, 'admin');
  const afterShort = dbRow(env, 'SELECT * FROM store_stock_codes WHERE code = ?', 'VCH-3');
  assert.equal(afterShort.status, 'AVAILABLE');
  assert.equal(afterShort.order_id, null);

  const blockedStart = await fulfill(env, {
    orderId: shortId,
    action: 'start',
    requestId: 'req-vch-start-2',
  });
  assertContractError(blockedStart, 409, 'STOCK_NOT_READY');
  assert.equal(blockedStart.json.error, '库存不足待补发：需要 2 条，当前可用 1 条，尚不能开始履约');

  await importStock(env, 'dyn-vch', ['VCH-4']);
  const retried = await fulfill(env, {
    orderId: shortId,
    action: 'start',
    requestId: 'req-vch-start-2b',
    note: '补货后开始履约',
  });
  assert.equal(retried.status, 200, retried.text);
  assert.equal(retried.json.fulfillmentStatus, 'IN_PROGRESS');
  assert.equal(retried.json.voucherCode, 'VCH-3\nVCH-4');
  const retriedEvent = adminEvent(retried.json, 'start');
  assert.deepEqual(retriedEvent.detail, { reallocatedFromRestock: true });
  assert.equal(retriedEvent.fromFulfillment, 'PENDING_FULFILLMENT');
  assert.equal(retriedEvent.toFulfillment, 'IN_PROGRESS');
  const restockIssued = adminEvent(retried.json, 'voucher_issued');
  assert.ok(restockIssued);
  const rowsAfter = dbRows(env, 'SELECT code, status, order_id FROM store_stock_codes WHERE sku_id = ? ORDER BY id ASC', 'dyn-vch');
  assert.deepEqual(
    rowsAfter.map((r) => [r.code, r.status, r.order_id]),
    [
      ['VCH-1', 'ALLOCATED', orderId],
      ['VCH-2', 'ALLOCATED', orderId],
      ['VCH-3', 'ALLOCATED', shortId],
      ['VCH-4', 'ALLOCATED', shortId],
    ]
  );
  const replayStart = await fulfill(env, {
    orderId: shortId,
    action: 'start',
    requestId: 'req-vch-start-2b',
  });
  assert.equal(replayStart.status, 200, replayStart.text);
  assert.equal(replayStart.json.idempotent, true);
  assert.equal(replayStart.json.action, 'start');
});

await test('人工核款 confirm_paid：凭据校验矩阵、声明式/嵌套字段、流水号去重、幂等重放与跨单冲突', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-cf',
    name: '核款测试商品',
    priceCents: 8500,
    checkoutMode: 'manual',
    fulfillmentKind: 'voucher_topup',
  });
  await upsertProductOk(env, {
    skuId: 'dyn-cf-on',
    name: '核款测试在线商品',
    priceCents: 8500,
    checkoutMode: 'online',
    fulfillmentKind: 'voucher_topup',
  });
  await importStock(env, 'dyn-cf', ['CF-1', 'CF-2']);
  await importStock(env, 'dyn-cf-on', ['CF-ON-1']);

  const orderA = (await manualOrder(env, { skuId: 'dyn-cf', quantity: 1, requestId: 'req-cf-a', contact: 'a@example.com' })).json.orderId;
  const orderB = (await manualOrder(env, { skuId: 'dyn-cf', quantity: 1, requestId: 'req-cf-b' })).json.orderId;
  const online = await createPaidOnlineOrder(env, { skuId: 'dyn-cf-on', quantity: 1, contact: 'on@example.com' });
  const onlineId = online.order.orderNo;

  // 通用字段校验
  const badAction = await fulfill(env, { orderId: orderA, action: 'ship', requestId: 'req-cf-x1' });
  assertContractError(badAction, 400, 'INVALID_ACTION');
  assert.equal(badAction.json.error, 'action 仅支持 confirm_paid/start/complete/after_sale');
  const noAction = await fulfill(env, { orderId: orderA, requestId: 'req-cf-x2' });
  assertContractError(noAction, 400, 'INVALID_ACTION');
  const noOrderId = await fulfill(env, { action: 'confirm_paid', requestId: 'req-cf-x3' });
  assertContractError(noOrderId, 400, 'MISSING_ORDER_ID');
  assert.equal(noOrderId.json.error, '缺少 orderId');
  const badOrderId = await fulfill(env, { orderId: 'bad id!', action: 'confirm_paid', requestId: 'req-cf-x4' });
  assertContractError(badOrderId, 400, 'INVALID_ORDER_ID');
  assert.equal(badOrderId.json.error, 'orderId 格式不合法');
  const badNote = await fulfill(env, { orderId: orderA, action: 'confirm_paid', requestId: 'req-cf-x5', note: 123 });
  assertContractError(badNote, 400, 'INVALID_NOTE');
  assert.equal(badNote.json.error, 'note 必须为字符串');
  const missingReq = await fulfill(env, { orderId: orderA, action: 'confirm_paid', note: 'x' });
  assertContractError(missingReq, 400, 'MISSING_REQUEST_ID');
  assert.equal(missingReq.json.error, '缺少 requestId');
  const emptyReq = await fulfill(env, { orderId: orderA, action: 'confirm_paid', note: 'x', requestId: '   ' });
  assertContractError(emptyReq, 400, 'MISSING_REQUEST_ID');
  const badReqType = await fulfill(env, { orderId: orderA, action: 'confirm_paid', note: 'x', requestId: 123 });
  assertContractError(badReqType, 400, 'INVALID_REQUEST_ID');
  assert.equal(badReqType.json.error, 'requestId 格式不合法');
  const badReqPattern = await fulfill(env, { orderId: orderA, action: 'confirm_paid', note: 'x', requestId: 'bad id!' });
  assertContractError(badReqPattern, 400, 'INVALID_REQUEST_ID');
  const missingOrder = await fulfill(env, {
    orderId: 'EC0000000000000000NOPE',
    action: 'confirm_paid',
    requestId: 'req-cf-nope',
  });
  assertContractError(missingOrder, 404, 'ORDER_NOT_FOUND');
  assert.equal(missingOrder.json.error, '订单不存在');

  // confirm_paid 凭据校验矩阵
  const reqBase = { orderId: orderA, action: 'confirm_paid' };
  const noNote = await fulfill(env, { ...reqBase, requestId: 'req-cf-1' });
  assertContractError(noNote, 400, 'MISSING_PAYMENT_NOTE');
  assert.equal(noNote.json.error, 'confirm_paid 必须提供非空核款凭据说明 note');
  const blankNote = await fulfill(env, { ...reqBase, requestId: 'req-cf-1', note: '   ' });
  assertContractError(blankNote, 400, 'MISSING_PAYMENT_NOTE');

  const noAmount = await fulfill(env, { ...reqBase, requestId: 'req-cf-2', note: '已核对到账' });
  assertContractError(noAmount, 400, 'MISSING_RECEIVED_AMOUNT');
  assert.equal(noAmount.json.error, 'confirm_paid 必须提供实收金额 receivedAmount');
  const badAmountText = await fulfill(env, { ...reqBase, requestId: 'req-cf-3', note: '已核对到账', receivedAmount: 'abc' });
  assertContractError(badAmountText, 400, 'INVALID_RECEIVED_AMOUNT');
  assert.equal(badAmountText.json.error, 'receivedAmount 必须为大于 0 且最多两位小数的金额（元）');
  const zeroAmount = await fulfill(env, { ...reqBase, requestId: 'req-cf-3', note: '已核对到账', receivedAmount: '0' });
  assertContractError(zeroAmount, 400, 'INVALID_RECEIVED_AMOUNT');
  const mismatch = await fulfill(env, {
    ...reqBase,
    requestId: 'req-cf-4',
    note: '已核对到账',
    receivedAmount: '84.99',
    channel: '微信',
    reference: 'WX-MISMATCH',
  });
  assertContractError(mismatch, 409, 'RECEIVED_AMOUNT_MISMATCH');
  assert.equal(mismatch.json.error, '实收金额 84.99 元与订单应收 85.00 元不一致，禁止核款');

  const noChannel = await fulfill(env, {
    ...reqBase,
    requestId: 'req-cf-5',
    note: '已核对到账',
    receivedAmount: '85.00',
    reference: 'WX-NOCH',
  });
  assertContractError(noChannel, 400, 'MISSING_PAYMENT_CHANNEL');
  assert.equal(noChannel.json.error, 'confirm_paid 必须提供收款渠道 channel');
  const badChannel = await fulfill(env, {
    ...reqBase,
    requestId: 'req-cf-6',
    note: '已核对到账',
    receivedAmount: '85',
    channel: 123,
    reference: 'WX-BADCH',
  });
  assertContractError(badChannel, 400, 'INVALID_PAYMENT_CHANNEL');
  assert.equal(badChannel.json.error, '收款渠道必须为字符串');
  const noReference = await fulfill(env, {
    ...reqBase,
    requestId: 'req-cf-7',
    note: '已核对到账',
    receivedAmount: '85',
    channel: '微信',
  });
  assertContractError(noReference, 400, 'MISSING_PAYMENT_REFERENCE');
  assert.equal(noReference.json.error, 'confirm_paid 必须提供可追溯的支付流水号 reference');
  const badReference = await fulfill(env, {
    ...reqBase,
    requestId: 'req-cf-8',
    note: '已核对到账',
    receivedAmount: '85',
    channel: '微信',
    reference: 456,
  });
  assertContractError(badReference, 400, 'INVALID_PAYMENT_REFERENCE');
  assert.equal(badReference.json.error, '支付流水号必须为字符串');

  assert.equal(dbRow(env, 'SELECT status FROM store_orders WHERE order_id = ?', orderA).status, 'PENDING');
  assert.equal(
    dbRow(env, "SELECT COUNT(*) AS c FROM store_order_events WHERE order_id = ? AND action = 'confirm_paid'", orderA).c,
    0
  );

  // 兼容旧 CLI 前缀：从 note 解析金额/渠道/凭证
  const legacyNote = '核对到账 ¥85；渠道 微信；凭证 WX-NOTE-1';
  const okNote = await fulfill(env, { ...reqBase, requestId: 'req-cf-ok-note', note: legacyNote });
  assert.equal(okNote.status, 200, okNote.text);
  assert.equal(okNote.json.ok, undefined);
  assert.equal(okNote.json.action, 'confirm_paid');
  assert.equal(okNote.json.requestId, 'req-cf-ok-note');
  assert.equal(okNote.json.idempotent, false);
  assert.equal(okNote.json.status, 'PAID');
  assert.equal(okNote.json.fulfillmentStatus, 'PENDING_FULFILLMENT');
  assert.equal(okNote.json.paidAmount, 85);
  assert.ok(okNote.json.paidAt);
  assert.equal(okNote.json.tradeNo, 'WX-NOTE-1');
  assert.equal(okNote.json.paymentConfirmedBy, 'admin');
  assert.equal(okNote.json.paymentConfirmedNote, legacyNote);
  assert.equal(okNote.json.paymentChannel, '微信');
  assert.equal(okNote.json.paymentReference, 'WX-NOTE-1');
  assert.equal(okNote.json.voucherCode, 'CF-1');
  const confirmEvent = adminEvent(okNote.json, 'confirm_paid');
  assert.equal(confirmEvent.requestId, 'req-cf-ok-note');
  assert.equal(confirmEvent.actor, 'admin');
  assert.equal(confirmEvent.fromStatus, 'PENDING');
  assert.equal(confirmEvent.toStatus, 'PAID');
  assert.deepEqual(confirmEvent.detail, {
    source: 'manual_reconciliation',
    channel: '微信',
    reference: 'WX-NOTE-1',
    tradeNo: 'WX-NOTE-1',
    receivedAmountCents: 8500,
    expectedAmountCents: 8500,
  });

  // 幂等重放：不重复写事件/发码，无需再次提供凭据
  const eventsBefore = dbRow(env, 'SELECT COUNT(*) AS c FROM store_order_events WHERE order_id = ?', orderA).c;
  const replay = await fulfill(env, { orderId: orderA, action: 'confirm_paid', requestId: 'req-cf-ok-note' });
  assert.equal(replay.status, 200, replay.text);
  assert.equal(replay.json.idempotent, true);
  assert.equal(replay.json.action, 'confirm_paid');
  assert.equal(replay.json.paymentChannel, '微信');
  assert.equal(replay.json.paymentReference, 'WX-NOTE-1');
  assert.equal(dbRow(env, 'SELECT COUNT(*) AS c FROM store_order_events WHERE order_id = ?', orderA).c, eventsBefore);

  const replayWrongAction = await fulfill(env, { orderId: orderA, action: 'start', requestId: 'req-cf-ok-note' });
  assertContractError(replayWrongAction, 409, 'REQUEST_ID_CONFLICT');
  assert.equal(replayWrongAction.json.error, 'requestId 已用于其他订单或操作');
  const replayWrongOrder = await fulfill(env, { orderId: orderB, action: 'confirm_paid', requestId: 'req-cf-ok-note' });
  assertContractError(replayWrongOrder, 409, 'REQUEST_ID_CONFLICT');

  const alreadyPaid = await fulfill(env, {
    orderId: orderA,
    action: 'confirm_paid',
    requestId: 'req-cf-again',
    note: '已核对到账',
    receivedAmount: '85',
    channel: '微信',
    reference: 'WX-AGAIN',
  });
  assertContractError(alreadyPaid, 409, 'ALREADY_PAID');
  assert.equal(alreadyPaid.json.error, '订单已确认收款');

  // 流水号重复核账（不同订单）
  const duplicateRef = await fulfill(env, {
    orderId: orderB,
    action: 'confirm_paid',
    requestId: 'req-cf-dup',
    note: '已核对到账',
    receivedAmount: '85',
    channel: '微信',
    reference: 'WX-NOTE-1',
  });
  assertContractError(duplicateRef, 409, 'PAYMENT_REFERENCE_DUPLICATE');
  assert.equal(duplicateRef.json.error, `支付流水号已被订单 ${orderA} 使用，禁止重复核账`);

  // 嵌套 payment 对象字段
  const nested = await fulfill(env, {
    orderId: orderB,
    action: 'confirm_paid',
    requestId: 'req-cf-ok-nested',
    note: '线下收款已核对',
    payment: { amount: '85', channel: '微信转账', reference: 'WX-NEST-2' },
  });
  assert.equal(nested.status, 200, nested.text);
  assert.equal(nested.json.status, 'PAID');
  assert.equal(nested.json.paymentChannel, '微信转账');
  assert.equal(nested.json.paymentReference, 'WX-NEST-2');
  assert.equal(nested.json.voucherCode, 'CF-2');
  assert.equal(nested.json.paymentConfirmedNote, '线下收款已核对');

  // 在线订单不允许人工核款
  const onlineConfirm = await fulfill(env, {
    orderId: onlineId,
    action: 'confirm_paid',
    requestId: 'req-cf-online',
    note: '已核对到账',
    receivedAmount: '85',
    channel: '支付宝',
    reference: 'ALI-CF-ON',
  });
  assertContractError(onlineConfirm, 409, 'ONLINE_ORDER_NEEDS_VERIFIED_PAYMENT');
  assert.equal(onlineConfirm.json.error, '在线支付订单只能由支付宝回调/查单确认收款，不能人工确认');
  assert.equal(dbRow(env, 'SELECT status FROM store_orders WHERE order_id = ?', onlineId).status, 'PAID');
  assert.equal(
    dbRow(env, "SELECT COUNT(*) AS c FROM store_order_events WHERE order_id = ? AND action = 'confirm_paid'", onlineId).c,
    0
  );
});

await test('履约别名与生命周期：confirm-paid/start/complete/after-sale 覆盖 action、非法状态机与 requestId 冲突', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-lc',
    name: '生命周期测试商品',
    priceCents: 3000,
    checkoutMode: 'manual',
    fulfillmentKind: 'voucher_topup',
  });
  await importStock(env, 'dyn-lc', ['LC-1', 'LC-2']);

  const lc1 = (await manualOrder(env, {
    skuId: 'dyn-lc',
    quantity: 1,
    requestId: 'req-lc-1',
    accountInfo: 'user-account',
  })).json.orderId;
  const lc2 = (await manualOrder(env, { skuId: 'dyn-lc', quantity: 1, requestId: 'req-lc-2' })).json.orderId;
  const lc3 = (await manualOrder(env, { skuId: 'dyn-lc', quantity: 1, requestId: 'req-lc-pending' })).json.orderId;

  // 别名仅支持 POST（契约裸错误，且在鉴权前）
  for (const alias of ['confirm-paid', 'start', 'complete', 'after-sale']) {
    const getRes = await adminCall(env, `/api/admin/orders/${alias}`, undefined, { method: 'GET' });
    assertContractError(getRes, 405, 'METHOD_NOT_ALLOWED');
    assert.equal(getRes.json.error, '该接口仅支持 POST JSON');
  }

  // confirm-paid 别名：请求体里的 action 必须被别名覆盖为 confirm_paid
  const confirmed = await adminCall(env, '/api/admin/orders/confirm-paid', {
    orderId: lc1,
    action: 'start',
    requestId: 'req-lc-c1',
    note: '别名核款',
    receivedAmount: '30',
    channel: '微信',
    reference: 'WX-LC-1',
  });
  assert.equal(confirmed.status, 200, confirmed.text);
  assert.equal(confirmed.json.ok, undefined);
  assert.equal(confirmed.json.action, 'confirm_paid');
  assert.equal(confirmed.json.requestId, 'req-lc-c1');
  assert.equal(confirmed.json.idempotent, false);
  assert.equal(confirmed.json.status, 'PAID');
  assert.equal(confirmed.json.fulfillmentStatus, 'PENDING_FULFILLMENT');
  assert.equal(confirmed.json.voucherCode, 'LC-1');
  assert.equal(confirmed.json.accountInfo, 'user-account');
  assert.ok(adminEvent(confirmed.json, 'confirm_paid'));
  assert.equal(adminEvent(confirmed.json, 'start'), undefined, '别名不应执行请求体里的 action');

  // start 别名：请求体里的 action 被覆盖为 start
  const started = await adminCall(env, '/api/admin/orders/start', {
    orderId: lc1,
    action: 'complete',
    requestId: 'req-lc-st1',
    note: '开始履约',
  });
  assert.equal(started.status, 200, started.text);
  assert.equal(started.json.action, 'start');
  assert.equal(started.json.idempotent, false);
  assert.equal(started.json.fulfillmentStatus, 'IN_PROGRESS');
  const startedEvent = adminEvent(started.json, 'start');
  assert.equal(startedEvent.fromFulfillment, 'PENDING_FULFILLMENT');
  assert.equal(startedEvent.toFulfillment, 'IN_PROGRESS');
  assert.equal(startedEvent.detail, undefined);

  const startAgain = await adminCall(env, '/api/admin/orders/start', {
    orderId: lc1,
    requestId: 'req-lc-st1b',
  });
  assertContractError(startAgain, 409, 'INVALID_STATE');
  assert.equal(startAgain.json.error, '仅待履约订单可以开始履约');

  // complete 别名
  const completed = await adminCall(env, '/api/admin/orders/complete', {
    orderId: lc1,
    requestId: 'req-lc-comp1',
    note: '已完成交付',
  });
  assert.equal(completed.status, 200, completed.text);
  assert.equal(completed.json.action, 'complete');
  assert.equal(completed.json.idempotent, false);
  assert.equal(completed.json.fulfillmentStatus, 'COMPLETED');
  assert.ok(completed.json.deliveredAt);
  assert.equal(completed.json.fulfillmentNote, 'user-account\n已完成交付');
  const completedEvent = adminEvent(completed.json, 'complete');
  assert.equal(completedEvent.fromFulfillment, 'IN_PROGRESS');
  assert.equal(completedEvent.toFulfillment, 'COMPLETED');
  assert.deepEqual(completedEvent.detail, { reissuedFromRestock: false });

  const completeAgain = await adminCall(env, '/api/admin/orders/complete', {
    orderId: lc1,
    requestId: 'req-lc-comp2',
  });
  assertContractError(completeAgain, 409, 'ALREADY_COMPLETED');
  assert.equal(completeAgain.json.error, '订单履约已完成');

  const replayComplete = await adminCall(env, '/api/admin/orders/complete', {
    orderId: lc1,
    requestId: 'req-lc-comp1',
  });
  assert.equal(replayComplete.status, 200, replayComplete.text);
  assert.equal(replayComplete.json.idempotent, true);
  assert.equal(replayComplete.json.action, 'complete');
  assert.equal(replayComplete.json.requestId, 'req-lc-comp1');

  const conflictAlias = await adminCall(env, '/api/admin/orders/start', {
    orderId: lc1,
    requestId: 'req-lc-comp1',
  });
  assertContractError(conflictAlias, 409, 'REQUEST_ID_CONFLICT');

  // lc2：核款（/api/admin/fulfill）→ 未 start 直接 complete 被拒 → after-sale 状态机
  const c2 = await fulfill(env, {
    orderId: lc2,
    action: 'confirm_paid',
    requestId: 'req-lc-c2',
    note: '已核对到账',
    receivedAmount: '30',
    channel: '微信',
    reference: 'WX-LC-2',
  });
  assert.equal(c2.status, 200, c2.text);
  assert.equal(c2.json.voucherCode, 'LC-2');

  const earlyComplete = await fulfill(env, {
    orderId: lc2,
    action: 'complete',
    requestId: 'req-lc-complete-early',
  });
  assertContractError(earlyComplete, 409, 'INVALID_STATE');
  assert.equal(earlyComplete.json.error, '订单尚未分派（需先 start 进入 IN_PROGRESS），禁止直接完成履约');

  const afterSale = await adminCall(env, '/api/admin/orders/after-sale', {
    orderId: lc2,
    requestId: 'req-lc-as1',
    note: '客户反馈异常',
  });
  assert.equal(afterSale.status, 200, afterSale.text);
  assert.equal(afterSale.json.action, 'after_sale');
  assert.equal(afterSale.json.fulfillmentStatus, 'AFTER_SALE');
  assert.ok(afterSale.json.afterSaleAt);
  const asEvent = adminEvent(afterSale.json, 'after_sale');
  assert.equal(asEvent.fromFulfillment, 'PENDING_FULFILLMENT');
  assert.equal(asEvent.toFulfillment, 'AFTER_SALE');
  assert.equal(asEvent.actor, 'admin');
  assert.equal(asEvent.note, '客户反馈异常');

  const afterSaleAgain = await adminCall(env, '/api/admin/orders/after-sale', {
    orderId: lc2,
    requestId: 'req-lc-as2',
  });
  assertContractError(afterSaleAgain, 409, 'ALREADY_AFTER_SALE');
  assert.equal(afterSaleAgain.json.error, '订单已处于售后状态');

  const completeOnAfterSale = await fulfill(env, {
    orderId: lc2,
    action: 'complete',
    requestId: 'req-lc-comp-as',
  });
  assertContractError(completeOnAfterSale, 409, 'INVALID_STATE');
  assert.equal(completeOnAfterSale.json.error, '当前订单处于售后/撤销状态，不能完成履约');

  const startOnAfterSale = await fulfill(env, {
    orderId: lc2,
    action: 'start',
    requestId: 'req-lc-start-as',
  });
  assertContractError(startOnAfterSale, 409, 'INVALID_STATE');
  assert.equal(startOnAfterSale.json.error, '仅待履约订单可以开始履约');

  // lc3：未核款待支付订单不可 start/complete/after_sale
  const pendingStart = await fulfill(env, { orderId: lc3, action: 'start', requestId: 'req-lc-p-s' });
  assertContractError(pendingStart, 409, 'ORDER_NOT_PAID');
  assert.equal(pendingStart.json.error, '订单尚未核款/支付，不能开始履约');
  const pendingComplete = await fulfill(env, { orderId: lc3, action: 'complete', requestId: 'req-lc-p-c' });
  assertContractError(pendingComplete, 409, 'ORDER_NOT_PAID');
  assert.equal(pendingComplete.json.error, '订单尚未核款/支付，不能完成履约');
  const pendingAfterSale = await fulfill(env, { orderId: lc3, action: 'after_sale', requestId: 'req-lc-p-a' });
  assertContractError(pendingAfterSale, 409, 'ORDER_NOT_PAID');
  assert.equal(pendingAfterSale.json.error, '仅已核款/已支付订单可登记售后');
});

await test('人工订单退款：凭据校验、部分/全额累计、幂等重放、跨单冲突、全额撤销会员权益', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-rf',
    name: '人工退款测试商品',
    priceCents: 8000,
    checkoutMode: 'manual',
    fulfillmentKind: 'manual_service',
  });
  await upsertProductOk(env, {
    skuId: 'store-pro',
    name: '商店会员权益',
    priceCents: 9900,
    memberPriceCents: 9900,
    checkoutMode: 'manual',
    fulfillmentKind: 'membership_annual',
  });

  const rfOrder = (await manualOrder(env, { skuId: 'dyn-rf', quantity: 1, requestId: 'req-rf-1' })).json.orderId;
  const paidRf = await confirmManualOrderOk(env, rfOrder, {
    requestId: 'req-rf-c1',
    receivedAmount: '80.00',
    channel: '微信',
    reference: 'WX-RF-1',
  });
  assert.equal(paidRf.status, 'PAID');
  assert.equal(paidRf.fulfillmentStatus, 'WAIT_RESTOCK', '无库存时核款后转待补发');

  const proOrder = (await manualOrder(env, { skuId: 'store-pro', quantity: 1, requestId: 'req-rf-pro' })).json;
  assert.equal(proOrder.amount, 99);
  const paidPro = await confirmManualOrderOk(env, proOrder.orderId, {
    requestId: 'req-rf-pro-c',
    receivedAmount: '99.00',
    channel: '支付宝',
    reference: 'ALI-PRO-1',
  });
  assert.equal(paidPro.status, 'PAID');
  assert.equal(paidPro.fulfillmentStatus, 'COMPLETED');
  assert.equal(paidPro.voucherCode, `SPRO-${proOrder.orderId}`);
  assert.equal(paidPro.member.active, true);

  const pendingOrder = (await manualOrder(env, { skuId: 'dyn-rf', quantity: 1, requestId: 'req-rf-pending' })).json.orderId;

  // 参数校验（旧接口信封）
  const noOrderNo = await refundOrder(env, {});
  assertLegacyError(noOrderNo, 400, 'MISSING_ORDER_NO');
  assert.equal(noOrderNo.json.error, '缺少合法的 orderNo');
  const badOrderNo = await refundOrder(env, { orderNo: 'bad id!' });
  assertLegacyError(badOrderNo, 400, 'MISSING_ORDER_NO');
  const badOutRequestNo = await refundOrder(env, { orderNo: rfOrder, outRequestNo: 'bad id!' });
  assertLegacyError(badOutRequestNo, 400, 'INVALID_OUT_REQUEST_NO');
  assert.equal(badOutRequestNo.json.error, 'outRequestNo 格式不合法');
  const missing = await refundOrder(env, { orderNo: 'EC0000000000000000NONE' });
  assertLegacyError(missing, 404, 'ORDER_NOT_FOUND');
  assert.equal(missing.json.error, '订单不存在');

  for (const badAmount of ['0', 'abc', '1.234', '-5']) {
    const res = await refundOrder(env, { orderNo: rfOrder, refundAmount: badAmount });
    assertLegacyError(res, 400, 'INVALID_REFUND_AMOUNT');
    assert.equal(res.json.error, '退款金额必须为大于 0 且最多两位小数的数值');
  }
  const exceed = await refundOrder(env, { orderNo: rfOrder, refundAmount: '80.01' });
  assertLegacyError(exceed, 400, 'REFUND_AMOUNT_EXCEEDED');
  assert.equal(exceed.json.error, '退款金额不能超过剩余可退金额 80.00');

  const pendingRefund = await refundOrder(env, { orderNo: pendingOrder, refundAmount: '10' });
  assertLegacyError(pendingRefund, 409, 'ORDER_NOT_REFUNDABLE');
  assert.equal(pendingRefund.json.error, '仅已核款订单可申请退款');

  // 部分退款
  const partial = await refundOrder(env, {
    orderNo: rfOrder,
    refundAmount: '30',
    reason: '部分退款测试',
    outRequestNo: 'RF-PART-1',
  });
  assert.equal(partial.status, 200, partial.text);
  assert.equal(partial.json.ok, true);
  assert.equal(partial.json.idempotent, undefined);
  assert.equal(partial.json.orderNo, rfOrder);
  assert.equal(partial.json.outRequestNo, 'RF-PART-1');
  assert.equal(partial.json.refundAmount, '30.00');
  assert.equal(partial.json.refundedAmount, '30.00');
  assert.equal(partial.json.remainingRefundable, '50.00');
  assert.equal(partial.json.refundStatus, 'SUCCESS');
  assert.equal(partial.json.fundChange, 'Y');
  assert.equal(partial.json.status, 'PAID');
  assert.equal(partial.json.mode, 'manual');
  const partialRefund = partial.json.refund;
  assert.equal(partialRefund.outRequestNo, 'RF-PART-1');
  assert.equal(partialRefund.amount, '30.00');
  assert.equal(partialRefund.amountCents, 3000);
  assert.equal(partialRefund.reason, '部分退款测试');
  assert.equal(partialRefund.status, 'SUCCESS');
  assert.equal(partialRefund.fundChange, 'Y');
  assert.equal(partialRefund.refundFee, '30.00');
  assert.equal(partialRefund.tradeNo, 'WX-RF-1');
  assert.equal(partialRefund.mode, 'manual');
  assert.ok(partialRefund.createdAt);
  assert.ok(partialRefund.updatedAt);

  const afterPartial = await adminOrderById(env, rfOrder);
  assert.equal(afterPartial.status, 'PAID');
  assert.equal(afterPartial.refundedAmount, 30);
  assert.equal(afterPartial.refundedAt, undefined);
  const partialEvent = adminEvent(afterPartial, 'refund_partial');
  assert.equal(partialEvent.requestId, 'refund:RF-PART-1');
  assert.equal(partialEvent.note, '部分退款测试');
  assert.equal(partialEvent.actor, 'system');
  assert.equal(partialEvent.fromStatus, 'PAID');
  assert.equal(partialEvent.toStatus, 'PAID');
  assert.deepEqual(partialEvent.detail, {
    outRequestNo: 'RF-PART-1',
    amount: '30.00',
    amountCents: 3000,
    refundedAmountCents: 3000,
    full: false,
    reason: '部分退款测试',
  });

  // 幂等重放：忽略新金额，返回原回执
  const eventsAfterPartial = dbRow(env, 'SELECT COUNT(*) AS c FROM store_order_events WHERE order_id = ?', rfOrder).c;
  const replay = await refundOrder(env, {
    orderNo: rfOrder,
    refundAmount: '999',
    reason: '不应生效',
    outRequestNo: 'RF-PART-1',
  });
  assert.equal(replay.status, 200, replay.text);
  assert.equal(replay.json.ok, true);
  assert.equal(replay.json.idempotent, true);
  assert.equal(replay.json.outRequestNo, 'RF-PART-1');
  assert.equal(replay.json.refundAmount, '30.00');
  assert.equal(replay.json.refundedAmount, '30.00');
  assert.equal(replay.json.remainingRefundable, '50.00');
  assert.equal(replay.json.status, 'PAID');
  assert.equal(replay.json.refund.amount, '30.00');
  assert.equal(replay.json.refund.reason, '部分退款测试');
  assert.equal(dbRow(env, 'SELECT COUNT(*) AS c FROM store_order_events WHERE order_id = ?', rfOrder).c, eventsAfterPartial);
  assert.equal((await adminOrderById(env, rfOrder)).refundedAmount, 30);

  const overRemaining = await refundOrder(env, { orderNo: rfOrder, refundAmount: '50.01' });
  assertLegacyError(overRemaining, 400, 'REFUND_AMOUNT_EXCEEDED');
  assert.equal(overRemaining.json.error, '退款金额不能超过剩余可退金额 50.00');

  const conflict = await refundOrder(env, {
    orderNo: proOrder.orderId,
    refundAmount: '1',
    outRequestNo: 'RF-PART-1',
  });
  assertLegacyError(conflict, 409, 'REQUEST_ID_CONFLICT');
  assert.equal(conflict.json.error, '退款请求号已用于其他订单');

  // 全额退剩余（省略金额自动退剩余）
  const fullRest = await refundOrder(env, { orderNo: rfOrder, reason: '退剩余全款', outRequestNo: 'RF-PART-2' });
  assert.equal(fullRest.status, 200, fullRest.text);
  assert.equal(fullRest.json.ok, true);
  assert.equal(fullRest.json.refundAmount, '50.00');
  assert.equal(fullRest.json.refundedAmount, '80.00');
  assert.equal(fullRest.json.remainingRefundable, '0.00');
  assert.equal(fullRest.json.status, 'REFUNDED');
  assert.equal(fullRest.json.mode, 'manual');
  const afterFull = await adminOrderById(env, rfOrder);
  assert.equal(afterFull.status, 'REFUNDED');
  assert.equal(afterFull.refundedAmount, 80);
  assert.ok(afterFull.refundedAt);
  const fullEvent = adminEvent(afterFull, 'refund');
  assert.equal(fullEvent.requestId, 'refund:RF-PART-2');
  assert.equal(fullEvent.fromStatus, 'PAID');
  assert.equal(fullEvent.toStatus, 'REFUNDED');
  assert.equal(fullEvent.detail.full, true);
  assert.equal(fullEvent.detail.amountCents, 5000);
  assert.equal(fullEvent.detail.refundedAmountCents, 8000);

  const refundedAgain = await refundOrder(env, { orderNo: rfOrder, refundAmount: '1', outRequestNo: 'RF-PART-3' });
  assertLegacyError(refundedAgain, 409, 'ORDER_NOT_REFUNDABLE');
  assert.equal(refundedAgain.json.error, '仅已核款订单可申请退款');

  // 年卡人工订单全额退款：撤销会员权益、KV/管理端/会员查询全部反映
  const proFull = await refundOrder(env, { orderNo: proOrder.orderId, reason: '年卡全额退款', outRequestNo: 'RF-PRO-FULL' });
  assert.equal(proFull.status, 200, proFull.text);
  assert.equal(proFull.json.ok, true);
  assert.equal(proFull.json.refundAmount, '99.00');
  assert.equal(proFull.json.refundedAmount, '99.00');
  assert.equal(proFull.json.remainingRefundable, '0.00');
  assert.equal(proFull.json.status, 'REFUNDED');
  assert.equal(proFull.json.mode, 'manual');
  assert.equal(proFull.json.refund.tradeNo, 'ALI-PRO-1');
  assert.equal(proFull.json.refund.amountCents, 9900);

  const proRow = dbRow(env, 'SELECT status FROM store_orders WHERE order_id = ?', proOrder.orderId);
  assert.equal(proRow.status, 'REFUNDED');
  const proMemberRow = dbRow(env, 'SELECT * FROM store_memberships WHERE order_id = ?', proOrder.orderId);
  assert.equal(proMemberRow.active, 0);
  assert.ok(proMemberRow.revoked_at);
  assert.equal(proMemberRow.revoke_reason, '年卡全额退款');

  const proView = await adminOrderById(env, proOrder.orderId);
  assert.equal(proView.status, 'REFUNDED');
  assert.equal(proView.member.active, false);
  assert.equal(proView.member.revokedAt, proMemberRow.revoked_at);
  assert.equal(proView.member.revokeReason, '年卡全额退款');
  assert.ok(adminEvent(proView, 'revoke_membership'));
  assert.ok(adminEvent(proView, 'refund'));
  assert.equal(adminEvent(proView, 'refund').requestId, 'refund:RF-PRO-FULL');

  const memberRes = await memberOf(env, { orderId: proOrder.orderId, queryToken: proOrder.queryToken });
  assert.equal(memberRes.status, 200, memberRes.text);
  assert.deepEqual(memberRes.json, { active: false, expiresAt: proMemberRow.expires_at });
  const proofRes = await memberOf(env, { memberProof: `${proOrder.orderId}.${proOrder.queryToken}` });
  assert.equal(proofRes.status, 200, proofRes.text);
  assert.deepEqual(proofRes.json, { active: false, expiresAt: proMemberRow.expires_at });

  const proReplay = await refundOrder(env, { orderNo: proOrder.orderId, outRequestNo: 'RF-PRO-FULL' });
  assert.equal(proReplay.status, 200, proReplay.text);
  assert.equal(proReplay.json.ok, true);
  assert.equal(proReplay.json.idempotent, true);
  assert.equal(proReplay.json.refundAmount, '99.00');
  assert.equal(proReplay.json.refundedAmount, '99.00');
  assert.equal(proReplay.json.remainingRefundable, '0.00');
  assert.equal(proReplay.json.status, 'REFUNDED');

  const proNew = await refundOrder(env, { orderNo: proOrder.orderId, refundAmount: '1', outRequestNo: 'RF-PRO-NEW' });
  assertLegacyError(proNew, 409, 'ORDER_NOT_REFUNDABLE');
  assert.equal(proNew.json.error, '仅已核款订单可申请退款');
});

await test('在线 demo 订单退款：KV+D1 累计、幂等重放、部分不撤权、全额撤权并拦截失效会员凭证', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-on-rf',
    name: '在线退款测试商品',
    priceCents: 12000,
    checkoutMode: 'online',
    fulfillmentKind: 'voucher_topup',
  });
  await importStock(env, 'dyn-on-rf', ['ONRF-1', 'ONRF-2']);

  const paid = await createPaidOnlineOrder(env, {
    skuId: 'dyn-on-rf',
    quantity: 1,
    contact: 'rf@example.com',
  });
  const orderNo = paid.order.orderNo;
  assert.equal(paid.confirm.status, 'PAID');
  assert.equal(paid.confirm.activationCode, 'ONRF-1');

  // 部分退款 20
  const partial = await refundOrder(env, {
    orderNo,
    refundAmount: '20',
    reason: '先退20',
    outRequestNo: 'RF-ON-P1',
  });
  assert.equal(partial.status, 200, partial.text);
  assert.equal(partial.json.ok, true);
  assert.equal(partial.json.idempotent, undefined);
  assert.equal(partial.json.orderNo, orderNo);
  assert.equal(partial.json.outRequestNo, 'RF-ON-P1');
  assert.equal(partial.json.refundAmount, '20.00');
  assert.equal(partial.json.refundedAmount, '20.00');
  assert.equal(partial.json.remainingRefundable, '100.00');
  assert.equal(partial.json.refundStatus, 'SUCCESS');
  assert.equal(partial.json.fundChange, 'Y');
  assert.equal(partial.json.status, 'PAID');
  assert.equal(partial.json.mode, 'demo');
  assert.equal(partial.json.refund.amountCents, 2000);
  assert.equal(partial.json.refund.tradeNo, `DEMO-${orderNo}`);
  assert.equal(partial.json.refund.reason, '先退20');

  const d1Partial = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', orderNo);
  assert.equal(d1Partial.status, 'PAID');
  assert.equal(d1Partial.refunded_amount_cents, 2000);
  assert.equal(d1Partial.refunded_at, null);

  const kvPartial = kvOrderJson(env, orderNo);
  assert.equal(kvPartial.status, 'PAID');
  assert.equal(kvPartial.refundedAmountCents, 2000);
  assert.equal(kvPartial.refunds.length, 1);
  assert.equal(kvPartial.activationCode, 'ONRF-1', '部分退款不撤权/不清除激活内容');

  const viewPartial = await adminOrderById(env, orderNo);
  assert.equal(viewPartial.status, 'PAID');
  assert.equal(viewPartial.refundedAmount, 20);
  assert.equal(viewPartial.refundedAt, undefined);
  assert.equal(adminEvent(viewPartial, 'refund_partial').detail.full, false);
  assert.equal(adminEvent(viewPartial, 'refund_partial').requestId, 'refund:RF-ON-P1');

  const lookupPartial = await lookupOrder(env, orderNo, paid.order.queryToken);
  assert.equal(lookupPartial.status, 200, lookupPartial.text);
  assert.equal(lookupPartial.json.status, 'PAID');
  assert.equal(lookupPartial.json.amount, 120);
  assert.equal(lookupPartial.json.fulfillmentStatus, 'PENDING_FULFILLMENT');

  // 幂等重放（不同金额被忽略，不重复追加退款记录）
  const replay = await refundOrder(env, { orderNo, refundAmount: '999', outRequestNo: 'RF-ON-P1' });
  assert.equal(replay.status, 200, replay.text);
  assert.equal(replay.json.ok, true);
  assert.equal(replay.json.idempotent, true);
  assert.equal(replay.json.refundAmount, '20.00');
  assert.equal(replay.json.refundedAmount, '20.00');
  assert.equal(replay.json.remainingRefundable, '100.00');
  assert.equal(replay.json.status, 'PAID');
  assert.equal(replay.json.refund.amountCents, 2000);
  assert.equal(kvOrderJson(env, orderNo).refunds.length, 1);
  assert.equal(dbRow(env, 'SELECT refunded_amount_cents AS c FROM store_orders WHERE order_id = ?', orderNo).c, 2000);

  const exceeded = await refundOrder(env, { orderNo, refundAmount: '100.01' });
  assertLegacyError(exceeded, 400, 'REFUND_AMOUNT_EXCEEDED');
  assert.equal(exceeded.json.error, '退款金额不能超过剩余可退金额 100.00');
  const zero = await refundOrder(env, { orderNo, refundAmount: '0' });
  assertLegacyError(zero, 400, 'INVALID_REFUND_AMOUNT');

  // 全额退剩余
  const full = await refundOrder(env, { orderNo, reason: '全额退款', outRequestNo: 'RF-ON-FULL' });
  assert.equal(full.status, 200, full.text);
  assert.equal(full.json.ok, true);
  assert.equal(full.json.refundAmount, '100.00');
  assert.equal(full.json.refundedAmount, '120.00');
  assert.equal(full.json.remainingRefundable, '0.00');
  assert.equal(full.json.status, 'REFUNDED');
  assert.equal(full.json.mode, 'demo');

  const d1Full = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', orderNo);
  assert.equal(d1Full.status, 'REFUNDED');
  assert.equal(d1Full.refunded_amount_cents, 12000);
  assert.ok(d1Full.refunded_at);

  const kvFull = kvOrderJson(env, orderNo);
  assert.equal(kvFull.status, 'REFUNDED');
  assert.equal(kvFull.refunds.length, 2);
  assert.equal(kvFull.refundedAmountCents, 12000);
  assert.equal(kvFull.activationCode, undefined);

  const viewFull = await adminOrderById(env, orderNo);
  assert.equal(viewFull.status, 'REFUNDED');
  assert.equal(viewFull.refundedAmount, 120);
  assert.equal(viewFull.refundedAt, d1Full.refunded_at);
  assert.equal(adminEvent(viewFull, 'refund').detail.full, true);
  assert.equal(adminEvent(viewFull, 'refund').detail.amountCents, 10000);
  assert.equal(adminEvent(viewFull, 'refund').detail.refundedAmountCents, 12000);

  const lookupFull = await lookupOrder(env, orderNo, paid.order.queryToken);
  assert.equal(lookupFull.status, 200, lookupFull.text);
  assert.equal(lookupFull.json.status, 'REFUNDED');

  const replayFull = await refundOrder(env, { orderNo, outRequestNo: 'RF-ON-FULL' });
  assert.equal(replayFull.status, 200, replayFull.text);
  assert.equal(replayFull.json.ok, true);
  assert.equal(replayFull.json.idempotent, true);
  assert.equal(replayFull.json.status, 'REFUNDED');
  assert.equal(replayFull.json.refundAmount, '100.00');
  assert.equal(replayFull.json.refundedAmount, '120.00');

  const afterRefunded = await refundOrder(env, { orderNo, refundAmount: '1', outRequestNo: 'RF-ON-NEW' });
  assertLegacyError(afterRefunded, 409, 'ORDER_NOT_REFUNDABLE');
  assert.equal(afterRefunded.json.error, '仅已支付订单可申请退款');

  // 待支付在线订单不可退款且 D1 保持 PENDING
  const pending = await onlineOrder(env, { skuId: 'dyn-on-rf', quantity: 1 });
  assert.equal(pending.status, 200, pending.text);
  const pendingRefund = await refundOrder(env, { orderNo: pending.json.orderNo, refundAmount: '1' });
  assertLegacyError(pendingRefund, 409, 'ORDER_NOT_REFUNDABLE');
  assert.equal(pendingRefund.json.error, '仅已支付订单可申请退款');
  assert.equal(dbRow(env, 'SELECT status FROM store_orders WHERE order_id = ?', pending.json.orderNo).status, 'PENDING');

  // 在线年卡：部分退款保留会员，全额退款撤销会员权益并拒绝已撤销凭证的会员价
  const spro = await createPaidOnlineOrder(env, { skuId: 'store-pro', quantity: 1, contact: 'pro@example.com' });
  const sproNo = spro.order.orderNo;
  assert.equal(spro.confirm.activationCode, `SPRO-${sproNo}`);

  const proPartial = await refundOrder(env, { orderNo: sproNo, refundAmount: '5', reason: '部分退', outRequestNo: 'RF-SPRO-P' });
  assert.equal(proPartial.status, 200, proPartial.text);
  assert.equal(proPartial.json.status, 'PAID');
  assert.equal(proPartial.json.refundedAmount, '5.00');
  assert.equal(proPartial.json.remainingRefundable, '94.00');
  assert.equal((await adminOrderById(env, sproNo)).member.active, true);
  assert.equal(dbRow(env, 'SELECT active FROM store_memberships WHERE order_id = ?', sproNo).active, 1);

  const proFull = await refundOrder(env, { orderNo: sproNo, reason: '年卡全额退款', outRequestNo: 'RF-SPRO-F' });
  assert.equal(proFull.status, 200, proFull.text);
  assert.equal(proFull.json.ok, true);
  assert.equal(proFull.json.refundAmount, '94.00');
  assert.equal(proFull.json.refundedAmount, '99.00');
  assert.equal(proFull.json.remainingRefundable, '0.00');
  assert.equal(proFull.json.status, 'REFUNDED');

  const sproRow = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', sproNo);
  assert.equal(sproRow.status, 'REFUNDED');
  assert.equal(sproRow.refunded_amount_cents, 9900);
  const sproMember = dbRow(env, 'SELECT * FROM store_memberships WHERE order_id = ?', sproNo);
  assert.equal(sproMember.active, 0);
  assert.ok(sproMember.revoked_at);
  assert.equal(sproMember.revoke_reason, '年卡全额退款');
  const sproKv = kvOrderJson(env, sproNo);
  assert.equal(sproKv.status, 'REFUNDED');
  assert.equal(sproKv.activationCode, undefined);

  const sproView = await adminOrderById(env, sproNo);
  assert.equal(sproView.status, 'REFUNDED');
  assert.equal(sproView.member.active, false);
  assert.equal(sproView.member.revokedAt, sproMember.revoked_at);
  assert.equal(sproView.member.revokeReason, '年卡全额退款');
  assert.ok(adminEvent(sproView, 'revoke_membership'));

  const proof = `${sproNo}.${spro.order.queryToken}`;
  const memberProofRes = await memberOf(env, { memberProof: proof });
  assert.equal(memberProofRes.status, 200, memberProofRes.text);
  assert.deepEqual(memberProofRes.json, { active: false, expiresAt: sproMember.expires_at });
  const memberOrderRes = await memberOf(env, { orderId: sproNo, queryToken: spro.order.queryToken });
  assert.equal(memberOrderRes.status, 200, memberOrderRes.text);
  assert.deepEqual(memberOrderRes.json, { active: false, expiresAt: sproMember.expires_at });

  const revokedPricing = await manualOrder(env, {
    skuId: 'chatgpt-plus',
    quantity: 1,
    requestId: 'req-mem-revoked',
    memberProof: proof,
  });
  assertContractError(revokedPricing, 403, 'INVALID_MEMBER_PROOF');
  assert.equal(revokedPricing.json.error, '会员凭证无效或已过期');
});

await test('关单：人工待支付与在线 demo 待支付可关、幂等重放、已支付拒关、关后不可核款/模拟支付', async () => {
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-cl',
    name: '关单测试人工商品',
    priceCents: 5000,
    checkoutMode: 'manual',
    fulfillmentKind: 'manual_service',
  });
  await upsertProductOk(env, {
    skuId: 'dyn-cl-on',
    name: '关单测试在线商品',
    priceCents: 5000,
    checkoutMode: 'online',
    fulfillmentKind: 'voucher_topup',
  });
  await importStock(env, 'dyn-cl-on', ['CL-ON-1']);

  const closeManual = async (body) => adminCall(env, '/api/admin/orders/close', body);

  // 参数校验（旧信封）
  const noOrder = await closeManual({});
  assertLegacyError(noOrder, 400, 'MISSING_ORDER_NO');
  assert.equal(noOrder.json.error, '缺少合法的 orderNo');
  const badOrder = await closeManual({ orderNo: 'bad id!' });
  assertLegacyError(badOrder, 400, 'MISSING_ORDER_NO');
  const notFound = await closeManual({ orderNo: 'EC0000000000000000NONE' });
  assertLegacyError(notFound, 404, 'ORDER_NOT_FOUND');
  assert.equal(notFound.json.error, '订单不存在');

  // 人工待支付关单
  const m1 = (await manualOrder(env, { skuId: 'dyn-cl', quantity: 1, requestId: 'req-cl-1' })).json.orderId;
  const closed = await closeManual({ orderNo: m1, reason: '客户取消' });
  assert.equal(closed.status, 200, closed.text);
  assert.equal(closed.json.ok, true);
  assert.equal(closed.json.orderNo, m1);
  assert.equal(closed.json.status, 'CLOSED');
  assert.ok(closed.json.closedAt);
  assert.equal(closed.json.alreadyClosed, false);
  assert.equal(closed.json.mode, 'manual');

  const row = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', m1);
  assert.equal(row.status, 'CLOSED');
  assert.equal(row.closed_at, closed.json.closedAt);
  assert.equal(row.fulfillment_status, 'UNFULFILLED');

  const view = await adminOrderById(env, m1);
  assert.equal(view.status, 'CLOSED');
  assert.equal(view.closedAt, closed.json.closedAt);
  const closedEvent = adminEvent(view, 'closed');
  assert.equal(closedEvent.note, '客户取消');
  assert.equal(closedEvent.actor, 'admin');
  assert.equal(closedEvent.fromStatus, 'PENDING');
  assert.equal(closedEvent.toStatus, 'CLOSED');
  assert.equal(closedEvent.fromFulfillment, 'UNFULFILLED');
  assert.equal(closedEvent.toFulfillment, 'UNFULFILLED');

  const replay = await closeManual({ orderNo: m1, reason: '再次关闭' });
  assert.equal(replay.status, 200, replay.text);
  assert.equal(replay.json.ok, true);
  assert.equal(replay.json.orderNo, m1);
  assert.equal(replay.json.status, 'CLOSED');
  assert.equal(replay.json.closedAt, closed.json.closedAt);
  assert.equal(replay.json.alreadyClosed, true);
  assert.equal(replay.json.mode, 'manual');
  assert.equal(
    dbRow(env, "SELECT COUNT(*) AS c FROM store_order_events WHERE order_id = ? AND action = 'closed'", m1).c,
    1
  );

  // 已关闭人工订单不能再核款
  const confirmClosed = await fulfill(env, {
    orderId: m1,
    action: 'confirm_paid',
    requestId: 'req-cl-confirm',
    note: '已核对到账',
    receivedAmount: '50',
    channel: '微信',
    reference: 'WX-CL-1',
  });
  assertContractError(confirmClosed, 409, 'INVALID_STATE');
  assert.equal(confirmClosed.json.error, '当前订单状态不可确认收款');
  assert.equal(dbRow(env, 'SELECT status FROM store_orders WHERE order_id = ?', m1).status, 'CLOSED');

  // 已核款人工订单不可关闭
  const m2 = (await manualOrder(env, { skuId: 'dyn-cl', quantity: 1, requestId: 'req-cl-2' })).json.orderId;
  await confirmManualOrderOk(env, m2, {
    requestId: 'req-cl-2-c',
    receivedAmount: '50',
    channel: '微信',
    reference: 'WX-CL-2',
  });
  const closePaid = await closeManual({ orderNo: m2, reason: '尝试关已付单' });
  assertLegacyError(closePaid, 409, 'ORDER_PAID');
  assert.equal(closePaid.json.error, '已支付订单不能关闭，请使用退款接口');
  assert.equal(dbRow(env, 'SELECT status FROM store_orders WHERE order_id = ?', m2).status, 'PAID');

  // 在线 demo 待支付订单关单：KV + D1 + 事件
  const created = await onlineOrder(env, { skuId: 'dyn-cl-on', quantity: 1, contact: 'cl@example.com' });
  assert.equal(created.status, 200, created.text);
  const onNo = created.json.orderNo;
  const onToken = created.json.queryToken;
  const onClosed = await closeManual({ orderNo: onNo, reason: '取消在线单' });
  assert.equal(onClosed.status, 200, onClosed.text);
  assert.equal(onClosed.json.ok, true);
  assert.equal(onClosed.json.orderNo, onNo);
  assert.equal(onClosed.json.status, 'CLOSED');
  assert.ok(onClosed.json.closedAt);
  assert.equal(onClosed.json.alreadyClosed, false);
  assert.equal(onClosed.json.mode, 'demo');

  const onRow = dbRow(env, 'SELECT * FROM store_orders WHERE order_id = ?', onNo);
  assert.equal(onRow.status, 'CLOSED');
  assert.equal(onRow.closed_at, onClosed.json.closedAt);
  const onKv = kvOrderJson(env, onNo);
  assert.equal(onKv.status, 'CLOSED');
  assert.equal(onKv.closedAt, onClosed.json.closedAt);

  const onView = await adminOrderById(env, onNo);
  assert.equal(onView.status, 'CLOSED');
  assert.equal(onView.closedAt, onClosed.json.closedAt);
  const onClosedEvent = adminEvent(onView, 'closed');
  assert.equal(onClosedEvent.note, '订单已关闭');
  assert.equal(onClosedEvent.actor, 'system');
  assert.equal(onClosedEvent.fromStatus, 'PENDING');
  assert.equal(onClosedEvent.toStatus, 'CLOSED');

  const onReplay = await closeManual({ orderNo: onNo, reason: '重复关闭' });
  assert.equal(onReplay.status, 200, onReplay.text);
  assert.equal(onReplay.json.ok, true);
  assert.equal(onReplay.json.status, 'CLOSED');
  assert.equal(onReplay.json.closedAt, onClosed.json.closedAt);
  assert.equal(onReplay.json.alreadyClosed, true);
  assert.equal(onReplay.json.mode, 'demo');
  assert.equal(
    dbRow(env, "SELECT COUNT(*) AS c FROM store_order_events WHERE order_id = ? AND action = 'closed'", onNo).c,
    1
  );

  const demoAfterClose = await demoConfirm(env, onNo, onToken);
  assertLegacyError(demoAfterClose, 409, 'ORDER_CLOSED');
  assert.equal(demoAfterClose.json.error, '订单已关闭');
  assert.equal(dbRow(env, 'SELECT status FROM store_orders WHERE order_id = ?', onNo).status, 'CLOSED');

  // 已支付在线订单不可关闭
  const paidOn = await createPaidOnlineOrder(env, { skuId: 'dyn-cl-on', quantity: 1, contact: 'cl2@example.com' });
  const closePaidOn = await closeManual({ orderNo: paidOn.order.orderNo, reason: '尝试关已付在线单' });
  assertLegacyError(closePaidOn, 409, 'ORDER_PAID');
  assert.equal(closePaidOn.json.error, '已支付订单不能关闭，请使用退款接口');
  assert.equal(dbRow(env, 'SELECT status FROM store_orders WHERE order_id = ?', paidOn.order.orderNo).status, 'PAID');
});

await test('管理端订单列表：status/orderId 筛选、错误校验、视图字段、20 条分页与游标一致性', async () => {
  // 空库
  const emptyEnv = makeEnv();
  const emptyGet = await adminCall(emptyEnv, '/api/admin/orders', undefined, { method: 'GET' });
  assertContractError(emptyGet, 405, 'METHOD_NOT_ALLOWED');
  assert.equal(emptyGet.json.error, '该接口仅支持 POST JSON');
  const emptyList = await adminOrders(emptyEnv, {});
  assert.equal(emptyList.status, 200, emptyList.text);
  assert.equal(emptyList.json.ok, undefined);
  assert.deepEqual(emptyList.json, { orders: [] });

  // 混合状态
  const env = makeEnv();
  await upsertProductOk(env, {
    skuId: 'dyn-list-on',
    name: '列表测试在线商品',
    priceCents: 1000,
    checkoutMode: 'online',
    fulfillmentKind: 'voucher_topup',
  });
  await importStock(env, 'dyn-list-on', ['LIST-ON-1']);

  const pendingId = (await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, requestId: 'req-list-pending' })).json.orderId;
  const waitId = (await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, requestId: 'req-list-wait' })).json.orderId;
  const closedId = (await manualOrder(env, { skuId: 'chatgpt-plus', quantity: 1, requestId: 'req-list-closed' })).json.orderId;
  const onlinePaid = await createPaidOnlineOrder(env, { skuId: 'dyn-list-on', quantity: 1, contact: 'list@example.com' });
  const onlineId = onlinePaid.order.orderNo;

  const waitPaid = await confirmManualOrderOk(env, waitId, {
    requestId: 'req-list-wait-c',
    receivedAmount: '168.00',
    channel: '微信',
    reference: 'WX-LIST-WAIT',
  });
  assert.equal(waitPaid.fulfillmentStatus, 'WAIT_RESTOCK');
  const closedRes = await adminCall(env, '/api/admin/orders/close', { orderNo: closedId, reason: '列表测试关单' });
  assert.equal(closedRes.status, 200, closedRes.text);

  const listIds = (res) => res.json.orders.map((order) => order.orderId).sort();
  const all = await adminOrders(env, { status: '' });
  assert.equal(all.status, 200, all.text);
  assert.deepEqual(listIds(all), [pendingId, waitId, closedId, onlineId].sort());
  assert.equal(all.json.nextCursor, undefined, '不足 20 条不应返回 nextCursor');
  assert.equal(all.json.ok, undefined);

  const pendingList = await adminOrders(env, { status: 'pending' });
  assert.equal(pendingList.status, 200, pendingList.text);
  assert.deepEqual(listIds(pendingList), [pendingId]);
  assert.equal(pendingList.json.orders[0].status, 'PENDING');

  const paidList = await adminOrders(env, { status: '  paid ' });
  assert.equal(paidList.status, 200, paidList.text);
  assert.deepEqual(listIds(paidList), [waitId, onlineId].sort());

  const waitList = await adminOrders(env, { status: 'WAIT_RESTOCK' });
  assert.equal(waitList.status, 200, waitList.text);
  assert.deepEqual(listIds(waitList), [waitId]);
  const waitView = waitList.json.orders[0];
  assert.equal(waitView.orderId, waitId);
  assert.equal(waitView.skuId, 'chatgpt-plus');
  assert.equal(waitView.quantity, 1);
  assert.equal(waitView.unitPrice, 168);
  assert.equal(waitView.amount, 168);
  assert.equal(waitView.currency, 'CNY');
  assert.equal(waitView.kind, 'manual');
  assert.equal(waitView.mode, 'manual');
  assert.equal(waitView.status, 'PAID');
  assert.equal(waitView.fulfillmentStatus, 'WAIT_RESTOCK');
  assert.equal(waitView.fulfillmentKind, 'voucher_topup');
  assert.equal(waitView.memberPriced, false);
  assert.equal(waitView.paidAmount, 168);
  assert.equal(waitView.tradeNo, 'WX-LIST-WAIT');
  assert.equal(waitView.paymentConfirmedBy, 'admin');
  assert.equal(waitView.paymentConfirmedNote, '已核对到账');
  assert.equal(waitView.paymentChannel, '微信');
  assert.equal(waitView.paymentReference, 'WX-LIST-WAIT');
  assert.equal(waitView.requestId, 'req-list-wait');
  assert.ok(waitView.paidAt);
  assert.ok(waitView.createdAt);
  assert.ok(waitView.updatedAt);
  assert.equal(waitView.member, undefined);
  assert.equal(waitView.refundedAmount, undefined);
  assert.equal(waitView.ok, undefined);
  assert.ok(Array.isArray(waitView.events));
  for (const event of waitView.events) {
    assert.equal(typeof event.action, 'string');
    assert.equal(typeof event.note, 'string');
    assert.equal(typeof event.actor, 'string');
    assert.equal(typeof event.createdAt, 'string');
    assert.equal(event.id, undefined);
    assert.equal(event.orderId, undefined);
  }
  assert.deepEqual(waitView.events.map((event) => event.action), ['create_manual', 'confirm_paid', 'wait_restock']);

  const closedList = await adminOrders(env, { status: 'closed' });
  assert.equal(closedList.status, 200, closedList.text);
  assert.deepEqual(listIds(closedList), [closedId]);
  assert.equal(closedList.json.orders[0].closedAt, closedRes.json.closedAt);

  // orderId 精确过滤 + status 交叉
  const crossMiss = await adminOrders(env, { orderId: pendingId, status: 'PAID' });
  assert.equal(crossMiss.status, 200, crossMiss.text);
  assert.deepEqual(crossMiss.json, { orders: [] });
  const crossHit = await adminOrders(env, { orderId: pendingId, status: 'PENDING' });
  assert.equal(crossHit.status, 200, crossHit.text);
  assert.deepEqual(listIds(crossHit), [pendingId]);
  const byFulfillment = await adminOrders(env, { orderId: waitId, status: 'WAIT_RESTOCK' });
  assert.deepEqual(listIds(byFulfillment), [waitId]);
  const unknownOrder = await adminOrders(env, { orderId: 'EC0000000000000000NONE' });
  assert.equal(unknownOrder.status, 200, unknownOrder.text);
  assert.deepEqual(unknownOrder.json, { orders: [] });

  // 参数校验（契约裸错误）
  const statusType = await adminOrders(env, { status: 123 });
  assertContractError(statusType, 400, 'INVALID_STATUS');
  assert.equal(statusType.json.error, 'status 必须为字符串');
  const statusUnknown = await adminOrders(env, { status: 'BOGUS' });
  assertContractError(statusUnknown, 400, 'INVALID_STATUS');
  assert.equal(statusUnknown.json.error, '未知的 status 筛选值');
  const cursorType = await adminOrders(env, { cursor: 123 });
  assertContractError(cursorType, 400, 'INVALID_CURSOR');
  assert.equal(cursorType.json.error, 'cursor 格式不合法');
  const cursorBadB64 = await adminOrders(env, { cursor: 'not-base64!!' });
  assertContractError(cursorBadB64, 400, 'INVALID_CURSOR');
  const cursorBadJson = await adminOrders(env, { cursor: 'e30=' });
  assertContractError(cursorBadJson, 400, 'INVALID_CURSOR');
  const orderIdBad = await adminOrders(env, { orderId: 'bad id!' });
  assertContractError(orderIdBad, 400, 'INVALID_ORDER_ID');
  assert.equal(orderIdBad.json.error, 'orderId 格式不合法');
  const orderIdMissing = await adminOrders(env, { orderId: 123 });
  assertContractError(orderIdMissing, 400, 'MISSING_ORDER_ID');
  assert.equal(orderIdMissing.json.error, '缺少 orderId');

  // 分页：21 条人工订单 → 20 + 1，游标与数据库排序一致
  const pageEnv = makeEnv();
  const createdIds = [];
  for (let i = 0; i < 21; i += 1) {
    const res = await manualOrder(pageEnv, {
      skuId: 'chatgpt-plus',
      quantity: 1,
      requestId: `req-list-${i}`,
    });
    assert.equal(res.status, 200, res.text);
    createdIds.push(res.json.orderId);
  }
  const page1 = await adminOrders(pageEnv, {});
  assert.equal(page1.status, 200, page1.text);
  assert.equal(page1.json.orders.length, 20);
  assert.equal(typeof page1.json.nextCursor, 'string');
  assert.ok(page1.json.nextCursor.length > 0);

  const page2 = await adminOrders(pageEnv, { cursor: page1.json.nextCursor });
  assert.equal(page2.status, 200, page2.text);
  assert.equal(page2.json.orders.length, 1);
  assert.equal(page2.json.nextCursor, undefined);

  const returnedIds = [...page1.json.orders, ...page2.json.orders].map((order) => order.orderId);
  assert.equal(new Set(returnedIds).size, 21);
  assert.deepEqual([...returnedIds].sort(), [...createdIds].sort());

  const expectedOrder = dbRows(
    pageEnv,
    'SELECT order_id FROM store_orders ORDER BY created_at DESC, order_id DESC'
  ).map((row) => row.order_id);
  assert.deepEqual(returnedIds, expectedOrder);

  // 带 status 过滤的分页游标仍可用
  const filteredPage1 = await adminOrders(pageEnv, { status: 'PENDING' });
  assert.equal(filteredPage1.json.orders.length, 20);
  const filteredPage2 = await adminOrders(pageEnv, { status: 'PENDING', cursor: filteredPage1.json.nextCursor });
  assert.equal(filteredPage2.json.orders.length, 1);
  assert.equal(filteredPage2.json.nextCursor, undefined);
});

/* -------------------------------------------------------------------------- */
/* 10. 运营设置 / 管理端鉴权限流 / CORS 与隐藏路径 / 健康检查与生产红线             */
/* -------------------------------------------------------------------------- */

section('10. 运营设置、管理端鉴权重放、CORS、隐藏后台路径、健康检查与生产红线');

await test('运营设置：默认值、扁平/嵌套局部更新、持久化回读与公开目录同步', async () => {
  const env = makeEnv();
  const initial = await adminCall(env, '/api/admin/settings/get', {});
  assert.equal(initial.status, 200, initial.text);
  assert.equal(initial.json.ok, true);
  assert.deepEqual(Object.keys(initial.json.settings).sort(), [...SETTINGS_KEYS, ...EXTENDED_SETTINGS_KEYS].sort());
  assert.deepEqual(Object.keys(initial.json.settings.promoBanner).sort(), PROMO_BANNER_KEYS);
  assert.deepEqual(pickCoreSettings(initial.json.settings), DEFAULT_SETTINGS);
  assert.deepEqual(pickCoreSettings(initial.json.settings), {
    promoBanner: { enabled: false, text: '', endsAt: '', ctaText: '', ctaSku: '' },
    contactWechat: 'zhangfacai_ecom',
    afterSaleNotice: DEFAULT_SETTINGS.afterSaleNotice,
    showSoldCount: false,
    showLowStockBadge: true,
    termsTitle: DEFAULT_SETTINGS.termsTitle,
    termsContent: DEFAULT_SETTINGS.termsContent,
    memberMonthlyOrderLimit: 3,
    memberAnnualOrderLimit: 18,
  });

  // 扁平局部更新：未提供字段保持原值
  const updated = await adminCall(env, '/api/admin/settings/update', {
    contactWechat: 'wx_test',
    promoBanner: {
      enabled: true,
      text: '双十二大促',
      endsAt: '2026-12-31T23:59:59+08:00',
      ctaText: '立即抢购',
      ctaSku: 'chatgpt-plus',
    },
    showSoldCount: true,
  });
  assert.equal(updated.status, 200, updated.text);
  assert.equal(updated.json.ok, true);
  assert.deepEqual(pickCoreSettings(updated.json.settings), {
    promoBanner: {
      enabled: true,
      text: '双十二大促',
      endsAt: '2026-12-31T23:59:59+08:00',
      ctaText: '立即抢购',
      ctaSku: 'chatgpt-plus',
    },
    contactWechat: 'wx_test',
    afterSaleNotice: DEFAULT_SETTINGS.afterSaleNotice,
    showSoldCount: true,
    showLowStockBadge: true,
    termsTitle: DEFAULT_SETTINGS.termsTitle,
    termsContent: DEFAULT_SETTINGS.termsContent,
    memberMonthlyOrderLimit: 3,
    memberAnnualOrderLimit: 18,
  });

  // 嵌套 settings 局部更新：promoBanner 保留此前值
  const nested = await adminCall(env, '/api/admin/settings/update', {
    settings: { afterSaleNotice: '新售后说明', showLowStockBadge: false },
  });
  assert.equal(nested.status, 200, nested.text);
  assert.equal(nested.json.ok, true);
  assert.deepEqual(pickCoreSettings(nested.json.settings), {
    promoBanner: {
      enabled: true,
      text: '双十二大促',
      endsAt: '2026-12-31T23:59:59+08:00',
      ctaText: '立即抢购',
      ctaSku: 'chatgpt-plus',
    },
    contactWechat: 'wx_test',
    afterSaleNotice: '新售后说明',
    showSoldCount: true,
    showLowStockBadge: false,
    termsTitle: DEFAULT_SETTINGS.termsTitle,
    termsContent: DEFAULT_SETTINGS.termsContent,
    memberMonthlyOrderLimit: 3,
    memberAnnualOrderLimit: 18,
  });

  const reread = await adminCall(env, '/api/admin/settings/get', {});
  assert.equal(reread.status, 200, reread.text);
  assert.deepEqual(reread.json.settings, nested.json.settings);

  const catalog = await call(env, 'GET', '/api/store/catalog', { origin: ALLOWED_ORIGIN });
  assert.equal(catalog.status, 200, catalog.text);
  assert.equal(catalog.json.ok, true);
  assert.deepEqual(catalog.json.settings, nested.json.settings);
  assert.equal(catalog.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);

  const catalogNoOrigin = await call(env, 'GET', '/api/store/catalog');
  assert.equal(catalogNoOrigin.status, 200, catalogNoOrigin.text);
  assert.deepEqual(catalogNoOrigin.json.settings, nested.json.settings);
});

await test('运营设置校验矩阵：精确错误码与中文消息、失败不落库、字段清洗与长度截断', async () => {
  const env = makeEnv();
  await adminCall(env, '/api/admin/settings/get', {});

  const update = (body) => adminCall(env, '/api/admin/settings/update', body);
  const expectErr = async (body, status, code, message) => {
    const res = await update(body);
    assertLegacyError(res, status, code);
    assert.equal(res.json.error, message);
    return res;
  };

  await expectErr({ settings: 'x' }, 400, 'INVALID_SETTINGS', 'settings 必须为对象');
  await expectErr({ settings: [] }, 400, 'INVALID_SETTINGS', 'settings 必须为对象');
  await expectErr({ settings: null }, 400, 'INVALID_SETTINGS', 'settings 必须为对象');
  await expectErr({ promoBanner: 'x' }, 400, 'INVALID_PROMO_BANNER', 'promoBanner 必须为对象');
  await expectErr({ promoBanner: [] }, 400, 'INVALID_PROMO_BANNER', 'promoBanner 必须为对象');
  await expectErr({ promoBanner: { enabled: 'yes' } }, 400, 'INVALID_PROMO_BANNER', 'promoBanner.enabled 必须为布尔值');
  await expectErr({ promoBanner: { text: 123 } }, 400, 'INVALID_PROMO_BANNER', 'promoBanner.text 必须为字符串');
  await expectErr(
    { promoBanner: { endsAt: 123 } },
    400,
    'INVALID_PROMO_BANNER',
    'promoBanner.endsAt 必须为 ISO 时间字符串或空'
  );
  await expectErr(
    { promoBanner: { endsAt: 'not-a-date' } },
    400,
    'INVALID_PROMO_BANNER',
    'promoBanner.endsAt 必须为合法 ISO 时间字符串'
  );
  await expectErr(
    { promoBanner: { endsAt: '2026-12-31T23:59:59+08:00' + 'x'.repeat(50) } },
    400,
    'INVALID_PROMO_BANNER',
    'promoBanner.endsAt 必须为合法 ISO 时间字符串'
  );
  await expectErr({ promoBanner: { ctaText: 123 } }, 400, 'INVALID_PROMO_BANNER', 'promoBanner.ctaText 必须为字符串');
  await expectErr({ promoBanner: { ctaSku: 123 } }, 400, 'INVALID_PROMO_BANNER', 'promoBanner.ctaSku 必须为字符串');
  await expectErr(
    { promoBanner: { ctaSku: 'bad sku!' } },
    400,
    'INVALID_PROMO_BANNER',
    'promoBanner.ctaSku 必须为空或合法 SKU'
  );
  await expectErr({ contactWechat: 123 }, 400, 'INVALID_CONTACT_WECHAT', 'contactWechat 必须为字符串');
  await expectErr({ afterSaleNotice: 123 }, 400, 'INVALID_AFTER_SALE_NOTICE', 'afterSaleNotice 必须为字符串');
  await expectErr({ showSoldCount: 'true' }, 400, 'INVALID_SETTINGS', 'showSoldCount 必须为布尔值');
  await expectErr({ showLowStockBadge: 1 }, 400, 'INVALID_SETTINGS', 'showLowStockBadge 必须为布尔值');

  // 校验失败不得部分写入
  const partialFail = await update({ contactWechat: 'should_not_apply', showSoldCount: 'bad' });
  assertLegacyError(partialFail, 400, 'INVALID_SETTINGS');
  const afterFail = await adminCall(env, '/api/admin/settings/get', {});
  assert.equal(afterFail.json.settings.contactWechat, 'zhangfacai_ecom');
  assert.equal(afterFail.json.settings.showSoldCount, false);

  // 字段清洗与长度截断
  const sanitized = await update({
    contactWechat: 'a'.repeat(100),
    afterSaleNotice: 'b'.repeat(600),
    promoBanner: {
      enabled: false,
      text: 'c'.repeat(250),
      ctaText: 'd'.repeat(100),
      endsAt: null,
      ctaSku: '',
    },
  });
  assert.equal(sanitized.status, 200, sanitized.text);
  assert.equal(sanitized.json.ok, true);
  const s = sanitized.json.settings;
  assert.equal(s.contactWechat, 'a'.repeat(80));
  assert.equal(s.afterSaleNotice, 'b'.repeat(500));
  assert.equal(s.promoBanner.text, 'c'.repeat(200));
  assert.equal(s.promoBanner.ctaText, 'd'.repeat(60));
  assert.equal(s.promoBanner.endsAt, '');
  assert.equal(s.promoBanner.ctaSku, '');
  assert.equal(s.promoBanner.enabled, false);
  assert.equal(s.showSoldCount, false);
  assert.equal(s.showLowStockBadge, true);

  const reread = await adminCall(env, '/api/admin/settings/get', {});
  assert.deepEqual(reread.json.settings, s);
  const catalog = await call(env, 'GET', '/api/store/catalog');
  assert.equal(catalog.status, 200, catalog.text);
  assert.deepEqual(catalog.json.settings, s);

  // 非 POST 在鉴权前直接 405（旧信封）
  const getUpdate = await adminCall(env, '/api/admin/settings/update', undefined, { method: 'GET' });
  assertLegacyError(getUpdate, 405, 'METHOD_NOT_ALLOWED');
  assert.equal(getUpdate.json.error, '该接口仅支持 POST JSON');
});

await test('管理端鉴权：新目录/契约接口统一 ADMIN_TOKEN、缺失/错误令牌 401、5 次失败锁 15 分钟与成功清零', async () => {
  const env = makeEnv();
  const legacyCatalogPaths = [
    '/api/admin/products/list',
    '/api/admin/products/upsert',
    '/api/admin/products/delete',
    '/api/admin/media/upload',
    '/api/admin/coupons/list',
    '/api/admin/coupons/upsert',
    '/api/admin/coupons/toggle',
    '/api/admin/settings/get',
    '/api/admin/settings/update',
  ];
  let ipCounter = 120;
  for (const path of legacyCatalogPaths) {
    const res = await adminCall(env, path, {}, { token: 'wrong-token', ip: `198.51.100.${ipCounter}` });
    ipCounter += 1;
    assertLegacyError(res, 401, 'UNAUTHORIZED');
    assert.equal(res.json.error, '管理员令牌无效或缺失');
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  }
  const contractPaths = [
    '/api/admin/orders',
    '/api/admin/fulfill',
    '/api/admin/orders/confirm-paid',
    '/api/admin/orders/start',
    '/api/admin/orders/complete',
    '/api/admin/orders/after-sale',
  ];
  for (const path of contractPaths) {
    const res = await adminCall(env, path, {}, { token: 'wrong-token', ip: `198.51.100.${ipCounter}` });
    ipCounter += 1;
    assertContractError(res, 401, 'UNAUTHORIZED');
    assert.equal(res.json.error, '管理员令牌无效或缺失');
  }

  // 缺失 Authorization 头
  const noAuth = await call(env, 'POST', '/api/admin/settings/get', {
    body: {},
    headers: { 'CF-Connecting-IP': '198.51.100.200' },
  });
  assertLegacyError(noAuth, 401, 'UNAUTHORIZED');

  // 非 POST 在鉴权前 405
  const getCatalog = await call(env, 'GET', '/api/admin/products/list');
  assertLegacyError(getCatalog, 405, 'METHOD_NOT_ALLOWED');
  assert.equal(getCatalog.json.error, '该接口仅支持 POST JSON');
  const getVerify = await call(env, 'GET', '/api/admin/auth/verify');
  assertLegacyError(getVerify, 405, 'METHOD_NOT_ALLOWED');

  // /api/admin/auth/verify
  const verifyBad = await adminCall(env, '/api/admin/auth/verify', {}, { token: 'nope', ip: '198.51.100.201' });
  assertLegacyError(verifyBad, 401, 'UNAUTHORIZED');
  const verifyOk = await adminCall(env, '/api/admin/auth/verify', {}, { ip: '198.51.100.202' });
  assert.equal(verifyOk.status, 200, verifyOk.text);
  assert.equal(verifyOk.json.ok, true);
  assert.equal(verifyOk.json.mode, 'demo');
  assert.equal(verifyOk.json.service, 'alipay-store-api');
  assert.equal(typeof verifyOk.json.time, 'string');
  assert.deepEqual(Object.keys(verifyOk.json).sort(), ['mode', 'ok', 'service', 'time']);

  // 同一 IP 连续 5 次错误 → 第 6 次即使令牌正确也被锁 429（Retry-After=900）
  const lockIp = '198.51.100.50';
  const failKeysBeforeLock = kvKeys(env, 'auth_fail:').length;
  for (let i = 0; i < 5; i += 1) {
    const res = await adminCall(env, '/api/admin/settings/get', {}, { token: 'wrong-token', ip: lockIp });
    assertLegacyError(res, 401, 'UNAUTHORIZED');
  }
  // 每个失败 IP 各占一个限流键；连续失败不会新增键
  assert.equal(kvKeys(env, 'auth_fail:').length, failKeysBeforeLock + 1);
  const lockedLegacy = await adminCall(env, '/api/admin/settings/get', {}, { ip: lockIp });
  assertLegacyError(lockedLegacy, 429, 'TOO_MANY_ATTEMPTS');
  assert.equal(lockedLegacy.json.error, '尝试次数过多，请 15 分钟后再试');
  assert.equal(lockedLegacy.headers.get('retry-after'), '900');
  const lockedContract = await adminCall(env, '/api/admin/orders', {}, { ip: lockIp });
  assertContractError(lockedContract, 429, 'TOO_MANY_ATTEMPTS');
  assert.equal(lockedContract.headers.get('retry-after'), '900');

  // 其他 IP 不受影响
  const otherIp = await adminCall(env, '/api/admin/settings/get', {}, { ip: '198.51.100.51' });
  assert.equal(otherIp.status, 200, otherIp.text);

  // 成功一次清零失败计数：2 错 + 成功 → 再错 4 次仍只 401；第 5 次错后正确令牌也被锁
  const clearIp = '198.51.100.52';
  for (let i = 0; i < 2; i += 1) {
    const res = await adminCall(env, '/api/admin/auth/verify', {}, { token: 'bad', ip: clearIp });
    assertLegacyError(res, 401, 'UNAUTHORIZED');
  }
  const cleared = await adminCall(env, '/api/admin/auth/verify', {}, { ip: clearIp });
  assert.equal(cleared.status, 200, cleared.text);
  for (let i = 0; i < 4; i += 1) {
    const res = await adminCall(env, '/api/admin/auth/verify', {}, { token: 'bad', ip: clearIp });
    assertLegacyError(res, 401, 'UNAUTHORIZED');
  }
  const stillOpen = await adminCall(env, '/api/admin/auth/verify', {}, { ip: clearIp });
  assert.equal(stillOpen.status, 200, stillOpen.text);
  // 上一行成功再次清零，重新累计到 5 次
  for (let i = 0; i < 5; i += 1) {
    const res = await adminCall(env, '/api/admin/auth/verify', {}, { token: 'bad', ip: clearIp });
    assertLegacyError(res, 401, 'UNAUTHORIZED');
  }
  const nowLocked = await adminCall(env, '/api/admin/auth/verify', {}, { ip: clearIp });
  assertLegacyError(nowLocked, 429, 'TOO_MANY_ATTEMPTS');

  // 未配置 ADMIN_TOKEN → 503
  const noTokenEnv = makeEnv({ ADMIN_TOKEN: '' });
  const legacyNoCfg = await adminCall(noTokenEnv, '/api/admin/settings/get', {});
  assertLegacyError(legacyNoCfg, 503, 'ADMIN_NOT_CONFIGURED');
  assert.equal(legacyNoCfg.json.error, '管理接口尚未配置 ADMIN_TOKEN');
  const contractNoCfg = await adminCall(noTokenEnv, '/api/admin/orders', {});
  assertContractError(contractNoCfg, 503, 'ADMIN_NOT_CONFIGURED');
});

await test('CORS 来源校验、OPTIONS 预检与隐藏后台/普通 404 不泄露', async () => {
  const env = makeEnv();

  // 跨站非白名单来源：管理端/公开敏感读/健康检查/隐藏后台全部 403 旧信封 CORS_FORBIDDEN
  const evilCases = [
    ['POST', '/api/admin/products/list', { body: {} }],
    ['POST', '/api/admin/settings/get', { body: {} }],
    ['POST', '/api/admin/orders', { body: {} }],
    ['POST', '/api/admin/fulfill', { body: {} }],
    ['POST', '/api/admin/orders/confirm-paid', { body: {} }],
    ['POST', '/api/admin/auth/verify', { body: {} }],
    ['GET', '/api/store/catalog', {}],
    ['POST', '/api/store/coupon/preview', { body: {} }],
    ['GET', '/api/health', {}],
    ['GET', `/c/${CONSOLE_SLUG}`, {}],
  ];
  for (const [method, path, options] of evilCases) {
    const res = await call(env, method, path, { ...options, origin: EVIL_ORIGIN });
    assertLegacyError(res, 403, 'CORS_FORBIDDEN');
    assert.equal(res.json.error, '不允许的跨域来源');
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    // /api/* 走统一 applyCors（带 Vary: Origin）；隐藏后台 /c/* 分支直接 403（源码当前不带 Vary）
    if (path.startsWith('/api/')) assert.equal(res.headers.get('vary'), 'Origin');
  }

  // 白名单 Origin 回显
  const allowedCatalog = await call(env, 'GET', '/api/store/catalog', { origin: ALLOWED_ORIGIN });
  assert.equal(allowedCatalog.status, 200, allowedCatalog.text);
  assert.equal(allowedCatalog.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
  assert.equal(allowedCatalog.headers.get('vary'), 'Origin');
  const allowedAdmin = await adminCall(env, '/api/admin/products/list', {}, { origin: ALLOWED_ORIGIN });
  assert.equal(allowedAdmin.status, 200, allowedAdmin.text);
  assert.equal(allowedAdmin.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
  const allowedHealth = await call(env, 'GET', '/api/health', { origin: ALLOWED_ORIGIN });
  assert.equal(allowedHealth.status, 200, allowedHealth.text);
  assert.equal(allowedHealth.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);

  // 同源 Origin 放行（不回显 ACAO，因为不是白名单外站）
  const sameOrigin = await call(env, 'GET', '/api/health', { origin: BASE });
  assert.equal(sameOrigin.status, 200, sameOrigin.text);
  assert.equal(sameOrigin.headers.get('access-control-allow-origin'), null);

  // OPTIONS 预检
  const preflight = await call(env, 'OPTIONS', '/api/admin/products/upsert', {
    origin: ALLOWED_ORIGIN,
    headers: {
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.text, '');
  assert.equal(preflight.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
  assert.equal(preflight.headers.get('access-control-allow-methods'), 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'Content-Type, Authorization, X-AI-Actor, X-Store-Require-Review');
  assert.equal(preflight.headers.get('access-control-max-age'), '86400');
  assert.equal(preflight.headers.get('vary'), 'Origin');

  const preflightEvil = await call(env, 'OPTIONS', '/api/admin/products/upsert', {
    origin: EVIL_ORIGIN,
    headers: { 'Access-Control-Request-Method': 'POST' },
  });
  assertLegacyError(preflightEvil, 403, 'CORS_FORBIDDEN');
  assert.equal(preflightEvil.json.error, '不允许的跨域来源');

  const preflightNoOrigin = await call(env, 'OPTIONS', '/api/admin/products/upsert');
  assert.equal(preflightNoOrigin.status, 204);
  assert.equal(preflightNoOrigin.headers.get('access-control-allow-origin'), null);
  assert.equal(preflightNoOrigin.headers.get('access-control-allow-methods'), 'GET, POST, PUT, PATCH, DELETE, OPTIONS');

  // 普通 404：隐藏入口探测一律纯文本 404
  const plainPaths = [
    '/admin',
    '/admin/',
    '/console',
    '/ops',
    '/c',
    '/c/',
    `/c/${CONSOLE_SLUG}extra`,
    '/c/wrong-slug-1234567890',
    `/c/${CONSOLE_SLUG}/x`,
    '/c/short',
  ];
  for (const path of plainPaths) {
    const res = await call(env, 'GET', path);
    assertPlain404(res);
  }
  const cgetPost = await call(env, 'POST', `/c/${CONSOLE_SLUG}`);
  assertPlain404(cgetPost);
  const adminWithOrigin = await call(env, 'GET', '/admin', { origin: EVIL_ORIGIN });
  assertPlain404(adminWithOrigin);

  // 未配置或非法长度的 CONSOLE_PATH 同样纯 404
  const noConsoleEnv = makeEnv({ CONSOLE_PATH: '' });
  assertPlain404(await call(noConsoleEnv, 'GET', `/c/${CONSOLE_SLUG}`));
  const shortConsoleEnv = makeEnv({ CONSOLE_PATH: 'too-short' });
  assertPlain404(await call(shortConsoleEnv, 'GET', '/c/too-short'));

  // 合法隐藏入口：安全响应头完整
  const html = await call(env, 'GET', `/c/${CONSOLE_SLUG}`);
  assert.equal(html.status, 200);
  assert.equal(html.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(html.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  assert.equal(html.headers.get('cache-control'), 'no-store, max-age=0');
  assert.equal(html.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(html.headers.get('x-frame-options'), 'DENY');
  assert.equal(html.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(
    html.headers.get('content-security-policy'),
    "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
  );
  assert.ok(html.text.length > 500);
  assert.match(html.text, /<html/i);

  const htmlSlash = await call(env, 'GET', `/c/${CONSOLE_SLUG}/`);
  assert.equal(htmlSlash.status, 200);
  assert.equal(htmlSlash.text, html.text);
  assert.equal(htmlSlash.headers.get('x-frame-options'), 'DENY');
});

await test('健康检查不泄露密钥与隐藏路径；生产锁：demo-confirm 403、mock-pay 404、/api/redeem 拒绝演示码', async () => {
  const env = makeEnv();
  const health = await call(env, 'GET', '/api/health');
  assert.equal(health.status, 200, health.text);
  assert.deepEqual(Object.keys(health.json).sort(), [
    'activeSkuCount',
    'cookieMode',
    'cors',
    'features',
    'gateway',
    'membership',
    'mode',
    'notifyUrlConfigured',
    'ok',
    'payMethod',
    'paymentConfigured',
    'service',
    'skuCount',
    'store',
    'storeAccountsEnabled',
    'storePublicSiteUrl',
    'time',
    'version',
  ]);
  assert.equal(health.json.ok, true);
  assert.equal(health.json.service, 'alipay-store-api');
  assert.equal(health.json.version, '2.1.0');
  assert.equal(health.json.mode, 'demo');
  assert.equal(health.json.gateway, 'demo');
  assert.equal(health.json.paymentConfigured, false);
  assert.equal(typeof health.json.payMethod, 'string');
  assert.ok(health.json.payMethod.length > 0);
  assert.equal(typeof health.json.skuCount, 'number');
  assert.equal(typeof health.json.activeSkuCount, 'number');
  assert.ok(health.json.activeSkuCount <= health.json.skuCount);
  assert.equal(health.json.notifyUrlConfigured, false);
  assert.ok(health.json.store && typeof health.json.store === 'object');
  assert.ok(health.json.membership && typeof health.json.membership === 'object');
  assert.deepEqual(health.json.cors, {
    configured: true,
    allowedOrigins: [ALLOWED_ORIGIN],
    returnUrlOrigins: [ALLOWED_ORIGIN],
    returnUrlOriginsConfigured: true,
    publicSiteUrl: ALLOWED_ORIGIN,
  });
  assert.ok(Number.isFinite(Date.parse(health.json.time)));
  assert.ok(!health.text.includes(ADMIN_TOKEN), '健康检查不得包含 ADMIN_TOKEN');
  assert.ok(!health.text.includes(CONSOLE_SLUG), '健康检查不得包含 CONSOLE_PATH');
  assert.ok(!health.text.includes('PRIVATE KEY'));
  for (const forbiddenKey of ['consolePath', 'adminToken', 'privateKey', 'ALIPAY_PRIVATE_KEY', 'ALIPAY_APP_ID']) {
    assert.equal(forbiddenKey in health.json, false, `健康检查不得包含字段 ${forbiddenKey}`);
  }

  const healthPost = await call(env, 'POST', '/api/health', { body: {} });
  assertLegacyError(healthPost, 404, 'NOT_FOUND');

  // 生产环境健康检查：不泄露私钥/令牌/隐藏路径
  const prod = makeProdEnv();
  const prodHealth = await call(prod, 'GET', '/api/health');
  assert.equal(prodHealth.status, 200, prodHealth.text);
  assert.equal(prodHealth.json.mode, 'production');
  assert.equal(prodHealth.json.paymentConfigured, true);
  assert.notEqual(prodHealth.json.gateway, 'demo');
  assert.equal(prodHealth.json.store.productionLock, true);
  assert.equal(prodHealth.json.store.simulationAllowed, false);
  assert.equal(prodHealth.json.membership.dbConfigured, true);
  assert.ok(!prodHealth.text.includes(ADMIN_TOKEN));
  assert.ok(!prodHealth.text.includes(CONSOLE_SLUG));
  assert.ok(!prodHealth.text.includes('PRIVATE KEY'));
  assert.ok(!prodHealth.text.includes('BEGIN'));
  assert.ok(!prodHealth.text.includes('2021000000000001'), '健康检查不得回显 ALIPAY_APP_ID');

  // 生产锁：模拟支付接口
  const demoConfirm = await call(prod, 'POST', '/api/orders/demo-confirm', {
    body: { orderNo: 'EC2026121800000000000001', token: 'tok' },
  });
  assertLegacyError(demoConfirm, 403, 'DEMO_DISABLED');
  assert.equal(demoConfirm.json.error, '仅演示模式（demo）下允许模拟支付确认');
  const mockPay = await call(prod, 'POST', '/api/orders/mock-pay', {
    body: { orderNo: 'EC2026121800000000000001', token: 'tok' },
  });
  assertLegacyError(mockPay, 404, 'MOCK_DISABLED');
  assert.equal(mockPay.json.error, '离线模拟支付未启用');

  // /api/redeem：方法/JSON/空码校验与演示码拒绝（demo 与 production 均拒绝）
  const redeemGet = await call(prod, 'GET', '/api/redeem');
  assertLegacyError(redeemGet, 405, 'METHOD_NOT_ALLOWED');
  assert.equal(redeemGet.json.error, '该接口仅支持 POST JSON');
  const redeemMissing = await call(prod, 'POST', '/api/redeem', { body: {} });
  assertLegacyError(redeemMissing, 400, 'MISSING_CODE');
  assert.equal(redeemMissing.json.error, '请输入卡密后再提交校验。');
  const redeemWrongType = await call(prod, 'POST', '/api/redeem', { body: { code: 123 } });
  assertLegacyError(redeemWrongType, 400, 'INVALID_CODE');
  assert.equal(redeemWrongType.json.error, '卡密格式不正确，请核对后重试。');
  const redeemBadJson = await call(prod, 'POST', '/api/redeem', { rawBody: '{bad json' });
  assertLegacyError(redeemBadJson, 400, 'INVALID_JSON');
  assert.equal(redeemBadJson.json.error, '请求体不是合法 JSON');

  const membershipSrc = readFileSync(new URL('../src/membership.ts', import.meta.url), 'utf8');
  const demoMatch = /const DEMO_UNLOCK_CODE\s*=\s*'([^']+)'/.exec(membershipSrc);
  assert.ok(demoMatch, '应能从源码读取演示卡密常量');
  const demoCode = demoMatch[1];

  for (const [label, targetEnv] of [
    ['demo', env],
    ['production', prod],
  ]) {
    const res = await call(targetEnv, 'POST', '/api/redeem', { body: { code: demoCode } });
    assertLegacyError(res, 400, 'DEMO_CODE_NOT_ACCEPTED');
    assert.equal(res.json.error, '演示卡密仅用于页面预览，不能用于正式兑换，请使用订单发放的激活卡密。', label);
  }

  // 生产环境下管理端目录接口仍可用（ADMIN_TOKEN 生效）
  const prodSettings = await adminCall(prod, '/api/admin/settings/get', {});
  assert.equal(prodSettings.status, 200, prodSettings.text);
  assert.equal(prodSettings.json.ok, true);
  assert.deepEqual(pickCoreSettings(prodSettings.json.settings), DEFAULT_SETTINGS);
  const prodCatalog = await call(prod, 'GET', '/api/store/catalog', { origin: ALLOWED_ORIGIN });
  assert.equal(prodCatalog.status, 200, prodCatalog.text);
  assert.equal(prodCatalog.json.ok, true);
});

console.log(`\n[catalog-promo-test] ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
