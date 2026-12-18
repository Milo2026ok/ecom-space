#!/usr/bin/env node
/**
 * workers/alipay-store-api Stage 1 后端改造专项隔离自测：
 * 免登录结账自动认会员 + 每月 3 单/全年 18 单享权上限 + 超限回退非会员价 +
 * 价格防跳变 409 + 顺手加购年度会员合并支付/回调开卡/防重扣/退款撤权 +
 * 后台会员额度与一键停权/恢复 + 动态限额设置与默认条款。
 * ---------------------------------------------------------------------------
 * 零外部依赖、零真实网络请求（node:sqlite 内存库 + MemoryKV）。
 * 运行：node workers/alipay-store-api/tests/member-quota-checkout-test.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import worker from '../src/index.ts';
import { DEFAULT_TERMS_CONTENT } from '../src/catalog-promo.ts';
import { getShanghaiMonthWindow } from '../src/member-quota.ts';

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

const PRE_0006_SQL = [
  MIGRATION_0001_SQL,
  MIGRATION_0002_SQL,
  MIGRATION_0003_SQL,
  MIGRATION_0004_SQL,
  MIGRATION_0005_SQL,
].join('\n');
const FULL_SQL = [PRE_0006_SQL, MIGRATION_0006_SQL].join('\n');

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

async function seedOnlineProduct(env, skuId = 'chatgpt-plus', priceCents = 16800, memberPriceCents = 13800) {
  const res = await adminCall(env, '/api/admin/products/upsert', {
    skuId,
    name: `测试商品 ${skuId}`,
    priceCents,
    memberPriceCents,
    checkoutMode: 'online',
    fulfillmentKind: 'voucher_topup',
    active: true,
  });
  assert.equal(res.status, 200, res.text);
  await adminCall(env, '/api/admin/stock/import', {
    skuId,
    codes: Array.from({ length: 40 }, (_, i) => `VOUCHER-${skuId}-${i + 1}`),
  });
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

function memberCheck(env, body, ip = DEFAULT_IP, origin = ALLOWED_ORIGIN) {
  return call(env, 'POST', '/api/store/checkout/member-check', {
    body,
    origin,
    headers: { 'CF-Connecting-IP': ip },
  });
}

/* -------------------------------------------------------------------------- */
/* 1. 0006 迁移安全、幂等与存量库无损升级                                       */
/* -------------------------------------------------------------------------- */

section('1. 0006 迁移安全、幂等与存量库无损升级');

await test('0006 SQL 无破坏性语句；0001-0005 存量库原地升级且不覆盖商家自定义条款', async () => {
  assert.doesNotMatch(MIGRATION_0006_SQL, /\b(DROP|DELETE|TRUNCATE|ALTER\s+TABLE)\b/i);
  const db = new SqliteD1(PRE_0006_SQL);
  const env = makeEnv({ STORE_DB: db });

  // 写入存量订单、会员、查单凭据与商家自定义条款
  await seedOnlineProduct(env, 'chatgpt-plus', 16800, 13800);
  const customTerms = await adminCall(env, '/api/admin/settings/update', {
    termsContent: '商家自定义条款原文，升级绝不可被覆盖',
  });
  assert.equal(customTerms.status, 200, customTerms.text);
  const pro = await createAndPayOnline(env, {
    skuId: 'store-pro',
    contact: 'legacy-member@example.com',
    queryPin: 'L3g4',
  });
  const legacyOrder = await createAndPayOnline(env, {
    skuId: 'chatgpt-plus',
    contact: 'legacy-member@example.com',
    queryPin: 'L3g4',
  });
  assert.equal(legacyOrder.created.amountCents, 13800);

  // 原地执行 0006 两次（验证幂等与无损）
  await db.exec(MIGRATION_0006_SQL);
  await db.exec(MIGRATION_0006_SQL);

  // 存量自定义条款保留，新设置默认值写入
  const settings = await adminCall(env, '/api/admin/settings/get', {});
  assert.equal(settings.status, 200);
  assert.equal(settings.json.settings.termsContent, '商家自定义条款原文，升级绝不可被覆盖');
  assert.equal(settings.json.settings.memberMonthlyOrderLimit, 3);
  assert.equal(settings.json.settings.memberAnnualOrderLimit, 18);

  // 存量会员单 + 存量会员价商品单在升级后仍被精准计入额度（1/3 月，1/18 年）
  const check = await memberCheck(env, {
    contact: 'legacy-member@example.com',
    queryPassword: 'L3g4',
    skuId: 'chatgpt-plus',
  });
  assert.equal(check.status, 200, check.text);
  assert.equal(check.json.isMember, true);
  assert.equal(check.json.quota.monthlyUsed, 1);
  assert.equal(check.json.quota.annualUsed, 1);
  assert.equal(check.json.quota.monthlyRemaining, 2);
  assert.equal(check.json.quota.annualRemaining, 17);
  assert.equal(db.rows('SELECT * FROM store_memberships').length, 1);
  assert.equal(db.row('SELECT order_id FROM store_memberships').order_id, pro.created.orderNo);
});

/* -------------------------------------------------------------------------- */
/* 2. 非会员直买、新客不触发错密锁定、防枚举与双维错密锁定                         */
/* -------------------------------------------------------------------------- */

section('2. 非会员直买、新客 member-check 与防枚举/错密锁定');

await test('新客未建档：member-check 返回 non_member 且连续调用不触发错密锁定；非会员直买按常规价', async () => {
  const env = makeEnv();
  await seedOnlineProduct(env, 'chatgpt-plus', 16800, 13800);

  for (let i = 0; i < 8; i += 1) {
    const res = await memberCheck(
      env,
      {
        contact: 'brand-new@example.com',
        queryPassword: `New${i}`,
        skuId: 'chatgpt-plus',
      },
      '198.51.100.31'
    );
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.recognized, false);
    assert.equal(res.json.isMember, false);
    assert.equal(res.json.membershipStatus, 'none');
    assert.equal(res.json.quotaEligible, false);
    assert.equal(res.json.quota, null);
    assert.equal(res.json.pricingTier, 'non_member');
    assert.equal(res.json.unitPriceCents, 16800);
    assert.equal(res.json.memberPriceCents, 13800);
    assert.equal(res.json.regularPriceCents, 16800);
    assert.equal(res.json.finalTotalCents, 16800);
    assert.equal(res.json.savingsCents, 0);
  }

  // 非会员直接下单：按常规价 168.00 计费
  const order = await call(env, 'POST', '/api/orders/create', {
    body: {
      skuId: 'chatgpt-plus',
      contact: 'brand-new@example.com',
      queryPassword: 'New0',
    },
  });
  assert.equal(order.status, 200, order.text);
  assert.equal(order.json.amountCents, 16800);
  assert.equal(order.json.pricingTier, 'non_member');
  assert.equal(order.json.quotaFallbackReason, null);
  assert.equal(order.json.bundleMembershipIncluded, false);
});

await test('防枚举与双维错密锁定：已有普通客与已有会员错密返回完全相同 401，5 次锁定 15 分钟', async () => {
  const env = makeEnv();
  await seedOnlineProduct(env, 'chatgpt-plus', 16800, 13800);

  // 普通已建档客户（非会员）
  await createAndPayOnline(env, {
    skuId: 'chatgpt-plus',
    contact: 'normal-buyer@example.com',
    queryPin: 'Norm1',
  });
  // 会员已建档客户
  await createAndPayOnline(env, {
    skuId: 'store-pro',
    contact: 'vip-buyer@example.com',
    queryPin: 'Vip99',
  });

  const wrongNormal = await memberCheck(
    env,
    { contact: 'normal-buyer@example.com', queryPassword: 'Bad01' },
    '198.51.100.41'
  );
  const wrongVip = await memberCheck(
    env,
    { contact: 'vip-buyer@example.com', queryPassword: 'Bad01' },
    '198.51.100.42'
  );
  assert.equal(wrongNormal.status, 401);
  assert.equal(wrongVip.status, 401);
  assert.deepEqual(wrongNormal.json, wrongVip.json, '普通客与会员错密响应必须完全一致，绝不泄露会员身份');
  assert.equal(wrongVip.json.code, 'QUERY_PASSWORD_MISMATCH');

  // 同一账号连续 5 次错密（跨不同 IP），第 6 次即使密码正确也返回 429 + Retry-After: 900
  for (let i = 0; i < 4; i += 1) {
    const r = await memberCheck(
      env,
      { contact: 'vip-buyer@example.com', queryPassword: `Wr0n${i}` },
      `198.51.100.${50 + i}`
    );
    assert.equal(r.status, 401);
  }
  const locked = await memberCheck(
    env,
    { contact: 'vip-buyer@example.com', queryPassword: 'Vip99' },
    '198.51.100.99'
  );
  assert.equal(locked.status, 429);
  assert.equal(locked.json.code, 'TOO_MANY_ATTEMPTS');
  assert.equal(locked.headers.get('Retry-After'), '900');

  // 其他未锁定 IP + 其他账号不受影响
  const normalOk = await memberCheck(
    env,
    { contact: 'normal-buyer@example.com', queryPassword: 'Norm1', skuId: 'chatgpt-plus' },
    '198.51.100.88'
  );
  assert.equal(normalOk.status, 200);
  assert.equal(normalOk.json.recognized, true);
  assert.equal(normalOk.json.isMember, false);
  assert.equal(normalOk.json.pricingTier, 'non_member');
});

/* -------------------------------------------------------------------------- */
/* 3. 老会员静默认权、1-3 单享权、第 4 单月超限自动回退与 409 防跳变               */
/* -------------------------------------------------------------------------- */

section('3. 老会员静默认权、1–3 单享权、第 4 单月超限自动回退与 409 价格防跳变');

await test('老会员 1-3 单享会员价，第 4 单自动回退非会员价；expectedTotalCents 不一致返回 409 且不落库；查单含 quota', async () => {
  const env = makeEnv();
  await seedOnlineProduct(env, 'chatgpt-plus', 16800, 13800);
  await adminCall(env, '/api/admin/coupons/upsert', {
    code: 'SAVE10',
    title: '立减 10 元',
    discountType: 'fixed_cents',
    discountValue: 1000,
    maxUses: 10,
  });

  // 开通年度会员（QQ 号形式，验证规范化）
  await createAndPayOnline(env, {
    skuId: 'store-pro',
    contact: 'QQ:12345678',
    queryPassword: 'Ab12',
  });

  // 静默核验 + 优惠券试算
  const check0 = await memberCheck(env, {
    contact: '12345678',
    queryPassword: 'Ab12',
    skuId: 'chatgpt-plus',
    couponCode: 'SAVE10',
  });
  assert.equal(check0.status, 200, check0.text);
  assert.equal(check0.json.recognized, true);
  assert.equal(check0.json.isMember, true);
  assert.equal(check0.json.membershipStatus, 'active');
  assert.equal(check0.json.quotaEligible, true);
  assert.equal(check0.json.pricingTier, 'member');
  assert.equal(check0.json.unitPriceCents, 13800);
  assert.equal(check0.json.discountCents, 1000);
  assert.equal(check0.json.finalTotalCents, 12800);
  assert.equal(check0.json.savingsCents, 4000); // 30 元会员省 + 10 元券
  assert.deepEqual(check0.json.quota, {
    monthlyUsed: 0,
    monthlyLimit: 3,
    monthlyRemaining: 3,
    annualUsed: 0,
    annualLimit: 18,
    annualRemaining: 18,
    eligible: true,
    exceededType: null,
  });

  // 第 1 单（已支付）+ 第 2 单（已支付）+ 第 3 单（待支付未超时，防止并发绕过限额）
  const o1 = await createAndPayOnline(env, {
    skuId: 'chatgpt-plus',
    contact: '12345678',
    queryPassword: 'Ab12',
    expectedTotalCents: 13800,
  });
  assert.equal(o1.created.pricingTier, 'member');
  assert.equal(o1.created.quota.monthlyUsed, 1);

  const o2 = await createAndPayOnline(env, {
    skuId: 'chatgpt-plus',
    contact: 'qq 12345678',
    queryPassword: 'Ab12',
  });
  assert.equal(o2.created.pricingTier, 'member');
  assert.equal(o2.created.quota.monthlyUsed, 2);

  const o3Pending = await call(env, 'POST', '/api/orders/create', {
    body: {
      skuId: 'chatgpt-plus',
      contact: '12345678',
      queryPassword: 'Ab12',
    },
  });
  assert.equal(o3Pending.status, 200, o3Pending.text);
  assert.equal(o3Pending.json.pricingTier, 'member');
  assert.equal(o3Pending.json.amountCents, 13800);
  assert.equal(o3Pending.json.quota.monthlyUsed, 3);
  assert.equal(o3Pending.json.quota.monthlyRemaining, 0);
  assert.equal(o3Pending.json.quota.eligible, false);
  assert.equal(o3Pending.json.quota.exceededType, 'monthly');

  // 此时 member-check 提示月超限并回退非会员价试算
  const checkLimit = await memberCheck(env, {
    contact: '12345678',
    queryPassword: 'Ab12',
    skuId: 'chatgpt-plus',
  });
  assert.equal(checkLimit.status, 200);
  assert.equal(checkLimit.json.isMember, true);
  assert.equal(checkLimit.json.quotaEligible, false);
  assert.equal(checkLimit.json.quotaFallbackReason, 'monthly_limit');
  assert.equal(checkLimit.json.pricingTier, 'non_member');
  assert.equal(checkLimit.json.unitPriceCents, 16800);
  assert.equal(checkLimit.json.finalTotalCents, 16800);

  // /api/store/orders/lookup 别名与 /api/store/account/lookup 均返回精准 quota
  const lookupAlias = await call(env, 'POST', '/api/store/orders/lookup', {
    body: { contact: '12345678', queryPassword: 'Ab12' },
    origin: ALLOWED_ORIGIN,
  });
  assert.equal(lookupAlias.status, 200, lookupAlias.text);
  assert.equal(lookupAlias.json.membership.active, true);
  assert.equal(lookupAlias.json.membership.quota.monthlyUsed, 3);
  assert.equal(lookupAlias.json.membership.quota.monthlyRemaining, 0);
  assert.equal(lookupAlias.json.membership.quota.exceededType, 'monthly');

  // 价格防跳变 409：前端仍按旧会员价 13800 提交第 4 单 → 拒绝 409 并附带最新试算价与 monthly_limit，且不消耗优惠券
  const orderCountBefore = env.STORE_DB.rows('SELECT order_id FROM store_orders').length;
  const jump409 = await call(env, 'POST', '/api/orders/create', {
    body: {
      skuId: 'chatgpt-plus',
      contact: '12345678',
      queryPassword: 'Ab12',
      couponCode: 'SAVE10',
      expectedTotalCents: 12800,
    },
  });
  assert.equal(jump409.status, 409, jump409.text);
  assert.equal(jump409.json.code, 'EXPECTED_AMOUNT_MISMATCH');
  assert.equal(jump409.json.expectedTotalCents, 12800);
  assert.equal(jump409.json.actualTotalCents, 15800); // 16800 - 1000 券
  assert.equal(jump409.json.pricingTier, 'non_member');
  assert.equal(jump409.json.quotaFallbackReason, 'monthly_limit');
  assert.equal(jump409.json.quota.monthlyUsed, 3);
  assert.equal(env.STORE_DB.rows('SELECT order_id FROM store_orders').length, orderCountBefore);
  assert.equal(env.STORE_DB.row("SELECT used_count FROM store_coupons WHERE code = 'SAVE10'").used_count, 0);

  // 不传 expectedTotalCents 或按最新非会员价 16800 提交第 4 单 → 绝不拦截，自动按非会员价成交且不占用会员额度
  const o4Fallback = await call(env, 'POST', '/api/orders/create', {
    body: {
      skuId: 'chatgpt-plus',
      contact: '12345678',
      queryPassword: 'Ab12',
    },
  });
  assert.equal(o4Fallback.status, 200, o4Fallback.text);
  assert.equal(o4Fallback.json.amountCents, 16800);
  assert.equal(o4Fallback.json.isStorePro, false);
  assert.equal(o4Fallback.json.pricingTier, 'non_member');
  assert.equal(o4Fallback.json.quotaFallbackReason, 'monthly_limit');
  assert.equal(o4Fallback.json.quota.monthlyUsed, 3);
  assert.equal(o4Fallback.json.quota.annualUsed, 3);
  const o4PricingRow = env.STORE_DB.row(
    'SELECT * FROM store_order_member_pricing WHERE order_id = ?',
    o4Fallback.json.orderNo
  );
  assert.equal(o4PricingRow.member_pricing_applied, 0);
  assert.equal(o4PricingRow.quota_fallback_reason, 'monthly_limit');

  // 关单释放额度：关闭待付单 o3Pending 后，月度立即释放为 2/3，恢复享权
  const closed = await adminCall(env, '/api/admin/orders/close', { orderNo: o3Pending.json.orderNo });
  assert.equal(closed.status, 200, closed.text);
  const afterClose = await memberCheck(env, {
    contact: '12345678',
    queryPassword: 'Ab12',
    skuId: 'chatgpt-plus',
  });
  assert.equal(afterClose.json.quota.monthlyUsed, 2);
  assert.equal(afterClose.json.quota.monthlyRemaining, 1);
  assert.equal(afterClose.json.quotaEligible, true);
  assert.equal(afterClose.json.pricingTier, 'member');

  // 退款释放额度：全额退款已付单 o2 后，月度立即释放为 1/3，年度释放为 1/18
  const refunded = await adminCall(env, '/api/admin/orders/refund', {
    orderNo: o2.created.orderNo,
    reason: '用户退单',
  });
  assert.equal(refunded.status, 200, refunded.text);
  const afterRefund = await memberCheck(env, {
    contact: '12345678',
    queryPassword: 'Ab12',
    skuId: 'chatgpt-plus',
  });
  assert.equal(afterRefund.json.quota.monthlyUsed, 1);
  assert.equal(afterRefund.json.quota.annualUsed, 1);
  assert.equal(afterRefund.json.quota.monthlyRemaining, 2);

  // 超时未付单自动不计入额度：创建 1 笔 PENDING 在线单并把 expires_at 改为过去时间
  const oExpiredPending = await call(env, 'POST', '/api/orders/create', {
    body: { skuId: 'chatgpt-plus', contact: '12345678', queryPassword: 'Ab12' },
  });
  assert.equal(oExpiredPending.status, 200);
  assert.equal(oExpiredPending.json.quota.monthlyUsed, 2);
  env.STORE_DB.db
    .prepare("UPDATE store_orders SET expires_at = '2020-01-01T00:00:00.000Z' WHERE order_id = ?")
    .run(oExpiredPending.json.orderNo);
  const afterTimeout = await memberCheck(env, {
    contact: '12345678',
    queryPassword: 'Ab12',
  });
  assert.equal(afterTimeout.json.quota.monthlyUsed, 1);
});

/* -------------------------------------------------------------------------- */
/* 4. 跨月重置（Asia/Shanghai）与全年 18 单上限、第 19 单年超限回退               */
/* -------------------------------------------------------------------------- */

section('4. Asia/Shanghai 跨月重置与全年 18 单上限（第 19 单年超限回退）');

await test('Asia/Shanghai 跨月边界精确；历史月份 3 单跨月归零但计入年度；18 单后第 19 单 annual_limit 回退', async () => {
  // UTC+8 跨月精确校验：2026-12-31T15:59:59Z 为北京 2026-12-31 23:59:59；+1s 为 2027-01-01 00:00:00
  const beforeMidnight = getShanghaiMonthWindow(Date.parse('2026-12-31T15:59:59.000Z'));
  const atMidnight = getShanghaiMonthWindow(Date.parse('2026-12-31T16:00:00.000Z'));
  assert.equal(beforeMidnight.monthKey, '2026-12');
  assert.equal(atMidnight.monthKey, '2027-01');
  assert.equal(beforeMidnight.endIso, '2026-12-31T16:00:00.000Z');
  assert.equal(atMidnight.startIso, '2026-12-31T16:00:00.000Z');

  const env = makeEnv();
  await seedOnlineProduct(env, 'chatgpt-plus', 16800, 13800);
  const pro = await createAndPayOnline(env, {
    skuId: 'store-pro',
    contact: 'annual-cap@example.com',
    queryPassword: 'Year1',
  });
  const membershipId = pro.created.orderNo;

  // 在上个月模拟 3 笔已支付会员价订单 → 本月 monthlyUsed=0（跨月归零），annualUsed=3
  const prevMonthDate = new Date(getShanghaiMonthWindow(Date.now()).startMs - 24 * 60 * 60 * 1000).toISOString();
  for (let i = 1; i <= 3; i += 1) {
    const id = `SO_PREV_M_${i}`;
    env.STORE_DB.db
      .prepare(
        `INSERT INTO store_orders
          (order_id, query_token, sku_id, sku_name, quantity, unit_price_cents, amount_cents,
           currency, kind, mode, status, fulfillment_status, fulfillment_kind, member_priced,
           member_proof_order_id, contact, created_at, updated_at, paid_at)
         VALUES (?, 'tok', 'chatgpt-plus', 'ChatGPT Plus', 1, 13800, 13800,
           'CNY', 'online', 'demo', 'PAID', 'COMPLETED', 'voucher_topup', 1, ?, 'annual-cap@example.com', ?, ?, ?)`
      )
      .run(id, membershipId, prevMonthDate, prevMonthDate, prevMonthDate);
    env.STORE_DB.db
      .prepare(
        `INSERT INTO store_order_member_pricing
          (order_id, member_pricing_applied, membership_id, bundle_membership_included, created_at, updated_at)
         VALUES (?, 1, ?, 0, ?, ?)`
      )
      .run(id, membershipId, prevMonthDate, prevMonthDate);
  }

  const afterCrossMonth = await memberCheck(env, {
    contact: 'annual-cap@example.com',
    queryPassword: 'Year1',
    skuId: 'chatgpt-plus',
  });
  assert.equal(afterCrossMonth.status, 200);
  assert.equal(afterCrossMonth.json.quota.monthlyUsed, 0);
  assert.equal(afterCrossMonth.json.quota.monthlyRemaining, 3);
  assert.equal(afterCrossMonth.json.quota.annualUsed, 3);
  assert.equal(afterCrossMonth.json.quota.annualRemaining, 15);
  assert.equal(afterCrossMonth.json.quotaEligible, true);

  // 再补 14 笔历史月订单（共 17 笔）→ 第 18 笔仍享会员价
  for (let i = 4; i <= 17; i += 1) {
    const id = `SO_PREV_M_${i}`;
    env.STORE_DB.db
      .prepare(
        `INSERT INTO store_orders
          (order_id, query_token, sku_id, sku_name, quantity, unit_price_cents, amount_cents,
           currency, kind, mode, status, fulfillment_status, fulfillment_kind, member_priced,
           member_proof_order_id, contact, created_at, updated_at, paid_at)
         VALUES (?, 'tok', 'chatgpt-plus', 'ChatGPT Plus', 1, 13800, 13800,
           'CNY', 'online', 'demo', 'PAID', 'COMPLETED', 'voucher_topup', 1, ?, 'annual-cap@example.com', ?, ?, ?)`
      )
      .run(id, membershipId, prevMonthDate, prevMonthDate, prevMonthDate);
    env.STORE_DB.db
      .prepare(
        `INSERT INTO store_order_member_pricing
          (order_id, member_pricing_applied, membership_id, bundle_membership_included, created_at, updated_at)
         VALUES (?, 1, ?, 0, ?, ?)`
      )
      .run(id, membershipId, prevMonthDate, prevMonthDate);
  }

  const order18 = await createAndPayOnline(env, {
    skuId: 'chatgpt-plus',
    contact: 'annual-cap@example.com',
    queryPassword: 'Year1',
    expectedTotalCents: 13800,
  });
  assert.equal(order18.created.pricingTier, 'member');
  assert.equal(order18.created.quota.monthlyUsed, 1);
  assert.equal(order18.created.quota.annualUsed, 18);
  assert.equal(order18.created.quota.annualRemaining, 0);
  assert.equal(order18.created.quota.eligible, false);
  assert.equal(order18.created.quota.exceededType, 'annual');

  // 第 19 单：虽然本月只用了 1/3 单，但全年已达 18/18 → 自动回退非会员价，返回 annual_limit
  const check19 = await memberCheck(env, {
    contact: 'annual-cap@example.com',
    queryPassword: 'Year1',
    skuId: 'chatgpt-plus',
  });
  assert.equal(check19.json.quotaEligible, false);
  assert.equal(check19.json.quota.exceededType, 'annual');
  assert.equal(check19.json.quotaFallbackReason, 'annual_limit');
  assert.equal(check19.json.pricingTier, 'non_member');
  assert.equal(check19.json.finalTotalCents, 16800);

  const jump19 = await call(env, 'POST', '/api/orders/create', {
    body: {
      skuId: 'chatgpt-plus',
      contact: 'annual-cap@example.com',
      queryPassword: 'Year1',
      expectedTotalCents: 13800,
    },
  });
  assert.equal(jump19.status, 409);
  assert.equal(jump19.json.quotaFallbackReason, 'annual_limit');
  assert.equal(jump19.json.actualTotalCents, 16800);

  const order19 = await call(env, 'POST', '/api/orders/create', {
    body: {
      skuId: 'chatgpt-plus',
      contact: 'annual-cap@example.com',
      queryPassword: 'Year1',
    },
  });
  assert.equal(order19.status, 200, order19.text);
  assert.equal(order19.json.amountCents, 16800);
  assert.equal(order19.json.pricingTier, 'non_member');
  assert.equal(order19.json.quotaFallbackReason, 'annual_limit');
});

/* -------------------------------------------------------------------------- */
/* 5. 非会员「顺手加购年度会员」组合单：合并支付 + 回调开卡 + 计首单 + 防重扣 + 退款撤权 */
/* -------------------------------------------------------------------------- */

section('5. 非会员顺手加购年度会员（在线/人工合并支付、优惠券、防重扣、退款撤权）');

await test('在线组合单：¥99 + 商品会员价合并支付，券仅抵扣商品且防负价，付款自动开卡并计为 1/3 与 1/18，已有会员禁重购', async () => {
  const env = makeEnv();
  await seedOnlineProduct(env, 'chatgpt-plus', 16800, 13800);
  await adminCall(env, '/api/admin/coupons/upsert', {
    code: 'BIGOFF',
    title: '超大额商品券',
    discountType: 'fixed_cents',
    discountValue: 50000, // 大于商品价 13800，商品实付保底 1 分，不抵扣年卡 9900
    applicableSkus: ['chatgpt-plus'],
  });
  await adminCall(env, '/api/admin/coupons/upsert', {
    code: 'PCT10',
    title: '商品九折券',
    discountType: 'percent',
    discountValue: 10, // 仅对商品会员价 13800 打折 = 1380 分
  });

  // 1) 非会员 member-check 试算顺手加购 + 优惠券
  const preview = await memberCheck(env, {
    contact: 'bundle-buyer@example.com',
    queryPassword: 'Bnd1',
    skuId: 'chatgpt-plus',
    couponCode: 'PCT10',
    includeMembership: true,
  });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.json.isMember, false);
  assert.equal(preview.json.bundleMembershipIncluded, true);
  assert.equal(preview.json.pricingTier, 'member');
  assert.equal(preview.json.unitPriceCents, 13800);
  assert.equal(preview.json.membershipPriceCents, 9900);
  assert.equal(preview.json.subtotalCents, 23700);
  assert.equal(preview.json.discountCents, 1380);
  assert.equal(preview.json.finalTotalCents, 22320); // 13800 - 1380 + 9900

  // 验证超大额优惠券防负价且绝不抵扣 ¥99 年卡费用
  const previewBig = await memberCheck(env, {
    contact: 'bundle-buyer@example.com',
    queryPassword: 'Bnd1',
    skuId: 'chatgpt-plus',
    couponCode: 'BIGOFF',
    includeMembership: true,
  });
  assert.equal(previewBig.status, 200);
  assert.equal(previewBig.json.discountCents, 13799); // 商品 13800 保底 1 分
  assert.equal(previewBig.json.finalTotalCents, 9901); // 1 分商品 + 9900 年卡

  // 2) 创建在线组合单并完成支付
  const bundle = await createAndPayOnline(env, {
    skuId: 'chatgpt-plus',
    quantity: 1,
    contact: 'bundle-buyer@example.com',
    queryPassword: 'Bnd1',
    couponCode: 'PCT10',
    includeMembership: true,
    expectedTotalCents: 22320,
  });
  assert.equal(bundle.created.amountCents, 22320);
  assert.equal(bundle.created.bundleMembershipIncluded, true);
  assert.equal(bundle.created.membershipPriceCents, 9900);
  assert.equal(bundle.created.pricingTier, 'member');
  assert.equal(bundle.created.quota.monthlyUsed, 1);
  assert.equal(bundle.created.quota.annualUsed, 1);

  const bundleOrderId = bundle.created.orderNo;
  const memberRow = env.STORE_DB.row('SELECT * FROM store_memberships WHERE order_id = ?', bundleOrderId);
  assert.ok(memberRow, '支付成功后必须自动开通 365 天年度会员');
  assert.equal(memberRow.active, 1);
  const orderRow = env.STORE_DB.row('SELECT * FROM store_orders WHERE order_id = ?', bundleOrderId);
  assert.equal(orderRow.status, 'PAID');
  assert.equal(orderRow.fulfillment_status, 'PENDING_FULFILLMENT');

  // 3) 再次静默核验：已自动成为有效会员，且首单已计入 1/3 与 1/18；若再传 includeMembership 则自动忽略
  const checkAfter = await memberCheck(env, {
    contact: 'bundle-buyer@example.com',
    queryPassword: 'Bnd1',
    skuId: 'chatgpt-plus',
    includeMembership: true,
  });
  assert.equal(checkAfter.status, 200);
  assert.equal(checkAfter.json.isMember, true);
  assert.equal(checkAfter.json.alreadyMember, true);
  assert.equal(checkAfter.json.bundleMembershipIncluded, false);
  assert.equal(checkAfter.json.includeMembershipIgnored, true);
  assert.equal(checkAfter.json.membershipPriceCents, 0);
  assert.equal(checkAfter.json.finalTotalCents, 13800);
  assert.equal(checkAfter.json.quota.monthlyUsed, 1);
  assert.equal(checkAfter.json.quota.monthlyRemaining, 2);
  assert.equal(checkAfter.json.quota.annualUsed, 1);
  assert.equal(checkAfter.json.quota.annualRemaining, 17);

  // 4) 有效会员下单时误传 includeMembership=true：后端直接 409 ALREADY_ACTIVE_MEMBER，绝不重复扣 ¥99
  const dupOnline = await call(env, 'POST', '/api/orders/create', {
    body: {
      skuId: 'chatgpt-plus',
      contact: 'bundle-buyer@example.com',
      queryPassword: 'Bnd1',
      includeMembership: true,
    },
  });
  assert.equal(dupOnline.status, 409, dupOnline.text);
  assert.equal(dupOnline.json.code, 'ALREADY_ACTIVE_MEMBER');
  assert.equal(dupOnline.json.alreadyMember, true);

  // 5) 组合单全额退款：同步撤销本单开通的年度会员并释放额度
  const refundRes = await adminCall(env, '/api/admin/orders/refund', {
    orderNo: bundleOrderId,
    reason: '组合单全额退款',
  });
  assert.equal(refundRes.status, 200, refundRes.text);
  const checkRefunded = await memberCheck(env, {
    contact: 'bundle-buyer@example.com',
    queryPassword: 'Bnd1',
    skuId: 'chatgpt-plus',
  });
  assert.equal(checkRefunded.status, 200);
  assert.equal(checkRefunded.json.isMember, false);
  assert.equal(checkRefunded.json.membershipStatus, 'revoked');
  assert.equal(checkRefunded.json.pricingTier, 'non_member');

  // 6) store-pro 自身不可再传 includeMembership=true
  const badSelf = await call(env, 'POST', '/api/orders/create', {
    body: { skuId: 'store-pro', includeMembership: true },
  });
  assert.equal(badSelf.status, 400);
  assert.equal(badSelf.json.code, 'INCLUDE_MEMBERSHIP_UNSUPPORTED');
});

await test('人工预约组合单：confirm_paid 自动开通会员并计首单，已有会员人工加购 409', async () => {
  const env = makeEnv();
  const created = await call(env, 'POST', '/api/store/manual', {
    body: {
      skuId: 'claude-pro',
      quantity: 1,
      requestId: 'req-bundle-manual-1',
      contact: 'manual-bundle@example.com',
      queryPassword: 'Man1',
      includeMembership: true,
      expectedTotalCents: 14800 + 9900,
    },
  });
  assert.equal(created.status, 200, created.text);
  assert.equal(created.json.amountCents, 24700);
  assert.equal(created.json.bundleMembershipIncluded, true);
  assert.equal(created.json.pricingTier, 'member');

  // 人工核款确认后自动开卡
  const confirmed = await adminCall(env, '/api/admin/orders/confirm-paid', {
    orderId: created.json.orderId,
    requestId: 'req-confirm-bundle-1',
    note: '核对到账 ¥247.00',
    receivedAmount: 247,
    channel: 'alipay',
    reference: 'MANUAL-REF-BUNDLE-001',
  });
  assert.equal(confirmed.status, 200, confirmed.text);
  assert.equal(confirmed.json.fulfillmentStatus, 'PENDING_FULFILLMENT');

  const check = await memberCheck(env, {
    contact: 'manual-bundle@example.com',
    queryPassword: 'Man1',
    skuId: 'claude-pro',
  });
  assert.equal(check.status, 200);
  assert.equal(check.json.isMember, true);
  assert.equal(check.json.quota.monthlyUsed, 1);
  assert.equal(check.json.quota.annualUsed, 1);

  const dupManual = await call(env, 'POST', '/api/store/manual', {
    body: {
      skuId: 'claude-pro',
      quantity: 1,
      requestId: 'req-bundle-manual-dup',
      contact: 'manual-bundle@example.com',
      queryPassword: 'Man1',
      includeMembership: true,
    },
  });
  assert.equal(dupManual.status, 409, dupManual.text);
  assert.equal(dupManual.json.code, 'ALREADY_ACTIVE_MEMBER');
});

/* -------------------------------------------------------------------------- */
/* 6. 后台会员列表额度、停权/恢复立即生效与审计、动态设置与默认条款                  */
/* -------------------------------------------------------------------------- */

section('6. 后台会员额度、停权/恢复、动态设置与默认条款');

await test('停权立即失效并写审计事件，恢复立即生效；后台会员列表返回月/年额度；退款订单禁止恢复', async () => {
  const env = makeEnv();
  await seedOnlineProduct(env, 'chatgpt-plus', 16800, 13800);
  const pro = await createAndPayOnline(env, {
    skuId: 'store-pro',
    contact: 'revoke-test@example.com',
    queryPassword: 'Rev1',
  });
  const mId = pro.created.orderNo;

  // 下 1 笔会员价订单
  await createAndPayOnline(env, {
    skuId: 'chatgpt-plus',
    contact: 'revoke-test@example.com',
    queryPassword: 'Rev1',
  });

  // 后台会员列表返回精准 monthlyUsed / monthlyLimit / annualUsed / annualLimit / status
  const listRes = await adminCall(env, '/api/admin/console/memberships', { type: 'store' });
  assert.equal(listRes.status, 200, listRes.text);
  assert.equal(listRes.json.storeMemberships.length, 1);
  const sm = listRes.json.storeMemberships[0];
  assert.equal(sm.membershipId, mId);
  assert.equal(sm.monthlyUsed, 1);
  assert.equal(sm.monthlyLimit, 3);
  assert.equal(sm.annualUsed, 1);
  assert.equal(sm.annualLimit, 18);
  assert.equal(sm.status, 'ACTIVE');
  assert.equal(sm.membershipStatus, 'active');

  // 未鉴权 / 跨站调用停权接口被拒
  const unauth = await call(env, 'POST', `/api/store/admin/memberships/${mId}/status`, {
    body: { status: 'revoked' },
  });
  assert.equal(unauth.status, 401);
  const evil = await adminCall(env, `/api/store/admin/memberships/${mId}/status`, { status: 'revoked' }, {
    origin: EVIL_ORIGIN,
  });
  assert.equal(evil.status, 403);

  // 一键停权（REST 路径 POST /api/store/admin/memberships/:id/status）
  const revoked = await adminCall(env, `/api/store/admin/memberships/${mId}/status`, {
    status: 'revoked',
    reason: '检测到多人共享代购',
  });
  assert.equal(revoked.status, 200, revoked.text);
  assert.equal(revoked.json.ok, true);
  assert.equal(revoked.json.active, false);
  assert.equal(revoked.json.status, 'revoked');
  assert.equal(revoked.json.revokeReason, '检测到多人共享代购');

  // 停权后立即失效：member-check 识别为 revoked，下单按非会员价，显式 memberProof 403
  const checkRevoked = await memberCheck(env, {
    contact: 'revoke-test@example.com',
    queryPassword: 'Rev1',
    skuId: 'chatgpt-plus',
  });
  assert.equal(checkRevoked.status, 200);
  assert.equal(checkRevoked.json.isMember, false);
  assert.equal(checkRevoked.json.membershipStatus, 'revoked');
  assert.equal(checkRevoked.json.pricingTier, 'non_member');
  assert.equal(checkRevoked.json.finalTotalCents, 16800);

  const orderWhileRevoked = await call(env, 'POST', '/api/orders/create', {
    body: { skuId: 'chatgpt-plus', contact: 'revoke-test@example.com', queryPassword: 'Rev1' },
  });
  assert.equal(orderWhileRevoked.status, 200);
  assert.equal(orderWhileRevoked.json.amountCents, 16800);
  assert.equal(orderWhileRevoked.json.pricingTier, 'non_member');

  // 一键恢复（RPC 别名 POST /api/admin/memberships/status）
  const restored = await adminCall(env, '/api/admin/memberships/status', {
    membershipId: mId,
    status: 'active',
    reason: '人工复核通过恢复',
  });
  assert.equal(restored.status, 200, restored.text);
  assert.equal(restored.json.active, true);
  assert.equal(restored.json.status, 'active');
  assert.equal(restored.json.revokedAt, null);

  // 恢复后立即恢复享权
  const checkRestored = await memberCheck(env, {
    contact: 'revoke-test@example.com',
    queryPassword: 'Rev1',
    skuId: 'chatgpt-plus',
  });
  assert.equal(checkRestored.json.isMember, true);
  assert.equal(checkRestored.json.membershipStatus, 'active');
  assert.equal(checkRestored.json.pricingTier, 'member');
  assert.equal(checkRestored.json.finalTotalCents, 13800);

  // 审计事件检查
  const actions = env.STORE_DB.rows(
    'SELECT action FROM store_order_events WHERE order_id = ? ORDER BY id ASC',
    mId
  ).map((r) => r.action);
  assert.ok(actions.includes('admin_revoke_membership'));
  assert.ok(actions.includes('admin_restore_membership'));

  // 退款后的会员单不可通过恢复接口强行恢复
  await adminCall(env, '/api/admin/orders/refund', { orderNo: mId, reason: '全额退款' });
  const badRestore = await adminCall(env, `/api/store/admin/memberships/${mId}/status`, {
    status: 'active',
  });
  assert.equal(badRestore.status, 409);
  assert.equal(badRestore.json.code, 'ORDER_NOT_PAID');
});

await test('动态修改月/年享权上限（GET/PUT /api/admin/settings & POST）立即生效，0 表示不限；默认条款规范', async () => {
  const env = makeEnv();
  await seedOnlineProduct(env, 'chatgpt-plus', 16800, 13800);

  // 默认条款包含限额与防共享正式条款且无旧禁词
  assert.ok(
    DEFAULT_TERMS_CONTENT.includes(
      '每个年度会员每月限享会员权益订单 3 单，全年上限 18 单，超限后仍可正常下单并自动按非会员价结算；商店会员权益仅限本人合理自用，禁止共享或用于商业代购，违规平台有权收回权益。'
    )
  );
  assert.doesNotMatch(DEFAULT_TERMS_CONTENT, /TODO|FIXME|占位|开发|测试|商店 Pro|下单延长质保/);

  // GET /api/admin/settings + PUT /api/admin/settings（支持 snake_case 与 camelCase）
  const getRes = await adminCall(env, '/api/admin/settings', undefined, { method: 'GET' });
  assert.equal(getRes.status, 200, getRes.text);
  assert.equal(getRes.json.settings.memberMonthlyOrderLimit, 3);
  assert.equal(getRes.json.settings.memberAnnualOrderLimit, 18);

  // 非法值校验
  for (const bad of [
    { member_monthly_order_limit: -1 },
    { memberMonthlyOrderLimit: 1.5 },
    { member_annual_order_limit: '18' },
    { memberAnnualOrderLimit: 999999 },
  ]) {
    const err = await adminCall(env, '/api/admin/settings', bad, { method: 'PUT' });
    assert.equal(err.status, 400);
    assert.equal(err.json.code, 'INVALID_MEMBER_ORDER_LIMIT');
  }

  // 修改为月限 1 单、年限 2 单
  const putRes = await adminCall(
    env,
    '/api/admin/settings',
    { member_monthly_order_limit: 1, member_annual_order_limit: 2 },
    { method: 'PUT' }
  );
  assert.equal(putRes.status, 200, putRes.text);
  assert.equal(putRes.json.settings.memberMonthlyOrderLimit, 1);
  assert.equal(putRes.json.settings.memberAnnualOrderLimit, 2);

  // 公开 /api/store/catalog 同步下发 memberQuotaPolicy
  const catalog = await call(env, 'GET', '/api/store/catalog', { origin: ALLOWED_ORIGIN });
  assert.equal(catalog.status, 200);
  assert.deepEqual(catalog.json.memberQuotaPolicy, { monthlyLimit: 1, annualLimit: 2 });

  // 会员买 1 单后即触发新月限 1
  await createAndPayOnline(env, {
    skuId: 'store-pro',
    contact: 'dyn-limit@example.com',
    queryPassword: 'Dyn1',
  });
  const first = await createAndPayOnline(env, {
    skuId: 'chatgpt-plus',
    contact: 'dyn-limit@example.com',
    queryPassword: 'Dyn1',
  });
  assert.equal(first.created.pricingTier, 'member');
  assert.equal(first.created.quota.eligible, false);
  assert.equal(first.created.quota.exceededType, 'monthly');

  // 将月限与年限均改为 0（不限制），立刻恢复享权
  const unlimited = await adminCall(env, '/api/admin/settings/update', {
    memberMonthlyOrderLimit: 0,
    memberAnnualOrderLimit: 0,
  });
  assert.equal(unlimited.status, 200);
  const checkUnlimited = await memberCheck(env, {
    contact: 'dyn-limit@example.com',
    queryPassword: 'Dyn1',
    skuId: 'chatgpt-plus',
  });
  assert.equal(checkUnlimited.json.quotaEligible, true);
  assert.equal(checkUnlimited.json.quota.monthlyLimit, 0);
  assert.equal(checkUnlimited.json.quota.monthlyRemaining, null);
  assert.equal(checkUnlimited.json.quota.annualLimit, 0);
  assert.equal(checkUnlimited.json.quota.annualRemaining, null);
  assert.equal(checkUnlimited.json.pricingTier, 'member');
});

/* -------------------------------------------------------------------------- */
/* 汇总                                                                        */
/* -------------------------------------------------------------------------- */

console.log(`\n[member-quota-checkout-test] ${passed} passed, ${failed} failed`);
if (failed > 0) {
  for (const item of failures) {
    console.error(`\n[FAILED] ${item.name}`);
    console.error(item.error && item.error.stack ? item.error.stack : item.error);
  }
  process.exit(1);
}
