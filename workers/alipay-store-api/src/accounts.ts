/**
 * 商店账号体系（0010_store_accounts_cart.sql）
 * ---------------------------------------------------------------------------
 * - WebCrypto PBKDF2-HMAC-SHA256（100,000 次迭代，16 字节随机盐，32 字节派生）
 * - 会话：__Host-store_session Cookie（HttpOnly/Secure/SameSite=Lax）或
 *   STORE_COOKIE_MODE=bearer 降级返回 sessionToken；DB 仅存 sha256(token)
 * - KV 限流（IP/邮箱/注册/验证码/归集）+ 用户表二级锁定
 * - 邮箱验证码（6 位数字，sha256(code+salt)，10 分钟有效，单次消费，5 次错误作废）
 * - 安全归集历史订单：原查单密码 / 邮箱验证码 / QQ 旧订单（绝不凭邮箱直接归集）
 * - 个人中心概览 / 订单列表 / 订单详情
 */

import type { D1Result, Env, KVNamespace } from './types.ts';
import { ApiError } from './errors.ts';
import { formatCents, sanitizeText } from './catalog.ts';
import {
  QUERY_PIN_PATTERN,
  constantTimeEqualText,
  normalizeBuyerContact,
  sha256Hex,
  verifyQueryPin,
} from './store-access.ts';
import {
  buildQuotaSummary,
  computeMemberQuota,
  getMemberQuotaLimits,
  getShanghaiMonthWindow,
} from './member-quota.ts';
import {
  dbAll,
  dbFirst,
  dbRun,
  dbStmt,
  getStoreDb,
  isAccountsSchemaReady,
  isOrderAccessV2ColumnsReady,
  isOrderItemsSchemaReady,
} from './store-v2-schema.ts';
import {
  loadOrderItemsSafe,
  synthesizeOrderItemFromRow,
  toPublicOrderItemView,
  type OrderItemRow,
  type PublicOrderItemView,
} from './order-items.ts';

/* -------------------------------------------------------------------------- */
/* 常量                                                                        */
/* -------------------------------------------------------------------------- */

export const SESSION_COOKIE_NAME = '__Host-store_session';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
export const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;
export const SESSION_RENEW_THRESHOLD_MS = 15 * 24 * 60 * 60 * 1000;
export const PASSWORD_ITERATIONS = 100000;
export const PASSWORD_SALT_BYTES = 16;
export const PASSWORD_KEY_BITS = 256;
export const PASSWORD_ALGO = 'pbkdf2-sha256';
export const EMAIL_CODE_TTL_MS = 10 * 60 * 1000;
export const EMAIL_CODE_MAX_ATTEMPTS = 5;
export const AUTH_FAIL_WINDOW_SECONDS = 900;
export const LOGIN_FAIL_IP_LIMIT = 10;
export const LOGIN_FAIL_EMAIL_LIMIT = 5;
export const REGISTER_IP_LIMIT = 5;
export const REGISTER_IP_WINDOW_SECONDS = 3600;
export const EMAIL_CODE_LIMIT = 5;
export const EMAIL_CODE_WINDOW_SECONDS = 900;
export const EMAIL_CODE_COOLDOWN_SECONDS = 60;
export const CLAIM_FAIL_LIMIT = 5;
export const CLAIM_FAIL_WINDOW_SECONDS = 900;
export const USER_LOCK_THRESHOLD = 5;
export const USER_LOCK_SECONDS = 900;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const VALID_ORDER_ID = /^[A-Za-z0-9_-]{1,64}$/;

const WEAK_PASSWORDS = new Set([
  'password', 'password1', 'password123', '12345678', '123456789', '1234567890', '12345678910',
  'qwerty123', 'qwertyuiop', 'qwerty12', 'abc12345', 'abc123456', 'abcd1234', 'a1234567',
  'a12345678', 'aa123456', 'aa12345678', '11111111', '00000000', '88888888', '66666666',
  'iloveyou', 'admin123', 'admin1234', 'root1234', 'welcome1', 'welcome123', 'letmein1',
  '1q2w3e4r', '1qaz2wsx', 'q1w2e3r4', 'qwer1234', 'asdf1234', 'zxcv1234', '1234qwer',
  '1234abcd', '123456abc', '12345678a', '1a2b3c4d', 'passw0rd', 'p@ssw0rd', 'test1234',
  'changeme', 'monkey123', 'dragon123', 'football1', 'baseball1', 'superman1', 'trustno1',
  'sunshine1', 'princess1', 'whatever1', 'master123', 'shadow123', 'michael1', 'jennifer1',
]);

const textEncoder = new TextEncoder();

/* -------------------------------------------------------------------------- */
/* 基础工具                                                                    */
/* -------------------------------------------------------------------------- */

function bytesToBase64Url(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += alphabet[(n >> 18) & 63] + alphabet[(n >> 12) & 63] + alphabet[(n >> 6) & 63] + alphabet[n & 63];
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i] << 16;
    out += alphabet[(n >> 18) & 63] + alphabet[(n >> 12) & 63];
  } else if (rest === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += alphabet[(n >> 18) & 63] + alphabet[(n >> 12) & 63] + alphabet[(n >> 6) & 63];
  }
  return out;
}

function base64UrlToBytes(text: string): Uint8Array {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const lookup = new Map<string, number>();
  for (let i = 0; i < alphabet.length; i += 1) lookup.set(alphabet[i], i);
  const clean = text.replace(/=+$/, '');
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of clean) {
    const value = lookup.get(ch);
    if (value === undefined) throw new Error('invalid base64url');
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function randomHex(byteLength: number): string {
  const bytes = randomBytes(byteLength);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

function randomBase64Url(byteLength: number): string {
  return bytesToBase64Url(randomBytes(byteLength));
}

function safeKv(env: Env): KVNamespace | null {
  const kv = env && env.STORE_KV;
  return kv && typeof kv.get === 'function' && typeof kv.put === 'function' ? kv : null;
}

/* -------------------------------------------------------------------------- */
/* 邮箱 / 密码策略 / PBKDF2                                                     */
/* -------------------------------------------------------------------------- */

export function normalizeStoreEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

export function isValidStoreEmail(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const text = raw.trim();
  if (!text || text.length > 254) return false;
  return EMAIL_PATTERN.test(text);
}

/** 返回 null 表示通过；否则返回面向用户的错误说明 */
export function validateStorePassword(password: unknown): string | null {
  if (typeof password !== 'string') return '密码必须为字符串';
  if (password.length < 8 || password.length > 64) return '密码长度需为 8–64 个字符';
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return '密码需同时包含字母和数字';
  if (/\s/.test(password)) return '密码不能包含空白字符';
  if (WEAK_PASSWORDS.has(password.toLowerCase())) return '密码过于常见，请更换更安全的密码';
  return null;
}

async function pbkdf2Bits(
  password: string,
  salt: Uint8Array,
  iterations: number
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as unknown as BufferSource, iterations },
    key,
    PASSWORD_KEY_BITS
  );
  return new Uint8Array(bits);
}

export interface StorePasswordHash {
  salt: string;
  hash: string;
  iterations: number;
  algo: string;
}

export async function hashStorePassword(password: string): Promise<StorePasswordHash> {
  const saltBytes = randomBytes(PASSWORD_SALT_BYTES);
  const derived = await pbkdf2Bits(password, saltBytes, PASSWORD_ITERATIONS);
  return {
    salt: bytesToBase64Url(saltBytes),
    hash: bytesToBase64Url(derived),
    iterations: PASSWORD_ITERATIONS,
    algo: PASSWORD_ALGO,
  };
}

export async function verifyStorePassword(
  password: string,
  saltB64: string,
  hashB64: string,
  iterations: number = PASSWORD_ITERATIONS
): Promise<boolean> {
  try {
    const salt = base64UrlToBytes(saltB64);
    const derived = await pbkdf2Bits(password, salt, iterations || PASSWORD_ITERATIONS);
    return constantTimeEqualText(bytesToBase64Url(derived), hashB64);
  } catch {
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/* KV 限流                                                                     */
/* -------------------------------------------------------------------------- */

interface RateEntry {
  count: number;
  resetAt: number;
}

async function readRateEntry(kv: KVNamespace | null, key: string, windowSeconds: number): Promise<RateEntry> {
  const empty: RateEntry = { count: 0, resetAt: Date.now() + windowSeconds * 1000 };
  if (!kv) return empty;
  try {
    const raw = await kv.get(key);
    if (typeof raw !== 'string' || !raw) return empty;
    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw) as Partial<RateEntry>;
      const count = Number(parsed.count);
      const resetAt = Number(parsed.resetAt);
      if (Number.isFinite(count) && count > 0 && Number.isFinite(resetAt)) {
        if (resetAt <= Date.now()) return empty;
        return { count: Math.floor(count), resetAt };
      }
      return empty;
    }
    const count = Number(raw);
    if (Number.isFinite(count) && count > 0) {
      return { count: Math.floor(count), resetAt: Date.now() + windowSeconds * 1000 };
    }
    return empty;
  } catch {
    return empty;
  }
}

async function incrementRate(
  env: Env,
  key: string,
  windowSeconds: number,
  nowMs: number = Date.now()
): Promise<RateEntry> {
  const kv = safeKv(env);
  const entry = await readRateEntry(kv, key, windowSeconds);
  const next: RateEntry = {
    count: entry.count + 1,
    resetAt: entry.count > 0 ? entry.resetAt : nowMs + windowSeconds * 1000,
  };
  if (kv) {
    try {
      const ttl = Math.max(1, Math.ceil((next.resetAt - nowMs) / 1000));
      await kv.put(key, JSON.stringify(next), { expirationTtl: ttl });
    } catch {
      // 限流存储异常不阻断主流程
    }
  }
  return next;
}

async function checkRateLimited(
  env: Env,
  key: string,
  limit: number,
  windowSeconds: number,
  nowMs: number = Date.now()
): Promise<{ limited: boolean; retryAfterSeconds: number; entry: RateEntry }> {
  const entry = await readRateEntry(safeKv(env), key, windowSeconds);
  if (entry.count >= limit) {
    const retry = Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000));
    return { limited: true, retryAfterSeconds: retry, entry };
  }
  return { limited: false, retryAfterSeconds: 0, entry };
}

async function clearRateKey(env: Env, key: string): Promise<void> {
  const kv = safeKv(env);
  if (!kv || typeof kv.delete !== 'function') return;
  try {
    await kv.delete(key);
  } catch {
    // ignore
  }
}

function tooManyAttempts(retryAfterSeconds: number): ApiError {
  const seconds = Math.max(1, Math.ceil(retryAfterSeconds));
  return new ApiError(
    429,
    'TOO_MANY_ATTEMPTS',
    `尝试次数过多，请 ${Math.ceil(seconds / 60)} 分钟后再试`,
    { 'Retry-After': String(seconds) },
    { retryAfterSeconds: seconds }
  );
}

/* -------------------------------------------------------------------------- */
/* 审计事件                                                                    */
/* -------------------------------------------------------------------------- */

async function recordAuthEvent(
  env: Env,
  eventType: string,
  input: { userId?: string | null; emailNorm?: string | null; ip?: string | null; detail?: Record<string, unknown> } = {}
): Promise<void> {
  try {
    const id = `ae_${randomHex(12)}`;
    const emailHash = input.emailNorm ? await sha256Hex(input.emailNorm) : null;
    const ipHash = input.ip ? await sha256Hex(input.ip || 'unknown') : null;
    await dbRun(
      env,
      `INSERT INTO store_auth_events (id, event_type, user_id, email_norm_hash, ip_hash, detail_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      eventType,
      input.userId ?? null,
      emailHash,
      ipHash,
      input.detail ? JSON.stringify(input.detail) : null,
      new Date().toISOString()
    );
  } catch {
    // 审计失败不阻断业务
  }
}

/* -------------------------------------------------------------------------- */
/* 会话与 Cookie                                                               */
/* -------------------------------------------------------------------------- */

export type StoreCookieMode = 'cookie' | 'bearer';

export function getStoreCookieMode(env: Env): StoreCookieMode {
  const raw = typeof env?.STORE_COOKIE_MODE === 'string' ? env.STORE_COOKIE_MODE.trim().toLowerCase() : '';
  return raw === 'bearer' ? 'bearer' : 'cookie';
}

export function buildSessionCookie(token: string, maxAgeSeconds: number = SESSION_TTL_SECONDS): string {
  return `${SESSION_COOKIE_NAME}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

export function buildClearSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function parseCookieValue(request: Request, name: string): string {
  const header = request.headers.get('Cookie') || '';
  if (!header) return '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return '';
}

/** 按 STORE_COOKIE_MODE 解析会话令牌：cookie 模式只读 Cookie，bearer 模式只读 Authorization */
export function extractSessionToken(request: Request, env: Env): string {
  const mode = getStoreCookieMode(env);
  if (mode === 'bearer') {
    const header = request.headers.get('Authorization') || '';
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    return match ? match[1].trim() : '';
  }
  return parseCookieValue(request, SESSION_COOKIE_NAME);
}

export interface StoreSessionUser {
  userId: string;
  emailNorm: string;
  emailRaw: string;
  displayName: string;
  emailVerified: boolean;
  sessionId: string;
  expiresAt: string;
}

interface SessionJoinRow {
  session_id: string;
  user_id: string;
  expires_at: string;
  revoked_at: string | null;
  email_norm: string;
  email_raw: string;
  display_name: string | null;
  status: string;
  email_verified: number;
}

async function resolveSessionByToken(
  env: Env,
  token: string,
  nowMs: number = Date.now()
): Promise<StoreSessionUser | null> {
  if (!token || token.length < 16 || token.length > 256) return null;
  if (!(await isAccountsSchemaReady(env))) return null;
  const tokenHash = await sha256Hex(token);
  const row = await dbFirst<SessionJoinRow>(
    env,
    `SELECT s.session_id AS session_id, s.user_id AS user_id, s.expires_at AS expires_at,
            s.revoked_at AS revoked_at, u.email_norm AS email_norm, u.email_raw AS email_raw,
            u.display_name AS display_name, u.status AS status, u.email_verified AS email_verified
     FROM store_sessions s
     JOIN store_users u ON u.user_id = s.user_id
     WHERE s.token_hash = ?
     LIMIT 1`,
    tokenHash
  );
  if (!row) return null;
  if (row.revoked_at) return null;
  if (row.status !== 'active') return null;
  const expiresMs = Date.parse(row.expires_at);
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) return null;
  const nowIso = new Date(nowMs).toISOString();
  try {
    if (expiresMs - nowMs < SESSION_RENEW_THRESHOLD_MS) {
      const renewed = new Date(nowMs + SESSION_TTL_MS).toISOString();
      await dbRun(
        env,
        'UPDATE store_sessions SET last_seen_at = ?, expires_at = ? WHERE session_id = ?',
        nowIso,
        renewed,
        row.session_id
      );
      row.expires_at = renewed;
    } else {
      await dbRun(
        env,
        'UPDATE store_sessions SET last_seen_at = ? WHERE session_id = ?',
        nowIso,
        row.session_id
      );
    }
  } catch {
    // 滑动续期失败不影响当前请求
  }
  return {
    userId: String(row.user_id),
    emailNorm: String(row.email_norm),
    emailRaw: String(row.email_raw),
    displayName: String(row.display_name || ''),
    emailVerified: Number(row.email_verified) === 1,
    sessionId: String(row.session_id),
    expiresAt: String(row.expires_at),
  };
}

export async function getOptionalStoreSession(
  request: Request,
  env: Env,
  nowMs: number = Date.now()
): Promise<StoreSessionUser | null> {
  const token = extractSessionToken(request, env);
  if (!token) return null;
  try {
    return await resolveSessionByToken(env, token, nowMs);
  } catch {
    return null;
  }
}

export async function requireStoreSession(
  request: Request,
  env: Env,
  nowMs: number = Date.now()
): Promise<StoreSessionUser> {
  const session = await getOptionalStoreSession(request, env, nowMs);
  if (!session) {
    throw new ApiError(401, 'SESSION_EXPIRED', '登录状态已失效，请重新登录');
  }
  return session;
}

async function createSession(
  env: Env,
  userId: string,
  request: Request,
  nowMs: number = Date.now()
): Promise<{ token: string; sessionId: string; expiresAt: string }> {
  const token = randomBase64Url(32);
  const tokenHash = await sha256Hex(token);
  const sessionId = `ses_${randomHex(12)}`;
  const nowIso = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + SESSION_TTL_MS).toISOString();
  const ip = getClientIpFromRequest(request);
  const ipHash = ip ? await sha256Hex(ip) : null;
  const ua = request.headers.get('User-Agent') || '';
  const uaHash = ua ? await sha256Hex(ua) : null;
  await dbRun(
    env,
    `INSERT INTO store_sessions
      (session_id, user_id, token_hash, created_at, expires_at, last_seen_at, revoked_at, ip_hash, ua_hash)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    sessionId,
    userId,
    tokenHash,
    nowIso,
    expiresAt,
    nowIso,
    ipHash,
    uaHash
  );
  return { token, sessionId, expiresAt };
}

export async function revokeSessionByToken(env: Env, token: string): Promise<void> {
  if (!token || !(await isAccountsSchemaReady(env))) return;
  try {
    const tokenHash = await sha256Hex(token);
    await dbRun(
      env,
      'UPDATE store_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL',
      new Date().toISOString(),
      tokenHash
    );
  } catch {
    // ignore
  }
}

async function revokeAllUserSessions(
  env: Env,
  userId: string,
  exceptSessionId?: string
): Promise<void> {
  if (!(await isAccountsSchemaReady(env))) return;
  const nowIso = new Date().toISOString();
  if (exceptSessionId) {
    await dbRun(
      env,
      'UPDATE store_sessions SET revoked_at = ? WHERE user_id = ? AND session_id <> ? AND revoked_at IS NULL',
      nowIso,
      userId,
      exceptSessionId
    );
  } else {
    await dbRun(
      env,
      'UPDATE store_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
      nowIso,
      userId
    );
  }
}

export function getClientIpFromRequest(request: Request): string {
  const cf = request.headers.get('CF-Connecting-IP');
  if (cf && cf.trim()) return cf.trim();
  const xff = request.headers.get('X-Forwarded-For');
  if (xff && xff.trim()) return xff.split(',')[0].trim();
  return 'unknown';
}

/* -------------------------------------------------------------------------- */
/* 邮箱验证码与邮件发送抽象                                                     */
/* -------------------------------------------------------------------------- */

export type EmailCodePurpose = 'register' | 'reset_password' | 'claim_orders';

export interface SendEmailResult {
  sent: boolean;
  devCode?: string;
  degraded?: boolean;
}

/**
 * 邮件发送抽象：
 * - 配置 MAIL_PROVIDER + MAIL_API_KEY（Resend 兼容 HTTP API）时真实发送；
 * - 非生产环境未配置时返回 devCode 便于离线测试；
 * - 生产环境未配置时降级（sent:false, degraded:true）。
 */
export async function sendStoreEmail(
  env: Env,
  input: { to: string; subject: string; text: string; devCode?: string }
): Promise<SendEmailResult> {
  const provider = typeof env?.MAIL_PROVIDER === 'string' ? env.MAIL_PROVIDER.trim().toLowerCase() : '';
  const apiKey = typeof env?.MAIL_API_KEY === 'string' ? env.MAIL_API_KEY.trim() : '';
  const from = typeof env?.MAIL_FROM === 'string' && env.MAIL_FROM.trim() ? env.MAIL_FROM.trim() : 'no-reply@quceku.app';
  if (provider && apiKey) {
    try {
      const endpoint = provider === 'resend' || provider === 'http'
        ? 'https://api.resend.com/emails'
        : 'https://api.resend.com/emails';
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ from, to: [input.to], subject: input.subject, text: input.text }),
      });
      if (response.ok) return { sent: true };
      console.error('发送邮件失败:', response.status);
      return { sent: false, degraded: true };
    } catch (error) {
      console.error('发送邮件异常:', error instanceof Error ? error.message : error);
      return { sent: false, degraded: true };
    }
  }
  if (!isProductionEnv(env)) {
    return { sent: true, devCode: input.devCode };
  }
  return { sent: false, degraded: true };
}

function isProductionEnv(env: Env): boolean {
  const raw = typeof env?.ENVIRONMENT === 'string' ? env.ENVIRONMENT.trim().toLowerCase() : '';
  return raw === 'production' || raw === 'prod';
}

async function getRequireEmailVerification(env: Env): Promise<boolean> {
  try {
    const row = await dbFirst<{ value_json: string }>(
      env,
      "SELECT value_json FROM store_settings WHERE key = 'require_email_verification' LIMIT 1"
    );
    if (!row) return false;
    try {
      return JSON.parse(row.value_json) === true;
    } catch {
      return false;
    }
  } catch {
    return false;
  }
}

export async function issueEmailCode(
  env: Env,
  emailNorm: string,
  purpose: EmailCodePurpose,
  clientIp: string,
  nowMs: number = Date.now()
): Promise<SendEmailResult & { limited?: boolean; retryAfterSeconds?: number }> {
  const emailKey = `email_code:email:${await sha256Hex(emailNorm)}`;
  const ipKey = `email_code:ip:${await sha256Hex(clientIp || 'unknown')}`;
  const cooldownKey = `email_code:cooldown:${await sha256Hex(`${purpose}:${emailNorm}`)}`;

  const ipCheck = await checkRateLimited(env, ipKey, EMAIL_CODE_LIMIT, EMAIL_CODE_WINDOW_SECONDS, nowMs);
  const emailCheck = await checkRateLimited(env, emailKey, EMAIL_CODE_LIMIT, EMAIL_CODE_WINDOW_SECONDS, nowMs);
  if (ipCheck.limited || emailCheck.limited) {
    const retry = Math.max(ipCheck.retryAfterSeconds, emailCheck.retryAfterSeconds);
    throw tooManyAttempts(retry);
  }
  const kv = safeKv(env);
  if (kv) {
    try {
      const cd = await kv.get(cooldownKey);
      if (cd) throw tooManyAttempts(EMAIL_CODE_COOLDOWN_SECONDS);
    } catch (error) {
      if (error instanceof ApiError) throw error;
    }
  }

  await incrementRate(env, ipKey, EMAIL_CODE_WINDOW_SECONDS, nowMs);
  await incrementRate(env, emailKey, EMAIL_CODE_WINDOW_SECONDS, nowMs);
  if (kv) {
    try {
      await kv.put(cooldownKey, '1', { expirationTtl: EMAIL_CODE_COOLDOWN_SECONDS });
    } catch {
      // ignore
    }
  }

  const code = String(100000 + (randomBytes(4).reduce((acc, b) => (acc * 256 + b) % 900000, 0) % 900000));
  const salt = randomHex(16);
  const codeHash = await sha256Hex(`${code}${salt}`);
  const id = `ec_${randomHex(12)}`;
  const nowIso = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + EMAIL_CODE_TTL_MS).toISOString();
  await dbRun(
    env,
    `INSERT INTO store_email_codes (id, email_norm, purpose, code_hash, salt, expires_at, consumed_at, attempts, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?)`,
    id,
    emailNorm,
    purpose,
    codeHash,
    salt,
    expiresAt,
    nowIso
  );
  await recordAuthEvent(env, 'email_code_send', { emailNorm, ip: clientIp, detail: { purpose } });

  const subjectMap: Record<EmailCodePurpose, string> = {
    register: '商店账号注册验证码',
    reset_password: '商店账号重置密码验证码',
    claim_orders: '商店历史订单归集验证码',
  };
  const sent = await sendStoreEmail(env, {
    to: emailNorm,
    subject: `【电商策库商店】${subjectMap[purpose]}`,
    text: `您的验证码是 ${code}，10 分钟内有效，仅可使用一次。如非本人操作请忽略本邮件。`,
    devCode: code,
  });
  return sent;
}

export async function verifyEmailCode(
  env: Env,
  emailNorm: string,
  purpose: EmailCodePurpose,
  rawCode: unknown,
  nowMs: number = Date.now()
): Promise<boolean> {
  if (typeof rawCode !== 'string') return false;
  const code = rawCode.trim();
  if (!/^\d{6}$/.test(code)) return false;
  if (!(await isAccountsSchemaReady(env))) return false;
  const row = await dbFirst<{
    id: string;
    code_hash: string;
    salt: string;
    expires_at: string;
    attempts: number;
  }>(
    env,
    `SELECT id, code_hash, salt, expires_at, attempts FROM store_email_codes
     WHERE email_norm = ? AND purpose = ? AND consumed_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    emailNorm,
    purpose
  );
  if (!row) return false;
  const expiresMs = Date.parse(row.expires_at);
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) return false;
  if (Number(row.attempts) >= EMAIL_CODE_MAX_ATTEMPTS) return false;
  const candidate = await sha256Hex(`${code}${row.salt}`);
  if (!constantTimeEqualText(candidate, row.code_hash)) {
    try {
      await dbRun(env, 'UPDATE store_email_codes SET attempts = attempts + 1 WHERE id = ?', row.id);
    } catch {
      // ignore
    }
    return false;
  }
  const nowIso = new Date(nowMs).toISOString();
  const result = await dbRun(
    env,
    'UPDATE store_email_codes SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL',
    nowIso,
    row.id
  );
  if (Number(result?.meta?.changes ?? 0) !== 1) return false;
  await recordAuthEvent(env, 'email_code_verify', { emailNorm, detail: { purpose } });
  return true;
}

/* -------------------------------------------------------------------------- */
/* 会员与额度（账号维度）                                                       */
/* -------------------------------------------------------------------------- */

export interface UserMembershipSummary {
  active: boolean;
  expiresAt: string | null;
  orderId: string | null;
  skuId: string | null;
  memberProof?: string;
}

export async function resolveMembershipForUser(
  env: Env,
  userId: string,
  nowMs: number = Date.now()
): Promise<UserMembershipSummary> {
  const empty: UserMembershipSummary = { active: false, expiresAt: null, orderId: null, skuId: null };
  if (!userId) return empty;
  if (!(await isAccountsSchemaReady(env))) return empty;
  if (!(await isOrderAccessV2ColumnsReady(env))) return empty;
  try {
    const nowIso = new Date(nowMs).toISOString();
    const row = await dbFirst<{
      order_id: string;
      sku_id: string;
      expires_at: string;
      query_token: string;
    }>(
      env,
      `SELECT m.order_id AS order_id, m.sku_id AS sku_id, m.expires_at AS expires_at, o.query_token AS query_token
       FROM store_memberships m
       JOIN store_orders o ON o.order_id = m.order_id
       JOIN store_order_access a ON a.order_id = m.order_id
       WHERE a.user_id = ?
         AND o.status = 'PAID'
         AND m.active = 1
         AND m.revoked_at IS NULL
         AND m.expires_at > ?
       ORDER BY m.expires_at DESC, m.order_id DESC
       LIMIT 1`,
      userId,
      nowIso
    );
    if (!row) return empty;
    return {
      active: true,
      expiresAt: String(row.expires_at),
      orderId: String(row.order_id),
      skuId: String(row.sku_id),
      memberProof: `${row.order_id}.${row.query_token}`,
    };
  } catch {
    return empty;
  }
}

export interface AccountQuotaView {
  monthly: { limit: number; used: number; remaining: number };
  annual: { limit: number; used: number; remaining: number };
  monthStart: string;
  monthEnd: string;
  yearStart: string;
  yearEnd: string;
  eligible: boolean;
  exceededType: 'monthly' | 'annual' | null;
}

export async function buildAccountQuotaView(
  env: Env,
  membershipOrderId: string | null,
  nowMs: number = Date.now()
): Promise<AccountQuotaView> {
  const limits = await getMemberQuotaLimits(env);
  let summary = buildQuotaSummary(0, 0, limits);
  if (membershipOrderId) {
    summary = await computeMemberQuota(env, membershipOrderId, nowMs);
  }
  const monthWindow = getShanghaiMonthWindow(nowMs);
  const shanghai = new Date(nowMs + 8 * 60 * 60 * 1000);
  const year = shanghai.getUTCFullYear();
  const yearStart = new Date(Date.UTC(year, 0, 1, 0, 0, 0, 0) - 8 * 60 * 60 * 1000).toISOString();
  const yearEnd = new Date(Date.UTC(year + 1, 0, 1, 0, 0, 0, 0) - 8 * 60 * 60 * 1000).toISOString();
  return {
    monthly: {
      limit: summary.monthlyLimit,
      used: summary.monthlyUsed,
      remaining: Math.max(0, summary.monthlyLimit - summary.monthlyUsed),
    },
    annual: {
      limit: summary.annualLimit,
      used: summary.annualUsed,
      remaining: Math.max(0, summary.annualLimit - summary.annualUsed),
    },
    monthStart: monthWindow.startIso,
    monthEnd: monthWindow.endIso,
    yearStart,
    yearEnd,
    eligible: summary.eligible,
    exceededType: summary.exceededType,
  };
}

function buildMembershipPublic(
  membership: UserMembershipSummary,
  quota: AccountQuotaView
): Record<string, unknown> {
  if (!membership.active) {
    return { active: false, expiresAt: null, orderId: null, skuId: null, quota };
  }
  const result: Record<string, unknown> = {
    active: true,
    expiresAt: membership.expiresAt,
    orderId: membership.orderId,
    skuId: membership.skuId,
    quota,
  };
  if (membership.memberProof) result.memberProof = membership.memberProof;
  return result;
}

/* -------------------------------------------------------------------------- */
/* 响应辅助                                                                    */
/* -------------------------------------------------------------------------- */

function jsonResp(
  payload: Record<string, unknown>,
  status: number = 200,
  cookies: string[] = []
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(JSON.stringify(payload), { status, headers });
}

function sessionResponsePayload(
  env: Env,
  session: { token?: string; expiresAt: string },
  body: Record<string, unknown>
): { body: Record<string, unknown>; cookies: string[] } {
  const mode = getStoreCookieMode(env);
  const cookies: string[] = [];
  if (mode === 'bearer') {
    if (session.token) body.sessionToken = session.token;
  } else if (session.token) {
    cookies.push(buildSessionCookie(session.token));
  }
  return { body, cookies };
}

/* -------------------------------------------------------------------------- */
/* 用户视图                                                                    */
/* -------------------------------------------------------------------------- */

interface StoreUserRow {
  user_id: string;
  email_norm: string;
  email_raw: string;
  password_salt: string;
  password_hash: string;
  password_iterations: number;
  password_algo: string;
  display_name: string | null;
  status: string;
  email_verified: number;
  failed_login_count: number;
  locked_until: string | null;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

function toPublicUser(row: {
  user_id: string;
  email_raw: string;
  display_name?: string | null;
  email_verified?: number | boolean;
  created_at?: string;
}): Record<string, unknown> {
  return {
    userId: String(row.user_id),
    email: String(row.email_raw),
    displayName: String(row.display_name || ''),
    emailVerified: row.email_verified === true || Number(row.email_verified) === 1,
    createdAt: String(row.created_at || ''),
  };
}

async function buildAuthUserPayload(
  env: Env,
  user: { user_id: string; email_norm: string; email_raw: string; display_name: string | null; email_verified: number; created_at: string },
  nowMs: number = Date.now()
): Promise<Record<string, unknown>> {
  const membership = await resolveMembershipForUser(env, user.user_id, nowMs);
  const quota = await buildAccountQuotaView(env, membership.active ? membership.orderId : null, nowMs);
  return {
    user: toPublicUser(user),
    membership: buildMembershipPublic(membership, quota),
    quota,
  };
}

/* -------------------------------------------------------------------------- */
/* POST /api/store/auth/register                                               */
/* -------------------------------------------------------------------------- */

export async function handleAuthRegister(
  request: Request,
  env: Env,
  body: Record<string, unknown>,
  clientIp: string,
  nowMs: number = Date.now()
): Promise<Response> {
  if (!(await isAccountsSchemaReady(env))) {
    throw new ApiError(503, 'STORE_SCHEMA_NOT_READY', '商店账号数据库尚未迁移（请先应用 0010_store_accounts_cart.sql）');
  }
  if (!isValidStoreEmail(body.email)) {
    throw new ApiError(400, 'INVALID_EMAIL', '邮箱格式不合法');
  }
  const emailRaw = String(body.email).trim();
  const emailNorm = normalizeStoreEmail(emailRaw);
  const passwordError = validateStorePassword(body.password);
  if (passwordError) {
    throw new ApiError(400, 'WEAK_PASSWORD', passwordError);
  }
  const password = String(body.password);

  const regKey = `auth_reg:ip:${await sha256Hex(clientIp || 'unknown')}`;
  const regCheck = await checkRateLimited(env, regKey, REGISTER_IP_LIMIT, REGISTER_IP_WINDOW_SECONDS, nowMs);
  if (regCheck.limited) throw tooManyAttempts(regCheck.retryAfterSeconds);

  const requireVerification = await getRequireEmailVerification(env);
  let emailVerified = 0;
  const rawCode = body.code;
  const codeProvided = rawCode !== undefined && rawCode !== null && rawCode !== '';
  if (requireVerification && !codeProvided) {
    throw new ApiError(400, 'EMAIL_CODE_REQUIRED', '请输入邮箱验证码');
  }
  if (codeProvided) {
    const ok = await verifyEmailCode(env, emailNorm, 'register', rawCode, nowMs);
    if (!ok) throw new ApiError(400, 'INVALID_EMAIL_CODE', '邮箱验证码无效或已过期');
    emailVerified = 1;
  }

  await incrementRate(env, regKey, REGISTER_IP_WINDOW_SECONDS, nowMs);

  const existing = await dbFirst<{ user_id: string }>(
    env,
    'SELECT user_id FROM store_users WHERE email_norm = ? LIMIT 1',
    emailNorm
  );
  if (existing) {
    throw new ApiError(409, 'EMAIL_ALREADY_REGISTERED', '该邮箱已注册，请直接登录');
  }

  const hashed = await hashStorePassword(password);
  const userId = `usr_${randomHex(12)}`;
  const nowIso = new Date(nowMs).toISOString();
  const displayName = typeof body.displayName === 'string' ? sanitizeText(body.displayName, 40) : '';
  try {
    await dbRun(
      env,
      `INSERT INTO store_users
        (user_id, email_norm, email_raw, password_salt, password_hash, password_iterations, password_algo,
         display_name, status, email_verified, failed_login_count, locked_until, last_login_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 0, NULL, ?, ?, ?)`,
      userId,
      emailNorm,
      emailRaw,
      hashed.salt,
      hashed.hash,
      hashed.iterations,
      hashed.algo,
      displayName || null,
      emailVerified,
      nowIso,
      nowIso,
      nowIso
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/UNIQUE/i.test(message)) {
      throw new ApiError(409, 'EMAIL_ALREADY_REGISTERED', '该邮箱已注册，请直接登录');
    }
    throw error;
  }

  await recordAuthEvent(env, 'register', { userId, emailNorm, ip: clientIp, detail: { emailVerified: emailVerified === 1 } });

  const session = await createSession(env, userId, request, nowMs);
  const userRow = {
    user_id: userId,
    email_norm: emailNorm,
    email_raw: emailRaw,
    display_name: displayName || null,
    email_verified: emailVerified,
    created_at: nowIso,
  };
  const payload = await buildAuthUserPayload(env, userRow, nowMs);
  const wrapped = sessionResponsePayload(
    env,
    session,
    {
      ok: true,
      authenticated: true,
      ...payload,
      expiresAt: session.expiresAt,
      cookieMode: getStoreCookieMode(env),
    }
  );
  return jsonResp(wrapped.body, 200, wrapped.cookies);
}

/* -------------------------------------------------------------------------- */
/* POST /api/store/auth/login                                                  */
/* -------------------------------------------------------------------------- */

export async function handleAuthLogin(
  request: Request,
  env: Env,
  body: Record<string, unknown>,
  clientIp: string,
  nowMs: number = Date.now()
): Promise<Response> {
  if (!(await isAccountsSchemaReady(env))) {
    throw new ApiError(503, 'STORE_SCHEMA_NOT_READY', '商店账号数据库尚未迁移（请先应用 0010_store_accounts_cart.sql）');
  }
  if (!isValidStoreEmail(body.email)) {
    throw new ApiError(400, 'INVALID_EMAIL', '邮箱格式不合法');
  }
  if (typeof body.password !== 'string' || !body.password) {
    throw new ApiError(401, 'INVALID_CREDENTIALS', '邮箱或密码错误');
  }
  const emailNorm = normalizeStoreEmail(body.email);
  const password = body.password;

  const ipKey = `auth_fail:ip:${await sha256Hex(clientIp || 'unknown')}`;
  const emailKey = `auth_fail:email:${await sha256Hex(emailNorm)}`;
  const ipCheck = await checkRateLimited(env, ipKey, LOGIN_FAIL_IP_LIMIT, AUTH_FAIL_WINDOW_SECONDS, nowMs);
  const emailCheck = await checkRateLimited(env, emailKey, LOGIN_FAIL_EMAIL_LIMIT, AUTH_FAIL_WINDOW_SECONDS, nowMs);
  if (ipCheck.limited || emailCheck.limited) {
    throw tooManyAttempts(Math.max(ipCheck.retryAfterSeconds, emailCheck.retryAfterSeconds));
  }

  const user = await dbFirst<StoreUserRow>(
    env,
    'SELECT * FROM store_users WHERE email_norm = ? LIMIT 1',
    emailNorm
  );

  if (!user) {
    // 等时假校验：无论邮箱是否存在都执行一次 PBKDF2
    await verifyStorePassword(password, 'AAAAAAAAAAAAAAAAAAAAAA', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', PASSWORD_ITERATIONS);
    await incrementRate(env, ipKey, AUTH_FAIL_WINDOW_SECONDS, nowMs);
    await incrementRate(env, emailKey, AUTH_FAIL_WINDOW_SECONDS, nowMs);
    await recordAuthEvent(env, 'login_fail', { emailNorm, ip: clientIp, detail: { reason: 'unknown_email' } });
    throw new ApiError(401, 'INVALID_CREDENTIALS', '邮箱或密码错误');
  }

  if (user.locked_until) {
    const lockedMs = Date.parse(user.locked_until);
    if (Number.isFinite(lockedMs) && lockedMs > nowMs) {
      throw tooManyAttempts(Math.ceil((lockedMs - nowMs) / 1000));
    }
  }

  const verified = await verifyStorePassword(
    password,
    user.password_salt,
    user.password_hash,
    Number(user.password_iterations) || PASSWORD_ITERATIONS
  );
  if (!verified) {
    await incrementRate(env, ipKey, AUTH_FAIL_WINDOW_SECONDS, nowMs);
    await incrementRate(env, emailKey, AUTH_FAIL_WINDOW_SECONDS, nowMs);
    const failedCount = Number(user.failed_login_count || 0) + 1;
    const nowIso = new Date(nowMs).toISOString();
    let lockedUntil: string | null = user.locked_until ?? null;
    if (failedCount >= USER_LOCK_THRESHOLD) {
      lockedUntil = new Date(nowMs + USER_LOCK_SECONDS * 1000).toISOString();
    }
    try {
      await dbRun(
        env,
        'UPDATE store_users SET failed_login_count = ?, locked_until = ?, updated_at = ? WHERE user_id = ?',
        failedCount,
        lockedUntil,
        nowIso,
        user.user_id
      );
    } catch {
      // ignore
    }
    await recordAuthEvent(env, 'login_fail', {
      userId: user.user_id,
      emailNorm,
      ip: clientIp,
      detail: { reason: 'bad_password', failedCount },
    });
    if (lockedUntil && failedCount >= USER_LOCK_THRESHOLD) {
      throw tooManyAttempts(USER_LOCK_SECONDS);
    }
    throw new ApiError(401, 'INVALID_CREDENTIALS', '邮箱或密码错误');
  }

  if (user.status !== 'active') {
    throw new ApiError(403, 'ACCOUNT_DISABLED', '账号已被停用，请联系客服');
  }

  const nowIso = new Date(nowMs).toISOString();
  await clearRateKey(env, ipKey);
  await clearRateKey(env, emailKey);
  try {
    await dbRun(
      env,
      'UPDATE store_users SET failed_login_count = 0, locked_until = NULL, last_login_at = ?, updated_at = ? WHERE user_id = ?',
      nowIso,
      nowIso,
      user.user_id
    );
  } catch {
    // ignore
  }
  const session = await createSession(env, user.user_id, request, nowMs);
  await recordAuthEvent(env, 'login_ok', { userId: user.user_id, emailNorm, ip: clientIp });

  const payload = await buildAuthUserPayload(
    env,
    {
      user_id: user.user_id,
      email_norm: user.email_norm,
      email_raw: user.email_raw,
      display_name: user.display_name,
      email_verified: user.email_verified,
      created_at: user.created_at,
    },
    nowMs
  );
  const wrapped = sessionResponsePayload(env, session, {
    ok: true,
    authenticated: true,
    ...payload,
    expiresAt: session.expiresAt,
    cookieMode: getStoreCookieMode(env),
  });
  return jsonResp(wrapped.body, 200, wrapped.cookies);
}

/* -------------------------------------------------------------------------- */
/* POST /api/store/auth/logout                                                 */
/* -------------------------------------------------------------------------- */

export async function handleAuthLogout(
  request: Request,
  env: Env,
  nowMs: number = Date.now()
): Promise<Response> {
  const token = extractSessionToken(request, env);
  const session = token ? await getOptionalStoreSession(request, env, nowMs) : null;
  if (token) await revokeSessionByToken(env, token);
  if (session) {
    await recordAuthEvent(env, 'logout', { userId: session.userId, emailNorm: session.emailNorm, ip: getClientIpFromRequest(request) });
  }
  return jsonResp({ ok: true, authenticated: false }, 200, [buildClearSessionCookie()]);
}

/* -------------------------------------------------------------------------- */
/* GET /api/store/auth/session                                                 */
/* -------------------------------------------------------------------------- */

export async function handleAuthSession(
  request: Request,
  env: Env,
  nowMs: number = Date.now()
): Promise<Response> {
  const cookieMode = getStoreCookieMode(env);
  if (!(await isAccountsSchemaReady(env))) {
    return jsonResp({ ok: true, authenticated: false, cookieMode, accountsEnabled: false });
  }
  const session = await getOptionalStoreSession(request, env, nowMs);
  if (!session) {
    return jsonResp({ ok: true, authenticated: false, cookieMode });
  }
  const payload = await buildAuthUserPayload(
    env,
    {
      user_id: session.userId,
      email_norm: session.emailNorm,
      email_raw: session.emailRaw,
      display_name: session.displayName || null,
      email_verified: session.emailVerified ? 1 : 0,
      created_at: '',
    },
    nowMs
  );
  // 补充真实 created_at
  try {
    const row = await dbFirst<{ created_at: string }>(
      env,
      'SELECT created_at FROM store_users WHERE user_id = ? LIMIT 1',
      session.userId
    );
    if (row && payload.user && typeof payload.user === 'object') {
      (payload.user as Record<string, unknown>).createdAt = String(row.created_at);
    }
  } catch {
    // ignore
  }
  return jsonResp({
    ok: true,
    authenticated: true,
    ...payload,
    cookieMode,
    expiresAt: session.expiresAt,
  });
}

/* -------------------------------------------------------------------------- */
/* POST /api/store/auth/password/change                                        */
/* -------------------------------------------------------------------------- */

export async function handlePasswordChange(
  request: Request,
  env: Env,
  body: Record<string, unknown>,
  clientIp: string,
  nowMs: number = Date.now()
): Promise<Response> {
  const session = await requireStoreSession(request, env, nowMs);
  const currentPassword = body.currentPassword;
  const newPassword = body.newPassword;
  if (typeof currentPassword !== 'string' || !currentPassword) {
    throw new ApiError(400, 'INVALID_CREDENTIALS', '请输入当前密码');
  }
  const newError = validateStorePassword(newPassword);
  if (newError) throw new ApiError(400, 'WEAK_PASSWORD', newError);
  if (currentPassword === newPassword) {
    throw new ApiError(400, 'WEAK_PASSWORD', '新密码不能与当前密码相同');
  }
  const user = await dbFirst<StoreUserRow>(
    env,
    'SELECT * FROM store_users WHERE user_id = ? LIMIT 1',
    session.userId
  );
  if (!user) throw new ApiError(401, 'SESSION_EXPIRED', '登录状态已失效，请重新登录');
  const verified = await verifyStorePassword(
    currentPassword,
    user.password_salt,
    user.password_hash,
    Number(user.password_iterations) || PASSWORD_ITERATIONS
  );
  if (!verified) {
    await recordAuthEvent(env, 'login_fail', { userId: user.user_id, emailNorm: user.email_norm, ip: clientIp, detail: { reason: 'password_change_bad_current' } });
    throw new ApiError(401, 'INVALID_CREDENTIALS', '当前密码不正确');
  }
  const hashed = await hashStorePassword(String(newPassword));
  const nowIso = new Date(nowMs).toISOString();
  await dbRun(
    env,
    `UPDATE store_users
     SET password_salt = ?, password_hash = ?, password_iterations = ?, password_algo = ?, updated_at = ?
     WHERE user_id = ?`,
    hashed.salt,
    hashed.hash,
    hashed.iterations,
    hashed.algo,
    nowIso,
    user.user_id
  );
  // 吊销该用户其他会话，保留当前会话
  await revokeAllUserSessions(env, user.user_id, session.sessionId);
  await recordAuthEvent(env, 'password_change', { userId: user.user_id, emailNorm: user.email_norm, ip: clientIp });
  return jsonResp({ ok: true, changed: true });
}

/* -------------------------------------------------------------------------- */
/* POST /api/store/auth/password/reset/request                                 */
/* -------------------------------------------------------------------------- */

export async function handlePasswordResetRequest(
  env: Env,
  body: Record<string, unknown>,
  clientIp: string,
  nowMs: number = Date.now()
): Promise<Response> {
  if (!(await isAccountsSchemaReady(env))) {
    throw new ApiError(503, 'STORE_SCHEMA_NOT_READY', '商店账号数据库尚未迁移（请先应用 0010_store_accounts_cart.sql）');
  }
  if (!isValidStoreEmail(body.email)) {
    throw new ApiError(400, 'INVALID_EMAIL', '邮箱格式不合法');
  }
  const emailNorm = normalizeStoreEmail(body.email);
  const user = await dbFirst<StoreUserRow>(
    env,
    'SELECT * FROM store_users WHERE email_norm = ? LIMIT 1',
    emailNorm
  );
  if (!user) {
    // 防枚举：不存在邮箱仍消耗同等限流计数，统一返回 200
    const ipKey = `email_code:ip:${await sha256Hex(clientIp || 'unknown')}`;
    await incrementRate(env, ipKey, EMAIL_CODE_WINDOW_SECONDS, nowMs);
    return jsonResp({ ok: true, sent: true, message: '如果该邮箱已注册，我们已发送重置验证码' });
  }
  let result: { sent: boolean; devCode?: string; degraded?: boolean };
  try {
    result = await issueEmailCode(env, emailNorm, 'reset_password', clientIp, nowMs);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    result = { sent: false, degraded: true };
  }
  const payload: Record<string, unknown> = {
    ok: true,
    sent: result.sent !== false,
    message: '如果该邮箱已注册，我们已发送重置验证码',
  };
  if (result.devCode) payload.devCode = result.devCode;
  if (result.degraded) payload.degraded = true;
  return jsonResp(payload);
}

/* -------------------------------------------------------------------------- */
/* POST /api/store/auth/password/reset/confirm                                 */
/* -------------------------------------------------------------------------- */

export async function handlePasswordResetConfirm(
  env: Env,
  body: Record<string, unknown>,
  clientIp: string,
  nowMs: number = Date.now()
): Promise<Response> {
  if (!(await isAccountsSchemaReady(env))) {
    throw new ApiError(503, 'STORE_SCHEMA_NOT_READY', '商店账号数据库尚未迁移（请先应用 0010_store_accounts_cart.sql）');
  }
  if (!isValidStoreEmail(body.email)) {
    throw new ApiError(400, 'INVALID_EMAIL', '邮箱格式不合法');
  }
  const emailNorm = normalizeStoreEmail(body.email);
  const newError = validateStorePassword(body.newPassword);
  if (newError) throw new ApiError(400, 'WEAK_PASSWORD', newError);
  const ok = await verifyEmailCode(env, emailNorm, 'reset_password', body.code, nowMs);
  if (!ok) {
    throw new ApiError(400, 'INVALID_EMAIL_CODE', '邮箱验证码无效或已过期');
  }
  const user = await dbFirst<StoreUserRow>(
    env,
    'SELECT * FROM store_users WHERE email_norm = ? LIMIT 1',
    emailNorm
  );
  if (!user) {
    throw new ApiError(400, 'INVALID_EMAIL_CODE', '邮箱验证码无效或已过期');
  }
  const hashed = await hashStorePassword(String(body.newPassword));
  const nowIso = new Date(nowMs).toISOString();
  await dbRun(
    env,
    `UPDATE store_users
     SET password_salt = ?, password_hash = ?, password_iterations = ?, password_algo = ?,
         failed_login_count = 0, locked_until = NULL, updated_at = ?
     WHERE user_id = ?`,
    hashed.salt,
    hashed.hash,
    hashed.iterations,
    hashed.algo,
    nowIso,
    user.user_id
  );
  await revokeAllUserSessions(env, user.user_id);
  await recordAuthEvent(env, 'password_change', {
    userId: user.user_id,
    emailNorm,
    ip: clientIp,
    detail: { reset: true },
  });
  return jsonResp({ ok: true, reset: true });
}

/* -------------------------------------------------------------------------- */
/* 历史订单归集                                                                */
/* -------------------------------------------------------------------------- */

interface AccessOrderRow {
  order_id: string;
  pin_salt: string;
  pin_hash: string;
  user_id: string | null;
}

function claimFailKey(userId: string): string {
  return `claim_fail:user:${userId}`;
}

async function claimOrdersForRows(
  env: Env,
  userId: string,
  orderIds: string[],
  claimSource: 'pin' | 'email_code',
  nowIso: string
): Promise<number> {
  let claimed = 0;
  for (const orderId of orderIds) {
    const result = await dbRun(
      env,
      `UPDATE store_order_access
       SET user_id = ?, claim_source = ?, claimed_at = ?
       WHERE order_id = ? AND (user_id IS NULL OR user_id = ?)`,
      userId,
      claimSource,
      nowIso,
      orderId,
      userId
    );
    claimed += Number(result?.meta?.changes ?? 0);
  }
  return claimed;
}

export async function handleClaimEmailCode(
  request: Request,
  env: Env,
  clientIp: string,
  nowMs: number = Date.now()
): Promise<Response> {
  const session = await requireStoreSession(request, env, nowMs);
  if (!(await isOrderAccessV2ColumnsReady(env))) {
    throw new ApiError(503, 'STORE_SCHEMA_NOT_READY', '商店订单归集字段尚未迁移');
  }
  let result: { sent: boolean; devCode?: string; degraded?: boolean };
  try {
    result = await issueEmailCode(env, session.emailNorm, 'claim_orders', clientIp, nowMs);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    result = { sent: false, degraded: true };
  }
  const payload: Record<string, unknown> = { ok: true, sent: result.sent !== false };
  if (result.devCode) payload.devCode = result.devCode;
  if (result.degraded) payload.degraded = true;
  return jsonResp(payload);
}

export async function handleClaimOrders(
  request: Request,
  env: Env,
  body: Record<string, unknown>,
  clientIp: string,
  nowMs: number = Date.now()
): Promise<Response> {
  const session = await requireStoreSession(request, env, nowMs);
  if (!(await isOrderAccessV2ColumnsReady(env))) {
    throw new ApiError(503, 'STORE_SCHEMA_NOT_READY', '商店订单归集字段尚未迁移');
  }
  const failKey = claimFailKey(session.userId);
  const failCheck = await checkRateLimited(env, failKey, CLAIM_FAIL_LIMIT, CLAIM_FAIL_WINDOW_SECONDS, nowMs);
  if (failCheck.limited) throw tooManyAttempts(failCheck.retryAfterSeconds);

  const nowIso = new Date(nowMs).toISOString();
  const emailCode = body.emailCode;
  const queryPinRaw = body.queryPin !== undefined ? body.queryPin : body.queryPassword;
  const hasEmailCode = emailCode !== undefined && emailCode !== null && emailCode !== '';
  const hasQueryPin = queryPinRaw !== undefined && queryPinRaw !== null && queryPinRaw !== '';

  if (!hasEmailCode && !hasQueryPin) {
    throw new ApiError(400, 'EMAIL_CODE_REQUIRED', '请提供原查单密码或邮箱验证码');
  }

  let matchedOrderIds: string[] = [];
  let claimSource: 'pin' | 'email_code' = 'pin';

  if (hasEmailCode) {
    const codeOk = await verifyEmailCode(env, session.emailNorm, 'claim_orders', emailCode, nowMs);
    if (!codeOk) {
      await incrementRate(env, failKey, CLAIM_FAIL_WINDOW_SECONDS, nowMs);
      throw new ApiError(400, 'INVALID_EMAIL_CODE', '邮箱验证码无效或已过期');
    }
    const rows = await dbAll<AccessOrderRow>(
      env,
      `SELECT order_id, pin_salt, pin_hash, user_id FROM store_order_access
       WHERE buyer_contact_norm = ? ORDER BY created_at DESC`,
      `email:${session.emailNorm}`
    );
    const conflicts = rows.filter((row) => row.user_id && row.user_id !== session.userId);
    if (conflicts.length > 0) {
      throw new ApiError(409, 'ORDER_ALREADY_CLAIMED', '部分订单已被其他账号归集，请联系客服处理');
    }
    matchedOrderIds = rows.filter((row) => !row.user_id || row.user_id === session.userId).map((row) => row.order_id);
    claimSource = 'email_code';
  } else {
    if (typeof queryPinRaw !== 'string' || !QUERY_PIN_PATTERN.test(queryPinRaw.trim())) {
      throw new ApiError(400, 'INVALID_QUERY_PIN', '查单密码需为 4–6 位字母或数字');
    }
    const queryPin = queryPinRaw.trim();
    let targetNorm = `email:${session.emailNorm}`;
    let contactKind: 'email' | 'qq' = 'email';
    if (body.contact !== undefined && body.contact !== null && body.contact !== '') {
      const normalized = normalizeBuyerContact(body.contact);
      if (!normalized) {
        // 统一按未找到处理，避免泄露格式判断细节
        await verifyQueryPin(queryPin, '00'.repeat(16), '00'.repeat(32));
        await incrementRate(env, failKey, CLAIM_FAIL_WINDOW_SECONDS, nowMs);
        await recordAuthEvent(env, 'claim_orders', {
          userId: session.userId,
          emailNorm: session.emailNorm,
          ip: clientIp,
          detail: { ok: false, reason: 'invalid_contact' },
        });
        throw new ApiError(404, 'CLAIM_NOT_FOUND', '未找到匹配的订单，请核对查单密码');
      }
      if (normalized.kind === 'email' && normalized.normalized !== `email:${session.emailNorm}`) {
        await verifyQueryPin(queryPin, '00'.repeat(16), '00'.repeat(32));
        await incrementRate(env, failKey, CLAIM_FAIL_WINDOW_SECONDS, nowMs);
        await recordAuthEvent(env, 'claim_orders', {
          userId: session.userId,
          emailNorm: session.emailNorm,
          ip: clientIp,
          detail: { ok: false, reason: 'email_mismatch' },
        });
        throw new ApiError(404, 'CLAIM_NOT_FOUND', '未找到匹配的订单，请核对查单密码');
      }
      targetNorm = normalized.normalized;
      contactKind = normalized.kind;
    }

    const rows = await dbAll<AccessOrderRow>(
      env,
      `SELECT order_id, pin_salt, pin_hash, user_id FROM store_order_access
       WHERE buyer_contact_norm = ? ORDER BY created_at DESC`,
      targetNorm
    );
    const matched: AccessOrderRow[] = [];
    for (const row of rows) {
      const ok = await verifyQueryPin(queryPin, String(row.pin_salt ?? ''), String(row.pin_hash ?? ''));
      if (ok) matched.push(row);
    }
    if (matched.length === 0) {
      await verifyQueryPin(queryPin, '00'.repeat(16), '00'.repeat(32));
      await incrementRate(env, failKey, CLAIM_FAIL_WINDOW_SECONDS, nowMs);
      await recordAuthEvent(env, 'claim_orders', {
        userId: session.userId,
        emailNorm: session.emailNorm,
        ip: clientIp,
        detail: { ok: false, reason: 'no_match', contactKind },
      });
      throw new ApiError(404, 'CLAIM_NOT_FOUND', '未找到匹配的订单，请核对查单密码');
    }
    const conflicts = matched.filter((row) => row.user_id && row.user_id !== session.userId);
    if (conflicts.length > 0) {
      throw new ApiError(409, 'ORDER_ALREADY_CLAIMED', '部分订单已被其他账号归集，请联系客服处理');
    }
    matchedOrderIds = matched
      .filter((row) => !row.user_id || row.user_id === session.userId)
      .map((row) => row.order_id);
    claimSource = 'pin';
  }

  await clearRateKey(env, failKey);
  const claimedCount = await claimOrdersForRows(env, session.userId, matchedOrderIds, claimSource, nowIso);
  await recordAuthEvent(env, 'claim_orders', {
    userId: session.userId,
    emailNorm: session.emailNorm,
    ip: clientIp,
    detail: { ok: true, claimSource, matched: matchedOrderIds.length, claimedCount },
  });

  const orders = await loadUserOrderSummariesByIds(env, session.userId, matchedOrderIds);
  return jsonResp({
    ok: true,
    claimedCount,
    matchedCount: matchedOrderIds.length,
    orders,
  });
}

/* -------------------------------------------------------------------------- */
/* 个人中心：概览 / 订单列表 / 订单详情                                          */
/* -------------------------------------------------------------------------- */

interface UserOrderJoinRow {
  order_id: string;
  query_token: string;
  sku_id: string;
  sku_name: string;
  quantity: number;
  unit_price_cents: number;
  amount_cents: number;
  kind: string;
  mode: string;
  status: string;
  fulfillment_status: string;
  fulfillment_kind: string;
  member_priced: number;
  contact: string;
  fulfillment_note: string | null;
  created_at: string;
  updated_at: string;
  paid_at: string | null;
  delivered_at: string | null;
  expires_at: string | null;
  voucher_code: string | null;
  delivery_code: string | null;
  item_count?: number;
  checkout_source?: string;
}

async function loadUserOrderRows(
  env: Env,
  userId: string,
  options: { limit: number; cursor?: { createdAt: string; orderId: string } | null }
): Promise<UserOrderJoinRow[]> {
  const params: unknown[] = [userId];
  let cursorSql = '';
  if (options.cursor) {
    cursorSql = ' AND (o.created_at < ? OR (o.created_at = ? AND o.order_id < ?))';
    params.push(options.cursor.createdAt, options.cursor.createdAt, options.cursor.orderId);
  }
  params.push(options.limit + 1);
  return dbAll<UserOrderJoinRow>(
    env,
    `SELECT o.* FROM store_order_access a
     JOIN store_orders o ON o.order_id = a.order_id
     WHERE a.user_id = ?${cursorSql}
     ORDER BY o.created_at DESC, o.order_id DESC
     LIMIT ?`,
    ...params
  );
}

function encodeCursor(createdAt: string, orderId: string): string {
  const bytes = textEncoder.encode(JSON.stringify({ c: createdAt, o: orderId }));
  return bytesToBase64Url(bytes);
}

function decodeCursor(raw: unknown): { createdAt: string; orderId: string } | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const bytes = base64UrlToBytes(raw);
    const text = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(text) as { c?: unknown; o?: unknown };
    if (typeof parsed.c === 'string' && typeof parsed.o === 'string') {
      return { createdAt: parsed.c, orderId: parsed.o };
    }
    return null;
  } catch {
    return null;
  }
}

async function buildUserOrderSummary(
  env: Env,
  row: UserOrderJoinRow,
  options: { includeCodes?: boolean } = {}
): Promise<Record<string, unknown>> {
  const amountCents = Number(row.amount_cents);
  const itemRows = await loadOrderItemsSafe(env, row.order_id);
  const reveal = options.includeCodes === true && row.status === 'PAID' && row.fulfillment_status !== 'REVOKED';
  const items: PublicOrderItemView[] = itemRows.length > 0
    ? itemRows.map((item) =>
        toPublicOrderItemView(item, {
          includeCodes: reveal && item.fulfillment_status !== 'REVOKED',
        })
      )
    : [
        synthesizeOrderItemFromRow(
          {
            sku_id: row.sku_id,
            sku_name: row.sku_name,
            quantity: Number(row.quantity),
            unit_price_cents: Number(row.unit_price_cents),
            amount_cents: amountCents,
            fulfillment_status: row.fulfillment_status,
            fulfillment_kind: row.fulfillment_kind,
            delivery_code: row.delivery_code,
            voucher_code: row.voucher_code,
            delivered_at: row.delivered_at,
          },
          { includeCodes: reveal }
        ),
      ];
  const summary: Record<string, unknown> = {
    orderId: row.order_id,
    skuId: row.sku_id,
    skuName: row.sku_name,
    quantity: Number(row.quantity),
    amount: formatCents(amountCents),
    amountCents,
    status: row.status,
    fulfillmentStatus: row.fulfillment_status,
    fulfillmentKind: row.fulfillment_kind,
    itemCount: itemRows.length > 0 ? itemRows.length : Number(row.item_count ?? 1),
    items,
    createdAt: row.created_at,
    paidAt: row.paid_at || '',
    deliveredAt: row.delivered_at || '',
    expiresAt: row.expires_at || '',
  };
  if (row.status === 'PAID' && row.fulfillment_status !== 'REVOKED') {
    if (row.voucher_code) summary.voucherCode = row.voucher_code;
    if (row.delivery_code) summary.deliveryCode = row.delivery_code;
  }
  return summary;
}

async function loadUserOrderSummariesByIds(
  env: Env,
  userId: string,
  orderIds: string[]
): Promise<Record<string, unknown>[]> {
  if (orderIds.length === 0) return [];
  const placeholders = orderIds.map(() => '?').join(',');
  const rows = await dbAll<UserOrderJoinRow>(
    env,
    `SELECT o.* FROM store_order_access a
     JOIN store_orders o ON o.order_id = a.order_id
     WHERE a.user_id = ? AND o.order_id IN (${placeholders})
     ORDER BY o.created_at DESC, o.order_id DESC`,
    userId,
    ...orderIds
  );
  const result: Record<string, unknown>[] = [];
  for (const row of rows) {
    result.push(await buildUserOrderSummary(env, row));
  }
  return result;
}

export async function handleAccountOverview(
  request: Request,
  env: Env,
  nowMs: number = Date.now()
): Promise<Response> {
  const session = await requireStoreSession(request, env, nowMs);
  const membership = await resolveMembershipForUser(env, session.userId, nowMs);
  const quota = await buildAccountQuotaView(env, membership.active ? membership.orderId : null, nowMs);
  const userRow = await dbFirst<StoreUserRow>(
    env,
    'SELECT * FROM store_users WHERE user_id = ? LIMIT 1',
    session.userId
  );
  const countRow = await dbFirst<{ total: number }>(
    env,
    `SELECT COUNT(*) AS total FROM store_order_access a
     JOIN store_orders o ON o.order_id = a.order_id
     WHERE a.user_id = ?`,
    session.userId
  );
  const latestRows = await loadUserOrderRows(env, session.userId, { limit: 5 });
  const latestOrders: Record<string, unknown>[] = [];
  for (const row of latestRows.slice(0, 5)) {
    latestOrders.push(await buildUserOrderSummary(env, row));
  }
  return jsonResp({
    ok: true,
    user: toPublicUser({
      user_id: session.userId,
      email_raw: session.emailRaw,
      display_name: userRow?.display_name ?? session.displayName,
      email_verified: userRow?.email_verified ?? (session.emailVerified ? 1 : 0),
      created_at: userRow?.created_at ?? '',
    }),
    membership: buildMembershipPublic(membership, quota),
    quota,
    orderCount: Number(countRow?.total ?? 0),
    latestOrders,
  });
}

export async function handleAccountOrders(
  request: Request,
  env: Env,
  url: URL,
  nowMs: number = Date.now()
): Promise<Response> {
  const session = await requireStoreSession(request, env, nowMs);
  const rawLimit = Number.parseInt(url.searchParams.get('limit') || '20', 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, rawLimit)) : 20;
  const cursor = decodeCursor(url.searchParams.get('cursor'));
  const rows = await loadUserOrderRows(env, session.userId, { limit, cursor });
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const orders: Record<string, unknown>[] = [];
  for (const row of pageRows) {
    orders.push(await buildUserOrderSummary(env, row));
  }
  const payload: Record<string, unknown> = { ok: true, orders };
  if (hasMore && pageRows.length > 0) {
    const last = pageRows[pageRows.length - 1];
    payload.nextCursor = encodeCursor(last.created_at, last.order_id);
  }
  return jsonResp(payload);
}

export async function handleAccountOrderDetail(
  request: Request,
  env: Env,
  orderId: string,
  nowMs: number = Date.now()
): Promise<Response> {
  const session = await requireStoreSession(request, env, nowMs);
  if (!orderId || !VALID_ORDER_ID.test(orderId)) {
    throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
  }
  const row = await dbFirst<UserOrderJoinRow>(
    env,
    `SELECT o.* FROM store_order_access a
     JOIN store_orders o ON o.order_id = a.order_id
     WHERE a.user_id = ? AND o.order_id = ?
     LIMIT 1`,
    session.userId,
    orderId
  );
  if (!row) {
    throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
  }
  const summary = await buildUserOrderSummary(env, row, { includeCodes: true });
  const meta = await dbFirst<{ subtotal_cents: number; discount_cents: number; coupon_code: string | null; account_info: string | null }>(
    env,
    'SELECT subtotal_cents, discount_cents, coupon_code, account_info FROM store_order_meta WHERE order_id = ? LIMIT 1',
    orderId
  );
  const membership = await resolveMembershipForUser(env, session.userId, nowMs);
  const quota = await buildAccountQuotaView(env, membership.active ? membership.orderId : null, nowMs);

  // 关联教程 slug（0010 就绪时）
  let tutorialBySku = new Map<string, string>();
  try {
    const items = summary.items as PublicOrderItemView[];
    const skus = items.map((item) => item.skuId);
    if (skus.length > 0) {
      const placeholders = skus.map(() => '?').join(',');
      const products = await dbAll<{ sku_id: string; tutorial_slug?: string | null }>(
        env,
        `SELECT sku_id, tutorial_slug FROM store_products WHERE sku_id IN (${placeholders})`,
        ...skus
      );
      for (const product of products) {
        if (product.tutorial_slug) tutorialBySku.set(String(product.sku_id), String(product.tutorial_slug));
      }
    }
  } catch {
    tutorialBySku = new Map();
  }
  const itemsWithTutorial = (summary.items as PublicOrderItemView[]).map((item) => ({
    ...item,
    tutorialSlug: tutorialBySku.get(item.skuId) || null,
  }));
  summary.items = itemsWithTutorial;

  return jsonResp({
    ok: true,
    order: {
      ...summary,
      items: itemsWithTutorial,
      subtotal: formatCents(Number(meta?.subtotal_cents ?? row.amount_cents)),
      discount: formatCents(Number(meta?.discount_cents ?? 0)),
      couponCode: meta?.coupon_code || '',
      accountInfo: meta?.account_info || row.fulfillment_note || '',
      contact: row.contact || '',
    },
    items: itemsWithTutorial,
    membership: buildMembershipPublic(membership, quota),
    quota,
  });
}

export function isAccountsEnabled(env: Env): boolean {
  const raw = typeof env?.STORE_ACCOUNTS_ENABLED === 'string' ? env.STORE_ACCOUNTS_ENABLED.trim().toLowerCase() : '';
  if (raw === 'false' || raw === '0' || raw === 'off') return false;
  return true;
}

/** 供其他模块复用：按 ID 读取用户邮箱（用于登录态下单） */
export async function getStoreUserEmail(env: Env, userId: string): Promise<string> {
  try {
    const row = await dbFirst<{ email_raw: string }>(
      env,
      'SELECT email_raw FROM store_users WHERE user_id = ? LIMIT 1',
      userId
    );
    return row?.email_raw ? String(row.email_raw) : '';
  } catch {
    return '';
  }
}

export { dbStmt, getStoreDb };
export type { D1Result };
