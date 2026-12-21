#!/usr/bin/env node
/**
 * Store v2 Stage 1 测试共享辅助（仅测试使用）
 * ---------------------------------------------------------------------------
 * - 加载 0001–0010 全量迁移，使用 node:sqlite 内存库模拟 D1 + MemoryKV
 * - 统一 call / adminCall / 注册登录会话 / 种子商品 / 多商品下单支付辅助
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import worker from '../src/index.ts';

function loadMigration(name) {
  return readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
}

export const MIGRATIONS = {
  '0001': loadMigration('0001_store_core.sql'),
  '0002': loadMigration('0002_manual_trade_no_unique.sql'),
  '0003': loadMigration('0003_membership_codes.sql'),
  '0004': loadMigration('0004_store_catalog_promo.sql'),
  '0005': loadMigration('0005_store_contact_lookup_and_terms.sql'),
  '0006': loadMigration('0006_member_quota_and_checkout.sql'),
  '0007': loadMigration('0007_spu_multi_sku.sql'),
  '0008': loadMigration('0008_upstream_sourcing_and_feishu_notify.sql'),
  '0009': loadMigration('0009_ai_ops_multi_sources.sql'),
  '0010': loadMigration('0010_store_accounts_cart.sql'),
  '0011': loadMigration('0011_inventory_mode_and_heartbeat.sql'),
};

export const FULL_SQL = Object.values(MIGRATIONS).join('\n');
export const PRE_0010_SQL = ['0001', '0002', '0003', '0004', '0005', '0006', '0007', '0008', '0009']
  .map((key) => MIGRATIONS[key])
  .join('\n');
export const PRE_0011_SQL = ['0001', '0002', '0003', '0004', '0005', '0006', '0007', '0008', '0009', '0010']
  .map((key) => MIGRATIONS[key])
  .join('\n');

export function normalizeBindValue(value) {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

export class SqliteStatement {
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

export class SqliteD1 {
  constructor(sql = FULL_SQL) {
    this.db = new DatabaseSync(':memory:');
    if (sql) this.db.exec(sql);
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

export class MemoryKV {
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

export const ADMIN_TOKEN = 'quota-admin-secret-token-2026';
export const BASE = 'https://api.example.com';
export const ALLOWED_ORIGIN = 'https://shop.example.com';
export const EVIL_ORIGIN = 'https://evil.example.com';
export const DEFAULT_IP = '198.51.100.20';
export const DEFAULT_PASSWORD = ['Store', 'Test', '1234'].join('');

export function makeEnv(overrides = {}) {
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

export async function call(env, method, path, options = {}) {
  const { body, headers = {}, origin, cookie, bearer } = options;
  const init = { method, headers: { ...headers } };
  if (origin) init.headers.Origin = origin;
  if (cookie) init.headers.Cookie = cookie;
  if (bearer) init.headers.Authorization = `Bearer ${bearer}`;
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

export async function adminCall(env, path, body, options = {}) {
  const { token = ADMIN_TOKEN, ip = DEFAULT_IP, method = 'POST', origin } = options;
  return call(env, method, path, {
    headers: { Authorization: `Bearer ${token}`, 'CF-Connecting-IP': ip },
    body,
    origin,
  });
}

export function getSetCookies(res) {
  if (typeof res.headers.getSetCookie === 'function') return res.headers.getSetCookie();
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

export function cookiePairFromResponse(res, name = '__Host-store_session') {
  for (const raw of getSetCookies(res)) {
    const pair = raw.split(';')[0].trim();
    if (pair.startsWith(`${name}=`)) return pair;
  }
  return '';
}

export async function registerUser(env, email = 'user@example.com', options = {}) {
  const { password = DEFAULT_PASSWORD, ip = DEFAULT_IP, extra = {}, origin, mode } = options;
  const res = await call(env, 'POST', '/api/store/auth/register', {
    body: { email, password, ...extra },
    origin,
    headers: { 'CF-Connecting-IP': ip },
  });
  const cookie = cookiePairFromResponse(res);
  const token = res.json && typeof res.json.sessionToken === 'string' ? res.json.sessionToken : '';
  const authMode = mode || (token ? 'bearer' : 'cookie');
  return {
    res,
    email,
    password,
    cookie,
    token,
    mode: authMode,
    userId: res.json && res.json.user ? res.json.user.userId : '',
  };
}

export async function loginUser(env, email, password = DEFAULT_PASSWORD, options = {}) {
  const { ip = DEFAULT_IP, origin } = options;
  const res = await call(env, 'POST', '/api/store/auth/login', {
    body: { email, password },
    origin,
    headers: { 'CF-Connecting-IP': ip },
  });
  const cookie = cookiePairFromResponse(res);
  const token = res.json && typeof res.json.sessionToken === 'string' ? res.json.sessionToken : '';
  return { res, cookie, token, mode: token ? 'bearer' : 'cookie' };
}

export async function seedOnlineProduct(
  env,
  skuId = 'chatgpt-plus',
  priceCents = 16800,
  memberPriceCents = 13800,
  extra = {}
) {
  const payload = {
    skuId,
    name: `测试商品 ${skuId}`,
    priceCents,
    memberPriceCents,
    checkoutMode: 'online',
    fulfillmentKind: 'voucher_topup',
    active: true,
    ...extra,
  };
  const res = await adminCall(env, '/api/admin/products/upsert', payload);
  assert.equal(res.status, 200, res.text);
  const stockRes = await adminCall(env, '/api/admin/stock/import', {
    skuId,
    codes: Array.from({ length: 40 }, (_, i) => `VOUCHER-${skuId}-${i + 1}`),
  });
  assert.equal(stockRes.status, 200, stockRes.text);
}

export async function createAndPayOnline(env, body) {
  const created = await call(env, 'POST', '/api/orders/create', { body });
  assert.equal(created.status, 200, created.text);
  const paid = await call(env, 'POST', '/api/orders/demo-confirm', {
    body: { orderNo: created.json.orderNo, token: created.json.queryToken },
  });
  assert.equal(paid.status, 200, paid.text);
  return { created: created.json, paid: paid.json };
}

export async function setAdminSettings(env, settings, options = {}) {
  const res = await adminCall(env, '/api/admin/settings/update', settings, options);
  assert.equal(res.status, 200, res.text);
  return res.json;
}
