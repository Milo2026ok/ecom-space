#!/usr/bin/env node
/**
 * 商店 v2 账号体系自测：
 * - 注册 / 登录 / 登出 / 会话查询（Cookie 模式与 Bearer 模式）
 * - 密码策略、PBKDF2 100000 次存储、弱密码/非法邮箱/重复邮箱
 * - 登录失败统一 401、5 次锁定 429 + Retry-After、注册 IP 限流
 * - 修改密码（吊销其他会话保留当前）、重置密码（devCode、吊销全部会话）
 * - 邮箱验证码：错误 5 次作废、一次性消费、60s 冷却、require_email_verification 开关
 * - 账号禁用 403 ACCOUNT_DISABLED、审计事件落库
 */

import assert from 'node:assert/strict';

import {
  call,
  makeEnv,
  registerUser,
  loginUser,
  getSetCookies,
  cookiePairFromResponse,
  DEFAULT_IP,
  DEFAULT_PASSWORD,
} from './store-v2-test-helpers.mjs';
import {
  issueEmailCode,
  verifyStorePassword,
  PASSWORD_ITERATIONS,
  SESSION_COOKIE_NAME,
} from '../src/accounts.ts';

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

const NEW_PASSWORD = ['NewPass', '2026'].join('');

section('1. 注册 / 会话 / Cookie 属性');

await test('注册成功：返回用户/会员/额度，写入 PBKDF2 100000 哈希，下发 __Host Cookie', async () => {
  const env = makeEnv();
  const res = await call(env, 'POST', '/api/store/auth/register', {
    body: { email: 'Alice@Example.com', password: DEFAULT_PASSWORD, displayName: '小爱' },
    headers: { 'CF-Connecting-IP': DEFAULT_IP },
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.authenticated, true);
  assert.equal(res.json.cookieMode, 'cookie');
  assert.equal(res.json.user.email, 'Alice@Example.com');
  assert.equal(res.json.user.displayName, '小爱');
  assert.equal(res.json.user.emailVerified, false);
  assert.equal(res.json.membership.active, false);
  assert.equal(typeof res.json.expiresAt, 'string');
  assert.equal(res.json.quota.monthly.limit, 3);
  assert.equal(res.json.quota.annual.limit, 18);
  assert.equal(res.json.sessionToken, undefined);

  const rawCookies = getSetCookies(res);
  assert.equal(rawCookies.length, 1);
  const cookie = rawCookies[0];
  assert.ok(cookie.startsWith(`${SESSION_COOKIE_NAME}=`));
  assert.match(cookie, /Path=\//);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Max-Age=2592000/);

  const row = env.STORE_DB.row("SELECT * FROM store_users WHERE email_norm = 'alice@example.com'");
  assert.ok(row);
  assert.equal(row.email_raw, 'Alice@Example.com');
  assert.equal(row.status, 'active');
  assert.equal(row.failed_login_count, 0);
  assert.equal(Number(row.password_iterations), PASSWORD_ITERATIONS);
  assert.equal(PASSWORD_ITERATIONS, 100000);
  assert.ok(!String(row.password_hash).includes(DEFAULT_PASSWORD));
  assert.equal(
    await verifyStorePassword(DEFAULT_PASSWORD, row.password_salt, row.password_hash, Number(row.password_iterations)),
    true
  );
  assert.equal(
    await verifyStorePassword('WrongPass123', row.password_salt, row.password_hash, Number(row.password_iterations)),
    false
  );

  // 会话落库且只存 token 哈希
  const token = cookiePairFromResponse(res).slice(`${SESSION_COOKIE_NAME}=`.length);
  const sessionRow = env.STORE_DB.row('SELECT * FROM store_sessions WHERE user_id = ?', row.user_id);
  assert.ok(sessionRow);
  assert.notEqual(sessionRow.token_hash, token);
  assert.equal(sessionRow.revoked_at, null);
});

await test('注册后带 Cookie 查询会话：authenticated=true 且返回用户/会员/额度', async () => {
  const env = makeEnv();
  const reg = await registerUser(env, 'session@example.com');
  assert.equal(reg.res.status, 200, reg.res.text);
  const res = await call(env, 'GET', '/api/store/auth/session', { cookie: reg.cookie });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.authenticated, true);
  assert.equal(res.json.cookieMode, 'cookie');
  assert.equal(res.json.user.userId, reg.userId);
  assert.equal(res.json.user.email, 'session@example.com');
  assert.equal(res.json.membership.active, false);
  assert.equal(res.json.membership.quota.monthly.limit, 3);
  assert.equal(typeof res.json.expiresAt, 'string');
  assert.equal(typeof res.json.user.createdAt, 'string');
});

await test('未登录查询会话：200 authenticated=false', async () => {
  const env = makeEnv();
  const res = await call(env, 'GET', '/api/store/auth/session');
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.json, { ok: true, authenticated: false, cookieMode: 'cookie' });
});

await test('Bearer 模式：返回 sessionToken 且不设 Cookie；Cookie 被忽略；cookie 模式 Bearer 被忽略', async () => {
  const bearerEnv = makeEnv({ STORE_COOKIE_MODE: 'bearer' });
  const reg = await registerUser(bearerEnv, 'bearer@example.com');
  assert.equal(reg.res.status, 200, reg.res.text);
  assert.equal(reg.res.json.cookieMode, 'bearer');
  assert.equal(typeof reg.token, 'string');
  assert.ok(reg.token.length >= 32);
  assert.equal(getSetCookies(reg.res).length, 0);
  assert.equal(reg.cookie, '');

  const withBearer = await call(bearerEnv, 'GET', '/api/store/auth/session', { bearer: reg.token });
  assert.equal(withBearer.status, 200, withBearer.text);
  assert.equal(withBearer.json.authenticated, true);
  assert.equal(withBearer.json.cookieMode, 'bearer');
  assert.equal(withBearer.json.user.email, 'bearer@example.com');

  const withCookie = await call(bearerEnv, 'GET', '/api/store/auth/session', {
    cookie: `${SESSION_COOKIE_NAME}=${reg.token}`
  });
  assert.equal(withCookie.json.authenticated, false);

  // cookie 模式只认 Cookie
  const cookieEnv = makeEnv();
  const reg2 = await registerUser(cookieEnv, 'cookie@example.com');
  const cookieToken = reg2.cookie.slice(`${SESSION_COOKIE_NAME}=`.length);
  const bearerIgnored = await call(cookieEnv, 'GET', '/api/store/auth/session', { bearer: cookieToken });
  assert.equal(bearerIgnored.json.authenticated, false);
  const cookieOk = await call(cookieEnv, 'GET', '/api/store/auth/session', { cookie: reg2.cookie });
  assert.equal(cookieOk.json.authenticated, true);
});

section('2. 注册校验与重复邮箱');

await test('非法邮箱 400 INVALID_EMAIL；弱密码 400 WEAK_PASSWORD', async () => {
  const env = makeEnv();
  const badEmails = ['', 'not-an-email', 'a@b', 'a b@example.com', 'a@example.c', `${'a'.repeat(250)}@example.com`];
  for (const email of badEmails) {
    const res = await call(env, 'POST', '/api/store/auth/register', {
      body: { email, password: DEFAULT_PASSWORD },
      headers: { 'CF-Connecting-IP': DEFAULT_IP },
    });
    assert.equal(res.status, 400, `${email} -> ${res.text}`);
    assert.equal(res.json.code, 'INVALID_EMAIL');
  }
  const weak = ['short1', 'alllettersonly', '1234567890', 'has space 123', 'password123', 'x'.repeat(65) + '1'];
  for (const password of weak) {
    const res = await call(env, 'POST', '/api/store/auth/register', {
      body: { email: 'weak@example.com', password },
      headers: { 'CF-Connecting-IP': DEFAULT_IP },
    });
    assert.equal(res.status, 400, `${JSON.stringify(password)} -> ${res.text}`);
    assert.equal(res.json.code, 'WEAK_PASSWORD');
  }
  // 常见弱密码表
  const common = await call(env, 'POST', '/api/store/auth/register', {
    body: { email: 'weak@example.com', password: 'Qwerty123' },
    headers: { 'CF-Connecting-IP': DEFAULT_IP },
  });
  assert.equal(common.status, 400);
  assert.equal(common.json.code, 'WEAK_PASSWORD');
  // 未写入任何用户
  assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM store_users').c, 0);
});

await test('重复邮箱 409 EMAIL_ALREADY_REGISTERED（大小写不敏感）', async () => {
  const env = makeEnv();
  const first = await registerUser(env, 'dup@example.com');
  assert.equal(first.res.status, 200);
  const second = await call(env, 'POST', '/api/store/auth/register', {
    body: { email: 'DUP@Example.com', password: DEFAULT_PASSWORD },
    headers: { 'CF-Connecting-IP': DEFAULT_IP },
  });
  assert.equal(second.status, 409, second.text);
  assert.equal(second.json.ok, false);
  assert.equal(second.json.code, 'EMAIL_ALREADY_REGISTERED');
  assert.equal(env.STORE_DB.row('SELECT COUNT(*) AS c FROM store_users').c, 1);
});

await test('注册 IP 限流：同一 IP 第 6 次注册 429 TOO_MANY_ATTEMPTS + Retry-After', async () => {
  const env = makeEnv();
  for (let i = 0; i < 5; i += 1) {
    const res = await call(env, 'POST', '/api/store/auth/register', {
      body: { email: `limit${i}@example.com`, password: DEFAULT_PASSWORD },
      headers: { 'CF-Connecting-IP': '203.0.113.77' },
    });
    assert.equal(res.status, 200, res.text);
  }
  const sixth = await call(env, 'POST', '/api/store/auth/register', {
    body: { email: 'limit5@example.com', password: DEFAULT_PASSWORD },
    headers: { 'CF-Connecting-IP': '203.0.113.77' },
  });
  assert.equal(sixth.status, 429, sixth.text);
  assert.equal(sixth.json.code, 'TOO_MANY_ATTEMPTS');
  const retryAfter = Number(sixth.headers.get('retry-after'));
  assert.ok(retryAfter > 0 && retryAfter <= 3600, `Retry-After=${sixth.headers.get('retry-after')}`);
  // 其他 IP 不受影响
  const otherIp = await call(env, 'POST', '/api/store/auth/register', {
    body: { email: 'limit5@example.com', password: DEFAULT_PASSWORD },
    headers: { 'CF-Connecting-IP': '203.0.113.78' },
  });
  assert.equal(otherIp.status, 200, otherIp.text);
});

section('3. 登录 / 锁定 / 禁用 / 登出');

await test('未知邮箱与错误密码统一 401 INVALID_CREDENTIALS；正确密码 200 并下发 Cookie', async () => {
  const env = makeEnv();
  await registerUser(env, 'login@example.com');
  const unknown = await call(env, 'POST', '/api/store/auth/login', {
    body: { email: 'nobody@example.com', password: DEFAULT_PASSWORD },
    headers: { 'CF-Connecting-IP': '203.0.113.10' },
  });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.json.code, 'INVALID_CREDENTIALS');
  const wrong = await call(env, 'POST', '/api/store/auth/login', {
    body: { email: 'login@example.com', password: 'WrongPass000' },
    headers: { 'CF-Connecting-IP': '203.0.113.11' },
  });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.json.code, 'INVALID_CREDENTIALS');
  assert.equal(wrong.json.error, unknown.json.error);

  const ok = await loginUser(env, 'LOGIN@example.com', DEFAULT_PASSWORD, { ip: '203.0.113.12' });
  assert.equal(ok.res.status, 200, ok.res.text);
  assert.equal(ok.res.json.authenticated, true);
  assert.equal(ok.res.json.cookieMode, 'cookie');
  assert.ok(ok.cookie.startsWith(`${SESSION_COOKIE_NAME}=`));
  assert.equal(ok.res.json.user.email, 'login@example.com');
  assert.equal(ok.res.json.membership.active, false);
  const sess = await call(env, 'GET', '/api/store/auth/session', { cookie: ok.cookie });
  assert.equal(sess.json.authenticated, true);
});

await test('连续 5 次错误密码锁定：第 5 次 429 + Retry-After=900，锁定期内正确密码也 429', async () => {
  const env = makeEnv();
  await registerUser(env, 'lock@example.com', { ip: '203.0.113.20' });
  for (let i = 1; i <= 4; i += 1) {
    const res = await call(env, 'POST', '/api/store/auth/login', {
      body: { email: 'lock@example.com', password: `WrongPass${i}0` },
      headers: { 'CF-Connecting-IP': '203.0.113.21' },
    });
    assert.equal(res.status, 401, `attempt ${i}: ${res.text}`);
  }
  const fifth = await call(env, 'POST', '/api/store/auth/login', {
    body: { email: 'lock@example.com', password: 'WrongPassLock5' },
    headers: { 'CF-Connecting-IP': '203.0.113.21' },
  });
  assert.equal(fifth.status, 429, fifth.text);
  assert.equal(fifth.json.code, 'TOO_MANY_ATTEMPTS');
  assert.equal(fifth.headers.get('retry-after'), '900');

  const row = env.STORE_DB.row("SELECT failed_login_count, locked_until FROM store_users WHERE email_norm = 'lock@example.com'");
  assert.equal(Number(row.failed_login_count), 5);
  assert.ok(row.locked_until);

  const correctWhileLocked = await call(env, 'POST', '/api/store/auth/login', {
    body: { email: 'lock@example.com', password: DEFAULT_PASSWORD },
    headers: { 'CF-Connecting-IP': '203.0.113.22' },
  });
  assert.equal(correctWhileLocked.status, 429, correctWhileLocked.text);
  assert.ok(Number(correctWhileLocked.headers.get('retry-after')) > 0);
});

await test('登录 IP 失败限流：同 IP 不同邮箱累计 10 次后 429', async () => {
  const env = makeEnv();
  let last = null;
  for (let i = 0; i < 11; i += 1) {
    last = await call(env, 'POST', '/api/store/auth/login', {
      body: { email: `unknown${i}@example.com`, password: 'WrongPass000' },
      headers: { 'CF-Connecting-IP': '203.0.113.51' },
    });
    if (i < 10) {
      assert.equal(last.status, 401, `attempt ${i}: ${last.text}`);
      assert.equal(last.json.code, 'INVALID_CREDENTIALS');
    }
  }
  assert.equal(last.status, 429, last.text);
  assert.equal(last.json.code, 'TOO_MANY_ATTEMPTS');
  assert.ok(Number(last.headers.get('retry-after')) > 0);
});

await test('账号被停用：正确密码登录 403 ACCOUNT_DISABLED，既有会话失效', async () => {
  const env = makeEnv();
  const reg = await registerUser(env, 'disabled@example.com');
  assert.equal(reg.res.status, 200);
  env.STORE_DB.db.prepare("UPDATE store_users SET status = 'disabled' WHERE user_id = ?").run(reg.userId);

  const login = await loginUser(env, 'disabled@example.com', DEFAULT_PASSWORD, { ip: '203.0.113.30' });
  assert.equal(login.res.status, 403, login.res.text);
  assert.equal(login.res.json.code, 'ACCOUNT_DISABLED');

  const sess = await call(env, 'GET', '/api/store/auth/session', { cookie: reg.cookie });
  assert.equal(sess.status, 200);
  assert.equal(sess.json.authenticated, false);
});

await test('登出：清 Cookie 并吊销会话，旧 Cookie 再访问 session 为未登录', async () => {
  const env = makeEnv();
  const reg = await registerUser(env, 'logout@example.com');
  const out = await call(env, 'POST', '/api/store/auth/logout', { cookie: reg.cookie });
  assert.equal(out.status, 200, out.text);
  assert.deepEqual(out.json, { ok: true, authenticated: false });
  const cookies = getSetCookies(out);
  assert.ok(cookies.some((c) => c.startsWith(`${SESSION_COOKIE_NAME}=;`) && /Max-Age=0/.test(c)));
  const sess = await call(env, 'GET', '/api/store/auth/session', { cookie: reg.cookie });
  assert.equal(sess.json.authenticated, false);
  const row = env.STORE_DB.row('SELECT revoked_at FROM store_sessions WHERE user_id = ?', reg.userId);
  assert.ok(row.revoked_at);
});

section('4. 修改密码 / 重置密码');

await test('修改密码：未登录 401 SESSION_EXPIRED；参数校验；成功吊销其他会话保留当前', async () => {
  const env = makeEnv();
  const anon = await call(env, 'POST', '/api/store/auth/password/change', {
    body: { currentPassword: DEFAULT_PASSWORD, newPassword: NEW_PASSWORD },
  });
  assert.equal(anon.status, 401);
  assert.equal(anon.json.code, 'SESSION_EXPIRED');

  const reg = await registerUser(env, 'change@example.com');
  const second = await loginUser(env, 'change@example.com', DEFAULT_PASSWORD, { ip: '203.0.113.40' });
  assert.equal(second.res.status, 200, second.res.text);

  const missing = await call(env, 'POST', '/api/store/auth/password/change', {
    cookie: reg.cookie,
    body: { newPassword: NEW_PASSWORD },
  });
  assert.equal(missing.status, 400);
  assert.equal(missing.json.code, 'INVALID_CREDENTIALS');

  const weak = await call(env, 'POST', '/api/store/auth/password/change', {
    cookie: reg.cookie,
    body: { currentPassword: DEFAULT_PASSWORD, newPassword: 'short' },
  });
  assert.equal(weak.status, 400);
  assert.equal(weak.json.code, 'WEAK_PASSWORD');

  const same = await call(env, 'POST', '/api/store/auth/password/change', {
    cookie: reg.cookie,
    body: { currentPassword: DEFAULT_PASSWORD, newPassword: DEFAULT_PASSWORD },
  });
  assert.equal(same.status, 400);
  assert.equal(same.json.code, 'WEAK_PASSWORD');

  const badCurrent = await call(env, 'POST', '/api/store/auth/password/change', {
    cookie: reg.cookie,
    body: { currentPassword: 'WrongPass999', newPassword: NEW_PASSWORD },
  });
  assert.equal(badCurrent.status, 401);
  assert.equal(badCurrent.json.code, 'INVALID_CREDENTIALS');

  const ok = await call(env, 'POST', '/api/store/auth/password/change', {
    cookie: reg.cookie,
    body: { currentPassword: DEFAULT_PASSWORD, newPassword: NEW_PASSWORD },
  });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(ok.json, { ok: true, changed: true });

  // 当前会话保留，其他会话吊销
  const currentSess = await call(env, 'GET', '/api/store/auth/session', { cookie: reg.cookie });
  assert.equal(currentSess.json.authenticated, true);
  const otherSess = await call(env, 'GET', '/api/store/auth/session', { cookie: second.cookie });
  assert.equal(otherSess.json.authenticated, false);

  // 旧密码失效，新密码可登录
  const oldLogin = await loginUser(env, 'change@example.com', DEFAULT_PASSWORD, { ip: '203.0.113.41' });
  assert.equal(oldLogin.res.status, 401);
  const newLogin = await loginUser(env, 'change@example.com', NEW_PASSWORD, { ip: '203.0.113.42' });
  assert.equal(newLogin.res.status, 200, newLogin.res.text);
});

await test('重置密码：未知邮箱仍 200 防枚举；已注册返回 devCode；60s 冷却 429；确认后改密并吊销全部会话', async () => {
  const env = makeEnv();
  const reg = await registerUser(env, 'reset@example.com', { ip: '203.0.113.60' });
  const second = await loginUser(env, 'reset@example.com', DEFAULT_PASSWORD, { ip: '203.0.113.61' });
  assert.equal(second.res.status, 200);

  const invalidEmail = await call(env, 'POST', '/api/store/auth/password/reset/request', {
    body: { email: 'bad-email' },
    headers: { 'CF-Connecting-IP': '203.0.113.62' },
  });
  assert.equal(invalidEmail.status, 400);
  assert.equal(invalidEmail.json.code, 'INVALID_EMAIL');

  const unknown = await call(env, 'POST', '/api/store/auth/password/reset/request', {
    body: { email: 'ghost@example.com' },
    headers: { 'CF-Connecting-IP': '203.0.113.63' },
  });
  assert.equal(unknown.status, 200, unknown.text);
  assert.equal(unknown.json.ok, true);
  assert.equal(unknown.json.devCode, undefined);

  const req = await call(env, 'POST', '/api/store/auth/password/reset/request', {
    body: { email: 'reset@example.com' },
    headers: { 'CF-Connecting-IP': '203.0.113.64' },
  });
  assert.equal(req.status, 200, req.text);
  assert.equal(req.json.ok, true);
  assert.match(req.json.devCode, /^\d{6}$/);

  // 冷却期再次请求 429
  const cooldown = await call(env, 'POST', '/api/store/auth/password/reset/request', {
    body: { email: 'reset@example.com' },
    headers: { 'CF-Connecting-IP': '203.0.113.65' },
  });
  assert.equal(cooldown.status, 429, cooldown.text);
  assert.equal(cooldown.json.code, 'TOO_MANY_ATTEMPTS');

  const weak = await call(env, 'POST', '/api/store/auth/password/reset/confirm', {
    body: { email: 'reset@example.com', code: req.json.devCode, newPassword: 'weak' },
  });
  assert.equal(weak.status, 400);
  assert.equal(weak.json.code, 'WEAK_PASSWORD');

  const wrongCode = await call(env, 'POST', '/api/store/auth/password/reset/confirm', {
    body: { email: 'reset@example.com', code: '000000', newPassword: NEW_PASSWORD },
  });
  assert.equal(wrongCode.status, 400);
  assert.equal(wrongCode.json.code, 'INVALID_EMAIL_CODE');

  const ok = await call(env, 'POST', '/api/store/auth/password/reset/confirm', {
    body: { email: 'reset@example.com', code: req.json.devCode, newPassword: NEW_PASSWORD },
  });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(ok.json, { ok: true, reset: true });

  // 全部会话吊销
  for (const cookie of [reg.cookie, second.cookie]) {
    const sess = await call(env, 'GET', '/api/store/auth/session', { cookie });
    assert.equal(sess.json.authenticated, false);
  }
  const oldLogin = await loginUser(env, 'reset@example.com', DEFAULT_PASSWORD, { ip: '203.0.113.66' });
  assert.equal(oldLogin.res.status, 401);
  const newLogin = await loginUser(env, 'reset@example.com', NEW_PASSWORD, { ip: '203.0.113.67' });
  assert.equal(newLogin.res.status, 200, newLogin.res.text);

  // 同一验证码不可复用
  const reuse = await call(env, 'POST', '/api/store/auth/password/reset/confirm', {
    body: { email: 'reset@example.com', code: req.json.devCode, newPassword: 'AnotherPass2026' },
  });
  assert.equal(reuse.status, 400);
  assert.equal(reuse.json.code, 'INVALID_EMAIL_CODE');
});

section('5. 邮箱验证码');

await test('require_email_verification 开启：无码 400 EMAIL_CODE_REQUIRED，错码 400 INVALID_EMAIL_CODE，正确码 200 且 emailVerified=true', async () => {
  const env = makeEnv();
  env.STORE_DB.db
    .prepare("INSERT INTO store_settings (key, value_json, updated_at) VALUES ('require_email_verification', 'true', 'now')")
    .run();

  const noCode = await call(env, 'POST', '/api/store/auth/register', {
    body: { email: 'verify@example.com', password: DEFAULT_PASSWORD },
    headers: { 'CF-Connecting-IP': DEFAULT_IP },
  });
  assert.equal(noCode.status, 400, noCode.text);
  assert.equal(noCode.json.code, 'EMAIL_CODE_REQUIRED');

  const issued = await issueEmailCode(env, 'verify@example.com', 'register', '203.0.113.80');
  assert.equal(issued.sent, true);
  assert.match(issued.devCode, /^\d{6}$/);

  const wrong = await call(env, 'POST', '/api/store/auth/register', {
    body: { email: 'verify@example.com', password: DEFAULT_PASSWORD, code: '000000' },
    headers: { 'CF-Connecting-IP': DEFAULT_IP },
  });
  assert.equal(wrong.status, 400, wrong.text);
  assert.equal(wrong.json.code, 'INVALID_EMAIL_CODE');

  const ok = await call(env, 'POST', '/api/store/auth/register', {
    body: { email: 'verify@example.com', password: DEFAULT_PASSWORD, code: issued.devCode },
    headers: { 'CF-Connecting-IP': DEFAULT_IP },
  });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.user.emailVerified, true);
  const row = env.STORE_DB.row("SELECT email_verified FROM store_users WHERE email_norm = 'verify@example.com'");
  assert.equal(Number(row.email_verified), 1);
});

await test('验证码错误 5 次后作废（第 6 次正确码也失败）；成功验证码一次性消费', async () => {
  const env = makeEnv();
  const issued = await issueEmailCode(env, 'attempts@example.com', 'register', '203.0.113.81');
  for (let i = 0; i < 5; i += 1) {
    const res = await call(env, 'POST', '/api/store/auth/register', {
      body: { email: 'attempts@example.com', password: DEFAULT_PASSWORD, code: '000000' },
      headers: { 'CF-Connecting-IP': DEFAULT_IP },
    });
    assert.equal(res.status, 400, `attempt ${i}: ${res.text}`);
    assert.equal(res.json.code, 'INVALID_EMAIL_CODE');
  }
  const correctAfterLock = await call(env, 'POST', '/api/store/auth/register', {
    body: { email: 'attempts@example.com', password: DEFAULT_PASSWORD, code: issued.devCode },
    headers: { 'CF-Connecting-IP': DEFAULT_IP },
  });
  assert.equal(correctAfterLock.status, 400, correctAfterLock.text);
  assert.equal(correctAfterLock.json.code, 'INVALID_EMAIL_CODE');

  // 一次性消费
  const env2 = makeEnv();
  const issued2 = await issueEmailCode(env2, 'once@example.com', 'register', '203.0.113.82');
  const first = await call(env2, 'POST', '/api/store/auth/register', {
    body: { email: 'once@example.com', password: DEFAULT_PASSWORD, code: issued2.devCode },
    headers: { 'CF-Connecting-IP': DEFAULT_IP },
  });
  assert.equal(first.status, 200, first.text);
  const reuse = await call(env2, 'POST', '/api/store/auth/register', {
    body: { email: 'once@example.com', password: DEFAULT_PASSWORD, code: issued2.devCode },
    headers: { 'CF-Connecting-IP': DEFAULT_IP },
  });
  assert.equal(reuse.status, 400, reuse.text);
  assert.equal(reuse.json.code, 'INVALID_EMAIL_CODE');
});

await test('验证码发送冷却 60s：同用途同邮箱 60s 内再次发送 429', async () => {
  const env = makeEnv();
  const first = await issueEmailCode(env, 'cool@example.com', 'register', '203.0.113.83');
  assert.equal(first.sent, true);
  await assert.rejects(
    () => issueEmailCode(env, 'cool@example.com', 'register', '203.0.113.83'),
    (error) => error && error.status === 429
  );
  // 不同用途不受同一冷却键影响（但会消耗 IP 发送限流额度）
  const otherPurpose = await issueEmailCode(env, 'cool@example.com', 'reset_password', '203.0.113.83');
  assert.equal(otherPurpose.sent, true);
});

section('6. 审计事件');

await test('注册 / 登录成功 / 登录失败 / 登出 / 改密 / 重置均写入 store_auth_events（邮箱与 IP 哈希）', async () => {
  const env = makeEnv();
  const reg = await registerUser(env, 'audit@example.com', { ip: '203.0.113.90' });
  await loginUser(env, 'audit@example.com', DEFAULT_PASSWORD, { ip: '203.0.113.91' });
  await loginUser(env, 'audit@example.com', 'WrongPass999', { ip: '203.0.113.92' });
  await call(env, 'POST', '/api/store/auth/password/change', {
    cookie: reg.cookie,
    body: { currentPassword: DEFAULT_PASSWORD, newPassword: NEW_PASSWORD },
    headers: { 'CF-Connecting-IP': '203.0.113.93' },
  });
  await call(env, 'POST', '/api/store/auth/logout', { cookie: reg.cookie });

  const events = env.STORE_DB.rows('SELECT event_type, user_id, email_norm_hash, ip_hash, detail_json FROM store_auth_events ORDER BY created_at ASC, rowid ASC');
  const types = events.map((e) => e.event_type);
  for (const expected of ['register', 'login_ok', 'login_fail', 'password_change', 'logout']) {
    assert.ok(types.includes(expected), `缺少审计事件 ${expected}: ${types.join(',')}`);
  }
  assert.ok(events.every((e) => e.email_norm_hash === null || !String(e.email_norm_hash).includes('audit@example.com')));
  assert.ok(events.every((e) => e.ip_hash === null || !String(e.ip_hash).includes('203.0.113')));
});

/* -------------------------------------------------------------------------- */

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) {
  for (const { name, error } of failures) {
    console.error(`- ${name}: ${error && error.message ? error.message : error}`);
  }
  process.exitCode = 1;
}
