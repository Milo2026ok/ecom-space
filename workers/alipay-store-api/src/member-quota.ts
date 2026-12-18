/**
 * 商店会员享权额度与订单会员计价追踪模块（0006_member_quota_and_checkout.sql）
 * ---------------------------------------------------------------------------
 * 职责：
 *  - 读取 store_settings 中的会员享权月限（默认 3）与年限（默认 18，0 表示不限）
 *  - 按 Asia/Shanghai（UTC+8）自然月与会员年度周期（membership_id）精确统计享权单数：
 *      * 仅统计实际按会员价计费的商店商品订单（排除 store-pro 会员卡本身；
 *        包含非会员「顺手加购年度会员 + 商品」组合单）
 *      * 计入状态：PAID（非 REVOKED）+ PENDING（未超时/未关闭/未退款）
 *      * CLOSED / REFUNDED / 超时 PENDING 订单自动不计入（立即释放额度）
 *  - 兼容存量库：0006 表尚未应用或历史旧单无 store_order_member_pricing 记录时，
 *    自动回退读取 store_orders.member_priced / member_proof_order_id
 *  - 逐单写入与批量读取 store_order_member_pricing
 *
 * 依赖层级：仅依赖 types / errors / catalog / store-access，避免循环依赖。
 */

import type { D1PreparedStatement, Env } from './types.ts';
import { ApiError } from './errors.ts';

/* -------------------------------------------------------------------------- */
/* 常量与类型                                                                  */
/* -------------------------------------------------------------------------- */

export const SETTING_KEY_MEMBER_MONTHLY_LIMIT = 'member_monthly_order_limit';
export const SETTING_KEY_MEMBER_ANNUAL_LIMIT = 'member_annual_order_limit';

export const DEFAULT_MEMBER_MONTHLY_ORDER_LIMIT = 3;
export const DEFAULT_MEMBER_ANNUAL_ORDER_LIMIT = 18;
export const MAX_MEMBER_ORDER_LIMIT = 10000;

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const VALID_ORDER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export type QuotaExceededType = 'monthly' | 'annual' | null;
export type QuotaFallbackReason = 'monthly_limit' | 'annual_limit' | null;
export type PricingTier = 'member' | 'non_member';

export interface MemberQuotaLimits {
  monthlyLimit: number;
  annualLimit: number;
}

export interface MemberQuotaSummary {
  monthlyUsed: number;
  monthlyLimit: number;
  monthlyRemaining: number | null;
  annualUsed: number;
  annualLimit: number;
  annualRemaining: number | null;
  eligible: boolean;
  exceededType: QuotaExceededType;
}

export interface ShanghaiMonthWindow {
  /** YYYY-MM（Asia/Shanghai） */
  monthKey: string;
  startMs: number;
  endMs: number;
  startIso: string;
  endIso: string;
}

export interface StoreOrderMemberPricingRow {
  order_id: string;
  member_pricing_applied: number;
  membership_id: string | null;
  bundle_membership_included: number;
  quota_fallback_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface OrderMemberPricingWrite {
  orderId: string;
  memberPricingApplied: boolean;
  membershipId: string | null;
  bundleMembershipIncluded: boolean;
  quotaFallbackReason: QuotaFallbackReason;
  timestamp?: string;
}

/* -------------------------------------------------------------------------- */
/* 0006 表结构就绪检测（WeakMap 缓存，兼容未跑 0006 的旧测试库）                  */
/* -------------------------------------------------------------------------- */

const memberPricingTableReadyCache = new WeakMap<object, boolean>();

function normalizeBind(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

export async function isMemberPricingSchemaReady(env: Env): Promise<boolean> {
  const db = env && env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') return false;
  if (memberPricingTableReadyCache.get(db as unknown as object)) return true;
  try {
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS total FROM sqlite_master
         WHERE type = 'table' AND name = 'store_order_member_pricing'`
      )
      .bind()
      .first<{ total: number }>();
    const ok = Number(row?.total ?? 0) >= 1;
    if (ok) memberPricingTableReadyCache.set(db as unknown as object, true);
    return ok;
  } catch {
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/* 时区窗口（Asia/Shanghai，UTC+8，无夏令时）                                   */
/* -------------------------------------------------------------------------- */

export function getShanghaiMonthWindow(nowMs: number = Date.now()): ShanghaiMonthWindow {
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const shanghaiDate = new Date(safeNow + SHANGHAI_OFFSET_MS);
  const year = shanghaiDate.getUTCFullYear();
  const month = shanghaiDate.getUTCMonth(); // 0..11
  const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
  const startMs = Date.UTC(year, month, 1, 0, 0, 0, 0) - SHANGHAI_OFFSET_MS;
  const endMs = Date.UTC(year, month + 1, 1, 0, 0, 0, 0) - SHANGHAI_OFFSET_MS;
  return {
    monthKey,
    startMs,
    endMs,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
  };
}

/* -------------------------------------------------------------------------- */
/* 读取限额配置                                                                */
/* -------------------------------------------------------------------------- */

function parseStoredLimit(valueJson: unknown, fallback: number): number {
  if (typeof valueJson !== 'string' || !valueJson.trim()) return fallback;
  try {
    const parsed = JSON.parse(valueJson);
    if (typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= MAX_MEMBER_ORDER_LIMIT) {
      return parsed;
    }
  } catch {
    // fallthrough
  }
  return fallback;
}

export async function getMemberQuotaLimits(env: Env): Promise<MemberQuotaLimits> {
  const limits: MemberQuotaLimits = {
    monthlyLimit: DEFAULT_MEMBER_MONTHLY_ORDER_LIMIT,
    annualLimit: DEFAULT_MEMBER_ANNUAL_ORDER_LIMIT,
  };
  const db = env && env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') return limits;
  try {
    const result = await db
      .prepare('SELECT key, value_json FROM store_settings WHERE key IN (?, ?)')
      .bind(SETTING_KEY_MEMBER_MONTHLY_LIMIT, SETTING_KEY_MEMBER_ANNUAL_LIMIT)
      .all<{ key: string; value_json: string }>();
    const rows = Array.isArray(result?.results) ? result.results : [];
    for (const row of rows) {
      if (row.key === SETTING_KEY_MEMBER_MONTHLY_LIMIT) {
        limits.monthlyLimit = parseStoredLimit(row.value_json, DEFAULT_MEMBER_MONTHLY_ORDER_LIMIT);
      } else if (row.key === SETTING_KEY_MEMBER_ANNUAL_LIMIT) {
        limits.annualLimit = parseStoredLimit(row.value_json, DEFAULT_MEMBER_ANNUAL_ORDER_LIMIT);
      }
    }
  } catch {
    return limits;
  }
  return limits;
}

/* -------------------------------------------------------------------------- */
/* 额度汇总计算                                                                */
/* -------------------------------------------------------------------------- */

export function buildQuotaSummary(
  monthlyUsed: number,
  annualUsed: number,
  limits: MemberQuotaLimits
): MemberQuotaSummary {
  const safeMonthlyUsed = Math.max(0, Math.floor(Number(monthlyUsed) || 0));
  const safeAnnualUsed = Math.max(0, Math.floor(Number(annualUsed) || 0));
  const monthlyLimit = Math.max(0, Math.floor(Number(limits.monthlyLimit) || 0));
  const annualLimit = Math.max(0, Math.floor(Number(limits.annualLimit) || 0));

  const monthlyRemaining = monthlyLimit > 0 ? Math.max(0, monthlyLimit - safeMonthlyUsed) : null;
  const annualRemaining = annualLimit > 0 ? Math.max(0, annualLimit - safeAnnualUsed) : null;

  const annualExceeded = annualLimit > 0 && safeAnnualUsed >= annualLimit;
  const monthlyExceeded = monthlyLimit > 0 && safeMonthlyUsed >= monthlyLimit;

  // 若同时触发年上限与月上限，优先返回 annual（跨月也无法恢复）
  let exceededType: QuotaExceededType = null;
  if (annualExceeded) exceededType = 'annual';
  else if (monthlyExceeded) exceededType = 'monthly';

  return {
    monthlyUsed: safeMonthlyUsed,
    monthlyLimit,
    monthlyRemaining,
    annualUsed: safeAnnualUsed,
    annualLimit,
    annualRemaining,
    eligible: exceededType === null,
    exceededType,
  };
}

export function quotaFallbackReasonFromQuota(quota: MemberQuotaSummary | null | undefined): QuotaFallbackReason {
  if (!quota || quota.eligible) return null;
  return quota.exceededType === 'annual' ? 'annual_limit' : 'monthly_limit';
}

interface QuotaCandidateRow {
  order_id: string;
  sku_id: string;
  status: string;
  fulfillment_status: string;
  created_at: string;
  expires_at: string | null;
  effective_membership_id: string | null;
}

function isOrderConsumingQuota(row: QuotaCandidateRow, nowMs: number): boolean {
  if (!row || row.sku_id === 'store-pro') return false;
  if (row.status === 'PAID') {
    return row.fulfillment_status !== 'REVOKED';
  }
  if (row.status === 'PENDING') {
    if (row.expires_at && row.expires_at.trim()) {
      const expiresMs = Date.parse(row.expires_at);
      if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
        return false;
      }
    }
    return true;
  }
  return false;
}

/** 批量统计多个 membershipId 的月度/年度享权已用单数（避免后台列表 N+1 查询） */
export async function computeMemberQuotasBatch(
  env: Env,
  membershipIds: string[],
  nowMs: number = Date.now(),
  limitsOverride?: MemberQuotaLimits
): Promise<Map<string, MemberQuotaSummary>> {
  const uniqueIds = Array.from(
    new Set(
      (Array.isArray(membershipIds) ? membershipIds : []).filter(
        (id): id is string => typeof id === 'string' && VALID_ORDER_ID_RE.test(id)
      )
    )
  );
  const limits = limitsOverride ?? (await getMemberQuotaLimits(env));
  const map = new Map<string, MemberQuotaSummary>();
  if (uniqueIds.length === 0) return map;

  const counters = new Map<string, { monthly: number; annual: number }>();
  for (const id of uniqueIds) {
    counters.set(id, { monthly: 0, annual: 0 });
  }

  const db = env && env.STORE_DB;
  if (db && typeof db.prepare === 'function') {
    const window = getShanghaiMonthWindow(nowMs);
    const hasPricingTable = await isMemberPricingSchemaReady(env);
    const chunkSize = 100;
    for (let i = 0; i < uniqueIds.length; i += chunkSize) {
      const chunk = uniqueIds.slice(i, i + chunkSize);
      const placeholders = chunk.map(() => '?').join(',');
      let rows: QuotaCandidateRow[] = [];
      try {
        if (hasPricingTable) {
          const result = await db
            .prepare(
              `SELECT o.order_id,
                      o.sku_id,
                      o.status,
                      o.fulfillment_status,
                      o.created_at,
                      o.expires_at,
                      COALESCE(mp.membership_id, o.member_proof_order_id) AS effective_membership_id
               FROM store_orders o
               LEFT JOIN store_order_member_pricing mp ON mp.order_id = o.order_id
               WHERE o.sku_id <> 'store-pro'
                 AND o.status IN ('PAID', 'PENDING')
                 AND (
                   (mp.order_id IS NOT NULL AND mp.member_pricing_applied = 1 AND mp.membership_id IN (${placeholders}))
                   OR
                   (mp.order_id IS NULL AND o.member_priced = 1 AND o.member_proof_order_id IN (${placeholders}))
                 )`
            )
            .bind(...chunk, ...chunk)
            .all<QuotaCandidateRow>();
          rows = Array.isArray(result?.results) ? result.results : [];
        } else {
          const result = await db
            .prepare(
              `SELECT o.order_id,
                      o.sku_id,
                      o.status,
                      o.fulfillment_status,
                      o.created_at,
                      o.expires_at,
                      o.member_proof_order_id AS effective_membership_id
               FROM store_orders o
               WHERE o.sku_id <> 'store-pro'
                 AND o.status IN ('PAID', 'PENDING')
                 AND o.member_priced = 1
                 AND o.member_proof_order_id IN (${placeholders})`
            )
            .bind(...chunk)
            .all<QuotaCandidateRow>();
          rows = Array.isArray(result?.results) ? result.results : [];
        }
      } catch {
        rows = [];
      }

      for (const row of rows) {
        if (!isOrderConsumingQuota(row, nowMs)) continue;
        const mId = String(row.effective_membership_id ?? '');
        const counter = counters.get(mId);
        if (!counter) continue;
        counter.annual += 1;
        const createdMs = Date.parse(String(row.created_at ?? ''));
        if (Number.isFinite(createdMs) && createdMs >= window.startMs && createdMs < window.endMs) {
          counter.monthly += 1;
        }
      }
    }
  }

  for (const [id, counter] of counters.entries()) {
    map.set(id, buildQuotaSummary(counter.monthly, counter.annual, limits));
  }
  return map;
}

/** 统计单个 membershipId 的实时享权额度 */
export async function computeMemberQuota(
  env: Env,
  membershipId: string,
  nowMs: number = Date.now(),
  limitsOverride?: MemberQuotaLimits
): Promise<MemberQuotaSummary> {
  const limits = limitsOverride ?? (await getMemberQuotaLimits(env));
  if (!membershipId || !VALID_ORDER_ID_RE.test(membershipId)) {
    return buildQuotaSummary(0, 0, limits);
  }
  const map = await computeMemberQuotasBatch(env, [membershipId], nowMs, limits);
  return map.get(membershipId) ?? buildQuotaSummary(0, 0, limits);
}

/* -------------------------------------------------------------------------- */
/* 逐单会员计价追踪表读写（store_order_member_pricing）                         */
/* -------------------------------------------------------------------------- */

export async function buildOrderMemberPricingStmt(
  env: Env,
  input: OrderMemberPricingWrite
): Promise<D1PreparedStatement | null> {
  const db = env && env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') return null;
  if (!(await isMemberPricingSchemaReady(env))) return null;
  const nowIso = input.timestamp || new Date().toISOString();
  return db
    .prepare(
      `INSERT INTO store_order_member_pricing
        (order_id, member_pricing_applied, membership_id, bundle_membership_included, quota_fallback_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(order_id) DO UPDATE SET
         member_pricing_applied = excluded.member_pricing_applied,
         membership_id = excluded.membership_id,
         bundle_membership_included = excluded.bundle_membership_included,
         quota_fallback_reason = excluded.quota_fallback_reason,
         updated_at = excluded.updated_at`
    )
    .bind(
      input.orderId,
      input.memberPricingApplied ? 1 : 0,
      input.membershipId ?? null,
      input.bundleMembershipIncluded ? 1 : 0,
      input.quotaFallbackReason ?? null,
      nowIso,
      nowIso
    );
}

export async function loadOrderMemberPricingMapSafe(
  env: Env,
  orderIds: string[]
): Promise<Map<string, StoreOrderMemberPricingRow>> {
  const map = new Map<string, StoreOrderMemberPricingRow>();
  const uniqueIds = Array.from(
    new Set(
      (Array.isArray(orderIds) ? orderIds : []).filter(
        (id): id is string => typeof id === 'string' && VALID_ORDER_ID_RE.test(id)
      )
    )
  );
  if (uniqueIds.length === 0) return map;
  const db = env && env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') return map;
  if (!(await isMemberPricingSchemaReady(env))) return map;
  try {
    const placeholders = uniqueIds.map(() => '?').join(',');
    const result = await db
      .prepare(
        `SELECT order_id, member_pricing_applied, membership_id, bundle_membership_included, quota_fallback_reason, created_at, updated_at
         FROM store_order_member_pricing
         WHERE order_id IN (${placeholders})`
      )
      .bind(...uniqueIds.map(normalizeBind))
      .all<StoreOrderMemberPricingRow>();
    const rows = Array.isArray(result?.results) ? result.results : [];
    for (const row of rows) map.set(String(row.order_id), row);
  } catch {
    return map;
  }
  return map;
}

export async function loadOrderMemberPricingSafe(
  env: Env,
  orderId: string
): Promise<StoreOrderMemberPricingRow | null> {
  if (!VALID_ORDER_ID_RE.test(orderId)) return null;
  const map = await loadOrderMemberPricingMapSafe(env, [orderId]);
  return map.get(orderId) ?? null;
}

/* -------------------------------------------------------------------------- */
/* 入参解析辅助：queryPin / queryPassword、expectedTotalCents、includeMembership */
/* -------------------------------------------------------------------------- */

function isProvided(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

/** 兼容读取 queryPin / queryPassword（两者同时提供且不一致时报错） */
export function extractQueryPinInput(body: Record<string, unknown>): unknown {
  const hasPin = isProvided(body.queryPin);
  const hasPwd = isProvided(body.queryPassword);
  if (hasPin && hasPwd) {
    if (body.queryPin !== body.queryPassword) {
      throw new ApiError(400, 'INVALID_QUERY_PIN', 'queryPin 与 queryPassword 不一致');
    }
    return body.queryPin;
  }
  if (hasPin) return body.queryPin;
  if (hasPwd) return body.queryPassword;
  return undefined;
}

/** 解析可选 includeMembership（仅接受布尔值，未传默认 false） */
export function parseIncludeMembershipFlag(raw: unknown): boolean {
  if (raw === undefined || raw === null) return false;
  if (typeof raw !== 'boolean') {
    throw new ApiError(400, 'INVALID_INCLUDE_MEMBERSHIP', 'includeMembership 必须为布尔值');
  }
  return raw;
}

/** 解析可选 expectedTotalCents（正整数分）与 expectedAmount（元）并做一致性校验 */
export function parseExpectedTotalCents(
  body: Record<string, unknown>,
  parseYuanToCents: (raw: unknown) => number | null,
  options: { allowEmptyExpectedAmount?: boolean } = {}
): number | null {
  let fromCents: number | null = null;
  if (body.expectedTotalCents !== undefined && body.expectedTotalCents !== null && body.expectedTotalCents !== '') {
    if (
      typeof body.expectedTotalCents !== 'number' ||
      !Number.isSafeInteger(body.expectedTotalCents) ||
      body.expectedTotalCents <= 0
    ) {
      throw new ApiError(
        400,
        'INVALID_EXPECTED_AMOUNT',
        'expectedTotalCents 必须为大于 0 的整数（单位：分）'
      );
    }
    fromCents = body.expectedTotalCents;
  }

  let fromYuan: number | null = null;
  const allowEmpty = options.allowEmptyExpectedAmount !== false;
  const hasExpectedAmount =
    body.expectedAmount !== undefined &&
    body.expectedAmount !== null &&
    (!allowEmpty || body.expectedAmount !== '');
  if (hasExpectedAmount) {
    const parsed = parseYuanToCents(body.expectedAmount);
    if (parsed === null || parsed <= 0) {
      throw new ApiError(
        400,
        'INVALID_EXPECTED_AMOUNT',
        'expectedAmount 必须为大于 0 且最多两位小数的金额（元）'
      );
    }
    fromYuan = parsed;
  }

  if (fromCents !== null && fromYuan !== null && fromCents !== fromYuan) {
    throw new ApiError(
      400,
      'INVALID_EXPECTED_AMOUNT',
      'expectedTotalCents 与 expectedAmount 金额不一致'
    );
  }
  return fromCents ?? fromYuan;
}
