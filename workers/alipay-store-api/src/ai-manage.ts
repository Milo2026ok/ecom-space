/**
 * AI 店长扩展管理能力（Stage 1）
 * ---------------------------------------------------------------------------
 * - 库存模式与名额调整（card_pool 禁止数字改库存）
 * - 优惠券完整 CRUD、运营配置白名单读写、/terms/ 条款读写
 * - 商品安全删除（历史订单降级停售、保护 store-pro）
 * - 云端店长心跳上报与查询
 */

import type { D1PreparedStatement, Env } from './types.ts';
import { ApiError } from './errors.ts';
import {
  COUPON_CODE_PATTERN,
  STORE_PRO_SKU_ID,
  buildProductDeleteStatements,
  ensureCatalogSeeded,
  fetchCouponRow,
  getStoreSettings,
  handleAdminCouponsList,
  handleAdminCouponsUpsert,
  handlePublicStoreTerms,
  normalizeCouponCode,
  toCouponView,
  type StoreCouponRow,
  type StoreProductRow,
} from './catalog-promo.ts';
import {
  CARD_POOL_NUMERIC_ADJUST_ERROR,
  INVENTORY_MODES,
  MEMBERSHIP_MUST_BE_UNLIMITED_CODE,
  MEMBERSHIP_MUST_BE_UNLIMITED_MESSAGE,
  assertMembershipUnlimited,
  isInventoryMode,
  isInventorySchemaReady,
  isMembershipProduct,
  normalizeInventoryMode,
  normalizeServiceQuota,
} from './inventory.ts';
import {
  DEFAULT_HEARTBEAT_TIMEOUT_MINUTES,
  HEARTBEAT_STATUSES,
  buildHeartbeatView,
  hasHeartbeatTable,
  heartbeatSummary,
  heartbeatUpsertStatement,
  loadHeartbeat,
  type HeartbeatRow,
} from './heartbeat.ts';
import {
  loadFeishuConfig,
  scheduleAiHeartbeatRecoveredNotify,
  type WaitUntilLike,
} from './feishu-notify.ts';
import {
  audit,
  guard,
  hasOps,
  integer,
  invalid,
  now,
  object,
  rows,
  stmt,
  text,
  type Body,
} from './ai-data.ts';
import {
  isAiRestricted,
  notifyAiWrite,
  propose,
  type Operation,
} from './ai-commerce.ts';

const MAX_QUOTA = 1_000_000_000;
const LOW_STOCK_THRESHOLD_KEY = 'low_stock_threshold';
const FEISHU_SETTINGS_KEY = 'feishu_notify_config';
const TERMS_KEYS = {
  termsTitle: 'terms_title',
  termsContent: 'terms_content',
  afterSaleNotice: 'after_sale_notice',
  contactWechat: 'contact_wechat',
} as const;
const MAX_MEMBER_LIMIT = 100000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

async function readSettingValue(env: Env, key: string): Promise<unknown> {
  const row = await stmt(env.STORE_DB!, 'SELECT value_json FROM store_settings WHERE key=?', key).first<{
    value_json?: string;
  }>();
  if (!row || typeof row.value_json !== 'string') return undefined;
  try {
    return JSON.parse(row.value_json);
  } catch {
    return undefined;
  }
}

function settingUpsertStmt(env: Env, key: string, value: unknown, updatedAt: string): D1PreparedStatement {
  return stmt(
    env.STORE_DB!,
    `INSERT INTO store_settings (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    key,
    JSON.stringify(value),
    updatedAt,
  );
}

/* -------------------------------------------------------------------------- */
/* 1. 库存调整：inventoryMode / serviceQuota                                   */
/* -------------------------------------------------------------------------- */

interface InventoryItemResult {
  skuId: string;
  before: { inventoryMode: string; serviceQuota: number; updatedAt: string };
  after: { inventoryMode: string; serviceQuota: number; updatedAt: string };
}

function parseDelta(raw: unknown): number {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) invalid('delta 必须为整数');
    return raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^[+-]?\d+$/.test(trimmed)) invalid('delta 需为整数或 +10 / -2 形式');
    const value = Number(trimmed);
    if (!Number.isSafeInteger(value)) invalid('delta 超出范围');
    return value;
  }
  return invalid('delta 需为整数或 +10 / -2 形式');
}

interface InventoryItemPlan extends InventoryItemResult {
  row: StoreProductRow;
  nextQuota: number;
  hasQuotaChange: boolean;
  modeChanged: boolean;
}

export async function adjustInventory(op: Operation, body: Body): Promise<Body> {
  if (!(await isInventorySchemaReady(op.env))) {
    throw new ApiError(503, 'STORE_SCHEMA_NOT_READY', '库存模式尚未迁移（请先应用 0011 迁移）');
  }
  if (!op.dryRun) await ensureCatalogSeeded(op.env);
  const rawItems = body.items !== undefined ? body.items : [body];
  if (!Array.isArray(rawItems) || rawItems.length < 1 || rawItems.length > 100) {
    invalid('需要 1–100 项库存调整数据');
  }
  const plans: InventoryItemPlan[] = [];
  const seen = new Set<string>();
  for (const entry of rawItems) {
    const item = object(entry);
    const skuId = text(item.skuId ?? item.sku_id, 48, true);
    if (seen.has(skuId)) invalid('库存调整 SKU 重复');
    seen.add(skuId);
    const row = await stmt(op.db, 'SELECT * FROM store_products WHERE sku_id=?', skuId).first<StoreProductRow>();
    if (!row) throw new ApiError(404, 'SKU_NOT_FOUND', '商品不存在');
    const currentMode = normalizeInventoryMode(row.inventory_mode, row);
    const currentQuota = normalizeServiceQuota(row.service_quota);
    const rawMode = item.inventoryMode ?? item.inventory_mode;
    if (rawMode !== undefined && rawMode !== null && !isInventoryMode(rawMode)) {
      invalid(`inventoryMode 仅支持 ${INVENTORY_MODES.join(' / ')}`);
    }
    const nextMode = isInventoryMode(rawMode) ? rawMode : currentMode;
    const hasSetQuota = item.setQuota !== undefined && item.setQuota !== null;
    const hasDelta = item.delta !== undefined && item.delta !== null;
    if (hasSetQuota && hasDelta) invalid('setQuota 与 delta 不能同时提供');
    if (isMembershipProduct(row) && isAiRestricted(op)) {
      assertMembershipUnlimited(row, nextMode);
      if (hasSetQuota || hasDelta) {
        throw new ApiError(400, MEMBERSHIP_MUST_BE_UNLIMITED_CODE, MEMBERSHIP_MUST_BE_UNLIMITED_MESSAGE);
      }
    }
    if (nextMode === 'card_pool' && (hasSetQuota || hasDelta)) {
      throw new ApiError(400, 'CARD_POOL_REQUIRES_STOCK_IMPORT', CARD_POOL_NUMERIC_ADJUST_ERROR);
    }
    let nextQuota = currentQuota;
    if (hasSetQuota) {
      nextQuota = integer(item.setQuota, 0);
      if (nextQuota > MAX_QUOTA) invalid('setQuota 超出允许范围');
    } else if (hasDelta) {
      nextQuota = currentQuota + parseDelta(item.delta);
      if (nextQuota < 0) invalid('调整后 serviceQuota 不能小于 0');
      if (nextQuota > MAX_QUOTA) invalid('调整后 serviceQuota 超出允许范围');
    }
    const updatedAt = now();
    const before = { inventoryMode: currentMode, serviceQuota: currentQuota, updatedAt: row.updated_at };
    const after = { inventoryMode: nextMode, serviceQuota: nextQuota, updatedAt };
    plans.push({
      skuId,
      row,
      before,
      after,
      nextQuota,
      hasQuotaChange: nextQuota !== currentQuota,
      modeChanged: nextMode !== currentMode,
    });
  }

  const modeChangedPlans = plans.filter((p) => p.modeChanged);
  if (modeChangedPlans.length && isAiRestricted(op)) {
    const proposedItems = plans.map((p) => ({
      skuId: p.skuId,
      inventoryMode: p.after.inventoryMode,
      ...(p.hasQuotaChange ? { setQuota: p.nextQuota } : {}),
    }));
    const changes = plans.map((p) => ({ skuId: p.skuId, before: p.before, after: p.after }));
    const summary = modeChangedPlans
      .map(
        (p) =>
          `${p.skuId} 库存/发货模式 ${p.before.inventoryMode} → ${p.after.inventoryMode}${
            p.hasQuotaChange
              ? `（名额 ${p.before.serviceQuota} → ${p.after.serviceQuota}）`
              : ''
          }`,
      )
      .join('；');
    const proposed = propose(
      op,
      'change_inventory_mode',
      modeChangedPlans[0].skuId,
      {
        items: proposedItems,
        changes,
        expectedRevisions: plans.map((p) => ({ skuId: p.skuId, updatedAt: p.row.updated_at })),
      },
      summary,
    );
    return {
      ...proposed,
      reason: summary,
      items: plans.map((p) => ({ skuId: p.skuId, before: p.before, after: p.after })),
    };
  }

  const results: InventoryItemResult[] = [];
  const details: string[] = [];
  for (const p of plans) {
    op.statements.push(
      guard(
        op.db,
        'EXISTS(SELECT 1 FROM store_products WHERE sku_id=? AND updated_at=?)',
        p.skuId,
        p.row.updated_at,
      ),
      stmt(
        op.db,
        'UPDATE store_products SET inventory_mode=?, service_quota=?, updated_at=? WHERE sku_id=?',
        p.after.inventoryMode,
        p.after.serviceQuota,
        p.after.updatedAt,
        p.skuId,
      ),
      audit(op.db, op, 'inventory_adjust', 'sku', p.skuId, p.before, p.after),
    );
    results.push({ skuId: p.skuId, before: p.before, after: p.after });
    if (p.modeChanged || p.hasQuotaChange) {
      details.push(
        `${p.skuId} 库存/发货模式 ${p.before.inventoryMode}${
          p.before.inventoryMode === 'quota' ? `(${p.before.serviceQuota})` : ''
        } → ${p.after.inventoryMode}${
          p.after.inventoryMode === 'quota' ? `(${p.after.serviceQuota})` : ''
        }`,
      );
    }
  }
  if (details.length) {
    notifyAiWrite(op, {
      action: 'inventory_adjust',
      targetIds: plans.filter((p) => p.modeChanged || p.hasQuotaChange).map((p) => p.skuId),
      summary: `库存/名额调整 ${details.length} 项`,
      details,
    });
  }
  return { items: results, updated: results.length };
}

/* -------------------------------------------------------------------------- */
/* 2. 优惠券 CRUD                                                              */
/* -------------------------------------------------------------------------- */

function validateCouponCodeInput(body: Body): string {
  if (typeof body.code !== 'string' || !body.code.trim()) {
    throw new ApiError(400, 'MISSING_COUPON_CODE', '缺少优惠码 code');
  }
  const code = normalizeCouponCode(body.code);
  if (!COUPON_CODE_PATTERN.test(code)) {
    throw new ApiError(400, 'INVALID_COUPON_CODE', '优惠码必须为 3–32 位大写字母、数字、连字符或下划线');
  }
  return code;
}

export async function listCoupons(env: Env): Promise<Body> {
  const result = await handleAdminCouponsList(env, {});
  return { coupons: result.coupons, total: result.total };
}

export async function upsertCoupon(op: Operation, body: Body): Promise<Body> {
  if (!op.dryRun) await ensureCatalogSeeded(op.env);
  const plan = { statements: [] as D1PreparedStatement[] };
  const preview = await handleAdminCouponsUpsert(op.env, body, plan);
  const coupon = preview.coupon as Record<string, unknown>;
  const code = String(coupon.code);
  const existing = await fetchCouponRow(op.env, code);
  const before = existing ? { ...existing } : null;
  const after = { ...coupon, updatedAt: coupon.updatedAt };
  if (existing) {
    op.statements.push(
      guard(
        op.db,
        'EXISTS(SELECT 1 FROM store_coupons WHERE code=? AND updated_at=?)',
        code,
        existing.updated_at,
      ),
    );
  } else {
    op.statements.push(guard(op.db, 'NOT EXISTS(SELECT 1 FROM store_coupons WHERE code=?)', code));
  }
  op.statements.push(...plan.statements);
  op.statements.push(audit(op.db, op, 'coupon_upsert', 'coupon', code, before ?? {}, after));
  const details: string[] = [];
  const afterView = after as Record<string, unknown>;
  if (!existing) {
    details.push(`新建优惠券 ${code}（${String(afterView.title ?? '')}）`);
  } else {
    const beforeView = toCouponView(existing) as Record<string, unknown>;
    for (const [key, label] of [
      ['title', '名称'],
      ['discountType', '类型'],
      ['discountValue', '面值'],
      ['minAmountCents', '门槛'],
      ['maxUses', '使用上限'],
      ['active', '启用状态'],
      ['expiresAt', '到期时间'],
    ] as const) {
      if (String(beforeView[key]) !== String(afterView[key])) {
        details.push(`${label}：${String(beforeView[key])} → ${String(afterView[key])}`);
      }
    }
    if (!details.length) details.push('优惠券信息已更新');
  }
  notifyAiWrite(op, {
    action: 'coupon_upsert',
    targetIds: [code],
    summary: `${existing ? '更新' : '新建'}优惠券 ${code}`,
    details,
  });
  return { created: preview.created, coupon: after };
}

export async function deleteCoupon(op: Operation, body: Body): Promise<Body> {
  if (!op.dryRun) await ensureCatalogSeeded(op.env);
  const code = validateCouponCodeInput(body);
  const existing = await fetchCouponRow(op.env, code);
  if (!existing) throw new ApiError(404, 'COUPON_NOT_FOUND', '优惠券不存在');
  const before = { ...existing };
  op.statements.push(
    guard(
      op.db,
      'EXISTS(SELECT 1 FROM store_coupons WHERE code=? AND updated_at=?)',
      code,
      existing.updated_at,
    ),
    stmt(op.db, 'DELETE FROM store_coupons WHERE code=?', code),
    audit(op.db, op, 'coupon_delete', 'coupon', code, before, { code, deleted: true }),
  );
  notifyAiWrite(op, {
    action: 'coupon_delete',
    targetIds: [code],
    summary: `删除优惠券 ${code}`,
    details: [`删除优惠券 ${code}（${existing.title}）`],
  });
  return { code, deleted: true, coupon: toCouponView(existing) };
}

/* -------------------------------------------------------------------------- */
/* 3. 运营配置白名单读写（绝不触碰密钥）                                         */
/* -------------------------------------------------------------------------- */

const CONFIG_FIELD_MAP: Record<string, string> = {
  membershipAnnualPriceCents: 'membershipAnnualPriceCents',
  membership_annual_price_cents: 'membershipAnnualPriceCents',
  membershipAnnualPriceYuan: 'membershipAnnualPriceYuan',
  membership_annual_price_yuan: 'membershipAnnualPriceYuan',
  memberMonthlyOrderLimit: 'memberMonthlyOrderLimit',
  member_monthly_order_limit: 'memberMonthlyOrderLimit',
  memberAnnualOrderLimit: 'memberAnnualOrderLimit',
  member_annual_order_limit: 'memberAnnualOrderLimit',
  lowStockThreshold: 'lowStockThreshold',
  low_stock_threshold: 'lowStockThreshold',
  notifyEnabled: 'notifyEnabled',
  notify_enabled: 'notifyEnabled',
  notifyOnPaid: 'notifyOnPaid',
  notify_on_paid: 'notifyOnPaid',
  notifyOnManualOrder: 'notifyOnManualOrder',
  notify_on_manual_order: 'notifyOnManualOrder',
  notifyOnLowStock: 'notifyOnLowStock',
  notify_on_low_stock: 'notifyOnLowStock',
  notifyOnAiHeartbeat: 'notifyOnAiHeartbeat',
  notify_on_ai_heartbeat: 'notifyOnAiHeartbeat',
};
const SECRET_FIELD_PATTERN = /token|secret|password|webhook|authorization|header|private/i;
const META_FIELDS = new Set(['dryRun', 'reason', 'idempotencyKey', 'skipApproval']);

async function storeProPrice(
  env: Env,
): Promise<{ priceCents: number; memberPriceCents: number; updatedAt: string }> {
  const row = await stmt(
    env.STORE_DB!,
    "SELECT price_cents, member_price_cents, updated_at FROM store_products WHERE sku_id='store-pro'",
  ).first<{ price_cents?: number; member_price_cents?: number; updated_at?: string }>();
  const priceCents = Number(row?.price_cents ?? 9900);
  const memberPriceCents = Number(row?.member_price_cents ?? priceCents);
  return { priceCents, memberPriceCents, updatedAt: String(row?.updated_at ?? '') };
}

async function storedFeishuConfig(env: Env): Promise<Record<string, unknown>> {
  const raw = await readSettingValue(env, FEISHU_SETTINGS_KEY);
  return isPlainObject(raw) ? { ...raw } : {};
}

async function buildConfigView(env: Env) {
  const pro = await storeProPrice(env);
  const settings = await getStoreSettings(env);
  const rawThreshold = await readSettingValue(env, LOW_STOCK_THRESHOLD_KEY);
  const lowStockThreshold =
    typeof rawThreshold === 'number' && Number.isSafeInteger(rawThreshold) && rawThreshold >= 0
      ? rawThreshold
      : 5;
  const feishu = await loadFeishuConfig(env);
  const membershipAnnualPriceCents = pro.memberPriceCents || pro.priceCents;
  return {
    membershipAnnualPriceCents,
    membershipAnnualPriceYuan: membershipAnnualPriceCents / 100,
    memberMonthlyOrderLimit: settings.memberMonthlyOrderLimit,
    memberAnnualOrderLimit: settings.memberAnnualOrderLimit,
    lowStockThreshold,
    notifyEnabled: Boolean(feishu.webhookUrl) && feishu.enabled,
    notifyOnPaid: feishu.notifyOnPaid,
    notifyOnManualOrder: feishu.notifyOnManualOrder,
    notifyOnLowStock: feishu.notifyOnLowStock,
    notifyOnAiHeartbeat: feishu.notifyOnAiHeartbeat,
    feishu: {
      webhookConfigured: Boolean(feishu.webhookUrl),
      webhookMasked: feishu.webhookUrl ? feishu.webhookUrl.replace(/hook\/.*/, 'hook/****') : '',
      hasSigningSecret: Boolean(feishu.signingSecret),
      source: feishu.source,
    },
  };
}

export async function getConfig(env: Env): Promise<Body> {
  await ensureCatalogSeeded(env);
  return { config: await buildConfigView(env) };
}

interface ParsedConfigPatch {
  membershipAnnualPriceCents?: number;
  memberMonthlyOrderLimit?: number;
  memberAnnualOrderLimit?: number;
  lowStockThreshold?: number;
  notifyEnabled?: boolean;
  notifyOnPaid?: boolean;
  notifyOnManualOrder?: boolean;
  notifyOnLowStock?: boolean;
  notifyOnAiHeartbeat?: boolean;
}

function parseConfigPatch(body: Body): ParsedConfigPatch {
  const parsed: ParsedConfigPatch = {};
  const setOnce = <K extends keyof ParsedConfigPatch>(key: K, value: ParsedConfigPatch[K]) => {
    if (parsed[key] !== undefined && parsed[key] !== value) {
      invalid(`配置字段 ${String(key)} 重复且值不一致`);
    }
    parsed[key] = value;
  };
  for (const key of Object.keys(body)) {
    if (META_FIELDS.has(key)) continue;
    if (SECRET_FIELD_PATTERN.test(key)) {
      throw new ApiError(400, 'FORBIDDEN_CONFIG_FIELD', `敏感配置字段不允许通过 AI 接口修改：${key}`);
    }
    const canonical = CONFIG_FIELD_MAP[key];
    if (!canonical) {
      throw new ApiError(400, 'INVALID_CONFIG_FIELD', `不支持的配置字段：${key}`);
    }
    const raw = body[key];
    if (raw === undefined || raw === null) continue;
    switch (canonical) {
      case 'membershipAnnualPriceCents': {
        const cents = integer(raw, 1);
        if (cents > 100_000_000) invalid('membershipAnnualPriceCents 超出范围');
        setOnce('membershipAnnualPriceCents', cents);
        break;
      }
      case 'membershipAnnualPriceYuan': {
        if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
          invalid('membershipAnnualPriceYuan 必须为大于 0 的数字');
        }
        const cents = Math.round(raw * 100);
        if (!Number.isSafeInteger(cents) || cents < 1) invalid('membershipAnnualPriceYuan 金额不合法');
        setOnce('membershipAnnualPriceCents', cents);
        break;
      }
      case 'memberMonthlyOrderLimit':
      case 'memberAnnualOrderLimit': {
        const value = integer(raw, 0);
        if (value > MAX_MEMBER_LIMIT) invalid(`${canonical} 超出范围`);
        setOnce(canonical, value);
        break;
      }
      case 'lowStockThreshold': {
        const value = integer(raw, 0);
        if (value > 1_000_000) invalid('lowStockThreshold 超出范围');
        setOnce('lowStockThreshold', value);
        break;
      }
      case 'notifyEnabled':
      case 'notifyOnPaid':
      case 'notifyOnManualOrder':
      case 'notifyOnLowStock':
      case 'notifyOnAiHeartbeat': {
        if (typeof raw !== 'boolean') invalid(`${canonical} 必须为布尔值`);
        setOnce(canonical, raw);
        break;
      }
      default:
        invalid(`不支持的配置字段：${key}`);
    }
  }
  return parsed;
}

function deepPriceDrop(beforeCents: number, afterCents: number): boolean {
  return beforeCents > 0 && afterCents < beforeCents * 0.75;
}

export async function updateConfig(op: Operation, body: Body): Promise<Body> {
  await ensureCatalogSeeded(op.env);
  const patch = parseConfigPatch(body);
  const keys = Object.keys(patch);
  if (!keys.length) invalid('未提供可更新配置字段');
  const beforeConfig = await buildConfigView(op.env);
  const pro = await storeProPrice(op.env);
  const currentSettings = await getStoreSettings(op.env);
  const rawThreshold = await readSettingValue(op.env, LOW_STOCK_THRESHOLD_KEY);
  const currentThreshold =
    typeof rawThreshold === 'number' && Number.isSafeInteger(rawThreshold) && rawThreshold >= 0
      ? rawThreshold
      : 5;
  const storedFeishu = await storedFeishuConfig(op.env);
  const currentFeishu = await loadFeishuConfig(op.env);
  const thresholdRows = await rows<{ sku_id: string; stock_threshold: number }>(
    op.db,
    'SELECT sku_id, stock_threshold FROM store_products ORDER BY sku_id ASC',
  );

  const priceChanging =
    patch.membershipAnnualPriceCents !== undefined &&
    patch.membershipAnnualPriceCents !== (pro.memberPriceCents || pro.priceCents);
  const deep =
    priceChanging &&
    deepPriceDrop(pro.memberPriceCents || pro.priceCents, patch.membershipAnnualPriceCents!);
  if (deep && !body.skipApproval && (op.actor !== 'owner' || op.requireReview)) {
    const nextPrice = patch.membershipAnnualPriceCents!;
    const beforePrice = pro.memberPriceCents || pro.priceCents;
    const summary = `会员年卡价格 ${beforePrice} 分 → ${nextPrice} 分（降幅超过 25%）`;
    return {
      ...propose(
        op,
        'config_update',
        STORE_PRO_SKU_ID,
        { configPatch: body, changes: [{ skuId: STORE_PRO_SKU_ID, before: beforePrice, after: nextPrice }] },
        summary,
      ),
    };
  }

  const nowIso = now();
  const statements: D1PreparedStatement[] = [];
  const settingsBefore: Record<string, unknown> = {};
  const settingsAfter: Record<string, unknown> = {};

  if (patch.memberMonthlyOrderLimit !== undefined) {
    settingsBefore.member_monthly_order_limit = currentSettings.memberMonthlyOrderLimit;
    settingsAfter.member_monthly_order_limit = patch.memberMonthlyOrderLimit;
    statements.push(
      settingUpsertStmt(op.env, 'member_monthly_order_limit', patch.memberMonthlyOrderLimit, nowIso),
    );
  }
  if (patch.memberAnnualOrderLimit !== undefined) {
    settingsBefore.member_annual_order_limit = currentSettings.memberAnnualOrderLimit;
    settingsAfter.member_annual_order_limit = patch.memberAnnualOrderLimit;
    statements.push(
      settingUpsertStmt(op.env, 'member_annual_order_limit', patch.memberAnnualOrderLimit, nowIso),
    );
  }
  if (patch.lowStockThreshold !== undefined) {
    settingsBefore[LOW_STOCK_THRESHOLD_KEY] = currentThreshold;
    settingsAfter[LOW_STOCK_THRESHOLD_KEY] = patch.lowStockThreshold;
    statements.push(
      settingUpsertStmt(op.env, LOW_STOCK_THRESHOLD_KEY, patch.lowStockThreshold, nowIso),
    );
    if (patch.lowStockThreshold !== currentThreshold) {
      statements.push(
        stmt(op.db, 'UPDATE store_products SET stock_threshold=?, updated_at=?', patch.lowStockThreshold, nowIso),
      );
    }
  }
  const feishuPatch: Record<string, unknown> = {};
  if (patch.notifyEnabled !== undefined) feishuPatch.enabled = patch.notifyEnabled;
  if (patch.notifyOnPaid !== undefined) feishuPatch.notifyOnPaid = patch.notifyOnPaid;
  if (patch.notifyOnManualOrder !== undefined) feishuPatch.notifyOnManualOrder = patch.notifyOnManualOrder;
  if (patch.notifyOnLowStock !== undefined) feishuPatch.notifyOnLowStock = patch.notifyOnLowStock;
  if (patch.notifyOnAiHeartbeat !== undefined) feishuPatch.notifyOnAiHeartbeat = patch.notifyOnAiHeartbeat;
  if (Object.keys(feishuPatch).length) {
    settingsBefore.feishu = {
      enabled: currentFeishu.enabled,
      notifyOnPaid: currentFeishu.notifyOnPaid,
      notifyOnManualOrder: currentFeishu.notifyOnManualOrder,
      notifyOnLowStock: currentFeishu.notifyOnLowStock,
      notifyOnAiHeartbeat: currentFeishu.notifyOnAiHeartbeat,
    };
    const nextFeishu = { ...storedFeishu, ...feishuPatch };
    if (nextFeishu.enabled === undefined) {
      nextFeishu.enabled = Boolean(storedFeishu.webhookUrl || currentFeishu.webhookUrl);
    }
    settingsAfter.feishu = {
      enabled: Boolean(nextFeishu.enabled),
      notifyOnPaid: nextFeishu.notifyOnPaid !== false,
      notifyOnManualOrder: nextFeishu.notifyOnManualOrder !== false,
      notifyOnLowStock: nextFeishu.notifyOnLowStock !== false,
      notifyOnAiHeartbeat: nextFeishu.notifyOnAiHeartbeat !== false,
    };
    statements.push(settingUpsertStmt(op.env, FEISHU_SETTINGS_KEY, nextFeishu, nowIso));
  }
  if (priceChanging) {
    statements.push(
      guard(
        op.db,
        "EXISTS(SELECT 1 FROM store_products WHERE sku_id='store-pro' AND updated_at=?)",
        pro.updatedAt,
      ),
      stmt(
        op.db,
        "UPDATE store_products SET price_cents=?, member_price_cents=?, updated_at=? WHERE sku_id='store-pro'",
        patch.membershipAnnualPriceCents,
        patch.membershipAnnualPriceCents,
        nowIso,
      ),
    );
  }
  const afterConfig = await buildConfigView(op.env);
  const projected = {
    ...afterConfig,
    ...(patch.membershipAnnualPriceCents !== undefined
      ? {
          membershipAnnualPriceCents: patch.membershipAnnualPriceCents,
          membershipAnnualPriceYuan: patch.membershipAnnualPriceCents / 100,
        }
      : {}),
    ...(patch.memberMonthlyOrderLimit !== undefined
      ? { memberMonthlyOrderLimit: patch.memberMonthlyOrderLimit }
      : {}),
    ...(patch.memberAnnualOrderLimit !== undefined
      ? { memberAnnualOrderLimit: patch.memberAnnualOrderLimit }
      : {}),
    ...(patch.lowStockThreshold !== undefined ? { lowStockThreshold: patch.lowStockThreshold } : {}),
    ...(patch.notifyEnabled !== undefined ? { notifyEnabled: patch.notifyEnabled } : {}),
    ...(patch.notifyOnPaid !== undefined ? { notifyOnPaid: patch.notifyOnPaid } : {}),
    ...(patch.notifyOnManualOrder !== undefined
      ? { notifyOnManualOrder: patch.notifyOnManualOrder }
      : {}),
    ...(patch.notifyOnLowStock !== undefined ? { notifyOnLowStock: patch.notifyOnLowStock } : {}),
    ...(patch.notifyOnAiHeartbeat !== undefined
      ? { notifyOnAiHeartbeat: patch.notifyOnAiHeartbeat }
      : {}),
  };
  const beforeSnapshot = {
    config: beforeConfig,
    raw: {
      settings: settingsBefore,
      storePro: priceChanging
        ? { priceCents: pro.priceCents, memberPriceCents: pro.memberPriceCents, updatedAt: pro.updatedAt }
        : null,
      productThresholds: patch.lowStockThreshold !== undefined ? thresholdRows : null,
      feishu: Object.keys(feishuPatch).length ? storedFeishu : null,
    },
  };
  const afterSnapshot = {
    config: projected,
    raw: {
      settings: settingsAfter,
      storePro: priceChanging
        ? {
            priceCents: patch.membershipAnnualPriceCents,
            memberPriceCents: patch.membershipAnnualPriceCents,
            updatedAt: nowIso,
          }
        : null,
      productThresholds: patch.lowStockThreshold !== undefined ? patch.lowStockThreshold : null,
      feishu: Object.keys(feishuPatch).length ? { ...storedFeishu, ...feishuPatch } : null,
    },
  };
  op.statements.push(
    ...statements,
    audit(op.db, op, 'config_update', 'config', 'store', beforeSnapshot, afterSnapshot),
  );
  const details = keys.map((key) => {
    const beforeValue = (beforeConfig as Record<string, unknown>)[key];
    const afterValue = (projected as Record<string, unknown>)[key];
    if (
      beforeValue === undefined ||
      typeof beforeValue === 'object' ||
      typeof afterValue === 'object'
    ) {
      return `${key} 已更新`;
    }
    return `${key}：${String(beforeValue)} → ${String(afterValue)}`;
  });
  notifyAiWrite(op, {
    action: 'config_update',
    targetIds: ['store'],
    summary: `更新商店配置 ${keys.join('、')}`,
    details,
  });
  return { config: projected, changed: keys };
}

/* -------------------------------------------------------------------------- */
/* 4. /terms/ 条款读写                                                         */
/* -------------------------------------------------------------------------- */

async function termsView(env: Env) {
  const terms = await handlePublicStoreTerms(env);
  return {
    termsTitle: String(terms.termsTitle ?? ''),
    termsContent: String(terms.termsContent ?? ''),
    afterSaleNotice: String(terms.afterSaleNotice ?? ''),
    contactWechat: String(terms.contactWechat ?? ''),
    memberQuotaPolicy: terms.memberQuotaPolicy,
    updatedAt: String(terms.updatedAt ?? ''),
  };
}

export async function getTerms(env: Env): Promise<Body> {
  await ensureCatalogSeeded(env);
  return { terms: await termsView(env) };
}

export async function updateTerms(op: Operation, body: Body): Promise<Body> {
  await ensureCatalogSeeded(op.env);
  const allowed = new Set([
    'termsTitle',
    'termsContent',
    'afterSaleNotice',
    'contactWechat',
    'dryRun',
    'reason',
    'idempotencyKey',
  ]);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) invalid(`不支持的条款字段：${key}`);
  }
  const hasAny = ['termsTitle', 'termsContent', 'afterSaleNotice', 'contactWechat'].some(
    (key) => body[key] !== undefined,
  );
  if (!hasAny) invalid('未提供可更新条款字段');
  const current = await termsView(op.env);
  const next = {
    termsTitle: current.termsTitle,
    termsContent: current.termsContent,
    afterSaleNotice: current.afterSaleNotice,
    contactWechat: current.contactWechat,
  };
  if (body.termsTitle !== undefined) next.termsTitle = text(body.termsTitle, 120, true);
  if (body.termsContent !== undefined) next.termsContent = text(body.termsContent, 12000, true);
  if (body.afterSaleNotice !== undefined) next.afterSaleNotice = text(body.afterSaleNotice, 500);
  if (body.contactWechat !== undefined) next.contactWechat = text(body.contactWechat, 80);
  const nowIso = now();
  op.statements.push(
    settingUpsertStmt(op.env, TERMS_KEYS.termsTitle, next.termsTitle, nowIso),
    settingUpsertStmt(op.env, TERMS_KEYS.termsContent, next.termsContent, nowIso),
    settingUpsertStmt(op.env, TERMS_KEYS.afterSaleNotice, next.afterSaleNotice, nowIso),
    settingUpsertStmt(op.env, TERMS_KEYS.contactWechat, next.contactWechat, nowIso),
    audit(
      op.db,
      op,
      'terms_update',
      'terms',
      'terms',
      {
        termsTitle: current.termsTitle,
        termsContent: current.termsContent,
        afterSaleNotice: current.afterSaleNotice,
        contactWechat: current.contactWechat,
      },
      next,
    ),
  );
  const details: string[] = [];
  for (const [key, label] of [
    ['termsTitle', '条款标题'],
    ['termsContent', '条款正文'],
    ['afterSaleNotice', '售后说明'],
    ['contactWechat', '联系微信'],
  ] as const) {
    if (String(current[key]) !== String(next[key])) {
      const beforeText = String(current[key]).slice(0, 60);
      const afterText = String(next[key]).slice(0, 60);
      details.push(`${label}：${beforeText || '（空）'} → ${afterText || '（空）'}`);
    }
  }
  if (details.length) {
    notifyAiWrite(op, {
      action: 'terms_update',
      targetIds: ['terms'],
      summary: `更新商店条款（${details.length} 项）`,
      details,
    });
  }
  return {
    terms: { ...next, memberQuotaPolicy: current.memberQuotaPolicy, updatedAt: nowIso },
  };
}

/* -------------------------------------------------------------------------- */
/* 5. 商品安全删除（历史订单降级停售 + 保护 store-pro）                          */
/* -------------------------------------------------------------------------- */

async function tableExists(env: Env, table: string): Promise<boolean> {
  const row = await stmt(
    env.STORE_DB!,
    "SELECT COUNT(*) AS total FROM sqlite_master WHERE type='table' AND name=?",
    table,
  ).first<{ total?: number }>();
  return Number(row?.total ?? 0) >= 1;
}

async function snapshotProductRelations(env: Env, skuId: string) {
  const db = env.STORE_DB!;
  const snapshot: Record<string, unknown> = {
    product: await stmt(db, 'SELECT * FROM store_products WHERE sku_id=?', skuId).first(),
    override: await stmt(db, 'SELECT * FROM store_product_overrides WHERE sku_id=?', skuId).first(),
  };
  if (await tableExists(env, 'store_sku_spu_map')) {
    snapshot.map = await stmt(db, 'SELECT * FROM store_sku_spu_map WHERE sku_id=?', skuId).first();
  }
  if (await tableExists(env, 'store_product_content')) {
    snapshot.content = await stmt(db, 'SELECT * FROM store_product_content WHERE sku_id=?', skuId).first();
  }
  if (await tableExists(env, 'store_sku_sourcing')) {
    snapshot.sourcing = await stmt(db, 'SELECT * FROM store_sku_sourcing WHERE sku_id=?', skuId).first();
  }
  if (await hasOps(env)) {
    snapshot.sources = await rows(db, 'SELECT * FROM store_sku_sources WHERE sku_id=?', skuId);
  }
  return snapshot;
}

export async function deleteProduct(op: Operation, skuIdRaw: unknown): Promise<Body> {
  await ensureCatalogSeeded(op.env);
  const skuId = text(skuIdRaw, 48, true);
  if (skuId === STORE_PRO_SKU_ID) {
    throw new ApiError(
      409,
      'STORE_PRO_PROTECTED',
      '核心会员商品 store-pro 受保护，不允许删除；如需停售请仅下架',
    );
  }
  const existing = await stmt(
    op.db,
    'SELECT * FROM store_products WHERE sku_id=?',
    skuId,
  ).first<StoreProductRow>();
  if (!existing) throw new ApiError(404, 'SKU_NOT_FOUND', '商品不存在');
  const orderCountRow = await stmt(
    op.db,
    'SELECT COUNT(*) AS total FROM store_orders WHERE sku_id=?',
    skuId,
  ).first<{ total?: number }>();
  let orderCount = Number(orderCountRow?.total ?? 0);
  if (await tableExists(op.env, 'store_order_items')) {
    const itemRef = await stmt(
      op.db,
      'SELECT COUNT(*) AS total FROM store_order_items WHERE sku_id=?',
      skuId,
    ).first<{ total?: number }>();
    orderCount += Number(itemRef?.total ?? 0);
  }
  const nowIso = now();
  if (orderCount > 0) {
    // 历史订单存在：强制安全降级为停售下架，不物理删除
    const before = { product: { ...existing }, orderCount };
    const after = {
      deleted: false,
      degraded: true,
      action: 'offline',
      skuId,
      reason: '存在历史订单引用，已安全降级为停售下架并保留历史订单与审计记录',
      active: 0,
      updatedAt: nowIso,
    };
    op.statements.push(
      guard(
        op.db,
        'EXISTS(SELECT 1 FROM store_products WHERE sku_id=? AND updated_at=?)',
        skuId,
        existing.updated_at,
      ),
      stmt(op.db, 'UPDATE store_products SET active=0, updated_at=? WHERE sku_id=?', nowIso, skuId),
      audit(op.db, op, 'product_delete', 'sku', skuId, before, after),
    );
    notifyAiWrite(op, {
      action: 'product_delete',
      targetIds: [skuId],
      summary: `安全下架商品 ${skuId}`,
      details: [`商品 ${skuId}（${existing.name}）存在 ${orderCount} 笔历史订单，已降级为停售下架`],
    });
    return {
      skuId,
      deleted: false,
      degraded: true,
      action: 'offline',
      orderCount,
      reason: after.reason,
      active: false,
    };
  }
  const snapshot = await snapshotProductRelations(op.env, skuId);
  const before = { ...snapshot, orderCount };
  const after = { deleted: true, degraded: false, skuId, updatedAt: nowIso };
  const orderRefCondition = (await tableExists(op.env, 'store_order_items'))
    ? 'NOT EXISTS(SELECT 1 FROM store_orders WHERE sku_id=?) AND NOT EXISTS(SELECT 1 FROM store_order_items WHERE sku_id=?)'
    : 'NOT EXISTS(SELECT 1 FROM store_orders WHERE sku_id=?)';
  op.statements.push(
    guard(
      op.db,
      `EXISTS(SELECT 1 FROM store_products WHERE sku_id=? AND updated_at=?) AND ${orderRefCondition}`,
      skuId,
      existing.updated_at,
      skuId,
      ...(orderRefCondition.includes('store_order_items') ? [skuId] : []),
    ),
    ...(await buildProductDeleteStatements(op.env, skuId)),
    audit(op.db, op, 'product_delete', 'sku', skuId, before, after),
  );
  notifyAiWrite(op, {
    action: 'product_delete',
    targetIds: [skuId],
    summary: `删除商品 ${skuId}`,
    details: [`物理删除商品 ${skuId}（${existing.name}），无历史订单引用`],
  });
  return { skuId, deleted: true, degraded: false, orderCount: 0 };
}

/* -------------------------------------------------------------------------- */
/* 6. 云端店长心跳                                                             */
/* -------------------------------------------------------------------------- */

function sanitizeMeta(value: unknown, depth = 0): unknown {
  if (depth > 4) return undefined;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => sanitizeMeta(item, depth + 1));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (SECRET_FIELD_PATTERN.test(key)) continue;
      const clean = sanitizeMeta(item, depth + 1);
      if (clean !== undefined) out[key] = clean;
    }
    return out;
  }
  if (typeof value === 'string') return value.slice(0, 500);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  return undefined;
}

export async function postHeartbeat(
  op: Operation,
  body: Body,
  ctx?: WaitUntilLike,
): Promise<Body> {
  if (!(await hasHeartbeatTable(op.env))) {
    throw new ApiError(503, 'STORE_SCHEMA_NOT_READY', '心跳表尚未迁移（请先应用 0011 迁移）');
  }
  const status = body.status === undefined ? 'online' : text(body.status, 32, true);
  if (!(HEARTBEAT_STATUSES as readonly string[]).includes(status)) {
    invalid(`status 仅支持 ${HEARTBEAT_STATUSES.join(' / ')}`);
  }
  const summary = text(body.summary ?? '', 500);
  const existing = await loadHeartbeat(op.env, op.actor);
  let timeoutMinutes =
    existing && Number.isFinite(Number(existing.timeout_minutes)) && Number(existing.timeout_minutes) >= 1
      ? Math.trunc(Number(existing.timeout_minutes))
      : DEFAULT_HEARTBEAT_TIMEOUT_MINUTES;
  if (body.timeoutMinutes !== undefined || body.timeout_minutes !== undefined) {
    const raw = body.timeoutMinutes ?? body.timeout_minutes;
    const value = integer(raw, 1);
    if (value > 1440) invalid('timeoutMinutes 必须为 1–1440 的整数');
    timeoutMinutes = value;
  }
  let meta: Record<string, unknown> = {};
  if (body.meta !== undefined && body.meta !== null) {
    if (!isPlainObject(body.meta)) invalid('meta 必须为对象');
    const cleaned = sanitizeMeta(body.meta);
    meta = isPlainObject(cleaned) ? cleaned : {};
  }
  const metaJson = JSON.stringify({ ...meta, summary });
  if (metaJson.length > 4000) invalid('meta 序列化后过长');
  const nowIso = now();
  const wasAlerted = Boolean(existing?.alerted_at);
  const previousView = existing ? buildHeartbeatView(existing) : null;
  const before = existing
    ? {
        lastHeartbeatAt: existing.last_heartbeat_at,
        status: existing.status,
        alertedAt: existing.alerted_at,
        alertReason: existing.alert_reason,
        timeoutMinutes: existing.timeout_minutes,
      }
    : {};
  const after = {
    lastHeartbeatAt: nowIso,
    status,
    summary,
    timeoutMinutes,
    recoveredFromAlert: wasAlerted,
  };
  op.statements.push(
    heartbeatUpsertStatement(op.env, {
      actor: op.actor,
      lastHeartbeatAt: nowIso,
      status,
      metaJson,
      timeoutMinutes,
      nowIso,
    }),
    audit(op.db, op, 'heartbeat', 'agent', op.actor, before, after),
  );
  if (wasAlerted) {
    op.notify.push(() =>
      scheduleAiHeartbeatRecoveredNotify(op.env, ctx, {
        actor: op.actor,
        lastHeartbeatAt: nowIso,
        offlineMinutes: previousView?.offlineMinutes,
        status,
        summary,
        timeIso: nowIso,
      }),
    );
  }
  const view = buildHeartbeatView(
    {
      actor: op.actor,
      last_heartbeat_at: nowIso,
      status,
      meta_json: metaJson,
      timeout_minutes: timeoutMinutes,
      alert_enabled: 1,
      alerted_at: null,
      alert_reason: null,
      created_at: existing?.created_at ?? nowIso,
      updated_at: nowIso,
    } satisfies HeartbeatRow,
    Date.parse(nowIso),
  );
  return { heartbeat: view, recovered: wasAlerted };
}

export async function getHeartbeats(env: Env, actor?: string): Promise<Body> {
  if (actor) {
    const row = await loadHeartbeat(env, actor);
    const items = row ? [buildHeartbeatView(row)] : [];
    return { heartbeats: items, total: items.length };
  }
  const summary = await heartbeatSummary(env);
  return {
    heartbeats: summary.items,
    total: summary.total,
    online: summary.online,
    timedOut: summary.timedOut,
  };
}

/* -------------------------------------------------------------------------- */
/* 7. 扩展动作回滚                                                             */
/* -------------------------------------------------------------------------- */

function restoreRowStatement(env: Env, table: string, data: unknown): D1PreparedStatement | null {
  if (!data) return null;
  const record = object(data);
  const fields = Object.keys(record);
  if (!fields.length || !fields.every((key) => /^[a-z_]+$/.test(key))) invalid('无效快照');
  return stmt(
    env.STORE_DB!,
    `INSERT OR REPLACE INTO ${table} (${fields.join(',')}) VALUES (${fields.map(() => '?')})`,
    ...Object.values(record),
  );
}

/**
 * 处理新增 AI 动作的回滚。返回 null 表示交给 ai-api.ts 既有回滚分支。
 */
export async function rollbackExtended(
  op: Operation,
  row: Record<string, unknown>,
  before: Body,
  after: Body,
): Promise<{ skuId: string; restored: unknown; extra?: Body } | null> {
  const db = op.db;
  const conflict = () => {
    throw new ApiError(409, 'STALE_STATE', '已有后续变更，不能覆盖');
  };
  const action = String(row.action ?? '');
  const target = String(row.target_id ?? '');
  const nowIso = now();

  if (action === 'inventory_adjust') {
    const skuId = target;
    const current = await stmt(db, 'SELECT * FROM store_products WHERE sku_id=?', skuId).first<
      StoreProductRow
    >();
    if (!current) return conflict();
    if (current.updated_at !== after.updatedAt) conflict();
    op.statements.push(
      guard(
        db,
        'EXISTS(SELECT 1 FROM store_products WHERE sku_id=? AND updated_at=?)',
        skuId,
        current.updated_at,
      ),
      stmt(
        db,
        'UPDATE store_products SET inventory_mode=?, service_quota=?, updated_at=? WHERE sku_id=?',
        before.inventoryMode,
        before.serviceQuota,
        nowIso,
        skuId,
      ),
    );
    return { skuId, restored: before };
  }

  if (action === 'coupon_upsert') {
    const code = target;
    const current = await stmt(db, 'SELECT * FROM store_coupons WHERE code=?', code).first<
      StoreCouponRow
    >();
    const beforeRow = before && 'code' in before ? before : null;
    if (beforeRow) {
      if (!current) return conflict();
      if (current.updated_at !== after.updatedAt) conflict();
      const restore = restoreRowStatement(op.env, 'store_coupons', beforeRow);
      if (restore) op.statements.push(restore);
    } else {
      if (!current) return conflict();
      if (current.updated_at !== after.updatedAt) conflict();
      op.statements.push(
        guard(
          db,
          'EXISTS(SELECT 1 FROM store_coupons WHERE code=? AND updated_at=?)',
          code,
          current.updated_at,
        ),
        stmt(db, 'DELETE FROM store_coupons WHERE code=?', code),
      );
    }
    return { skuId: code, restored: beforeRow ?? { code, deleted: true } };
  }

  if (action === 'coupon_delete') {
    const code = target;
    const current = await stmt(db, 'SELECT 1 AS hit FROM store_coupons WHERE code=?', code).first();
    if (current) conflict();
    const restore = restoreRowStatement(op.env, 'store_coupons', before);
    op.statements.push(
      guard(db, 'NOT EXISTS(SELECT 1 FROM store_coupons WHERE code=?)', code),
      ...(restore ? [restore] : []),
    );
    return { skuId: code, restored: before };
  }

  if (action === 'config_update') {
    const rawBefore = isPlainObject(before.raw) ? before.raw : {};
    const rawAfter = isPlainObject(after.raw) ? after.raw : {};
    const settingsBefore = isPlainObject(rawBefore.settings) ? rawBefore.settings : {};
    for (const [key, value] of Object.entries(settingsBefore)) {
      if (key === 'feishu') continue;
      op.statements.push(settingUpsertStmt(op.env, key, value, nowIso));
    }
    if (rawBefore.feishu !== null && rawBefore.feishu !== undefined) {
      const stored = isPlainObject(rawBefore.feishu) ? rawBefore.feishu : {};
      op.statements.push(settingUpsertStmt(op.env, FEISHU_SETTINGS_KEY, stored, nowIso));
    }
    const proAfter = isPlainObject(rawAfter.storePro) ? rawAfter.storePro : null;
    const proBefore = isPlainObject(rawBefore.storePro) ? rawBefore.storePro : null;
    if (proBefore) {
      if (proAfter && typeof proAfter.updatedAt === 'string') {
        op.statements.push(
          guard(
            db,
            "EXISTS(SELECT 1 FROM store_products WHERE sku_id='store-pro' AND updated_at=?)",
            proAfter.updatedAt,
          ),
        );
      }
      op.statements.push(
        stmt(
          db,
          "UPDATE store_products SET price_cents=?, member_price_cents=?, updated_at=? WHERE sku_id='store-pro'",
          proBefore.priceCents,
          proBefore.memberPriceCents,
          nowIso,
        ),
      );
    }
    if (Array.isArray(rawBefore.productThresholds)) {
      for (const item of rawBefore.productThresholds as Array<{ sku_id?: unknown; stock_threshold?: unknown }>) {
        if (typeof item.sku_id !== 'string') continue;
        op.statements.push(
          stmt(
            db,
            'UPDATE store_products SET stock_threshold=?, updated_at=? WHERE sku_id=?',
            Number(item.stock_threshold ?? 5),
            nowIso,
            item.sku_id,
          ),
        );
      }
    }
    return { skuId: 'store', restored: before.config ?? before };
  }

  if (action === 'terms_update') {
    for (const key of Object.keys(TERMS_KEYS) as Array<keyof typeof TERMS_KEYS>) {
      const value = before[key] ?? '';
      op.statements.push(settingUpsertStmt(op.env, TERMS_KEYS[key], value, nowIso));
    }
    return { skuId: 'terms', restored: before };
  }

  if (action === 'product_delete') {
    const skuId = target;
    const current = await stmt(db, 'SELECT * FROM store_products WHERE sku_id=?', skuId).first<
      StoreProductRow
    >();
    const wasDeleted = after.deleted === true;
    if (wasDeleted) {
      if (current) conflict();
      op.statements.push(guard(db, 'NOT EXISTS(SELECT 1 FROM store_products WHERE sku_id=?)', skuId));
      for (const [table, key] of [
        ['store_products', 'product'],
        ['store_product_overrides', 'override'],
        ['store_sku_spu_map', 'map'],
        ['store_product_content', 'content'],
        ['store_sku_sourcing', 'sourcing'],
      ] as const) {
        const restore = restoreRowStatement(op.env, table, before[key]);
        if (restore) op.statements.push(restore);
      }
      if (Array.isArray(before.sources)) {
        for (const source of before.sources) {
          const restore = restoreRowStatement(op.env, 'store_sku_sources', source);
          if (restore) op.statements.push(restore);
        }
      }
      const productBefore = isPlainObject(before.product) ? before.product : null;
      return { skuId, restored: productBefore ?? before };
    }
    if (!current) return conflict();
    if (typeof after.updatedAt === 'string' && current.updated_at !== after.updatedAt) conflict();
    const productBefore = isPlainObject(before.product) ? before.product : {};
    op.statements.push(
      guard(
        db,
        'EXISTS(SELECT 1 FROM store_products WHERE sku_id=? AND updated_at=?)',
        skuId,
        current.updated_at,
      ),
      stmt(
        db,
        'UPDATE store_products SET active=?, updated_at=? WHERE sku_id=?',
        Number(productBefore.active ?? 1),
        nowIso,
        skuId,
      ),
    );
    return { skuId, restored: before };
  }

  return null;
}
