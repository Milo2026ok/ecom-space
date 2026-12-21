/**
 * 商店核心后端（D1 持久化）
 * ---------------------------------------------------------------------------
 * 职责：
 *  - 人工接单：/api/store/manual（requestId 幂等、服务端定价、会员价需 memberProof）
 *  - 订单查询：/api/store/lookup（orderId + queryToken）
 *  - 年卡权益：/api/store/member（年卡凭据跨设备恢复到期 / memberProof 核验 / 退款撤权）
 *  - 管理端：/api/admin/orders（游标分页 + 状态筛选）、/api/admin/fulfill（可追溯核账/履约/售后）
 *  - 在线支付对接：沿用 /api/orders/create、/api/alipay/notify、/api/orders/status、
 *    退款/退款查询；在 D1 中落订单、发码（凭证与交付分离）、库存不足转 WAIT_RESTOCK、
 *    退款全额后撤销年卡权益。
 *  - 库存：D1 store_stock_codes 为商店订单的唯一扣减池，兼容从旧 KV stock:<skuId> 镜像；
 *    扣减后同步从 KV 移除，保持 /api/admin/stock/summary 旧口径一致。
 */

import type {
  CatalogItem,
  D1Database,
  D1PreparedStatement,
  D1Result,
  Env,
  KVNamespace,
  OrderRecord,
  OrderStatus,
} from './types.ts';
import {
  formatCents,
  getEffectiveCatalog,
  parseAmountToCents,
  resolveUnitPriceCents,
  sanitizeText,
} from './catalog.ts';
import { ApiError } from './errors.ts';
import { withKeyLock } from './locks.ts';
import {
  buildQuotaCommitStatements,
  buildQuotaReserveStatements,
  hasQuotaReservationTable,
  isQuotaGuardError,
  normalizeInventoryMode,
  QUOTA_GUARD_MESSAGE,
  releaseQuotaReservationsForOrder,
  type InventoryMode,
} from './inventory.ts';
import {
  buildOrderMetaStmt,
  evaluateCoupon,
  fetchCouponRow,
  findDynamicProduct,
  isMembershipGrantingKind,
  legacyKindForStorage,
  loadOrderMetaSafe,
  loadOrderMetasSafe,
  normalizeCouponCode,
  parseAccountInfoField,
  releaseCouponRedemption,
  redeemCouponAtomic,
  resolveCouponForOrder,
  resolveDynamicUnitPriceCents,
  resolveStoreProMembershipPriceCents,
  type StoreOrderMeta,
} from './catalog-promo.ts';
import {
  buildOrderMemberPricingStmt,
  buildQuotaSummary,
  computeMemberQuota,
  extractQueryPinInput,
  getMemberQuotaLimits,
  loadOrderMemberPricingMapSafe,
  loadOrderMemberPricingSafe,
  parseExpectedTotalCents,
  parseIncludeMembershipFlag,
  quotaFallbackReasonFromQuota,
  type MemberQuotaSummary,
  type PricingTier,
  type QuotaFallbackReason,
  type StoreOrderMemberPricingRow,
} from './member-quota.ts';
import {
  buildLookupFailKeys,
  buildOrderAccessCredential,
  buildOrderAccessInsertStmt,
  buildOrderAccessUpsertStmt,
  clearLookupFailures,
  createQueryPinDigest,
  hasMemberContactCredential,
  isLookupRateLimited,
  isOrderAccessSchemaReady,
  lookupFailContactKey,
  recordLookupFailure,
  requireBuyerContact,
  requireOrderAccessSchema,
  requireQueryPin,
  resolveMembershipByContactPin,
  verifyQueryPin,
  type OrderAccessWrite,
  type StoreOrderAccessRow,
} from './store-access.ts';
import {
  computeOrderSourcingMetrics,
  getSourcingForSku,
  loadSourcingMap,
  type SkuSourcing,
} from './sourcing.ts';
import {
  scheduleLowStockNotify,
  scheduleStoreManualOrderNotify,
  scheduleStoreOrderPaidNotify,
  type WaitUntilLike,
} from './feishu-notify.ts';
import {
  buildOrderItemInsertStmt,
  loadOrderItemsMapSafe,
  loadOrderItemsSafe,
  orderFulfillmentToPublicStatus,
  rollupOrderFulfillmentStatus,
  synthesizeOrderItemFromRow,
  toPublicOrderItemView,
  type OrderItemInput,
  type OrderItemRow,
} from './order-items.ts';
import {
  isOrderAccessV2ColumnsReady,
  isOrderHeaderV2ColumnsReady,
  isOrderItemsSchemaReady,
} from './store-v2-schema.ts';
import { parseQuoteItems, quoteStoreCheckout, toPublicQuote } from './checkout-quote.ts';

/* -------------------------------------------------------------------------- */
/* 常量与类型                                                                  */
/* -------------------------------------------------------------------------- */

const VALID_ORDER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const VALID_REQUEST_ID = /^[A-Za-z0-9_.:@-]{1,128}$/;
const VALID_SKU_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_QUANTITY = 20;
const DEFAULT_MEMBER_DURATION_DAYS = 365;
const ADMIN_LIST_LIMIT = 20;
const ONLINE_ORDER_RETENTION_SECONDS = 7 * 24 * 60 * 60;
const REFUNDED_ORDER_RETENTION_SECONDS = 30 * 24 * 60 * 60;

export type StoreOrderStatus = 'PENDING' | 'PAID' | 'CLOSED' | 'REFUNDED';
export type StoreFulfillmentStatus =
  | 'UNFULFILLED'
  | 'WAIT_RESTOCK'
  | 'PENDING_FULFILLMENT'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'AFTER_SALE'
  | 'REVOKED';
export type StoreFulfillmentKind =
  | 'membership_annual'
  | 'voucher_topup'
  | 'instant_code'
  | 'manual_service'
  | 'bundle_pro_plus_sku';
export type StoreOrderKind = 'manual' | 'online';
export type AdminFulfillAction = 'confirm_paid' | 'start' | 'complete' | 'after_sale';

const ORDER_STATUSES: StoreOrderStatus[] = ['PENDING', 'PAID', 'CLOSED', 'REFUNDED'];
const FULFILLMENT_STATUSES: StoreFulfillmentStatus[] = [
  'UNFULFILLED',
  'WAIT_RESTOCK',
  'PENDING_FULFILLMENT',
  'IN_PROGRESS',
  'COMPLETED',
  'AFTER_SALE',
  'REVOKED',
];
const ADMIN_ACTIONS: AdminFulfillAction[] = ['confirm_paid', 'start', 'complete', 'after_sale'];
const INSTANT_CODE_SKUS = new Set(['us-apple-gift', 'hk-apple-gift']);

export interface StoreOrderRow {
  order_id: string;
  query_token: string;
  sku_id: string;
  sku_name: string;
  quantity: number;
  unit_price_cents: number;
  amount_cents: number;
  currency: string;
  kind: StoreOrderKind;
  mode: string;
  status: StoreOrderStatus;
  fulfillment_status: StoreFulfillmentStatus;
  fulfillment_kind: StoreFulfillmentKind;
  member_priced: number;
  member_proof_order_id: string | null;
  contact: string;
  request_id: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string | null;
  paid_at: string | null;
  paid_amount_cents: number | null;
  trade_no: string | null;
  payment_confirmed_by: string | null;
  payment_confirmed_note: string | null;
  voucher_code: string | null;
  delivery_code: string | null;
  delivered_at: string | null;
  fulfillment_note: string | null;
  after_sale_at: string | null;
  refunded_amount_cents: number;
  refunded_at: string | null;
  closed_at: string | null;
}

export interface StoreMembershipRow {
  order_id: string;
  sku_id: string;
  active: number;
  starts_at: string;
  expires_at: string;
  revoked_at: string | null;
  revoke_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface StoreEventRow {
  id: number;
  order_id: string;
  action: string;
  request_id: string | null;
  note: string;
  actor: string;
  from_status: string | null;
  to_status: string | null;
  from_fulfillment: string | null;
  to_fulfillment: string | null;
  detail_json: string | null;
  created_at: string;
}

interface StoreStockRow {
  id: number;
  sku_id: string;
  code: string;
  status: string;
  order_id: string | null;
  allocation_id: string | null;
  purpose: string | null;
  allocated_at: string | null;
  created_at: string;
}

export interface StoreLookupView {
  orderId: string;
  skuId: string;
  quantity: number;
  amount: number;
  status: StoreOrderStatus;
  fulfillmentStatus: StoreFulfillmentStatus;
  expiresAt?: string;
}

export interface StoreMemberView {
  active: boolean;
  expiresAt: string | null;
}

export interface ManualOrderView {
  orderId: string;
  queryToken: string;
  amount: number;
  amountCents: number;
  status: StoreOrderStatus;
  pricingTier: PricingTier;
  quotaFallbackReason: QuotaFallbackReason;
  bundleMembershipIncluded: boolean;
  membershipPriceCents?: number;
  quota?: MemberQuotaSummary;
}

export interface StoreAdminEventView {
  action: string;
  note: string;
  actor: string;
  requestId?: string;
  fromStatus?: string;
  toStatus?: string;
  fromFulfillment?: string;
  toFulfillment?: string;
  detail?: unknown;
  createdAt: string;
}

export interface StoreAdminOrderView {
  orderId: string;
  skuId: string;
  skuName: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  currency: string;
  kind: StoreOrderKind;
  mode: string;
  status: StoreOrderStatus;
  fulfillmentStatus: StoreFulfillmentStatus;
  fulfillmentKind: StoreFulfillmentKind;
  memberPriced: boolean;
  memberProofOrderId?: string;
  memberPricingApplied?: boolean;
  membershipId?: string;
  bundleMembershipIncluded?: boolean;
  quotaFallbackReason?: QuotaFallbackReason;
  contact: string;
  buyerContact: string;
  hasQueryPin: boolean;
  accountInfo?: string;
  subtotalCents?: number;
  subtotal?: number;
  discountCents?: number;
  discount?: number;
  couponCode?: string;
  bundleTargetSku?: string;
  requestId?: string;
  createdAt: string;
  updatedAt: string;
  expiresAt?: string;
  paidAt?: string;
  paidAmount?: number;
  tradeNo?: string;
  paymentConfirmedBy?: string;
  paymentConfirmedNote?: string;
  paymentChannel?: string;
  paymentReference?: string;
  voucherCode?: string;
  deliveryCode?: string;
  deliveredAt?: string;
  fulfillmentNote?: string;
  afterSaleAt?: string;
  refundedAmount?: number;
  refundedAt?: string;
  closedAt?: string;
  member?: { active: boolean; startsAt: string; expiresAt: string; revokedAt?: string; revokeReason?: string };
  /** 上游采购信息（仅管理端可见；未配置时为 null） */
  sourcing: { upstreamUrl: string; upstreamName: string; costCents: number; sourcingNote: string } | null;
  /** 预估成本（分）：costCents > 0 ? costCents * quantity : null */
  estimatedCostCents: number | null;
  /** 预估毛利（分）：商品实付 - 预估成本；未配置成本时为 null */
  estimatedProfitCents: number | null;
  /** 预估毛利口径：'order' = 整单实付；'product' = 含加购年度会员组合单剔除会员费后的商品部分 */
  estimatedProfitBasis: 'order' | 'product';
  events: StoreAdminEventView[];
}

/* -------------------------------------------------------------------------- */
/* 运行环境 / 配置                                                             */
/* -------------------------------------------------------------------------- */

export function isProductionEnvironment(env: Env): boolean {
  const raw = String(env?.ENVIRONMENT ?? '').trim().toLowerCase();
  if (raw === 'production' || raw === 'prod') return true;
  // 显式声明生产支付环境时同样上锁：即使漏配支付宝凭证也绝不回落 demo
  const paymentMode = String(env?.PAYMENT_MODE ?? '').trim().toLowerCase();
  if (paymentMode === 'production' || paymentMode === 'prod') return true;
  const alipayEnv = String(env?.ALIPAY_ENV ?? '').trim().toLowerCase();
  if (alipayEnv === 'production' || alipayEnv === 'prod') return true;
  return false;
}

export function isStoreDbEnabled(env: Env): boolean {
  return Boolean(env && env.STORE_DB && typeof env.STORE_DB.prepare === 'function');
}

export function requireStoreDb(env: Env): D1Database {
  if (!isStoreDbEnabled(env)) {
    throw new ApiError(500, 'STORE_NOT_CONFIGURED', '服务端未绑定 D1 数据库 STORE_DB');
  }
  return env.STORE_DB as D1Database;
}

function getMemberDurationDays(env: Env): number {
  const parsed = Number.parseInt(String(env.STORE_MEMBER_DURATION_DAYS ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 3650) {
    return DEFAULT_MEMBER_DURATION_DAYS;
  }
  return parsed;
}

/** 前端在线支付总开关（构建期 PUBLIC_STORE_ONLINE_ENABLED）；Worker 仅用于健康检查回显 */
export function isPublicStoreOnlineFlagOn(env: Env): boolean {
  return String(env.PUBLIC_STORE_ONLINE_ENABLED ?? '').trim().toLowerCase() === 'true';
}

export function getConfirmedOnlineSkus(env: Env): string[] {
  const raw = String(env.STORE_ONLINE_CONFIRMED_SKUS ?? '');
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw.split(',')) {
    const skuId = item.trim();
    // 通配符不再生效：线上白名单必须逐项显式确认，避免误配 "*" 放行未确认 SKU
    if (!skuId || skuId === '*' || !VALID_SKU_ID.test(skuId) || seen.has(skuId)) continue;
    seen.add(skuId);
    result.push(skuId);
  }
  return result;
}

/**
 * 是否强制在线单品白名单：
 * - 生产环境始终强制（未配置 => 全部拒绝，生产默认禁用未确认收款）
 * - 非生产环境只要显式配置了 STORE_ONLINE_CONFIRMED_SKUS（含空字符串）也强制
 */
export function requiresOnlineSkuAllowlist(env: Env): boolean {
  return isProductionEnvironment(env) || env.STORE_ONLINE_CONFIRMED_SKUS !== undefined;
}

export function isOnlineStoreSkuConfirmed(env: Env, skuId: string): boolean {
  return getConfirmedOnlineSkus(env).includes(skuId);
}

/** 仅询价、不允许直接下单的礼卡 SKU（只提供价格参考，线上下单/人工接单均拒绝） */
const QUOTE_ONLY_SKUS = new Set(['us-apple-gift', 'hk-apple-gift']);

export function isQuoteOnlySku(skuId: string): boolean {
  return QUOTE_ONLY_SKUS.has(skuId);
}

/** 下单前商品可售性校验：询价礼卡拒绝直接下单；年卡每单仅限 1 份 */
export function assertSkuPurchasable(skuId: string, quantity: number): void {
  if (isQuoteOnlySku(skuId)) {
    throw new ApiError(400, 'SKU_QUOTE_ONLY', '该礼卡仅支持询价，不支持直接下单');
  }
  if (skuId === 'store-pro' && quantity !== 1) {
    throw new ApiError(400, 'INVALID_QUANTITY', '年卡会员每单仅限购买 1 份');
  }
}

export function resolveFulfillmentKind(skuId: string): StoreFulfillmentKind {
  if (skuId === 'store-pro') return 'membership_annual';
  if (INSTANT_CODE_SKUS.has(skuId)) return 'instant_code';
  return 'voucher_topup';
}

/* -------------------------------------------------------------------------- */
/* 基础工具                                                                    */
/* -------------------------------------------------------------------------- */

function safeEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const max = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < max; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

function generateStoreOrderId(now: Date = new Date()): string {
  const beijing = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  const stamp =
    `${beijing.getUTCFullYear()}${pad(beijing.getUTCMonth() + 1)}${pad(beijing.getUTCDate())}` +
    `${pad(beijing.getUTCHours())}${pad(beijing.getUTCMinutes())}${pad(beijing.getUTCSeconds())}`;
  return `SO${stamp}${randomHex(4).toUpperCase()}`;
}

function centsToYuan(cents: number): number {
  return Math.round(cents) / 100;
}

function addDaysIso(startIso: string, days: number): string {
  const startMs = Date.parse(startIso);
  const base = Number.isFinite(startMs) ? startMs : Date.now();
  return new Date(base + days * 24 * 60 * 60 * 1000).toISOString();
}

function isUniqueConstraintError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '');
  return /unique|constraint/i.test(text);
}

function normalizeBindValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

function dbStmt(env: Env, sql: string, ...params: unknown[]): D1PreparedStatement {
  return requireStoreDb(env)
    .prepare(sql)
    .bind(...params.map(normalizeBindValue));
}

async function dbRun(env: Env, sql: string, ...params: unknown[]): Promise<D1Result> {
  return dbStmt(env, sql, ...params).run();
}

async function dbFirst<T>(env: Env, sql: string, ...params: unknown[]): Promise<T | null> {
  return (await dbStmt(env, sql, ...params).first<T>()) ?? null;
}

async function dbAll<T>(env: Env, sql: string, ...params: unknown[]): Promise<T[]> {
  const result = await dbStmt(env, sql, ...params).all<T>();
  return Array.isArray(result.results) ? result.results : [];
}

function changesOf(result: D1Result | undefined): number {
  return Number(result?.meta?.changes ?? 0);
}

/* -------------------------------------------------------------------------- */
/* 旧 KV 兼容读写（订单镜像 / 库存镜像）                                         */
/* -------------------------------------------------------------------------- */

function getKv(env: Env): KVNamespace {
  if (!env || !env.STORE_KV || typeof env.STORE_KV.get !== 'function') {
    throw new ApiError(500, 'KV_NOT_CONFIGURED', '服务端未绑定 KV 命名空间 STORE_KV');
  }
  return env.STORE_KV;
}

function parseStockRaw(raw: unknown): string[] {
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

async function readKvStock(env: Env, skuId: string): Promise<string[]> {
  const kv = getKv(env);
  const raw = await kv.get(`stock:${skuId}`);
  return parseStockRaw(raw);
}

async function writeKvStock(env: Env, skuId: string, codes: string[]): Promise<void> {
  const kv = getKv(env);
  await kv.put(`stock:${skuId}`, JSON.stringify(codes));
}

async function removeKvStockCodes(env: Env, skuId: string, codes: string[]): Promise<void> {
  if (!codes.length) return;
  const kv = getKv(env);
  const existing = await readKvStock(env, skuId);
  const used = new Set(codes);
  const remaining = existing.filter((code) => !used.has(code));
  if (remaining.length !== existing.length) {
    await writeKvStock(env, skuId, remaining);
  }
}

async function readKvOrder(env: Env, orderNo: string): Promise<OrderRecord | null> {
  if (!VALID_ORDER_ID.test(orderNo)) return null;
  const kv = getKv(env);
  const raw = await kv.get(`order:${orderNo}`);
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      return parsed as OrderRecord;
    } catch {
      return null;
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as OrderRecord;
  }
  return null;
}

async function saveKvOrder(env: Env, order: OrderRecord, ttlSeconds: number): Promise<void> {
  const kv = getKv(env);
  await kv.put(`order:${order.orderNo}`, JSON.stringify(order), { expirationTtl: ttlSeconds });
}

/* -------------------------------------------------------------------------- */
/* 行 → 视图映射                                                               */
/* -------------------------------------------------------------------------- */

async function loadOrderRow(env: Env, orderId: string): Promise<StoreOrderRow | null> {
  if (!VALID_ORDER_ID.test(orderId)) return null;
  return dbFirst<StoreOrderRow>(env, 'SELECT * FROM store_orders WHERE order_id = ?', orderId);
}

async function loadMembershipRow(env: Env, orderId: string): Promise<StoreMembershipRow | null> {
  return dbFirst<StoreMembershipRow>(env, 'SELECT * FROM store_memberships WHERE order_id = ?', orderId);
}

/** 安全批量加载查单凭据（0005 未迁移或无 D1 时返回空 Map，绝不抛出） */
export async function loadOrderAccessMapSafe(
  env: Env,
  orderIds: string[]
): Promise<Map<string, StoreOrderAccessRow>> {
  const map = new Map<string, StoreOrderAccessRow>();
  const uniqueIds = Array.from(
    new Set(
      (Array.isArray(orderIds) ? orderIds : []).filter(
        (id): id is string => typeof id === 'string' && VALID_ORDER_ID.test(id)
      )
    )
  );
  if (uniqueIds.length === 0) return map;
  if (!isStoreDbEnabled(env)) return map;
  if (!(await isOrderAccessSchemaReady(env))) return map;
  try {
    const placeholders = uniqueIds.map(() => '?').join(',');
    const rows = await dbAll<StoreOrderAccessRow>(
      env,
      `SELECT order_id, buyer_contact_norm, buyer_contact_raw, pin_salt, pin_hash, created_at, updated_at
       FROM store_order_access WHERE order_id IN (${placeholders})`,
      ...uniqueIds
    );
    for (const row of rows) map.set(row.order_id, row);
  } catch {
    return map;
  }
  return map;
}

/** 安全加载单笔订单查单凭据（0005 未迁移或异常返回 null） */
export async function loadOrderAccessSafe(
  env: Env,
  orderId: string
): Promise<StoreOrderAccessRow | null> {
  if (!VALID_ORDER_ID.test(orderId)) return null;
  const map = await loadOrderAccessMapSafe(env, [orderId]);
  return map.get(orderId) ?? null;
}

async function loadEvents(env: Env, orderId: string): Promise<StoreEventRow[]> {
  return dbAll<StoreEventRow>(
    env,
    'SELECT * FROM store_order_events WHERE order_id = ? ORDER BY id ASC',
    orderId
  );
}

async function findEventByRequestId(env: Env, requestId: string): Promise<StoreEventRow | null> {
  return dbFirst<StoreEventRow>(env, 'SELECT * FROM store_order_events WHERE request_id = ?', requestId);
}

function membershipIsActive(row: StoreOrderRow, membership: StoreMembershipRow | null, nowMs: number): boolean {
  if (!membership) return false;
  if (row.status !== 'PAID') return false;
  if (Number(membership.active) !== 1) return false;
  if (membership.revoked_at) return false;
  const expiresMs = Date.parse(membership.expires_at);
  return Number.isFinite(expiresMs) && nowMs < expiresMs;
}

function toMemberView(row: StoreOrderRow, membership: StoreMembershipRow | null, nowMs: number): StoreMemberView {
  return {
    active: membershipIsActive(row, membership, nowMs),
    expiresAt: membership ? membership.expires_at : null,
  };
}

function parseDetail(raw: string | null): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function toAdminEventView(row: StoreEventRow): StoreAdminEventView {
  const view: StoreAdminEventView = {
    action: row.action,
    note: row.note || '',
    actor: row.actor || 'system',
    createdAt: row.created_at,
  };
  if (row.request_id) view.requestId = row.request_id;
  if (row.from_status) view.fromStatus = row.from_status;
  if (row.to_status) view.toStatus = row.to_status;
  if (row.from_fulfillment) view.fromFulfillment = row.from_fulfillment;
  if (row.to_fulfillment) view.toFulfillment = row.to_fulfillment;
  const detail = parseDetail(row.detail_json);
  if (detail !== undefined) view.detail = detail;
  return view;
}

function effectiveFulfillmentKindOf(row: StoreOrderRow, meta?: StoreOrderMeta | null): string {
  const fromMeta = meta && typeof meta.fulfillmentKind === 'string' ? meta.fulfillmentKind.trim() : '';
  return fromMeta || row.fulfillment_kind;
}

export function toAdminOrderView(
  row: StoreOrderRow,
  events: StoreEventRow[],
  membership: StoreMembershipRow | null,
  meta?: StoreOrderMeta | null,
  access?: StoreOrderAccessRow | null,
  memberPricing?: StoreOrderMemberPricingRow | null,
  sourcing?: SkuSourcing | null
): StoreAdminOrderView {
  const quantity = Number(row.quantity);
  const effectiveKind = effectiveFulfillmentKindOf(row, meta);
  const bundleMembershipIncluded =
    Number(memberPricing?.bundle_membership_included ?? 0) === 1 ||
    effectiveKind === 'bundle_pro_plus_sku';
  const orderPaidCents =
    typeof row.paid_amount_cents === 'number' && Number.isFinite(row.paid_amount_cents)
      ? Number(row.paid_amount_cents)
      : Number(row.amount_cents);
  const sourcingMetrics = computeOrderSourcingMetrics({
    sourcing: sourcing ?? null,
    quantity,
    orderPaidCents,
    unitPriceCents: Number(row.unit_price_cents),
    discountCents: meta ? Number(meta.discountCents) || 0 : 0,
    bundleMembershipIncluded,
  });
  const view: StoreAdminOrderView = {
    orderId: row.order_id,
    skuId: row.sku_id,
    skuName: row.sku_name,
    quantity,
    unitPrice: centsToYuan(Number(row.unit_price_cents)),
    amount: centsToYuan(Number(row.amount_cents)),
    currency: row.currency || 'CNY',
    kind: row.kind,
    mode: row.mode,
    status: row.status,
    fulfillmentStatus: row.fulfillment_status,
    fulfillmentKind: effectiveKind as StoreFulfillmentKind,
    memberPriced: Number(row.member_priced) === 1,
    contact: row.contact || '',
    buyerContact: (access && access.buyer_contact_raw) || row.contact || '',
    hasQueryPin: Boolean(access),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sourcing: sourcingMetrics.sourcing,
    estimatedCostCents: sourcingMetrics.estimatedCostCents,
    estimatedProfitCents: sourcingMetrics.estimatedProfitCents,
    estimatedProfitBasis: sourcingMetrics.estimatedProfitBasis,
    events: events.map(toAdminEventView),
  };
  if (memberPricing) {
    view.memberPricingApplied = Number(memberPricing.member_pricing_applied) === 1;
    if (memberPricing.membership_id) view.membershipId = memberPricing.membership_id;
    view.bundleMembershipIncluded = Number(memberPricing.bundle_membership_included) === 1;
    view.quotaFallbackReason =
      memberPricing.quota_fallback_reason === 'monthly_limit' ||
      memberPricing.quota_fallback_reason === 'annual_limit'
        ? memberPricing.quota_fallback_reason
        : null;
  }
  if (meta) {
    view.subtotalCents = meta.subtotalCents;
    view.subtotal = centsToYuan(meta.subtotalCents);
    view.discountCents = meta.discountCents;
    view.discount = centsToYuan(meta.discountCents);
    view.couponCode = meta.couponCode || '';
    if (meta.bundleTargetSku) view.bundleTargetSku = meta.bundleTargetSku;
    if (meta.accountInfo) view.accountInfo = meta.accountInfo;
  }
  if (row.member_proof_order_id) view.memberProofOrderId = row.member_proof_order_id;
  if (row.request_id) view.requestId = row.request_id;
  if (row.expires_at) view.expiresAt = row.expires_at;
  if (row.paid_at) view.paidAt = row.paid_at;
  if (typeof row.paid_amount_cents === 'number') view.paidAmount = centsToYuan(row.paid_amount_cents);
  if (row.trade_no) view.tradeNo = row.trade_no;
  if (row.payment_confirmed_by) view.paymentConfirmedBy = row.payment_confirmed_by;
  if (row.payment_confirmed_note) view.paymentConfirmedNote = row.payment_confirmed_note;
  if (row.kind === 'manual') {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const event = events[i];
      if (event.action !== 'confirm_paid') continue;
      const detail = parseDetail(event.detail_json);
      if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
        const record = detail as Record<string, unknown>;
        if (typeof record.channel === 'string' && record.channel) view.paymentChannel = record.channel;
        if (typeof record.reference === 'string' && record.reference) view.paymentReference = record.reference;
      }
      break;
    }
  }
  if (row.voucher_code) view.voucherCode = row.voucher_code;
  if (row.delivery_code) view.deliveryCode = row.delivery_code;
  if (row.delivered_at) view.deliveredAt = row.delivered_at;
  if (row.fulfillment_note) view.fulfillmentNote = row.fulfillment_note;
  if (row.after_sale_at) view.afterSaleAt = row.after_sale_at;
  if (Number(row.refunded_amount_cents) > 0) view.refundedAmount = centsToYuan(Number(row.refunded_amount_cents));
  if (row.refunded_at) view.refundedAt = row.refunded_at;
  if (row.closed_at) view.closedAt = row.closed_at;
  if (membership) {
    view.member = {
      active: membershipIsActive(row, membership, Date.now()),
      startsAt: membership.starts_at,
      expiresAt: membership.expires_at,
    };
    if (membership.revoked_at) view.member.revokedAt = membership.revoked_at;
    if (membership.revoke_reason) view.member.revokeReason = membership.revoke_reason;
  }
  return view;
}

/* -------------------------------------------------------------------------- */
/* 审计事件                                                                    */
/* -------------------------------------------------------------------------- */

interface EventInput {
  orderId: string;
  action: string;
  requestId?: string | null;
  note?: string;
  actor?: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  fromFulfillment?: string | null;
  toFulfillment?: string | null;
  detail?: unknown;
  createdAt?: string;
}

function makeEventStmt(env: Env, input: EventInput): D1PreparedStatement {
  return dbStmt(
    env,
    `INSERT INTO store_order_events
      (order_id, action, request_id, note, actor, from_status, to_status, from_fulfillment, to_fulfillment, detail_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.orderId,
    input.action,
    input.requestId ?? null,
    input.note ?? '',
    input.actor ?? 'system',
    input.fromStatus ?? null,
    input.toStatus ?? null,
    input.fromFulfillment ?? null,
    input.toFulfillment ?? null,
    input.detail === undefined ? null : JSON.stringify(input.detail),
    input.createdAt ?? new Date().toISOString()
  );
}

async function insertEvent(env: Env, input: EventInput): Promise<void> {
  await makeEventStmt(env, input).run();
}

/* -------------------------------------------------------------------------- */
/* 库存（D1 独立库存池 + KV 镜像）                                              */
/* -------------------------------------------------------------------------- */

async function insertStockCodesIntoDb(env: Env, skuId: string, codes: string[]): Promise<void> {
  if (!codes.length) return;
  const db = requireStoreDb(env);
  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  for (const code of codes) {
    statements.push(
      db
        .prepare(`INSERT OR IGNORE INTO store_stock_codes (sku_id, code, status, created_at) VALUES (?, ?, 'AVAILABLE', ?)`)
        .bind(skuId, code, now)
    );
  }
  for (let i = 0; i < statements.length; i += 200) {
    await db.batch(statements.slice(i, i + 200));
  }
}

/** 管理员导入卡密后同步写入 D1 库存池（重复卡密忽略） */
export async function mirrorStockImportToStoreDb(env: Env, skuId: string, codes: string[]): Promise<void> {
  if (!isStoreDbEnabled(env)) return;
  await insertStockCodesIntoDb(env, skuId, codes);
}

/** 将 KV 中现有可用卡密镜像进 D1（兼容 D1 绑定前已导入的库存）；需在 stock:<skuId> 锁内调用 */
async function ensureKvStockMirroredLocked(env: Env, skuId: string): Promise<void> {
  const kvCodes = await readKvStock(env, skuId);
  if (kvCodes.length > 0) {
    await insertStockCodesIntoDb(env, skuId, kvCodes);
  }
}

/* -------------------------------------------------------------------------- */
/* 旧在线订单 KV 视图同步                                                       */
/* -------------------------------------------------------------------------- */

function applyStoreRowToKvOrder(order: OrderRecord, row: StoreOrderRow): OrderRecord {
  let status: OrderStatus = order.status;
  if (row.status === 'REFUNDED') status = 'REFUNDED';
  else if (row.status === 'CLOSED') status = 'CLOSED';
  else if (row.status === 'PAID') {
    status = row.fulfillment_status === 'WAIT_RESTOCK' ? 'PAID_WAIT_RESTOCK' : 'PAID';
  } else if (row.status === 'PENDING') {
    status = 'PENDING';
  }

  const updated: OrderRecord = {
    ...order,
    status,
    paidAt: row.paid_at || order.paidAt,
    tradeNo: row.trade_no || order.tradeNo,
    paidAmountCents:
      typeof row.paid_amount_cents === 'number' ? row.paid_amount_cents : order.paidAmountCents,
    refundedAmountCents: Math.max(order.refundedAmountCents ?? 0, Number(row.refunded_amount_cents) || 0),
    closedAt: row.closed_at || order.closedAt,
  };
  if (status === 'PAID') {
    const code = row.voucher_code || row.delivery_code || order.activationCode || '';
    updated.activationCode = code;
  } else if (status === 'PAID_WAIT_RESTOCK' || status === 'CLOSED' || status === 'REFUNDED') {
    delete updated.activationCode;
  }
  return updated;
}

/** 将 D1 商店订单的支付/发码/退款状态镜像回旧 KV 订单（仅在线订单） */
export async function syncKvOrderFromStore(env: Env, orderId: string): Promise<void> {
  if (!isStoreDbEnabled(env)) return;
  let row: StoreOrderRow | null;
  try {
    row = await loadOrderRow(env, orderId);
  } catch {
    return;
  }
  if (!row || row.kind !== 'online') return;
  let order: OrderRecord | null;
  try {
    order = await readKvOrder(env, orderId);
  } catch {
    return;
  }
  if (!order) return;
  const updated = applyStoreRowToKvOrder(order, row);
  const ttl =
    updated.status === 'REFUNDED' ? REFUNDED_ORDER_RETENTION_SECONDS : ONLINE_ORDER_RETENTION_SECONDS;
  try {
    await saveKvOrder(env, updated, ttl);
  } catch (error) {
    console.error('同步 KV 订单镜像失败:', error instanceof Error ? error.message : error);
  }
}

/* -------------------------------------------------------------------------- */
/* 会员凭证 memberProof                                                        */
/* -------------------------------------------------------------------------- */

interface ParsedMemberProof {
  orderId: string;
  token: string;
}

function parseMemberProof(proof: string): ParsedMemberProof | null {
  const trimmed = proof.trim();
  if (!trimmed || trimmed.length > 256) return null;
  const dot = trimmed.indexOf('.');
  const colon = trimmed.indexOf(':');
  let idx = -1;
  if (dot > 0 && colon > 0) idx = Math.min(dot, colon);
  else if (dot > 0) idx = dot;
  else if (colon > 0) idx = colon;
  if (idx <= 0) return null;
  const orderId = trimmed.slice(0, idx);
  const token = trimmed.slice(idx + 1);
  if (!VALID_ORDER_ID.test(orderId) || !token || token.length > 128) return null;
  return { orderId, token };
}

/**
 * memberProof 约定：`${年卡订单 orderId}.${queryToken}`（也接受冒号分隔）。
 * 年卡订单支付确认后，会员凭证即由年卡订单凭据构成，无需额外下发秘密。
 */
export function buildMemberProof(orderId: string, queryToken: string): string {
  return `${orderId}.${queryToken}`;
}

async function resolveMemberProof(
  env: Env,
  proof: string
): Promise<{ row: StoreOrderRow; membership: StoreMembershipRow | null } | null> {
  if (!isStoreDbEnabled(env)) return null;
  const parsed = parseMemberProof(proof);
  if (!parsed) return null;
  const row = await loadOrderRow(env, parsed.orderId);
  if (!row) return null;
  if (!safeEqual(parsed.token, row.query_token)) return null;
  const membership = await loadMembershipRow(env, row.order_id);
  if (!membership) return null;
  return { row, membership };
}

/** 供在线/人工下单做服务端会员价校验 */
export async function verifyMemberProofForPricing(
  env: Env,
  proof: string
): Promise<{ valid: boolean; orderId?: string; expiresAt?: string | null }> {
  const resolved = await resolveMemberProof(env, proof);
  if (!resolved) return { valid: false };
  const view = toMemberView(resolved.row, resolved.membership, Date.now());
  return { valid: view.active, orderId: resolved.row.order_id, expiresAt: view.expiresAt };
}

export interface CheckoutMemberIdentity {
  recognized: boolean;
  membershipId: string | null;
  expiresAt: string | null;
  source: 'member_proof' | 'member_contact' | 'auto_contact' | 'none';
}

/**
 * 统一解析下单请求中的真实会员身份（绝不信任前端 isMember / isStorePro）：
 * 1. 显式 memberProof → 必须有效未过期未停权，否则 403 INVALID_MEMBER_PROOF；
 * 2. 显式 memberContact / memberQueryPin(Password) → 必须有效未过期未停权，否则 403 INVALID_MEMBER_PROOF；
 * 3. 免登录静默识别：若传入 contact + queryPin/queryPassword，静默核验名下是否有有效未过期未停权会员；
 *    无有效会员时不报错（按非会员处理）；
 * 4. 仅传 isStorePro=true 但无任何有效凭证且未勾选 includeMembership → 403 MEMBER_PROOF_REQUIRED（防前端伪造）。
 */
export async function resolveStoreMemberIdentityForCheckout(
  env: Env,
  body: Record<string, unknown>,
  options: {
    skuId: string;
    queryPinInput: unknown;
    includeMembership: boolean;
    strictExplicitMemberProofErrorStatus?: 400 | 403;
    requireProofWhenIsStorePro?: boolean;
    nowMs?: number;
  }
): Promise<CheckoutMemberIdentity> {
  const nowMs = options.nowMs ?? Date.now();
  const memberProofErrorStatus = options.strictExplicitMemberProofErrorStatus ?? 403;

  let rawMemberProof = '';
  if (body.memberProof !== undefined && body.memberProof !== null && body.memberProof !== '') {
    if (typeof body.memberProof !== 'string') {
      throw new ApiError(
        memberProofErrorStatus,
        'INVALID_MEMBER_PROOF',
        memberProofErrorStatus === 403 ? '会员凭证无效' : 'memberProof 必须为字符串'
      );
    }
    rawMemberProof = sanitizeText(body.memberProof, 256);
  }
  const hasMemberContact = hasMemberContactCredential(body);

  if (options.skuId === 'store-pro') {
    return { recognized: false, membershipId: null, expiresAt: null, source: 'none' };
  }

  if (rawMemberProof) {
    const verified = await verifyMemberProofForPricing(env, rawMemberProof);
    if (!verified.valid || !verified.orderId) {
      throw new ApiError(403, 'INVALID_MEMBER_PROOF', '会员凭证无效或已过期');
    }
    return {
      recognized: true,
      membershipId: verified.orderId,
      expiresAt: verified.expiresAt ?? null,
      source: 'member_proof',
    };
  }

  if (hasMemberContact) {
    const memberPinRaw =
      body.memberQueryPin !== undefined && body.memberQueryPin !== null && body.memberQueryPin !== ''
        ? body.memberQueryPin
        : body.memberQueryPassword;
    const resolved = await resolveMembershipByContactPin(env, body.memberContact, memberPinRaw, nowMs);
    if (!resolved.valid || !resolved.orderId) {
      throw new ApiError(403, 'INVALID_MEMBER_PROOF', '会员凭证无效或已过期');
    }
    return {
      recognized: true,
      membershipId: resolved.orderId,
      expiresAt: resolved.expiresAt ?? null,
      source: 'member_contact',
    };
  }

  // 免登录静默识别：凭下单表单的 contact + queryPin/queryPassword 自动认出有效老会员
  if (
    typeof body.contact === 'string' &&
    body.contact.trim() &&
    typeof options.queryPinInput === 'string' &&
    options.queryPinInput
  ) {
    const resolved = await resolveMembershipByContactPin(
      env,
      body.contact,
      options.queryPinInput,
      nowMs
    );
    if (resolved.valid && resolved.orderId) {
      return {
        recognized: true,
        membershipId: resolved.orderId,
        expiresAt: resolved.expiresAt ?? null,
        source: 'auto_contact',
      };
    }
  }

  if (options.requireProofWhenIsStorePro && body.isStorePro === true && !options.includeMembership) {
    throw new ApiError(403, 'MEMBER_PROOF_REQUIRED', '会员价需提供有效的会员凭证 memberProof');
  }

  return { recognized: false, membershipId: null, expiresAt: null, source: 'none' };
}

/* -------------------------------------------------------------------------- */
/* 人工接单                                                                    */
/* -------------------------------------------------------------------------- */

function getRequestIdField(raw: unknown): string {
  if (typeof raw !== 'string') {
    if (raw === undefined || raw === null || raw === '') {
      throw new ApiError(400, 'MISSING_REQUEST_ID', '缺少 requestId');
    }
    throw new ApiError(400, 'INVALID_REQUEST_ID', 'requestId 格式不合法');
  }
  const value = sanitizeText(raw, 128);
  if (!value) throw new ApiError(400, 'MISSING_REQUEST_ID', '缺少 requestId');
  if (!VALID_REQUEST_ID.test(value)) {
    throw new ApiError(400, 'INVALID_REQUEST_ID', 'requestId 格式不合法');
  }
  return value;
}

function manualViewFromRow(
  row: StoreOrderRow,
  memberPricing?: StoreOrderMemberPricingRow | null,
  extras?: { membershipPriceCents?: number; quota?: MemberQuotaSummary }
): ManualOrderView {
  const amountCents = Number(row.amount_cents);
  const bundleMembershipIncluded = memberPricing
    ? Number(memberPricing.bundle_membership_included) === 1
    : false;
  const memberPricingApplied = memberPricing
    ? Number(memberPricing.member_pricing_applied) === 1
    : Number(row.member_priced) === 1;
  const pricingTier: PricingTier = memberPricingApplied || bundleMembershipIncluded ? 'member' : 'non_member';
  const rawReason = memberPricing?.quota_fallback_reason;
  const quotaFallbackReason: QuotaFallbackReason =
    rawReason === 'monthly_limit' || rawReason === 'annual_limit' ? rawReason : null;
  const view: ManualOrderView = {
    orderId: row.order_id,
    queryToken: row.query_token,
    amount: centsToYuan(amountCents),
    amountCents,
    status: row.status,
    pricingTier,
    quotaFallbackReason,
    bundleMembershipIncluded,
  };
  if (extras?.membershipPriceCents && extras.membershipPriceCents > 0) {
    view.membershipPriceCents = extras.membershipPriceCents;
  }
  if (extras?.quota) {
    view.quota = extras.quota;
  }
  return view;
}

/** POST /api/store/manual：创建人工接单（PENDING，待人工核款；未核款绝不发货） */
export async function createManualStoreOrder(
  env: Env,
  body: Record<string, unknown>,
  ctx?: WaitUntilLike
): Promise<ManualOrderView> {
  requireStoreDb(env);
  const rawSkuId = typeof body.skuId === 'string' ? sanitizeText(body.skuId, 64) : '';
  if (!rawSkuId) throw new ApiError(400, 'MISSING_SKU', '缺少 skuId');
  if (!VALID_SKU_ID.test(rawSkuId)) throw new ApiError(400, 'INVALID_SKU', 'skuId 格式不合法');
  const skuId = rawSkuId;

  const rawQuantity = body.quantity === undefined || body.quantity === null ? 1 : body.quantity;
  if (
    typeof rawQuantity !== 'number' ||
    !Number.isInteger(rawQuantity) ||
    rawQuantity < 1 ||
    rawQuantity > MAX_QUANTITY
  ) {
    throw new ApiError(400, 'INVALID_QUANTITY', `quantity 必须为 1–${MAX_QUANTITY} 的整数`);
  }
  const quantity = rawQuantity;
  const requestId = getRequestIdField(body.requestId);

  // 支持 expectedTotalCents（分）与 expectedAmount（元）价格防跳变校验
  const expectedAmountCents = parseExpectedTotalCents(body, parseAmountToCents, {
    allowEmptyExpectedAmount: false,
  });
  const includeMembership = parseIncludeMembershipFlag(body.includeMembership);

  let contact = '';
  if (typeof body.contact === 'string') contact = sanitizeText(body.contact, 200);
  // 可选查单凭据：兼容 queryPin / queryPassword；未提供兼容旧客户端，提供则严格校验
  const queryPinInput = extractQueryPinInput(body);
  const orderAccess = await buildOrderAccessCredential(body.contact, queryPinInput);
  const accountInfo = parseAccountInfoField(body);
  let couponCodeInput = '';
  if (body.couponCode !== undefined && body.couponCode !== null && body.couponCode !== '') {
    if (typeof body.couponCode !== 'string') {
      throw new ApiError(400, 'INVALID_COUPON_CODE', 'couponCode 必须为字符串');
    }
    couponCodeInput = normalizeCouponCode(body.couponCode);
  }
  if (
    body.memberProof !== undefined &&
    body.memberProof !== null &&
    body.memberProof !== '' &&
    typeof body.memberProof !== 'string'
  ) {
    throw new ApiError(400, 'INVALID_MEMBER_PROOF', 'memberProof 必须为字符串');
  }

  // 幂等：同一 requestId 直接返回原订单（同商品同数量），不同内容报冲突
  const existing = await dbFirst<StoreOrderRow>(
    env,
    'SELECT * FROM store_orders WHERE request_id = ?',
    requestId
  );
  if (existing) {
    if (existing.kind !== 'manual' || existing.sku_id !== skuId || Number(existing.quantity) !== quantity) {
      throw new ApiError(409, 'REQUEST_ID_CONFLICT', 'requestId 已被其他订单内容占用');
    }
    if (expectedAmountCents !== null && expectedAmountCents !== Number(existing.amount_cents)) {
      throw new ApiError(
        409,
        'EXPECTED_AMOUNT_MISMATCH',
        `订单应付金额 ${formatCents(Number(existing.amount_cents))} 元与 expectedAmount ${formatCents(expectedAmountCents)} 元不一致`,
        undefined,
        {
          expectedTotalCents: expectedAmountCents,
          actualTotalCents: Number(existing.amount_cents),
          finalTotalCents: Number(existing.amount_cents),
          amount: formatCents(Number(existing.amount_cents)),
        }
      );
    }
    const existingPricing = await loadOrderMemberPricingSafe(env, existing.order_id);
    return manualViewFromRow(existing, existingPricing);
  }

  const catalog = await getEffectiveCatalog(getKv(env));
  const sku = catalog.find((item) => item.skuId === skuId);
  const dynamic = await findDynamicProduct(env, skuId);
  const explicitDynamic = dynamic && dynamic.explicit ? dynamic : null;

  let skuDisplayName: string;
  let effectiveFulfillmentKind: string = 'voucher_topup';
  let storageFulfillmentKind: StoreFulfillmentKind = 'voucher_topup';
  let bundleTargetSku = '';

  if (explicitDynamic) {
    if (explicitDynamic.active !== 1) {
      throw new ApiError(400, 'SKU_INACTIVE', '商品已下架，暂不可购买');
    }
    if (explicitDynamic.checkout_mode === 'inquiry') {
      throw new ApiError(403, 'SKU_INQUIRY_ONLY', '该商品仅支持询价，暂不支持直接下单');
    }
    if (explicitDynamic.checkout_mode === 'online') {
      throw new ApiError(403, 'ONLINE_SKU_NOT_CONFIRMED', '该商品仅支持在线支付下单，请使用在线支付入口');
    }
    if (explicitDynamic.sku_id === 'store-pro' && quantity !== 1) {
      throw new ApiError(400, 'INVALID_QUANTITY', '年卡会员每单仅限购买 1 份');
    }
    skuDisplayName = sanitizeText(explicitDynamic.name, 120) || skuId;
    effectiveFulfillmentKind = explicitDynamic.fulfillment_kind;
    storageFulfillmentKind = legacyKindForStorage(effectiveFulfillmentKind, skuId);
    bundleTargetSku = explicitDynamic.bundle_target_sku || '';
  } else {
    if (!sku) throw new ApiError(404, 'SKU_NOT_FOUND', '商品不存在或已下架');
    if (!sku.active) throw new ApiError(409, 'SKU_INACTIVE', '商品已下架，暂不可购买');
    if (sku.bizType !== 'store') {
      throw new ApiError(400, 'STORE_SKU_REQUIRED', '人工接单仅支持商店商品');
    }
    assertSkuPurchasable(sku.skuId, quantity);
    skuDisplayName = sanitizeText(sku.name, 120) || sku.skuId;
    storageFulfillmentKind = resolveFulfillmentKind(sku.skuId);
    effectiveFulfillmentKind = storageFulfillmentKind;
  }

  if (includeMembership) {
    if (skuId === 'store-pro') {
      throw new ApiError(400, 'INCLUDE_MEMBERSHIP_UNSUPPORTED', '购买商店会员本身无需重复加购年度会员');
    }
    if (effectiveFulfillmentKind === 'bundle_pro_plus_sku') {
      throw new ApiError(400, 'INCLUDE_MEMBERSHIP_UNSUPPORTED', '该组合商品已包含年度会员，无需重复加购');
    }
  }

  const now = new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();

  const identity = await resolveStoreMemberIdentityForCheckout(env, body, {
    skuId,
    queryPinInput,
    includeMembership,
    strictExplicitMemberProofErrorStatus: 400,
    requireProofWhenIsStorePro: false,
    nowMs,
  });

  // 已是有效会员却传 includeMembership=true：拒绝重复扣费
  if (includeMembership && identity.recognized && identity.membershipId) {
    const existingQuota = await computeMemberQuota(env, identity.membershipId, nowMs);
    throw new ApiError(
      409,
      'ALREADY_ACTIVE_MEMBER',
      '您已是有效商店会员，无需重复开通年度会员',
      undefined,
      {
        alreadyMember: true,
        membershipId: identity.membershipId,
        expiresAt: identity.expiresAt,
        quota: existingQuota,
      }
    );
  }

  const executeOrderCreation = async (): Promise<ManualOrderView> => {
    let quotaBefore: MemberQuotaSummary | null = null;
    let quotaFallbackReason: QuotaFallbackReason = null;
    let memberPricingApplied = false;
    let bundleMembershipIncluded = false;
    let membershipPriceCents = 0;
    let memberProofOrderId: string | null = null;
    let pricingTier: PricingTier = 'non_member';

    if (identity.recognized && identity.membershipId) {
      quotaBefore = await computeMemberQuota(env, identity.membershipId, nowMs);
      if (quotaBefore.eligible) {
        memberPricingApplied = true;
        pricingTier = 'member';
        memberProofOrderId = identity.membershipId;
      } else {
        memberPricingApplied = false;
        pricingTier = 'non_member';
        quotaFallbackReason = quotaFallbackReasonFromQuota(quotaBefore);
        memberProofOrderId = null;
      }
    } else if (includeMembership) {
      membershipPriceCents = await resolveStoreProMembershipPriceCents(env);
      bundleMembershipIncluded = true;
      memberPricingApplied = true;
      pricingTier = 'member';
      effectiveFulfillmentKind = 'bundle_pro_plus_sku';
      storageFulfillmentKind = 'membership_annual';
      bundleTargetSku = skuId;
      skuDisplayName = sanitizeText(`${skuDisplayName} + 商店年度会员`, 120) || skuDisplayName;
    }

    let unitPriceCents: number | null;
    if (explicitDynamic) {
      unitPriceCents = resolveDynamicUnitPriceCents(
        explicitDynamic,
        memberPricingApplied || explicitDynamic.sku_id === 'store-pro'
      );
    } else {
      unitPriceCents = resolveUnitPriceCents(sku as CatalogItem, memberPricingApplied);
    }
    if (unitPriceCents === null || unitPriceCents <= 0) {
      throw new ApiError(500, 'INVALID_CATALOG_PRICE', '商品目录价格配置异常');
    }

    const productSubtotalCents = unitPriceCents * quantity;
    if (!Number.isSafeInteger(productSubtotalCents) || productSubtotalCents <= 0) {
      throw new ApiError(500, 'INVALID_CATALOG_PRICE', '商品目录价格配置异常');
    }

    // 优惠券仅作用于商品部分（防负价，商品实付保底 ≥ 1 分）；加购年卡费用不参与商品券抵扣
    let discountCents = 0;
    let productFinalCents = productSubtotalCents;
    let appliedCouponCode = '';
    if (couponCodeInput) {
      const resolvedCoupon = await resolveCouponForOrder(env, {
        code: couponCodeInput,
        skuId,
        subtotalCents: productSubtotalCents,
        nowMs,
      });
      appliedCouponCode = resolvedCoupon.code;
      discountCents = resolvedCoupon.discountCents;
      productFinalCents = resolvedCoupon.finalCents;
    }
    const subtotalCents = productSubtotalCents + membershipPriceCents;
    const finalCents = productFinalCents + membershipPriceCents;
    if (!Number.isSafeInteger(finalCents) || finalCents <= 0) {
      throw new ApiError(500, 'INVALID_CATALOG_PRICE', '订单金额计算异常');
    }

    if (expectedAmountCents !== null && expectedAmountCents !== finalCents) {
      throw new ApiError(
        409,
        'EXPECTED_AMOUNT_MISMATCH',
        `订单应付金额 ${formatCents(finalCents)} 元与 expectedAmount ${formatCents(expectedAmountCents)} 元不一致`,
        undefined,
        {
          expectedTotalCents: expectedAmountCents,
          actualTotalCents: finalCents,
          finalTotalCents: finalCents,
          amount: formatCents(finalCents),
          pricingTier,
          quotaFallbackReason,
          quota: quotaBefore,
          unitPriceCents,
          subtotalCents,
          membershipPriceCents,
          discountCents,
          bundleMembershipIncluded,
        }
      );
    }

    const orderId = generateStoreOrderId(now);
    const queryToken = randomHex(24);
    const trackingMembershipId = bundleMembershipIncluded ? orderId : identity.membershipId;
    const storedMemberProofOrderId = bundleMembershipIncluded ? orderId : memberProofOrderId;

    let couponRedeemed = false;
    if (appliedCouponCode) {
      const redeemed = await redeemCouponAtomic(env, appliedCouponCode, nowIso);
      if (!redeemed) {
        throw new ApiError(409, 'COUPON_EXHAUSTED', '优惠券使用次数已达上限');
      }
      couponRedeemed = true;
    }

    const insertOrder = dbStmt(
      env,
      `INSERT INTO store_orders
        (order_id, query_token, sku_id, sku_name, quantity, unit_price_cents, amount_cents, currency,
         kind, mode, status, fulfillment_status, fulfillment_kind, member_priced, member_proof_order_id,
         contact, fulfillment_note, request_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'CNY', 'manual', 'manual', 'PENDING', 'UNFULFILLED', ?, ?, ?, ?, ?, ?, ?, ?)`,
      orderId,
      queryToken,
      skuId,
      skuDisplayName,
      quantity,
      unitPriceCents,
      finalCents,
      storageFulfillmentKind,
      memberPricingApplied ? 1 : 0,
      storedMemberProofOrderId,
      contact,
      accountInfo || null,
      requestId,
      nowIso,
      nowIso
    );
    const insertEventStmt = makeEventStmt(env, {
      orderId,
      action: 'create_manual',
      requestId: null,
      note: '',
      actor: 'customer',
      toStatus: 'PENDING',
      toFulfillment: 'UNFULFILLED',
      detail: {
        requestId,
        skuId,
        quantity,
        memberPriced: memberPricingApplied,
        pricingTier,
        quotaFallbackReason,
        bundleMembershipIncluded,
        membershipPriceCents,
        subtotalCents,
        discountCents,
        couponCode: appliedCouponCode,
      },
      createdAt: nowIso,
    });
    const metaStmt = await buildOrderMetaStmt(env, {
      orderId,
      fulfillmentKind: effectiveFulfillmentKind,
      bundleTargetSku,
      subtotalCents,
      discountCents,
      couponCode: appliedCouponCode,
      accountInfo,
      timestamp: nowIso,
    });
    const memberPricingStmt = await buildOrderMemberPricingStmt(env, {
      orderId,
      memberPricingApplied: skuId === 'store-pro' ? false : memberPricingApplied,
      membershipId: trackingMembershipId,
      bundleMembershipIncluded,
      quotaFallbackReason,
      timestamp: nowIso,
    });
    const statements = [insertOrder, insertEventStmt];
    if (metaStmt) statements.push(metaStmt);
    if (memberPricingStmt) statements.push(memberPricingStmt);
    const storeDb = requireStoreDb(env);
    if (orderAccess) statements.push(buildOrderAccessInsertStmt(storeDb, orderId, orderAccess, nowIso));
    if (await hasQuotaReservationTable(env)) {
      statements.push(
        ...buildQuotaReserveStatements(env, orderId, [{ skuId, quantity }], nowIso)
      );
    }

    try {
      await storeDb.batch(statements);
    } catch (error) {
      if (couponRedeemed) {
        await releaseCouponRedemption(env, appliedCouponCode, new Date().toISOString());
      }
      if (isQuotaGuardError(error)) {
        throw new ApiError(409, 'OUT_OF_STOCK', QUOTA_GUARD_MESSAGE);
      }
      if (isUniqueConstraintError(error)) {
        const raced = await dbFirst<StoreOrderRow>(
          env,
          'SELECT * FROM store_orders WHERE request_id = ?',
          requestId
        );
        if (raced) {
          if (raced.kind !== 'manual' || raced.sku_id !== skuId || Number(raced.quantity) !== quantity) {
            throw new ApiError(409, 'REQUEST_ID_CONFLICT', 'requestId 已被其他订单内容占用');
          }
          if (expectedAmountCents !== null && expectedAmountCents !== Number(raced.amount_cents)) {
            throw new ApiError(
              409,
              'EXPECTED_AMOUNT_MISMATCH',
              `订单应付金额 ${formatCents(Number(raced.amount_cents))} 元与 expectedAmount ${formatCents(expectedAmountCents)} 元不一致`,
              undefined,
              {
                expectedTotalCents: expectedAmountCents,
                actualTotalCents: Number(raced.amount_cents),
                finalTotalCents: Number(raced.amount_cents),
                amount: formatCents(Number(raced.amount_cents)),
              }
            );
          }
          const racedPricing = await loadOrderMemberPricingSafe(env, raced.order_id);
          return manualViewFromRow(raced, racedPricing);
        }
      }
      throw error;
    }

    let quotaAfter: MemberQuotaSummary | undefined;
    if (quotaBefore) {
      const limits = { monthlyLimit: quotaBefore.monthlyLimit, annualLimit: quotaBefore.annualLimit };
      quotaAfter = memberPricingApplied
        ? buildQuotaSummary(quotaBefore.monthlyUsed + 1, quotaBefore.annualUsed + 1, limits)
        : quotaBefore;
    } else if (bundleMembershipIncluded) {
      const limits = await getMemberQuotaLimits(env);
      quotaAfter = buildQuotaSummary(1, 1, limits);
    }

    const result: ManualOrderView = {
      orderId,
      queryToken,
      amount: centsToYuan(finalCents),
      amountCents: finalCents,
      status: 'PENDING',
      pricingTier,
      quotaFallbackReason,
      bundleMembershipIncluded,
    };
    if (membershipPriceCents > 0) result.membershipPriceCents = membershipPriceCents;
    if (quotaAfter) result.quota = quotaAfter;
    // 人工接单创建成功后推送飞书（非阻塞；未配置/关闭时仅记 skipped 日志）
    scheduleStoreManualOrderNotify(env, ctx, orderId);
    return result;
  };

  if (identity.recognized && identity.membershipId) {
    return withKeyLock(`member-quota:${identity.membershipId}`, executeOrderCreation);
  }
  return executeOrderCreation();
}

/* -------------------------------------------------------------------------- */
/* 查询 / 会员                                                                 */
/* -------------------------------------------------------------------------- */

function parseOrderIdField(raw: unknown, missingCode = 'MISSING_ORDER_ID'): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new ApiError(400, missingCode, '缺少 orderId');
  }
  const orderId = sanitizeText(raw, 64);
  if (!orderId || !VALID_ORDER_ID.test(orderId)) {
    throw new ApiError(400, 'INVALID_ORDER_ID', 'orderId 格式不合法');
  }
  return orderId;
}

function parseTokenField(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new ApiError(400, 'MISSING_QUERY_TOKEN', '缺少 queryToken');
  }
  const token = raw.trim();
  if (token.length > 128) throw new ApiError(400, 'INVALID_QUERY_TOKEN', 'queryToken 格式不合法');
  return token;
}

function buildLookupView(
  row: StoreOrderRow,
  membership: StoreMembershipRow | null
): StoreLookupView {
  const view: StoreLookupView = {
    orderId: row.order_id,
    skuId: row.sku_id,
    quantity: Number(row.quantity),
    amount: centsToYuan(Number(row.amount_cents)),
    status: row.status,
    fulfillmentStatus: row.fulfillment_status,
  };
  let expiresAt: string | null = null;
  if (membership && (row.status === 'PAID' || row.status === 'REFUNDED')) {
    expiresAt = membership.expires_at;
  }
  if (!expiresAt && row.kind === 'online' && row.status === 'PENDING' && row.expires_at) {
    expiresAt = row.expires_at;
  }
  if (expiresAt) view.expiresAt = expiresAt;
  return view;
}

/** POST /api/store/lookup */
export async function lookupStoreOrder(
  env: Env,
  body: Record<string, unknown>,
  ctx?: WaitUntilLike
): Promise<StoreLookupView> {
  requireStoreDb(env);
  const orderId = parseOrderIdField(body.orderId);
  const queryToken = parseTokenField(body.queryToken);

  let row = await loadOrderRow(env, orderId);
  if (!row) throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
  if (!safeEqual(queryToken, row.query_token)) {
    throw new ApiError(403, 'FORBIDDEN', '查询令牌不正确');
  }
  // 支付成功但尚未完成发码（例如上次发码中途异常）：查询时顺带对账补偿
  if (row.status === 'PAID' && row.fulfillment_status === 'UNFULFILLED') {
    const reconciled = await reconcileStoreOrder(env, orderId, ctx);
    if (reconciled) row = reconciled;
  }
  const membership = await loadMembershipRow(env, orderId);
  return buildLookupView(row, membership);
}

/** POST /api/store/member：支持 {orderId, queryToken} 或 {memberProof} */
export async function getStoreMember(env: Env, body: Record<string, unknown>): Promise<StoreMemberView> {
  requireStoreDb(env);
  if (body.memberProof !== undefined && body.memberProof !== null && body.memberProof !== '') {
    if (typeof body.memberProof !== 'string') {
      throw new ApiError(400, 'INVALID_MEMBER_PROOF', 'memberProof 必须为字符串');
    }
    const resolved = await resolveMemberProof(env, body.memberProof);
    if (!resolved) {
      throw new ApiError(403, 'INVALID_MEMBER_PROOF', '会员凭证无效');
    }
    return toMemberView(resolved.row, resolved.membership, Date.now());
  }
  const orderId = parseOrderIdField(body.orderId);
  const queryToken = parseTokenField(body.queryToken);
  const row = await loadOrderRow(env, orderId);
  if (!row) throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
  if (!safeEqual(queryToken, row.query_token)) {
    throw new ApiError(403, 'FORBIDDEN', '查询令牌不正确');
  }
  const membership = await loadMembershipRow(env, orderId);
  if (row.sku_id !== 'store-pro' && !membership) {
    throw new ApiError(400, 'NOT_MEMBERSHIP_ORDER', '该订单不是年卡会员订单');
  }
  return toMemberView(row, membership, Date.now());
}

/* -------------------------------------------------------------------------- */
/* 无状态查单：邮箱/QQ + 自设查单密码（POST /api/store/account/lookup）           */
/* -------------------------------------------------------------------------- */

interface AccessJoinOrderRow extends StoreOrderRow {
  a_buyer_contact_raw: string;
  a_pin_salt: string;
  a_pin_hash: string;
}

/**
 * 凭「邮箱或 QQ 号 + 4–6 位查单密码」找回名下订单、卡密与会员权益。
 * 安全：未命中与密码错误返回同一 404，按哈希 IP 与哈希联系人双维度限流（各 5 次 / 15 分钟）；
 * 卡密/交付码仅在 status=PAID 且 fulfillmentStatus!='REVOKED' 时返回；会员凭证仅内存返回不落库。
 */
export async function lookupAccountOrders(
  env: Env,
  body: Record<string, unknown>,
  clientIp: string,
  ctx?: WaitUntilLike
): Promise<Record<string, unknown>> {
  await requireOrderAccessSchema(env);
  const contact = requireBuyerContact(body.contact);
  const queryPin = requireQueryPin(extractQueryPinInput(body));

  const failKeys = await buildLookupFailKeys(String(clientIp || 'unknown'), contact.normalized);
  if (await isLookupRateLimited(env, failKeys)) {
    throw new ApiError(429, 'TOO_MANY_ATTEMPTS', '查询尝试次数过多，请 15 分钟后再试', {
      'Retry-After': '900',
    });
  }

  const db = requireStoreDb(env);
  const accessV2Ready = await isOrderAccessV2ColumnsReady(env);
  const result = await db
    .prepare(
      accessV2Ready
        ? `SELECT a.buyer_contact_raw AS a_buyer_contact_raw,
                  a.pin_salt AS a_pin_salt,
                  a.pin_hash AS a_pin_hash,
                  a.user_id AS a_user_id,
                  o.*
           FROM store_order_access a
           JOIN store_orders o ON o.order_id = a.order_id
           WHERE a.buyer_contact_norm = ?
           ORDER BY o.created_at DESC, o.order_id DESC
           LIMIT 50`
        : `SELECT a.buyer_contact_raw AS a_buyer_contact_raw,
                  a.pin_salt AS a_pin_salt,
                  a.pin_hash AS a_pin_hash,
                  o.*
           FROM store_order_access a
           JOIN store_orders o ON o.order_id = a.order_id
           WHERE a.buyer_contact_norm = ?
           ORDER BY o.created_at DESC, o.order_id DESC
           LIMIT 50`
    )
    .bind(contact.normalized)
    .all<AccessJoinOrderRow & { a_user_id?: string | null }>();
  const rows = Array.isArray(result?.results) ? result.results : [];

  const matchedRows: AccessJoinOrderRow[] = [];
  for (const row of rows) {
    const matched = await verifyQueryPin(
      queryPin,
      String(row.a_pin_salt ?? ''),
      String(row.a_pin_hash ?? '')
    );
    if (matched) matchedRows.push(row);
  }

  if (matchedRows.length === 0) {
    // 未命中与密码错误统一拒绝，同时做等时假校验，避免枚举联系人或时序差异
    await verifyQueryPin(queryPin, '00'.repeat(16), '00'.repeat(32));
    await recordLookupFailure(env, failKeys);
    throw new ApiError(
      404,
      'ACCOUNT_ORDERS_NOT_FOUND',
      '未查到匹配的订单，请核对邮箱/QQ 号与查单密码，或联系客服人工核查。'
    );
  }

  await clearLookupFailures(env, failKeys);

  // 已支付但尚未履约完成的订单幂等对账补偿（补发卡密 / 开通会员）
  const currentRows: StoreOrderRow[] = [];
  for (const row of matchedRows) {
    if (row.status === 'PAID' && row.fulfillment_status === 'UNFULFILLED') {
      try {
        const reconciled = await reconcileStoreOrder(env, row.order_id, ctx);
        if (reconciled) {
          currentRows.push(reconciled);
          continue;
        }
      } catch (error) {
        console.error('查单补偿发码失败:', error instanceof Error ? error.message : error);
        try {
          const fresh = await loadOrderRow(env, row.order_id);
          if (fresh) {
            currentRows.push(fresh);
            continue;
          }
        } catch {
          // 回退保留原行
        }
      }
    }
    currentRows.push(row);
  }

  const metaByOrder = await loadOrderMetasSafe(
    env,
    currentRows.map((row) => row.order_id)
  );
  const itemsByOrder = await loadOrderItemsMapSafe(
    env,
    currentRows.map((row) => row.order_id)
  );
  const userIdByOrder = new Map<string, string | null>();
  for (const row of matchedRows) {
    const uid = (row as AccessJoinOrderRow & { a_user_id?: string | null }).a_user_id;
    if (uid) userIdByOrder.set(String(row.order_id), String(uid));
  }
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  let membership: Record<string, unknown> = { active: false, expiresAt: null };
  if (currentRows.length > 0) {
    const orderIds = currentRows.map((row) => row.order_id);
    const placeholders = orderIds.map(() => '?').join(',');
    const membershipRows = await dbAll<{ order_id: string; expires_at: string; query_token: string }>(
      env,
      `SELECT m.order_id AS order_id, m.expires_at AS expires_at, o.query_token AS query_token
       FROM store_memberships m
       JOIN store_orders o ON o.order_id = m.order_id
       WHERE m.order_id IN (${placeholders})
         AND o.status = 'PAID'
         AND m.active = 1
         AND m.revoked_at IS NULL
         AND m.expires_at > ?
       ORDER BY m.expires_at DESC, m.order_id DESC
       LIMIT 1`,
      ...orderIds,
      nowIso
    );
    const activeMembership = membershipRows[0];
    if (activeMembership) {
      const quota = await computeMemberQuota(env, activeMembership.order_id, nowMs);
      membership = {
        active: true,
        expiresAt: activeMembership.expires_at,
        memberOrderId: activeMembership.order_id,
        memberProof: buildMemberProof(activeMembership.order_id, activeMembership.query_token),
        quota,
      };
    }
  }

  const orders = currentRows.map((row) => {
    const meta = metaByOrder.get(row.order_id) ?? null;
    const amountCents = Number(row.amount_cents);
    const subtotalCents = meta ? Number(meta.subtotalCents) : amountCents;
    const discountCents = meta ? Number(meta.discountCents) : 0;
    const view: Record<string, unknown> = {
      orderId: row.order_id,
      skuId: row.sku_id,
      skuName: row.sku_name,
      quantity: Number(row.quantity),
      amount: centsToYuan(amountCents),
      subtotal: centsToYuan(subtotalCents),
      discount: centsToYuan(discountCents),
      couponCode: (meta && meta.couponCode) || '',
      status: row.status,
      fulfillmentStatus: row.fulfillment_status,
      fulfillmentKind: effectiveFulfillmentKindOf(row, meta),
      accountInfo: (meta && meta.accountInfo) || row.fulfillment_note || '',
      createdAt: row.created_at,
      paidAt: row.paid_at || '',
      deliveredAt: row.delivered_at || '',
      expiresAt: row.expires_at || '',
    };
    if (row.status === 'PAID' && row.fulfillment_status !== 'REVOKED') {
      view.voucherCode = row.voucher_code || '';
      view.deliveryCode = row.delivery_code || '';
    }
    const revealCodes = row.status === 'PAID' && row.fulfillment_status !== 'REVOKED';
    const lineRows = itemsByOrder.get(row.order_id) ?? [];
    view.items =
      lineRows.length > 0
        ? lineRows.map((item) => toPublicOrderItemView(item, { includeCodes: revealCodes }))
        : [
            synthesizeOrderItemFromRow(
              {
                sku_id: row.sku_id,
                sku_name: row.sku_name,
                quantity: Number(row.quantity),
                unit_price_cents: Number(row.unit_price_cents),
                amount_cents: amountCents,
                fulfillment_status: row.fulfillment_status,
                fulfillment_kind: effectiveFulfillmentKindOf(row, meta),
                delivery_code: row.delivery_code,
                voucher_code: row.voucher_code,
                delivered_at: row.delivered_at,
              },
              { includeCodes: revealCodes }
            ),
          ];
    view.itemCount = lineRows.length > 0 ? lineRows.length : 1;
    view.userIdBound = userIdByOrder.has(row.order_id);
    return view;
  });

  return {
    ok: true,
    contact: matchedRows[0]?.a_buyer_contact_raw || contact.raw,
    membership,
    orders,
    userIdBound: currentRows.some((row) => userIdByOrder.has(row.order_id)),
  };
}

/* -------------------------------------------------------------------------- */
/* 免登录结账静默会员核验与实时试算（POST /api/store/checkout/member-check）      */
/* -------------------------------------------------------------------------- */

/**
 * 结账弹窗静默核验会员身份、实时月/年额度与试算价：
 * - 新客（contact 未在 store_order_access 建档）：不触发错密计数，安全返回 recognized=false, isMember=false；
 * - 已有查单凭据但密码不匹配：走与查单同级的 IP+联系人双维 5 次 / 15 分钟锁定，返回统一 401（绝不泄露是否为会员）；
 * - 验证通过且有效会员：返回 membershipStatus='active'、expiresAt、实时 quota 与价格试算；超限时返回 non_member 试算与 quotaFallbackReason。
 */
export async function checkoutMemberCheck(
  env: Env,
  body: Record<string, unknown>,
  clientIp: string
): Promise<Record<string, unknown>> {
  await requireOrderAccessSchema(env);
  const contact = requireBuyerContact(body.contact);
  const queryPin = requireQueryPin(extractQueryPinInput(body));
  const includeMembership = parseIncludeMembershipFlag(body.includeMembership);

  let skuId = '';
  if (body.skuId !== undefined && body.skuId !== null && body.skuId !== '') {
    if (typeof body.skuId !== 'string') {
      throw new ApiError(400, 'INVALID_SKU', 'skuId 必须为字符串');
    }
    skuId = sanitizeText(body.skuId, 64);
    if (!skuId || !VALID_SKU_ID.test(skuId)) {
      throw new ApiError(400, 'INVALID_SKU', 'skuId 格式不合法');
    }
  }

  let quantity = 1;
  if (body.quantity !== undefined && body.quantity !== null) {
    if (
      typeof body.quantity !== 'number' ||
      !Number.isInteger(body.quantity) ||
      body.quantity < 1 ||
      body.quantity > MAX_QUANTITY
    ) {
      throw new ApiError(400, 'INVALID_QUANTITY', `quantity 必须为 1–${MAX_QUANTITY} 的整数`);
    }
    quantity = body.quantity;
  }

  let couponCodeInput = '';
  if (body.couponCode !== undefined && body.couponCode !== null && body.couponCode !== '') {
    if (typeof body.couponCode !== 'string') {
      throw new ApiError(400, 'INVALID_COUPON_CODE', 'couponCode 必须为字符串');
    }
    couponCodeInput = normalizeCouponCode(body.couponCode);
  }

  const failKeys = await buildLookupFailKeys(String(clientIp || 'unknown'), contact.normalized);
  if (await isLookupRateLimited(env, failKeys)) {
    throw new ApiError(429, 'TOO_MANY_ATTEMPTS', '验证尝试次数过多，请 15 分钟后再试', {
      'Retry-After': '900',
    });
  }

  const db = requireStoreDb(env);
  const result = await db
    .prepare(
      `SELECT a.order_id AS order_id,
              a.pin_salt AS pin_salt,
              a.pin_hash AS pin_hash
       FROM store_order_access a
       JOIN store_orders o ON o.order_id = a.order_id
       WHERE a.buyer_contact_norm = ?
       ORDER BY o.created_at DESC, o.order_id DESC
       LIMIT 50`
    )
    .bind(contact.normalized)
    .all<{ order_id: string; pin_salt: string; pin_hash: string }>();
  const rows = Array.isArray(result?.results) ? result.results : [];

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  let recognized = false;
  let isMember = false;
  let membershipStatus: 'active' | 'revoked' | 'expired' | 'none' = 'none';
  let membershipId: string | null = null;
  let expiresAt: string | null = null;
  let quota: MemberQuotaSummary | null = null;
  let quotaEligible = false;
  let quotaFallbackReason: QuotaFallbackReason = null;

  if (rows.length === 0) {
    // 尚未建档的新客：等时假校验，不触发错密计数
    await verifyQueryPin(queryPin, '00'.repeat(16), '00'.repeat(32));
  } else {
    const matchedOrderIds: string[] = [];
    for (const row of rows) {
      const ok = await verifyQueryPin(queryPin, String(row.pin_salt ?? ''), String(row.pin_hash ?? ''));
      if (ok) matchedOrderIds.push(String(row.order_id));
    }
    if (matchedOrderIds.length === 0) {
      // 密码错误：无论该联系人是否为会员均返回同一错误并计入双维限流，绝不泄露会员状态
      await recordLookupFailure(env, failKeys);
      throw new ApiError(
        401,
        'QUERY_PASSWORD_MISMATCH',
        '查单密码不正确，请核对邮箱/QQ 号与查单密码，或联系客服人工重置。'
      );
    }

    await clearLookupFailures(env, failKeys);
    recognized = true;

    const placeholders = matchedOrderIds.map(() => '?').join(',');
    const activeRows = await dbAll<{ order_id: string; expires_at: string }>(
      env,
      `SELECT m.order_id AS order_id, m.expires_at AS expires_at
       FROM store_memberships m
       JOIN store_orders o ON o.order_id = m.order_id
       WHERE m.order_id IN (${placeholders})
         AND o.status = 'PAID'
         AND m.active = 1
         AND m.revoked_at IS NULL
         AND m.expires_at > ?
       ORDER BY m.expires_at DESC, m.order_id DESC
       LIMIT 1`,
      ...matchedOrderIds,
      nowIso
    );
    const activeRow = activeRows[0];
    if (activeRow) {
      isMember = true;
      membershipStatus = 'active';
      membershipId = String(activeRow.order_id);
      expiresAt = String(activeRow.expires_at);
      quota = await computeMemberQuota(env, membershipId, nowMs);
      quotaEligible = quota.eligible;
      quotaFallbackReason = quotaFallbackReasonFromQuota(quota);
    } else {
      const latestRows = await dbAll<{
        order_id: string;
        active: number;
        expires_at: string;
        revoked_at: string | null;
        order_status: string;
      }>(
        env,
        `SELECT m.order_id AS order_id,
                m.active AS active,
                m.expires_at AS expires_at,
                m.revoked_at AS revoked_at,
                o.status AS order_status
         FROM store_memberships m
         JOIN store_orders o ON o.order_id = m.order_id
         WHERE m.order_id IN (${placeholders})
         ORDER BY m.expires_at DESC, m.order_id DESC
         LIMIT 1`,
        ...matchedOrderIds
      );
      const latest = latestRows[0];
      if (latest) {
        expiresAt = String(latest.expires_at);
        const isRevoked =
          Number(latest.active) !== 1 || Boolean(latest.revoked_at) || latest.order_status !== 'PAID';
        membershipStatus = isRevoked ? 'revoked' : 'expired';
      }
    }
  }

  const alreadyMember = isMember;
  let bundleMembershipIncluded = false;
  let includeMembershipIgnored = false;
  let membershipPriceCents = 0;
  let pricingTier: PricingTier = isMember && quotaEligible ? 'member' : 'non_member';

  if (includeMembership) {
    if (isMember) {
      includeMembershipIgnored = true;
    } else if (!skuId || skuId !== 'store-pro') {
      // 未传 skuId 时也允许预览年度会员加购价；传入 skuId 后再校验商品是否支持加购
      if (!skuId) {
        membershipPriceCents = await resolveStoreProMembershipPriceCents(env);
        bundleMembershipIncluded = true;
        pricingTier = 'member';
      }
    }
  }

  const response: Record<string, unknown> = {
    ok: true,
    recognized,
    isMember,
    membershipStatus,
    membershipId,
    expiresAt,
    quotaEligible,
    quota,
    quotaFallbackReason,
    pricingTier,
    bundleMembershipIncluded,
    alreadyMember,
    includeMembershipIgnored,
  };
  if (membershipPriceCents > 0) {
    response.membershipPriceCents = membershipPriceCents;
  }

  if (skuId) {
    const dynamic = await findDynamicProduct(env, skuId);
    let regularPriceCents: number | null = null;
    let memberPriceCents: number | null = null;
    let productActive = false;
    let checkoutMode = 'manual';
    let fulfillmentKind = 'voucher_topup';

    if (dynamic) {
      productActive = dynamic.active === 1;
      checkoutMode = dynamic.checkout_mode;
      fulfillmentKind = dynamic.fulfillment_kind;
      regularPriceCents = Number(dynamic.price_cents);
      memberPriceCents =
        Number(dynamic.member_price_cents) > 0 ? Number(dynamic.member_price_cents) : regularPriceCents;
    } else {
      const catalog = await getEffectiveCatalog(getKv(env));
      const legacy = catalog.find((item) => item.skuId === skuId) ?? null;
      if (!legacy) {
        throw new ApiError(404, 'SKU_NOT_FOUND', '商品不存在或已下架');
      }
      if (legacy.bizType !== 'store') {
        throw new ApiError(400, 'STORE_SKU_REQUIRED', '仅支持商店商品试算');
      }
      productActive = Boolean(legacy.active);
      fulfillmentKind = resolveFulfillmentKind(skuId);
      regularPriceCents = parseAmountToCents(legacy.referencePrice);
      memberPriceCents = parseAmountToCents(legacy.memberPrice);
    }

    if (!productActive) {
      throw new ApiError(400, 'SKU_INACTIVE', '商品已下架，暂不可购买');
    }
    if (
      regularPriceCents === null ||
      regularPriceCents <= 0 ||
      memberPriceCents === null ||
      memberPriceCents <= 0
    ) {
      throw new ApiError(500, 'INVALID_CATALOG_PRICE', '商品目录价格配置异常');
    }

    if (includeMembership && !isMember) {
      const canBundle =
        skuId !== 'store-pro' &&
        checkoutMode !== 'inquiry' &&
        !isQuoteOnlySku(skuId) &&
        fulfillmentKind !== 'bundle_pro_plus_sku';
      if (canBundle) {
        membershipPriceCents = await resolveStoreProMembershipPriceCents(env);
        bundleMembershipIncluded = true;
        pricingTier = 'member';
      } else {
        bundleMembershipIncluded = false;
        membershipPriceCents = 0;
      }
    }

    const useMemberUnitPrice =
      skuId === 'store-pro' || pricingTier === 'member' || bundleMembershipIncluded;
    const unitPriceCents = useMemberUnitPrice ? memberPriceCents : regularPriceCents;
    const productSubtotalCents = unitPriceCents * quantity;

    let discountCents = 0;
    let couponApplied = false;
    let couponError: string | null = null;
    let appliedCouponCode = '';
    if (couponCodeInput) {
      const coupon = await fetchCouponRow(env, couponCodeInput);
      if (!coupon) {
        couponError = '优惠券不存在';
      } else {
        const evalRes = evaluateCoupon(coupon, productSubtotalCents, skuId, nowMs);
        if (!evalRes.valid) {
          couponError = evalRes.reason || '优惠券不可用';
        } else {
          discountCents = evalRes.discountCents ?? 0;
          couponApplied = true;
          appliedCouponCode = coupon.code;
        }
      }
    }

    const subtotalCents = productSubtotalCents + membershipPriceCents;
    const finalTotalCents = productSubtotalCents - discountCents + membershipPriceCents;
    const memberSavingsCents =
      useMemberUnitPrice && skuId !== 'store-pro'
        ? Math.max(0, (regularPriceCents - memberPriceCents) * quantity)
        : 0;
    const savingsCents = memberSavingsCents + discountCents;

    const pricing: Record<string, unknown> = {
      skuId,
      quantity,
      pricingTier,
      unitPriceCents,
      memberPriceCents,
      regularPriceCents,
      productSubtotalCents,
      membershipPriceCents,
      subtotalCents,
      discountCents,
      finalTotalCents,
      memberSavingsCents,
      savingsCents,
      unitPrice: centsToYuan(unitPriceCents),
      finalTotal: centsToYuan(finalTotalCents),
      bundleMembershipIncluded,
      couponCode: appliedCouponCode || couponCodeInput,
      couponApplied,
      couponError,
    };

    response.pricingTier = pricingTier;
    response.bundleMembershipIncluded = bundleMembershipIncluded;
    response.unitPriceCents = unitPriceCents;
    response.memberPriceCents = memberPriceCents;
    response.regularPriceCents = regularPriceCents;
    response.productSubtotalCents = productSubtotalCents;
    response.membershipPriceCents = membershipPriceCents;
    response.subtotalCents = subtotalCents;
    response.discountCents = discountCents;
    response.finalTotalCents = finalTotalCents;
    response.memberSavingsCents = memberSavingsCents;
    response.savingsCents = savingsCents;
    response.couponCode = appliedCouponCode || couponCodeInput;
    response.couponApplied = couponApplied;
    response.couponError = couponError;
    response.pricing = pricing;
  }

  if (Array.isArray(body.items) && body.items.length > 0) {
    const itemsInput = parseQuoteItems(body.items);
    const quote = await quoteStoreCheckout(
      env,
      {
        items: itemsInput,
        couponCode: couponCodeInput || undefined,
        includeMembership,
        nowMs,
        strictCoupon: false,
      },
      {
        userId: null,
        memberActive: isMember && quotaEligible,
        membershipId,
        membershipExpiresAt: expiresAt,
        source: recognized ? 'member_contact' : 'none',
        quota: quota ?? undefined,
      }
    );
    response.quote = toPublicQuote(quote);
    response.items = quote.items.map((line) => ({
      skuId: line.skuId,
      spuId: line.spuId,
      name: line.name,
      specLabel: line.specLabel,
      quantity: line.quantity,
      unitPriceCents: line.unitPriceCents,
      originalUnitPriceCents: line.originalUnitPriceCents,
      memberPriced: line.memberPriced,
      lineSubtotalCents: line.lineSubtotalCents,
      lineDiscountCents: line.lineDiscountCents,
      lineAmountCents: line.lineAmountCents,
      available: line.available,
      reason: line.reason,
      purchaseMode: line.purchaseMode,
      deliveryLabel: line.deliveryLabel,
    }));
    response.memberOnlyBlocked = quote.items.some((line) => line.reason === 'MEMBER_ONLY');
    response.totalCents = quote.totalCents;
    response.pricingTier = quote.pricingTier;
    response.bundleMembershipIncluded = quote.bundleMembershipIncluded;
  }

  return response;
}

/* -------------------------------------------------------------------------- */
/* 在线订单登记 / 支付确认 / 发码                                              */
/* -------------------------------------------------------------------------- */

export async function storeOrderExists(env: Env, orderId: string): Promise<boolean> {
  if (!isStoreDbEnabled(env) || !VALID_ORDER_ID.test(orderId)) return false;
  const row = await dbFirst<{ order_id: string }>(
    env,
    'SELECT order_id FROM store_orders WHERE order_id = ?',
    orderId
  );
  return Boolean(row);
}

/** 在线下单后登记到 D1（kind=online，PENDING/UNFULFILLED） */
export async function registerOnlineStoreOrder(
  env: Env,
  order: OrderRecord,
  options: {
    memberProofOrderId?: string | null;
    memberPricingApplied?: boolean;
    membershipId?: string | null;
    bundleMembershipIncluded?: boolean;
    quotaFallbackReason?: QuotaFallbackReason;
    fulfillmentKind?: string;
    bundleTargetSku?: string;
    subtotalCents?: number;
    discountCents?: number;
    couponCode?: string;
    accountInfo?: string;
    orderAccess?: OrderAccessWrite | null;
    items?: OrderItemInput[];
    userId?: string | null;
    checkoutSource?: string;
  } = {}
): Promise<void> {
  const db = requireStoreDb(env);
  const effectiveKind = options.fulfillmentKind || resolveFulfillmentKind(order.skuId);
  const fulfillmentKind = legacyKindForStorage(effectiveKind, order.skuId);
  const subtotalCents =
    typeof options.subtotalCents === 'number' && Number.isSafeInteger(options.subtotalCents)
      ? options.subtotalCents
      : order.amountCents;
  const discountCents =
    typeof options.discountCents === 'number' && Number.isSafeInteger(options.discountCents)
      ? options.discountCents
      : 0;
  const couponCode = normalizeCouponCode(options.couponCode || '');
  const accountInfo = sanitizeText(options.accountInfo || '', 200);
  const bundleMembershipIncluded = options.bundleMembershipIncluded === true;
  const memberPricingApplied =
    options.memberPricingApplied !== undefined
      ? options.memberPricingApplied
      : order.skuId !== 'store-pro' && order.isStorePro === true;
  const trackingMembershipId =
    options.membershipId !== undefined
      ? options.membershipId
      : bundleMembershipIncluded
        ? order.orderNo
        : options.memberProofOrderId ?? null;
  const quotaFallbackReason = options.quotaFallbackReason ?? null;

  const headerV2Ready = await isOrderHeaderV2ColumnsReady(env);
  const itemsSchemaReady = await isOrderItemsSchemaReady(env);
  const orderItems: OrderItemInput[] =
    options.items && options.items.length > 0
      ? options.items
      : [
          {
            skuId: order.skuId,
            spuId: order.skuId,
            skuName: order.skuName || order.skuTitle || order.skuId,
            specLabel: '',
            quantity: order.quantity,
            unitPriceCents: order.unitPriceCents,
            originalUnitPriceCents: order.unitPriceCents,
            memberPriced: order.isStorePro === true,
            lineSubtotalCents: subtotalCents,
            lineDiscountCents: discountCents,
            lineAmountCents: order.amountCents,
            fulfillmentKind: effectiveKind,
          },
        ];
  const itemCount = orderItems.length;
  const checkoutSource = options.checkoutSource || (itemCount > 1 ? 'cart' : 'single');
  const insertOrder = headerV2Ready
    ? dbStmt(
        env,
        `INSERT INTO store_orders
          (order_id, query_token, sku_id, sku_name, quantity, unit_price_cents, amount_cents, currency,
           kind, mode, status, fulfillment_status, fulfillment_kind, member_priced, member_proof_order_id,
           contact, fulfillment_note, request_id, created_at, updated_at, expires_at, item_count, checkout_source)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'CNY', 'online', ?, 'PENDING', 'UNFULFILLED', ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
        order.orderNo,
        order.queryToken,
        order.skuId,
        order.skuName || order.skuTitle || order.skuId,
        order.quantity,
        order.unitPriceCents,
        order.amountCents,
        order.mode,
        fulfillmentKind,
        order.isStorePro === true ? 1 : 0,
        options.memberProofOrderId ?? (bundleMembershipIncluded ? order.orderNo : null),
        order.contact || '',
        accountInfo || null,
        order.createdAt,
        order.createdAt,
        order.expiresAt,
        itemCount,
        checkoutSource
      )
    : dbStmt(
        env,
        `INSERT INTO store_orders
          (order_id, query_token, sku_id, sku_name, quantity, unit_price_cents, amount_cents, currency,
           kind, mode, status, fulfillment_status, fulfillment_kind, member_priced, member_proof_order_id,
           contact, fulfillment_note, request_id, created_at, updated_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'CNY', 'online', ?, 'PENDING', 'UNFULFILLED', ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
        order.orderNo,
        order.queryToken,
        order.skuId,
        order.skuName || order.skuTitle || order.skuId,
        order.quantity,
        order.unitPriceCents,
        order.amountCents,
        order.mode,
        fulfillmentKind,
        order.isStorePro === true ? 1 : 0,
        options.memberProofOrderId ?? (bundleMembershipIncluded ? order.orderNo : null),
        order.contact || '',
        accountInfo || null,
        order.createdAt,
        order.createdAt,
        order.expiresAt
      );
  const insertEventStmt = makeEventStmt(env, {
    orderId: order.orderNo,
    action: 'create_online',
    note: `在线支付下单（${order.mode}）`,
    actor: 'system',
    toStatus: 'PENDING',
    toFulfillment: 'UNFULFILLED',
    detail: {
      mode: order.mode,
      amountCents: order.amountCents,
      memberPriced: order.isStorePro === true,
      memberPricingApplied,
      bundleMembershipIncluded,
      quotaFallbackReason,
      subtotalCents,
      discountCents,
      couponCode,
    },
    createdAt: order.createdAt,
  });
  const metaStmt = await buildOrderMetaStmt(env, {
    orderId: order.orderNo,
    fulfillmentKind: effectiveKind,
    bundleTargetSku: options.bundleTargetSku || '',
    subtotalCents,
    discountCents,
    couponCode,
    accountInfo,
    timestamp: order.createdAt,
  });
  const memberPricingStmt = await buildOrderMemberPricingStmt(env, {
    orderId: order.orderNo,
    memberPricingApplied: order.skuId === 'store-pro' ? false : memberPricingApplied,
    membershipId: trackingMembershipId,
    bundleMembershipIncluded,
    quotaFallbackReason,
    timestamp: order.createdAt,
  });
  const statements: D1PreparedStatement[] = [insertOrder, insertEventStmt];
  if (metaStmt) statements.push(metaStmt);
  if (memberPricingStmt) statements.push(memberPricingStmt);
  if (options.orderAccess) {
    statements.push(buildOrderAccessInsertStmt(db, order.orderNo, options.orderAccess, order.createdAt));
  }
  if (itemsSchemaReady) {
    orderItems.forEach((item, index) => {
      statements.push(buildOrderItemInsertStmt(env, order.orderNo, index + 1, item, order.createdAt));
    });
  }
  if (await hasQuotaReservationTable(env)) {
    statements.push(
      ...buildQuotaReserveStatements(
        env,
        order.orderNo,
        orderItems.map((item) => ({ skuId: item.skuId, quantity: item.quantity })),
        order.createdAt
      )
    );
  }
  try {
    await db.batch(statements);
  } catch (error) {
    if (isQuotaGuardError(error)) {
      throw new ApiError(409, 'OUT_OF_STOCK', QUOTA_GUARD_MESSAGE);
    }
    throw error;
  }
}

interface PaidFulfillmentResult {
  row: StoreOrderRow;
}

async function revokeMembershipLocked(
  env: Env,
  orderId: string,
  reason: string,
  nowIso: string
): Promise<boolean> {
  const existing = await loadMembershipRow(env, orderId);
  if (!existing) return false;
  if (existing.revoked_at) {
    if (Number(existing.active) !== 0) {
      await dbRun(
        env,
        'UPDATE store_memberships SET active = 0, updated_at = ? WHERE order_id = ?',
        nowIso,
        orderId
      );
    }
    return false;
  }
  const result = await dbRun(
    env,
    `UPDATE store_memberships
     SET active = 0, revoked_at = ?, revoke_reason = ?, updated_at = ?
     WHERE order_id = ? AND revoked_at IS NULL`,
    nowIso,
    reason,
    nowIso,
    orderId
  );
  if (changesOf(result) === 1) {
    await insertEvent(env, {
      orderId,
      action: 'revoke_membership',
      note: reason,
      actor: 'system',
      detail: { revokedAt: nowIso },
      createdAt: nowIso,
    });
    return true;
  }
  return false;
}

async function grantMembershipLocked(
  env: Env,
  row: StoreOrderRow,
  nowIso: string,
  options: {
    targetFulfillment?: 'COMPLETED' | 'PENDING_FULFILLMENT';
    bundle?: boolean;
    bundleTargetSku?: string;
  } = {}
): Promise<StoreOrderRow> {
  const targetFulfillment = options.targetFulfillment || 'COMPLETED';
  const isBundle = targetFulfillment === 'PENDING_FULFILLMENT';
  const bundleTargetSku = sanitizeText(options.bundleTargetSku || '', 64);
  let startsAt = row.paid_at || nowIso;
  // 已登录会员续费 store-pro：从当前有效到期日顺延
  try {
    if (row.sku_id === 'store-pro' && (await isOrderAccessV2ColumnsReady(env))) {
      const access = await dbFirst<{ user_id: string | null }>(
        env,
        'SELECT user_id FROM store_order_access WHERE order_id = ?',
        row.order_id
      );
      if (access && access.user_id) {
        const existing = await dbFirst<{ expires_at: string }>(
          env,
          `SELECT m.expires_at AS expires_at
           FROM store_memberships m
           JOIN store_orders o ON o.order_id = m.order_id
           JOIN store_order_access a ON a.order_id = m.order_id
           WHERE a.user_id = ? AND m.order_id <> ? AND o.status = 'PAID'
             AND m.active = 1 AND m.revoked_at IS NULL AND m.expires_at > ?
           ORDER BY m.expires_at DESC LIMIT 1`,
          access.user_id,
          row.order_id,
          nowIso
        );
        if (existing && existing.expires_at > startsAt) startsAt = existing.expires_at;
      }
    }
  } catch {
    // 续期查询失败时保持默认起点
  }
  const expiresAt = addDaysIso(startsAt, getMemberDurationDays(env));
  const voucherCode = row.voucher_code || `SPRO-${row.order_id}`;

  await dbRun(
    env,
    `INSERT OR IGNORE INTO store_memberships
      (order_id, sku_id, active, starts_at, expires_at, created_at, updated_at)
     VALUES (?, ?, 1, ?, ?, ?, ?)`,
    row.order_id,
    'store-pro',
    startsAt,
    expiresAt,
    nowIso,
    nowIso
  );
  const result = await dbRun(
    env,
    `UPDATE store_orders
     SET fulfillment_status = ?,
         voucher_code = COALESCE(voucher_code, ?),
         delivered_at = CASE WHEN ? = 'COMPLETED' THEN COALESCE(delivered_at, ?) ELSE delivered_at END,
         updated_at = ?
     WHERE order_id = ? AND status = 'PAID'
       AND fulfillment_status IN ('UNFULFILLED', 'WAIT_RESTOCK')`,
    targetFulfillment,
    voucherCode,
    targetFulfillment,
    nowIso,
    nowIso,
    row.order_id
  );
  if (changesOf(result) === 1) {
    const note = isBundle
      ? `组合包已开通会员权益（到期 ${expiresAt}），附带商品${bundleTargetSku ? ` ${bundleTargetSku} ` : ''}待履约交付`
      : `年卡权益已生效，到期时间 ${expiresAt}`;
    const detail: Record<string, unknown> = { startsAt, expiresAt };
    if (isBundle) {
      detail.bundle = true;
      detail.bundleTargetSku = bundleTargetSku;
      detail.targetFulfillment = targetFulfillment;
    }
    await insertEvent(env, {
      orderId: row.order_id,
      action: 'membership_granted',
      note,
      actor: 'system',
      fromFulfillment: row.fulfillment_status,
      toFulfillment: targetFulfillment,
      detail,
      createdAt: nowIso,
    });
  }
  const fresh = await loadOrderRow(env, row.order_id);
  return fresh ?? row;
}

async function releaseAllocationToken(env: Env, token: string, orderId: string): Promise<void> {
  const order = await loadOrderRow(env, orderId);
  if (!order) return;
  if (order.voucher_code || order.delivery_code) return;
  if (order.fulfillment_status !== 'UNFULFILLED' && order.fulfillment_status !== 'WAIT_RESTOCK') return;
  await dbRun(
    env,
    `UPDATE store_stock_codes
     SET status = 'AVAILABLE', order_id = NULL, allocation_id = NULL, purpose = NULL, allocated_at = NULL
     WHERE allocation_id = ? AND order_id = ? AND status = 'ALLOCATED'`,
    token,
    orderId
  );
}

/** 低库存预警阈值：动态商品取 store_products.stock_threshold，否则回退 RESTOCK_THRESHOLD / 5 */
async function resolveStockThreshold(env: Env, skuId: string): Promise<number> {
  try {
    const row = await dbFirst<{ stock_threshold?: number | null }>(
      env,
      'SELECT stock_threshold FROM store_products WHERE sku_id = ? LIMIT 1',
      skuId
    );
    if (row && row.stock_threshold !== null && row.stock_threshold !== undefined) {
      const n = Number(row.stock_threshold);
      if (Number.isFinite(n) && n >= 0) return Math.trunc(n);
    }
  } catch {
    // store_products 表可能尚未迁移：回退环境阈值
  }
  const parsed = Number.parseInt(String(env.RESTOCK_THRESHOLD ?? ''), 10);
  if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 100000) return parsed;
  return 5;
}

async function markWaitRestockLocked(
  env: Env,
  row: StoreOrderRow,
  actor: string,
  nowIso: string,
  available: number,
  ctx?: WaitUntilLike
): Promise<StoreOrderRow> {
  const result = await dbRun(
    env,
    `UPDATE store_orders
     SET fulfillment_status = 'WAIT_RESTOCK', updated_at = ?
     WHERE order_id = ? AND status = 'PAID'
       AND fulfillment_status IN ('UNFULFILLED', 'WAIT_RESTOCK')`,
    nowIso,
    row.order_id
  );
  if (changesOf(result) === 1 && row.fulfillment_status !== 'WAIT_RESTOCK') {
    await insertEvent(env, {
      orderId: row.order_id,
      action: 'wait_restock',
      note: `库存不足：需要 ${row.quantity} 条，当前可用 ${available} 条，已转待补发`,
      actor,
      fromFulfillment: row.fulfillment_status,
      toFulfillment: 'WAIT_RESTOCK',
      detail: { required: row.quantity, available },
      createdAt: nowIso,
    });
  }
  if (changesOf(result) === 1) {
    // 缺货触发低库存预警（非阻塞；dedup: low_stock:<skuId>:<remaining>:<yyyyMMddHH>）
    const threshold = await resolveStockThreshold(env, row.sku_id);
    scheduleLowStockNotify(env, ctx, {
      skuId: row.sku_id,
      stockRemaining: Math.max(0, Math.trunc(Number(available) || 0)),
      stockThreshold: threshold,
      shortage: true,
    });
  }
  const fresh = await loadOrderRow(env, row.order_id);
  return fresh ?? row;
}

async function loadSkuInventoryMode(env: Env, skuId: string): Promise<InventoryMode> {
  try {
    const row = await dbFirst<{
      sku_id?: string;
      category?: string;
      fulfillment_kind?: string;
      inventory_mode?: string | null;
    }>(
      env,
      'SELECT sku_id, category, fulfillment_kind, inventory_mode FROM store_products WHERE sku_id = ? LIMIT 1',
      skuId
    );
    if (!row) return 'card_pool';
    return normalizeInventoryMode(row.inventory_mode, row);
  } catch {
    return 'card_pool';
  }
}

async function commitQuotaForOrder(
  env: Env,
  orderId: string,
  skuId: string,
  quantity: number,
  nowIso: string
): Promise<boolean> {
  if (!(await hasQuotaReservationTable(env))) return true;
  try {
    const db = requireStoreDb(env);
    await db.batch(buildQuotaCommitStatements(env, orderId, skuId, quantity, nowIso));
    return true;
  } catch (error) {
    if (isQuotaGuardError(error)) return false;
    throw error;
  }
}

/**
 * 为已支付商店订单扣减库存并完成发码/发凭证（调用方需持有 store-order:<orderId> 锁）。
 * - 代充类（voucher_topup）：扣减后写入 voucher_code（代充凭证），
 *   fulfillment_status=PENDING_FULFILLMENT，实际交付需管理员 start/complete；
 * - 直发卡密类（instant_code）：扣减后写入 delivery_code 并 COMPLETED；
 * - 库存不足：转 WAIT_RESTOCK，待补货后由管理员补发。
 */
async function allocateStockLocked(
  env: Env,
  initialRow: StoreOrderRow,
  actor: string,
  ctx?: WaitUntilLike
): Promise<StoreOrderRow> {
  let row = initialRow;
  if (row.status !== 'PAID') return row;
  if (row.fulfillment_status !== 'UNFULFILLED' && row.fulfillment_status !== 'WAIT_RESTOCK') return row;
  if (row.voucher_code || row.delivery_code) return row;

  const skuId = row.sku_id;
  return withKeyLock(`stock:${skuId}`, async () => {
    row = (await loadOrderRow(env, row.order_id)) ?? row;
    if (row.status !== 'PAID' || row.voucher_code || row.delivery_code) return row;
    if (row.fulfillment_status !== 'UNFULFILLED' && row.fulfillment_status !== 'WAIT_RESTOCK') return row;

    const nowIso = new Date().toISOString();
    const quantity = Number(row.quantity);
    const purpose = row.fulfillment_kind === 'instant_code' ? 'delivery' : 'voucher';
    const inventoryMode = await loadSkuInventoryMode(env, skuId);

    if (inventoryMode === 'unlimited' || inventoryMode === 'quota') {
      if (inventoryMode === 'quota') {
        const committed = await commitQuotaForOrder(env, row.order_id, skuId, quantity, nowIso);
        if (!committed) {
          return markWaitRestockLocked(env, row, actor, nowIso, 0, ctx);
        }
      }
      const autoCode = `AUTO-${row.order_id}`;
      const isInstant = row.fulfillment_kind === 'instant_code';
      const nextFulfillment: StoreFulfillmentStatus = isInstant ? 'COMPLETED' : 'PENDING_FULFILLMENT';
      const updateResult = isInstant
        ? await dbRun(
            env,
            `UPDATE store_orders
             SET delivery_code = ?, fulfillment_status = 'COMPLETED', delivered_at = ?, updated_at = ?
             WHERE order_id = ? AND status = 'PAID'
               AND fulfillment_status IN ('UNFULFILLED', 'WAIT_RESTOCK')
               AND voucher_code IS NULL AND delivery_code IS NULL`,
            autoCode,
            nowIso,
            nowIso,
            row.order_id
          )
        : await dbRun(
            env,
            `UPDATE store_orders
             SET voucher_code = ?, fulfillment_status = 'PENDING_FULFILLMENT', updated_at = ?
             WHERE order_id = ? AND status = 'PAID'
               AND fulfillment_status IN ('UNFULFILLED', 'WAIT_RESTOCK')
               AND voucher_code IS NULL AND delivery_code IS NULL`,
            autoCode,
            nowIso,
            row.order_id
          );
      if (changesOf(updateResult) !== 1) {
        const fresh = await loadOrderRow(env, row.order_id);
        if (fresh) return fresh;
        return row;
      }
      await insertEvent(env, {
        orderId: row.order_id,
        action: isInstant ? 'delivered' : 'voucher_issued',
        note: isInstant
          ? `已发放 ${quantity} 条自动凭证（${inventoryMode === 'quota' ? '可售名额' : '无限库存'}模式，无需卡密）`
          : `已发放 ${quantity} 条自动凭证（${inventoryMode === 'quota' ? '可售名额' : '无限库存'}模式，实际交付仍需人工履约完成）`,
        actor,
        fromFulfillment: row.fulfillment_status,
        toFulfillment: nextFulfillment,
        detail: { count: quantity, purpose, inventoryMode },
        createdAt: nowIso,
      });
      await syncKvOrderFromStore(env, row.order_id);
      if (inventoryMode === 'quota') {
        try {
          const quotaRow = await dbFirst<{ service_quota: number }>(
            env,
            'SELECT service_quota FROM store_products WHERE sku_id = ? LIMIT 1',
            skuId
          );
          const remaining = Math.max(0, Math.trunc(Number(quotaRow?.service_quota ?? 0)));
          const threshold = await resolveStockThreshold(env, skuId);
          if (remaining <= threshold) {
            scheduleLowStockNotify(env, ctx, {
              skuId,
              stockRemaining: remaining,
              stockThreshold: threshold,
              shortage: false,
            });
          }
        } catch (error) {
          console.error('可售名额低库存检查失败:', error instanceof Error ? error.message : error);
        }
      }
      const fresh = await loadOrderRow(env, row.order_id);
      return fresh ?? row;
    }

    await ensureKvStockMirroredLocked(env, skuId);

    // 崩溃恢复：若此前已为本单认领但尚未落订单的库存，整批复用；不足则先释放残片
    const orphan = await dbAll<StoreStockRow>(
      env,
      `SELECT * FROM store_stock_codes
       WHERE order_id = ? AND status = 'ALLOCATED' AND allocation_id IS NOT NULL
       ORDER BY id ASC`,
      row.order_id
    );
    let claimedRows: StoreStockRow[] = [];
    let claimedToken = '';
    if (orphan.length >= quantity) {
      claimedRows = orphan.slice(0, quantity);
      if (orphan.length > quantity) {
        const excessIds = orphan.slice(quantity).map((item) => Number(item.id));
        await dbRun(
          env,
          `UPDATE store_stock_codes
           SET status = 'AVAILABLE', order_id = NULL, allocation_id = NULL, purpose = NULL, allocated_at = NULL
           WHERE order_id = ? AND allocation_id IS NOT NULL AND id IN (${excessIds.map(() => '?').join(',')})`,
          row.order_id,
          ...excessIds
        );
      }
    } else if (orphan.length > 0) {
      await dbRun(
        env,
        `UPDATE store_stock_codes
         SET status = 'AVAILABLE', order_id = NULL, allocation_id = NULL, purpose = NULL, allocated_at = NULL
         WHERE order_id = ? AND allocation_id IS NOT NULL`,
        row.order_id
      );
    }

    if (claimedRows.length < quantity) {
      claimedRows = [];
      for (let attempt = 0; attempt < 2 && claimedRows.length === 0; attempt += 1) {
        const token = randomHex(8);
        const claimResult = await dbRun(
          env,
          `UPDATE store_stock_codes
           SET status = 'ALLOCATED', order_id = ?, allocation_id = ?, purpose = ?, allocated_at = ?
           WHERE id IN (
             SELECT id FROM store_stock_codes
             WHERE sku_id = ? AND status = 'AVAILABLE'
             ORDER BY id ASC LIMIT ?
           ) AND status = 'AVAILABLE'`,
          row.order_id,
          token,
          purpose,
          nowIso,
          skuId,
          quantity
        );
        const changed = changesOf(claimResult);
        if (changed === quantity) {
          claimedToken = token;
          claimedRows = await dbAll<StoreStockRow>(
            env,
            'SELECT * FROM store_stock_codes WHERE allocation_id = ? AND order_id = ? ORDER BY id ASC',
            token,
            row.order_id
          );
          if (claimedRows.length === quantity) break;
          claimedRows = [];
          await releaseAllocationToken(env, token, row.order_id);
        } else if (changed > 0) {
          await releaseAllocationToken(env, token, row.order_id);
        }
      }
    }

    if (claimedRows.length < quantity) {
      const availableRow = await dbFirst<{ total: number }>(
        env,
        `SELECT COUNT(*) AS total FROM store_stock_codes WHERE sku_id = ? AND status = 'AVAILABLE'`,
        skuId
      );
      return markWaitRestockLocked(env, row, actor, nowIso, Number(availableRow?.total ?? 0), ctx);
    }

    const codes = claimedRows.map((item) => item.code);
    const joined = codes.join('\n');
    const isInstant = row.fulfillment_kind === 'instant_code';
    const nextFulfillment: StoreFulfillmentStatus = isInstant ? 'COMPLETED' : 'PENDING_FULFILLMENT';

    const updateResult = isInstant
      ? await dbRun(
          env,
          `UPDATE store_orders
           SET delivery_code = ?, fulfillment_status = 'COMPLETED', delivered_at = ?, updated_at = ?
           WHERE order_id = ? AND status = 'PAID'
             AND fulfillment_status IN ('UNFULFILLED', 'WAIT_RESTOCK')
             AND voucher_code IS NULL AND delivery_code IS NULL`,
          joined,
          nowIso,
          nowIso,
          row.order_id
        )
      : await dbRun(
          env,
          `UPDATE store_orders
           SET voucher_code = ?, fulfillment_status = 'PENDING_FULFILLMENT', updated_at = ?
           WHERE order_id = ? AND status = 'PAID'
             AND fulfillment_status IN ('UNFULFILLED', 'WAIT_RESTOCK')
             AND voucher_code IS NULL AND delivery_code IS NULL`,
          joined,
          nowIso,
          row.order_id
        );

    if (changesOf(updateResult) !== 1) {
      const releasedToken = claimedToken || claimedRows[0]?.allocation_id || '';
      if (releasedToken) await releaseAllocationToken(env, releasedToken, row.order_id);
      const fresh = await loadOrderRow(env, row.order_id);
      if (fresh) return fresh;
      return row;
    }

    await insertEvent(env, {
      orderId: row.order_id,
      action: isInstant ? 'delivered' : 'voucher_issued',
      note: isInstant
        ? `已发放 ${quantity} 条卡密`
        : `已发放 ${quantity} 条代充凭证（实际交付仍需人工履约完成）`,
      actor,
      fromFulfillment: row.fulfillment_status,
      toFulfillment: nextFulfillment,
      detail: { count: quantity, purpose },
      createdAt: nowIso,
    });

    try {
      await removeKvStockCodes(env, skuId, codes);
    } catch (error) {
      console.error('同步移除 KV 库存失败:', error instanceof Error ? error.message : error);
    }
    await syncKvOrderFromStore(env, row.order_id);

    // 自动发卡扣减后检查剩余库存：<= 阈值触发低库存预警（非阻塞）
    try {
      const remainRow = await dbFirst<{ total: number }>(
        env,
        `SELECT COUNT(*) AS total FROM store_stock_codes WHERE sku_id = ? AND status = 'AVAILABLE'`,
        skuId
      );
      const remaining = Math.max(0, Math.trunc(Number(remainRow?.total ?? 0)));
      const threshold = await resolveStockThreshold(env, skuId);
      if (remaining <= threshold) {
        scheduleLowStockNotify(env, ctx, {
          skuId,
          stockRemaining: remaining,
          stockThreshold: threshold,
          shortage: false,
        });
      }
    } catch (error) {
      console.error('低库存检查失败:', error instanceof Error ? error.message : error);
    }

    const fresh = await loadOrderRow(env, row.order_id);
    return fresh ?? row;
  });
}

/** 支付确认后首次履约（调用方需持有 store-order 锁；仅处理 UNFULFILLED） */
async function syncSingleLineFromHeader(env: Env, row: StoreOrderRow): Promise<void> {
  if (!(await isOrderItemsSchemaReady(env))) return;
  try {
    await dbRun(
      env,
      `UPDATE store_order_items
       SET fulfillment_status = ?, delivery_code = COALESCE(?, delivery_code),
           voucher_code = COALESCE(?, voucher_code), delivered_at = COALESCE(?, delivered_at),
           note = COALESCE(?, note)
       WHERE order_id = ? AND line_no = 1`,
      row.fulfillment_status,
      row.delivery_code ?? null,
      row.voucher_code ?? null,
      row.delivered_at ?? null,
      row.fulfillment_note ?? null,
      row.order_id
    );
  } catch {
    // ignore
  }
}

async function fulfillMultiLinesLocked(
  env: Env,
  row: StoreOrderRow,
  actor: string
): Promise<StoreOrderRow> {
  const nowIso = new Date().toISOString();
  const items = await loadOrderItemsSafe(env, row.order_id);
  if (items.length === 0) return row;
  let membershipGranted = false;
  for (const item of items) {
    if (item.fulfillment_status !== 'UNFULFILLED' && item.fulfillment_status !== 'WAIT_RESTOCK') continue;
    const kind = String(item.fulfillment_kind || resolveFulfillmentKind(String(item.sku_id)));
    if (kind === 'membership_annual') {
      if (!membershipGranted) {
        await grantMembershipLocked(env, row, nowIso, { targetFulfillment: 'COMPLETED' });
        membershipGranted = true;
      }
      const fresh = await loadOrderRow(env, row.order_id);
      await dbRun(
        env,
        `UPDATE store_order_items
         SET fulfillment_status = 'COMPLETED', voucher_code = ?, delivered_at = ?
         WHERE order_id = ? AND line_no = ?`,
        fresh?.voucher_code || `SPRO-${row.order_id}`,
        nowIso,
        row.order_id,
        item.line_no
      );
      continue;
    }
    const itemMode = await loadSkuInventoryMode(env, String(item.sku_id));
    if (kind === 'instant_code' && itemMode !== 'card_pool') {
      if (itemMode === 'quota') {
        const committed = await commitQuotaForOrder(
          env,
          row.order_id,
          String(item.sku_id),
          Math.max(1, Number(item.quantity) || 1),
          nowIso
        );
        if (!committed) {
          await dbRun(
            env,
            `UPDATE store_order_items SET fulfillment_status = 'WAIT_RESTOCK'
             WHERE order_id = ? AND line_no = ?`,
            row.order_id,
            item.line_no
          );
          continue;
        }
      }
      await dbRun(
        env,
        `UPDATE store_order_items
         SET fulfillment_status = 'COMPLETED', delivery_code = ?, delivered_at = ?
         WHERE order_id = ? AND line_no = ?`,
        `AUTO-${row.order_id}-${item.line_no}`,
        nowIso,
        row.order_id,
        item.line_no
      );
      continue;
    }
    if (kind === 'instant_code') {
      const need = Math.max(1, Number(item.quantity) || 1);
      const avail = await dbAll<{ code: string }>(
        env,
        `SELECT code FROM store_stock_codes WHERE sku_id = ? AND status = 'AVAILABLE'
         ORDER BY created_at ASC, id ASC LIMIT ?`,
        item.sku_id,
        need
      );
      if (avail.length < need) {
        await dbRun(
          env,
          `UPDATE store_order_items SET fulfillment_status = 'WAIT_RESTOCK'
           WHERE order_id = ? AND line_no = ?`,
          row.order_id,
          item.line_no
        );
        continue;
      }
      const codes = avail.map((r) => String(r.code));
      for (const code of codes) {
        await dbRun(
          env,
          `UPDATE store_stock_codes SET status = 'USED', order_id = ?, updated_at = ?
           WHERE sku_id = ? AND code = ? AND status = 'AVAILABLE'`,
          row.order_id,
          nowIso,
          item.sku_id,
          code
        );
      }
      await dbRun(
        env,
        `UPDATE store_order_items
         SET fulfillment_status = 'COMPLETED', delivery_code = ?, delivered_at = ?
         WHERE order_id = ? AND line_no = ?`,
        codes.join('\n'),
        nowIso,
        row.order_id,
        item.line_no
      );
      continue;
    }
    if (itemMode === 'quota') {
      const committed = await commitQuotaForOrder(
        env,
        row.order_id,
        String(item.sku_id),
        Math.max(1, Number(item.quantity) || 1),
        nowIso
      );
      if (!committed) {
        await dbRun(
          env,
          `UPDATE store_order_items SET fulfillment_status = 'WAIT_RESTOCK'
           WHERE order_id = ? AND line_no = ?`,
          row.order_id,
          item.line_no
        );
        continue;
      }
    }
    // voucher_topup / manual_service / bundle_pro_plus_sku：待人工履约
    await dbRun(
      env,
      `UPDATE store_order_items SET fulfillment_status = 'PENDING_FULFILLMENT'
       WHERE order_id = ? AND line_no = ?`,
      row.order_id,
      item.line_no
    );
  }
  const freshItems = await loadOrderItemsSafe(env, row.order_id);
  const headerStatus = rollupOrderFulfillmentStatus(freshItems.map((i) => String(i.fulfillment_status)));
  await dbRun(
    env,
    `UPDATE store_orders
     SET fulfillment_status = ?, delivered_at = CASE WHEN ? = 'COMPLETED' THEN COALESCE(delivered_at, ?) ELSE delivered_at END,
         updated_at = ?
     WHERE order_id = ? AND status = 'PAID'`,
    headerStatus,
    headerStatus,
    nowIso,
    nowIso,
    row.order_id
  );
  await insertEvent(env, {
    orderId: row.order_id,
    action: 'fulfill_lines',
    note: `多商品订单逐行履约（${freshItems.length} 行）`,
    actor,
    toFulfillment: headerStatus as StoreFulfillmentStatus,
    detail: { lines: freshItems.map((i) => ({ lineNo: i.line_no, status: i.fulfillment_status })) },
    createdAt: nowIso,
  });
  const fresh = await loadOrderRow(env, row.order_id);
  return fresh ?? row;
}

async function fulfillAfterPaidLocked(
  env: Env,
  row: StoreOrderRow,
  actor: string,
  ctx?: WaitUntilLike
): Promise<StoreOrderRow> {
  if (row.status !== 'PAID') return row;
  if (row.fulfillment_status !== 'UNFULFILLED') return row;
  if (await isOrderItemsSchemaReady(env)) {
    const lineItems = await loadOrderItemsSafe(env, row.order_id);
    if (lineItems.length > 1 || row.sku_id === '__multi__') {
      return fulfillMultiLinesLocked(env, row, actor);
    }
  }
  const meta = await loadOrderMetaSafe(env, row.order_id);
  const effectiveKind = effectiveFulfillmentKindOf(row, meta);
  if (effectiveKind === 'membership_annual') {
    const updated = await grantMembershipLocked(env, row, new Date().toISOString());
    await syncSingleLineFromHeader(env, updated);
    await syncKvOrderFromStore(env, row.order_id);
    return updated;
  }
  if (effectiveKind === 'bundle_pro_plus_sku') {
    const updated = await grantMembershipLocked(env, row, new Date().toISOString(), {
      targetFulfillment: 'PENDING_FULFILLMENT',
      bundle: true,
      bundleTargetSku: meta?.bundleTargetSku || '',
    });
    await syncSingleLineFromHeader(env, updated);
    await syncKvOrderFromStore(env, row.order_id);
    return updated;
  }
  const allocated = await allocateStockLocked(env, row, actor, ctx);
  await syncSingleLineFromHeader(env, allocated);
  return allocated;
}

/**
 * 在线支付确认（异步通知 / 主动查单 / 隔离模拟）落库并触发首次发码。
 * 返回 null 表示该订单未登记在 D1（旧版/非商店订单，走原有 KV 流程）。
 */
export async function markStoreOrderPaid(
  env: Env,
  orderId: string,
  payment: {
    tradeNo?: string;
    paidAmountCents?: number;
    source?: string;
    paidAt?: string;
  },
  ctx?: WaitUntilLike
): Promise<StoreOrderRow | null> {
  if (!isStoreDbEnabled(env) || !VALID_ORDER_ID.test(orderId)) return null;
  const paidRow = await withKeyLock(`store-order:${orderId}`, async () => {
    let row = await loadOrderRow(env, orderId);
    if (!row) return null;
    if (row.status === 'PAID') {
      if (row.fulfillment_status === 'UNFULFILLED') {
        row = await fulfillAfterPaidLocked(env, row, 'system', ctx);
      }
      return row;
    }
    if (row.status !== 'PENDING') return row;

    const nowIso = payment.paidAt || new Date().toISOString();
    const source = payment.source || 'payment';
    const paidCents =
      typeof payment.paidAmountCents === 'number' ? payment.paidAmountCents : Number(row.amount_cents);
    const result = await dbRun(
      env,
      `UPDATE store_orders
       SET status = 'PAID', paid_at = ?, paid_amount_cents = ?, trade_no = ?,
           payment_confirmed_by = ?, updated_at = ?
       WHERE order_id = ? AND status = 'PENDING'`,
      nowIso,
      paidCents,
      payment.tradeNo ?? null,
      source,
      nowIso,
      orderId
    );
    if (changesOf(result) !== 1) {
      row = await loadOrderRow(env, orderId);
      if (row && row.status === 'PAID' && row.fulfillment_status === 'UNFULFILLED') {
        row = await fulfillAfterPaidLocked(env, row, 'system', ctx);
      }
      return row;
    }
    await insertEvent(env, {
      orderId,
      action: 'payment_confirmed',
      note: `支付已确认（来源 ${source}）`,
      actor: 'system',
      fromStatus: 'PENDING',
      toStatus: 'PAID',
      fromFulfillment: row.fulfillment_status,
      toFulfillment: row.fulfillment_status,
      detail: { source, tradeNo: payment.tradeNo ?? null, paidAmountCents: paidCents },
      createdAt: nowIso,
    });
    row = await loadOrderRow(env, orderId);
    if (row) {
      row = await fulfillAfterPaidLocked(env, row, 'system', ctx);
      await syncKvOrderFromStore(env, orderId);
    }
    return row;
  });
  if (paidRow && paidRow.status === 'PAID') {
    // 新订单已付款推送（非阻塞；dedup_key = paid:<orderId>，重放回调不重复推送）
    scheduleStoreOrderPaidNotify(env, ctx, orderId);
  }
  return paidRow;
}

/** 对账补偿：支付已确认但仍 UNFULFILLED 时补发（幂等） */
export async function reconcileStoreOrder(
  env: Env,
  orderId: string,
  ctx?: WaitUntilLike
): Promise<StoreOrderRow | null> {
  if (!isStoreDbEnabled(env)) return null;
  return withKeyLock(`store-order:${orderId}`, async () => {
    const row = await loadOrderRow(env, orderId);
    if (!row) return null;
    if (row.status === 'PAID' && row.fulfillment_status === 'UNFULFILLED') {
      return fulfillAfterPaidLocked(env, row, 'system', ctx);
    }
    return row;
  });
}

/** 旧版 /api/admin/orders/fulfill 对 D1 商店订单的补发入口（PAID_WAIT_RESTOCK） */
export async function retryStoreFulfillmentForLegacy(
  env: Env,
  orderId: string,
  ctx?: WaitUntilLike
): Promise<StoreOrderRow | null> {
  if (!isStoreDbEnabled(env)) return null;
  return withKeyLock(`store-order:${orderId}`, async () => {
    let row = await loadOrderRow(env, orderId);
    if (!row) return null;
    if (row.status === 'PAID' && row.fulfillment_status === 'WAIT_RESTOCK') {
      row = await allocateStockLocked(env, row, 'admin', ctx);
      if (row.fulfillment_status === 'WAIT_RESTOCK') {
        const availableRow = await dbFirst<{ total: number }>(
          env,
          `SELECT COUNT(*) AS total FROM store_stock_codes WHERE sku_id = ? AND status = 'AVAILABLE'`,
          row.sku_id
        );
        throw new ApiError(
          409,
          'STILL_OUT_OF_STOCK',
          `库存仍不足：需要 ${row.quantity} 条，当前仅剩 ${availableRow ? Number(availableRow.total) : 0} 条`
        );
      }
    }
    await syncKvOrderFromStore(env, orderId);
    return row;
  });
}

/* -------------------------------------------------------------------------- */
/* 管理端：订单查询 / 履约核账售后                                              */
/* -------------------------------------------------------------------------- */

function encodeCursor(row: StoreOrderRow): string {
  const raw = JSON.stringify({ c: row.created_at, o: row.order_id });
  return btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeCursor(cursor: string): { createdAt: string; orderId: string } | null {
  if (!cursor || cursor.length > 512) return null;
  try {
    const padded = cursor.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const raw = atob(padded + '='.repeat(padLen));
    const parsed = JSON.parse(raw) as { c?: unknown; o?: unknown };
    if (typeof parsed.c !== 'string' || typeof parsed.o !== 'string') return null;
    if (!parsed.c || !VALID_ORDER_ID.test(parsed.o)) return null;
    return { createdAt: parsed.c, orderId: parsed.o };
  } catch {
    return null;
  }
}

function isKnownStatusFilter(status: string): boolean {
  return (
    (ORDER_STATUSES as string[]).includes(status) || (FULFILLMENT_STATUSES as string[]).includes(status)
  );
}

async function buildAdminViewForRow(env: Env, row: StoreOrderRow): Promise<StoreAdminOrderView> {
  const events = await loadEvents(env, row.order_id);
  const membership = await loadMembershipRow(env, row.order_id);
  const meta = await loadOrderMetaSafe(env, row.order_id);
  const access = await loadOrderAccessSafe(env, row.order_id);
  const memberPricing = await loadOrderMemberPricingSafe(env, row.order_id);
  const sourcing = await getSourcingForSku(env, row.sku_id);
  return toAdminOrderView(row, events, membership, meta, access, memberPricing, sourcing);
}

/** POST /api/admin/orders：{cursor?, status?, orderId?} -> {orders, nextCursor?} */
export async function listAdminStoreOrders(
  env: Env,
  body: Record<string, unknown>
): Promise<{ orders: StoreAdminOrderView[]; nextCursor?: string }> {
  requireStoreDb(env);

  let orderIdFilter = '';
  if (body.orderId !== undefined && body.orderId !== null && body.orderId !== '') {
    orderIdFilter = parseOrderIdField(body.orderId);
  }
  let statusFilter = '';
  if (body.status !== undefined && body.status !== null && body.status !== '') {
    if (typeof body.status !== 'string') {
      throw new ApiError(400, 'INVALID_STATUS', 'status 必须为字符串');
    }
    statusFilter = body.status.trim().toUpperCase();
    if (!isKnownStatusFilter(statusFilter)) {
      throw new ApiError(400, 'INVALID_STATUS', '未知的 status 筛选值');
    }
  }
  let cursorKey: { createdAt: string; orderId: string } | null = null;
  if (body.cursor !== undefined && body.cursor !== null && body.cursor !== '') {
    if (typeof body.cursor !== 'string') throw new ApiError(400, 'INVALID_CURSOR', 'cursor 格式不合法');
    cursorKey = decodeCursor(body.cursor.trim());
    if (!cursorKey) throw new ApiError(400, 'INVALID_CURSOR', 'cursor 格式不合法');
  }

  if (orderIdFilter) {
    const row = await loadOrderRow(env, orderIdFilter);
    if (!row) return { orders: [] };
    if (statusFilter) {
      const matched = row.status === statusFilter || row.fulfillment_status === statusFilter;
      if (!matched) return { orders: [] };
    }
    return { orders: [await buildAdminViewForRow(env, row)] };
  }

  const where: string[] = ['1 = 1'];
  const params: unknown[] = [];
  if (statusFilter) {
    if ((ORDER_STATUSES as string[]).includes(statusFilter)) {
      where.push('status = ?');
      params.push(statusFilter);
    } else {
      where.push('fulfillment_status = ?');
      params.push(statusFilter);
    }
  }
  if (cursorKey) {
    where.push('(created_at < ? OR (created_at = ? AND order_id < ?))');
    params.push(cursorKey.createdAt, cursorKey.createdAt, cursorKey.orderId);
  }
  const sql = `SELECT * FROM store_orders WHERE ${where.join(' AND ')}
    ORDER BY created_at DESC, order_id DESC LIMIT ?`;
  const rows = await dbAll<StoreOrderRow>(env, sql, ...params, ADMIN_LIST_LIMIT + 1);
  const hasMore = rows.length > ADMIN_LIST_LIMIT;
  const pageRows = hasMore ? rows.slice(0, ADMIN_LIST_LIMIT) : rows;

  if (pageRows.length === 0) {
    return { orders: [] };
  }

  const ids = pageRows.map((row) => row.order_id);
  const placeholders = ids.map(() => '?').join(',');
  const allEvents = await dbAll<StoreEventRow>(
    env,
    `SELECT * FROM store_order_events WHERE order_id IN (${placeholders}) ORDER BY id ASC`,
    ...ids
  );
  const eventsByOrder = new Map<string, StoreEventRow[]>();
  for (const event of allEvents) {
    const list = eventsByOrder.get(event.order_id) ?? [];
    list.push(event);
    eventsByOrder.set(event.order_id, list);
  }
  const memberIds = pageRows.map((row) => row.order_id);
  const membershipByOrder = new Map<string, StoreMembershipRow>();
  if (memberIds.length > 0) {
    const memberships = await dbAll<StoreMembershipRow>(
      env,
      `SELECT * FROM store_memberships WHERE order_id IN (${memberIds.map(() => '?').join(',')})`,
      ...memberIds
    );
    for (const membership of memberships) membershipByOrder.set(membership.order_id, membership);
  }
  const metaByOrder = await loadOrderMetasSafe(env, memberIds);
  const accessByOrder = await loadOrderAccessMapSafe(env, memberIds);
  const memberPricingByOrder = await loadOrderMemberPricingMapSafe(env, memberIds);
  const sourcingBySku = await loadSourcingMap(
    env,
    pageRows.map((row) => row.sku_id)
  );

  const orders = pageRows.map((row) =>
    toAdminOrderView(
      row,
      eventsByOrder.get(row.order_id) ?? [],
      membershipByOrder.get(row.order_id) ?? null,
      metaByOrder.get(row.order_id) ?? null,
      accessByOrder.get(row.order_id) ?? null,
      memberPricingByOrder.get(row.order_id) ?? null,
      sourcingBySku.get(row.sku_id) ?? null
    )
  );
  const result: { orders: StoreAdminOrderView[]; nextCursor?: string } = { orders };
  if (hasMore && pageRows.length > 0) {
    result.nextCursor = encodeCursor(pageRows[pageRows.length - 1]);
  }
  return result;
}

function adminViewWithAction(
  row: StoreOrderRow,
  events: StoreEventRow[],
  membership: StoreMembershipRow | null,
  action: AdminFulfillAction,
  requestId: string,
  idempotent: boolean,
  meta?: StoreOrderMeta | null,
  access?: StoreOrderAccessRow | null,
  memberPricing?: StoreOrderMemberPricingRow | null,
  sourcing?: SkuSourcing | null
): Record<string, unknown> {
  return {
    ...toAdminOrderView(row, events, membership, meta, access, memberPricing, sourcing),
    action,
    requestId,
    idempotent,
  };
}

async function idempotentFulfillResponse(
  env: Env,
  event: StoreEventRow,
  orderId: string,
  action: AdminFulfillAction
): Promise<Record<string, unknown>> {
  if (event.order_id !== orderId || event.action !== action) {
    throw new ApiError(409, 'REQUEST_ID_CONFLICT', 'requestId 已用于其他订单或操作');
  }
  const row = await loadOrderRow(env, orderId);
  if (!row) throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
  const events = await loadEvents(env, orderId);
  const membership = await loadMembershipRow(env, orderId);
  const meta = await loadOrderMetaSafe(env, orderId);
  const access = await loadOrderAccessSafe(env, orderId);
  const memberPricing = await loadOrderMemberPricingSafe(env, orderId);
  const sourcing = await getSourcingForSku(env, row.sku_id);
  return adminViewWithAction(
    row,
    events,
    membership,
    action,
    event.request_id || '',
    true,
    meta,
    access,
    memberPricing,
    sourcing
  );
}

async function reloadAdminView(
  env: Env,
  orderId: string,
  action: AdminFulfillAction,
  requestId: string,
  idempotent = false
): Promise<Record<string, unknown>> {
  const row = await loadOrderRow(env, orderId);
  if (!row) throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
  const events = await loadEvents(env, orderId);
  const membership = await loadMembershipRow(env, orderId);
  const meta = await loadOrderMetaSafe(env, orderId);
  const access = await loadOrderAccessSafe(env, orderId);
  const memberPricing = await loadOrderMemberPricingSafe(env, orderId);
  const sourcing = await getSourcingForSku(env, row.sku_id);
  return adminViewWithAction(
    row,
    events,
    membership,
    action,
    requestId,
    idempotent,
    meta,
    access,
    memberPricing,
    sourcing
  );
}

/** POST /api/admin/orders/reset-pin：管理员重置订单查单密码（审计不记录明文/哈希/盐） */
export async function resetStoreOrderQueryPin(
  env: Env,
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const db = requireStoreDb(env);
  await requireOrderAccessSchema(env);
  const orderId = parseOrderIdField(body.orderId);
  const row = await loadOrderRow(env, orderId);
  if (!row) throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
  const newPin = requireQueryPin(body.newPin);

  let contactSource: unknown = body.contact;
  if (contactSource === undefined || contactSource === null || contactSource === '') {
    const existingAccess = await loadOrderAccessSafe(env, orderId);
    contactSource = existingAccess?.buyer_contact_raw || row.contact || '';
  }
  const contact = requireBuyerContact(contactSource);
  const digest = await createQueryPinDigest(newPin);
  const nowIso = new Date().toISOString();
  const access: OrderAccessWrite = {
    contactNorm: contact.normalized,
    contactRaw: contact.raw,
    pinSalt: digest.pinSalt,
    pinHash: digest.pinHash,
  };
  const upsertStmt = buildOrderAccessUpsertStmt(db, orderId, access, nowIso);
  const eventStmt = makeEventStmt(env, {
    orderId,
    action: 'reset_query_pin',
    note: '管理员重置订单查单密码',
    actor: 'admin',
    detail: { hasQueryPin: true },
    createdAt: nowIso,
  });
  await db.batch([upsertStmt, eventStmt]);
  try {
    const kv = env.STORE_KV;
    if (kv && typeof kv.delete === 'function') {
      await kv.delete(await lookupFailContactKey(contact.normalized));
    }
  } catch {
    // 限流清理失败不阻断重置成功
  }
  return { ok: true, orderId, contact: contact.raw, updatedAt: nowIso };
}

const CONFIRM_AMOUNT_FIELDS = [
  'receivedAmount',
  'received_amount',
  'paidAmount',
  'paid_amount',
  'actualAmount',
  'actual_amount',
  'receiptAmount',
  'receipt_amount',
  'received',
  'amount',
];
const CONFIRM_CHANNEL_FIELDS = [
  'channel',
  'payChannel',
  'pay_channel',
  'paymentChannel',
  'payment_channel',
  'method',
  'paymentMethod',
  'payment_method',
  'payMethod',
  'pay_method',
];
const CONFIRM_REFERENCE_FIELDS = [
  'reference',
  'referenceNo',
  'reference_no',
  'paymentReference',
  'payment_reference',
  'tradeNo',
  'trade_no',
  'transactionNo',
  'transaction_no',
  'flowNo',
  'flow_no',
  'serialNo',
  'serial_no',
  'receiptNo',
  'receipt_no',
  'voucherNo',
  'voucher_no',
];

function pickConfirmField(body: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(body, key)) continue;
    const value = body[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  for (const nestedKey of ['payment', 'paymentCheck', 'payment_check', 'paymentInfo', 'payment_info']) {
    const nested = body[nestedKey];
    if (!nested || typeof nested !== 'object' || Array.isArray(nested)) continue;
    const record = nested as Record<string, unknown>;
    for (const key of keys) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
      const value = record[key];
      if (value !== undefined && value !== null && value !== '') return value;
    }
  }
  return undefined;
}

/** 兼容从凭据说明 note 中提取旧版 CLI 前缀（核对到账 ¥X；渠道 M；凭证 REF） */
function parseConfirmEvidenceFromNote(note: string): {
  receivedRaw?: string;
  channel?: string;
  reference?: string;
} {
  const match = note.match(
    /核对到账\s*[¥￥]?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*[;；,，]\s*渠道\s*[:：]?\s*([^\s;；,，]+)\s*[;；,，]\s*凭证\s*[:：]?\s*([^\s;；,，]+)/
  );
  if (!match) return {};
  return {
    receivedRaw: match[1].replace(/,/g, ''),
    channel: match[2],
    reference: match[3],
  };
}

interface ConfirmPaidEvidence {
  receivedCents: number;
  channel: string;
  reference: string;
}

function resolveConfirmPaidEvidence(
  body: Record<string, unknown>,
  note: string,
  expectedAmountCents: number
): ConfirmPaidEvidence {
  if (!note) {
    throw new ApiError(400, 'MISSING_PAYMENT_NOTE', 'confirm_paid 必须提供非空核款凭据说明 note');
  }
  const fromNote = parseConfirmEvidenceFromNote(note);
  const rawReceived = pickConfirmField(body, CONFIRM_AMOUNT_FIELDS) ?? fromNote.receivedRaw;
  if (rawReceived === undefined || rawReceived === null || rawReceived === '') {
    throw new ApiError(400, 'MISSING_RECEIVED_AMOUNT', 'confirm_paid 必须提供实收金额 receivedAmount');
  }
  const receivedCents = parseAmountToCents(rawReceived);
  if (receivedCents === null || receivedCents <= 0) {
    throw new ApiError(400, 'INVALID_RECEIVED_AMOUNT', 'receivedAmount 必须为大于 0 且最多两位小数的金额（元）');
  }
  if (receivedCents !== expectedAmountCents) {
    throw new ApiError(
      409,
      'RECEIVED_AMOUNT_MISMATCH',
      `实收金额 ${formatCents(receivedCents)} 元与订单应收 ${formatCents(expectedAmountCents)} 元不一致，禁止核款`
    );
  }
  const rawChannel = pickConfirmField(body, CONFIRM_CHANNEL_FIELDS) ?? fromNote.channel;
  if (rawChannel !== undefined && rawChannel !== null && typeof rawChannel !== 'string') {
    throw new ApiError(400, 'INVALID_PAYMENT_CHANNEL', '收款渠道必须为字符串');
  }
  const channel = typeof rawChannel === 'string' ? sanitizeText(rawChannel, 40) : '';
  if (!channel) {
    throw new ApiError(400, 'MISSING_PAYMENT_CHANNEL', 'confirm_paid 必须提供收款渠道 channel');
  }
  const rawReference = pickConfirmField(body, CONFIRM_REFERENCE_FIELDS) ?? fromNote.reference;
  if (rawReference !== undefined && rawReference !== null && typeof rawReference !== 'string') {
    throw new ApiError(400, 'INVALID_PAYMENT_REFERENCE', '支付流水号必须为字符串');
  }
  const reference = typeof rawReference === 'string' ? sanitizeText(rawReference, 120) : '';
  if (!reference) {
    throw new ApiError(400, 'MISSING_PAYMENT_REFERENCE', 'confirm_paid 必须提供可追溯的支付流水号 reference');
  }
  return { receivedCents, channel, reference };
}

/**
 * POST /api/admin/fulfill：{orderId, action, note, requestId, receivedAmount?, channel?, reference?}
 * action: confirm_paid（仅人工订单 PENDING→PAID，未核款不发货）
 *         start（代充履约开始）/ complete（完成实际交付；WAIT_RESTOCK 补发）/ after_sale（售后）
 * 所有动作写入 store_order_events 审计，requestId 全局幂等。
 */
export async function adminFulfillStoreOrder(
  env: Env,
  body: Record<string, unknown>,
  ctx?: WaitUntilLike
): Promise<Record<string, unknown>> {
  requireStoreDb(env);
  const orderId = parseOrderIdField(body.orderId);
  const actionRaw = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
  if (!actionRaw || !(ADMIN_ACTIONS as string[]).includes(actionRaw)) {
    throw new ApiError(400, 'INVALID_ACTION', 'action 仅支持 confirm_paid/start/complete/after_sale');
  }
  const action = actionRaw as AdminFulfillAction;
  let note = '';
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== 'string') throw new ApiError(400, 'INVALID_NOTE', 'note 必须为字符串');
    note = sanitizeText(body.note, 1000);
  }
  const requestId = getRequestIdField(body.requestId);

  const preEvent = await findEventByRequestId(env, requestId);
  if (preEvent) {
    return idempotentFulfillResponse(env, preEvent, orderId, action);
  }

  return withKeyLock(`store-order:${orderId}`, async () => {
    const existingEvent = await findEventByRequestId(env, requestId);
    if (existingEvent) {
      return idempotentFulfillResponse(env, existingEvent, orderId, action);
    }
    let row = await loadOrderRow(env, orderId);
    if (!row) throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
    const nowIso = new Date().toISOString();

    // 已支付但尚未发码：先做幂等补偿，再执行管理动作。
    // complete 必须先校验已分派（IN_PROGRESS），不得借补偿跳过 start。
    if (action !== 'complete' && row.status === 'PAID' && row.fulfillment_status === 'UNFULFILLED') {
      row = await fulfillAfterPaidLocked(env, row, 'system', ctx);
    }

    if (action === 'confirm_paid') {
      if (row.kind !== 'manual') {
        throw new ApiError(
          409,
          'ONLINE_ORDER_NEEDS_VERIFIED_PAYMENT',
          '在线支付订单只能由支付宝回调/查单确认收款，不能人工确认'
        );
      }
      if (row.status === 'PAID') {
        throw new ApiError(409, 'ALREADY_PAID', '订单已确认收款');
      }
      if (row.status !== 'PENDING') {
        throw new ApiError(409, 'INVALID_STATE', '当前订单状态不可确认收款');
      }
      const evidence = resolveConfirmPaidEvidence(body, note, Number(row.amount_cents));
      const duplicate = await dbFirst<{ order_id: string }>(
        env,
        'SELECT order_id FROM store_orders WHERE trade_no = ? AND order_id <> ? LIMIT 1',
        evidence.reference,
        orderId
      );
      if (duplicate) {
        throw new ApiError(
          409,
          'PAYMENT_REFERENCE_DUPLICATE',
          `支付流水号已被订单 ${duplicate.order_id} 使用，禁止重复核账`
        );
      }
      let updateResult: D1Result;
      try {
        updateResult = await dbRun(
          env,
          `UPDATE store_orders
           SET status = 'PAID', paid_at = ?, paid_amount_cents = ?, trade_no = ?,
               payment_confirmed_by = 'admin', payment_confirmed_note = ?, updated_at = ?
           WHERE order_id = ? AND status = 'PENDING'`,
          nowIso,
          evidence.receivedCents,
          evidence.reference,
          note,
          nowIso,
          orderId
        );
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ApiError(
            409,
            'PAYMENT_REFERENCE_DUPLICATE',
            '支付流水号已被其他订单使用，禁止重复核账'
          );
        }
        throw error;
      }
      if (changesOf(updateResult) !== 1) {
        throw new ApiError(409, 'INVALID_STATE', '订单状态已变化，请刷新后重试');
      }
      try {
        await insertEvent(env, {
          orderId,
          action: 'confirm_paid',
          requestId,
          note,
          actor: 'admin',
          fromStatus: 'PENDING',
          toStatus: 'PAID',
          fromFulfillment: row.fulfillment_status,
          toFulfillment: row.fulfillment_status,
          detail: {
            source: 'manual_reconciliation',
            channel: evidence.channel,
            reference: evidence.reference,
            tradeNo: evidence.reference,
            receivedAmountCents: evidence.receivedCents,
            expectedAmountCents: Number(row.amount_cents),
          },
          createdAt: nowIso,
        });
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          const raced = await findEventByRequestId(env, requestId);
          if (raced) return idempotentFulfillResponse(env, raced, orderId, action);
        }
        throw error;
      }
      row = (await loadOrderRow(env, orderId)) ?? row;
      // 核款后按商品类型发会员/凭证/卡密；库存不足转 WAIT_RESTOCK
      row = await fulfillAfterPaidLocked(env, row, 'admin', ctx);
      await syncKvOrderFromStore(env, orderId);
      const events = await loadEvents(env, orderId);
      const membership = await loadMembershipRow(env, orderId);
      const meta = await loadOrderMetaSafe(env, orderId);
      const access = await loadOrderAccessSafe(env, orderId);
      const memberPricing = await loadOrderMemberPricingSafe(env, orderId);
      const sourcing = await getSourcingForSku(env, row.sku_id);
      // 人工核款成功同样触发「新订单已付款」推送（dedup_key = paid:<orderId>，与在线回调互斥去重）
      scheduleStoreOrderPaidNotify(env, ctx, orderId);
      return adminViewWithAction(
        row,
        events,
        membership,
        action,
        requestId,
        false,
        meta,
        access,
        memberPricing,
        sourcing
      );
    }

    if (await isOrderItemsSchemaReady(env)) {
      const orderItems = await loadOrderItemsSafe(env, orderId);
      const requestedLineNo =
        body.lineNo !== undefined && body.lineNo !== null ? Number(body.lineNo) : null;
      if (orderItems.length > 1 || requestedLineNo !== null) {
        if (row.status !== 'PAID') {
          throw new ApiError(409, 'ORDER_NOT_PAID', '订单尚未核款/支付，不能执行履约动作');
        }
        const targets =
          requestedLineNo !== null
            ? orderItems.filter((i) => Number(i.line_no) === requestedLineNo)
            : orderItems;
        if (targets.length === 0) {
          throw new ApiError(404, 'ORDER_LINE_NOT_FOUND', '订单行不存在');
        }
        const updatedLines: number[] = [];
        for (const line of targets) {
          const from = String(line.fulfillment_status);
          let to: string | null = null;
          if (action === 'start') {
            if (from === 'PENDING_FULFILLMENT' || from === 'WAIT_RESTOCK') to = 'IN_PROGRESS';
            else if (from === 'IN_PROGRESS') to = 'IN_PROGRESS';
            else if (from === 'COMPLETED') continue;
            else throw new ApiError(409, 'INVALID_STATE', `订单行 ${line.line_no} 当前状态不可开始履约`);
          } else if (action === 'complete') {
            if (from === 'IN_PROGRESS') to = 'COMPLETED';
            else if (from === 'COMPLETED') continue;
            else throw new ApiError(409, 'INVALID_STATE', `订单行 ${line.line_no} 需先开始履约`);
          } else if (action === 'after_sale') {
            if (from === 'REVOKED') throw new ApiError(409, 'INVALID_STATE', '订单行已撤销');
            if (from === 'AFTER_SALE') continue;
            to = 'AFTER_SALE';
          }
          if (!to) continue;
          await dbRun(
            env,
            `UPDATE store_order_items
             SET fulfillment_status = ?, delivered_at = CASE WHEN ? = 'COMPLETED' THEN COALESCE(delivered_at, ?) ELSE delivered_at END,
                 note = CASE WHEN ? = '' THEN note ELSE ? END
             WHERE order_id = ? AND line_no = ?`,
            to,
            to,
            nowIso,
            note,
            note,
            orderId,
            line.line_no
          );
          updatedLines.push(Number(line.line_no));
          await insertEvent(env, {
            orderId,
            action: `fulfill_line:${action}`,
            note: note || `订单行 ${line.line_no} ${action}`,
            actor: 'admin',
            fromFulfillment: from as StoreFulfillmentStatus,
            toFulfillment: to as StoreFulfillmentStatus,
            detail: { lineNo: line.line_no, from, to, requestId },
            createdAt: nowIso,
          });
        }
        const freshItems = await loadOrderItemsSafe(env, orderId);
        const rollup = rollupOrderFulfillmentStatus(freshItems.map((i) => String(i.fulfillment_status)));
        await dbRun(
          env,
          `UPDATE store_orders SET fulfillment_status = ?, updated_at = ? WHERE order_id = ?`,
          rollup,
          nowIso,
          orderId
        );
        await syncKvOrderFromStore(env, orderId);
        const view = await reloadAdminView(env, orderId, action, requestId);
        return {
          ...view,
          lineResult: { lineNo: requestedLineNo, updatedLines, fulfillmentStatus: rollup },
          items: freshItems.map((i) => toPublicOrderItemView(i, { includeCodes: true })),
        };
      }
    }

    if (action === 'start') {
      if (row.status !== 'PAID') {
        throw new ApiError(409, 'ORDER_NOT_PAID', '订单尚未核款/支付，不能开始履约');
      }
      let reallocatedFromRestock = false;
      // 缺货补入后重试 start：先尝试用补入的库存重新分配；仍不足则保持 WAIT_RESTOCK 拒绝
      if (row.fulfillment_status === 'WAIT_RESTOCK') {
        const before = row.fulfillment_status;
        const restockMeta = await loadOrderMetaSafe(env, row.order_id);
        const restockKind = effectiveFulfillmentKindOf(row, restockMeta);
        if (restockKind === 'membership_annual') {
          row = await grantMembershipLocked(env, row, nowIso);
        } else if (restockKind === 'bundle_pro_plus_sku') {
          row = await grantMembershipLocked(env, row, nowIso, {
            targetFulfillment: 'PENDING_FULFILLMENT',
            bundle: true,
            bundleTargetSku: restockMeta?.bundleTargetSku || '',
          });
        } else {
          row = await allocateStockLocked(env, row, 'admin', ctx);
        }
        reallocatedFromRestock = row.fulfillment_status !== before;
        if (row.fulfillment_status === 'WAIT_RESTOCK') {
          const availableRow = await dbFirst<{ total: number }>(
            env,
            `SELECT COUNT(*) AS total FROM store_stock_codes WHERE sku_id = ? AND status = 'AVAILABLE'`,
            row.sku_id
          );
          throw new ApiError(
            409,
            'STOCK_NOT_READY',
            `库存不足待补发：需要 ${row.quantity} 条，当前可用 ${availableRow ? Number(availableRow.total) : 0} 条，尚不能开始履约`
          );
        }
      }
      // 直发卡密/年卡补发在重新分配时已直接完成，记录 start 幂等回执，避免重复扣减
      if (reallocatedFromRestock && row.fulfillment_status === 'COMPLETED') {
        try {
          await insertEvent(env, {
            orderId,
            action: 'start',
            requestId,
            note,
            actor: 'admin',
            fromStatus: 'PAID',
            toStatus: 'PAID',
            fromFulfillment: 'WAIT_RESTOCK',
            toFulfillment: 'COMPLETED',
            detail: { reallocatedFromRestock: true, settledByAllocation: true },
            createdAt: nowIso,
          });
        } catch (error) {
          if (isUniqueConstraintError(error)) {
            const raced = await findEventByRequestId(env, requestId);
            if (raced) return idempotentFulfillResponse(env, raced, orderId, action);
          }
          throw error;
        }
        await syncKvOrderFromStore(env, orderId);
        return reloadAdminView(env, orderId, action, requestId);
      }
      if (row.fulfillment_status !== 'PENDING_FULFILLMENT') {
        throw new ApiError(409, 'INVALID_STATE', '仅待履约订单可以开始履约');
      }
      const updateResult = await dbRun(
        env,
        `UPDATE store_orders
         SET fulfillment_status = 'IN_PROGRESS', updated_at = ?
         WHERE order_id = ? AND status = 'PAID' AND fulfillment_status = 'PENDING_FULFILLMENT'`,
        nowIso,
        orderId
      );
      if (changesOf(updateResult) !== 1) {
        throw new ApiError(409, 'INVALID_STATE', '订单履约状态已变化，请刷新后重试');
      }
      try {
        await insertEvent(env, {
          orderId,
          action: 'start',
          requestId,
          note,
          actor: 'admin',
          fromStatus: 'PAID',
          toStatus: 'PAID',
          fromFulfillment: 'PENDING_FULFILLMENT',
          toFulfillment: 'IN_PROGRESS',
          detail: reallocatedFromRestock ? { reallocatedFromRestock: true } : undefined,
          createdAt: nowIso,
        });
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          const raced = await findEventByRequestId(env, requestId);
          if (raced) return idempotentFulfillResponse(env, raced, orderId, action);
        }
        throw error;
      }
      return reloadAdminView(env, orderId, action, requestId);
    }

    if (action === 'complete') {
      if (row.status !== 'PAID') {
        throw new ApiError(409, 'ORDER_NOT_PAID', '订单尚未核款/支付，不能完成履约');
      }
      if (row.fulfillment_status === 'COMPLETED') {
        throw new ApiError(409, 'ALREADY_COMPLETED', '订单履约已完成');
      }
      if (row.fulfillment_status === 'AFTER_SALE' || row.fulfillment_status === 'REVOKED') {
        throw new ApiError(409, 'INVALID_STATE', '当前订单处于售后/撤销状态，不能完成履约');
      }
      // 必须先 start 进入 IN_PROGRESS，禁止跳过实际分派直接完工（也不在此自动扣库存/发凭证）
      if (row.fulfillment_status !== 'IN_PROGRESS') {
        throw new ApiError(
          409,
          'INVALID_STATE',
          '订单尚未分派（需先 start 进入 IN_PROGRESS），禁止直接完成履约'
        );
      }
      const updateResult = await dbRun(
        env,
        `UPDATE store_orders
         SET fulfillment_status = 'COMPLETED',
             delivered_at = ?,
             fulfillment_note = CASE
               WHEN ? = '' THEN fulfillment_note
               WHEN fulfillment_note IS NULL OR fulfillment_note = '' THEN ?
               ELSE fulfillment_note || char(10) || ?
             END,
             updated_at = ?
         WHERE order_id = ? AND status = 'PAID' AND fulfillment_status = 'IN_PROGRESS'`,
        nowIso,
        note || '',
        note || '',
        note || '',
        nowIso,
        orderId
      );
      if (changesOf(updateResult) !== 1) {
        throw new ApiError(409, 'INVALID_STATE', '订单履约状态已变化，请刷新后重试');
      }
      try {
        await insertEvent(env, {
          orderId,
          action: 'complete',
          requestId,
          note,
          actor: 'admin',
          fromStatus: 'PAID',
          toStatus: 'PAID',
          fromFulfillment: 'IN_PROGRESS',
          toFulfillment: 'COMPLETED',
          detail: { reissuedFromRestock: false },
          createdAt: nowIso,
        });
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          const raced = await findEventByRequestId(env, requestId);
          if (raced) return idempotentFulfillResponse(env, raced, orderId, action);
        }
        throw error;
      }
      await syncKvOrderFromStore(env, orderId);
      return reloadAdminView(env, orderId, action, requestId);
    }

    // action === 'after_sale'
    if (row.status !== 'PAID') {
      throw new ApiError(409, 'ORDER_NOT_PAID', '仅已核款/已支付订单可登记售后');
    }
    if (row.fulfillment_status === 'AFTER_SALE') {
      throw new ApiError(409, 'ALREADY_AFTER_SALE', '订单已处于售后状态');
    }
    if (row.fulfillment_status === 'REVOKED') {
      throw new ApiError(409, 'INVALID_STATE', '订单已撤销，不能登记售后');
    }
    const fromFulfillment = row.fulfillment_status;
    const updateResult = await dbRun(
      env,
      `UPDATE store_orders
       SET fulfillment_status = 'AFTER_SALE', after_sale_at = ?, updated_at = ?
       WHERE order_id = ? AND status = 'PAID'
         AND fulfillment_status NOT IN ('AFTER_SALE', 'REVOKED')`,
      nowIso,
      nowIso,
      orderId
    );
    if (changesOf(updateResult) !== 1) {
      throw new ApiError(409, 'INVALID_STATE', '订单状态已变化，请刷新后重试');
    }
    try {
      await insertEvent(env, {
        orderId,
        action: 'after_sale',
        requestId,
        note,
        actor: 'admin',
        fromStatus: 'PAID',
        toStatus: 'PAID',
        fromFulfillment,
        toFulfillment: 'AFTER_SALE',
        createdAt: nowIso,
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const raced = await findEventByRequestId(env, requestId);
        if (raced) return idempotentFulfillResponse(env, raced, orderId, action);
      }
      throw error;
    }
    return reloadAdminView(env, orderId, action, requestId);
  });
}

/* -------------------------------------------------------------------------- */
/* 退款 / 撤权 / 关单镜像                                                       */
/* -------------------------------------------------------------------------- */

async function revokeAllOrderItemLines(env: Env, orderId: string, nowIso: string): Promise<void> {
  if (!(await isOrderItemsSchemaReady(env))) return;
  try {
    await dbRun(
      env,
      `UPDATE store_order_items SET fulfillment_status = 'REVOKED'
       WHERE order_id = ? AND fulfillment_status <> 'REVOKED'`,
      orderId
    );
  } catch {
    // ignore
  }
}

async function releaseOrderCouponOnce(env: Env, orderId: string, nowIso: string): Promise<void> {
  try {
    const meta = await loadOrderMetaSafe(env, orderId);
    const code = meta?.couponCode ? normalizeCouponCode(meta.couponCode) : '';
    if (!code) return;
    const released = await findEventByRequestId(env, `coupon_release:${orderId}`);
    if (released) return;
    await releaseCouponRedemption(env, code, nowIso);
    await insertEvent(env, {
      orderId,
      action: 'coupon_released',
      requestId: `coupon_release:${orderId}`,
      note: `优惠券 ${code} 已回退`,
      actor: 'system',
      detail: { couponCode: code },
      createdAt: nowIso,
    });
  } catch {
    // ignore
  }
}

async function applyRefundToStoreRowLocked(
  env: Env,
  row: StoreOrderRow,
  input: {
    amountCents: number;
    refundedAmountCents: number;
    full: boolean;
    outRequestNo: string;
    reason: string;
  }
): Promise<void> {
  const nowIso = new Date().toISOString();
  const eventRequestId = `refund:${input.outRequestNo}`;
  const already = await findEventByRequestId(env, eventRequestId);
  if (already && already.order_id !== row.order_id) {
    throw new ApiError(409, 'REQUEST_ID_CONFLICT', '退款请求号已用于其他订单');
  }
  if (input.full) {
    await dbRun(
      env,
      `UPDATE store_orders
       SET status = 'REFUNDED',
           refunded_amount_cents = CASE WHEN refunded_amount_cents < ? THEN ? ELSE refunded_amount_cents END,
           refunded_at = COALESCE(refunded_at, ?),
           updated_at = ?
       WHERE order_id = ?`,
      input.refundedAmountCents,
      input.refundedAmountCents,
      nowIso,
      nowIso,
      row.order_id
    );
    await revokeMembershipLocked(env, row.order_id, input.reason || '订单退款，会员权益已撤销', nowIso);
    await revokeAllOrderItemLines(env, row.order_id, nowIso);
    await releaseOrderCouponOnce(env, row.order_id, nowIso);
    await releaseQuotaReservationsForOrder(env, row.order_id, nowIso);
  } else {
    await dbRun(
      env,
      `UPDATE store_orders
       SET refunded_amount_cents = CASE WHEN refunded_amount_cents < ? THEN ? ELSE refunded_amount_cents END,
           updated_at = ?
       WHERE order_id = ?`,
      input.refundedAmountCents,
      input.refundedAmountCents,
      nowIso,
      row.order_id
    );
  }
  if (!already) {
    try {
      await insertEvent(env, {
        orderId: row.order_id,
        action: input.full ? 'refund' : 'refund_partial',
        requestId: eventRequestId,
        note: input.reason || '',
        actor: 'system',
        fromStatus: row.status,
        toStatus: input.full ? 'REFUNDED' : row.status,
        detail: {
          outRequestNo: input.outRequestNo,
          amount: formatCents(input.amountCents),
          amountCents: input.amountCents,
          refundedAmountCents: input.refundedAmountCents,
          full: input.full,
          reason: input.reason || '',
        },
        createdAt: nowIso,
      });
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
    }
  }
}

/**
 * 旧在线退款接口（/api/admin/orders/refund、refund-query）成功后同步 D1：
 * 累计退款金额；全额退款置 REFUNDED 并撤销年卡权益。
 */
export async function onLegacyStoreOrderRefund(
  env: Env,
  input: {
    orderId: string;
    amountCents: number;
    refundedAmountCents: number;
    full: boolean;
    outRequestNo: string;
    reason: string;
  }
): Promise<void> {
  if (!isStoreDbEnabled(env) || !VALID_ORDER_ID.test(input.orderId)) return;
  await withKeyLock(`store-order:${input.orderId}`, async () => {
    const row = await loadOrderRow(env, input.orderId);
    if (!row || row.kind !== 'online') return;
    if (input.full && row.status === 'REFUNDED') {
      // 幂等：重复调用只补做撤权（若此前遗漏）
      const idemNow = new Date().toISOString();
      await revokeMembershipLocked(env, row.order_id, input.reason || '订单退款，会员权益已撤销', idemNow);
      await releaseQuotaReservationsForOrder(env, row.order_id, idemNow);
      await syncKvOrderFromStore(env, input.orderId);
      return;
    }
    await applyRefundToStoreRowLocked(env, row, input);
    await syncKvOrderFromStore(env, input.orderId);
  });
}

/** 旧在线关单成功后同步 D1（仅 PENDING 在线订单）；closedAt 与 KV 关单时间保持一致 */
export async function onLegacyStoreOrderClosed(env: Env, orderId: string, closedAt?: string): Promise<void> {
  if (!isStoreDbEnabled(env) || !VALID_ORDER_ID.test(orderId)) return;
  await withKeyLock(`store-order:${orderId}`, async () => {
    const row = await loadOrderRow(env, orderId);
    if (!row || row.kind !== 'online' || row.status !== 'PENDING') return;
    const nowIso = closedAt || new Date().toISOString();
    const result = await dbRun(
      env,
      `UPDATE store_orders
       SET status = 'CLOSED', closed_at = ?, updated_at = ?
       WHERE order_id = ? AND status = 'PENDING'`,
      nowIso,
      nowIso,
      orderId
    );
    if (changesOf(result) === 1) {
      await revokeMembershipLocked(env, orderId, '订单已关闭，会员权益已撤销', nowIso);
      await revokeAllOrderItemLines(env, orderId, nowIso);
      await releaseOrderCouponOnce(env, orderId, nowIso);
      await releaseQuotaReservationsForOrder(env, orderId, nowIso);
      await insertEvent(env, {
        orderId,
        action: 'closed',
        note: '订单已关闭',
        actor: 'system',
        fromStatus: 'PENDING',
        toStatus: 'CLOSED',
        createdAt: nowIso,
      });
    }
  });
}

/**
 * 人工订单退款（旧 /api/admin/orders/refund 在 KV 无订单时回退到 D1 人工订单）。
 * 人工订单无线上支付网关，退款为人工线下退回，仅在服务端登记并撤销年卡权益。
 */
export async function refundManualStoreOrder(
  env: Env,
  input: {
    orderId: string;
    rawAmount: unknown;
    reason: string;
    explicitOutRequestNo: string;
  }
): Promise<Record<string, unknown>> {
  requireStoreDb(env);
  return withKeyLock(`store-order:${input.orderId}`, async () => {
    const row = await loadOrderRow(env, input.orderId);
    if (!row || row.kind !== 'manual') {
      throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
    }
    const paidCents =
      typeof row.paid_amount_cents === 'number' ? Number(row.paid_amount_cents) : Number(row.amount_cents);
    const refundedCents = Number(row.refunded_amount_cents) || 0;
    const remainingCents = paidCents - refundedCents;

    // 幂等重放优先于状态/剩余金额校验：同一 outRequestNo 已登记过退款则直接返回原回执，不重复退款/撤权
    if (input.explicitOutRequestNo) {
      const replayEvent = await findEventByRequestId(env, `refund:${input.explicitOutRequestNo}`);
      if (replayEvent) {
        if (replayEvent.order_id !== row.order_id) {
          throw new ApiError(409, 'REQUEST_ID_CONFLICT', '退款请求号已用于其他订单');
        }
        const detail = (parseDetail(replayEvent.detail_json) ?? {}) as {
          amount?: string;
          amountCents?: number;
          reason?: string;
        };
        const storedCents =
          typeof detail.amountCents === 'number' && Number.isFinite(detail.amountCents) && detail.amountCents > 0
            ? detail.amountCents
            : Math.max(0, refundedCents);
        const storedAmount = detail.amount || formatCents(storedCents);
        const currentRefunded = Number(row.refunded_amount_cents) || 0;
        return {
          ok: true,
          orderNo: row.order_id,
          outRequestNo: input.explicitOutRequestNo,
          refundAmount: storedAmount,
          refundedAmount: formatCents(currentRefunded),
          remainingRefundable: formatCents(Math.max(0, paidCents - currentRefunded)),
          refundStatus: 'SUCCESS',
          fundChange: 'Y',
          status: row.status,
          mode: row.mode,
          idempotent: true,
          refund: {
            outRequestNo: input.explicitOutRequestNo,
            amount: storedAmount,
            amountCents: storedCents,
            reason: detail.reason ?? replayEvent.note ?? '',
            status: 'SUCCESS',
            fundChange: 'Y',
            refundFee: storedAmount,
            tradeNo: row.trade_no || '',
            mode: row.mode,
            createdAt: replayEvent.created_at,
            updatedAt: replayEvent.created_at,
          },
        };
      }
    }

    if (row.status !== 'PAID') {
      throw new ApiError(409, 'ORDER_NOT_REFUNDABLE', '仅已核款订单可申请退款');
    }
    if (remainingCents <= 0) {
      throw new ApiError(409, 'ALREADY_REFUNDED', '订单已全额退款');
    }
    let amountCents: number;
    if (input.rawAmount === undefined || input.rawAmount === null || input.rawAmount === '') {
      amountCents = remainingCents;
    } else {
      const parsed = parseAmountToCents(input.rawAmount);
      if (parsed === null || parsed <= 0) {
        throw new ApiError(400, 'INVALID_REFUND_AMOUNT', '退款金额必须为大于 0 且最多两位小数的数值');
      }
      amountCents = parsed;
    }
    if (amountCents > remainingCents) {
      throw new ApiError(
        400,
        'REFUND_AMOUNT_EXCEEDED',
        `退款金额不能超过剩余可退金额 ${formatCents(remainingCents)}`
      );
    }
    const refundAmount = formatCents(amountCents);
    let outRequestNo = input.explicitOutRequestNo;
    if (!outRequestNo) outRequestNo = `RF${input.orderId}${randomHex(3).toUpperCase()}`;

    const newRefundedCents = refundedCents + amountCents;
    const full = newRefundedCents >= paidCents;
    const nowIso = new Date().toISOString();
    await applyRefundToStoreRowLocked(env, row, {
      amountCents,
      refundedAmountCents: newRefundedCents,
      full,
      outRequestNo,
      reason: input.reason,
    });
    const fresh = await loadOrderRow(env, row.order_id);
    const finalRow = fresh ?? row;
    const record = {
      outRequestNo,
      amount: refundAmount,
      amountCents,
      reason: input.reason,
      status: 'SUCCESS',
      fundChange: 'Y',
      refundFee: refundAmount,
      tradeNo: row.trade_no || '',
      mode: row.mode,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    return {
      ok: true,
      orderNo: row.order_id,
      outRequestNo,
      refundAmount,
      refundedAmount: formatCents(newRefundedCents),
      remainingRefundable: formatCents(Math.max(0, paidCents - newRefundedCents)),
      refundStatus: 'SUCCESS',
      fundChange: 'Y',
      status: full ? 'REFUNDED' : finalRow.status,
      mode: row.mode,
      refund: record,
    };
  });
}

/**
 * 关闭 D1 人工待核款订单（POST /api/admin/orders/close 在 KV 无订单时的 D1 回退）。
 * - 仅 kind='manual' 且 status='PENDING' 可关闭；
 * - 已支付 / 已退款返回 409 ORDER_PAID；已关闭幂等返回 alreadyClosed=true；
 * - 非人工订单或不存在返回 null（由调用方继续按 404 处理）。
 */
export async function closeManualStoreOrder(
  env: Env,
  input: { orderId: string; reason?: string }
): Promise<Record<string, unknown> | null> {
  if (!isStoreDbEnabled(env) || !VALID_ORDER_ID.test(input.orderId)) return null;
  return withKeyLock(`store-order:${input.orderId}`, async () => {
    const row = await loadOrderRow(env, input.orderId);
    if (!row || row.kind !== 'manual') return null;
    if (row.status === 'PAID' || row.status === 'REFUNDED') {
      throw new ApiError(409, 'ORDER_PAID', '已支付订单不能关闭，请使用退款接口');
    }
    if (row.status === 'CLOSED') {
      return {
        ok: true,
        orderNo: row.order_id,
        status: 'CLOSED',
        closedAt: row.closed_at || '',
        alreadyClosed: true,
        mode: row.mode || 'manual',
      };
    }
    const nowIso = new Date().toISOString();
    const note = sanitizeText(input.reason ?? '', 256) || '管理员关闭人工订单';
    const result = await dbRun(
      env,
      `UPDATE store_orders SET status = 'CLOSED', closed_at = ?, updated_at = ?
       WHERE order_id = ? AND kind = 'manual' AND status = 'PENDING'`,
      nowIso,
      nowIso,
      row.order_id
    );
    if (changesOf(result) !== 1) {
      throw new ApiError(409, 'INVALID_STATE', '订单状态已变化，请刷新后重试');
    }
    await revokeMembershipLocked(env, row.order_id, note, nowIso);
    await releaseQuotaReservationsForOrder(env, row.order_id, nowIso);
    await insertEvent(env, {
      orderId: row.order_id,
      action: 'closed',
      requestId: null,
      note,
      actor: 'admin',
      fromStatus: 'PENDING',
      toStatus: 'CLOSED',
      fromFulfillment: row.fulfillment_status,
      toFulfillment: row.fulfillment_status,
      createdAt: nowIso,
    });
    return {
      ok: true,
      orderNo: row.order_id,
      status: 'CLOSED',
      closedAt: nowIso,
      alreadyClosed: false,
      mode: row.mode || 'manual',
    };
  });
}

/* -------------------------------------------------------------------------- */
/* 管理端：会员停权 / 恢复（POST /api/store/admin/memberships/:id/status）       */
/* -------------------------------------------------------------------------- */

/**
 * 管理员一键停权或恢复商店会员权益：
 * - status: 'revoked' | 'active'（不区分大小写）
 * - reason: 可选停权/恢复原因（≤256 字符）
 * - 停权立即失效并写入 store_order_events 审计；
 * - 恢复要求关联订单仍为 PAID（已退款订单不可直接恢复），恢复后若未过期立即生效。
 */
export async function adminUpdateMembershipStatus(
  env: Env,
  rawMembershipId: unknown,
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  requireStoreDb(env);
  const membershipId = parseOrderIdField(rawMembershipId, 'MISSING_MEMBERSHIP_ID');

  const rawStatus = typeof body.status === 'string' ? body.status.trim().toLowerCase() : '';
  if (rawStatus !== 'revoked' && rawStatus !== 'active') {
    throw new ApiError(400, 'INVALID_STATUS', "status 仅支持 'revoked' 或 'active'");
  }
  const targetStatus = rawStatus as 'revoked' | 'active';

  let reason = '';
  if (body.reason !== undefined && body.reason !== null) {
    if (typeof body.reason !== 'string') {
      throw new ApiError(400, 'INVALID_REASON', 'reason 必须为字符串');
    }
    reason = sanitizeText(body.reason, 256);
  }

  return withKeyLock(`store-order:${membershipId}`, async () => {
    const existing = await loadMembershipRow(env, membershipId);
    if (!existing) {
      throw new ApiError(404, 'MEMBERSHIP_NOT_FOUND', '未找到对应的商店会员记录');
    }
    const order = await loadOrderRow(env, membershipId);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const computeEffective = (
      m: StoreMembershipRow,
      o: StoreOrderRow | null
    ): { active: boolean; status: 'active' | 'revoked' | 'expired'; statusCode: 'ACTIVE' | 'REVOKED' | 'EXPIRED' } => {
      const revoked = Boolean(m.revoked_at) || Number(m.active) !== 1;
      const expiresMs = Date.parse(m.expires_at);
      const expired = Number.isFinite(expiresMs) && expiresMs <= nowMs;
      if (revoked) return { active: false, status: 'revoked', statusCode: 'REVOKED' };
      if (expired) return { active: false, status: 'expired', statusCode: 'EXPIRED' };
      if (o && o.status !== 'PAID') return { active: false, status: 'revoked', statusCode: 'REVOKED' };
      return { active: true, status: 'active', statusCode: 'ACTIVE' };
    };

    const before = computeEffective(existing, order);

    if (targetStatus === 'revoked') {
      const effectiveReason = reason || '管理员停权';
      await dbRun(
        env,
        `UPDATE store_memberships
         SET active = 0,
             revoked_at = COALESCE(revoked_at, ?),
             revoke_reason = ?,
             updated_at = ?
         WHERE order_id = ?`,
        nowIso,
        effectiveReason,
        nowIso,
        membershipId
      );
      await insertEvent(env, {
        orderId: membershipId,
        action: 'admin_revoke_membership',
        note: effectiveReason,
        actor: 'admin',
        detail: {
          membershipId,
          fromStatus: before.status,
          toStatus: 'revoked',
          reason: effectiveReason,
          revokedAt: existing.revoked_at || nowIso,
        },
        createdAt: nowIso,
      });
    } else {
      if (order && order.status !== 'PAID') {
        throw new ApiError(
          409,
          'ORDER_NOT_PAID',
          '该会员关联订单未处于已支付状态（如已退款/已关闭），无法直接恢复会员权益'
        );
      }
      const effectiveReason = reason || '管理员恢复会员权益';
      await dbRun(
        env,
        `UPDATE store_memberships
         SET active = 1,
             revoked_at = NULL,
             revoke_reason = NULL,
             updated_at = ?
         WHERE order_id = ?`,
        nowIso,
        membershipId
      );
      const afterPreview = computeEffective(
        { ...existing, active: 1, revoked_at: null, revoke_reason: null, updated_at: nowIso },
        order
      );
      await insertEvent(env, {
        orderId: membershipId,
        action: 'admin_restore_membership',
        note: effectiveReason,
        actor: 'admin',
        detail: {
          membershipId,
          fromStatus: before.status,
          toStatus: afterPreview.status,
          reason: effectiveReason,
          restoredAt: nowIso,
        },
        createdAt: nowIso,
      });
    }

    const updated = (await loadMembershipRow(env, membershipId)) ?? existing;
    const after = computeEffective(updated, order);
    const quota = await computeMemberQuota(env, membershipId, nowMs);

    return {
      ok: true,
      membershipId,
      orderId: membershipId,
      active: after.active,
      status: after.status,
      statusCode: after.statusCode,
      startsAt: updated.starts_at,
      expiresAt: updated.expires_at,
      revokedAt: updated.revoked_at ?? null,
      revokeReason: updated.revoke_reason ?? null,
      monthlyUsed: quota.monthlyUsed,
      monthlyLimit: quota.monthlyLimit,
      monthlyRemaining: quota.monthlyRemaining,
      annualUsed: quota.annualUsed,
      annualLimit: quota.annualLimit,
      annualRemaining: quota.annualRemaining,
      quota,
      updatedAt: updated.updated_at,
    };
  });
}

/* -------------------------------------------------------------------------- */
/* 健康检查辅助                                                                */
/* -------------------------------------------------------------------------- */

export function getStoreHealthInfo(env: Env): Record<string, unknown> {
  const dbEnabled = isStoreDbEnabled(env);
  const confirmed = getConfirmedOnlineSkus(env);
  return {
    dbConfigured: dbEnabled,
    online: {
      publicFlag: isPublicStoreOnlineFlagOn(env),
      allowlistEnforced: requiresOnlineSkuAllowlist(env),
      confirmedSkus: confirmed,
      enabled: dbEnabled && isPublicStoreOnlineFlagOn(env) && confirmed.length > 0,
    },
    simulationAllowed: !isProductionEnvironment(env),
    productionLock: isProductionEnvironment(env),
    memberDurationDays: getMemberDurationDays(env),
  };
}

/** 供测试/集成方读取的订单行（不含 query_token 之外的操作接口）暂不额外导出 */
export type { CatalogItem };
