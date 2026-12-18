/**
 * 商店后台上游采购链接与拿货成本/毛利模块（0008_upstream_sourcing_and_feishu_notify.sql）
 * ---------------------------------------------------------------------------
 * 安全红线：
 *  - 本模块产出的 sourcing / cost / profit / margin 字段仅允许出现在管理端接口
 *    （/api/admin/* 与隐藏后台 console 接口）；公开目录、查单、会员校验等公开接口绝不引用；
 *  - 旧库未执行 0008 时只读降级：商品列表照常返回空 sourcing 与 null 毛利，不报错；
 *    写入 sourcing 时统一返回 503 SOURCING_SCHEMA_NOT_READY。
 *
 * 注意：本模块不 import store.ts / catalog-promo.ts，避免循环依赖。
 */

import type { D1PreparedStatement, Env } from './types.ts';
import { parseAmountToCents, sanitizeText } from './catalog.ts';
import { ApiError } from './errors.ts';

/* -------------------------------------------------------------------------- */
/* 类型与默认值                                                                */
/* -------------------------------------------------------------------------- */

export interface SkuSourcing {
  upstreamUrl: string;
  upstreamName: string;
  costCents: number;
  sourcingNote: string;
  updatedAt: string;
}

export interface SourcingPatch {
  upstreamUrl?: string;
  upstreamName?: string;
  costCents?: number;
  sourcingNote?: string;
}

export interface SourcingPatchResult {
  provided: boolean;
  patch: SourcingPatch;
}

export interface OrderSourcingView {
  upstreamUrl: string;
  upstreamName: string;
  costCents: number;
  sourcingNote: string;
}

export interface OrderSourcingMetrics {
  sourcing: OrderSourcingView | null;
  estimatedCostCents: number | null;
  estimatedProfitCents: number | null;
  /** 利润口径：'order' = 整单实付口径；'product' = 剔除加购年度会员后的商品部分口径 */
  estimatedProfitBasis: 'order' | 'product';
}

export interface ProductMarginMetrics {
  regularProfitCents: number | null;
  regularMarginPct: number | null;
  memberProfitCents: number | null;
  memberMarginPct: number | null;
}

export const MAX_UPSTREAM_URL_LENGTH = 500;
export const MAX_UPSTREAM_NAME_LENGTH = 64;
export const MAX_SOURCING_NOTE_LENGTH = 300;

export function emptySourcing(): SkuSourcing {
  return { upstreamUrl: '', upstreamName: '', costCents: 0, sourcingNote: '', updatedAt: '' };
}

export function sourcingView(sourcing: SkuSourcing | null | undefined): SkuSourcing {
  if (!sourcing) return emptySourcing();
  return {
    upstreamUrl: sourcing.upstreamUrl || '',
    upstreamName: sourcing.upstreamName || '',
    costCents: Number.isFinite(sourcing.costCents) ? Math.max(0, Math.trunc(sourcing.costCents)) : 0,
    sourcingNote: sourcing.sourcingNote || '',
    updatedAt: sourcing.updatedAt || '',
  };
}

/* -------------------------------------------------------------------------- */
/* 校验                                                                        */
/* -------------------------------------------------------------------------- */

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** 上游采购链接：仅允许合法 http(s) 绝对地址，禁止凭据、空白与控制字符，长度 ≤ 500 */
export function isValidUpstreamUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const text = raw.trim();
  if (!text || text.length > MAX_UPSTREAM_URL_LENGTH) return false;
  if (/[\s\u0000-\u001f\u007f]/.test(text)) return false;
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (!parsed.hostname) return false;
  if (parsed.username || parsed.password) return false;
  return true;
}

/**
 * 解析管理端写入的 sourcing 字段（全部可选，partial 更新：未提供字段绝不覆盖已有值）。
 *  - upstreamUrl：空字符串允许（清空）；非空必须为合法 http(s) 地址且 ≤ 500；
 *  - upstreamName：trim 后 ≤ 64；
 *  - costCents：非负整数（分）；costYuan：非负、最多两位小数（元），二选一（同时出现以 costCents 为准）；
 *  - sourcingNote：trim 后 ≤ 300。
 */
export function parseSourcingPatch(body: Record<string, unknown>): SourcingPatchResult {
  const patch: SourcingPatch = {};
  let provided = false;

  if (hasOwn(body, 'upstreamUrl') && body.upstreamUrl !== undefined && body.upstreamUrl !== null) {
    provided = true;
    if (typeof body.upstreamUrl !== 'string') {
      throw new ApiError(400, 'INVALID_UPSTREAM_URL', 'upstreamUrl 必须为字符串');
    }
    const raw = body.upstreamUrl.trim();
    if (raw) {
      if (raw.length > MAX_UPSTREAM_URL_LENGTH) {
        throw new ApiError(
          400,
          'INVALID_UPSTREAM_URL',
          `upstreamUrl 过长（最多 ${MAX_UPSTREAM_URL_LENGTH} 字符）`
        );
      }
      if (!isValidUpstreamUrl(raw)) {
        throw new ApiError(
          400,
          'INVALID_UPSTREAM_URL',
          'upstreamUrl 必须为合法的 http:// 或 https:// 链接（禁止包含账号密码）'
        );
      }
    }
    patch.upstreamUrl = raw;
  }

  if (hasOwn(body, 'upstreamName') && body.upstreamName !== undefined && body.upstreamName !== null) {
    provided = true;
    if (typeof body.upstreamName !== 'string') {
      throw new ApiError(400, 'INVALID_UPSTREAM_NAME', 'upstreamName 必须为字符串');
    }
    if (body.upstreamName.trim().length > MAX_UPSTREAM_NAME_LENGTH) {
      throw new ApiError(
        400,
        'INVALID_UPSTREAM_NAME',
        `upstreamName 过长（最多 ${MAX_UPSTREAM_NAME_LENGTH} 字符）`
      );
    }
    patch.upstreamName = sanitizeText(body.upstreamName, MAX_UPSTREAM_NAME_LENGTH);
  }

  const hasCostCents =
    hasOwn(body, 'costCents') && body.costCents !== undefined && body.costCents !== null;
  const hasCostYuan =
    hasOwn(body, 'costYuan') && body.costYuan !== undefined && body.costYuan !== null;
  if (hasCostCents) {
    provided = true;
    const value = body.costCents;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      throw new ApiError(400, 'INVALID_COST_PRICE', 'costCents 必须为非负整数（单位：分）');
    }
    patch.costCents = value;
  } else if (hasCostYuan) {
    provided = true;
    const cents = parseAmountToCents(body.costYuan);
    if (cents === null) {
      throw new ApiError(
        400,
        'INVALID_COST_PRICE',
        'costYuan 必须为大于等于 0 且最多两位小数的金额（单位：元）'
      );
    }
    patch.costCents = cents;
  }

  if (hasOwn(body, 'sourcingNote') && body.sourcingNote !== undefined && body.sourcingNote !== null) {
    provided = true;
    if (typeof body.sourcingNote !== 'string') {
      throw new ApiError(400, 'INVALID_SOURCING_NOTE', 'sourcingNote 必须为字符串');
    }
    if (body.sourcingNote.trim().length > MAX_SOURCING_NOTE_LENGTH) {
      throw new ApiError(
        400,
        'INVALID_SOURCING_NOTE',
        `sourcingNote 过长（最多 ${MAX_SOURCING_NOTE_LENGTH} 字符）`
      );
    }
    patch.sourcingNote = sanitizeText(body.sourcingNote, MAX_SOURCING_NOTE_LENGTH);
  }

  return { provided, patch };
}

/* -------------------------------------------------------------------------- */
/* 0008 表结构就绪检测（旧库只读降级）                                           */
/* -------------------------------------------------------------------------- */

const sourcingSchemaReadyCache = new WeakMap<object, boolean>();

function getStoreDb(env: Env): Env['STORE_DB'] | null {
  const db = env && env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') return null;
  return db;
}

export async function isSourcingSchemaReady(env: Env): Promise<boolean> {
  const db = getStoreDb(env);
  if (!db) return false;
  if (sourcingSchemaReadyCache.get(db as unknown as object)) return true;
  try {
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS total FROM sqlite_master
         WHERE type = 'table' AND name IN ('store_sku_sourcing','store_notify_logs')`
      )
      .bind()
      .first<{ total: number }>();
    const ok = Number(row?.total ?? 0) >= 2;
    if (ok) sourcingSchemaReadyCache.set(db as unknown as object, true);
    return ok;
  } catch {
    return false;
  }
}

export async function requireSourcingSchema(env: Env): Promise<void> {
  if (!getStoreDb(env)) {
    throw new ApiError(500, 'STORE_NOT_CONFIGURED', '服务端未绑定 D1 数据库 STORE_DB');
  }
  if (!(await isSourcingSchemaReady(env))) {
    throw new ApiError(
      503,
      'SOURCING_SCHEMA_NOT_READY',
      '商店上游采购/推送日志数据库尚未迁移（请先应用 0008_upstream_sourcing_and_feishu_notify.sql）'
    );
  }
}

/* -------------------------------------------------------------------------- */
/* 读写                                                                        */
/* -------------------------------------------------------------------------- */

interface SourcingRow {
  sku_id?: unknown;
  upstream_url?: unknown;
  upstream_name?: unknown;
  cost_cents?: unknown;
  sourcing_note?: unknown;
  updated_at?: unknown;
}

function mapSourcingRow(row: SourcingRow): SkuSourcing {
  const costRaw = Number(row.cost_cents);
  return {
    upstreamUrl: typeof row.upstream_url === 'string' ? row.upstream_url : '',
    upstreamName: typeof row.upstream_name === 'string' ? row.upstream_name : '',
    costCents: Number.isFinite(costRaw) && costRaw > 0 ? Math.trunc(costRaw) : 0,
    sourcingNote: typeof row.sourcing_note === 'string' ? row.sourcing_note : '',
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : '',
  };
}

/** 批量读取 SKU 采购信息；未迁移 0008 或查询异常时安全返回空 Map（只读降级） */
export async function loadSourcingMap(env: Env, skuIds?: string[]): Promise<Map<string, SkuSourcing>> {
  const map = new Map<string, SkuSourcing>();
  if (!(await isSourcingSchemaReady(env))) return map;
  const db = getStoreDb(env);
  if (!db) return map;
  try {
    let rows: SourcingRow[] = [];
    if (skuIds !== undefined) {
      const unique = [...new Set(skuIds.map((id) => String(id ?? '').trim()).filter(Boolean))];
      if (unique.length === 0) return map;
      for (let i = 0; i < unique.length; i += 80) {
        const chunk = unique.slice(i, i + 80);
        const res = await db
          .prepare(
            `SELECT * FROM store_sku_sourcing WHERE sku_id IN (${chunk.map(() => '?').join(',')})`
          )
          .bind(...chunk)
          .all<SourcingRow>();
        if (Array.isArray(res?.results)) rows = rows.concat(res.results);
      }
    } else {
      const res = await db.prepare('SELECT * FROM store_sku_sourcing').bind().all<SourcingRow>();
      if (Array.isArray(res?.results)) rows = res.results;
    }
    for (const row of rows) {
      const skuId = typeof row.sku_id === 'string' ? row.sku_id : '';
      if (skuId) map.set(skuId, mapSourcingRow(row));
    }
  } catch {
    return new Map();
  }
  return map;
}

export async function getSourcingForSku(env: Env, skuId: string): Promise<SkuSourcing | null> {
  const key = String(skuId ?? '').trim();
  if (!key) return null;
  const map = await loadSourcingMap(env, [key]);
  return map.get(key) ?? null;
}

/** 生成 partial 合并后的 upsert 语句（调用方需先确认 0008 已就绪） */
export function buildSourcingUpsertStmt(
  env: Env,
  skuId: string,
  existing: SkuSourcing | null | undefined,
  patch: SourcingPatch,
  nowIso: string
): D1PreparedStatement {
  const db = getStoreDb(env);
  if (!db) throw new ApiError(500, 'STORE_NOT_CONFIGURED', '服务端未绑定 D1 数据库 STORE_DB');
  const base = sourcingView(existing);
  const nextUpstreamUrl = patch.upstreamUrl !== undefined ? patch.upstreamUrl : base.upstreamUrl;
  const nextUpstreamName = patch.upstreamName !== undefined ? patch.upstreamName : base.upstreamName;
  const nextCostCents = patch.costCents !== undefined ? patch.costCents : base.costCents;
  const nextSourcingNote = patch.sourcingNote !== undefined ? patch.sourcingNote : base.sourcingNote;
  return db
    .prepare(
      `INSERT INTO store_sku_sourcing
         (sku_id, upstream_url, upstream_name, cost_cents, sourcing_note, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(sku_id) DO UPDATE SET
         upstream_url = excluded.upstream_url,
         upstream_name = excluded.upstream_name,
         cost_cents = excluded.cost_cents,
         sourcing_note = excluded.sourcing_note,
         updated_at = excluded.updated_at`
    )
    .bind(skuId, nextUpstreamUrl, nextUpstreamName, nextCostCents, nextSourcingNote, nowIso);
}

/* -------------------------------------------------------------------------- */
/* 毛利 / 订单预估成本与毛利                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 商品级毛利（后台商品列表）：
 *  - 成本价 costCents = 0 视为未配置成本 → 所有利润/毛利率字段返回 null；
 *  - 会员价未配置（≤ 0）时回退常规价；
 *  - 毛利率保留 1 位小数：round((售价 - 成本) / 售价 * 1000) / 10。
 */
export function computeProductMargin(
  priceCentsRaw: number,
  memberPriceCentsRaw: number,
  costCentsRaw: number
): ProductMarginMetrics {
  const priceCents = Number.isFinite(priceCentsRaw) ? Math.max(0, Math.trunc(priceCentsRaw)) : 0;
  const memberRaw = Number.isFinite(memberPriceCentsRaw)
    ? Math.max(0, Math.trunc(memberPriceCentsRaw))
    : 0;
  const memberPriceCents = memberRaw > 0 ? memberRaw : priceCents;
  const costCents = Number.isFinite(costCentsRaw) ? Math.max(0, Math.trunc(costCentsRaw)) : 0;
  const hasCost = costCents > 0;
  const pct = (price: number): number | null => {
    if (!hasCost || price <= 0) return null;
    return Math.round(((price - costCents) / price) * 1000) / 10;
  };
  return {
    regularProfitCents: hasCost ? priceCents - costCents : null,
    regularMarginPct: pct(priceCents),
    memberProfitCents: hasCost ? memberPriceCents - costCents : null,
    memberMarginPct: pct(memberPriceCents),
  };
}

/**
 * 订单级预估成本 / 毛利（管理端订单列表/详情）：
 *  - estimatedCostCents = costCents > 0 ? costCents * quantity : null；
 *  - 商品实付口径：
 *      · 普通单：estimatedProfitBasis = 'order'，商品实付 = 订单实付金额（paid_amount_cents，未核款时回退 amount_cents）；
 *      · 含加购年度会员组合单：estimatedProfitBasis = 'product'，商品实付 = min(订单实付, unit_price_cents * quantity - discount_cents)，
 *        即剔除加购年度会员金额后的商品部分；
 *  - estimatedProfitCents = 商品实付 - estimatedCostCents（未配置成本时为 null）。
 */
export function computeOrderSourcingMetrics(input: {
  sourcing: SkuSourcing | null | undefined;
  quantity: number;
  orderPaidCents: number;
  unitPriceCents: number;
  discountCents: number;
  bundleMembershipIncluded: boolean;
}): OrderSourcingMetrics {
  const sourcing = input.sourcing ?? null;
  const quantity = Math.max(0, Math.trunc(Number(input.quantity) || 0));
  const costCents = sourcing
    ? Math.max(0, Math.trunc(Number(sourcing.costCents) || 0))
    : 0;
  const estimatedCostCents = sourcing && costCents > 0 ? costCents * quantity : null;
  const orderPaidCents = Math.max(0, Math.trunc(Number(input.orderPaidCents) || 0));
  const unitPriceCents = Math.max(0, Math.trunc(Number(input.unitPriceCents) || 0));
  const discountCents = Math.max(0, Math.trunc(Number(input.discountCents) || 0));
  const bundleMembershipIncluded = Boolean(input.bundleMembershipIncluded);
  const productPaidCents = bundleMembershipIncluded
    ? Math.max(0, Math.min(orderPaidCents, unitPriceCents * quantity - discountCents))
    : orderPaidCents;
  const estimatedProfitCents =
    estimatedCostCents !== null ? productPaidCents - estimatedCostCents : null;
  return {
    sourcing: sourcing
      ? {
          upstreamUrl: sourcing.upstreamUrl || '',
          upstreamName: sourcing.upstreamName || '',
          costCents,
          sourcingNote: sourcing.sourcingNote || '',
        }
      : null,
    estimatedCostCents,
    estimatedProfitCents,
    estimatedProfitBasis: bundleMembershipIncluded ? 'product' : 'order',
  };
}
