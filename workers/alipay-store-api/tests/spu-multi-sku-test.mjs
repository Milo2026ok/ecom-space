#!/usr/bin/env node
/**
 * workers/alipay-store-api Stage 1 后端专项隔离自测（item 40：独立商店 SPU + 多规格 SKU 架构）：
 * - 0007_spu_multi_sku.sql 幂等/无损/存量 7 商品 + 历史订单升级兼容
 * - GET /api/store/catalog 新增 4 个 SPU 字段与 spuGroups 聚合（排除 store-pro、按下架/排序/默认规格回退）
 * - 管理端 GET/POST 商品列表返回 SPU 字段与含下架 SKU 的 spuGroups 汇总
 * - 既有独立商品 us-apple-gift 归组新增 $25/$50 规格、isDefaultSpec 原子唯一
 * - PUT /api/admin/spus/:spuId 与 POST /api/admin/spus/update 编辑公共展示字段
 * - 子 SKU member-check、优惠券试算、顺手加购年卡、在线支付库存自动发码、3/18 限额与 409 防跳变
 * - store-pro 禁止混入、参数校验 400/409/404、鉴权 401、CORS 403 与 405 方法限制
 * ---------------------------------------------------------------------------
 * 零外部依赖、零真实网络请求（node:sqlite 内存库 + MemoryKV）。
 * 运行：node workers/alipay-store-api/tests/spu-multi-sku-test.mjs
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
const MIGRATION_0006_SQL = readFileSync(new URL('../migrations/0006_member_quota_and_checkout.sql', import.meta.url), 'utf8');
const MIGRATION_0007_SQL = readFileSync(new URL('../migrations/0007_spu_multi_sku.sql', import.meta.url), 'utf8');

const PRE_0007_SQL = [
  MIGRATION_0001_SQL,
  MIGRATION_0002_SQL,
  MIGRATION_0003_SQL,
  MIGRATION_0004_SQL,
  MIGRATION_0005_SQL,
  MIGRATION_0006_SQL,
].join('\n');
const FULL_SQL = [PRE_0007_SQL, MIGRATION_0007_SQL].join('\n');

const SEED_SKU_ORDER = ['chatgpt-plus', 'claude-pro', 'cursor-pro', 'cloud-api', 'us-apple-gift', 'hk-apple-gift'];
const ALL_SEED_SKUS = [
  'store-pro',
  'chatgpt-plus',
  'claude-pro',
  'cursor-pro',
  'cloud-api',
  'us-apple-gift',
  'hk-apple-gift',
];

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

const ADMIN_TOKEN = 'quota-admin-secret-token-2026';
const BASE = 'https://api.example.com';
const ALLOWED_ORIGIN = 'https://shop.example.com';
const EVIL_ORIGIN = 'https://evil.example.com';
const DEFAULT_IP = '198.51.100.20';

function makeEnv(overrides = {}) {
  return {
    STORE_KV: new MemoryKV(),
    STORE_DB: new SqliteD1(FULL_SQL),
    PAYMENT_MODE: 'demo',
    ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    ALLOWED_RETURN_ORIGINS: ALLOWED_ORIGIN,
    PUBLIC_SITE_URL: ALLOWED_ORIGIN,
    PUBLIC_STORE_ONLINE_ENABLED: 'true',
    ADMIN_TOKEN,
    ORDER_TTL_SECONDS: '900',
    ...overrides,
  };
}

async function call(env, method, path, options = {}) {
  const { body, headers = {}, origin } = options;
  const init = { method, headers: { ...headers } };
  if (origin) init.headers.Origin = origin;
  if (body !== undefined) {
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
  const { token = ADMIN_TOKEN, ip = DEFAULT_IP, method = 'POST', origin } = options;
  return call(env, method, path, {
    headers: { Authorization: `Bearer ${token}`, 'CF-Connecting-IP': ip },
    body,
    origin,
  });
}

function expectLegacyError(res, status, code, message) {
  assert.equal(res.status, status, `${message || ''} 期望 ${status}，实际 ${res.status}：${res.text}`);
  assert.equal(res.json && res.json.ok, false, `${message || ''} 旧接口错误应带 ok:false：${res.text}`);
  assert.equal(typeof res.json.error, 'string');
  assert.ok(res.json.error.length > 0, '错误消息不能为空');
  if (code) assert.equal(res.json.code, code, `${message || ''} 期望错误码 ${code}，实际 ${res.json && res.json.code}`);
}

async function catalog(env) {
  const res = await call(env, 'GET', '/api/store/catalog');
  assert.equal(res.status, 200, res.text);
  return res.json;
}

async function adminListGet(env) {
  const res = await adminCall(env, '/api/admin/products', undefined, { method: 'GET' });
  assert.equal(res.status, 200, res.text);
  return res.json;
}

async function adminListPost(env) {
  const res = await adminCall(env, '/api/admin/products/list', {});
  assert.equal(res.status, 200, res.text);
  return res.json;
}

function findGroup(json, spuId) {
  return (json.spuGroups || []).find((g) => g.spuId === spuId) || null;
}

function assertStandaloneProduct(product) {
  assert.equal(product.spuId, product.skuId, `${product.skuId} 应默认独立单规格 spuId=skuId`);
  assert.equal(product.specLabel, '');
  assert.equal(product.specSortOrder, product.sortOrder);
  assert.equal(product.isDefaultSpec, true);
}

async function seedSubSku(env, body) {
  const res = await adminCall(env, '/api/admin/spus/us-apple-gift/skus', body);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.created, true);
  return res.json.product;
}

async function importStock(env, skuId, codes) {
  const res = await adminCall(env, '/api/admin/stock/import', { skuId, codes });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  return res.json;
}

async function createAndPayOnline(env, body) {
  const created = await call(env, 'POST', '/api/orders/create', { body });
  assert.equal(created.status, 200, created.text);
  const paid = await call(env, 'POST', '/api/orders/demo-confirm', {
    body: { orderNo: created.json.orderNo, token: created.json.queryToken },
  });
  assert.equal(paid.status, 200, paid.text);
  return { created: created.json, paid: paid.json };
}

function memberCheck(env, body, ip = DEFAULT_IP) {
  return call(env, 'POST', '/api/store/checkout/member-check', {
    body,
    origin: ALLOWED_ORIGIN,
    headers: { 'CF-Connecting-IP': ip },
  });
}

/**
 * 把既有独立商品 us-apple-gift 与新增 $25/$50 规格聚合成 3 规格 SPU：
 * - us-apple-gift（锚点既有商品）：PUT 编辑 specLabel='$10'、specSortOrder=10，保持默认规格
 * - us-apple-gift-25：POST /api/admin/products 携带 spuId/specLabel 归组
 * - us-apple-gift-50：POST /api/admin/spus/us-apple-gift/skus 继承创建（priceYuan/memberPriceYuan）
 */
async function setupGroupedAppleGift(env) {
  const created25 = await adminCall(env, '/api/admin/products', {
    skuId: 'us-apple-gift-25',
    name: '美区 Apple ID 礼品卡 $25',
    spuId: 'us-apple-gift',
    specLabel: '$25',
    priceCents: 2500,
    memberPriceCents: 2100,
    checkoutMode: 'online',
    sortOrder: 62,
  });
  assert.equal(created25.status, 200, created25.text);
  assert.equal(created25.json.created, true);
  assert.equal(created25.json.product.spuId, 'us-apple-gift');
  assert.equal(created25.json.product.specLabel, '$25');
  assert.equal(created25.json.product.specSortOrder, 100);
  assert.equal(created25.json.product.isDefaultSpec, false);

  const created50 = await seedSubSku(env, {
    skuId: 'us-apple-gift-50',
    specLabel: '$50',
    priceYuan: 50,
    memberPriceYuan: 45,
    specSortOrder: 30,
    checkoutMode: 'online',
    sortOrder: 63,
  });
  assert.equal(created50.spuId, 'us-apple-gift');
  assert.equal(created50.specLabel, '$50');
  assert.equal(created50.specSortOrder, 30);
  assert.equal(created50.isDefaultSpec, false);
  assert.equal(created50.name, '美区 Apple ID 礼品卡（$50）');
  assert.equal(created50.category, 'gift');
  assert.equal(created50.fulfillmentKind, 'voucher_topup');
  assert.equal(created50.checkoutMode, 'online');
  assert.equal(created50.priceCents, 5000);
  assert.equal(created50.memberPriceCents, 4500);
  assert.equal(created50.active, true);

  const editedAnchor = await adminCall(
    env,
    '/api/admin/products/us-apple-gift',
    { specLabel: '$10', specSortOrder: 10 },
    { method: 'PUT' }
  );
  assert.equal(editedAnchor.status, 200, editedAnchor.text);
  assert.equal(editedAnchor.json.created, false);
  assert.equal(editedAnchor.json.product.spuId, 'us-apple-gift');
  assert.equal(editedAnchor.json.product.specLabel, '$10');
  assert.equal(editedAnchor.json.product.specSortOrder, 10);
  assert.equal(editedAnchor.json.product.isDefaultSpec, true);

  // 数据库层断言：同 SPU 仅锚点一个默认规格
  const mapRows = env.STORE_DB.rows(
    'SELECT sku_id, spu_id, spec_label, spec_sort_order, is_default_spec FROM store_sku_spu_map WHERE spu_id = ? ORDER BY sku_id ASC',
    'us-apple-gift'
  );
  assert.deepEqual(
    mapRows.map((r) => [r.sku_id, r.spu_id, r.spec_label, r.spec_sort_order, r.is_default_spec]),
    [
      ['us-apple-gift', 'us-apple-gift', '$10', 10, 1],
      ['us-apple-gift-25', 'us-apple-gift', '$25', 100, 0],
      ['us-apple-gift-50', 'us-apple-gift', '$50', 30, 0],
    ]
  );

  return { anchor: editedAnchor.json.product, spec25: created25.json.product, spec50: created50 };
}

/* -------------------------------------------------------------------------- */
/* 1. 0007 迁移安全、幂等与存量库无损升级                                       */
/* -------------------------------------------------------------------------- */

section('1. 0007 迁移安全、幂等与存量库无损升级');

function stripSqlComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
}

await test('0007 SQL 仅含幂等建表/建索引、无破坏性语句；重复执行两次不报错', async () => {
  const sqlCode = stripSqlComments(MIGRATION_0007_SQL);
  assert.doesNotMatch(sqlCode, /\bALTER\s+TABLE\b/i);
  assert.doesNotMatch(sqlCode, /\bDROP\s+(TABLE|INDEX)\b/i);
  assert.doesNotMatch(sqlCode, /\bDELETE\s+FROM\b/i);
  assert.doesNotMatch(sqlCode, /\bTRUNCATE\b/i);
  assert.match(sqlCode, /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+store_spu_groups/i);
  assert.match(sqlCode, /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+store_sku_spu_map/i);
  assert.match(
    sqlCode,
    /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_store_sku_spu_map_spu\s+ON\s+store_sku_spu_map\s*\(\s*spu_id\s*,\s*spec_sort_order\s*,\s*sku_id\s*\)/i
  );

  const db = new SqliteD1(FULL_SQL);
  // 全新库重复执行 0007 两次（幂等）
  await db.exec(MIGRATION_0007_SQL);
  await db.exec(MIGRATION_0007_SQL);

  const tables = db
    .rows(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('store_spu_groups','store_sku_spu_map') ORDER BY name ASC"
    )
    .map((r) => r.name);
  assert.deepEqual(tables, ['store_sku_spu_map', 'store_spu_groups']);
  assert.ok(
    db.row("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_store_sku_spu_map_spu'"),
    '应存在 idx_store_sku_spu_map_spu 索引'
  );
  const cols = db.rows('PRAGMA table_info(store_sku_spu_map)').map((r) => r.name);
  for (const col of ['sku_id', 'spu_id', 'spec_label', 'spec_sort_order', 'is_default_spec', 'created_at', 'updated_at']) {
    assert.ok(cols.includes(col), `store_sku_spu_map 缺少列 ${col}`);
  }
  const groupCols = db.rows('PRAGMA table_info(store_spu_groups)').map((r) => r.name);
  for (const col of [
    'spu_id',
    'title',
    'subtitle',
    'description',
    'category',
    'image_url',
    'badge',
    'promo_tag',
    'sort_order',
    'created_at',
    'updated_at',
  ]) {
    assert.ok(groupCols.includes(col), `store_spu_groups 缺少列 ${col}`);
  }
});

await test('0001-0006 存量库（7 商品 + 11 历史订单）无损升级；未迁移前 SPU 写入 503 降级独立单规格', async () => {
  const db = new SqliteD1(PRE_0007_SQL);
  const env = makeEnv({ STORE_DB: db });

  // 未迁移前：目录与列表仍可读，全部按独立单规格 SPU 降级
  const before = await catalog(env);
  assert.equal(before.products.length, 7);
  for (const p of before.products) assertStandaloneProduct(p);
  assert.equal(before.spuGroups.length, 6);
  assert.deepEqual(before.spuGroups.map((g) => g.spuId), SEED_SKU_ORDER);
  const beforeAdmin = await adminListPost(env);
  assert.equal(beforeAdmin.products.length, 7);
  assert.equal(beforeAdmin.spuGroups.length, 7);

  // 未迁移前：SPU 写入统一 503 SPU_SCHEMA_NOT_READY
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/us-apple-gift/skus', {
      skuId: 'us-apple-gift-25',
      specLabel: '$25',
      priceCents: 2500,
    }),
    503,
    'SPU_SCHEMA_NOT_READY'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/products/us-apple-gift', { specLabel: '$10' }, { method: 'PUT' }),
    503,
    'SPU_SCHEMA_NOT_READY'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/us-apple-gift', { title: 'x' }, { method: 'PUT' }),
    503,
    'SPU_SCHEMA_NOT_READY'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/update', { spuId: 'us-apple-gift', title: 'x' }),
    503,
    'SPU_SCHEMA_NOT_READY'
  );

  // 在旧库上创建 11 笔历史人工订单（覆盖存量订单兼容）
  const firstOrderIds = [];
  for (let i = 1; i <= 11; i += 1) {
    const created = await call(env, 'POST', '/api/store/manual', {
      body: {
        skuId: 'chatgpt-plus',
        quantity: 1,
        requestId: `req-legacy-spu-${i}`,
        contact: `legacy${i}@example.com`,
        accountInfo: `acct: legacy${i}@example.com`,
      },
    });
    assert.equal(created.status, 200, created.text);
    if (i === 1) firstOrderIds.push(created.json.orderId, created.json.queryToken);
  }
  assert.equal(db.row('SELECT COUNT(*) AS total FROM store_orders').total, 11);

  // 原地执行 0007 两次（幂等且不破坏存量数据）
  await db.exec(MIGRATION_0007_SQL);
  await db.exec(MIGRATION_0007_SQL);

  // 升级后：7 商品仍在、11 历史订单仍可查询
  const after = await catalog(env);
  assert.equal(after.products.length, 7);
  for (const p of after.products) assertStandaloneProduct(p);
  assert.equal(after.spuGroups.length, 6);
  assert.equal(db.row('SELECT COUNT(*) AS total FROM store_products').total, 7);
  assert.equal(db.row('SELECT COUNT(*) AS total FROM store_orders').total, 11);
  const lookup = await call(env, 'POST', '/api/store/lookup', {
    body: { orderId: firstOrderIds[0], queryToken: firstOrderIds[1] },
  });
  assert.equal(lookup.status, 200, lookup.text);
  assert.equal(lookup.json.status, 'PENDING');

  // 升级后即可写入 SPU 字段
  const upgraded = await adminCall(
    env,
    '/api/admin/products/us-apple-gift',
    { specLabel: '$10' },
    { method: 'PUT' }
  );
  assert.equal(upgraded.status, 200, upgraded.text);
  assert.equal(upgraded.json.product.specLabel, '$10');
});

/* -------------------------------------------------------------------------- */
/* 2. 全新库 7 商品零破坏兼容                                                   */
/* -------------------------------------------------------------------------- */

section('2. 全新库 7 商品零破坏兼容与列表 SPU 字段');

await test('公开目录 7 商品：每个商品含 4 个 SPU 字段且默认独立单规格；spuGroups 6 组排除 store-pro', async () => {
  const env = makeEnv();
  const json = await catalog(env);

  assert.equal(json.ok, true);
  assert.equal(json.products.length, 7);
  assert.ok(Array.isArray(json.spuGroups), 'catalog 必须返回 spuGroups 数组');
  assert.equal(json.spuGroups.length, 6);

  const bySku = Object.fromEntries(json.products.map((p) => [p.skuId, p]));
  assert.deepEqual(json.products.map((p) => p.skuId).sort(), ALL_SEED_SKUS.slice().sort());
  for (const p of json.products) {
    assertStandaloneProduct(p);
    assert.equal(typeof p.spuId, 'string');
    assert.equal(typeof p.specLabel, 'string');
    assert.equal(typeof p.specSortOrder, 'number');
    assert.equal(typeof p.isDefaultSpec, 'boolean');
  }

  // 顺序与原货架一致（排除 store-pro）
  assert.deepEqual(json.spuGroups.map((g) => g.spuId), SEED_SKU_ORDER);
  assert.equal(findGroup(json, 'store-pro'), null, '公开 spuGroups 必须排除 store-pro');

  const expectedPrices = {
    'chatgpt-plus': [16800, 13800],
    'claude-pro': [18000, 14800],
    'cursor-pro': [14000, 11800],
    'cloud-api': [12900, 9900],
    'us-apple-gift': [8800, 7500],
    'hk-apple-gift': [9200, 7800],
  };
  for (const group of json.spuGroups) {
    const skuId = group.spuId;
    assert.equal(group.defaultSkuId, skuId);
    assert.equal(group.hasMultipleSpecs, false);
    assert.equal(group.specCount, 1);
    assert.equal(group.minPriceCents, expectedPrices[skuId][0]);
    assert.equal(group.minMemberPriceCents, expectedPrices[skuId][1]);
    assert.equal(group.skus.length, 1);
    assert.equal(group.skus[0].skuId, skuId);
    assertStandaloneProduct(group.skus[0]);
    assert.equal(group.title, bySku[skuId].name);
    assert.equal(group.subtitle, bySku[skuId].subtitle);
    assert.equal(group.description, bySku[skuId].description);
    assert.equal(group.category, bySku[skuId].category);
    assert.equal(group.imageUrl, bySku[skuId].imageUrl);
    assert.equal(group.badge, bySku[skuId].badge);
    assert.equal(group.promoTag, bySku[skuId].promoTag);
    assert.equal(group.sortOrder, bySku[skuId].sortOrder);
  }

  const apple = findGroup(json, 'us-apple-gift');
  assert.equal(apple.title, '美区 Apple ID 礼品卡');
  assert.equal(apple.subtitle, '官方电子兑换码 · 多面额可选');
  assert.equal(apple.category, 'gift');
  assert.equal(apple.badge, '会员直供');
  assert.equal(apple.promoTag, '');
  assert.equal(apple.sortOrder, 60);
});

await test('管理端 GET /api/admin/products 与 POST /api/admin/products/list：7 商品 + 含下架 SKU 的 spuGroups（含 store-pro）', async () => {
  const env = makeEnv();
  for (const json of [await adminListGet(env), await adminListPost(env)]) {
    assert.equal(json.ok, true);
    assert.equal(json.total, 7);
    assert.equal(json.products.length, 7);
    assert.deepEqual(json.products.map((p) => p.skuId).sort(), ALL_SEED_SKUS.slice().sort());
    for (const p of json.products) {
      assertStandaloneProduct(p);
      assert.equal(typeof p.active, 'boolean');
    }
    assert.equal(json.spuGroups.length, 7);
    assert.deepEqual(
      json.spuGroups.map((g) => g.spuId),
      ['store-pro', ...SEED_SKU_ORDER]
    );
    for (const group of json.spuGroups) {
      assert.equal(group.defaultSkuId, group.spuId);
      assert.equal(group.hasMultipleSpecs, false);
      assert.equal(group.specCount, 1);
      assert.equal(group.activeSpecCount, 1);
      assert.equal(group.inactiveSpecCount, 0);
      assert.equal(group.groupMeta, null);
      assert.equal(group.hasCustomMeta, false);
      assert.equal(group.skus.length, 1);
      assert.equal(group.skus[0].active, true);
    }
    const pro = findGroup(json, 'store-pro');
    assert.ok(pro, '管理端 spuGroups 必须包含 store-pro 独立分组');
    assert.equal(pro.skus[0].skuId, 'store-pro');
    assertStandaloneProduct(pro.skus[0]);
  }
});

/* -------------------------------------------------------------------------- */
/* 3. 既有独立商品归组 + 新增多规格 SKU                                          */
/* -------------------------------------------------------------------------- */

section('3. us-apple-gift 归组 $10/$25/$50 多规格与 isDefaultSpec 原子唯一');

await test('既有独立商品 us-apple-gift 与新增 $25/$50 聚合为 1 个 SPU：排序、默认规格、聚合价与展示字段回退', async () => {
  const env = makeEnv();
  await setupGroupedAppleGift(env);

  const json = await catalog(env);
  assert.equal(json.products.length, 9, '7 个种子商品 + 2 个新增规格 = 9 个在售 SKU');
  assert.equal(json.spuGroups.length, 6, '归组后 us-apple-gift 聚合为 1 组，公开 spuGroups 仍为 6 组');
  assert.deepEqual(json.spuGroups.map((g) => g.spuId), SEED_SKU_ORDER);

  // 扁平 products 仍逐个返回 SKU，且各自携带正确的 SPU 字段
  const flat = Object.fromEntries(json.products.map((p) => [p.skuId, p]));
  assert.equal(flat['us-apple-gift'].spuId, 'us-apple-gift');
  assert.equal(flat['us-apple-gift'].specLabel, '$10');
  assert.equal(flat['us-apple-gift'].specSortOrder, 10);
  assert.equal(flat['us-apple-gift'].isDefaultSpec, true);
  assert.equal(flat['us-apple-gift-25'].spuId, 'us-apple-gift');
  assert.equal(flat['us-apple-gift-25'].specLabel, '$25');
  assert.equal(flat['us-apple-gift-25'].specSortOrder, 100);
  assert.equal(flat['us-apple-gift-25'].isDefaultSpec, false);
  assert.equal(flat['us-apple-gift-50'].spuId, 'us-apple-gift');
  assert.equal(flat['us-apple-gift-50'].specLabel, '$50');
  assert.equal(flat['us-apple-gift-50'].specSortOrder, 30);
  assert.equal(flat['us-apple-gift-50'].isDefaultSpec, false);

  const group = findGroup(json, 'us-apple-gift');
  assert.ok(group);
  assert.equal(group.hasMultipleSpecs, true);
  assert.equal(group.specCount, 3);
  assert.equal(group.defaultSkuId, 'us-apple-gift');
  assert.deepEqual(group.skus.map((s) => s.skuId), ['us-apple-gift', 'us-apple-gift-50', 'us-apple-gift-25']);
  assert.deepEqual(group.skus.map((s) => s.specSortOrder), [10, 30, 100]);
  assert.deepEqual(group.skus.map((s) => s.specLabel), ['$10', '$50', '$25']);
  assert.deepEqual(group.skus.map((s) => s.isDefaultSpec), [true, false, false]);
  assert.equal(group.minPriceCents, 2500);
  assert.equal(group.minMemberPriceCents, 2100);
  // 未设置 store_spu_groups 时展示字段回退到默认 SKU（锚点）
  assert.equal(group.title, '美区 Apple ID 礼品卡');
  assert.equal(group.subtitle, '官方电子兑换码 · 多面额可选');
  assert.equal(group.category, 'gift');
  assert.equal(group.badge, '会员直供');
  assert.equal(group.sortOrder, 60);

  // 管理端汇总：含 3 个 SKU 与 active/inactive 计数
  for (const adminJson of [await adminListGet(env), await adminListPost(env)]) {
    assert.equal(adminJson.products.length, 9);
    assert.equal(adminJson.spuGroups.length, 7);
    const adminGroup = findGroup(adminJson, 'us-apple-gift');
    assert.ok(adminGroup);
    assert.equal(adminGroup.specCount, 3);
    assert.equal(adminGroup.activeSpecCount, 3);
    assert.equal(adminGroup.inactiveSpecCount, 0);
    assert.equal(adminGroup.defaultSkuId, 'us-apple-gift');
    assert.equal(adminGroup.groupMeta, null);
    assert.equal(adminGroup.hasCustomMeta, false);
    assert.deepEqual(adminGroup.skus.map((s) => s.skuId), ['us-apple-gift', 'us-apple-gift-50', 'us-apple-gift-25']);
    assert.deepEqual(adminGroup.skus.map((s) => s.active), [true, true, true]);
  }
});

await test('isDefaultSpec 原子切换：PUT 与新建 SKU 均保证同 SPU 仅 1 个默认规格，公开 defaultSkuId 随之切换', async () => {
  const env = makeEnv();
  await setupGroupedAppleGift(env);

  // 1) PUT 将 $50 设为默认：原子清除锚点默认
  const set50 = await adminCall(
    env,
    '/api/admin/products/us-apple-gift-50',
    { isDefaultSpec: true },
    { method: 'PUT' }
  );
  assert.equal(set50.status, 200, set50.text);
  assert.equal(set50.json.product.isDefaultSpec, true);
  let defaults = env.STORE_DB.rows(
    'SELECT sku_id FROM store_sku_spu_map WHERE spu_id = ? AND is_default_spec = 1',
    'us-apple-gift'
  );
  assert.deepEqual(defaults.map((r) => r.sku_id), ['us-apple-gift-50']);
  assert.equal(findGroup(await catalog(env), 'us-apple-gift').defaultSkuId, 'us-apple-gift-50');
  const adminGroup1 = findGroup(await adminListGet(env), 'us-apple-gift');
  assert.equal(adminGroup1.defaultSkuId, 'us-apple-gift-50');

  // 2) PUT 将锚点设回默认：原子清除 $50 默认
  const setAnchor = await adminCall(
    env,
    '/api/admin/products/us-apple-gift',
    { isDefaultSpec: true },
    { method: 'PUT' }
  );
  assert.equal(setAnchor.status, 200, setAnchor.text);
  assert.equal(setAnchor.json.product.isDefaultSpec, true);
  defaults = env.STORE_DB.rows(
    'SELECT sku_id FROM store_sku_spu_map WHERE spu_id = ? AND is_default_spec = 1',
    'us-apple-gift'
  );
  assert.deepEqual(defaults.map((r) => r.sku_id), ['us-apple-gift']);
  assert.equal(findGroup(await catalog(env), 'us-apple-gift').defaultSkuId, 'us-apple-gift');

  // 3) 新建 SKU 时显式 isDefaultSpec=true：同样原子清除既有默认
  const created100 = await seedSubSku(env, {
    skuId: 'us-apple-gift-100',
    specLabel: '$100',
    priceCents: 10000,
    memberPriceCents: 9000,
    specSortOrder: 40,
    isDefaultSpec: true,
  });
  assert.equal(created100.isDefaultSpec, true);
  assert.equal(created100.spuId, 'us-apple-gift');
  defaults = env.STORE_DB.rows(
    'SELECT sku_id FROM store_sku_spu_map WHERE spu_id = ? AND is_default_spec = 1',
    'us-apple-gift'
  );
  assert.deepEqual(defaults.map((r) => r.sku_id), ['us-apple-gift-100']);
  const catalogAfterCreate = await catalog(env);
  const groupAfterCreate = findGroup(catalogAfterCreate, 'us-apple-gift');
  assert.equal(groupAfterCreate.specCount, 4);
  assert.equal(groupAfterCreate.defaultSkuId, 'us-apple-gift-100');
  assert.equal(groupAfterCreate.minPriceCents, 2500);
  assert.equal(groupAfterCreate.minMemberPriceCents, 2100);
});

/* -------------------------------------------------------------------------- */
/* 4. 下架默认规格回退、拒绝下单与全下架隐藏分组                                   */
/* -------------------------------------------------------------------------- */

section('4. 下架默认 SKU 回退、SKU_INACTIVE 拦截与全下架隐藏分组');

await test('下架默认规格：公开目录回退到下一在售默认/首项，下单与试算 400 SKU_INACTIVE；全部下架后分组隐藏', async () => {
  const env = makeEnv();
  await setupGroupedAppleGift(env);

  // 下架默认规格（锚点 us-apple-gift）
  const offAnchor = await adminCall(
    env,
    '/api/admin/products/us-apple-gift',
    { active: false },
    { method: 'PUT' }
  );
  assert.equal(offAnchor.status, 200, offAnchor.text);
  assert.equal(offAnchor.json.product.active, false);

  const cat1 = await catalog(env);
  assert.equal(cat1.products.length, 8, '下架锚点后公开商品 8 个');
  assert.equal(cat1.products.some((p) => p.skuId === 'us-apple-gift'), false);
  const group1 = findGroup(cat1, 'us-apple-gift');
  assert.ok(group1);
  assert.equal(group1.specCount, 2);
  assert.equal(group1.hasMultipleSpecs, true);
  assert.deepEqual(group1.skus.map((s) => s.skuId), ['us-apple-gift-50', 'us-apple-gift-25']);
  assert.equal(group1.defaultSkuId, 'us-apple-gift-50', '默认规格下架后应回退到排序最前的在售规格');
  assert.equal(group1.minPriceCents, 2500);
  assert.equal(group1.minMemberPriceCents, 2100);

  // 管理端仍能看到下架 SKU 与计数；配置的默认仍指向锚点
  const adminJson1 = await adminListGet(env);
  assert.equal(adminJson1.products.length, 9);
  const adminGroup1 = findGroup(adminJson1, 'us-apple-gift');
  assert.equal(adminGroup1.specCount, 3);
  assert.equal(adminGroup1.activeSpecCount, 2);
  assert.equal(adminGroup1.inactiveSpecCount, 1);
  assert.equal(adminGroup1.defaultSkuId, 'us-apple-gift');
  const anchorView = adminGroup1.skus.find((s) => s.skuId === 'us-apple-gift');
  assert.equal(anchorView.active, false);
  assert.equal(anchorView.isDefaultSpec, true);

  // 下架 SKU 下单 / 会员试算均 400 SKU_INACTIVE
  const orderInactive = await call(env, 'POST', '/api/orders/create', {
    body: {
      skuId: 'us-apple-gift',
      contact: 'inactive-buyer@example.com',
      queryPassword: 'Ab12',
    },
  });
  expectLegacyError(orderInactive, 400, 'SKU_INACTIVE', '下架 SKU 下单');

  const checkInactive = await memberCheck(env, {
    contact: 'inactive-buyer@example.com',
    queryPassword: 'Ab12',
    skuId: 'us-apple-gift',
  });
  expectLegacyError(checkInactive, 400, 'SKU_INACTIVE', '下架 SKU member-check');

  // 优惠券试算：下架 SKU 返回 valid:false（200）
  const previewInactive = await call(env, 'POST', '/api/store/coupon/preview', {
    body: { code: 'ANYCODE1', skuId: 'us-apple-gift' },
    origin: ALLOWED_ORIGIN,
  });
  assert.equal(previewInactive.status, 200, previewInactive.text);
  assert.equal(previewInactive.json.valid, false);
  assert.equal(previewInactive.json.error, '商品不存在或已下架');

  // 下架其余两个规格 → 公开目录与 spuGroups 彻底隐藏该分组
  for (const skuId of ['us-apple-gift-50', 'us-apple-gift-25']) {
    const off = await adminCall(env, `/api/admin/products/${skuId}`, { active: false }, { method: 'PUT' });
    assert.equal(off.status, 200, off.text);
    assert.equal(off.json.product.active, false);
  }
  const cat2 = await catalog(env);
  assert.equal(cat2.products.length, 6, '7 个种子商品中 us-apple-gift 全部下架后剩 6 个在售');
  assert.equal(cat2.products.some((p) => p.spuId === 'us-apple-gift'), false);
  assert.equal(cat2.spuGroups.length, 5);
  assert.equal(findGroup(cat2, 'us-apple-gift'), null, '全部 SKU 下架后公开 spuGroups 必须隐藏该分组');

  const adminJson2 = await adminListGet(env);
  assert.equal(adminJson2.products.length, 9);
  const adminGroup2 = findGroup(adminJson2, 'us-apple-gift');
  assert.ok(adminGroup2, '管理端仍需保留全下架 SPU 分组汇总');
  assert.equal(adminGroup2.specCount, 3);
  assert.equal(adminGroup2.activeSpecCount, 0);
  assert.equal(adminGroup2.inactiveSpecCount, 3);
  assert.equal(adminGroup2.defaultSkuId, 'us-apple-gift');
  assert.deepEqual(adminGroup2.skus.map((s) => s.active), [false, false, false]);

  // 重新上架非默认规格 $25 → 分组恢复展示，defaultSkuId 回退为该在售规格
  const on25 = await adminCall(
    env,
    '/api/admin/products/us-apple-gift-25',
    { active: true },
    { method: 'PUT' }
  );
  assert.equal(on25.status, 200, on25.text);
  const cat3 = await catalog(env);
  assert.equal(cat3.products.length, 7);
  const group3 = findGroup(cat3, 'us-apple-gift');
  assert.ok(group3);
  assert.equal(group3.specCount, 1);
  assert.equal(group3.hasMultipleSpecs, false);
  assert.equal(group3.defaultSkuId, 'us-apple-gift-25');
  assert.deepEqual(group3.skus.map((s) => s.skuId), ['us-apple-gift-25']);

  const adminGroup3 = findGroup(await adminListGet(env), 'us-apple-gift');
  assert.equal(adminGroup3.activeSpecCount, 1);
  assert.equal(adminGroup3.inactiveSpecCount, 2);
});

/* -------------------------------------------------------------------------- */
/* 5. 编辑 store_spu_groups 公共展示字段                                         */
/* -------------------------------------------------------------------------- */

section('5. store_spu_groups 公共展示字段编辑（PUT / POST update）');

await test('PUT /api/admin/spus/:spuId 与 POST /api/admin/spus/update：展示字段覆盖/回退正确，不改动子 SKU 价格/库存/上下架', async () => {
  const env = makeEnv();
  await setupGroupedAppleGift(env);

  const snapshotSql =
    'SELECT sku_id, name, price_cents, member_price_cents, original_price_cents, checkout_mode, fulfillment_kind, active, sort_order, stock_threshold FROM store_products ORDER BY sku_id ASC';
  const snapshotBefore = env.STORE_DB.rows(snapshotSql);

  // 1) PUT /api/admin/spus/us-apple-gift 写入完整公共展示字段
  const putRes = await adminCall(
    env,
    '/api/admin/spus/us-apple-gift',
    {
      title: '美区 Apple 礼品卡',
      subtitle: '多面额任选',
      description: 'SPU 公共描述',
      category: 'gift-card',
      imageUrl: '/api/store/media/spu-apple',
      badge: '热门',
      promoTag: '限时立减',
      sortOrder: 5,
    },
    { method: 'PUT' }
  );
  assert.equal(putRes.status, 200, putRes.text);
  assert.equal(putRes.json.ok, true);
  assert.equal(putRes.json.spuId, 'us-apple-gift');
  assert.equal(putRes.json.groupMeta.title, '美区 Apple 礼品卡');
  assert.equal(putRes.json.groupMeta.subtitle, '多面额任选');
  assert.equal(putRes.json.groupMeta.description, 'SPU 公共描述');
  assert.equal(putRes.json.groupMeta.category, 'gift-card');
  assert.equal(putRes.json.groupMeta.imageUrl, '/api/store/media/spu-apple');
  assert.equal(putRes.json.groupMeta.badge, '热门');
  assert.equal(putRes.json.groupMeta.promoTag, '限时立减');
  assert.equal(putRes.json.groupMeta.sortOrder, 5);
  assert.equal(putRes.json.spuGroup.spuId, 'us-apple-gift');
  assert.equal(putRes.json.spuGroup.title, '美区 Apple 礼品卡');
  assert.equal(putRes.json.spuGroup.specCount, 3);
  assert.equal(putRes.json.spuGroup.hasCustomMeta, true);

  // 数据库：store_spu_groups 已落库；子 SKU 行完全未动
  const metaRow = env.STORE_DB.row('SELECT * FROM store_spu_groups WHERE spu_id = ?', 'us-apple-gift');
  assert.equal(metaRow.title, '美区 Apple 礼品卡');
  assert.equal(metaRow.subtitle, '多面额任选');
  assert.equal(metaRow.description, 'SPU 公共描述');
  assert.equal(metaRow.category, 'gift-card');
  assert.equal(metaRow.image_url, '/api/store/media/spu-apple');
  assert.equal(metaRow.badge, '热门');
  assert.equal(metaRow.promo_tag, '限时立减');
  assert.equal(metaRow.sort_order, 5);
  assert.deepEqual(env.STORE_DB.rows(snapshotSql), snapshotBefore, '编辑 SPU 公共字段不得改动子 SKU 行');

  // 公开目录：分组展示字段覆盖默认 SKU，排序按 meta sortOrder=5 置顶
  const cat1 = await catalog(env);
  assert.deepEqual(cat1.spuGroups.map((g) => g.spuId), [
    'us-apple-gift',
    'chatgpt-plus',
    'claude-pro',
    'cursor-pro',
    'cloud-api',
    'hk-apple-gift',
  ]);
  const group1 = findGroup(cat1, 'us-apple-gift');
  assert.equal(group1.title, '美区 Apple 礼品卡');
  assert.equal(group1.subtitle, '多面额任选');
  assert.equal(group1.description, 'SPU 公共描述');
  assert.equal(group1.category, 'gift-card');
  assert.equal(group1.imageUrl, '/api/store/media/spu-apple');
  assert.equal(group1.badge, '热门');
  assert.equal(group1.promoTag, '限时立减');
  assert.equal(group1.sortOrder, 5);
  assert.deepEqual(group1.skus.map((s) => s.skuId), ['us-apple-gift', 'us-apple-gift-50', 'us-apple-gift-25']);
  assert.equal(group1.minPriceCents, 2500);
  assert.equal(group1.minMemberPriceCents, 2100);

  // 管理端汇总：groupMeta 与 hasCustomMeta
  const adminGroup1 = findGroup(await adminListGet(env), 'us-apple-gift');
  assert.equal(adminGroup1.hasCustomMeta, true);
  assert.equal(adminGroup1.groupMeta.title, '美区 Apple 礼品卡');
  assert.equal(adminGroup1.groupMeta.imageUrl, '/api/store/media/spu-apple');

  // 2) POST /api/admin/spus/update 兼容别名 + snake_case 部分更新；空 subtitle 回退默认 SKU
  const updRes = await adminCall(env, '/api/admin/spus/update', {
    spuId: 'us-apple-gift',
    title: '美区 Apple 礼品卡（新）',
    subtitle: '',
    promo_tag: '新促销',
    sort_order: 65,
  });
  assert.equal(updRes.status, 200, updRes.text);
  assert.equal(updRes.json.groupMeta.title, '美区 Apple 礼品卡（新）');
  assert.equal(updRes.json.groupMeta.subtitle, '');
  assert.equal(updRes.json.groupMeta.promoTag, '新促销');
  assert.equal(updRes.json.groupMeta.sortOrder, 65);
  // 未传字段保留上一次保存值
  assert.equal(updRes.json.groupMeta.description, 'SPU 公共描述');
  assert.equal(updRes.json.groupMeta.category, 'gift-card');
  assert.equal(updRes.json.groupMeta.imageUrl, '/api/store/media/spu-apple');
  assert.equal(updRes.json.groupMeta.badge, '热门');

  const cat2 = await catalog(env);
  assert.deepEqual(cat2.spuGroups.map((g) => g.spuId), SEED_SKU_ORDER);
  const group2 = findGroup(cat2, 'us-apple-gift');
  assert.equal(group2.title, '美区 Apple 礼品卡（新）');
  assert.equal(group2.subtitle, '官方电子兑换码 · 多面额可选', '空 meta subtitle 应回退到默认 SKU');
  assert.equal(group2.promoTag, '新促销');
  assert.equal(group2.sortOrder, 65);
  assert.equal(group2.description, 'SPU 公共描述');
  assert.equal(group2.category, 'gift-card');
  assert.equal(group2.imageUrl, '/api/store/media/spu-apple');
  assert.equal(group2.badge, '热门');

  // 再次确认子 SKU 行未被触碰
  assert.deepEqual(env.STORE_DB.rows(snapshotSql), snapshotBefore);
});

/* -------------------------------------------------------------------------- */
/* 6. 子 SKU 结账全链路兼容                                                     */
/* -------------------------------------------------------------------------- */

section('6. 子 SKU 结账全链路（member-check / 优惠券 / 加购年卡 / 库存自动发码 / 3·18 限额）');

await test('子 SKU 全链路：member-check、优惠券试算、顺手加购年卡在线支付、库存自动发码、3 单月限额回退与 409 防跳变', async () => {
  const env = makeEnv();
  await seedSubSku(env, {
    skuId: 'us-apple-gift-25',
    specLabel: '$25',
    priceCents: 2500,
    memberPriceCents: 2000,
    specSortOrder: 20,
    checkoutMode: 'online',
  });
  await importStock(env, 'us-apple-gift-25', [
    'APPLE-25-1',
    'APPLE-25-2',
    'APPLE-25-3',
    'APPLE-25-4',
    'APPLE-25-5',
    'APPLE-25-6',
  ]);
  const coupon = await adminCall(env, '/api/admin/coupons/upsert', {
    code: 'SAVE3',
    title: '立减 3 元',
    discountType: 'fixed_cents',
    discountValue: 300,
    maxUses: 10,
  });
  assert.equal(coupon.status, 200, coupon.text);

  // 1) 非会员 member-check：子 SKU 常规价/会员价正确
  const check0 = await memberCheck(env, {
    contact: 'sub-buyer@example.com',
    queryPassword: 'Sub1',
    skuId: 'us-apple-gift-25',
  });
  assert.equal(check0.status, 200, check0.text);
  assert.equal(check0.json.recognized, false);
  assert.equal(check0.json.isMember, false);
  assert.equal(check0.json.pricingTier, 'non_member');
  assert.equal(check0.json.unitPriceCents, 2500);
  assert.equal(check0.json.memberPriceCents, 2000);
  assert.equal(check0.json.finalTotalCents, 2500);

  // 2) 优惠券试算：子 SKU 命中固定立减 300
  const preview = await call(env, 'POST', '/api/store/coupon/preview', {
    body: { code: 'SAVE3', skuId: 'us-apple-gift-25' },
    origin: ALLOWED_ORIGIN,
  });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.json.valid, true);
  assert.equal(preview.json.code, 'SAVE3');
  assert.equal(preview.json.subtotalCents, 2500);
  assert.equal(preview.json.discountCents, 300);
  assert.equal(preview.json.finalCents, 2200);
  assert.equal(preview.json.isMember, false);

  // 3) 非会员顺手加购年度会员试算：商品会员价 2000 - 券 300 + 年卡 9900 = 11600
  const bundlePreview = await memberCheck(env, {
    contact: 'sub-buyer@example.com',
    queryPassword: 'Sub1',
    skuId: 'us-apple-gift-25',
    couponCode: 'SAVE3',
    includeMembership: true,
  });
  assert.equal(bundlePreview.status, 200, bundlePreview.text);
  assert.equal(bundlePreview.json.isMember, false);
  assert.equal(bundlePreview.json.bundleMembershipIncluded, true);
  assert.equal(bundlePreview.json.pricingTier, 'member');
  assert.equal(bundlePreview.json.unitPriceCents, 2000);
  assert.equal(bundlePreview.json.memberPriceCents, 2000);
  assert.equal(bundlePreview.json.membershipPriceCents, 9900);
  assert.equal(bundlePreview.json.subtotalCents, 11900);
  assert.equal(bundlePreview.json.discountCents, 300);
  assert.equal(bundlePreview.json.finalTotalCents, 11600);

  // 4) 创建在线组合单并支付：自动开卡 + 计首单 + 子 SKU 库存自动发码
  const bundle = await createAndPayOnline(env, {
    skuId: 'us-apple-gift-25',
    quantity: 1,
    contact: 'sub-buyer@example.com',
    queryPassword: 'Sub1',
    couponCode: 'SAVE3',
    includeMembership: true,
    expectedTotalCents: 11600,
  });
  assert.equal(bundle.created.amountCents, 11600);
  assert.equal(bundle.created.pricingTier, 'member');
  assert.equal(bundle.created.bundleMembershipIncluded, true);
  assert.equal(bundle.created.membershipPriceCents, 9900);
  assert.equal(bundle.created.quota.monthlyUsed, 1);
  assert.equal(bundle.created.quota.monthlyRemaining, 2);
  assert.equal(bundle.created.quota.annualUsed, 1);
  assert.equal(bundle.created.quota.annualRemaining, 17);
  assert.equal(bundle.paid.status, 'PAID');

  const bundleOrderId = bundle.created.orderNo;
  const bundleOrderRow = env.STORE_DB.row('SELECT * FROM store_orders WHERE order_id = ?', bundleOrderId);
  assert.equal(bundleOrderRow.sku_id, 'us-apple-gift-25');
  assert.equal(bundleOrderRow.status, 'PAID');
  assert.equal(bundleOrderRow.amount_cents, 11600);
  assert.equal(bundleOrderRow.fulfillment_status, 'PENDING_FULFILLMENT');
  assert.equal(bundleOrderRow.fulfillment_kind, 'membership_annual');
  assert.equal(
    bundleOrderRow.voucher_code,
    `SPRO-${bundleOrderId}`,
    '组合单先记会员凭证，商品部分保持待履约'
  );
  const bundleMetaRow = env.STORE_DB.row('SELECT * FROM store_order_meta WHERE order_id = ?', bundleOrderId);
  assert.equal(bundleMetaRow.fulfillment_kind, 'bundle_pro_plus_sku');
  assert.equal(bundleMetaRow.bundle_target_sku, 'us-apple-gift-25');
  assert.equal(bundleMetaRow.subtotal_cents, 11900);
  assert.equal(bundleMetaRow.discount_cents, 300);
  assert.equal(bundleMetaRow.coupon_code, 'SAVE3');
  // 组合单不提前扣减子 SKU 卡密库存
  const stockRow1Before = env.STORE_DB.row(
    'SELECT * FROM store_stock_codes WHERE sku_id = ? AND code = ?',
    'us-apple-gift-25',
    'APPLE-25-1'
  );
  assert.equal(stockRow1Before.status, 'AVAILABLE');
  assert.equal(stockRow1Before.order_id, null);
  const memberRow = env.STORE_DB.row('SELECT * FROM store_memberships WHERE order_id = ?', bundleOrderId);
  assert.ok(memberRow, '支付成功后必须自动开通年度会员');
  assert.equal(memberRow.active, 1);
  const pricingRow = env.STORE_DB.row(
    'SELECT * FROM store_order_member_pricing WHERE order_id = ?',
    bundleOrderId
  );
  assert.equal(pricingRow.member_pricing_applied, 1);
  assert.equal(pricingRow.bundle_membership_included, 1);
  assert.equal(env.STORE_DB.row("SELECT used_count FROM store_coupons WHERE code = 'SAVE3'").used_count, 1);

  // 5) 已自动成为有效会员，额度 1/3、1/18
  const checkAfter = await memberCheck(env, {
    contact: 'sub-buyer@example.com',
    queryPassword: 'Sub1',
    skuId: 'us-apple-gift-25',
  });
  assert.equal(checkAfter.status, 200, checkAfter.text);
  assert.equal(checkAfter.json.isMember, true);
  assert.equal(checkAfter.json.membershipStatus, 'active');
  assert.equal(checkAfter.json.pricingTier, 'member');
  assert.equal(checkAfter.json.unitPriceCents, 2000);
  assert.equal(checkAfter.json.quota.monthlyUsed, 1);
  assert.equal(checkAfter.json.quota.monthlyRemaining, 2);
  assert.equal(checkAfter.json.quota.annualUsed, 1);
  assert.equal(checkAfter.json.quota.annualRemaining, 17);
  assert.equal(checkAfter.json.quotaEligible, true);

  // 6) 会员第 2、3 单（子 SKU 会员价 2000，库存依次自动发码）
  const o2 = await createAndPayOnline(env, {
    skuId: 'us-apple-gift-25',
    contact: 'sub-buyer@example.com',
    queryPassword: 'Sub1',
  });
  assert.equal(o2.created.amountCents, 2000);
  assert.equal(o2.created.pricingTier, 'member');
  assert.equal(o2.created.quota.monthlyUsed, 2);
  assert.equal(o2.created.quota.annualUsed, 2);
  assert.equal(
    env.STORE_DB.row('SELECT voucher_code FROM store_orders WHERE order_id = ?', o2.created.orderNo).voucher_code,
    'APPLE-25-1',
    '支付后应自动从子 SKU 库存池分配卡密'
  );
  const stockRow1 = env.STORE_DB.row(
    'SELECT * FROM store_stock_codes WHERE sku_id = ? AND code = ?',
    'us-apple-gift-25',
    'APPLE-25-1'
  );
  assert.equal(stockRow1.status, 'ALLOCATED');
  assert.equal(stockRow1.order_id, o2.created.orderNo);
  assert.equal(stockRow1.purpose, 'voucher');

  const o3 = await createAndPayOnline(env, {
    skuId: 'us-apple-gift-25',
    contact: 'sub-buyer@example.com',
    queryPassword: 'Sub1',
  });
  assert.equal(o3.created.amountCents, 2000);
  assert.equal(o3.created.pricingTier, 'member');
  assert.equal(o3.created.quota.monthlyUsed, 3);
  assert.equal(o3.created.quota.monthlyRemaining, 0);
  assert.equal(o3.created.quota.annualUsed, 3);
  assert.equal(o3.created.quota.eligible, false);
  assert.equal(o3.created.quota.exceededType, 'monthly');
  assert.equal(
    env.STORE_DB.row('SELECT voucher_code FROM store_orders WHERE order_id = ?', o3.created.orderNo).voucher_code,
    'APPLE-25-2'
  );

  // 7) 月超限后 member-check 回退非会员价 2500
  const checkLimit = await memberCheck(env, {
    contact: 'sub-buyer@example.com',
    queryPassword: 'Sub1',
    skuId: 'us-apple-gift-25',
  });
  assert.equal(checkLimit.status, 200, checkLimit.text);
  assert.equal(checkLimit.json.isMember, true);
  assert.equal(checkLimit.json.quotaEligible, false);
  assert.equal(checkLimit.json.quotaFallbackReason, 'monthly_limit');
  assert.equal(checkLimit.json.pricingTier, 'non_member');
  assert.equal(checkLimit.json.unitPriceCents, 2500);
  assert.equal(checkLimit.json.finalTotalCents, 2500);

  // 8) 价格防跳变 409：前端仍按会员价+券 1700 提交第 4 单 → 拒绝且不落库、不耗券
  const orderCountBefore = env.STORE_DB.rows('SELECT order_id FROM store_orders').length;
  const jump409 = await call(env, 'POST', '/api/orders/create', {
    body: {
      skuId: 'us-apple-gift-25',
      contact: 'sub-buyer@example.com',
      queryPassword: 'Sub1',
      couponCode: 'SAVE3',
      expectedTotalCents: 1700,
    },
  });
  assert.equal(jump409.status, 409, jump409.text);
  assert.equal(jump409.json.code, 'EXPECTED_AMOUNT_MISMATCH');
  assert.equal(jump409.json.expectedTotalCents, 1700);
  assert.equal(jump409.json.actualTotalCents, 2200, '非会员价 2500 - 券 300 = 2200');
  assert.equal(jump409.json.pricingTier, 'non_member');
  assert.equal(jump409.json.quotaFallbackReason, 'monthly_limit');
  assert.equal(jump409.json.quota.monthlyUsed, 3);
  assert.equal(env.STORE_DB.rows('SELECT order_id FROM store_orders').length, orderCountBefore);
  assert.equal(env.STORE_DB.row("SELECT used_count FROM store_coupons WHERE code = 'SAVE3'").used_count, 1);

  // 9) 按最新非会员价提交第 4 单 → 自动按非会员价成交且不占额度，库存继续自动发码
  const o4 = await createAndPayOnline(env, {
    skuId: 'us-apple-gift-25',
    contact: 'sub-buyer@example.com',
    queryPassword: 'Sub1',
    couponCode: 'SAVE3',
  });
  assert.equal(o4.created.amountCents, 2200);
  assert.equal(o4.created.pricingTier, 'non_member');
  assert.equal(o4.created.quotaFallbackReason, 'monthly_limit');
  assert.equal(o4.created.quota.monthlyUsed, 3);
  assert.equal(o4.created.quota.annualUsed, 3);
  assert.equal(
    env.STORE_DB.row('SELECT voucher_code FROM store_orders WHERE order_id = ?', o4.created.orderNo).voucher_code,
    'APPLE-25-3'
  );
  const o4PricingRow = env.STORE_DB.row(
    'SELECT * FROM store_order_member_pricing WHERE order_id = ?',
    o4.created.orderNo
  );
  assert.equal(o4PricingRow.member_pricing_applied, 0);
  assert.equal(o4PricingRow.quota_fallback_reason, 'monthly_limit');
  assert.equal(env.STORE_DB.row("SELECT used_count FROM store_coupons WHERE code = 'SAVE3'").used_count, 2);
});

await test('子 SKU 年度限额（annual_limit）：上限 3 时第 3 单后回退非会员价，member-check 与下单一致', async () => {
  const env = makeEnv();
  const settings = await adminCall(env, '/api/admin/settings/update', {
    memberMonthlyOrderLimit: 5,
    memberAnnualOrderLimit: 3,
  });
  assert.equal(settings.status, 200, settings.text);
  await seedSubSku(env, {
    skuId: 'us-apple-gift-25',
    specLabel: '$25',
    priceCents: 2500,
    memberPriceCents: 2000,
    specSortOrder: 20,
    checkoutMode: 'online',
  });
  await importStock(env, 'us-apple-gift-25', ['APPLE-A1', 'APPLE-A2', 'APPLE-A3', 'APPLE-A4', 'APPLE-A5']);

  // 开通年度会员
  await createAndPayOnline(env, {
    skuId: 'store-pro',
    contact: 'annual-sub@example.com',
    queryPassword: 'An12',
  });

  for (let i = 1; i <= 3; i += 1) {
    const order = await createAndPayOnline(env, {
      skuId: 'us-apple-gift-25',
      contact: 'annual-sub@example.com',
      queryPassword: 'An12',
    });
    assert.equal(order.created.amountCents, 2000, `第 ${i} 单仍享会员价`);
    assert.equal(order.created.pricingTier, 'member');
    assert.equal(order.created.quota.monthlyUsed, i);
    assert.equal(order.created.quota.monthlyLimit, 5);
    assert.equal(order.created.quota.annualUsed, i);
    assert.equal(order.created.quota.annualLimit, 3);
    if (i === 3) {
      assert.equal(order.created.quota.eligible, false);
      assert.equal(order.created.quota.exceededType, 'annual');
      assert.equal(order.created.quota.monthlyRemaining, 2);
      assert.equal(order.created.quota.annualRemaining, 0);
    }
  }

  const checkAnnual = await memberCheck(env, {
    contact: 'annual-sub@example.com',
    queryPassword: 'An12',
    skuId: 'us-apple-gift-25',
  });
  assert.equal(checkAnnual.status, 200, checkAnnual.text);
  assert.equal(checkAnnual.json.isMember, true);
  assert.equal(checkAnnual.json.quotaEligible, false);
  assert.equal(checkAnnual.json.quotaFallbackReason, 'annual_limit');
  assert.equal(checkAnnual.json.pricingTier, 'non_member');
  assert.equal(checkAnnual.json.unitPriceCents, 2500);
  assert.equal(checkAnnual.json.finalTotalCents, 2500);
  assert.equal(checkAnnual.json.quota.monthlyRemaining, 2);
  assert.equal(checkAnnual.json.quota.annualRemaining, 0);

  const jump409 = await call(env, 'POST', '/api/orders/create', {
    body: {
      skuId: 'us-apple-gift-25',
      contact: 'annual-sub@example.com',
      queryPassword: 'An12',
      expectedTotalCents: 2000,
    },
  });
  assert.equal(jump409.status, 409, jump409.text);
  assert.equal(jump409.json.code, 'EXPECTED_AMOUNT_MISMATCH');
  assert.equal(jump409.json.actualTotalCents, 2500);
  assert.equal(jump409.json.quotaFallbackReason, 'annual_limit');

  const o4 = await createAndPayOnline(env, {
    skuId: 'us-apple-gift-25',
    contact: 'annual-sub@example.com',
    queryPassword: 'An12',
  });
  assert.equal(o4.created.amountCents, 2500);
  assert.equal(o4.created.pricingTier, 'non_member');
  assert.equal(o4.created.quotaFallbackReason, 'annual_limit');
  assert.equal(o4.created.quota.monthlyUsed, 3);
  assert.equal(o4.created.quota.annualUsed, 3);
});

/* -------------------------------------------------------------------------- */
/* 7. store-pro 隔离、参数校验、恢复独立单规格与兼容 upsert                        */
/* -------------------------------------------------------------------------- */

section('7. store-pro 隔离、参数校验 400/409/404、恢复独立单规格与兼容 upsert');

await test('store-pro 禁止混入多规格 SPU（读写两侧均强制独立单规格）', async () => {
  const env = makeEnv();

  expectLegacyError(
    await adminCall(env, '/api/admin/products/upsert', {
      skuId: 'new-x',
      name: '新商品 X',
      priceCents: 100,
      spuId: 'store-pro',
      specLabel: 'X',
    }),
    400,
    'STORE_PRO_SPU_FORBIDDEN'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/products/store-pro', { spuId: 'us-apple-gift' }, { method: 'PUT' }),
    400,
    'STORE_PRO_SPU_FORBIDDEN'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/products/store-pro', { specLabel: '年卡' }, { method: 'PUT' }),
    400,
    'STORE_PRO_SPU_FORBIDDEN'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/products/store-pro', { isDefaultSpec: false }, { method: 'PUT' }),
    400,
    'INVALID_IS_DEFAULT_SPEC'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/store-pro/skus', {
      skuId: 'store-pro-2',
      specLabel: '年卡',
      priceCents: 9900,
    }),
    400,
    'STORE_PRO_SPU_FORBIDDEN'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/store-pro', { title: '改名' }, { method: 'PUT' }),
    400,
    'STORE_PRO_SPU_FORBIDDEN'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/update', { spuId: 'store-pro', title: '改名' }),
    400,
    'STORE_PRO_SPU_FORBIDDEN'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/products/upsert', {
      skuId: 'store-pro',
      spuId: 'us-apple-gift',
    }),
    400,
    'STORE_PRO_SPU_FORBIDDEN'
  );

  // 数据库无 store-pro 映射行；目录中仍为独立单规格
  assert.equal(env.STORE_DB.row("SELECT * FROM store_sku_spu_map WHERE sku_id = 'store-pro'"), null);
  assert.equal(env.STORE_DB.row("SELECT * FROM store_sku_spu_map WHERE spu_id = 'store-pro'"), null);
  const cat = await catalog(env);
  const pro = cat.products.find((p) => p.skuId === 'store-pro');
  assert.ok(pro);
  assertStandaloneProduct(pro);
  assert.equal(findGroup(cat, 'store-pro'), null);
});

await test('SPU 字段与接口校验：400/404/409 错误码、恢复独立单规格与兼容 /api/admin/products/upsert 归组', async () => {
  const env = makeEnv();

  // ---- 商品 upsert 侧 SPU 字段校验 ----
  const baseCreate = {
    skuId: 'us-apple-gift-25',
    name: '美区 Apple ID 礼品卡 $25',
    priceCents: 2500,
    spuId: 'us-apple-gift',
    specLabel: '$25',
  };
  for (const badSpuId of ['-bad', 'bad spu', 'a'.repeat(65), 123]) {
    expectLegacyError(
      await adminCall(env, '/api/admin/products/upsert', { ...baseCreate, spuId: badSpuId }),
      400,
      'INVALID_SPU_ID',
      `spuId=${String(badSpuId)}`
    );
  }
  expectLegacyError(
    await adminCall(env, '/api/admin/products/upsert', { ...baseCreate, specLabel: 'x'.repeat(33) }),
    400,
    'INVALID_SPEC_LABEL'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/products/upsert', { ...baseCreate, specLabel: 123 }),
    400,
    'INVALID_SPEC_LABEL'
  );
  for (const badSort of [-1, 100000, 1.5, '10']) {
    expectLegacyError(
      await adminCall(env, '/api/admin/products/upsert', { ...baseCreate, specSortOrder: badSort }),
      400,
      'INVALID_SPEC_SORT_ORDER',
      `specSortOrder=${String(badSort)}`
    );
  }
  expectLegacyError(
    await adminCall(env, '/api/admin/products/upsert', { ...baseCreate, isDefaultSpec: 'yes' }),
    400,
    'INVALID_IS_DEFAULT_SPEC'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/products/upsert', { ...baseCreate, isDefaultSpec: 2 }),
    400,
    'INVALID_IS_DEFAULT_SPEC'
  );

  // ---- 兼容 POST /api/admin/products/upsert 携带 SPU 字段归组 ----
  const legacyGrouped = await adminCall(env, '/api/admin/products/upsert', {
    skuId: 'chatgpt-plus-team',
    name: 'ChatGPT Plus 团队版',
    spuId: 'chatgpt-plus',
    specLabel: '团队版',
    priceCents: 30000,
    memberPriceCents: 26000,
    checkoutMode: 'online',
    sortOrder: 21,
  });
  assert.equal(legacyGrouped.status, 200, legacyGrouped.text);
  assert.equal(legacyGrouped.json.product.spuId, 'chatgpt-plus');
  assert.equal(legacyGrouped.json.product.specLabel, '团队版');
  assert.equal(legacyGrouped.json.product.isDefaultSpec, false);
  const gptGroup = findGroup(await catalog(env), 'chatgpt-plus');
  assert.equal(gptGroup.specCount, 2);
  assert.equal(gptGroup.defaultSkuId, 'chatgpt-plus');
  assert.equal(gptGroup.hasMultipleSpecs, true);
  assert.equal(gptGroup.minPriceCents, 16800);
  assert.equal(gptGroup.minMemberPriceCents, 13800);

  // ---- SPU 公共字段更新校验 ----
  expectLegacyError(await adminCall(env, '/api/admin/spus/update', {}), 400, 'INVALID_SPU_ID');
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/update', { spuId: 'bad spu', title: 'x' }),
    400,
    'INVALID_SPU_ID'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/update', { spuId: 'us-apple-gift', imageUrl: 'javascript:alert(1)' }),
    400,
    'INVALID_IMAGE_URL'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/update', { spuId: 'us-apple-gift', sortOrder: 1.5 }),
    400,
    'INVALID_SORT_ORDER'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/update', { spuId: 'us-apple-gift', title: 123 }),
    400,
    'INVALID_TITLE'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/no-such-spu', { title: 'x' }, { method: 'PUT' }),
    404,
    'SPU_NOT_FOUND'
  );

  // ---- 新建规格 SKU 校验 ----
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/us-apple-gift/skus', {}),
    400,
    'MISSING_SKU'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/us-apple-gift/skus', {
      skuId: 'Bad_ID',
      specLabel: '$25',
      priceCents: 2500,
    }),
    400,
    'INVALID_SKU_ID'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/us-apple-gift/skus', {
      skuId: 'store-pro',
      specLabel: '$25',
      priceCents: 2500,
    }),
    400,
    'STORE_PRO_SPU_FORBIDDEN'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/us-apple-gift/skus', { skuId: 'us-apple-gift-25' }),
    400,
    'MISSING_SPEC_LABEL'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/us-apple-gift/skus', {
      skuId: 'us-apple-gift-25',
      specLabel: '   ',
      priceCents: 2500,
    }),
    400,
    'MISSING_SPEC_LABEL'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/us-apple-gift/skus', {
      skuId: 'us-apple-gift-25',
      specLabel: 'x'.repeat(33),
      priceCents: 2500,
    }),
    400,
    'INVALID_SPEC_LABEL'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/us-apple-gift/skus', {
      skuId: 'us-apple-gift-25',
      specLabel: '$25',
    }),
    400,
    'INVALID_PRICE'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/us-apple-gift/skus', {
      skuId: 'us-apple-gift-25',
      specLabel: '$25',
      priceCents: 2500,
      specSortOrder: -1,
    }),
    400,
    'INVALID_SPEC_SORT_ORDER'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/us-apple-gift/skus', {
      skuId: 'us-apple-gift-25',
      specLabel: '$25',
      priceCents: 2500,
      status: 'bogus',
    }),
    400,
    'INVALID_STATUS'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/us-apple-gift/skus', {
      skuId: 'us-apple-gift-25',
      specLabel: '$25',
      priceCents: 2500,
      isDefaultSpec: 'yes',
    }),
    400,
    'INVALID_IS_DEFAULT_SPEC'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/no-such-spu/skus', {
      skuId: 'no-such-sku',
      specLabel: 'X',
      priceCents: 100,
    }),
    404,
    'SPU_NOT_FOUND'
  );

  // 合法创建（specLabel 前后空白被裁剪、显式 name 生效）
  const created = await adminCall(env, '/api/admin/spus/us-apple-gift/skus', {
    skuId: 'us-apple-gift-25',
    name: '自定义 $25 规格',
    specLabel: '  $25  ',
    priceCents: 2500,
    memberPriceCents: 2100,
    checkoutMode: 'online',
  });
  assert.equal(created.status, 200, created.text);
  assert.equal(created.json.product.specLabel, '$25');
  assert.equal(created.json.product.name, '自定义 $25 规格');
  assert.equal(created.json.product.spuId, 'us-apple-gift');
  assert.equal(created.json.product.isDefaultSpec, false);

  // 重复 skuId → 409 SKU_ALREADY_EXISTS（新建规格接口；兼容 upsert 仍保持更新语义）
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/us-apple-gift/skus', {
      skuId: 'us-apple-gift-25',
      specLabel: '$25',
      priceCents: 2500,
    }),
    409,
    'SKU_ALREADY_EXISTS'
  );

  // ---- 恢复独立单规格（spuId=''）及冲突校验 ----
  const restore = await adminCall(
    env,
    '/api/admin/products/us-apple-gift-25',
    { spuId: '' },
    { method: 'PUT' }
  );
  assert.equal(restore.status, 200, restore.text);
  assert.equal(restore.json.product.spuId, 'us-apple-gift-25');
  assert.equal(restore.json.product.specLabel, '');
  assert.equal(restore.json.product.isDefaultSpec, true);
  assert.equal(
    env.STORE_DB.row("SELECT * FROM store_sku_spu_map WHERE sku_id = 'us-apple-gift-25'"),
    null,
    '恢复独立商品后应删除映射行'
  );
  const catAfterRestore = await catalog(env);
  assert.equal(findGroup(catAfterRestore, 'us-apple-gift').specCount, 1);
  assert.equal(findGroup(catAfterRestore, 'us-apple-gift-25').specCount, 1);

  // 重新归组，再验证恢复时携带 specLabel / isDefaultSpec:false 的冲突
  const regroup = await adminCall(
    env,
    '/api/admin/products/us-apple-gift-25',
    { spuId: 'us-apple-gift', specLabel: '$25', specSortOrder: 20 },
    { method: 'PUT' }
  );
  assert.equal(regroup.status, 200, regroup.text);
  assert.equal(regroup.json.product.spuId, 'us-apple-gift');
  assert.equal(regroup.json.product.specLabel, '$25');
  assert.equal(regroup.json.product.isDefaultSpec, false);
  expectLegacyError(
    await adminCall(
      env,
      '/api/admin/products/us-apple-gift-25',
      { spuId: '', specLabel: '$25' },
      { method: 'PUT' }
    ),
    400,
    'INVALID_SPEC_LABEL'
  );
  expectLegacyError(
    await adminCall(
      env,
      '/api/admin/products/us-apple-gift-25',
      { spuId: '', isDefaultSpec: false },
      { method: 'PUT' }
    ),
    400,
    'INVALID_IS_DEFAULT_SPEC'
  );
});

/* -------------------------------------------------------------------------- */
/* 8. 新增路由鉴权、CORS、预检与方法限制                                          */
/* -------------------------------------------------------------------------- */

section('8. 新增 SPU/商品路由鉴权 401、CORS 403、白名单 ACAO、OPTIONS 与 405');

await test('新增管理端路由：缺失/错误令牌 401、跨站来源 403、白名单 ACAO 与 OPTIONS 预检、非法方法 405', async () => {
  const env = makeEnv();

  // 缺失 Authorization → 401 UNAUTHORIZED（旧信封 ok:false）
  expectLegacyError(
    await call(env, 'GET', '/api/admin/products', { headers: { 'CF-Connecting-IP': '198.51.100.210' } }),
    401,
    'UNAUTHORIZED'
  );

  // 错误令牌：每个路由使用独立 IP，避免触发同 IP 5 次失败锁定
  const wrongTokenCases = [
    ['/api/admin/products', undefined, { method: 'GET', ip: '198.51.100.211' }],
    ['/api/admin/products', { skuId: 'x-sku', name: 'X', priceCents: 100 }, { method: 'POST', ip: '198.51.100.212' }],
    ['/api/admin/products/us-apple-gift', { specLabel: '$10' }, { method: 'PUT', ip: '198.51.100.213' }],
    ['/api/admin/spus/us-apple-gift/skus', { skuId: 'x-sku', specLabel: 'X', priceCents: 100 }, { method: 'POST', ip: '198.51.100.214' }],
    ['/api/admin/spus/us-apple-gift', { title: 'X' }, { method: 'PUT', ip: '198.51.100.215' }],
    ['/api/admin/spus/update', { spuId: 'us-apple-gift', title: 'X' }, { method: 'POST', ip: '198.51.100.216' }],
  ];
  for (const [path, body, opts] of wrongTokenCases) {
    const res = await adminCall(env, path, body, { ...opts, token: 'wrong-token' });
    expectLegacyError(res, 401, 'UNAUTHORIZED', `${opts.method} ${path}`);
    assert.equal(res.json.error, '管理员令牌无效或缺失');
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  }

  // 跨站来源 → 403 CORS_FORBIDDEN（先于鉴权拦截）
  expectLegacyError(
    await call(env, 'GET', '/api/admin/products', { origin: EVIL_ORIGIN }),
    403,
    'CORS_FORBIDDEN'
  );
  expectLegacyError(
    await adminCall(
      env,
      '/api/admin/spus/us-apple-gift/skus',
      { skuId: 'x-sku', specLabel: 'X', priceCents: 100 },
      { origin: EVIL_ORIGIN, ip: '198.51.100.220' }
    ),
    403,
    'CORS_FORBIDDEN'
  );
  expectLegacyError(
    await adminCall(
      env,
      '/api/admin/spus/us-apple-gift',
      { title: 'X' },
      { method: 'PUT', origin: EVIL_ORIGIN, ip: '198.51.100.221' }
    ),
    403,
    'CORS_FORBIDDEN'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/products/us-apple-gift', { specLabel: '$10' }, {
      method: 'PUT',
      origin: EVIL_ORIGIN,
      ip: '198.51.100.222',
    }),
    403,
    'CORS_FORBIDDEN'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/update', { spuId: 'us-apple-gift', title: 'X' }, {
      origin: EVIL_ORIGIN,
      ip: '198.51.100.223',
    }),
    403,
    'CORS_FORBIDDEN'
  );

  // 白名单来源放行并回显 ACAO
  const allowedList = await adminCall(env, '/api/admin/products', undefined, {
    method: 'GET',
    origin: ALLOWED_ORIGIN,
    ip: '198.51.100.224',
  });
  assert.equal(allowedList.status, 200, allowedList.text);
  assert.equal(allowedList.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);

  const allowedCreate = await adminCall(
    env,
    '/api/admin/spus/us-apple-gift/skus',
    { skuId: 'us-apple-gift-25', specLabel: '$25', priceCents: 2500, memberPriceCents: 2100 },
    { origin: ALLOWED_ORIGIN, ip: '198.51.100.225' }
  );
  assert.equal(allowedCreate.status, 200, allowedCreate.text);
  assert.equal(allowedCreate.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);

  const allowedMeta = await adminCall(
    env,
    '/api/admin/spus/us-apple-gift',
    { title: '美区 Apple 礼品卡' },
    { method: 'PUT', origin: ALLOWED_ORIGIN, ip: '198.51.100.226' }
  );
  assert.equal(allowedMeta.status, 200, allowedMeta.text);
  assert.equal(allowedMeta.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);

  // OPTIONS 预检
  for (const path of ['/api/admin/products', '/api/admin/spus/us-apple-gift/skus', '/api/admin/spus/update']) {
    const preflight = await call(env, 'OPTIONS', path, { origin: ALLOWED_ORIGIN });
    assert.equal(preflight.status, 204, `${path} 预检应 204`);
    assert.equal(preflight.text, '');
    assert.equal(preflight.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
  }
  const evilPreflight = await call(env, 'OPTIONS', '/api/admin/spus/us-apple-gift/skus', {
    origin: EVIL_ORIGIN,
  });
  expectLegacyError(evilPreflight, 403, 'CORS_FORBIDDEN');

  // 非法方法 405
  expectLegacyError(
    await adminCall(env, '/api/admin/products', undefined, { method: 'DELETE', ip: '198.51.100.230' }),
    405,
    'METHOD_NOT_ALLOWED'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/products/us-apple-gift', undefined, {
      method: 'POST',
      ip: '198.51.100.231',
    }),
    405,
    'METHOD_NOT_ALLOWED'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/us-apple-gift', { title: 'X' }, {
      method: 'POST',
      ip: '198.51.100.232',
    }),
    405,
    'METHOD_NOT_ALLOWED'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/update', { spuId: 'us-apple-gift' }, {
      method: 'PUT',
      ip: '198.51.100.233',
    }),
    405,
    'METHOD_NOT_ALLOWED'
  );
  expectLegacyError(
    await adminCall(env, '/api/admin/spus/us-apple-gift/skus', undefined, {
      method: 'GET',
      ip: '198.51.100.234',
    }),
    405,
    'METHOD_NOT_ALLOWED'
  );
});

/* -------------------------------------------------------------------------- */
/* 汇总输出                                                                    */
/* -------------------------------------------------------------------------- */

console.log(`\n[spu-multi-sku-test] ${passed} passed, ${failed} failed`);
if (failed > 0) {
  for (const f of failures) {
    console.error(`  - ${f.name}: ${f.error && f.error.message ? f.error.message : f.error}`);
  }
  process.exit(1);
}
