/**
 * 商店订单查单凭据与会员凭证辅助模块（0005_store_contact_lookup_and_terms.sql）
 * ---------------------------------------------------------------------------
 * 职责：
 *  - 邮箱 / QQ 联系人规范化与严格校验（只接受有效邮箱或 5–12 位非 0 开头 QQ）
 *  - 4–6 位字母数字查单密码校验、随机盐 + PBKDF2-SHA256 哈希与常量时间验签
 *  - store_order_access 写入语句构建（插入忽略 / 管理员重置 upsert）
 *  - 0004 目录表 + 0005 查单表就绪检测（未迁移返回 503 STORE_SCHEMA_NOT_READY）
 *  - 查单失败双维度限流计数（哈希 IP + 哈希 buyer_contact_norm，窗口 900 秒、上限 5 次）
 *  - 无状态会员价核验：store_order_access → store_memberships 有效未过期未撤销
 *
 * 注意：本模块仅依赖 types / errors / catalog，不反向依赖 store.ts 或 catalog-promo.ts，
 * 供各业务模块复用，避免循环依赖。
 */

import type { D1Database, D1PreparedStatement, Env, KVNamespace } from './types.ts';
import { ApiError } from './errors.ts';
import { sanitizeText } from './catalog.ts';

/* -------------------------------------------------------------------------- */
/* 常量                                                                        */
/* -------------------------------------------------------------------------- */

export const QUERY_PIN_PATTERN = /^[A-Za-z0-9]{4,6}$/;
const EMAIL_CONTACT_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const QQ_CONTACT_PATTERN = /^(?:qq\s*[:：]?\s*)?([1-9]\d{4,11})$/i;
const MAX_CONTACT_RAW_LENGTH = 120;

/** 查单密码哈希配置：随机 16 字节盐 + SHA-256 + 10000 次迭代 */
export const QUERY_PIN_SALT_BYTES = 16;
export const QUERY_PIN_ITERATIONS = 10000;
export const QUERY_PIN_HASH_BITS = 256;

/** 查单失败限流：双维度（IP / 联系人）各 5 次失败锁 15 分钟 */
export const LOOKUP_FAIL_PREFIX = 'lookup_fail:';
export const LOOKUP_MAX_FAILURES = 5;
export const LOOKUP_LOCK_SECONDS = 900;

const CATALOG_SCHEMA_TABLES = [
  'store_products',
  'store_coupons',
  'store_settings',
  'store_order_meta',
  'store_product_overrides',
];

const textEncoder = new TextEncoder();

/* -------------------------------------------------------------------------- */
/* 校验与规范化                                                                */
/* -------------------------------------------------------------------------- */

export type BuyerContactKind = 'email' | 'qq';

export interface NormalizedBuyerContact {
  /** 清洗后的原始联系人展示值（≤120 字符，保留邮箱大小写 / QQ 前缀原貌） */
  raw: string;
  /** 规范化查询键：email:<小写邮箱> 或 qq:<5-12位数字> */
  normalized: string;
  kind: BuyerContactKind;
}

/** 规范化买家联系人：仅接受有效邮箱或 5–12 位非 0 开头 QQ（可带 qq/QQ 前缀），否则返回 null */
export function normalizeBuyerContact(raw: unknown): NormalizedBuyerContact | null {
  if (typeof raw !== 'string') return null;
  const rawClean = sanitizeText(raw, MAX_CONTACT_RAW_LENGTH);
  if (!rawClean) return null;
  if (EMAIL_CONTACT_PATTERN.test(rawClean)) {
    return { raw: rawClean, normalized: `email:${rawClean.toLowerCase()}`, kind: 'email' };
  }
  const qqMatch = QQ_CONTACT_PATTERN.exec(rawClean);
  if (qqMatch) {
    return { raw: rawClean, normalized: `qq:${qqMatch[1]}`, kind: 'qq' };
  }
  return null;
}

export function requireBuyerContact(raw: unknown): NormalizedBuyerContact {
  const normalized = normalizeBuyerContact(raw);
  if (!normalized) {
    throw new ApiError(400, 'INVALID_BUYER_CONTACT', '请填写有效的邮箱地址或 QQ 号');
  }
  return normalized;
}

/** 严格校验查单密码：4–6 位数字或字母 */
export function requireQueryPin(raw: unknown): string {
  if (typeof raw !== 'string' || !QUERY_PIN_PATTERN.test(raw)) {
    throw new ApiError(400, 'INVALID_QUERY_PIN', '查单密码必须为 4–6 位数字或字母');
  }
  return raw;
}

/** 可选 queryPin：未提供 / null / 空字符串视为未设置；提供则必须严格合法 */
export function parseOptionalQueryPin(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  return requireQueryPin(raw);
}

function isProvidedValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

/** 请求体是否携带 memberContact / memberQueryPin / memberQueryPassword（任一非空即视为尝试使用联系人会员凭证） */
export function hasMemberContactCredential(body: Record<string, unknown>): boolean {
  return (
    isProvidedValue(body.memberContact) ||
    isProvidedValue(body.memberQueryPin) ||
    isProvidedValue(body.memberQueryPassword)
  );
}

/* -------------------------------------------------------------------------- */
/* 哈希与密码学                                                                */
/* -------------------------------------------------------------------------- */

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(text));
  return bytesToHex(new Uint8Array(digest));
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

/** PBKDF2-SHA256 派生查单密码哈希（十六进制，256 bit） */
export async function deriveQueryPinHash(
  pin: string,
  saltHex: string,
  iterations: number = QUERY_PIN_ITERATIONS
): Promise<string | null> {
  const saltBytes = hexToBytes(saltHex);
  if (!saltBytes || saltBytes.length === 0) return null;
  try {
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      textEncoder.encode(pin),
      'PBKDF2',
      false,
      ['deriveBits']
    );
    const bits = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: saltBytes as unknown as BufferSource,
        iterations,
        hash: 'SHA-256',
      },
      keyMaterial,
      QUERY_PIN_HASH_BITS
    );
    return bytesToHex(new Uint8Array(bits));
  } catch {
    return null;
  }
}

/** 常量时间比较两个十六进制/文本字符串（长度差异同样参与比较） */
export function constantTimeEqualText(a: string, b: string): boolean {
  const left = String(a ?? '').toLowerCase();
  const right = String(b ?? '').toLowerCase();
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    diff |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export interface QueryPinDigest {
  pinSalt: string;
  pinHash: string;
}

/** 生成随机 16 字节盐并计算查单密码哈希 */
export async function createQueryPinDigest(pin: string): Promise<QueryPinDigest> {
  const pinSalt = randomHex(QUERY_PIN_SALT_BYTES);
  const pinHash = await deriveQueryPinHash(pin, pinSalt, QUERY_PIN_ITERATIONS);
  if (!pinHash) throw new ApiError(500, 'QUERY_PIN_HASH_FAILED', '查单密码处理失败，请稍后重试');
  return { pinSalt, pinHash };
}

/** 校验查单密码与盐/哈希是否匹配（常量时间比较） */
export async function verifyQueryPin(
  pin: string,
  saltHex: string,
  expectedHashHex: string
): Promise<boolean> {
  const expected = String(expectedHashHex ?? '').toLowerCase();
  if (!expected) return false;
  const derived = await deriveQueryPinHash(pin, String(saltHex ?? ''), QUERY_PIN_ITERATIONS);
  if (!derived) return false;
  return constantTimeEqualText(derived, expected);
}

/* -------------------------------------------------------------------------- */
/* 写入凭据与 SQL 语句构建                                                      */
/* -------------------------------------------------------------------------- */

export interface OrderAccessWrite {
  contactNorm: string;
  contactRaw: string;
  pinSalt: string;
  pinHash: string;
  /** 0010：登录账号归集（仅当库已迁移 0010 且调用方显式传入时写入） */
  userId?: string | null;
  claimSource?: string | null;
  claimedAt?: string | null;
}

/**
 * 下单兼容写入：queryPin 未提供返回 null；提供则严格校验 queryPin 与联系人并生成盐/哈希。
 * 错误：INVALID_QUERY_PIN / INVALID_BUYER_CONTACT（400）。
 */
export async function buildOrderAccessCredential(
  contactRaw: unknown,
  queryPinRaw: unknown
): Promise<OrderAccessWrite | null> {
  if (queryPinRaw === undefined || queryPinRaw === null || queryPinRaw === '') return null;
  const pin = requireQueryPin(queryPinRaw);
  const contact = requireBuyerContact(contactRaw);
  const digest = await createQueryPinDigest(pin);
  return {
    contactNorm: contact.normalized,
    contactRaw: contact.raw,
    pinSalt: digest.pinSalt,
    pinHash: digest.pinHash,
  };
}

/** 登录态下单且未设置查单密码时写入的占位凭据：绑定 user_id，但查单密码不可匹配（仅账号内可见） */
export async function buildUserBoundOrderAccess(
  contactRaw: unknown,
  userId: string,
  claimSource = 'checkout'
): Promise<OrderAccessWrite> {
  const contact = requireBuyerContact(contactRaw);
  const pinSalt = randomHex(QUERY_PIN_SALT_BYTES);
  const pinHash = randomHex(32);
  return {
    contactNorm: contact.normalized,
    contactRaw: contact.raw,
    pinSalt,
    pinHash,
    userId,
    claimSource,
    claimedAt: new Date().toISOString(),
  };
}

export interface StoreOrderAccessRow {
  order_id: string;
  buyer_contact_norm: string;
  buyer_contact_raw: string;
  pin_salt: string;
  pin_hash: string;
  created_at: string;
  updated_at: string;
}

/** 首次写入（INSERT OR IGNORE）：幂等重放或并发冲突时绝不覆盖已有查单密码记录 */
export function buildOrderAccessInsertStmt(
  db: D1Database,
  orderId: string,
  access: OrderAccessWrite,
  nowIso: string
): D1PreparedStatement {
  const hasV2 =
    access.userId !== undefined || access.claimSource !== undefined || access.claimedAt !== undefined;
  if (hasV2) {
    return db
      .prepare(
        `INSERT OR IGNORE INTO store_order_access
          (order_id, buyer_contact_norm, buyer_contact_raw, pin_salt, pin_hash, created_at, updated_at, user_id, claim_source, claimed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        orderId,
        access.contactNorm,
        access.contactRaw,
        access.pinSalt,
        access.pinHash,
        nowIso,
        nowIso,
        access.userId ?? null,
        access.claimSource ?? null,
        access.claimedAt ?? null
      );
  }
  return db
    .prepare(
      `INSERT OR IGNORE INTO store_order_access
        (order_id, buyer_contact_norm, buyer_contact_raw, pin_salt, pin_hash, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      orderId,
      access.contactNorm,
      access.contactRaw,
      access.pinSalt,
      access.pinHash,
      nowIso,
      nowIso
    );
}

/** 管理员重置查单密码：写入新盐/新哈希并更新联系人，保留原 created_at */
export function buildOrderAccessUpsertStmt(
  db: D1Database,
  orderId: string,
  access: OrderAccessWrite,
  nowIso: string
): D1PreparedStatement {
  const hasV2 =
    access.userId !== undefined || access.claimSource !== undefined || access.claimedAt !== undefined;
  if (hasV2) {
    return db
      .prepare(
        `INSERT INTO store_order_access
          (order_id, buyer_contact_norm, buyer_contact_raw, pin_salt, pin_hash, created_at, updated_at, user_id, claim_source, claimed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(order_id) DO UPDATE SET
           buyer_contact_norm = excluded.buyer_contact_norm,
           buyer_contact_raw = excluded.buyer_contact_raw,
           pin_salt = excluded.pin_salt,
           pin_hash = excluded.pin_hash,
           user_id = COALESCE(excluded.user_id, store_order_access.user_id),
           claim_source = COALESCE(excluded.claim_source, store_order_access.claim_source),
           claimed_at = COALESCE(excluded.claimed_at, store_order_access.claimed_at),
           updated_at = excluded.updated_at`
      )
      .bind(
        orderId,
        access.contactNorm,
        access.contactRaw,
        access.pinSalt,
        access.pinHash,
        nowIso,
        nowIso,
        access.userId ?? null,
        access.claimSource ?? null,
        access.claimedAt ?? null
      );
  }
  return db
    .prepare(
      `INSERT INTO store_order_access
        (order_id, buyer_contact_norm, buyer_contact_raw, pin_salt, pin_hash, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(order_id) DO UPDATE SET
         buyer_contact_norm = excluded.buyer_contact_norm,
         buyer_contact_raw = excluded.buyer_contact_raw,
         pin_salt = excluded.pin_salt,
         pin_hash = excluded.pin_hash,
         updated_at = excluded.updated_at`
    )
    .bind(
      orderId,
      access.contactNorm,
      access.contactRaw,
      access.pinSalt,
      access.pinHash,
      nowIso,
      nowIso
    );
}

/* -------------------------------------------------------------------------- */
/* 0004 + 0005 表结构就绪检测                                                   */
/* -------------------------------------------------------------------------- */

const accessTableReadyCache = new WeakMap<object, boolean>();
const fullSchemaReadyCache = new WeakMap<object, boolean>();
const catalogTablesReadyCache = new WeakMap<object, boolean>();

/** 仅检测 store_order_access 是否存在（供管理端视图安全加载使用，旧库缺表时返回 false） */
export async function isOrderAccessSchemaReady(env: Env): Promise<boolean> {
  const db = env && env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') return false;
  if (accessTableReadyCache.get(db as unknown as object)) return true;
  try {
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS total FROM sqlite_master
         WHERE type = 'table' AND name = 'store_order_access'`
      )
      .bind()
      .first<{ total: number }>();
    const ok = Number(row?.total ?? 0) >= 1;
    if (ok) accessTableReadyCache.set(db as unknown as object, true);
    return ok;
  } catch {
    return false;
  }
}

async function isCatalogTablesReadyLocal(env: Env): Promise<boolean> {
  const db = env && env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') return false;
  if (catalogTablesReadyCache.get(db as unknown as object)) return true;
  try {
    const placeholders = CATALOG_SCHEMA_TABLES.map(() => '?').join(',');
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS total FROM sqlite_master
         WHERE type = 'table' AND name IN (${placeholders})`
      )
      .bind(...CATALOG_SCHEMA_TABLES)
      .first<{ total: number }>();
    const ok = Number(row?.total ?? 0) >= CATALOG_SCHEMA_TABLES.length;
    if (ok) catalogTablesReadyCache.set(db as unknown as object, true);
    return ok;
  } catch {
    return false;
  }
}

/**
 * 查单 / 条款相关接口的表结构门禁：必须同时具备 0004 目录表与 0005 查单表；
 * 任一未迁移返回 503 STORE_SCHEMA_NOT_READY。
 */
export async function requireOrderAccessSchema(env: Env): Promise<void> {
  const db = env && env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') {
    throw new ApiError(500, 'STORE_NOT_CONFIGURED', '服务端未绑定 D1 数据库 STORE_DB');
  }
  if (fullSchemaReadyCache.get(db as unknown as object)) return;
  if (!(await isCatalogTablesReadyLocal(env))) {
    throw new ApiError(
      503,
      'STORE_SCHEMA_NOT_READY',
      '商店目录数据库尚未迁移（请先应用 0004_store_catalog_promo.sql）'
    );
  }
  if (!(await isOrderAccessSchemaReady(env))) {
    throw new ApiError(
      503,
      'STORE_SCHEMA_NOT_READY',
      '商店查单数据库尚未迁移（请先应用 0005_store_contact_lookup_and_terms.sql）'
    );
  }
  fullSchemaReadyCache.set(db as unknown as object, true);
}

/* -------------------------------------------------------------------------- */
/* 查单失败双维度限流计数                                                       */
/* -------------------------------------------------------------------------- */

export interface LookupFailKeys {
  ipKey: string;
  contactKey: string;
}

export async function lookupFailContactKey(contactNorm: string): Promise<string> {
  return `${LOOKUP_FAIL_PREFIX}contact:${await sha256Hex(contactNorm)}`;
}

export async function lookupFailIpKey(clientIp: string): Promise<string> {
  return `${LOOKUP_FAIL_PREFIX}ip:${await sha256Hex(clientIp || 'unknown')}`;
}

export async function buildLookupFailKeys(
  clientIp: string,
  contactNorm: string
): Promise<LookupFailKeys> {
  const [ipKey, contactKey] = await Promise.all([
    lookupFailIpKey(clientIp),
    lookupFailContactKey(contactNorm),
  ]);
  return { ipKey, contactKey };
}

function safeKv(env: Env): KVNamespace | null {
  const kv = env && env.STORE_KV;
  return kv && typeof kv.get === 'function' && typeof kv.put === 'function' ? kv : null;
}

async function readFailCount(kv: KVNamespace | null, key: string): Promise<number> {
  if (!kv) return 0;
  try {
    const raw = await kv.get(key);
    if (typeof raw !== 'string') return 0;
    const count = Number(raw);
    return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  } catch {
    return 0;
  }
}

/** 任一维度失败计数达到 5 次即锁定（15 分钟窗口） */
export async function isLookupRateLimited(env: Env, keys: LookupFailKeys): Promise<boolean> {
  const kv = safeKv(env);
  if (!kv) return false;
  const [ipCount, contactCount] = await Promise.all([
    readFailCount(kv, keys.ipKey),
    readFailCount(kv, keys.contactKey),
  ]);
  return ipCount >= LOOKUP_MAX_FAILURES || contactCount >= LOOKUP_MAX_FAILURES;
}

/** 查单 0 匹配：同时递增 IP 与联系人两个失败计数器（900 秒 TTL） */
export async function recordLookupFailure(env: Env, keys: LookupFailKeys): Promise<void> {
  const kv = safeKv(env);
  if (!kv) return;
  try {
    const [ipCount, contactCount] = await Promise.all([
      readFailCount(kv, keys.ipKey),
      readFailCount(kv, keys.contactKey),
    ]);
    await Promise.all([
      kv.put(keys.ipKey, String(ipCount + 1), { expirationTtl: LOOKUP_LOCK_SECONDS }),
      kv.put(keys.contactKey, String(contactCount + 1), { expirationTtl: LOOKUP_LOCK_SECONDS }),
    ]);
  } catch {
    // 限流存储异常不阻断主流程
  }
}

/** 查单命中：清零两个失败计数器 */
export async function clearLookupFailures(env: Env, keys: LookupFailKeys): Promise<void> {
  const kv = safeKv(env);
  if (!kv || typeof kv.delete !== 'function') return;
  try {
    await Promise.all([kv.delete(keys.ipKey), kv.delete(keys.contactKey)]);
  } catch {
    // 清理失败不阻断查单结果
  }
}

/* -------------------------------------------------------------------------- */
/* 无状态会员价核验：联系人 + 查单密码 → 有效未过期未撤销会员                      */
/* -------------------------------------------------------------------------- */

export interface ContactMembershipResolution {
  valid: boolean;
  orderId?: string;
  expiresAt?: string;
}

/**
 * 通过 memberContact + memberQueryPin 解析有效会员：
 * - 先校验联系人格式与查单密码格式，非法直接无效；
 * - 在 store_order_access 中按规范化联系人匹配并校验密码哈希；
 * - 仅认 store_orders.status='PAID'、store_memberships 未撤销/未过期/active=1 的年卡权益；
 * - 命中返回会员订单号与到期时间（调用方据此写入 member_proof_order_id）。
 */
export async function resolveMembershipByContactPin(
  env: Env,
  contactRaw: unknown,
  queryPinRaw: unknown,
  nowMs: number = Date.now()
): Promise<ContactMembershipResolution> {
  const contact = normalizeBuyerContact(contactRaw);
  if (!contact) return { valid: false };
  if (typeof queryPinRaw !== 'string' || !QUERY_PIN_PATTERN.test(queryPinRaw)) {
    return { valid: false };
  }
  const db = env && env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') return { valid: false };
  if (!(await isOrderAccessSchemaReady(env))) return { valid: false };

  try {
    const nowIso = new Date(nowMs).toISOString();
    const result = await db
      .prepare(
        `SELECT a.order_id AS order_id, a.pin_salt AS pin_salt, a.pin_hash AS pin_hash, m.expires_at AS expires_at
         FROM store_order_access a
         JOIN store_orders o ON o.order_id = a.order_id
         JOIN store_memberships m ON m.order_id = a.order_id
         WHERE a.buyer_contact_norm = ?
           AND o.status = 'PAID'
           AND m.active = 1
           AND m.revoked_at IS NULL
           AND m.expires_at > ?
         ORDER BY m.expires_at DESC, a.order_id DESC
         LIMIT 50`
      )
      .bind(contact.normalized, nowIso)
      .all<{ order_id: string; pin_salt: string; pin_hash: string; expires_at: string }>();
    const rows = Array.isArray(result?.results) ? result.results : [];
    for (const row of rows) {
      const matched = await verifyQueryPin(
        queryPinRaw,
        String(row.pin_salt ?? ''),
        String(row.pin_hash ?? '')
      );
      if (matched) {
        return {
          valid: true,
          orderId: String(row.order_id),
          expiresAt: String(row.expires_at ?? ''),
        };
      }
    }
    return { valid: false };
  } catch {
    return { valid: false };
  }
}
