/**
 * 统一结算报价（纯计算，不写库、不占库存、不占额度）
 * ---------------------------------------------------------------------------
 * - 多商品：去重合并、数量 1–20、SPU 规格映射、purchase_mode=member_only 拦截
 * - 会员价：有效会员且额度未超限用会员价；额度超限整体回退原价（guest_fallback）
 * - 顺手加购 ¥99 年卡（store-pro）：独立行，不参与优惠券，不计会员额度
 * - 优惠券：fixed_cents / percent 按适用行小计比例分摊，最后一行吸收舍入差
 * - 保证 sum(lineAmountCents) === totalCents
 */

import type { CatalogItem, Env } from './types.ts';
import { ApiError } from './errors.ts';
import {
  getEffectiveCatalog,
  parseAmountToCents,
  sanitizeText,
} from './catalog.ts';
import {
  COUPON_CODE_PATTERN,
  STORE_PRO_SKU_ID,
  evaluateCoupon,
  fetchCouponRow,
  findDynamicProduct,
  normalizeCouponCode,
  parseApplicableSkus,
  resolveStoreProMembershipPriceCents,
  type StoreCouponRow,
} from './catalog-promo.ts';
import {
  computeMemberQuota,
  getMemberQuotaLimits,
  getShanghaiMonthWindow,
  type MemberQuotaSummary,
} from './member-quota.ts';
import { dbAll } from './store-v2-schema.ts';
import { normalizeInventoryMode, normalizeServiceQuota, type InventoryMode } from './inventory.ts';

export const QUOTE_MAX_SKUS = 20;
export const QUOTE_MAX_QTY_PER_SKU = 20;
export const QUOTE_TTL_MS = 15 * 60 * 1000;
export const SKU_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,47}$/;

export type QuotePricingTier = 'member' | 'non_member' | 'guest_fallback';
export type QuoteQuotaFallbackReason = 'MONTHLY_LIMIT_REACHED' | 'ANNUAL_LIMIT_REACHED' | null;

export interface QuoteItemInput {
  skuId: string;
  quantity: number;
}

export interface QuoteIdentity {
  /** 登录用户 id（未登录为 null） */
  userId: string | null;
  /** 是否识别到有效未过期会员 */
  memberActive: boolean;
  membershipId: string | null;
  membershipExpiresAt: string | null;
  source: 'session' | 'member_proof' | 'member_contact' | 'auto_contact' | 'none';
  /** 可选：调用方已计算的额度，避免重复查询 */
  quota?: MemberQuotaSummary | null;
}

export interface QuoteLine {
  skuId: string;
  spuId: string;
  name: string;
  specLabel: string;
  quantity: number;
  unitPriceCents: number;
  originalUnitPriceCents: number;
  memberPriceCents: number;
  memberPriced: boolean;
  lineSubtotalCents: number;
  lineDiscountCents: number;
  lineAmountCents: number;
  available: boolean;
  reason: string;
  purchaseMode: 'guest' | 'member_only';
  deliveryLabel: string;
  countsForQuota: boolean;
  isMembershipLine: boolean;
  fulfillmentKind: string;
  checkoutMode: string;
  bundleTargetSku: string;
  requiresAccountInput: boolean;
  accountInputLabel: string;
  imageUrl: string;
  inventoryMode: InventoryMode;
  serviceQuota: number;
}

export interface QuoteCouponView {
  code: string;
  title: string;
  discountCents: number;
  valid: boolean;
  reason: string;
  exhausted: boolean;
}

export interface QuoteQuotaView {
  limit: { monthly: number; annual: number };
  used: { monthly: number; annual: number };
  remaining: { monthly: number | null; annual: number | null };
  countsThisOrder: number;
}

export interface StoreCheckoutQuote {
  items: QuoteLine[];
  subtotalCents: number;
  productDiscountCents: number;
  membershipCents: number;
  totalCents: number;
  pricingTier: QuotePricingTier;
  quotaFallbackReason: QuoteQuotaFallbackReason;
  bundleMembershipIncluded: boolean;
  bundleEligible: boolean;
  bundleReason: string;
  coupon: QuoteCouponView;
  quota: QuoteQuotaView;
  expiresAt: string;
  /** 内部字段：是否含 member_only 不可用行 */
  hasUnavailable: boolean;
  allAvailable: boolean;
  countsForQuota: boolean;
}

export interface QuoteInput {
  items: QuoteItemInput[];
  couponCode?: string;
  includeMembership?: boolean;
  nowMs?: number;
  /** 游客结算开关（默认 true） */
  guestCheckoutEnabled?: boolean;
  /** 是否强制校验优惠券（下单时为 true：无效直接抛错） */
  strictCoupon?: boolean;
}

/* -------------------------------------------------------------------------- */
/* 输入规范化                                                                  */
/* -------------------------------------------------------------------------- */

export function normalizePurchaseMode(raw: unknown): 'guest' | 'member_only' {
  return raw === 'member_only' ? 'member_only' : 'guest';
}

export function parseQuoteItems(raw: unknown, options: { maxSkus?: number; maxQty?: number } = {}): QuoteItemInput[] {
  const maxSkus = options.maxSkus ?? QUOTE_MAX_SKUS;
  const maxQty = options.maxQty ?? QUOTE_MAX_QTY_PER_SKU;
  if (!Array.isArray(raw)) {
    throw new ApiError(400, 'INVALID_ITEMS', 'items 必须为非空数组');
  }
  if (raw.length === 0) {
    throw new ApiError(400, 'INVALID_ITEMS', 'items 不能为空');
  }
  if (raw.length > 200) {
    throw new ApiError(400, 'INVALID_ITEMS', '商品条目过多');
  }
  const merged = new Map<string, number>();
  const order: string[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new ApiError(400, 'INVALID_ITEMS', 'items 条目格式不合法');
    }
    const record = entry as Record<string, unknown>;
    if (typeof record.skuId !== 'string') {
      throw new ApiError(400, 'INVALID_ITEMS', 'skuId 必须为字符串');
    }
    const skuId = sanitizeText(record.skuId, 64);
    if (!skuId || !SKU_ID_PATTERN.test(skuId)) {
      throw new ApiError(400, 'INVALID_SKU', 'skuId 格式不合法');
    }
    let quantity = 1;
    if (record.quantity !== undefined && record.quantity !== null) {
      if (
        typeof record.quantity !== 'number' ||
        !Number.isInteger(record.quantity) ||
        record.quantity < 1 ||
        record.quantity > maxQty
      ) {
        throw new ApiError(400, 'INVALID_QUANTITY', `quantity 必须为 1–${maxQty} 的整数`);
      }
      quantity = record.quantity;
    }
    if (!merged.has(skuId)) {
      merged.set(skuId, 0);
      order.push(skuId);
    }
    const next = (merged.get(skuId) ?? 0) + quantity;
    if (next > maxQty) {
      throw new ApiError(400, 'INVALID_QUANTITY', `单个商品数量不能超过 ${maxQty}`);
    }
    merged.set(skuId, next);
  }
  if (order.length > maxSkus) {
    throw new ApiError(400, 'INVALID_ITEMS', `单笔订单最多包含 ${maxSkus} 种商品`);
  }
  return order.map((skuId) => ({ skuId, quantity: merged.get(skuId) ?? 1 }));
}

/* -------------------------------------------------------------------------- */
/* 商品与 SPU 读取                                                             */
/* -------------------------------------------------------------------------- */

interface ResolvedProduct {
  skuId: string;
  name: string;
  priceCents: number;
  memberPriceCents: number;
  originalPriceCents: number;
  active: boolean;
  checkoutMode: string;
  fulfillmentKind: string;
  purchaseMode: 'guest' | 'member_only';
  deliveryLabel: string;
  bundleTargetSku: string;
  requiresAccountInput: boolean;
  accountInputLabel: string;
  imageUrl: string;
  description: string;
  specLabel: string;
  spuId: string;
  inventoryMode: InventoryMode;
  serviceQuota: number;
}

async function loadSpuMap(env: Env): Promise<Map<string, { spuId: string; specLabel: string }>> {
  const map = new Map<string, { spuId: string; specLabel: string }>();
  try {
    const rows = await dbAll<{ sku_id: string; spu_id: string; spec_label: string }>(
      env,
      'SELECT sku_id, spu_id, spec_label FROM store_sku_spu_map'
    );
    for (const row of rows) {
      const spuId = String(row.spu_id || '').trim();
      if (!spuId) continue;
      map.set(String(row.sku_id), { spuId, specLabel: String(row.spec_label || '') });
    }
  } catch {
    // 0007 未迁移时降级为独立单规格 SPU
  }
  return map;
}

function resolveLegacyStoreProduct(env: Env, skuId: string, catalog: CatalogItem[]): ResolvedProduct | null {
  const item = catalog.find((entry) => entry.skuId === skuId);
  if (!item) return null;
  const memberRaw = parseAmountToCents(item.memberPrice);
  const referenceCents = parseAmountToCents(item.referencePrice);
  const priceCents = referenceCents !== null && referenceCents > 0 ? referenceCents : memberRaw ?? 0;
  const memberPriceCents = memberRaw !== null && memberRaw > 0 ? memberRaw : priceCents;
  const originalCents = referenceCents !== null && referenceCents > 0 ? referenceCents : 0;
  return {
    skuId,
    name: sanitizeText(item.name, 120),
    priceCents,
    memberPriceCents,
    originalPriceCents: originalCents,
    active: item.active !== false,
    checkoutMode: 'online',
    fulfillmentKind: item.bizType === 'membership' ? 'membership_annual' : 'voucher_topup',
    purchaseMode: 'guest',
    deliveryLabel: '',
    bundleTargetSku: '',
    requiresAccountInput: false,
    accountInputLabel: '',
    imageUrl: '',
    description: sanitizeText(item.description || '', 500),
    specLabel: sanitizeText(item.spec || '', 64),
    spuId: skuId,
    inventoryMode: 'unlimited',
    serviceQuota: 0,
  };
}

async function resolveProducts(
  env: Env,
  items: QuoteItemInput[]
): Promise<Map<string, ResolvedProduct>> {
  const result = new Map<string, ResolvedProduct>();
  const spuMap = await loadSpuMap(env);
  let catalogCache: CatalogItem[] | null = null;
  for (const item of items) {
    const skuId = item.skuId;
    if (result.has(skuId)) continue;
    const dynamic = await findDynamicProduct(env, skuId);
    if (dynamic) {
      const row = dynamic as unknown as Record<string, unknown>;
      const spuInfo = spuMap.get(skuId);
      const spuId = skuId !== STORE_PRO_SKU_ID && spuInfo && spuInfo.spuId ? spuInfo.spuId : skuId;
      const specLabel = skuId !== STORE_PRO_SKU_ID && spuInfo ? spuInfo.specLabel : '';
      result.set(skuId, {
        skuId,
        name: sanitizeText(dynamic.name, 120),
        priceCents: Number(dynamic.price_cents) || 0,
        memberPriceCents: Number(dynamic.member_price_cents) || 0,
        originalPriceCents: Number(dynamic.original_price_cents) || 0,
        active: Number(dynamic.active) === 1,
        checkoutMode: String(dynamic.checkout_mode || 'online'),
        fulfillmentKind: String(dynamic.fulfillment_kind || 'voucher_topup'),
        purchaseMode: normalizePurchaseMode(row.purchase_mode),
        deliveryLabel: sanitizeText(typeof row.delivery_label === 'string' ? row.delivery_label : '', 80),
        bundleTargetSku: String(dynamic.bundle_target_sku || ''),
        requiresAccountInput: Number(dynamic.requires_account_input) === 1,
        accountInputLabel: String(dynamic.account_input_label || ''),
        imageUrl: String(dynamic.image_url || ''),
        description: String(dynamic.description || ''),
        specLabel,
        spuId,
        inventoryMode: normalizeInventoryMode(row.inventory_mode, {
          sku_id: skuId,
          category: dynamic.category,
          fulfillment_kind: dynamic.fulfillment_kind,
        }),
        serviceQuota: normalizeServiceQuota(row.service_quota),
      });
      continue;
    }
    if (!catalogCache) {
      catalogCache = await getEffectiveCatalog(env.STORE_KV);
    }
    const legacy = resolveLegacyStoreProduct(env, skuId, catalogCache);
    if (!legacy) {
      throw new ApiError(404, 'SKU_NOT_FOUND', '商品不存在或已下架');
    }
    const spuInfo = spuMap.get(skuId);
    if (skuId !== STORE_PRO_SKU_ID && spuInfo && spuInfo.spuId) {
      legacy.spuId = spuInfo.spuId;
      legacy.specLabel = spuInfo.specLabel;
    }
    result.set(skuId, legacy);
  }
  return result;
}

/* -------------------------------------------------------------------------- */
/* 报价主函数                                                                  */
/* -------------------------------------------------------------------------- */

function buildQuotaView(
  quota: MemberQuotaSummary | null,
  limits: { monthlyLimit: number; annualLimit: number },
  countsThisOrder: number
): QuoteQuotaView {
  const monthlyUsed = quota ? quota.monthlyUsed : 0;
  const annualUsed = quota ? quota.annualUsed : 0;
  return {
    limit: { monthly: limits.monthlyLimit, annual: limits.annualLimit },
    used: { monthly: monthlyUsed, annual: annualUsed },
    remaining: {
      monthly: quota ? quota.monthlyRemaining : limits.monthlyLimit,
      annual: quota ? quota.annualRemaining : limits.annualLimit,
    },
    countsThisOrder,
  };
}

function roundRatioDiscount(totalDiscount: number, weights: number[], totalWeight: number): number[] {
  if (totalDiscount <= 0 || totalWeight <= 0) return weights.map(() => 0);
  const result: number[] = [];
  let allocated = 0;
  let lastPositive = -1;
  for (let i = 0; i < weights.length; i += 1) {
    const weight = weights[i];
    if (weight <= 0) {
      result.push(0);
      continue;
    }
    lastPositive = i;
    const share = Math.floor((totalDiscount * weight) / totalWeight);
    result.push(share);
    allocated += share;
  }
  if (lastPositive >= 0) {
    const remainder = totalDiscount - allocated;
    if (remainder !== 0) result[lastPositive] += remainder;
  }
  return result;
}

export async function quoteStoreCheckout(
  env: Env,
  input: QuoteInput,
  identity: QuoteIdentity
): Promise<StoreCheckoutQuote> {
  const nowMs = input.nowMs ?? Date.now();
  const includeMembership = input.includeMembership === true;
  const items = parseQuoteItems(input.items);
  const products = await resolveProducts(env, items);

  const limits = await getMemberQuotaLimits(env);
  const memberActive = identity.memberActive === true;
  let quota: MemberQuotaSummary | null = identity.quota ?? null;
  if (memberActive && identity.membershipId && !quota) {
    quota = await computeMemberQuota(env, identity.membershipId, nowMs);
  }
  const quotaEligible = memberActive ? (quota ? quota.eligible : true) : false;

  let pricingTier: QuotePricingTier;
  let quotaFallbackReason: QuoteQuotaFallbackReason = null;
  if (memberActive) {
    if (quotaEligible) {
      pricingTier = 'member';
    } else {
      pricingTier = 'guest_fallback';
      quotaFallbackReason = quota && quota.exceededType === 'annual' ? 'ANNUAL_LIMIT_REACHED' : 'MONTHLY_LIMIT_REACHED';
    }
  } else {
    pricingTier = 'non_member';
  }
  const useMemberPrice = pricingTier === 'member';

  const lines: QuoteLine[] = [];
  const productLines: QuoteLine[] = [];
  let hasMemberOnlyLine = false;

  for (const item of items) {
    const product = products.get(item.skuId);
    if (!product) {
      throw new ApiError(404, 'SKU_NOT_FOUND', '商品不存在或已下架');
    }
    const isMembershipSku = item.skuId === STORE_PRO_SKU_ID;
    const isMemberOnly = product.purchaseMode === 'member_only' && !isMembershipSku;
    if (isMemberOnly) hasMemberOnlyLine = true;
    let reason = '';
    if (!product.active) reason = 'SKU_UNAVAILABLE';
    else if (product.checkoutMode === 'inquiry') reason = 'CHECKOUT_MODE_INQUIRY';
    else if (product.checkoutMode === 'manual') reason = 'CHECKOUT_MODE_MANUAL';
    else if (isMemberOnly && !memberActive) reason = 'MEMBER_ONLY';
    else if (product.inventoryMode === 'quota' && product.serviceQuota < item.quantity) {
      reason = 'OUT_OF_STOCK';
    }
    const available = reason === '';

    const original = product.priceCents;
    const memberRaw = product.memberPriceCents;
    const canUseMember = useMemberPrice && memberRaw > 0 && memberRaw < original;
    const unitPrice = canUseMember ? memberRaw : original;
    if (!Number.isSafeInteger(unitPrice) || unitPrice <= 0) {
      throw new ApiError(500, 'INVALID_CATALOG_PRICE', '商品目录价格配置异常');
    }
    const lineSubtotal = unitPrice * item.quantity;
    const line: QuoteLine = {
      skuId: item.skuId,
      spuId: product.spuId,
      name: product.name,
      specLabel: product.specLabel,
      quantity: item.quantity,
      unitPriceCents: unitPrice,
      originalUnitPriceCents: original,
      memberPriceCents: memberRaw,
      memberPriced: canUseMember,
      lineSubtotalCents: lineSubtotal,
      lineDiscountCents: 0,
      lineAmountCents: lineSubtotal,
      available,
      reason,
      purchaseMode: isMembershipSku ? 'guest' : product.purchaseMode,
      deliveryLabel: product.deliveryLabel,
      countsForQuota: !isMembershipSku && available,
      isMembershipLine: isMembershipSku,
      fulfillmentKind: product.fulfillmentKind,
      checkoutMode: product.checkoutMode,
      bundleTargetSku: product.bundleTargetSku,
      requiresAccountInput: product.requiresAccountInput,
      accountInputLabel: product.accountInputLabel,
      imageUrl: product.imageUrl,
      inventoryMode: product.inventoryMode,
      serviceQuota: product.serviceQuota,
    };
    lines.push(line);
    if (!isMembershipSku) productLines.push(line);
  }

  // 顺手加购 ¥99 年卡：仅非有效会员
  let bundleEligible = false;
  let bundleReason = '';
  let bundleMembershipIncluded = false;
  let bundleLine: QuoteLine | null = null;
  if (includeMembership) {
    if (memberActive) {
      bundleEligible = false;
      bundleReason = 'ALREADY_ACTIVE_MEMBER';
    } else {
      bundleEligible = true;
      bundleMembershipIncluded = true;
      const proPrice = await resolveStoreProMembershipPriceCents(env);
      bundleLine = {
        skuId: STORE_PRO_SKU_ID,
        spuId: STORE_PRO_SKU_ID,
        name: '商店年度会员',
        specLabel: '',
        quantity: 1,
        unitPriceCents: proPrice,
        originalUnitPriceCents: proPrice,
        memberPriceCents: proPrice,
        memberPriced: false,
        lineSubtotalCents: proPrice,
        lineDiscountCents: 0,
        lineAmountCents: proPrice,
        available: true,
        reason: '',
        purchaseMode: 'guest',
        deliveryLabel: '',
        countsForQuota: false,
        isMembershipLine: true,
        fulfillmentKind: 'membership_annual',
        checkoutMode: 'online',
        bundleTargetSku: '',
        requiresAccountInput: false,
        accountInputLabel: '',
        imageUrl: '',
        inventoryMode: 'unlimited',
        serviceQuota: 0,
      };
      lines.push(bundleLine);
    }
  }

  // 优惠券：仅作用于商品行（排除 store-pro）
  const couponInput = normalizeCouponCode(input.couponCode);
  const coupon: QuoteCouponView = {
    code: couponInput,
    title: '',
    discountCents: 0,
    valid: false,
    reason: '',
    exhausted: false,
  };
  const applicableLines: QuoteLine[] = [];
  if (couponInput) {
    let couponRow: StoreCouponRow | null = null;
    if (!COUPON_CODE_PATTERN.test(couponInput)) {
      coupon.reason = '优惠券不存在';
    } else {
      try {
        couponRow = await fetchCouponRow(env, couponInput);
      } catch {
        couponRow = null;
      }
      if (!couponRow) {
        coupon.reason = '优惠券不存在';
      }
    }
    if (couponRow) {
      coupon.title = String(couponRow.title || '');
      const applicableSkus = parseApplicableSkus(couponRow.applicable_skus_json);
      const candidates = productLines.filter((line) =>
        applicableSkus.length === 0 ? true : applicableSkus.includes(line.skuId)
      );
      if (candidates.length === 0) {
        coupon.reason = '该优惠券不适用于当前商品';
      } else {
        const applicableSubtotal = candidates.reduce((sum, line) => sum + line.lineSubtotalCents, 0);
        // 传第一个适用 sku 以通过 evaluateCoupon 的适用 SKU 校验
        const evaluation = evaluateCoupon(couponRow, applicableSubtotal, candidates[0].skuId, nowMs);
        if (evaluation.valid) {
          coupon.valid = true;
          coupon.discountCents = evaluation.discountCents ?? 0;
          applicableLines.push(...candidates);
        } else {
          coupon.reason = evaluation.reason || '优惠券不可用';
          coupon.exhausted = evaluation.exhausted === true;
        }
      }
    }
    if (input.strictCoupon && !coupon.valid) {
      if (coupon.exhausted) {
        throw new ApiError(409, 'COUPON_EXHAUSTED', coupon.reason || '优惠券使用次数已达上限');
      }
      throw new ApiError(400, 'COUPON_INVALID', coupon.reason || '优惠券不可用');
    }
  }

  if (coupon.valid && coupon.discountCents > 0 && applicableLines.length > 0) {
    const weights = applicableLines.map((line) => line.lineSubtotalCents);
    const totalWeight = weights.reduce((sum, value) => sum + value, 0);
    const shares = roundRatioDiscount(coupon.discountCents, weights, totalWeight);
    for (let i = 0; i < applicableLines.length; i += 1) {
      const line = applicableLines[i];
      const discount = Math.max(0, Math.min(shares[i], line.lineSubtotalCents));
      line.lineDiscountCents = discount;
      line.lineAmountCents = line.lineSubtotalCents - discount;
    }
  }

  const subtotalCents = productLines.reduce((sum, line) => sum + line.lineSubtotalCents, 0);
  const productDiscountCents = productLines.reduce((sum, line) => sum + line.lineDiscountCents, 0);
  const membershipCents = lines
    .filter((line) => line.isMembershipLine)
    .reduce((sum, line) => sum + line.lineAmountCents, 0);
  const totalCents = lines.reduce((sum, line) => sum + line.lineAmountCents, 0);
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) {
    throw new ApiError(500, 'INVALID_CATALOG_PRICE', '订单金额计算异常');
  }

  const allAvailable = lines.every((line) => line.available);
  const countsForQuota = productLines.some((line) => line.countsForQuota && line.available);

  return {
    items: lines,
    subtotalCents,
    productDiscountCents,
    membershipCents,
    totalCents,
    pricingTier,
    quotaFallbackReason,
    bundleMembershipIncluded,
    bundleEligible,
    bundleReason,
    coupon,
    quota: buildQuotaView(quota, limits, countsForQuota ? 1 : 0),
    expiresAt: new Date(nowMs + QUOTE_TTL_MS).toISOString(),
    hasUnavailable: !allAvailable,
    allAvailable,
    countsForQuota,
  };
}

/** 对外公开的 quote 视图（去掉内部字段） */
export function toPublicQuote(quote: StoreCheckoutQuote): Record<string, unknown> {
  return {
    items: quote.items.map((line) => ({
      skuId: line.skuId,
      spuId: line.spuId,
      name: line.name,
      specLabel: line.specLabel,
      quantity: line.quantity,
      unitPriceCents: line.unitPriceCents,
      originalUnitPriceCents: line.originalUnitPriceCents,
      memberPriceCents: line.memberPriceCents,
      memberPriced: line.memberPriced,
      lineSubtotalCents: line.lineSubtotalCents,
      lineDiscountCents: line.lineDiscountCents,
      lineAmountCents: line.lineAmountCents,
      available: line.available,
      reason: line.reason,
      purchaseMode: line.purchaseMode,
      deliveryLabel: line.deliveryLabel,
      isMembershipLine: line.isMembershipLine,
      countsForQuota: line.countsForQuota,
    })),
    subtotalCents: quote.subtotalCents,
    productDiscountCents: quote.productDiscountCents,
    membershipCents: quote.membershipCents,
    totalCents: quote.totalCents,
    pricingTier: quote.pricingTier,
    quotaFallbackReason: quote.quotaFallbackReason,
    bundleMembershipIncluded: quote.bundleMembershipIncluded,
    bundleEligible: quote.bundleEligible,
    bundleReason: quote.bundleReason,
    coupon: {
      code: quote.coupon.code,
      title: quote.coupon.title,
      discountCents: quote.coupon.discountCents,
      valid: quote.coupon.valid,
      reason: quote.coupon.reason,
    },
    quota: quote.quota,
    expiresAt: quote.expiresAt,
  };
}

export function buildQuoteQuotaWindow(nowMs: number): { monthStart: string; monthEnd: string } {
  const window = getShanghaiMonthWindow(nowMs);
  return { monthStart: window.startIso, monthEnd: window.endIso };
}
