/**
 * 库存模型（0011_inventory_mode_and_heartbeat.sql）
 * ---------------------------------------------------------------------------
 * - card_pool：库存严格等于未发放卡密数量（store_stock_codes AVAILABLE），禁止数字改库存
 * - quota：库存等于 service_quota 可售名额，下单锁名额、支付确认、取消/退款返还
 * - unlimited：无限库存，不参与低库存/售罄统计，不扣卡密
 */

import type { D1PreparedStatement, Env } from './types.ts';
import { ApiError } from './errors.ts';

export type InventoryMode = 'card_pool' | 'quota' | 'unlimited';

export const INVENTORY_MODES: InventoryMode[] = ['card_pool', 'quota', 'unlimited'];

export const CARD_POOL_NUMERIC_ADJUST_ERROR =
  '卡密商品请使用 store_stock_import 导入真实卡密，或先切换为 quota/unlimited 模式';

export const QUOTA_GUARD_ERROR_CODE = 'OUT_OF_STOCK';
export const QUOTA_GUARD_MESSAGE = '商品可售名额不足，请减少数量或稍后重试';

export const MEMBERSHIP_MUST_BE_UNLIMITED_CODE = 'MEMBERSHIP_MUST_BE_UNLIMITED';
export const MEMBERSHIP_MUST_BE_UNLIMITED_MESSAGE =
  '会员权益类商品必须保持 unlimited 自动开通模式，禁止改为卡密或限额模式';

export function isMembershipProduct(row: {
  sku_id?: unknown;
  fulfillment_kind?: unknown;
}): boolean {
  return String(row.sku_id ?? '') === 'store-pro' || String(row.fulfillment_kind ?? '') === 'membership_annual';
}

/** AI 写入口强制硬锁：会员权益类商品只能保持 unlimited，任何其他模式/名额调整一律 400 拒绝 */
export function assertMembershipUnlimited(
  row: { sku_id?: unknown; fulfillment_kind?: unknown },
  requestedMode: unknown
): void {
  if (!isMembershipProduct(row)) return;
  if (requestedMode !== 'unlimited') {
    throw new ApiError(400, MEMBERSHIP_MUST_BE_UNLIMITED_CODE, MEMBERSHIP_MUST_BE_UNLIMITED_MESSAGE);
  }
}

export function isInventoryMode(raw: unknown): raw is InventoryMode {
  return raw === 'card_pool' || raw === 'quota' || raw === 'unlimited';
}

export function inferInventoryMode(row: {
  sku_id?: unknown;
  category?: unknown;
  fulfillment_kind?: unknown;
}): InventoryMode {
  const skuId = String(row.sku_id ?? '');
  const category = String(row.category ?? '');
  const fulfillmentKind = String(row.fulfillment_kind ?? '');
  if (skuId === 'store-pro') return 'unlimited';
  if (
    fulfillmentKind === 'membership_annual' ||
    fulfillmentKind === 'bundle_pro_plus_sku'
  ) {
    return 'unlimited';
  }
  if (category === 'gift' || fulfillmentKind === 'instant_code') return 'card_pool';
  // 旧模型对代充/人工服务类商品统一从 store_stock_codes 扣减（原模型明确依赖卡密池），
  // 未显式切换为 unlimited/quota 前保持 card_pool 兼容行为。
  return 'card_pool';
}

export function normalizeInventoryMode(raw: unknown, row: {
  sku_id?: unknown;
  category?: unknown;
  fulfillment_kind?: unknown;
}): InventoryMode {
  if (isInventoryMode(raw)) return raw;
  return inferInventoryMode(row);
}

export function normalizeServiceQuota(raw: unknown): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(1_000_000_000, Math.trunc(value));
}

/* -------------------------------------------------------------------------- */
/* 0011 表结构就绪检测（兼容只跑 0001–0010 的旧库/测试库）                       */
/* -------------------------------------------------------------------------- */

const inventorySchemaCache = new WeakMap<object, boolean>();

export async function isInventorySchemaReady(env: Env): Promise<boolean> {
  const db = env && env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') return false;
  if (inventorySchemaCache.get(db as unknown as object)) return true;
  try {
    const res = await db.prepare('PRAGMA table_info(store_products)').bind().all<{ name?: string }>();
    const names = new Set((res?.results ?? []).map((row) => String(row.name ?? '')));
    const ok = names.has('inventory_mode') && names.has('service_quota');
    if (ok) inventorySchemaCache.set(db as unknown as object, true);
    return ok;
  } catch {
    return false;
  }
}

export async function hasQuotaReservationTable(env: Env): Promise<boolean> {
  const db = env && env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') return false;
  try {
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS total FROM sqlite_master
         WHERE type = 'table' AND name IN ('store_product_quota_reservations','store_inventory_guards')`
      )
      .bind()
      .first<{ total: number }>();
    return Number(row?.total ?? 0) >= 2;
  } catch {
    return false;
  }
}

function prep(env: Env, sql: string, ...params: unknown[]): D1PreparedStatement {
  const db = env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') {
    throw new Error('STORE_DB not bound');
  }
  return db.prepare(sql).bind(...params);
}

export function isQuotaGuardError(error: unknown): boolean {
  const message =
    error instanceof Error ? error.message : typeof error === 'string' ? error : String((error as { message?: unknown })?.message ?? '');
  return (
    message.includes('store_inventory_guards') ||
    /CHECK constraint failed:\s*id\s*=\s*0/i.test(message)
  );
}

/* -------------------------------------------------------------------------- */
/* 库存展示计算                                                                */
/* -------------------------------------------------------------------------- */

export interface InventoryView {
  inventoryMode: InventoryMode;
  serviceQuota: number;
  stockRemaining: number;
  lowStock: boolean;
  stockStatus: 'unlimited' | 'in_stock' | 'low_stock' | 'out_of_stock';
}

export const UNLIMITED_DISPLAY_STOCK = 999;

export function computeInventoryView(
  row: {
    sku_id?: unknown;
    category?: unknown;
    fulfillment_kind?: unknown;
    inventory_mode?: unknown;
    service_quota?: unknown;
    stock_threshold?: unknown;
  },
  availableCardCodes: number
): InventoryView {
  const inventoryMode = normalizeInventoryMode(row.inventory_mode, row);
  const serviceQuota = normalizeServiceQuota(row.service_quota);
  const thresholdRaw = Number(row.stock_threshold ?? 5);
  const threshold = Number.isFinite(thresholdRaw) && thresholdRaw >= 0 ? thresholdRaw : 5;
  if (inventoryMode === 'unlimited') {
    return {
      inventoryMode,
      serviceQuota,
      stockRemaining: UNLIMITED_DISPLAY_STOCK,
      lowStock: false,
      stockStatus: 'unlimited',
    };
  }
  const remaining =
    inventoryMode === 'quota' ? serviceQuota : Math.max(0, Math.trunc(availableCardCodes) || 0);
  const stockStatus =
    remaining <= 0 ? 'out_of_stock' : remaining <= threshold ? 'low_stock' : 'in_stock';
  return {
    inventoryMode,
    serviceQuota,
    stockRemaining: remaining,
    lowStock: remaining <= threshold,
    stockStatus,
  };
}

/* -------------------------------------------------------------------------- */
/* 下单锁定名额 / 支付确认 / 取消退款返还                                       */
/* -------------------------------------------------------------------------- */

export interface QuotaLineInput {
  skuId: string;
  quantity: number;
}

/**
 * 下单时锁定名额（与建单语句同一 batch 原子执行）。
 * 仅对 inventory_mode='quota' 的商品扣减 service_quota 并写入 RESERVED 预留记录；
 * 名额不足时通过 store_inventory_guards 的 CHECK(id=0) 触发整批回滚。
 */
export function buildQuotaReserveStatements(
  env: Env,
  orderId: string,
  items: QuotaLineInput[],
  nowIso: string
): D1PreparedStatement[] {
  const merged = new Map<string, number>();
  for (const item of items) {
    const skuId = String(item.skuId ?? '');
    const quantity = Math.trunc(Number(item.quantity) || 0);
    if (!skuId || quantity <= 0) continue;
    merged.set(skuId, (merged.get(skuId) ?? 0) + quantity);
  }
  const statements: D1PreparedStatement[] = [];
  for (const [skuId, quantity] of merged) {
    statements.push(
      prep(
        env,
        `INSERT INTO store_inventory_guards (id, reason)
         SELECT 1, ? WHERE EXISTS (
           SELECT 1 FROM store_products
           WHERE sku_id = ? AND inventory_mode = 'quota' AND service_quota < ?
         )`,
        `INSUFFICIENT_QUOTA:${skuId}`,
        skuId,
        quantity
      )
    );
    statements.push(
      prep(
        env,
        `UPDATE store_products
         SET service_quota = service_quota - ?, updated_at = ?
         WHERE sku_id = ? AND inventory_mode = 'quota' AND service_quota >= ?`,
        quantity,
        nowIso,
        skuId,
        quantity
      )
    );
    statements.push(
      prep(
        env,
        `INSERT INTO store_product_quota_reservations
           (order_id, sku_id, quantity, status, created_at, updated_at)
         VALUES (?, ?, ?, 'RESERVED', ?, ?)
         ON CONFLICT(order_id, sku_id) DO UPDATE SET
           quantity = quantity + excluded.quantity,
           status = 'RESERVED',
           updated_at = excluded.updated_at`,
        orderId,
        skuId,
        quantity,
        nowIso,
        nowIso
      )
    );
  }
  return statements;
}

/**
 * 支付成功确认名额（与履约语句同一 batch 原子执行）。
 * - 若下单时已 RESERVED：仅把预留标记为 COMMITTED（不重复扣减）
 * - 若无预留（历史订单/手动补单）：尝试原子扣减并写入 COMMITTED；不足则触发 guard 回滚
 */
export function buildQuotaCommitStatements(
  env: Env,
  orderId: string,
  skuId: string,
  quantity: number,
  nowIso: string
): D1PreparedStatement[] {
  const qty = Math.max(1, Math.trunc(Number(quantity) || 1));
  return [
    prep(
      env,
      `UPDATE store_product_quota_reservations
       SET status = 'COMMITTED', updated_at = ?
       WHERE order_id = ? AND sku_id = ? AND status = 'RESERVED'`,
      nowIso,
      orderId,
      skuId
    ),
    prep(
      env,
      `INSERT INTO store_inventory_guards (id, reason)
       SELECT 1, ? WHERE NOT EXISTS (
         SELECT 1 FROM store_product_quota_reservations WHERE order_id = ? AND sku_id = ?
       ) AND EXISTS (
         SELECT 1 FROM store_products
         WHERE sku_id = ? AND inventory_mode = 'quota' AND service_quota < ?
       )`,
      `INSUFFICIENT_QUOTA:${skuId}`,
      orderId,
      skuId,
      skuId,
      qty
    ),
    prep(
      env,
      `UPDATE store_products
       SET service_quota = service_quota - ?, updated_at = ?
       WHERE sku_id = ? AND inventory_mode = 'quota' AND service_quota >= ?
         AND NOT EXISTS (
           SELECT 1 FROM store_product_quota_reservations WHERE order_id = ? AND sku_id = ?
         )`,
      qty,
      nowIso,
      skuId,
      qty,
      orderId,
      skuId
    ),
    prep(
      env,
      `INSERT INTO store_product_quota_reservations
         (order_id, sku_id, quantity, status, created_at, updated_at)
       SELECT ?, ?, ?, 'COMMITTED', ?, ?
       WHERE NOT EXISTS (
         SELECT 1 FROM store_product_quota_reservations WHERE order_id = ? AND sku_id = ?
       )`,
      orderId,
      skuId,
      qty,
      nowIso,
      nowIso,
      orderId,
      skuId
    ),
  ];
}

interface QuotaReservationRow {
  order_id: string;
  sku_id: string;
  quantity: number;
  status: string;
}

/**
 * 取消 / 退款时返还该订单全部未释放的名额（幂等：仅 RESERVED/COMMITTED → RELEASED 时返还一次）。
 * 返回本次实际释放的记录数。
 */
export async function releaseQuotaReservationsForOrder(
  env: Env,
  orderId: string,
  nowIso: string
): Promise<number> {
  if (!(await hasQuotaReservationTable(env))) return 0;
  const db = env.STORE_DB;
  if (!db) return 0;
  let rows: QuotaReservationRow[] = [];
  try {
    const res = await db.prepare(
      `SELECT order_id, sku_id, quantity, status FROM store_product_quota_reservations
       WHERE order_id = ? AND status IN ('RESERVED', 'COMMITTED')`
    )
      .bind(orderId)
      .all<QuotaReservationRow>();
    rows = res?.results ?? [];
  } catch {
    return 0;
  }
  let released = 0;
  for (const row of rows) {
    const skuId = String(row.sku_id ?? '');
    const quantity = Math.max(1, Math.trunc(Number(row.quantity) || 1));
    if (!skuId) continue;
    const batch = [
      prep(
        env,
        `UPDATE store_product_quota_reservations
         SET status = 'RELEASED', updated_at = ?
         WHERE order_id = ? AND sku_id = ? AND status IN ('RESERVED', 'COMMITTED')`,
        nowIso,
        orderId,
        skuId
      ),
      prep(
        env,
        `UPDATE store_products
         SET service_quota = service_quota + ?, updated_at = ?
         WHERE sku_id = ? AND inventory_mode = 'quota'
           AND EXISTS (
             SELECT 1 FROM store_product_quota_reservations
             WHERE order_id = ? AND sku_id = ? AND status = 'RELEASED' AND updated_at = ?
           )`,
        quantity,
        nowIso,
        skuId,
        orderId,
        skuId,
        nowIso
      ),
    ];
    try {
      await db.batch(batch);
      released += 1;
    } catch (error) {
      console.error('释放可售名额失败:', error instanceof Error ? error.message : error);
    }
  }
  return released;
}
