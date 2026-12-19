#!/usr/bin/env node
/**
 * workers/alipay-store-api 管理后台 Stage 1 隔离自测
 * ---------------------------------------------------------------------------
 * 零外部依赖、零真实网络请求：
 *   - node:sqlite 内存库模拟 Cloudflare D1，执行 migrations/0001+0002+0003；
 *   - MemoryKV 模拟 Cloudflare KV（记录 expirationTtl 供限流 TTL 断言）；
 *   - 覆盖：隐藏路径 /c/<CONSOLE_PATH> 路由与安全响应头、诱饵路径 404、
 *     CONSOLE_PATH 缺失/过短/非法字符、/api/health 不泄露控制台信息；
 *     同源放行、白名单 CORS、跨站 403、/api/redeem 兼容性；
 *     管理员鉴权 /api/admin/auth/verify、失败计数与 5 次锁定 429 + Retry-After、
 *     IP 哈希不落明文、成功后清零、全 /api/admin/* 共用计数、无 KV 内存兜底；
 *     控制台 summary / orders / memberships / order-detail 聚合与筛选搜索、
 *     既有写接口与别名闭环（人工单/商店会员/主站会员/退款/关单/库存）、
 *     生产红线保持不变。
 *
 * 运行：node workers/alipay-store-api/tests/console-test.mjs
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import worker from '../src/index.ts';
import { CONSOLE_HTML } from '../src/console-html.ts';
import {
  AUTH_LOCK_SECONDS,
  AUTH_MAX_FAILURES,
  CONSOLE_PATH_MIN_LENGTH,
  getAuthFailKey,
  getClientIp,
  getValidConsolePath,
  hashClientIp,
  timingSafeEqual,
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
    console.error(`        ${error && error.stack ? error.stack.split('\n').slice(0, 6).join('\n        ') : error}`);
  }
}

function section(title) {
  console.log(`\n== ${title} ==`);
}

const MIGRATION_0001_SQL = readFileSync(new URL('../migrations/0001_store_core.sql', import.meta.url), 'utf8');
const MIGRATION_0002_SQL = readFileSync(new URL('../migrations/0002_manual_trade_no_unique.sql', import.meta.url), 'utf8');
const MIGRATION_0003_SQL = readFileSync(new URL('../migrations/0003_membership_codes.sql', import.meta.url), 'utf8');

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
    /** @type {Map<string, { value: string, expiresAt: number }>} */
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
    const keys = [...this.store.keys()].filter((key) => key.startsWith(prefix)).sort();
    return { keys: keys.map((name) => ({ name })), list_complete: true, cursor: undefined };
  }
}

const ADMIN_TOKEN = 'console-test-admin-token-9f3a';
const CONSOLE_SLUG = 'console-secret_0123456789ABC';
const BASE = 'https://api.example.com';
const ALLOWED_ORIGIN = 'https://shop.example.com';
const EVIL_ORIGIN = 'https://evil.example.com';
const TEST_IP = '198.51.100.10';
const EXPECTED_CSP =
  "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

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

const adminHeaders = (token = ADMIN_TOKEN, ip = TEST_IP) => ({
  Authorization: `Bearer ${token}`,
  'CF-Connecting-IP': ip,
});

async function adminCall(env, path, body, options = {}) {
  const { token = ADMIN_TOKEN, ip = TEST_IP, origin, headers = {}, method = 'POST' } = options;
  return call(env, method, path, {
    headers: { ...adminHeaders(token, ip), ...headers },
    body,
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

function assertConsoleSecurityHeaders(res) {
  assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow, noarchive');
  assert.equal(res.headers.get('cache-control'), 'no-store, max-age=0');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('content-security-policy'), EXPECTED_CSP);
}

function assertPlain404(res) {
  assert.equal(res.status, 404, `期望 404，实际 ${res.status}：${res.text.slice(0, 160)}`);
  assert.equal(res.text, '404 Not Found');
  assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(res.headers.get('x-robots-tag'), null);
  assert.equal(res.headers.get('content-security-policy'), null);
  assert.equal(res.headers.get('x-frame-options'), null);
}

async function importStock(env, skuId, codes) {
  const res = await adminCall(env, '/api/admin/stock/import', { skuId, codes });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  return res.json;
}

async function manualOrder(env, { skuId, contact, requestId, quantity = 1 }) {
  const res = await call(env, 'POST', '/api/store/manual', {
    body: { skuId, quantity, contact, requestId },
  });
  assert.equal(res.status, 200, res.text);
  return res.json;
}

async function createSiteMembership(env, skuId, contact) {
  const res = await call(env, 'POST', '/api/orders/create', {
    body: { skuId, quantity: 1, bizType: 'membership', contact },
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.mode, 'demo');
  return res.json;
}

async function demoConfirm(env, orderNo, queryToken, options = {}) {
  const res = await call(env, 'POST', '/api/orders/demo-confirm', {
    body: { orderNo, token: queryToken },
    ...options,
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  return res.json;
}

/* -------------------------------------------------------------------------- */
/* 1. 隐藏路径与安全响应头                                                      */
/* -------------------------------------------------------------------------- */

section('1. 隐藏路径 /c/<CONSOLE_PATH> 与安全响应头');

await test('隐藏路径：GET /c/<slug> 与尾斜杠返回 CONSOLE_HTML 且安全头齐全', async () => {
  const env = makeEnv();
  const res = await call(env, 'GET', `/c/${CONSOLE_SLUG}`);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.text, CONSOLE_HTML);
  assertConsoleSecurityHeaders(res);
  assert.equal(res.headers.get('access-control-allow-origin'), null);

  const trailing = await call(env, 'GET', `/c/${CONSOLE_SLUG}/`);
  assert.equal(trailing.status, 200, trailing.text);
  assert.equal(trailing.text, CONSOLE_HTML);
  assertConsoleSecurityHeaders(trailing);

  // 环境变量首尾空白自动 trim；最短 16 位合法路径同样可访问
  const trimmedEnv = makeEnv({ CONSOLE_PATH: `  ${CONSOLE_SLUG}  ` });
  assert.equal((await call(trimmedEnv, 'GET', `/c/${CONSOLE_SLUG}`)).status, 200);
  const minSlug = 'abcdefghijklmnop'; // 16 chars
  assert.equal(minSlug.length, CONSOLE_PATH_MIN_LENGTH);
  const minEnv = makeEnv({ CONSOLE_PATH: minSlug });
  const minRes = await call(minEnv, 'GET', `/c/${minSlug}/`);
  assert.equal(minRes.status, 200, minRes.text);
  assertConsoleSecurityHeaders(minRes);
});

await test('诱饵路径与非 GET 一律普通 404，不泄露任何存在信号', async () => {
  const env = makeEnv();
  const decoys = [
    '/admin',
    '/admin/',
    '/console',
    '/console/',
    '/ops',
    '/c',
    '/c/',
    '/c/wrong',
    '/c/wrong/',
    `/c/${CONSOLE_SLUG}x`,
    `/c/${CONSOLE_SLUG}/extra`,
    `/c/${CONSOLE_SLUG}/`,
  ];
  for (const path of decoys) {
    if (path === `/c/${CONSOLE_SLUG}/`) continue; // 上面已断言 200
    assertPlain404(await call(env, 'GET', path));
  }
  // 非 GET 访问正确路径也 404
  for (const method of ['POST', 'PUT', 'DELETE', 'HEAD']) {
    const res = await call(env, method, `/c/${CONSOLE_SLUG}`);
    if (method === 'HEAD') {
      // 手工构造的 Request 在 worker.fetch 下不会自动剥离 HEAD 响应体，仅断言状态与头
      assert.equal(res.status, 404);
      assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8');
      assert.equal(res.headers.get('x-robots-tag'), null);
    } else {
      assertPlain404(res);
    }
  }
  // 隐藏路径不存在于 /api 路由中（不会被当 API 返回 JSON）
  const apiPath = await call(env, 'GET', '/api/console');
  assert.equal(apiPath.status, 404);
  assert.equal(apiPath.json && apiPath.json.code, 'NOT_FOUND');
});

await test('CONSOLE_PATH 未配置 / 过短 / 非法字符 → 404；校验函数边界正确', async () => {
  const invalidEnvs = [
    makeEnv({ CONSOLE_PATH: undefined }),
    makeEnv({ CONSOLE_PATH: '' }),
    makeEnv({ CONSOLE_PATH: '   ' }),
    makeEnv({ CONSOLE_PATH: 'short-slug' }),
    makeEnv({ CONSOLE_PATH: 'a'.repeat(CONSOLE_PATH_MIN_LENGTH - 1) }),
    makeEnv({ CONSOLE_PATH: 'valid-prefix-123!@#$' }),
    makeEnv({ CONSOLE_PATH: 'has space inside 123456' }),
    makeEnv({ CONSOLE_PATH: 'slash/inside/path/123456' }),
  ];
  for (const env of invalidEnvs) {
    assertPlain404(await call(env, 'GET', `/c/${CONSOLE_SLUG}`));
    const raw = String(env.CONSOLE_PATH ?? '');
    if (raw && !raw.includes('/')) {
      assertPlain404(await call(env, 'GET', `/c/${raw.trim() || 'x'}`));
    }
  }

  // 校验函数
  assert.equal(getValidConsolePath({ CONSOLE_PATH: `  ${CONSOLE_SLUG}  ` }), CONSOLE_SLUG);
  assert.equal(getValidConsolePath({ CONSOLE_PATH: 'a'.repeat(16) }), 'a'.repeat(16));
  assert.equal(getValidConsolePath({ CONSOLE_PATH: 'A-z_0-9'.repeat(3) }), 'A-z_0-9'.repeat(3));
  assert.equal(getValidConsolePath({ CONSOLE_PATH: 'a'.repeat(15) }), null);
  assert.equal(getValidConsolePath({ CONSOLE_PATH: `${'a'.repeat(16)}!` }), null);
  assert.equal(getValidConsolePath({ CONSOLE_PATH: `${'a'.repeat(16)} ` }), 'a'.repeat(16));
  assert.equal(getValidConsolePath({ CONSOLE_PATH: 'a'.repeat(257) }), null);
  assert.equal(getValidConsolePath({}), null);
  assert.equal(getValidConsolePath(null), null);
  assert.equal(getValidConsolePath(undefined), null);
  assert.equal(getValidConsolePath({ CONSOLE_PATH: 12345 }), null);

  // missing CONSOLE_PATH 时即便请求 16 位猜解路径也 404
  const unsetEnv = makeEnv({ CONSOLE_PATH: undefined });
  assertPlain404(await call(unsetEnv, 'GET', '/c/abcdefghijklmnop'));
});

await test('/api/health 不暴露 CONSOLE_PATH 或控制台存在信息', async () => {
  const env = makeEnv();
  const res = await call(env, 'GET', '/api/health');
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.ok(!res.text.includes(CONSOLE_SLUG), '健康检查不得包含 CONSOLE_PATH');
  assert.ok(!res.text.includes(ADMIN_TOKEN), '健康检查不得包含 ADMIN_TOKEN');
  assert.ok(!/console_path/i.test(res.text), '健康检查不得出现 CONSOLE_PATH 键名');
  const jsonText = JSON.stringify(res.json);
  assert.ok(!/console/i.test(jsonText), `健康检查 JSON 不应提及 console：${jsonText.slice(0, 200)}`);
  assert.ok(!Object.keys(res.json).some((key) => key.toLowerCase().includes('console')));
});

/* -------------------------------------------------------------------------- */
/* 2. 同源放行与跨域安全                                                        */
/* -------------------------------------------------------------------------- */

section('2. 同源兼容 / 白名单 CORS / 跨站 403');

await test('/api/health：无 Origin 与同源放行、白名单回显 ACAO、非法跨站 403 CORS_FORBIDDEN', async () => {
  const env = makeEnv();

  const noOrigin = await call(env, 'GET', '/api/health');
  assert.equal(noOrigin.status, 200);
  assert.equal(noOrigin.headers.get('access-control-allow-origin'), null);

  const sameOrigin = await call(env, 'GET', '/api/health', { origin: BASE });
  assert.equal(sameOrigin.status, 200, sameOrigin.text);
  assert.equal(sameOrigin.headers.get('access-control-allow-origin'), null);
  assert.equal(sameOrigin.headers.get('vary'), 'Origin');

  const allowed = await call(env, 'GET', '/api/health', { origin: ALLOWED_ORIGIN });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);

  const evil = await call(env, 'GET', '/api/health', { origin: EVIL_ORIGIN });
  assert.equal(evil.status, 403, evil.text);
  assert.equal(evil.json.ok, false);
  assert.equal(evil.json.code, 'CORS_FORBIDDEN');
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
});

await test('管理端接口：同源与白名单放行，跨站非白名单 403（且先于鉴权）', async () => {
  const env = makeEnv();

  const sameOriginVerify = await adminCall(env, '/api/admin/auth/verify', undefined, { origin: BASE });
  assert.equal(sameOriginVerify.status, 200, sameOriginVerify.text);

  const allowedVerify = await adminCall(env, '/api/admin/auth/verify', undefined, { origin: ALLOWED_ORIGIN });
  assert.equal(allowedVerify.status, 200, allowedVerify.text);
  assert.equal(allowedVerify.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);

  const evilVerify = await adminCall(env, '/api/admin/auth/verify', undefined, { origin: EVIL_ORIGIN });
  assertLegacyError(evilVerify, 403, 'CORS_FORBIDDEN');
  assert.equal(evilVerify.headers.get('access-control-allow-origin'), null);

  // 即使不带 token，跨站请求也在鉴权前被 403 拦截
  const evilSummary = await call(env, 'POST', '/api/admin/console/summary', {
    origin: EVIL_ORIGIN,
    body: {},
  });
  assertLegacyError(evilSummary, 403, 'CORS_FORBIDDEN');

  const evilOrders = await adminCall(env, '/api/admin/orders', {}, { origin: EVIL_ORIGIN });
  assert.equal(evilOrders.status, 403);
  assert.equal(evilOrders.json.code, 'CORS_FORBIDDEN');

  const evilAlias = await adminCall(env, '/api/admin/orders/confirm-paid', { orderId: 'SO-X' }, { origin: EVIL_ORIGIN });
  assert.equal(evilAlias.status, 403);
  assert.equal(evilAlias.json.code, 'CORS_FORBIDDEN');

  const evilHealth = await call(env, 'GET', '/api/health', { origin: EVIL_ORIGIN });
  assert.equal(evilHealth.status, 403);
  assert.equal(evilHealth.json.code, 'CORS_FORBIDDEN');

  // 隐藏控制台页面同样受来源限制
  const evilConsole = await call(env, 'GET', `/c/${CONSOLE_SLUG}`, { origin: EVIL_ORIGIN });
  assert.equal(evilConsole.status, 403);
  assert.equal(evilConsole.json.code, 'CORS_FORBIDDEN');
  const sameConsole = await call(env, 'GET', `/c/${CONSOLE_SLUG}`, { origin: BASE });
  assert.equal(sameConsole.status, 200);
  assertConsoleSecurityHeaders(sameConsole);
});

await test('OPTIONS 预检与 /api/redeem 兼容性保持', async () => {
  const env = makeEnv();

  const preflightSame = await call(env, 'OPTIONS', '/api/admin/console/summary', {
    origin: BASE,
    headers: { 'Access-Control-Request-Method': 'POST' },
  });
  assert.equal(preflightSame.status, 204);
  assert.equal(preflightSame.headers.get('access-control-allow-methods'), 'GET, POST, PUT, PATCH, DELETE, OPTIONS');

  const preflightAllowed = await call(env, 'OPTIONS', '/api/admin/console/summary', { origin: ALLOWED_ORIGIN });
  assert.equal(preflightAllowed.status, 204);
  assert.equal(preflightAllowed.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);

  const preflightEvil = await call(env, 'OPTIONS', '/api/admin/console/summary', { origin: EVIL_ORIGIN });
  assert.equal(preflightEvil.status, 403);
  assert.equal(preflightEvil.json.code, 'CORS_FORBIDDEN');

  const preflightNoOrigin = await call(env, 'OPTIONS', '/api/admin/console/summary');
  assert.equal(preflightNoOrigin.status, 204);

  // /api/redeem 保持旧行为：非法来源不返回 ACAO，但业务校验照常执行（非 CORS_FORBIDDEN）
  const evilRedeem = await call(env, 'POST', '/api/redeem', { origin: EVIL_ORIGIN, body: {} });
  assertLegacyError(evilRedeem, 400, 'MISSING_CODE');
  assert.equal(evilRedeem.headers.get('access-control-allow-origin'), null);
});

/* -------------------------------------------------------------------------- */
/* 3. 管理员鉴权与 IP 限流                                                      */
/* -------------------------------------------------------------------------- */

section('3. 管理员鉴权 /api/admin/auth/verify 与 IP 失败限流');

await test('鉴权成功返回最小信息（mode/service/time），绝不回显 token 或 IP', async () => {
  const env = makeEnv();
  const res = await adminCall(env, '/api/admin/auth/verify');
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.mode, 'demo');
  assert.equal(res.json.service, 'alipay-store-api');
  assert.ok(!Number.isNaN(Date.parse(res.json.time)), `time 应为合法时间：${res.json.time}`);
  assert.equal(res.json.token, undefined);
  assert.equal(res.json.authorization, undefined);
  assert.ok(!res.text.includes(ADMIN_TOKEN));
  assert.ok(!res.text.includes(CONSOLE_SLUG));
  assert.ok(!res.text.includes(TEST_IP));

  // Bearer 前缀大小写不敏感
  const lowerBearer = await call(env, 'POST', '/api/admin/auth/verify', {
    headers: { Authorization: `bearer ${ADMIN_TOKEN}`, 'CF-Connecting-IP': TEST_IP },
  });
  assert.equal(lowerBearer.status, 200, lowerBearer.text);
});

await test('失败 401 计数、5 次后 429 锁定 15 分钟、Retry-After 与 KV 仅存哈希', async () => {
  const env = makeEnv();
  const ip = '203.0.113.7';
  const expectedHash = createHash('sha256').update(ip).digest('hex').slice(0, 16);
  const failKey = getAuthFailKey(expectedHash);
  assert.equal(failKey, `auth_fail:${expectedHash}`);
  assert.equal(await hashClientIp(ip), expectedHash);

  // 前 5 次失败：401，计数从 1 递增到 5
  for (let i = 1; i <= 5; i += 1) {
    const res = await adminCall(env, '/api/admin/auth/verify', undefined, { token: 'wrong-token', ip });
    assertLegacyError(res, 401, 'UNAUTHORIZED');
    assert.equal(res.json.error, '管理员令牌无效或缺失');
    assert.equal(res.headers.get('retry-after'), null);
    assert.equal(env.STORE_KV.store.get(failKey)?.value, String(i));
  }
  assert.equal(AUTH_MAX_FAILURES, 5);
  assert.equal(AUTH_LOCK_SECONDS, 900);

  // KV 中只有哈希 key，不落明文 IP；TTL 约 900 秒
  for (const key of env.STORE_KV.store.keys()) {
    assert.ok(key.startsWith('auth_fail:'), `意外 KV key：${key}`);
    assert.ok(!key.includes(ip), `KV key 不得包含明文 IP：${key}`);
  }
  const entry = env.STORE_KV.store.get(failKey);
  const ttlMs = entry.expiresAt - Date.now();
  assert.ok(ttlMs > 890_000 && ttlMs <= 900_000, `TTL 应约为 900 秒，实际 ${ttlMs}ms`);

  // 第 6 次：错误 token → 429；正确 token 同样 429（锁定期内不校验令牌）
  const lockedWrong = await adminCall(env, '/api/admin/auth/verify', undefined, { token: 'wrong-token', ip });
  assertLegacyError(lockedWrong, 429, 'TOO_MANY_ATTEMPTS');
  assert.equal(lockedWrong.json.error, '尝试次数过多，请 15 分钟后再试');
  assert.equal(lockedWrong.headers.get('retry-after'), '900');

  const lockedGood = await adminCall(env, '/api/admin/auth/verify', undefined, { token: ADMIN_TOKEN, ip });
  assertLegacyError(lockedGood, 429, 'TOO_MANY_ATTEMPTS');
  assert.equal(lockedGood.json.error, '尝试次数过多，请 15 分钟后再试');
  assert.equal(lockedGood.headers.get('retry-after'), '900');
  assert.equal(env.STORE_KV.store.get(failKey)?.value, '5', '锁定期间不应继续累加计数');

  // 其他 IP 不受影响
  const otherIp = await adminCall(env, '/api/admin/auth/verify', undefined, { token: ADMIN_TOKEN, ip: '203.0.113.8' });
  assert.equal(otherIp.status, 200, otherIp.text);
  // 原 IP 仍锁定
  assertLegacyError(
    await adminCall(env, '/api/admin/auth/verify', undefined, { token: ADMIN_TOKEN, ip }),
    429,
    'TOO_MANY_ATTEMPTS'
  );
});

await test('X-Forwarded-For 取首段、缺省 IP 归为 local；鉴权成功后清零计数', async () => {
  const env = makeEnv();
  const ip = '203.0.113.20';
  const failKey = getAuthFailKey(await hashClientIp(ip));

  const viaXff = await call(env, 'POST', '/api/admin/auth/verify', {
    headers: { Authorization: 'Bearer nope', 'X-Forwarded-For': `${ip}, 10.0.0.9` },
  });
  assertLegacyError(viaXff, 401, 'UNAUTHORIZED');
  assert.equal(env.STORE_KV.store.get(failKey)?.value, '1');

  // 再失败 2 次（CF-Connecting-IP 同一 IP）
  for (let i = 0; i < 2; i += 1) {
    assertLegacyError(
      await adminCall(env, '/api/admin/auth/verify', undefined, { token: 'bad', ip }),
      401,
      'UNAUTHORIZED'
    );
  }
  assert.equal(env.STORE_KV.store.get(failKey)?.value, '3');

  // 成功鉴权清零
  const ok = await adminCall(env, '/api/admin/auth/verify', undefined, { token: ADMIN_TOKEN, ip });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(env.STORE_KV.store.has(failKey), false, '成功后应清除失败计数');

  // 清零后重新从 1 计数
  assertLegacyError(await adminCall(env, '/api/admin/auth/verify', undefined, { token: 'bad', ip }), 401, 'UNAUTHORIZED');
  assert.equal(env.STORE_KV.store.get(failKey)?.value, '1');

  // 无 IP 头 → local
  const envLocal = makeEnv();
  const localCall = await call(envLocal, 'POST', '/api/admin/auth/verify', { headers: { Authorization: 'Bearer bad' } });
  assertLegacyError(localCall, 401, 'UNAUTHORIZED');
  const localKey = getAuthFailKey(await hashClientIp('local'));
  assert.equal(envLocal.STORE_KV.store.get(localKey)?.value, '1');

  // IP 提取单元断言
  const reqXff = new Request('https://api.example.com/x', {
    headers: { 'X-Forwarded-For': ' 1.2.3.4 , 5.6.7.8' },
  });
  assert.equal(getClientIp(reqXff), '1.2.3.4');
  const reqCf = new Request('https://api.example.com/x', {
    headers: { 'CF-Connecting-IP': ' 9.9.9.9 ', 'X-Forwarded-For': '1.1.1.1' },
  });
  assert.equal(getClientIp(reqCf), '9.9.9.9');
  assert.equal(getClientIp(new Request('https://api.example.com/x')), 'local');
});

await test('全 /api/admin/* 共用同一 IP 计数器，锁定期内一律 429', async () => {
  const env = makeEnv();
  const ip = '203.0.113.30';

  for (let i = 0; i < 5; i += 1) {
    const r = await adminCall(env, '/api/admin/console/summary', {}, { token: 'bad', ip });
    assertLegacyError(r, 401, 'UNAUTHORIZED');
  }

  // 旧路径 /api/admin/stock/summary → legacy 错误结构
  const viaStock = await adminCall(env, '/api/admin/stock/summary', undefined, {
    token: ADMIN_TOKEN,
    ip,
    method: 'GET',
  });
  assertLegacyError(viaStock, 429, 'TOO_MANY_ATTEMPTS');
  assert.equal(viaStock.headers.get('retry-after'), '900');

  // 契约路径（/api/admin/orders、履约别名、/api/admin/fulfill）→ 无 ok 包装
  const viaOrders = await adminCall(env, '/api/admin/orders', {}, { token: ADMIN_TOKEN, ip });
  assertContractError(viaOrders, 429, 'TOO_MANY_ATTEMPTS');
  assert.equal(viaOrders.headers.get('retry-after'), '900');

  const viaAlias = await adminCall(env, '/api/admin/orders/confirm-paid', { orderId: 'SO-X' }, { token: ADMIN_TOKEN, ip });
  assertContractError(viaAlias, 429, 'TOO_MANY_ATTEMPTS');
  assert.equal(viaAlias.headers.get('retry-after'), '900');

  const viaFulfill = await adminCall(env, '/api/admin/fulfill', { orderId: 'SO-X', action: 'start' }, { token: ADMIN_TOKEN, ip });
  assertContractError(viaFulfill, 429, 'TOO_MANY_ATTEMPTS');
  assert.equal(viaFulfill.headers.get('retry-after'), '900');

  // 另一个 IP 的 console 接口正常
  const otherIp = await adminCall(env, '/api/admin/console/summary', {}, { token: ADMIN_TOKEN, ip: '203.0.113.31' });
  assert.equal(otherIp.status, 200, otherIp.text);
});

await test('无 KV 绑定时内存兜底限流按 env 隔离；无 ADMIN_TOKEN 返回 503 且不计数', async () => {
  const env = makeEnv({ STORE_KV: undefined });
  const ip = '203.0.113.40';
  for (let i = 0; i < 5; i += 1) {
    assertLegacyError(
      await adminCall(env, '/api/admin/auth/verify', undefined, { token: 'bad', ip }),
      401,
      'UNAUTHORIZED'
    );
  }
  const locked = await adminCall(env, '/api/admin/auth/verify', undefined, { token: ADMIN_TOKEN, ip });
  assertLegacyError(locked, 429, 'TOO_MANY_ATTEMPTS');
  assert.equal(locked.headers.get('retry-after'), '900');

  // 同 IP 在其他 env 不锁
  const otherEnv = makeEnv({ STORE_KV: undefined });
  const okOther = await adminCall(otherEnv, '/api/admin/auth/verify', undefined, { token: ADMIN_TOKEN, ip });
  assert.equal(okOther.status, 200, okOther.text);
  // 本 env 其他 IP 可正常通过（其余 4 次失败保留但未达阈值）
  const okOtherIp = await adminCall(env, '/api/admin/auth/verify', undefined, { token: ADMIN_TOKEN, ip: '203.0.113.41' });
  assert.equal(okOtherIp.status, 200, okOtherIp.text);

  // 未配置 ADMIN_TOKEN
  const noTokenEnv = makeEnv({ ADMIN_TOKEN: '' });
  const noCfg = await adminCall(noTokenEnv, '/api/admin/auth/verify', undefined, { token: 'anything' });
  assertLegacyError(noCfg, 503, 'ADMIN_NOT_CONFIGURED');
  assert.equal(noTokenEnv.STORE_KV.store.size, 0, '未配置 ADMIN_TOKEN 不应写入失败计数');

  const noTokenSummary = await adminCall(noTokenEnv, '/api/admin/console/summary', {});
  assertLegacyError(noTokenSummary, 503, 'ADMIN_NOT_CONFIGURED');
  assert.equal(noTokenEnv.STORE_KV.store.size, 0);
});

await test('GET 访问新接口返回 405 且不触发限流计数；timingSafeEqual 常量时间比较正确', async () => {
  const env = makeEnv();
  for (const path of [
    '/api/admin/auth/verify',
    '/api/admin/console/summary',
    '/api/admin/console/orders',
    '/api/admin/console/memberships',
    '/api/admin/console/order-detail',
  ]) {
    const r = await call(env, 'GET', path);
    assertLegacyError(r, 405, 'METHOD_NOT_ALLOWED');
  }
  const aliasGet = await call(env, 'GET', '/api/admin/orders/start');
  assertContractError(aliasGet, 405, 'METHOD_NOT_ALLOWED');
  assert.equal(env.STORE_KV.store.size, 0);

  assert.equal(timingSafeEqual('secret-token', 'secret-token'), true);
  assert.equal(timingSafeEqual('secret-token', 'secret-tokeN'), false);
  assert.equal(timingSafeEqual('secret-token', 'secret-token-extra'), false);
  assert.equal(timingSafeEqual('', ''), true);
  assert.equal(timingSafeEqual('', 'x'), false);
});

/* -------------------------------------------------------------------------- */
/* 4. 控制台聚合接口（共享种子数据）                                            */
/* -------------------------------------------------------------------------- */

async function seedConsoleEnv() {
  const env = makeEnv();

  // 库存：chatgpt-plus 5 条、store-pro 1 条、claude-pro 1 条
  await importStock(env, 'chatgpt-plus', ['CHAT-CODE-001', 'CHAT-CODE-002', 'CHAT-CODE-003', 'CHAT-CODE-004', 'CHAT-CODE-005']);
  await importStock(env, 'store-pro', ['SPRO-CODE-001']);
  await importStock(env, 'claude-pro', ['CLAUDE-CODE-001']);

  // 商店人工单 A：PENDING
  const a = await manualOrder(env, { skuId: 'chatgpt-plus', contact: 'wechat: buyer_alpha', requestId: 'req-console-A' });
  // 商店人工单 F：PENDING（claude-pro，用于按商品名搜索）
  const f = await manualOrder(env, { skuId: 'claude-pro', contact: 'qq: buyer_fox', requestId: 'req-console-F' });

  // 商店人工单 B：核款（旧 CLI note 凭据解析）→ start → complete
  const b = await manualOrder(env, { skuId: 'chatgpt-plus', contact: 'wechat: buyer_beta', requestId: 'req-console-B' });
  const bConfirm = await adminCall(env, '/api/admin/orders/confirm-paid', {
    orderId: b.orderId,
    note: '核对到账 ¥168.00；渠道 wechat；凭证 WX-CONSOLE-001',
    requestId: 'op-B-confirm',
  });
  assert.equal(bConfirm.status, 200, bConfirm.text);
  assert.equal(bConfirm.json.ok, undefined);
  assert.equal(bConfirm.json.action, 'confirm_paid');
  assert.equal(bConfirm.json.status, 'PAID');
  assert.equal(bConfirm.json.fulfillmentStatus, 'PENDING_FULFILLMENT');
  assert.equal(bConfirm.json.voucherCode, 'CHAT-CODE-001');
  assert.equal(bConfirm.json.paymentChannel, 'wechat');
  assert.equal(bConfirm.json.paymentReference, 'WX-CONSOLE-001');
  assert.equal(bConfirm.json.paidAmount, 168);
  assert.equal(bConfirm.json.tradeNo, 'WX-CONSOLE-001');
  assert.equal(bConfirm.json.paymentConfirmedBy, 'admin');
  assert.equal(bConfirm.json.idempotent, false);

  const bStart = await adminCall(env, '/api/admin/orders/start', {
    orderId: b.orderId,
    note: '开始代充',
    requestId: 'op-B-start',
  });
  assert.equal(bStart.status, 200, bStart.text);
  assert.equal(bStart.json.action, 'start');
  assert.equal(bStart.json.fulfillmentStatus, 'IN_PROGRESS');

  const bComplete = await adminCall(env, '/api/admin/orders/complete', {
    orderId: b.orderId,
    note: '已交付',
    requestId: 'op-B-complete',
  });
  assert.equal(bComplete.status, 200, bComplete.text);
  assert.equal(bComplete.json.action, 'complete');
  assert.equal(bComplete.json.fulfillmentStatus, 'COMPLETED');
  assert.equal(bComplete.json.idempotent, false);

  // 商店人工单 C：store-pro 核款即自动授予商店会员（COMPLETED）
  const c = await manualOrder(env, { skuId: 'store-pro', contact: 'wechat: buyer_gamma', requestId: 'req-console-C' });
  assert.equal(c.amount, 99);
  const cConfirm = await adminCall(env, '/api/admin/orders/confirm-paid', {
    orderId: c.orderId,
    note: '线下支付宝收款核对',
    requestId: 'op-C-confirm',
    receivedAmount: c.amount,
    channel: 'alipay',
    reference: 'ALI-CONSOLE-002',
  });
  assert.equal(cConfirm.status, 200, cConfirm.text);
  assert.equal(cConfirm.json.status, 'PAID');
  assert.equal(cConfirm.json.fulfillmentStatus, 'COMPLETED');
  assert.equal(cConfirm.json.fulfillmentKind, 'membership_annual');
  assert.equal(cConfirm.json.voucherCode, `SPRO-${c.orderId}`);
  assert.equal(cConfirm.json.member.active, true);
  assert.ok(cConfirm.json.member.expiresAt);
  assert.equal(cConfirm.json.paymentChannel, 'alipay');
  assert.equal(cConfirm.json.paymentReference, 'ALI-CONSOLE-002');

  // 商店人工单 D：核款 → 旧接口 /api/admin/fulfill start → 别名 after-sale
  const d = await manualOrder(env, { skuId: 'chatgpt-plus', contact: 'wechat: buyer_delta', requestId: 'req-console-D' });
  const dConfirm = await adminCall(env, '/api/admin/orders/confirm-paid', {
    orderId: d.orderId,
    note: '微信收款核对',
    requestId: 'op-D-confirm',
    receivedAmount: d.amount,
    channel: 'wechat',
    reference: 'WX-CONSOLE-003',
  });
  assert.equal(dConfirm.status, 200, dConfirm.text);
  assert.equal(dConfirm.json.voucherCode, 'CHAT-CODE-002');

  const dStart = await adminCall(env, '/api/admin/fulfill', {
    orderId: d.orderId,
    action: 'start',
    note: '开始代充',
    requestId: 'op-D-start',
  });
  assert.equal(dStart.status, 200, dStart.text);
  assert.equal(dStart.json.ok, undefined);
  assert.equal(dStart.json.action, 'start');
  assert.equal(dStart.json.fulfillmentStatus, 'IN_PROGRESS');

  const dAfter = await adminCall(env, '/api/admin/orders/after-sale', {
    orderId: d.orderId,
    note: '用户申请售后',
    requestId: 'op-D-after',
  });
  assert.equal(dAfter.status, 200, dAfter.text);
  assert.equal(dAfter.json.action, 'after_sale');
  assert.equal(dAfter.json.fulfillmentStatus, 'AFTER_SALE');
  assert.ok(dAfter.json.afterSaleAt);

  // 主站会员订单（demo）：M1 正常已付、M2 已兑换、M3 全额退款撤销、M4 已过期、M5 待支付
  const m1 = await createSiteMembership(env, 'pro-annual', 'wechat: member_one');
  const m1Paid = await demoConfirm(env, m1.orderNo, m1.queryToken);
  assert.equal(m1Paid.status, 'PAID');
  assert.equal(typeof m1Paid.activationCode, 'string');
  assert.equal(m1Paid.activationCode.startsWith('ECOM-PRO-'), true);

  const m2 = await createSiteMembership(env, 'pro-lifetime', 'wechat: member_two');
  const m2Paid = await demoConfirm(env, m2.orderNo, m2.queryToken);
  // 非法来源调用 /api/redeem 保持 200 且不回显 ACAO（兼容旧行为）
  const m2Redeem = await call(env, 'POST', '/api/redeem', {
    body: { code: m2Paid.activationCode },
    origin: EVIL_ORIGIN,
  });
  assert.equal(m2Redeem.status, 200, m2Redeem.text);
  assert.equal(m2Redeem.headers.get('access-control-allow-origin'), null);
  assert.equal(m2Redeem.json.ok, true);
  assert.equal(m2Redeem.json.tier, 'lifetime');
  assert.equal(m2Redeem.json.redeemCount, 1);

  const m3 = await createSiteMembership(env, 'pro-lifetime', 'wechat: member_three');
  const m3Paid = await demoConfirm(env, m3.orderNo, m3.queryToken);
  const m3Refund = await adminCall(env, '/api/admin/orders/refund', {
    orderNo: m3.orderNo,
    reason: '用户申请全额退款',
  });
  assert.equal(m3Refund.status, 200, m3Refund.text);
  assert.equal(m3Refund.json.ok, true);
  assert.equal(m3Refund.json.status, 'REFUNDED');
  assert.equal(m3Refund.json.refundStatus, 'SUCCESS');
  assert.equal(m3Refund.json.refundedAmount, '99.00');
  assert.equal(m3Refund.json.remainingRefundable, '0.00');

  const m4 = await createSiteMembership(env, 'pro-annual', 'wechat: member_four');
  const m4Paid = await demoConfirm(env, m4.orderNo, m4.queryToken);
  env.STORE_DB.db
    .prepare('UPDATE membership_codes SET expires_at = ? WHERE code = ?')
    .run('2020-01-01T00:00:00.000Z', m4Paid.activationCode);

  const m5 = await createSiteMembership(env, 'pro-lifetime', 'wechat: member_five');

  return {
    env,
    a,
    f,
    b,
    c,
    d,
    m1: { ...m1, code: m1Paid.activationCode, paid: m1Paid },
    m2: { ...m2, code: m2Paid.activationCode, paid: m2Paid },
    m3: { ...m3, code: m3Paid.activationCode, paid: m3Paid },
    m4: { ...m4, code: m4Paid.activationCode, paid: m4Paid },
    m5,
  };
}

let seededCache = null;
async function getSeeded() {
  if (!seededCache) seededCache = await seedConsoleEnv();
  return seededCache;
}

section('4. POST /api/admin/console/summary 汇总聚合');

await test('summary：商店订单/主站订单/会员/库存/健康一次聚合，数值与服务端一致', async () => {
  const s = await getSeeded();
  const res = await adminCall(s.env, '/api/admin/console/summary', {});
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.ok(!Number.isNaN(Date.parse(res.json.generatedAt)));

  assert.deepEqual(res.json.storeOrders, {
    total: 5,
    pendingManual: 2,
    pendingOnline: 0,
    paidPendingFulfillment: 0,
    inProgress: 0,
    completed: 2,
    afterSale: 1,
    refunded: 0,
    closed: 0,
    revoked: 0,
    receivedAmountCents: 43500,
    receivedAmount: 435,
  });

  assert.deepEqual(res.json.siteOrders, {
    total: 5,
    pending: 1,
    paid: 3,
    waitRestock: 0,
    refunded: 1,
    closed: 0,
    receivedAmountCents: 49700,
    receivedAmount: 497,
  });

  assert.deepEqual(res.json.memberships, {
    site: { total: 4, active: 2, redeemed: 1, revoked: 1, expired: 1 },
    store: { total: 1, active: 1, revoked: 0, expired: 0 },
  });

  // 库存：chatgpt-plus 5→3（B/D 各核销 1 条），store-pro / claude-pro 未动
  assert.equal(res.json.restockThreshold, 2);
  const stockBySku = new Map(res.json.stock.map((item) => [item.skuId, item]));
  const chat = stockBySku.get('chatgpt-plus');
  assert.ok(chat, '库存列表应包含 chatgpt-plus');
  assert.equal(chat.type, 'store');
  assert.ok(chat.name.includes('ChatGPT'));
  assert.equal(chat.kvRemaining, 3);
  assert.equal(chat.d1Remaining, 3);
  assert.equal(chat.remaining, 3);
  assert.equal(chat.lowStock, false);

  const spro = stockBySku.get('store-pro');
  assert.ok(spro);
  assert.equal(spro.kvRemaining, 1);
  assert.equal(spro.d1Remaining, 1);
  assert.equal(spro.remaining, 1);
  assert.equal(spro.lowStock, true);

  const claude = stockBySku.get('claude-pro');
  assert.ok(claude);
  assert.equal(claude.type, 'store');
  assert.equal(claude.kvRemaining, 1);
  assert.equal(claude.d1Remaining, 1);
  assert.equal(claude.remaining, 1);
  assert.equal(claude.lowStock, true);

  assert.equal(res.json.stockTotals.skuCount, res.json.stock.length);
  assert.ok(res.json.stock.length >= 10);
  assert.equal(res.json.stockTotals.lowStockCount, res.json.stock.filter((item) => item.lowStock === true).length);
  assert.equal(res.json.stockTotals.kvRemaining, 5);
  assert.equal(res.json.stockTotals.d1Remaining, 5);

  assert.deepEqual(res.json.health, {
    mode: 'demo',
    paymentConfigured: false,
    notifyUrlConfigured: false,
    onlineEnabled: false,
    confirmedSkus: [],
    storeDbConfigured: true,
    membershipDbConfigured: true,
  });

  assert.ok(!res.text.includes(ADMIN_TOKEN));
  assert.ok(!res.text.toLowerCase().includes(CONSOLE_SLUG.toLowerCase()));
  assert.ok(!/console_path|consolepath/i.test(res.text));
});

/* -------------------------------------------------------------------------- */
/* 5. POST /api/admin/console/orders 订单聚合                                    */
/* -------------------------------------------------------------------------- */

section('5. POST /api/admin/console/orders 订单聚合与筛选搜索');

await test('orders：合并 D1 商店订单与 KV 主站会员订单，字段完整且不泄露 queryToken', async () => {
  const s = await getSeeded();
  const res = await adminCall(s.env, '/api/admin/console/orders', {});
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.source, 'all');
  assert.equal(res.json.status, null);
  assert.equal(res.json.search, '');
  assert.equal(res.json.limit, 50);
  assert.equal(res.json.total, 10);
  assert.equal(res.json.returned, 10);
  assert.equal(res.json.orders.length, 10);
  assert.ok(!Number.isNaN(Date.parse(res.json.generatedAt)));

  // 按 createdAt 倒序（同毫秒允许相等）
  for (let i = 1; i < res.json.orders.length; i += 1) {
    const prev = Date.parse(res.json.orders[i - 1].createdAt);
    const cur = Date.parse(res.json.orders[i].createdAt);
    assert.ok(prev >= cur, `订单应按 createdAt 倒序：${res.json.orders[i - 1].orderNo} / ${res.json.orders[i].orderNo}`);
  }

  // 绝不泄露 queryToken / 管理员令牌
  for (const token of [
    s.a.queryToken,
    s.b.queryToken,
    s.c.queryToken,
    s.d.queryToken,
    s.m1.queryToken,
    s.m2.queryToken,
    s.m3.queryToken,
    s.m4.queryToken,
    s.m5.queryToken,
    ADMIN_TOKEN,
  ]) {
    assert.ok(!res.text.includes(token), '控制台订单列表不得泄露 queryToken 或 ADMIN_TOKEN');
  }

  const byNo = new Map(res.json.orders.map((o) => [o.orderNo, o]));

  // 商店订单 B：完整事件摘要 / 支付流水 / 凭证回执
  const storeB = byNo.get(s.b.orderId);
  assert.ok(storeB);
  assert.equal(storeB.source, 'store');
  assert.equal(storeB.orderId, s.b.orderId);
  assert.equal(storeB.skuId, 'chatgpt-plus');
  assert.equal(storeB.contact, 'wechat: buyer_beta');
  assert.equal(storeB.kind, 'manual');
  assert.equal(storeB.mode, 'manual');
  assert.equal(storeB.status, 'PAID');
  assert.equal(storeB.fulfillmentStatus, 'COMPLETED');
  assert.equal(storeB.fulfillmentKind, 'voucher_topup');
  assert.equal(storeB.quantity, 1);
  assert.equal(storeB.unitPrice, 168);
  assert.equal(storeB.amount, 168);
  assert.equal(storeB.currency, 'CNY');
  assert.equal(storeB.paymentRef, 'WX-CONSOLE-001');
  assert.equal(storeB.paymentChannel, 'wechat');
  assert.equal(storeB.paymentReference, 'WX-CONSOLE-001');
  assert.equal(storeB.voucherCode, 'CHAT-CODE-001');
  assert.ok(storeB.deliveredAt);
  assert.deepEqual(storeB.deliveryReceipt, {
    voucherCode: 'CHAT-CODE-001',
    deliveryCode: '',
    deliveredAt: storeB.deliveredAt,
  });
  assert.equal(storeB.hasAfterSale, false);
  assert.equal(storeB.events, undefined, '列表项不应携带完整事件数组');
  assert.deepEqual(storeB.eventSummary.actions, ['create_manual', 'confirm_paid', 'voucher_issued', 'start', 'complete']);
  assert.equal(storeB.eventSummary.count, 5);
  assert.equal(storeB.eventSummary.lastAction, 'complete');
  assert.equal(storeB.eventSummary.lastActor, 'admin');
  assert.equal(storeB.eventSummary.lastNote, '已交付');
  assert.ok(storeB.eventSummary.lastAt);

  // 商店订单 C：store-pro 会员
  const storeC = byNo.get(s.c.orderId);
  assert.ok(storeC);
  assert.equal(storeC.source, 'store');
  assert.equal(storeC.skuId, 'store-pro');
  assert.equal(storeC.amount, 99);
  assert.equal(storeC.status, 'PAID');
  assert.equal(storeC.fulfillmentStatus, 'COMPLETED');
  assert.equal(storeC.fulfillmentKind, 'membership_annual');
  assert.equal(storeC.paymentRef, 'ALI-CONSOLE-002');
  assert.equal(storeC.paymentChannel, 'alipay');
  assert.equal(storeC.voucherCode, `SPRO-${s.c.orderId}`);
  assert.equal(storeC.member.active, true);
  assert.ok(storeC.member.expiresAt);
  assert.equal(storeC.member.revokedAt, undefined);
  assert.equal(storeC.hasAfterSale, false);
  assert.deepEqual(storeC.eventSummary.actions, [
    'create_manual',
    'confirm_paid',
    'membership_granted',
  ]);

  // 商店订单 D：售后中
  const storeD = byNo.get(s.d.orderId);
  assert.ok(storeD);
  assert.equal(storeD.status, 'PAID');
  assert.equal(storeD.fulfillmentStatus, 'AFTER_SALE');
  assert.equal(storeD.hasAfterSale, true);
  assert.ok(storeD.afterSaleAt);
  assert.equal(storeD.paymentRef, 'WX-CONSOLE-003');
  assert.deepEqual(storeD.eventSummary.actions, ['create_manual', 'confirm_paid', 'voucher_issued', 'start', 'after_sale']);

  // 商店订单 A / F：待核款
  const storeA = byNo.get(s.a.orderId);
  assert.equal(storeA.status, 'PENDING');
  assert.equal(storeA.fulfillmentStatus, 'UNFULFILLED');
  assert.equal(storeA.contact, 'wechat: buyer_alpha');
  assert.equal(storeA.paymentRef, '');
  assert.deepEqual(storeA.eventSummary.actions, ['create_manual']);
  assert.equal(storeA.hasAfterSale, false);

  const storeF = byNo.get(s.f.orderId);
  assert.equal(storeF.skuId, 'claude-pro');
  assert.equal(storeF.contact, 'qq: buyer_fox');
  assert.equal(storeF.amount, 180);
  assert.equal(storeF.status, 'PENDING');

  // 主站会员订单 M2：已兑换
  const siteM2 = byNo.get(s.m2.orderNo);
  assert.ok(siteM2);
  assert.equal(siteM2.source, 'site');
  assert.equal(siteM2.orderId, s.m2.orderNo);
  assert.equal(siteM2.skuId, 'pro-lifetime');
  assert.equal(siteM2.contact, 'wechat: member_two');
  assert.equal(siteM2.amount, 99);
  assert.equal(siteM2.currency, 'CNY');
  assert.equal(siteM2.status, 'PAID');
  assert.equal(siteM2.mode, 'demo');
  assert.equal(siteM2.tradeNo, `DEMO-${s.m2.orderNo}`);
  assert.equal(siteM2.alipayTradeNo, `DEMO-${s.m2.orderNo}`);
  assert.equal(siteM2.activationCode, s.m2.code);
  assert.equal(siteM2.membership.code, s.m2.code);
  assert.equal(siteM2.membership.status, 'ACTIVE');
  assert.equal(siteM2.membership.tier, 'lifetime');
  assert.equal(siteM2.membership.redeemCount, 1);
  assert.ok(siteM2.membership.maskedCode.includes('****'));
  assert.notEqual(siteM2.membership.maskedCode, s.m2.code);
  assert.ok(siteM2.membership.redeemedAt);

  // 主站会员订单 M3：已退款 + 卡密撤销
  const siteM3 = byNo.get(s.m3.orderNo);
  assert.equal(siteM3.status, 'REFUNDED');
  assert.equal(siteM3.refundedAmount, 99);
  assert.equal(siteM3.membership.status, 'REVOKED');

  // 主站会员订单 M5：待支付，无卡密
  const siteM5 = byNo.get(s.m5.orderNo);
  assert.equal(siteM5.status, 'PENDING');
  assert.equal(siteM5.activationCode, '');
  assert.equal(siteM5.membership, null);
  assert.equal(siteM5.tradeNo, '');
});

await test('orders：source / status 筛选 + 多维模糊搜索 + limit 与非法参数', async () => {
  const s = await getSeeded();

  const storeOnly = await adminCall(s.env, '/api/admin/console/orders', { source: 'store' });
  assert.equal(storeOnly.status, 200, storeOnly.text);
  assert.equal(storeOnly.json.source, 'store');
  assert.equal(storeOnly.json.total, 5);
  assert.ok(storeOnly.json.orders.every((o) => o.source === 'store'));

  const siteOnly = await adminCall(s.env, '/api/admin/console/orders', { source: 'site' });
  assert.equal(siteOnly.json.total, 5);
  assert.ok(siteOnly.json.orders.every((o) => o.source === 'site'));

  const afterSale = await adminCall(s.env, '/api/admin/console/orders', { status: 'after_sale' });
  assert.equal(afterSale.json.status, 'AFTER_SALE');
  assert.equal(afterSale.json.total, 1);
  assert.equal(afterSale.json.orders[0].orderNo, s.d.orderId);
  assert.equal(afterSale.json.orders[0].source, 'store');

  const completed = await adminCall(s.env, '/api/admin/console/orders', { status: 'COMPLETED' });
  assert.equal(completed.json.total, 2);
  assert.deepEqual(completed.json.orders.map((o) => o.orderNo).sort(), [s.b.orderId, s.c.orderId].sort());

  const pending = await adminCall(s.env, '/api/admin/console/orders', { status: 'PENDING' });
  assert.equal(pending.json.total, 3);
  assert.deepEqual(pending.json.orders.map((o) => o.orderNo).sort(), [s.a.orderId, s.f.orderId, s.m5.orderNo].sort());

  const refunded = await adminCall(s.env, '/api/admin/console/orders', { status: 'REFUNDED' });
  assert.equal(refunded.json.total, 1);
  assert.equal(refunded.json.orders[0].orderNo, s.m3.orderNo);

  // 搜索：订单号
  const byOrderNo = await adminCall(s.env, '/api/admin/console/orders', { search: s.b.orderId });
  assert.equal(byOrderNo.json.total, 1);
  assert.equal(byOrderNo.json.orders[0].orderNo, s.b.orderId);

  // 搜索：微信 / QQ 联系方式（大小写不敏感）
  const byWechat = await adminCall(s.env, '/api/admin/console/orders', { search: 'BUYER_GAMMA' });
  assert.equal(byWechat.json.search, 'buyer_gamma');
  assert.equal(byWechat.json.total, 1);
  assert.equal(byWechat.json.orders[0].orderNo, s.c.orderId);

  const byContact = await adminCall(s.env, '/api/admin/console/orders', { search: 'qq: buyer_fox' });
  assert.equal(byContact.json.total, 1);
  assert.equal(byContact.json.orders[0].orderNo, s.f.orderId);

  // 搜索：支付流水号（主站支付宝流水 / 商店人工单凭证号）
  const byTradeNo = await adminCall(s.env, '/api/admin/console/orders', { search: `DEMO-${s.m1.orderNo}` });
  assert.equal(byTradeNo.json.total, 1);
  assert.equal(byTradeNo.json.orders[0].orderNo, s.m1.orderNo);

  const byStoreRef = await adminCall(s.env, '/api/admin/console/orders', { search: 'WX-CONSOLE-001' });
  assert.equal(byStoreRef.json.total, 1);
  assert.equal(byStoreRef.json.orders[0].orderNo, s.b.orderId);

  // 搜索：激活卡密 / 商店凭证码
  const byCode = await adminCall(s.env, '/api/admin/console/orders', { search: s.m2.code });
  assert.equal(byCode.json.total, 1);
  assert.equal(byCode.json.orders[0].orderNo, s.m2.orderNo);

  const byVoucher = await adminCall(s.env, '/api/admin/console/orders', { search: 'CHAT-CODE-001' });
  assert.equal(byVoucher.json.total, 1);
  assert.equal(byVoucher.json.orders[0].orderNo, s.b.orderId);

  // 搜索：商品名
  const byProduct = await adminCall(s.env, '/api/admin/console/orders', { search: 'Claude' });
  assert.equal(byProduct.json.total, 1);
  assert.equal(byProduct.json.orders[0].orderNo, s.f.orderId);

  // limit 截断但 total 保留总数
  const limited = await adminCall(s.env, '/api/admin/console/orders', { limit: 3 });
  assert.equal(limited.json.total, 10);
  assert.equal(limited.json.returned, 3);
  assert.equal(limited.json.orders.length, 3);

  // 非法参数
  assertLegacyError(await adminCall(s.env, '/api/admin/console/orders', { source: 'bogus' }), 400, 'INVALID_SOURCE');
  assertLegacyError(await adminCall(s.env, '/api/admin/console/orders', { source: 5 }), 400, 'INVALID_SOURCE');
  assertLegacyError(await adminCall(s.env, '/api/admin/console/orders', { status: 'BOGUS' }), 400, 'INVALID_STATUS');
  assertLegacyError(await adminCall(s.env, '/api/admin/console/orders', { search: 123 }), 400, 'INVALID_SEARCH');
  assertLegacyError(await adminCall(s.env, '/api/admin/console/orders', { limit: 0 }), 400, 'INVALID_LIMIT');
  assertLegacyError(await adminCall(s.env, '/api/admin/console/orders', { limit: 201 }), 400, 'INVALID_LIMIT');
  assertLegacyError(await adminCall(s.env, '/api/admin/console/orders', { limit: 'abc' }), 400, 'INVALID_LIMIT');
});

/* -------------------------------------------------------------------------- */
/* 6. POST /api/admin/console/memberships 会员聚合                               */
/* -------------------------------------------------------------------------- */

section('6. POST /api/admin/console/memberships 会员列表与筛选');

await test('memberships：主站卡密 + 商店会员全字段与订单/联系人关联', async () => {
  const s = await getSeeded();
  const res = await adminCall(s.env, '/api/admin/console/memberships', {});
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.type, 'all');
  assert.equal(res.json.status, null);
  assert.equal(res.json.search, '');
  assert.equal(res.json.limit, 100);
  assert.deepEqual(res.json.total, { siteCodes: 4, storeMemberships: 1 });
  assert.deepEqual(res.json.returned, { siteCodes: 4, storeMemberships: 1 });
  assert.equal(res.json.siteCodes.length, 4);
  assert.equal(res.json.storeMemberships.length, 1);
  assert.ok(!Number.isNaN(Date.parse(res.json.generatedAt)));

  for (const token of [s.m1.queryToken, s.m2.queryToken, s.m3.queryToken, s.m4.queryToken, ADMIN_TOKEN]) {
    assert.ok(!res.text.includes(token), '会员列表不得泄露 queryToken 或 ADMIN_TOKEN');
  }

  const siteByCode = new Map(res.json.siteCodes.map((item) => [item.code, item]));

  const c1 = siteByCode.get(s.m1.code);
  assert.ok(c1);
  assert.equal(c1.tier, 'annual');
  assert.equal(c1.skuId, 'pro-annual');
  assert.equal(c1.status, 'ACTIVE');
  assert.equal(c1.storedStatus, 'ACTIVE');
  assert.equal(c1.redeemCount, 0);
  assert.equal(c1.redeemedAt, null);
  assert.equal(c1.revokedAt, null);
  assert.equal(c1.orderId, s.m1.orderNo);
  assert.equal(c1.contact, 'wechat: member_one');
  assert.equal(c1.amount, 199);
  assert.equal(c1.alipayTradeNo, `DEMO-${s.m1.orderNo}`);
  assert.equal(c1.orderStatus, 'PAID');
  assert.equal(c1.orderMode, 'demo');
  assert.ok(c1.issuedAt);
  assert.ok(c1.orderCreatedAt);
  assert.ok(c1.orderPaidAt);
  assert.equal(c1.maskedCode, `ECOM-PRO-****-****-****-${s.m1.code.split('-').pop()}`);

  const c2 = siteByCode.get(s.m2.code);
  assert.equal(c2.tier, 'lifetime');
  assert.equal(c2.status, 'ACTIVE');
  assert.equal(c2.redeemCount, 1);
  assert.ok(c2.redeemedAt);
  assert.equal(c2.contact, 'wechat: member_two');
  assert.equal(c2.amount, 99);
  assert.equal(c2.orderId, s.m2.orderNo);
  assert.equal(c2.orderStatus, 'PAID');

  const c3 = siteByCode.get(s.m3.code);
  assert.equal(c3.status, 'REVOKED');
  assert.ok(c3.revokedAt);
  assert.equal(c3.revokeReason, '用户申请全额退款');
  assert.equal(c3.orderStatus, 'REFUNDED');
  assert.equal(c3.contact, 'wechat: member_three');

  const c4 = siteByCode.get(s.m4.code);
  assert.equal(c4.status, 'EXPIRED');
  assert.equal(c4.storedStatus, 'ACTIVE');
  assert.equal(c4.orderStatus, 'PAID');
  assert.equal(c4.contact, 'wechat: member_four');

  const sm = res.json.storeMemberships[0];
  assert.equal(sm.orderId, s.c.orderId);
  assert.equal(sm.skuId, 'store-pro');
  assert.equal(sm.active, true);
  assert.equal(sm.rawActive, true);
  assert.equal(sm.status, 'ACTIVE');
  assert.equal(sm.contact, 'wechat: buyer_gamma');
  assert.equal(sm.amount, 99);
  assert.equal(sm.alipayTradeNo, 'ALI-CONSOLE-002');
  assert.equal(sm.orderStatus, 'PAID');
  assert.equal(sm.orderFulfillmentStatus, 'COMPLETED');
  assert.ok(sm.startsAt);
  assert.ok(sm.expiresAt);
  assert.ok(sm.paidAt);
  assert.ok(Date.parse(sm.expiresAt) > Date.parse(sm.startsAt));
  assert.equal(sm.revokedAt, null);
});

await test('memberships：type / status 筛选、搜索、limit 与非法参数', async () => {
  const s = await getSeeded();

  const siteOnly = await adminCall(s.env, '/api/admin/console/memberships', { type: 'site' });
  assert.deepEqual(siteOnly.json.total, { siteCodes: 4, storeMemberships: 0 });
  assert.equal(siteOnly.json.siteCodes.length, 4);
  assert.equal(siteOnly.json.storeMemberships.length, 0);

  const storeOnly = await adminCall(s.env, '/api/admin/console/memberships', { type: 'store' });
  assert.deepEqual(storeOnly.json.total, { siteCodes: 0, storeMemberships: 1 });
  assert.equal(storeOnly.json.siteCodes.length, 0);
  assert.equal(storeOnly.json.storeMemberships.length, 1);

  const active = await adminCall(s.env, '/api/admin/console/memberships', { status: 'ACTIVE' });
  assert.deepEqual(active.json.total, { siteCodes: 2, storeMemberships: 1 });
  assert.deepEqual(active.json.siteCodes.map((item) => item.code).sort(), [s.m1.code, s.m2.code].sort());

  const redeemed = await adminCall(s.env, '/api/admin/console/memberships', { status: 'REDEEMED' });
  assert.deepEqual(redeemed.json.total, { siteCodes: 1, storeMemberships: 0 });
  assert.equal(redeemed.json.siteCodes[0].code, s.m2.code);

  const revoked = await adminCall(s.env, '/api/admin/console/memberships', { status: 'REVOKED' });
  assert.deepEqual(revoked.json.total, { siteCodes: 1, storeMemberships: 0 });
  assert.equal(revoked.json.siteCodes[0].code, s.m3.code);

  const expired = await adminCall(s.env, '/api/admin/console/memberships', { status: 'EXPIRED' });
  assert.deepEqual(expired.json.total, { siteCodes: 1, storeMemberships: 0 });
  assert.equal(expired.json.siteCodes[0].code, s.m4.code);

  // 搜索：联系人 / 卡密 / 商店流水
  const searchContact = await adminCall(s.env, '/api/admin/console/memberships', { search: 'member_two' });
  assert.deepEqual(searchContact.json.total, { siteCodes: 1, storeMemberships: 0 });
  assert.equal(searchContact.json.siteCodes[0].code, s.m2.code);

  const searchCode = await adminCall(s.env, '/api/admin/console/memberships', { search: s.m1.code });
  assert.deepEqual(searchCode.json.total, { siteCodes: 1, storeMemberships: 0 });
  assert.equal(searchCode.json.siteCodes[0].code, s.m1.code);

  const searchStoreContact = await adminCall(s.env, '/api/admin/console/memberships', { type: 'store', search: 'buyer_gamma' });
  assert.equal(searchStoreContact.json.storeMemberships.length, 1);
  assert.equal(searchStoreContact.json.storeMemberships[0].orderId, s.c.orderId);

  const searchStoreTrade = await adminCall(s.env, '/api/admin/console/memberships', { search: 'ALI-CONSOLE-002' });
  assert.deepEqual(searchStoreTrade.json.total, { siteCodes: 0, storeMemberships: 1 });
  assert.equal(searchStoreTrade.json.storeMemberships[0].orderId, s.c.orderId);

  const limited = await adminCall(s.env, '/api/admin/console/memberships', { limit: 2 });
  assert.deepEqual(limited.json.total, { siteCodes: 4, storeMemberships: 1 });
  assert.deepEqual(limited.json.returned, { siteCodes: 2, storeMemberships: 1 });
  assert.equal(limited.json.siteCodes.length, 2);

  assertLegacyError(await adminCall(s.env, '/api/admin/console/memberships', { type: 'bogus' }), 400, 'INVALID_TYPE');
  assertLegacyError(await adminCall(s.env, '/api/admin/console/memberships', { status: 'PAID' }), 400, 'INVALID_STATUS');
  assertLegacyError(await adminCall(s.env, '/api/admin/console/memberships', { limit: 0 }), 400, 'INVALID_LIMIT');
  assertLegacyError(await adminCall(s.env, '/api/admin/console/memberships', { limit: 501 }), 400, 'INVALID_LIMIT');
  assertLegacyError(await adminCall(s.env, '/api/admin/console/memberships', { search: [] }), 400, 'INVALID_SEARCH');
});

/* -------------------------------------------------------------------------- */
/* 7. POST /api/admin/console/order-detail 订单详情                              */
/* -------------------------------------------------------------------------- */

section('7. POST /api/admin/console/order-detail 订单详情');

await test('order-detail：商店订单（含事件流与商店会员）', async () => {
  const s = await getSeeded();

  const storeB = await adminCall(s.env, '/api/admin/console/order-detail', { orderId: s.b.orderId });
  assert.equal(storeB.status, 200, storeB.text);
  assert.equal(storeB.json.ok, true);
  assert.equal(storeB.json.source, 'store');
  assert.equal(storeB.json.orderId, s.b.orderId);
  assert.ok(!Number.isNaN(Date.parse(storeB.json.generatedAt)));
  assert.equal(storeB.json.order.orderId, s.b.orderId);
  assert.equal(storeB.json.order.skuId, 'chatgpt-plus');
  assert.equal(storeB.json.order.contact, 'wechat: buyer_beta');
  assert.equal(storeB.json.order.status, 'PAID');
  assert.equal(storeB.json.order.fulfillmentStatus, 'COMPLETED');
  assert.equal(storeB.json.order.voucherCode, 'CHAT-CODE-001');
  assert.equal(storeB.json.order.paymentChannel, 'wechat');
  assert.equal(storeB.json.order.paymentReference, 'WX-CONSOLE-001');
  assert.equal(storeB.json.order.requestId, 'req-console-B');
  assert.equal(storeB.json.membership, null);
  assert.deepEqual(storeB.json.events.map((e) => e.action), [
    'create_manual',
    'confirm_paid',
    'voucher_issued',
    'start',
    'complete',
  ]);
  assert.deepEqual(
    storeB.json.order.events.map((e) => e.action),
    storeB.json.events.map((e) => e.action)
  );
  const confirmEvent = storeB.json.events.find((e) => e.action === 'confirm_paid');
  assert.ok(confirmEvent);
  assert.equal(confirmEvent.actor, 'admin');
  assert.equal(confirmEvent.fromStatus, 'PENDING');
  assert.equal(confirmEvent.toStatus, 'PAID');
  assert.equal(confirmEvent.requestId, 'op-B-confirm');
  assert.equal(confirmEvent.detail.channel, 'wechat');
  assert.equal(confirmEvent.detail.reference, 'WX-CONSOLE-001');
  assert.equal(confirmEvent.detail.receivedAmountCents, 16800);
  assert.equal(confirmEvent.detail.expectedAmountCents, 16800);
  assert.ok(confirmEvent.createdAt);
  assert.ok(!storeB.text.includes(s.b.queryToken));

  const storeC = await adminCall(s.env, '/api/admin/console/order-detail', { orderId: s.c.orderId });
  assert.equal(storeC.status, 200, storeC.text);
  assert.equal(storeC.json.source, 'store');
  assert.equal(storeC.json.order.skuId, 'store-pro');
  assert.equal(storeC.json.order.status, 'PAID');
  assert.equal(storeC.json.order.fulfillmentStatus, 'COMPLETED');
  assert.ok(storeC.json.order.member);
  assert.equal(storeC.json.order.member.active, true);
  assert.equal(storeC.json.membership.orderId, s.c.orderId);
  assert.equal(storeC.json.membership.skuId, 'store-pro');
  assert.equal(storeC.json.membership.active, true);
  assert.equal(storeC.json.membership.rawActive, true);
  assert.equal(storeC.json.membership.status, 'ACTIVE');
  assert.equal(storeC.json.membership.expiresAt, storeC.json.order.member.expiresAt);
  assert.equal(storeC.json.membership.revokedAt, null);
});

await test('order-detail：主站 KV 会员订单（含卡密与退款记录，不暴露 queryToken）', async () => {
  const s = await getSeeded();

  const siteM2 = await adminCall(s.env, '/api/admin/console/order-detail', { orderId: s.m2.orderNo });
  assert.equal(siteM2.status, 200, siteM2.text);
  assert.equal(siteM2.json.ok, true);
  assert.equal(siteM2.json.source, 'site');
  assert.equal(siteM2.json.orderId, s.m2.orderNo);
  assert.equal(siteM2.json.order.status, 'PAID');
  assert.equal(siteM2.json.order.skuId, 'pro-lifetime');
  assert.equal(siteM2.json.order.contact, 'wechat: member_two');
  assert.equal(siteM2.json.order.activationCode, s.m2.code);
  assert.equal(siteM2.json.order.alipayTradeNo, `DEMO-${s.m2.orderNo}`);
  assert.equal(siteM2.json.order.membershipCode.code, s.m2.code);
  assert.equal(siteM2.json.order.membershipCode.redeemCount, 1);
  assert.equal(siteM2.json.order.membershipCode.tier, 'lifetime');
  assert.equal(siteM2.json.order.refundCount, 0);
  assert.deepEqual(siteM2.json.order.refunds, []);
  assert.equal(siteM2.json.membership.code, s.m2.code);
  assert.equal(siteM2.json.membership.status, 'ACTIVE');
  assert.deepEqual(siteM2.json.events, []);
  assert.equal(siteM2.json.order.queryToken, undefined);
  assert.ok(!siteM2.text.includes(s.m2.queryToken), '订单详情不得暴露 queryToken');
  assert.ok(!siteM2.text.includes(ADMIN_TOKEN));

  // 已退款订单包含退款记录与撤销后的卡密状态
  const siteM3 = await adminCall(s.env, '/api/admin/console/order-detail', { orderId: s.m3.orderNo });
  assert.equal(siteM3.status, 200, siteM3.text);
  assert.equal(siteM3.json.source, 'site');
  assert.equal(siteM3.json.order.status, 'REFUNDED');
  assert.equal(siteM3.json.order.refundCount, 1);
  assert.equal(siteM3.json.order.refunds.length, 1);
  assert.equal(siteM3.json.membership.status, 'REVOKED');
  assert.equal(siteM3.json.order.membershipCode.status, 'REVOKED');

  // 参数校验与 404
  assertLegacyError(await adminCall(s.env, '/api/admin/console/order-detail', {}), 400, 'MISSING_ORDER_ID');
  assertLegacyError(await adminCall(s.env, '/api/admin/console/order-detail', { orderId: '' }), 400, 'MISSING_ORDER_ID');
  assertLegacyError(await adminCall(s.env, '/api/admin/console/order-detail', { orderId: null }), 400, 'MISSING_ORDER_ID');
  assertLegacyError(await adminCall(s.env, '/api/admin/console/order-detail', { orderId: 123 }), 400, 'INVALID_ORDER_ID');
  assertLegacyError(
    await adminCall(s.env, '/api/admin/console/order-detail', { orderId: 'bad id!' }),
    400,
    'INVALID_ORDER_ID'
  );
  assertLegacyError(
    await adminCall(s.env, '/api/admin/console/order-detail', { orderId: 'NO-SUCH-ORDER-XYZ' }),
    404,
    'ORDER_NOT_FOUND'
  );
});

/* -------------------------------------------------------------------------- */
/* 8. 完整读写闭环                                                              */
/* -------------------------------------------------------------------------- */

section('8. 完整读写闭环：导入 → 人工单 → 核款/履约 → 会员 → 退款撤权 → 关单');

await test('商店人工单闭环：别名核款/履约、会员退款撤权、D1 人工单关闭与汇总一致', async () => {
  const env = makeEnv();
  const rwIp = '198.51.100.77';
  const opts = { ip: rwIp };

  await importStock(env, 'chatgpt-plus', ['RW-CODE-001', 'RW-CODE-002']);
  await importStock(env, 'store-pro', ['RW-PRO-001']);

  const a = await manualOrder(env, { skuId: 'chatgpt-plus', contact: 'wechat: rw_pending', requestId: 'req-rw-A' });
  const b = await manualOrder(env, { skuId: 'chatgpt-plus', contact: 'wechat: rw_buyer', requestId: 'req-rw-B' });
  const c = await manualOrder(env, { skuId: 'store-pro', contact: 'wechat: rw_member', requestId: 'req-rw-C' });

  // 初始 summary
  const before = await adminCall(env, '/api/admin/console/summary', {}, opts);
  assert.equal(before.status, 200, before.text);
  assert.equal(before.json.storeOrders.total, 3);
  assert.equal(before.json.storeOrders.pendingManual, 3);
  assert.equal(before.json.storeOrders.receivedAmountCents, 0);
  assert.equal(before.json.memberships.store.total, 0);
  const stockBefore = new Map(before.json.stock.map((item) => [item.skuId, item]));
  assert.equal(stockBefore.get('chatgpt-plus').remaining, 2);
  assert.equal(stockBefore.get('store-pro').remaining, 1);

  // 别名 confirm-paid → 旧 /api/admin/fulfill start → 别名 complete
  const bConfirm = await adminCall(
    env,
    '/api/admin/orders/confirm-paid',
    {
      orderId: b.orderId,
      note: '核对到账 168 元',
      receivedAmount: 168,
      channel: 'wechat',
      reference: 'RW-TRADE-001',
      requestId: 'op-rw-b-confirm',
    },
    opts
  );
  assert.equal(bConfirm.status, 200, bConfirm.text);
  assert.equal(bConfirm.json.action, 'confirm_paid');
  assert.equal(bConfirm.json.status, 'PAID');
  assert.equal(bConfirm.json.fulfillmentStatus, 'PENDING_FULFILLMENT');
  assert.equal(bConfirm.json.voucherCode, 'RW-CODE-001');

  const bStart = await adminCall(
    env,
    '/api/admin/fulfill',
    { orderId: b.orderId, action: 'start', note: '开始代充', requestId: 'op-rw-b-start' },
    opts
  );
  assert.equal(bStart.status, 200, bStart.text);
  assert.equal(bStart.json.action, 'start');
  assert.equal(bStart.json.fulfillmentStatus, 'IN_PROGRESS');

  // 幂等重放：同 requestId 不重复发码/加事件
  const bCompleteReplay = await adminCall(
    env,
    '/api/admin/orders/complete',
    { orderId: b.orderId, note: '已交付', requestId: 'op-rw-b-complete' },
    opts
  );
  assert.equal(bCompleteReplay.status, 200, bCompleteReplay.text);
  assert.equal(bCompleteReplay.json.fulfillmentStatus, 'COMPLETED');
  assert.equal(bCompleteReplay.json.idempotent, false);
  const bReplayAgain = await adminCall(
    env,
    '/api/admin/orders/complete',
    { orderId: b.orderId, note: '重复提交', requestId: 'op-rw-b-complete' },
    opts
  );
  assert.equal(bReplayAgain.status, 200, bReplayAgain.text);
  assert.equal(bReplayAgain.json.idempotent, true);
  assert.equal(bReplayAgain.json.fulfillmentStatus, 'COMPLETED');

  const bDetail = await adminCall(env, '/api/admin/console/order-detail', { orderId: b.orderId }, opts);
  assert.equal(bDetail.status, 200, bDetail.text);
  assert.deepEqual(bDetail.json.events.map((e) => e.action), [
    'create_manual',
    'confirm_paid',
    'voucher_issued',
    'start',
    'complete',
  ]);
  assert.equal(bDetail.json.order.voucherCode, 'RW-CODE-001');
  assert.equal(bDetail.json.order.paymentReference, 'RW-TRADE-001');

  let summary = await adminCall(env, '/api/admin/console/summary', {}, opts);
  assert.equal(summary.json.storeOrders.pendingManual, 2);
  assert.equal(summary.json.storeOrders.completed, 1);
  assert.equal(summary.json.storeOrders.receivedAmountCents, 16800);
  assert.equal(summary.json.storeOrders.receivedAmount, 168);
  let stockNow = new Map(summary.json.stock.map((item) => [item.skuId, item]));
  assert.equal(stockNow.get('chatgpt-plus').remaining, 1);
  assert.equal(stockNow.get('chatgpt-plus').kvRemaining, 1);
  assert.equal(stockNow.get('chatgpt-plus').d1Remaining, 1);

  // 核款 store-pro：自动授予商店会员
  const cConfirm = await adminCall(
    env,
    '/api/admin/orders/confirm-paid',
    {
      orderId: c.orderId,
      note: '门店收款核对',
      receivedAmount: c.amount,
      channel: 'wechat',
      reference: 'RW-PRO-REF',
      requestId: 'op-rw-c-confirm',
    },
    opts
  );
  assert.equal(cConfirm.status, 200, cConfirm.text);
  assert.equal(cConfirm.json.fulfillmentStatus, 'COMPLETED');
  assert.equal(cConfirm.json.member.active, true);

  summary = await adminCall(env, '/api/admin/console/summary', {}, opts);
  assert.equal(summary.json.storeOrders.receivedAmount, 267);
  assert.deepEqual(summary.json.memberships.store, { total: 1, active: 1, revoked: 0, expired: 0 });

  const membershipsActive = await adminCall(env, '/api/admin/console/memberships', { type: 'store' }, opts);
  assert.equal(membershipsActive.json.storeMemberships.length, 1);
  assert.equal(membershipsActive.json.storeMemberships[0].active, true);
  assert.equal(membershipsActive.json.storeMemberships[0].contact, 'wechat: rw_member');
  assert.equal(membershipsActive.json.storeMemberships[0].amount, 99);

  // 搜索闭环：新订单可按联系人/状态检索
  const ordersSearch = await adminCall(env, '/api/admin/console/orders', { search: 'rw_member' }, opts);
  assert.equal(ordersSearch.json.total, 1);
  assert.equal(ordersSearch.json.orders[0].orderNo, c.orderId);

  // 全额退款 store-pro：REFUNDED + 会员撤销
  const refund = await adminCall(
    env,
    '/api/admin/orders/refund',
    { orderNo: c.orderId, reason: '测试全额退款', outRequestNo: 'RF-RW-C-001' },
    opts
  );
  assert.equal(refund.status, 200, refund.text);
  assert.equal(refund.json.ok, true);
  assert.equal(refund.json.status, 'REFUNDED');
  assert.equal(refund.json.refundStatus, 'SUCCESS');
  assert.equal(refund.json.refundAmount, '99.00');
  assert.equal(refund.json.refundedAmount, '99.00');
  assert.equal(refund.json.remainingRefundable, '0.00');

  // 幂等重放
  const refundReplay = await adminCall(
    env,
    '/api/admin/orders/refund',
    { orderNo: c.orderId, reason: '测试全额退款', outRequestNo: 'RF-RW-C-001' },
    opts
  );
  assert.equal(refundReplay.status, 200, refundReplay.text);
  assert.equal(refundReplay.json.idempotent, true);
  assert.equal(refundReplay.json.status, 'REFUNDED');

  const membershipsRevoked = await adminCall(env, '/api/admin/console/memberships', { type: 'store' }, opts);
  assert.equal(membershipsRevoked.json.storeMemberships.length, 1);
  const smRevoked = membershipsRevoked.json.storeMemberships[0];
  assert.equal(smRevoked.active, false);
  assert.equal(smRevoked.rawActive, false);
  assert.equal(smRevoked.status, 'REVOKED');
  assert.ok(smRevoked.revokedAt);
  assert.equal(smRevoked.revokeReason, '测试全额退款');
  assert.equal(smRevoked.orderStatus, 'REFUNDED');

  const cDetail = await adminCall(env, '/api/admin/console/order-detail', { orderId: c.orderId }, opts);
  assert.equal(cDetail.json.order.status, 'REFUNDED');
  assert.equal(cDetail.json.membership.status, 'REVOKED');
  assert.equal(cDetail.json.membership.active, false);
  assert.ok(cDetail.json.events.some((e) => e.action === 'refund'));

  summary = await adminCall(env, '/api/admin/console/summary', {}, opts);
  assert.equal(summary.json.storeOrders.refunded, 1);
  assert.equal(summary.json.storeOrders.completed, 1);
  assert.equal(summary.json.storeOrders.receivedAmount, 168);
  assert.deepEqual(summary.json.memberships.store, { total: 1, active: 0, revoked: 1, expired: 0 });

  // 关闭 D1 人工待核款订单（KV 无订单 → D1 回退）
  const closeA = await adminCall(
    env,
    '/api/admin/orders/close',
    { orderNo: a.orderId, reason: '超时未付款' },
    opts
  );
  assert.equal(closeA.status, 200, closeA.text);
  assert.equal(closeA.json.ok, true);
  assert.equal(closeA.json.orderNo, a.orderId);
  assert.equal(closeA.json.status, 'CLOSED');
  assert.equal(closeA.json.alreadyClosed, false);
  assert.ok(closeA.json.closedAt);
  assert.equal(closeA.json.mode, 'manual');
  const rowA = env.STORE_DB.row('SELECT status, closed_at FROM store_orders WHERE order_id = ?', a.orderId);
  assert.equal(rowA.status, 'CLOSED');
  assert.equal(rowA.closed_at, closeA.json.closedAt);

  const closeAReplay = await adminCall(
    env,
    '/api/admin/orders/close',
    { orderNo: a.orderId, reason: '重复关闭' },
    opts
  );
  assert.equal(closeAReplay.status, 200, closeAReplay.text);
  assert.equal(closeAReplay.json.alreadyClosed, true);
  assert.equal(closeAReplay.json.closedAt, closeA.json.closedAt);

  const aDetail = await adminCall(env, '/api/admin/console/order-detail', { orderId: a.orderId }, opts);
  assert.equal(aDetail.json.order.status, 'CLOSED');
  const closedEvent = aDetail.json.events.find((e) => e.action === 'closed');
  assert.ok(closedEvent);
  assert.equal(closedEvent.note, '超时未付款');
  assert.equal(closedEvent.actor, 'admin');
  assert.equal(closedEvent.fromStatus, 'PENDING');
  assert.equal(closedEvent.toStatus, 'CLOSED');

  // 已支付订单禁止关闭；不存在订单 404
  assertLegacyError(
    await adminCall(env, '/api/admin/orders/close', { orderNo: b.orderId, reason: '尝试关闭已支付单' }, opts),
    409,
    'ORDER_PAID'
  );
  assertLegacyError(
    await adminCall(env, '/api/admin/orders/close', { orderNo: 'SO-NOT-EXIST-9999' }, opts),
    404,
    'ORDER_NOT_FOUND'
  );

  // 最终 summary
  const finalSummary = await adminCall(env, '/api/admin/console/summary', {}, opts);
  assert.equal(finalSummary.status, 200, finalSummary.text);
  assert.equal(finalSummary.json.storeOrders.total, 3);
  assert.equal(finalSummary.json.storeOrders.pendingManual, 0);
  assert.equal(finalSummary.json.storeOrders.completed, 1);
  assert.equal(finalSummary.json.storeOrders.refunded, 1);
  assert.equal(finalSummary.json.storeOrders.closed, 1);
  assert.equal(finalSummary.json.storeOrders.receivedAmountCents, 16800);
  assert.equal(finalSummary.json.storeOrders.receivedAmount, 168);
  assert.equal(finalSummary.json.siteOrders.total, 0);
  assert.equal(finalSummary.json.stockTotals.kvRemaining, 2);
  assert.equal(finalSummary.json.stockTotals.d1Remaining, 2);
  assert.equal(finalSummary.json.health.mode, 'demo');

  // 列表最终状态
  const ordersFinal = await adminCall(env, '/api/admin/console/orders', {}, opts);
  assert.equal(ordersFinal.json.total, 3);
  const byNo = new Map(ordersFinal.json.orders.map((o) => [o.orderNo, o]));
  assert.equal(byNo.get(a.orderId).status, 'CLOSED');
  assert.equal(byNo.get(b.orderId).fulfillmentStatus, 'COMPLETED');
  assert.equal(byNo.get(c.orderId).status, 'REFUNDED');

  const closedFilter = await adminCall(env, '/api/admin/console/orders', { status: 'CLOSED' }, opts);
  assert.equal(closedFilter.json.total, 1);
  assert.equal(closedFilter.json.orders[0].orderNo, a.orderId);

  // 兼容旧接口：/api/admin/orders 列表（无外层 ok 包装）与 /api/admin/stock/summary（旧格式）
  const legacyList = await adminCall(env, '/api/admin/orders', { orderId: b.orderId }, opts);
  assert.equal(legacyList.status, 200, legacyList.text);
  assert.equal(legacyList.json.ok, undefined);
  assert.equal(legacyList.json.orders.length, 1);
  assert.equal(legacyList.json.orders[0].orderId, b.orderId);
  assert.equal(legacyList.json.orders[0].events.length, 5);

  const legacyStock = await adminCall(env, '/api/admin/stock/summary', undefined, { ...opts, method: 'GET' });
  assert.equal(legacyStock.status, 200, legacyStock.text);
  assert.equal(legacyStock.json.ok, true);
  const legacyChat = legacyStock.json.stocks.find((item) => item.skuId === 'chatgpt-plus');
  assert.equal(legacyChat.remaining, 1);

  // 未鉴权访问旧写接口仍严格 401
  assertLegacyError(
    await adminCall(env, '/api/admin/stock/summary', undefined, { method: 'GET', token: 'wrong', ip: rwIp }),
    401,
    'UNAUTHORIZED'
  );
});

await test('主站 KV 订单闭环：关闭未支付订单、已支付拒绝关闭、退款与汇总同步', async () => {
  const env = makeEnv();
  const opts = { ip: '198.51.100.88' };

  const unpaid = await createSiteMembership(env, 'pro-annual', 'wechat: rw_site_unpaid');
  const closeRes = await adminCall(
    env,
    '/api/admin/orders/close',
    { orderNo: unpaid.orderNo, reason: '测试关闭主站订单' },
    opts
  );
  assert.equal(closeRes.status, 200, closeRes.text);
  assert.equal(closeRes.json.ok, true);
  assert.equal(closeRes.json.status, 'CLOSED');
  assert.equal(closeRes.json.alreadyClosed, false);
  assert.equal(closeRes.json.mode, 'demo');
  assert.ok(closeRes.json.closedAt);

  const kvOrder = JSON.parse(await env.STORE_KV.get(`order:${unpaid.orderNo}`));
  assert.equal(kvOrder.status, 'CLOSED');
  assert.equal(kvOrder.closedAt, closeRes.json.closedAt);

  const closeReplay = await adminCall(
    env,
    '/api/admin/orders/close',
    { orderNo: unpaid.orderNo, reason: '重复关闭' },
    opts
  );
  assert.equal(closeReplay.status, 200, closeReplay.text);
  assert.equal(closeReplay.json.alreadyClosed, true);
  assert.equal(closeReplay.json.closedAt, closeRes.json.closedAt);

  const detailClosed = await adminCall(env, '/api/admin/console/order-detail', { orderId: unpaid.orderNo }, opts);
  assert.equal(detailClosed.json.source, 'site');
  assert.equal(detailClosed.json.order.status, 'CLOSED');
  assert.equal(detailClosed.json.order.closedAt, closeRes.json.closedAt);
  assert.equal(detailClosed.json.membership, null);

  const paid = await createSiteMembership(env, 'pro-lifetime', 'wechat: rw_site_paid');
  await demoConfirm(env, paid.orderNo, paid.queryToken);

  assertLegacyError(
    await adminCall(env, '/api/admin/orders/close', { orderNo: paid.orderNo }, opts),
    409,
    'ORDER_PAID'
  );

  const refundRes = await adminCall(
    env,
    '/api/admin/orders/refund',
    { orderNo: paid.orderNo, reason: '测试主站退款' },
    opts
  );
  assert.equal(refundRes.status, 200, refundRes.text);
  assert.equal(refundRes.json.status, 'REFUNDED');

  const summary = await adminCall(env, '/api/admin/console/summary', {}, opts);
  assert.equal(summary.status, 200, summary.text);
  assert.equal(summary.json.siteOrders.total, 2);
  assert.equal(summary.json.siteOrders.pending, 0);
  assert.equal(summary.json.siteOrders.closed, 1);
  assert.equal(summary.json.siteOrders.refunded, 1);
  assert.equal(summary.json.siteOrders.paid, 0);
  assert.equal(summary.json.siteOrders.receivedAmountCents, 0);
  assert.equal(summary.json.siteOrders.receivedAmount, 0);
  assert.deepEqual(summary.json.memberships.site, { total: 1, active: 0, redeemed: 0, revoked: 1, expired: 0 });

  const orders = await adminCall(env, '/api/admin/console/orders', { source: 'site' }, opts);
  assert.equal(orders.json.total, 2);
  const closedItem = orders.json.orders.find((o) => o.orderNo === unpaid.orderNo);
  assert.equal(closedItem.status, 'CLOSED');
  assert.ok(closedItem.closedAt);
  const refundedItem = orders.json.orders.find((o) => o.orderNo === paid.orderNo);
  assert.equal(refundedItem.status, 'REFUNDED');
  assert.equal(refundedItem.membership.status, 'REVOKED');
});

/* -------------------------------------------------------------------------- */
/* 9. 生产红线保持不变                                                          */
/* -------------------------------------------------------------------------- */

section('9. 生产红线保持不变');

await test('生产环境：demo-confirm 403、mock-pay 404、未确认商店 SKU 403、演示码拒绝、健康检查不泄露控制台', async () => {
  const prodEnv = makeEnv({
    ENVIRONMENT: 'production',
    PAYMENT_MODE: 'production',
    ALIPAY_ENV: 'production',
    PUBLIC_STORE_ONLINE_ENABLED: 'false',
    STORE_ONLINE_CONFIRMED_SKUS: '',
  });

  assertLegacyError(
    await call(prodEnv, 'POST', '/api/orders/demo-confirm', {
      body: { orderNo: 'EC20260101000000TEST', token: 'x' },
    }),
    403,
    'DEMO_DISABLED'
  );
  assertLegacyError(
    await call(prodEnv, 'POST', '/api/orders/mock-pay', {
      body: { orderNo: 'EC20260101000000TEST', token: 'x' },
    }),
    404,
    'MOCK_DISABLED'
  );
  assertLegacyError(
    await call(prodEnv, 'POST', '/api/orders/create', {
      body: { skuId: 'chatgpt-plus', quantity: 1 },
    }),
    403,
    'ONLINE_SKU_NOT_CONFIRMED'
  );
  assertLegacyError(
    await call(prodEnv, 'POST', '/api/redeem', { body: { code: 'DEMO-ECOM-2026' } }),
    400,
    'DEMO_CODE_NOT_ACCEPTED'
  );

  const health = await call(prodEnv, 'GET', '/api/health');
  assert.equal(health.status, 200, health.text);
  assert.equal(health.json.mode, 'production');
  assert.ok(!health.text.includes(CONSOLE_SLUG));
  assert.ok(!/console/i.test(JSON.stringify(health.json)));

  // 隐藏路径与管理端鉴权在生产配置下同样生效
  const consoleRes = await call(prodEnv, 'GET', `/c/${CONSOLE_SLUG}`);
  assert.equal(consoleRes.status, 200);
  assertConsoleSecurityHeaders(consoleRes);
  assertLegacyError(
    await adminCall(prodEnv, '/api/admin/auth/verify', undefined, { token: 'wrong', ip: '203.0.113.99' }),
    401,
    'UNAUTHORIZED'
  );
  const verify = await adminCall(prodEnv, '/api/admin/auth/verify', undefined, { token: ADMIN_TOKEN, ip: '203.0.113.99' });
  assert.equal(verify.status, 200, verify.text);
  assert.equal(verify.json.mode, 'production');
});

/* -------------------------------------------------------------------------- */
/* 汇总                                                                        */
/* -------------------------------------------------------------------------- */

console.log(`\n[console-test] ${passed} passed, ${failed} failed`);
if (failed > 0) {
  for (const f of failures) {
    console.error(`- ${f.name}`);
  }
  process.exit(1);
}
