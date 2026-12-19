/**
 * 管理后台 Stage 1 · 纯后端（隐藏路径常量时间校验、管理员鉴权 + IP 限流、
 * 控制台汇总 / 订单 / 会员 / 订单详情只读聚合接口）。
 *
 * 说明：
 *  - 本文件不依赖 index.ts，避免循环引用；index.ts 只需调用导出的处理函数。
 *  - 管理端所有写接口仍复用既有 index.ts / store.ts / membership.ts 实现，不改变生产锁。
 *  - 任何响应均不返回 ADMIN_TOKEN / CONSOLE_PATH 或其它密钥。
 */

import type { KVNamespace, OrderRecord, PaymentMode } from './types.ts';
import { DEFAULT_CATALOG, formatCents, getEffectiveCatalog, sanitizeText } from './catalog.ts';
import { ApiError } from './errors.ts';
import {
  isMembershipDbEnabled,
  isMembershipOrder,
  maskMembershipCode,
  type MembershipCodeRow,
} from './membership.ts';
import { loadOrderMetaSafe, loadOrderMetasSafe } from './catalog-promo.ts';
import { loadOrderItemsSafe, toPublicOrderItemView } from './order-items.ts';
import {
  buildQuotaSummary,
  computeMemberQuota,
  computeMemberQuotasBatch,
  getMemberQuotaLimits,
  loadOrderMemberPricingMapSafe,
  loadOrderMemberPricingSafe,
} from './member-quota.ts';
import {
  getConfirmedOnlineSkus,
  getStoreHealthInfo,
  isStoreDbEnabled,
  loadOrderAccessMapSafe,
  loadOrderAccessSafe,
  toAdminEventView,
  toAdminOrderView,
  type StoreAdminEventView,
  type StoreEventRow,
  type StoreMembershipRow,
  type StoreOrderRow,
} from './store.ts';
import { getSourcingForSku, loadSourcingMap } from './sourcing.ts';

/* -------------------------------------------------------------------------- */
/* 常量                                                                        */
/* -------------------------------------------------------------------------- */

export const CONSOLE_PATH_MIN_LENGTH = 16;
const CONSOLE_PATH_MAX_LENGTH = 256;
const CONSOLE_PATH_RE = /^[A-Za-z0-9_-]+$/;
const VALID_ORDER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const AUTH_FAIL_PREFIX = 'auth_fail:';
export const AUTH_MAX_FAILURES = 5;
export const AUTH_LOCK_SECONDS = 900;
const DEFAULT_RESTOCK_THRESHOLD = 5;

const STORE_ORDER_STATUSES = new Set(['PENDING', 'PAID', 'CLOSED', 'REFUNDED']);
const STORE_FULFILLMENT_STATUSES = new Set([
  'UNFULFILLED',
  'WAIT_RESTOCK',
  'PENDING_FULFILLMENT',
  'IN_PROGRESS',
  'COMPLETED',
  'AFTER_SALE',
  'REVOKED',
]);
const SITE_ORDER_STATUSES = new Set(['PENDING', 'PAID', 'PAID_WAIT_RESTOCK', 'CLOSED', 'REFUNDED']);
const ALL_ORDER_STATUS_FILTERS = new Set([...STORE_ORDER_STATUSES, ...STORE_FULFILLMENT_STATUSES, ...SITE_ORDER_STATUSES]);
const MEMBERSHIP_STATUS_FILTERS = new Set(['ACTIVE', 'REDEEMED', 'REVOKED', 'EXPIRED']);

const textEncoder = new TextEncoder();

/* -------------------------------------------------------------------------- */
/* 基础工具                                                                    */
/* -------------------------------------------------------------------------- */

/** 常量时间字符串比较：先按 UTF-8 编码逐字节异或累计，长度差异同样进入结果 */
export function timingSafeEqual(a: string, b: string): boolean {
  const left = textEncoder.encode(String(a ?? ''));
  const right = textEncoder.encode(String(b ?? ''));
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

/** 读取并校验 CONSOLE_PATH：去首尾空白后长度 ≥ 16 且仅含 [A-Za-z0-9_-]，非法返回 null */
export function getValidConsolePath(env: { CONSOLE_PATH?: string } | null | undefined): string | null {
  const raw = env && typeof env.CONSOLE_PATH === 'string' ? env.CONSOLE_PATH.trim() : '';
  if (raw.length < CONSOLE_PATH_MIN_LENGTH || raw.length > CONSOLE_PATH_MAX_LENGTH) return null;
  if (!CONSOLE_PATH_RE.test(raw)) return null;
  return raw;
}

function centsToYuan(cents: number): number {
  return Math.round(Number(cents) || 0) / 100;
}

function getRestockThreshold(env: { RESTOCK_THRESHOLD?: string } | null | undefined): number {
  const parsed = Number.parseInt(String(env?.RESTOCK_THRESHOLD ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100000) return DEFAULT_RESTOCK_THRESHOLD;
  return parsed;
}

function getKvOrNull(env: { STORE_KV?: KVNamespace } | null | undefined): KVNamespace | null {
  return env && env.STORE_KV && typeof env.STORE_KV.get === 'function' ? env.STORE_KV : null;
}

function normalizeBindValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

async function dbAll<T>(
  env: { STORE_DB?: import('./types.ts').D1Database },
  sql: string,
  ...params: unknown[]
): Promise<T[]> {
  const db = env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') return [];
  const result = await db
    .prepare(sql)
    .bind(...params.map(normalizeBindValue))
    .all<T>();
  return Array.isArray(result?.results) ? result.results : [];
}

function parseKvOrder(raw: unknown): OrderRecord | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as OrderRecord;
    } catch {
      return null;
    }
    return null;
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw as OrderRecord;
  return null;
}

function parseStockCodes(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter(Boolean);
      }
    } catch {
      return raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    }
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }
  return [];
}

async function listKvKeys(kv: KVNamespace, prefix: string): Promise<string[]> {
  const names: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 200; page += 1) {
    const result = await kv.list({ prefix, limit: 1000, cursor });
    const keys = Array.isArray(result?.keys) ? result.keys : [];
    for (const key of keys) {
      if (key && typeof key.name === 'string') names.push(key.name);
    }
    if (!result || result.list_complete || !result.cursor) break;
    cursor = result.cursor;
  }
  return names;
}

async function loadAllKvOrders(env: { STORE_KV?: KVNamespace }): Promise<OrderRecord[]> {
  const kv = getKvOrNull(env);
  if (!kv) return [];
  const keys = await listKvKeys(kv, 'order:');
  const orders: OrderRecord[] = [];
  for (const key of keys) {
    try {
      const order = parseKvOrder(await kv.get(key));
      if (order && typeof order.orderNo === 'string' && order.orderNo) orders.push(order);
    } catch {
      // 单条损坏不影响其余订单读取
    }
  }
  return orders;
}

/* -------------------------------------------------------------------------- */
/* 管理端鉴权 + IP 失败限流                                                     */
/* -------------------------------------------------------------------------- */

export interface ClientFailureState {
  count: number;
  expiresAt: number;
}

/** 无 KV 时的内存兜底：按 env 隔离，避免测试或不同环境互相锁死 */
const memoryFailureStore = new WeakMap<object, Map<string, ClientFailureState>>();
const globalMemoryFailures = new Map<string, ClientFailureState>();

function getMemoryFailures(env: unknown): Map<string, ClientFailureState> {
  if (env && typeof env === 'object') {
    let map = memoryFailureStore.get(env as object);
    if (!map) {
      map = new Map();
      memoryFailureStore.set(env as object, map);
    }
    return map;
  }
  return globalMemoryFailures;
}

/** 取客户端 IP：优先 CF-Connecting-IP，其次 X-Forwarded-For 首段，最后 local */
export function getClientIp(request: Request): string {
  const cf = String(request.headers.get('CF-Connecting-IP') || '').trim();
  if (cf) return cf.slice(0, 128);
  const xff = String(request.headers.get('X-Forwarded-For') || '').trim();
  if (xff) {
    const first = xff.split(',')[0].trim().slice(0, 128);
    if (first) return first;
  }
  return 'local';
}

/** 对客户端 IP 做 SHA-256 后取前 16 位十六进制短哈希（KV key 不落明文 IP） */
export async function hashClientIp(ip: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(String(ip ?? '')));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < 8; i += 1) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

export function getAuthFailKey(hash: string): string {
  return `${AUTH_FAIL_PREFIX}${hash}`;
}

async function readFailureCount(env: { STORE_KV?: KVNamespace }, key: string): Promise<number> {
  const kv = getKvOrNull(env);
  if (kv) {
    try {
      const raw = await kv.get(key);
      if (raw !== null && raw !== undefined) {
        if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.floor(raw));
        if (typeof raw === 'string') {
          const parsed = Number.parseInt(raw, 10);
          return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
        }
      }
      return 0;
    } catch {
      // KV 读取异常时回退内存计数
    }
  }
  const map = getMemoryFailures(env);
  const entry = map.get(key);
  if (!entry) return 0;
  if (entry.expiresAt <= Date.now()) {
    map.delete(key);
    return 0;
  }
  return entry.count;
}

async function recordFailure(env: { STORE_KV?: KVNamespace }, key: string, nextCount: number): Promise<void> {
  const kv = getKvOrNull(env);
  if (kv) {
    try {
      await kv.put(key, String(nextCount), { expirationTtl: AUTH_LOCK_SECONDS });
      return;
    } catch {
      // KV 写入异常时回退内存计数
    }
  }
  const map = getMemoryFailures(env);
  const now = Date.now();
  const existing = map.get(key);
  const expiresAt = existing && existing.expiresAt > now ? existing.expiresAt : now + AUTH_LOCK_SECONDS * 1000;
  map.set(key, { count: nextCount, expiresAt });
}

async function clearFailures(env: { STORE_KV?: KVNamespace }, key: string): Promise<void> {
  getMemoryFailures(env).delete(key);
  const kv = getKvOrNull(env);
  if (kv) {
    try {
      await kv.delete(key);
    } catch {
      // 清理失败不阻断已通过鉴权的请求
    }
  }
}

interface AdminEnv {
  ADMIN_TOKEN?: string;
  STORE_KV?: KVNamespace;
}

/**
 * 统一管理员鉴权（所有 /api/admin/* 共用）：
 *  - 未配置 ADMIN_TOKEN → 503 ADMIN_NOT_CONFIGURED（不计失败）
 *  - 同一 IP 失败次数 ≥ 5 → 429 TOO_MANY_ATTEMPTS + Retry-After: 900（锁 15 分钟）
 *  - Bearer 令牌缺失/错误 → 失败计数 +1 并返回 401 UNAUTHORIZED
 *  - 成功 → 清零失败计数
 */
export async function requireAdminWithRateLimit(request: Request, env: AdminEnv): Promise<void> {
  const expected = String(env?.ADMIN_TOKEN ?? '').trim();
  if (!expected) {
    throw new ApiError(503, 'ADMIN_NOT_CONFIGURED', '管理接口尚未配置 ADMIN_TOKEN');
  }
  const clientKey = getAuthFailKey(await hashClientIp(getClientIp(request)));
  const failures = await readFailureCount(env, clientKey);
  if (failures >= AUTH_MAX_FAILURES) {
    throw new ApiError(429, 'TOO_MANY_ATTEMPTS', '尝试次数过多，请 15 分钟后再试', {
      'Retry-After': String(AUTH_LOCK_SECONDS),
    });
  }
  const header = String(request.headers.get('Authorization') || '');
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match || !timingSafeEqual(match[1].trim(), expected)) {
    await recordFailure(env, clientKey, failures + 1);
    throw new ApiError(401, 'UNAUTHORIZED', '管理员令牌无效或缺失');
  }
  await clearFailures(env, clientKey);
}

/* -------------------------------------------------------------------------- */
/* 会员视图辅助                                                                */
/* -------------------------------------------------------------------------- */

function effectiveSiteCodeStatus(
  row: Pick<MembershipCodeRow, 'status'> & { revoked_at?: string | null; expires_at?: string | null },
  nowMs: number
): 'ACTIVE' | 'REVOKED' | 'EXPIRED' {
  if (row.status === 'REVOKED' || row.revoked_at) return 'REVOKED';
  if (row.status === 'EXPIRED') return 'EXPIRED';
  const expiresMs = row.expires_at ? Date.parse(row.expires_at) : Number.NaN;
  if (Number.isFinite(expiresMs) && expiresMs <= nowMs) return 'EXPIRED';
  return 'ACTIVE';
}

function membershipCodeView(row: MembershipCodeRow, nowMs: number): Record<string, unknown> {
  return {
    code: row.code,
    maskedCode: maskMembershipCode(row.code),
    skuId: row.sku_id,
    tier: row.tier,
    status: effectiveSiteCodeStatus(row, nowMs),
    storedStatus: row.status,
    source: row.source,
    issuedAt: row.issued_at,
    expiresAt: row.expires_at,
    redeemedAt: row.redeemed_at,
    lastRedeemedAt: row.last_redeemed_at,
    redeemCount: Number(row.redeem_count) || 0,
    revokedAt: row.revoked_at,
    revokeReason: row.revoke_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function effectiveStoreMembershipStatus(
  row: Pick<StoreMembershipRow, 'active' | 'expires_at' | 'revoked_at'>,
  orderStatus: string | null | undefined,
  nowMs: number
): { active: boolean; status: 'ACTIVE' | 'REVOKED' | 'EXPIRED' } {
  const revoked = Boolean(row.revoked_at) || Number(row.active) !== 1;
  const expiresMs = Date.parse(row.expires_at);
  const expired = Number.isFinite(expiresMs) && expiresMs <= nowMs;
  if (revoked) return { active: false, status: 'REVOKED' };
  if (expired) return { active: false, status: 'EXPIRED' };
  if (orderStatus && orderStatus !== 'PAID') return { active: false, status: 'REVOKED' };
  return { active: true, status: 'ACTIVE' };
}

/* -------------------------------------------------------------------------- */
/* 主站 KV 会员订单视图                                                         */
/* -------------------------------------------------------------------------- */

function buildSiteOrderView(
  order: OrderRecord,
  codeRow: MembershipCodeRow | null,
  nowMs: number
): Record<string, unknown> {
  const amountCents = Number(order.amountCents) || 0;
  const skuTitle = order.skuTitle || order.skuName || order.skuId;
  return {
    orderNo: order.orderNo,
    orderId: order.orderNo,
    skuId: order.skuId,
    skuName: skuTitle,
    skuTitle: order.skuTitle || order.skuName || '',
    bizType: order.bizType,
    quantity: Number(order.quantity) || 1,
    unitPrice: centsToYuan(Number(order.unitPriceCents) || 0),
    amount: centsToYuan(amountCents),
    amountText: order.amount || formatCents(amountCents),
    currency: 'CNY',
    contact: order.contact || '',
    status: order.status,
    mode: order.mode,
    isStorePro: Boolean(order.isStorePro),
    createdAt: order.createdAt || '',
    expiresAt: order.expiresAt || '',
    paidAt: order.paidAt || null,
    paidAmount: typeof order.paidAmountCents === 'number' ? centsToYuan(order.paidAmountCents) : null,
    refundedAmount: centsToYuan(Number(order.refundedAmountCents) || 0),
    tradeNo: order.tradeNo || '',
    alipayTradeNo: order.tradeNo || '',
    activationCode: order.activationCode || '',
    closedAt: order.closedAt || null,
    membership: codeRow ? membershipCodeView(codeRow, nowMs) : null,
  };
}

function siteOrderSearchText(order: OrderRecord, codeRow: MembershipCodeRow | null): string {
  return [
    order.orderNo,
    order.tradeNo || '',
    order.contact || '',
    order.skuId,
    order.skuTitle || order.skuName || '',
    order.activationCode || '',
    codeRow ? codeRow.code : '',
  ]
    .join(' ')
    .toLowerCase();
}

/* -------------------------------------------------------------------------- */
/* 1) POST /api/admin/console/summary                                          */
/* -------------------------------------------------------------------------- */

export async function handleConsoleSummary(env: import('./types.ts').Env, mode: PaymentMode): Promise<Record<string, unknown>> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const dbEnabled = isStoreDbEnabled(env);
  const membershipDbEnabled = isMembershipDbEnabled(env);
  const threshold = getRestockThreshold(env);

  /* ---------- 商店 D1 订单统计 ---------- */
  const storeOrderStats = {
    total: 0,
    pendingManual: 0,
    pendingOnline: 0,
    paidPendingFulfillment: 0,
    inProgress: 0,
    completed: 0,
    afterSale: 0,
    refunded: 0,
    closed: 0,
    revoked: 0,
    receivedAmountCents: 0,
    receivedAmount: 0,
  };
  if (dbEnabled) {
    const rows = await dbAll<
      Pick<
        StoreOrderRow,
        'status' | 'kind' | 'fulfillment_status' | 'paid_amount_cents' | 'amount_cents' | 'refunded_amount_cents'
      >
    >(
      env,
      'SELECT status, kind, fulfillment_status, paid_amount_cents, amount_cents, refunded_amount_cents FROM store_orders'
    );
    for (const row of rows) {
      storeOrderStats.total += 1;
      const status = String(row.status || '');
      const fulfillment = String(row.fulfillment_status || '');
      const kind = String(row.kind || '');
      if (status === 'PENDING') {
        if (kind === 'manual') storeOrderStats.pendingManual += 1;
        else storeOrderStats.pendingOnline += 1;
      }
      if (status === 'PAID') {
        if (fulfillment === 'UNFULFILLED' || fulfillment === 'WAIT_RESTOCK' || fulfillment === 'PENDING_FULFILLMENT') {
          storeOrderStats.paidPendingFulfillment += 1;
        }
        if (fulfillment === 'IN_PROGRESS') storeOrderStats.inProgress += 1;
        if (fulfillment === 'COMPLETED') storeOrderStats.completed += 1;
      }
      if (fulfillment === 'AFTER_SALE') storeOrderStats.afterSale += 1;
      if (fulfillment === 'REVOKED') storeOrderStats.revoked += 1;
      if (status === 'REFUNDED') storeOrderStats.refunded += 1;
      if (status === 'CLOSED') storeOrderStats.closed += 1;
      if (status === 'PAID' || status === 'REFUNDED') {
        const paidCents =
          typeof row.paid_amount_cents === 'number' ? Number(row.paid_amount_cents) : Number(row.amount_cents) || 0;
        const refundedCents = Number(row.refunded_amount_cents) || 0;
        storeOrderStats.receivedAmountCents += Math.max(0, paidCents - refundedCents);
      }
    }
    storeOrderStats.receivedAmount = centsToYuan(storeOrderStats.receivedAmountCents);
  }

  /* ---------- 主站 KV 会员订单统计 ---------- */
  const kvOrders = await loadAllKvOrders(env);
  const siteOrderStats = {
    total: 0,
    pending: 0,
    paid: 0,
    waitRestock: 0,
    refunded: 0,
    closed: 0,
    receivedAmountCents: 0,
    receivedAmount: 0,
  };
  for (const order of kvOrders) {
    if (!isMembershipOrder(order)) continue;
    siteOrderStats.total += 1;
    const status = String(order.status || '');
    if (status === 'PENDING') siteOrderStats.pending += 1;
    if (status === 'PAID') siteOrderStats.paid += 1;
    if (status === 'PAID_WAIT_RESTOCK') {
      siteOrderStats.paid += 1;
      siteOrderStats.waitRestock += 1;
    }
    if (status === 'REFUNDED') siteOrderStats.refunded += 1;
    if (status === 'CLOSED') siteOrderStats.closed += 1;
    if (status === 'PAID' || status === 'PAID_WAIT_RESTOCK' || status === 'REFUNDED') {
      const paidCents =
        typeof order.paidAmountCents === 'number' ? Number(order.paidAmountCents) : Number(order.amountCents) || 0;
      const refundedCents = Number(order.refundedAmountCents) || 0;
      siteOrderStats.receivedAmountCents += Math.max(0, paidCents - refundedCents);
    }
  }
  siteOrderStats.receivedAmount = centsToYuan(siteOrderStats.receivedAmountCents);

  /* ---------- 会员统计 ---------- */
  const siteMemberships = { total: 0, active: 0, redeemed: 0, revoked: 0, expired: 0 };
  const storeMemberships = { total: 0, active: 0, revoked: 0, expired: 0 };

  if (membershipDbEnabled) {
    const codes = await dbAll<
      Pick<MembershipCodeRow, 'status' | 'expires_at' | 'revoked_at' | 'redeem_count' | 'redeemed_at'>
    >(env, 'SELECT status, expires_at, revoked_at, redeem_count, redeemed_at FROM membership_codes');
    for (const row of codes) {
      siteMemberships.total += 1;
      const effective = effectiveSiteCodeStatus(row as MembershipCodeRow, nowMs);
      if (effective === 'ACTIVE') siteMemberships.active += 1;
      if (effective === 'REVOKED') siteMemberships.revoked += 1;
      if (effective === 'EXPIRED') siteMemberships.expired += 1;
      if (Number(row.redeem_count) > 0 || Boolean(row.redeemed_at)) siteMemberships.redeemed += 1;
    }
  }

  if (dbEnabled) {
    const rows = await dbAll<
      Pick<StoreMembershipRow, 'active' | 'expires_at' | 'revoked_at'> & { order_status: string | null }
    >(
      env,
      `SELECT m.active, m.expires_at, m.revoked_at, o.status AS order_status
         FROM store_memberships m
         LEFT JOIN store_orders o ON o.order_id = m.order_id`
    );
    for (const row of rows) {
      storeMemberships.total += 1;
      const effective = effectiveStoreMembershipStatus(row, row.order_status, nowMs);
      if (effective.status === 'ACTIVE') storeMemberships.active += 1;
      if (effective.status === 'REVOKED') storeMemberships.revoked += 1;
      if (effective.status === 'EXPIRED') storeMemberships.expired += 1;
    }
  }

  /* ---------- 库存统计（KV 剩余 + D1 剩余） ---------- */
  const kv = getKvOrNull(env);
  let catalog = DEFAULT_CATALOG;
  if (kv) {
    try {
      catalog = await getEffectiveCatalog(kv);
    } catch {
      catalog = DEFAULT_CATALOG;
    }
  }
  const kvStockMap = new Map<string, number>();
  if (kv) {
    const stockKeys = await listKvKeys(kv, 'stock:');
    for (const key of stockKeys) {
      const skuId = key.slice('stock:'.length);
      if (!skuId) continue;
      try {
        const codes = parseStockCodes(await kv.get(key));
        kvStockMap.set(skuId, codes.length);
      } catch {
        kvStockMap.set(skuId, 0);
      }
    }
  }
  const d1StockMap = new Map<string, number>();
  if (dbEnabled) {
    const rows = await dbAll<{ sku_id: string; cnt: number }>(
      env,
      `SELECT sku_id, COUNT(*) AS cnt FROM store_stock_codes
        WHERE status = 'AVAILABLE' GROUP BY sku_id`
    );
    for (const row of rows) {
      if (row && typeof row.sku_id === 'string') d1StockMap.set(row.sku_id, Number(row.cnt) || 0);
    }
  }

  const stock: Array<Record<string, unknown>> = [];
  const knownSkuIds = new Set<string>();
  const pushStockItem = (skuId: string, name: string, type: string, active: boolean) => {
    const kvRemaining = kvStockMap.get(skuId) ?? 0;
    const d1Remaining = dbEnabled ? d1StockMap.get(skuId) ?? 0 : null;
    const remaining = d1Remaining === null ? kvRemaining : Math.max(kvRemaining, d1Remaining);
    stock.push({
      skuId,
      name,
      type,
      active,
      kvRemaining,
      d1Remaining,
      remaining,
      lowStock: remaining <= threshold,
    });
  };
  for (const item of catalog) {
    knownSkuIds.add(item.skuId);
    pushStockItem(item.skuId, item.name, item.bizType, Boolean(item.active));
  }
  const extraSkuIds = new Set<string>();
  for (const skuId of kvStockMap.keys()) if (!knownSkuIds.has(skuId)) extraSkuIds.add(skuId);
  for (const skuId of d1StockMap.keys()) if (!knownSkuIds.has(skuId)) extraSkuIds.add(skuId);
  for (const skuId of Array.from(extraSkuIds).sort()) {
    pushStockItem(skuId, skuId, skuId.startsWith('pro-') ? 'membership' : 'store', false);
  }
  const stockTotals = {
    skuCount: stock.length,
    lowStockCount: stock.filter((item) => item.lowStock === true).length,
    kvRemaining: stock.reduce((sum, item) => sum + Number(item.kvRemaining || 0), 0),
    d1Remaining: dbEnabled ? stock.reduce((sum, item) => sum + Number(item.d1Remaining || 0), 0) : null,
  };

  /* ---------- 健康状态（不暴露 CONSOLE_PATH） ---------- */
  const storeHealth = getStoreHealthInfo(env) as {
    online?: { enabled?: boolean };
  };
  const health = {
    mode,
    paymentConfigured: Boolean(String(env.ALIPAY_APP_ID ?? '').trim() && String(env.ALIPAY_PRIVATE_KEY ?? '').trim()),
    notifyUrlConfigured: Boolean(
      String(env.ALIPAY_NOTIFY_URL ?? '').trim() || String(env.WORKER_PUBLIC_URL ?? '').trim()
    ),
    onlineEnabled: Boolean(storeHealth?.online?.enabled),
    confirmedSkus: getConfirmedOnlineSkus(env),
    storeDbConfigured: dbEnabled,
    membershipDbConfigured: membershipDbEnabled,
  };

  return {
    ok: true,
    generatedAt: nowIso,
    storeOrders: storeOrderStats,
    siteOrders: siteOrderStats,
    memberships: {
      site: siteMemberships,
      store: storeMemberships,
    },
    stock,
    restockThreshold: threshold,
    stockTotals,
    health,
  };
}

/* -------------------------------------------------------------------------- */
/* 2) POST /api/admin/console/orders                                           */
/* -------------------------------------------------------------------------- */

function parseOptionalSearch(body: Record<string, unknown>): string {
  const hasSearch =
    body.search !== undefined && body.search !== null && body.search !== '';
  const raw = hasSearch ? body.search : body.q;
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') throw new ApiError(400, 'INVALID_SEARCH', 'search 必须为字符串');
  return sanitizeText(raw, 128).toLowerCase();
}

function parseListLimit(body: Record<string, unknown>, defaultValue: number, max: number): number {
  if (body.limit === undefined || body.limit === null || body.limit === '') return defaultValue;
  const raw = body.limit;
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new ApiError(400, 'INVALID_LIMIT', `limit 必须为 1-${max} 的整数`);
  }
  return value;
}

function summarizeStoreEvents(events: StoreEventRow[]): Record<string, unknown> {
  const last = events.length > 0 ? events[events.length - 1] : null;
  return {
    count: events.length,
    actions: events.map((event) => event.action),
    lastAction: last ? last.action : null,
    lastActor: last ? last.actor : null,
    lastNote: last ? last.note || '' : '',
    lastAt: last ? last.created_at : null,
  };
}

function includesSearch(haystack: string, needle: string): boolean {
  if (!needle) return true;
  return haystack.toLowerCase().includes(needle);
}

export async function handleConsoleOrders(env: import('./types.ts').Env, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  let source = 'all';
  if (body.source !== undefined && body.source !== null && body.source !== '') {
    if (typeof body.source !== 'string') throw new ApiError(400, 'INVALID_SOURCE', 'source 必须为字符串');
    source = body.source.trim().toLowerCase();
    if (source !== 'all' && source !== 'store' && source !== 'site') {
      throw new ApiError(400, 'INVALID_SOURCE', 'source 仅支持 all / store / site');
    }
  }

  let statusFilter = '';
  if (body.status !== undefined && body.status !== null && body.status !== '') {
    if (typeof body.status !== 'string') throw new ApiError(400, 'INVALID_STATUS', 'status 必须为字符串');
    statusFilter = body.status.trim().toUpperCase();
    if (!ALL_ORDER_STATUS_FILTERS.has(statusFilter)) {
      throw new ApiError(400, 'INVALID_STATUS', '未知的 status 筛选值');
    }
  }

  const search = parseOptionalSearch(body);
  const limit = parseListLimit(body, 50, 200);

  const merged: Array<{ createdAt: string; orderId: string; item: Record<string, unknown> }> = [];

  /* ---------- D1 商店订单 ---------- */
  if (source !== 'site' && isStoreDbEnabled(env)) {
    const rows = await dbAll<StoreOrderRow>(env, 'SELECT * FROM store_orders ORDER BY created_at DESC, order_id DESC');
    const events = await dbAll<StoreEventRow>(env, 'SELECT * FROM store_order_events ORDER BY id ASC');
    const memberships = await dbAll<StoreMembershipRow>(env, 'SELECT * FROM store_memberships');
    const eventsByOrder = new Map<string, StoreEventRow[]>();
    for (const event of events) {
      const list = eventsByOrder.get(event.order_id) ?? [];
      list.push(event);
      eventsByOrder.set(event.order_id, list);
    }
    const membershipByOrder = new Map<string, StoreMembershipRow>();
    for (const membership of memberships) membershipByOrder.set(membership.order_id, membership);
    const metaByOrder = await loadOrderMetasSafe(env, rows.map((row) => row.order_id));
    const accessByOrder = await loadOrderAccessMapSafe(env, rows.map((row) => row.order_id));
    const memberPricingByOrder = await loadOrderMemberPricingMapSafe(env, rows.map((row) => row.order_id));
    const sourcingBySku = await loadSourcingMap(env, rows.map((row) => row.sku_id));

    for (const row of rows) {
      const rowEvents = eventsByOrder.get(row.order_id) ?? [];
      const membership = membershipByOrder.get(row.order_id) ?? null;
      const orderMeta = metaByOrder.get(row.order_id) ?? null;
      const access = accessByOrder.get(row.order_id) ?? null;
      const memberPricing = memberPricingByOrder.get(row.order_id) ?? null;
      if (statusFilter && row.status !== statusFilter && row.fulfillment_status !== statusFilter) continue;
      const view = toAdminOrderView(
        row,
        rowEvents,
        membership,
        orderMeta,
        access,
        memberPricing,
        sourcingBySku.get(row.sku_id) ?? null
      );
      const { events: _fullEvents, ...viewWithoutEvents } = view;
      void _fullEvents;
      const paymentRef = view.paymentReference || view.tradeNo || '';
      const deliveryReceipt = {
        voucherCode: view.voucherCode || '',
        deliveryCode: view.deliveryCode || '',
        deliveredAt: view.deliveredAt || null,
      };
      const item: Record<string, unknown> = {
        source: 'store',
        orderNo: row.order_id,
        ...viewWithoutEvents,
        eventSummary: summarizeStoreEvents(rowEvents),
        paymentRef,
        hasAfterSale: view.fulfillmentStatus === 'AFTER_SALE' || Boolean(view.afterSaleAt),
        deliveryReceipt,
      };
      if (search) {
        const haystack = [
          row.order_id,
          row.sku_id,
          row.sku_name,
          row.contact || '',
          access?.buyer_contact_raw || '',
          access?.buyer_contact_norm || '',
          row.trade_no || '',
          row.voucher_code || '',
          row.delivery_code || '',
          row.request_id || '',
          paymentRef,
          orderMeta?.accountInfo || '',
          orderMeta?.couponCode || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!includesSearch(haystack, search)) continue;
      }
      merged.push({ createdAt: view.createdAt, orderId: view.orderId, item });
    }
  }

  /* ---------- KV 主站会员订单 ---------- */
  if (source !== 'store') {
    const kvOrders = (await loadAllKvOrders(env)).filter((order) => isMembershipOrder(order));
    const codeByOrder = new Map<string, MembershipCodeRow>();
    if (isMembershipDbEnabled(env)) {
      const codes = await dbAll<MembershipCodeRow>(env, 'SELECT * FROM membership_codes');
      for (const row of codes) codeByOrder.set(row.order_id, row);
    }
    for (const order of kvOrders) {
      if (statusFilter && order.status !== statusFilter) continue;
      const codeRow = codeByOrder.get(order.orderNo) ?? null;
      if (search && !includesSearch(siteOrderSearchText(order, codeRow), search)) continue;
      const item: Record<string, unknown> = {
        source: 'site',
        ...buildSiteOrderView(order, codeRow, nowMs),
      };
      merged.push({ createdAt: order.createdAt || '', orderId: order.orderNo, item });
    }
  }

  merged.sort((a, b) => {
    const at = Date.parse(a.createdAt) || 0;
    const bt = Date.parse(b.createdAt) || 0;
    if (at !== bt) return bt - at;
    return b.orderId.localeCompare(a.orderId);
  });

  const total = merged.length;
  const orders = merged.slice(0, limit).map((entry) => entry.item);

  return {
    ok: true,
    source,
    status: statusFilter || null,
    search,
    limit,
    total,
    returned: orders.length,
    orders,
    generatedAt: nowIso,
  };
}

/* -------------------------------------------------------------------------- */
/* 3) POST /api/admin/console/memberships                                      */
/* -------------------------------------------------------------------------- */

interface StoreMembershipJoinRow extends StoreMembershipRow {
  o_contact: string | null;
  o_amount_cents: number | null;
  o_paid_amount_cents: number | null;
  o_status: string | null;
  o_created_at: string | null;
  o_paid_at: string | null;
  o_trade_no: string | null;
  o_fulfillment_status: string | null;
}

export async function handleConsoleMemberships(env: import('./types.ts').Env, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  let type = 'all';
  if (body.type !== undefined && body.type !== null && body.type !== '') {
    if (typeof body.type !== 'string') throw new ApiError(400, 'INVALID_TYPE', 'type 必须为字符串');
    type = body.type.trim().toLowerCase();
    if (type !== 'all' && type !== 'site' && type !== 'store') {
      throw new ApiError(400, 'INVALID_TYPE', 'type 仅支持 all / site / store');
    }
  }

  let statusFilter = '';
  if (body.status !== undefined && body.status !== null && body.status !== '') {
    if (typeof body.status !== 'string') throw new ApiError(400, 'INVALID_STATUS', 'status 必须为字符串');
    statusFilter = body.status.trim().toUpperCase();
    if (!MEMBERSHIP_STATUS_FILTERS.has(statusFilter)) {
      throw new ApiError(400, 'INVALID_STATUS', 'status 仅支持 ACTIVE / REDEEMED / REVOKED / EXPIRED');
    }
  }

  const search = parseOptionalSearch(body);
  const limit = parseListLimit(body, 100, 500);

  /* ---------- 主站会员卡密 membership_codes（LEFT JOIN KV 订单信息） ---------- */
  const siteCodeItems: Array<Record<string, unknown>> = [];
  if (type !== 'store' && isMembershipDbEnabled(env)) {
    const rows = await dbAll<MembershipCodeRow>(
      env,
      'SELECT * FROM membership_codes ORDER BY issued_at DESC, code ASC'
    );
    const kv = getKvOrNull(env);
    const orderCache = new Map<string, OrderRecord | null>();
    for (const row of rows) {
      const view = membershipCodeView(row, nowMs);
      const effectiveStatus = String(view.status);
      const redeemed = Number(row.redeem_count) > 0 || Boolean(row.redeemed_at);
      if (statusFilter) {
        if (statusFilter === 'REDEEMED') {
          if (!redeemed) continue;
        } else if (effectiveStatus !== statusFilter) {
          continue;
        }
      }
      let order: OrderRecord | null = null;
      if (kv && row.order_id && VALID_ORDER_ID_RE.test(row.order_id)) {
        if (orderCache.has(row.order_id)) {
          order = orderCache.get(row.order_id) ?? null;
        } else {
          try {
            order = parseKvOrder(await kv.get(`order:${row.order_id}`));
          } catch {
            order = null;
          }
          orderCache.set(row.order_id, order);
        }
      }
      const contact = order ? order.contact || '' : '';
      const tradeNo = order ? order.tradeNo || '' : '';
      const orderStatus = order ? order.status || null : null;
      const item: Record<string, unknown> = {
        ...view,
        orderId: row.order_id,
        contact,
        amount: order ? centsToYuan(Number(order.amountCents) || 0) : null,
        alipayTradeNo: tradeNo,
        orderStatus,
        orderCreatedAt: order ? order.createdAt || null : null,
        orderPaidAt: order ? order.paidAt || null : null,
        orderMode: order ? order.mode || null : null,
      };
      if (search) {
        const haystack = [
          row.code,
          row.order_id,
          contact,
          tradeNo,
          row.sku_id,
          row.tier,
          effectiveStatus,
          String(row.status || ''),
          orderStatus || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!includesSearch(haystack, search)) continue;
      }
      siteCodeItems.push(item);
    }
  }

  /* ---------- 商店会员 store_memberships（LEFT JOIN store_orders） ---------- */
  const storeMembershipItems: Array<Record<string, unknown>> = [];
  if (type !== 'site' && isStoreDbEnabled(env)) {
    const rows = await dbAll<StoreMembershipJoinRow>(
      env,
      `SELECT m.*,
              o.contact AS o_contact,
              o.amount_cents AS o_amount_cents,
              o.paid_amount_cents AS o_paid_amount_cents,
              o.status AS o_status,
              o.created_at AS o_created_at,
              o.paid_at AS o_paid_at,
              o.trade_no AS o_trade_no,
              o.fulfillment_status AS o_fulfillment_status
         FROM store_memberships m
         LEFT JOIN store_orders o ON o.order_id = m.order_id
        ORDER BY m.created_at DESC, m.order_id DESC`
    );
    const quotaLimits = await getMemberQuotaLimits(env);
    const quotaByMembership = await computeMemberQuotasBatch(
      env,
      rows.map((row) => row.order_id),
      nowMs,
      quotaLimits
    );
    for (const row of rows) {
      const effective = effectiveStoreMembershipStatus(row, row.o_status, nowMs);
      if (statusFilter) {
        if (statusFilter === 'REDEEMED') continue;
        if (effective.status !== statusFilter) continue;
      }
      const contact = row.o_contact || '';
      const tradeNo = row.o_trade_no || '';
      const amountCents =
        row.o_status === null || row.o_status === undefined
          ? null
          : typeof row.o_paid_amount_cents === 'number'
            ? Number(row.o_paid_amount_cents)
            : Number(row.o_amount_cents) || 0;
      const quota = quotaByMembership.get(row.order_id) ?? buildQuotaSummary(0, 0, quotaLimits);
      const item: Record<string, unknown> = {
        membershipId: row.order_id,
        orderId: row.order_id,
        skuId: row.sku_id,
        active: effective.active,
        status: effective.status,
        membershipStatus: effective.status.toLowerCase(),
        rawActive: Number(row.active) === 1,
        startsAt: row.starts_at,
        expiresAt: row.expires_at,
        revokedAt: row.revoked_at ?? null,
        revokeReason: row.revoke_reason ?? null,
        monthlyUsed: quota.monthlyUsed,
        monthlyLimit: quota.monthlyLimit,
        monthlyRemaining: quota.monthlyRemaining,
        annualUsed: quota.annualUsed,
        annualLimit: quota.annualLimit,
        annualRemaining: quota.annualRemaining,
        quota,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        contact,
        amount: amountCents === null ? null : centsToYuan(amountCents),
        orderStatus: row.o_status ?? null,
        orderFulfillmentStatus: row.o_fulfillment_status ?? null,
        orderCreatedAt: row.o_created_at ?? null,
        paidAt: row.o_paid_at ?? null,
        tradeNo,
        alipayTradeNo: tradeNo,
      };
      if (search) {
        const haystack = [
          row.order_id,
          row.sku_id,
          contact,
          tradeNo,
          effective.status,
          row.revoke_reason || '',
          row.o_status || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!includesSearch(haystack, search)) continue;
      }
      storeMembershipItems.push(item);
    }
  }

  const siteTotal = siteCodeItems.length;
  const storeTotal = storeMembershipItems.length;
  const siteCodes = siteCodeItems.slice(0, limit);
  const storeMemberships = storeMembershipItems.slice(0, limit);

  return {
    ok: true,
    type,
    status: statusFilter || null,
    search,
    limit,
    total: {
      siteCodes: siteTotal,
      storeMemberships: storeTotal,
    },
    returned: {
      siteCodes: siteCodes.length,
      storeMemberships: storeMemberships.length,
    },
    siteCodes,
    storeMemberships,
    generatedAt: nowIso,
  };
}

/* -------------------------------------------------------------------------- */
/* 4) POST /api/admin/console/order-detail                                     */
/* -------------------------------------------------------------------------- */

export async function handleConsoleOrderDetail(env: import('./types.ts').Env, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const rawOrderId = body.orderId;
  if (rawOrderId === undefined || rawOrderId === null || rawOrderId === '') {
    throw new ApiError(400, 'MISSING_ORDER_ID', '缺少 orderId');
  }
  if (typeof rawOrderId !== 'string') {
    throw new ApiError(400, 'INVALID_ORDER_ID', 'orderId 格式不合法');
  }
  const orderId = rawOrderId.trim();
  if (!VALID_ORDER_ID_RE.test(orderId)) {
    throw new ApiError(400, 'INVALID_ORDER_ID', 'orderId 格式不合法');
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  /* ---------- 1) D1 商店订单优先 ---------- */
  if (isStoreDbEnabled(env)) {
    const row =
      (
        await dbAll<StoreOrderRow>(env, 'SELECT * FROM store_orders WHERE order_id = ? LIMIT 1', orderId)
      )[0] ?? null;
    if (row) {
      const events = await dbAll<StoreEventRow>(
        env,
        'SELECT * FROM store_order_events WHERE order_id = ? ORDER BY id ASC',
        orderId
      );
      const membershipRow =
        (
          await dbAll<StoreMembershipRow>(
            env,
            'SELECT * FROM store_memberships WHERE order_id = ? LIMIT 1',
            orderId
          )
        )[0] ?? null;
      const membershipView = membershipRow
        ? await (async () => {
            const effective = effectiveStoreMembershipStatus(membershipRow, row.status, nowMs);
            const quota = await computeMemberQuota(env, membershipRow.order_id, nowMs);
            return {
              membershipId: membershipRow.order_id,
              orderId: membershipRow.order_id,
              skuId: membershipRow.sku_id,
              active: effective.active,
              status: effective.status,
              membershipStatus: effective.status.toLowerCase(),
              rawActive: Number(membershipRow.active) === 1,
              startsAt: membershipRow.starts_at,
              expiresAt: membershipRow.expires_at,
              revokedAt: membershipRow.revoked_at ?? null,
              revokeReason: membershipRow.revoke_reason ?? null,
              monthlyUsed: quota.monthlyUsed,
              monthlyLimit: quota.monthlyLimit,
              monthlyRemaining: quota.monthlyRemaining,
              annualUsed: quota.annualUsed,
              annualLimit: quota.annualLimit,
              annualRemaining: quota.annualRemaining,
              quota,
              createdAt: membershipRow.created_at,
              updatedAt: membershipRow.updated_at,
            };
          })()
        : null;
      const eventViews: StoreAdminEventView[] = events.map(toAdminEventView);
      const orderMeta = await loadOrderMetaSafe(env, orderId);
      const access = await loadOrderAccessSafe(env, orderId);
      const memberPricing = await loadOrderMemberPricingSafe(env, orderId);
      const sourcing = await getSourcingForSku(env, row.sku_id);
      const lineRows = await loadOrderItemsSafe(env, orderId);
      return {
        ok: true,
        source: 'store',
        orderId,
        order: toAdminOrderView(row, events, membershipRow, orderMeta, access, memberPricing, sourcing),
        items: lineRows.map((line) => toPublicOrderItemView(line, { includeCodes: true })),
        events: eventViews,
        membership: membershipView,
        generatedAt: nowIso,
      };
    }
  }

  /* ---------- 2) KV 主站 / 旧版订单 ---------- */
  const kv = getKvOrNull(env);
  let order: OrderRecord | null = null;
  if (kv) {
    try {
      order = parseKvOrder(await kv.get(`order:${orderId}`));
    } catch {
      order = null;
    }
  }
  if (!order) {
    throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
  }

  let codeRow: MembershipCodeRow | null = null;
  if (isMembershipDbEnabled(env)) {
    codeRow =
      (
        await dbAll<MembershipCodeRow>(
          env,
          'SELECT * FROM membership_codes WHERE order_id = ? LIMIT 1',
          orderId
        )
      )[0] ?? null;
  }
  const codeView = codeRow ? membershipCodeView(codeRow, nowMs) : null;
  const baseView = buildSiteOrderView(order, codeRow, nowMs);
  const refunds = Array.isArray(order.refunds) ? order.refunds : [];

  return {
    ok: true,
    source: 'site',
    orderId,
    order: {
      ...baseView,
      returnUrl: order.returnUrl || '',
      notifyUrl: order.notifyUrl || '',
      instructions: order.instructions || '',
      payMethod: order.payMethod || 'alipay_page_pay',
      refunds,
      refundCount: refunds.length,
      membershipCode: codeView,
    },
    events: [],
    membership: codeView,
    generatedAt: nowIso,
  };
}
