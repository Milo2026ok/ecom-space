import { requestStoreApi, resolveMediaUrl, setCookieMode } from './api';
import {
  DEFAULT_AFTER_SALE_NOTICE,
  FALLBACK_MEMBERSHIP_SKU,
  FALLBACK_PRODUCTS,
  FALLBACK_TUTORIALS,
} from './fallback-data';
import { DEFAULT_WECHAT_ID } from './format';
import { TUTORIALS_ENABLED } from './feature-flags';
import type {
  CheckoutMode,
  PurchaseMode,
  StoreCatalogData,
  StoreProduct,
  StorePromoItem,
  StoreSpuGroup,
  StoreTutorialSummary,
} from './types';

let cachedCatalog: StoreCatalogData | null = null;
let inflightCatalog: Promise<StoreCatalogData> | null = null;

function asStr(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v.trim() : fallback;
}

function asNum(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeProduct(raw: Record<string, unknown>): StoreProduct {
  const skuId = asStr(raw.skuId || raw.sku_id);
  const spuId = asStr(raw.spuId || raw.spu_id) || skuId;
  const priceCents =
    typeof raw.priceCents === 'number'
      ? Math.round(raw.priceCents)
      : typeof raw.price_cents === 'number'
        ? Math.round(raw.price_cents)
        : Math.round(asNum(raw.price, 0) * 100);
  const rawMemberCents =
    typeof raw.memberPriceCents === 'number'
      ? Math.round(raw.memberPriceCents)
      : typeof raw.member_price_cents === 'number'
        ? Math.round(raw.member_price_cents)
        : Math.round(asNum(raw.memberPrice, 0) * 100);
  const memberPriceCents = rawMemberCents > 0 ? rawMemberCents : priceCents;
  const rawOrigCents =
    typeof raw.originalPriceCents === 'number'
      ? Math.round(raw.originalPriceCents)
      : typeof raw.original_price_cents === 'number'
        ? Math.round(raw.original_price_cents)
        : Math.round(asNum(raw.originalPrice, 0) * 100);
  const originalPriceCents = rawOrigCents > 0 ? rawOrigCents : priceCents;

  const purchaseModeRaw = asStr(raw.purchaseMode || raw.purchase_mode, 'guest');
  const purchaseMode: PurchaseMode =
    purchaseModeRaw === 'member_only' || raw.memberOnly === true ? 'member_only' : 'guest';

  const checkoutRaw = asStr(raw.checkoutMode || raw.checkout_mode, 'online');
  const checkoutMode: CheckoutMode =
    checkoutRaw === 'manual' || checkoutRaw === 'inquiry' ? checkoutRaw : 'online';

  const stockRemaining =
    typeof raw.stockRemaining === 'number'
      ? Math.max(0, Math.floor(raw.stockRemaining))
      : typeof raw.stock_remaining === 'number'
        ? Math.max(0, Math.floor(raw.stock_remaining))
        : 99;

  let stockStatus: StoreProduct['stockStatus'] = 'in_stock';
  const rawStockStatus = asStr(raw.stockStatus || raw.stock_status);
  if (rawStockStatus === 'out_of_stock' || stockRemaining <= 0) stockStatus = 'out_of_stock';
  else if (rawStockStatus === 'low_stock' || raw.lowStock === true || (stockRemaining > 0 && stockRemaining <= 5)) {
    stockStatus = 'low_stock';
  }

  const contentObj =
    raw.content && typeof raw.content === 'object' ? (raw.content as Record<string, unknown>) : {};
  const usageStepsRaw = Array.isArray(contentObj.usageSteps)
    ? contentObj.usageSteps
    : Array.isArray(raw.usageSteps)
      ? raw.usageSteps
      : [];
  const usageSteps = usageStepsRaw.map((s) => asStr(s)).filter(Boolean);

  const features = Array.isArray(raw.features) ? raw.features.map((f) => asStr(f)).filter(Boolean) : [];
  const badges = Array.isArray(raw.badges) ? raw.badges.map((b) => asStr(b)).filter(Boolean) : [];
  const badge = asStr(raw.badge) || badges[0] || '';
  const deliveryLabel =
    asStr(raw.deliveryLabel || raw.delivery_label) ||
    asStr(raw.delivery) ||
    (asStr(raw.fulfillmentKind || raw.fulfillment_kind) === 'instant_code'
      ? '自动发码'
      : asStr(raw.fulfillmentKind || raw.fulfillment_kind) === 'membership_annual'
        ? '付款即生效'
        : '15–30 分钟处理');

  return {
    skuId,
    spuId,
    name: asStr(raw.name) || skuId,
    subtitle: asStr(raw.subtitle) || asStr(raw.description),
    category: asStr(raw.category, 'ai'),
    spec: asStr(raw.spec) || asStr(raw.specLabel || raw.spec_label),
    specLabel: asStr(raw.specLabel || raw.spec_label) || asStr(raw.spec) || asStr(raw.name),
    specSortOrder: asNum(raw.specSortOrder ?? raw.spec_sort_order, asNum(raw.sortOrder, 100)),
    isDefaultSpec: raw.isDefaultSpec === true || raw.is_default_spec === 1,
    imageUrl: resolveMediaUrl(asStr(raw.imageUrl || raw.image_url)),
    priceCents,
    memberPriceCents,
    originalPriceCents,
    purchaseMode,
    memberOnly: purchaseMode === 'member_only',
    deliveryLabel,
    tutorialSlug: asStr(raw.tutorialSlug || raw.tutorial_slug) || null,
    content: {
      detailMd: asStr(contentObj.detailMd || raw.detailMd || raw.description),
      usageSteps,
      deliveryNote: asStr(contentObj.deliveryNote || raw.deliveryNote),
    },
    badges,
    features,
    badge,
    promoTag: asStr(raw.promoTag || raw.promo_tag),
    active: raw.active !== false && raw.active !== 0,
    stockStatus,
    stockRemaining,
    checkoutMode,
    fulfillmentKind: asStr(raw.fulfillmentKind || raw.fulfillment_kind, 'voucher_topup'),
    requiresAccountInput: raw.requiresAccountInput === true || raw.requires_account_input === 1,
    accountInputLabel: asStr(raw.accountInputLabel || raw.account_input_label),
    sortOrder: asNum(raw.sortOrder ?? raw.sort_order, 100),
  };
}

export function buildSpuGroups(products: StoreProduct[]): StoreSpuGroup[] {
  const buckets = new Map<string, StoreProduct[]>();
  for (const p of products) {
    if (!p || !p.skuId || p.skuId === 'store-pro' || !p.active) continue;
    const spuId = p.spuId || p.skuId;
    const list = buckets.get(spuId);
    if (list) list.push(p);
    else buckets.set(spuId, [p]);
  }

  const groups: StoreSpuGroup[] = [];
  for (const [spuId, rawSkus] of buckets.entries()) {
    const skus = rawSkus.slice().sort((a, b) => {
      if (a.specSortOrder !== b.specSortOrder) return a.specSortOrder - b.specSortOrder;
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.skuId.localeCompare(b.skuId);
    });
    const def = skus.find((s) => s.isDefaultSpec) || skus[0];
    groups.push({
      spuId,
      title: def.name,
      subtitle: def.subtitle,
      description: def.content.detailMd || def.subtitle,
      category: def.category,
      imageUrl: def.imageUrl,
      badge: def.badge,
      promoTag: def.promoTag,
      sortOrder: Math.min(...skus.map((s) => s.sortOrder)),
      defaultSkuId: def.skuId,
      hasMultipleSpecs: skus.length > 1,
      specCount: skus.length,
      minPriceCents: Math.min(...skus.map((s) => s.priceCents)),
      minMemberPriceCents: Math.min(...skus.map((s) => s.memberPriceCents || s.priceCents)),
      skus,
    });
  }

  groups.sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.spuId.localeCompare(b.spuId);
  });
  return groups;
}

export function getFallbackCatalog(): StoreCatalogData {
  const products = [FALLBACK_MEMBERSHIP_SKU, ...FALLBACK_PRODUCTS];
  const spuGroups = buildSpuGroups(FALLBACK_PRODUCTS);
  const tutorials: StoreTutorialSummary[] = TUTORIALS_ENABLED
    ? FALLBACK_TUTORIALS.map(({ contentMd: _c, ...rest }) => rest)
    : [];
  return {
    products,
    spuGroups,
    settings: {
      memberQuotaPolicy: { monthlyLimit: 3, annualLimit: 18 },
      onlineEnabled: true,
      confirmedSkus: products.map((p) => p.skuId),
      accountsEnabled: true,
      cookieMode: 'cookie',
      contactWechat: DEFAULT_WECHAT_ID,
      afterSaleNotice: DEFAULT_AFTER_SALE_NOTICE,
      promoBanner: {
        enabled: true,
        text: '年度会员限时 ¥99/年（省 ¥100）· 享全店会员价与售后保障',
        ctaText: '立即查看',
        ctaHref: '/product/?id=store-pro',
      },
    },
    promos: [
      {
        enabled: true,
        text: '年度会员限时 ¥99/年（省 ¥100）· 享全店会员价与售后保障',
        ctaText: '立即查看',
        ctaHref: '/product/?id=store-pro',
      },
    ],
    tutorials,
    membershipSku: FALLBACK_MEMBERSHIP_SKU,
  };
}

export async function fetchCatalog(forceRefresh = false): Promise<StoreCatalogData> {
  if (cachedCatalog && !forceRefresh) return cachedCatalog;
  if (inflightCatalog && !forceRefresh) return inflightCatalog;

  inflightCatalog = (async () => {
    try {
      const raw = await requestStoreApi<Record<string, unknown>>('/api/store/catalog');
      const rawProducts = Array.isArray(raw.products)
        ? (raw.products as Record<string, unknown>[]).map(normalizeProduct)
        : [];

      const products = rawProducts.length > 0 ? rawProducts : [FALLBACK_MEMBERSHIP_SKU, ...FALLBACK_PRODUCTS];
      const membershipSku = products.find((p) => p.skuId === 'store-pro') || FALLBACK_MEMBERSHIP_SKU;

      let spuGroups: StoreSpuGroup[] = [];
      if (Array.isArray(raw.spuGroups) && raw.spuGroups.length > 0) {
        spuGroups = (raw.spuGroups as Record<string, unknown>[])
          .filter((g) => g && asStr(g.spuId) && asStr(g.spuId) !== 'store-pro')
          .map((g) => {
            const skus = Array.isArray(g.skus)
              ? (g.skus as Record<string, unknown>[]).map(normalizeProduct).filter((s) => s.skuId && s.skuId !== 'store-pro')
              : [];
            const def = skus.find((s) => s.skuId === asStr(g.defaultSkuId)) || skus.find((s) => s.isDefaultSpec) || skus[0];
            return {
              spuId: asStr(g.spuId),
              title: asStr(g.title) || def?.name || asStr(g.spuId),
              subtitle: asStr(g.subtitle) || def?.subtitle || '',
              description: asStr(g.description) || def?.content.detailMd || '',
              category: asStr(g.category) || def?.category || 'ai',
              imageUrl: resolveMediaUrl(asStr(g.imageUrl)) || def?.imageUrl || '',
              badge: asStr(g.badge) || def?.badge || '',
              promoTag: asStr(g.promoTag) || def?.promoTag || '',
              sortOrder: asNum(g.sortOrder, def?.sortOrder ?? 100),
              defaultSkuId: def?.skuId || asStr(g.defaultSkuId),
              hasMultipleSpecs: skus.length > 1,
              specCount: skus.length,
              minPriceCents: skus.length ? Math.min(...skus.map((s) => s.priceCents)) : 0,
              minMemberPriceCents: skus.length ? Math.min(...skus.map((s) => s.memberPriceCents || s.priceCents)) : 0,
              skus,
            };
          })
          .filter((g) => g.skus.length > 0);
      }
      if (spuGroups.length === 0) {
        spuGroups = buildSpuGroups(products);
      }

      const rawSettings =
        raw.settings && typeof raw.settings === 'object' ? (raw.settings as Record<string, unknown>) : {};
      const quotaPolicyRaw =
        (rawSettings.memberQuotaPolicy as Record<string, unknown> | undefined) ||
        (raw.memberQuotaPolicy as Record<string, unknown> | undefined) ||
        {};
      const cookieMode = asStr(rawSettings.cookieMode) === 'bearer' ? 'bearer' : 'cookie';
      setCookieMode(cookieMode);

      const promos: StorePromoItem[] = [];
      if (Array.isArray(raw.promos)) {
        for (const item of raw.promos as Record<string, unknown>[]) {
          if (item && item.enabled !== false && asStr(item.text)) {
            promos.push({
              id: asStr(item.id) || undefined,
              enabled: true,
              text: asStr(item.text),
              endsAt: asStr(item.endsAt) || undefined,
              ctaText: asStr(item.ctaText) || undefined,
              ctaSku: asStr(item.ctaSku) || undefined,
              ctaHref: asStr(item.ctaHref) || undefined,
            });
          }
        }
      } else if (rawSettings.promoBanner && typeof rawSettings.promoBanner === 'object') {
        const pb = rawSettings.promoBanner as Record<string, unknown>;
        if (pb.enabled === true && asStr(pb.text)) {
          promos.push({
            enabled: true,
            text: asStr(pb.text),
            endsAt: asStr(pb.endsAt) || undefined,
            ctaText: asStr(pb.ctaText) || undefined,
            ctaSku: asStr(pb.ctaSku) || undefined,
          });
        }
      }

      const tutorials: StoreTutorialSummary[] = !TUTORIALS_ENABLED
        ? []
        : Array.isArray(raw.tutorials)
        ? (raw.tutorials as Record<string, unknown>[])
            .filter((t) => t && asStr(t.slug))
            .map((t) => ({
              slug: asStr(t.slug),
              title: asStr(t.title),
              summary: asStr(t.summary),
              coverUrl: resolveMediaUrl(asStr(t.coverUrl)) || undefined,
              relatedSkus: Array.isArray(t.relatedSkus) ? t.relatedSkus.map((s) => asStr(s)).filter(Boolean) : [],
              sortOrder: asNum(t.sortOrder, 100),
              updatedAt: asStr(t.updatedAt) || undefined,
            }))
        : FALLBACK_TUTORIALS.map(({ contentMd: _c, ...rest }) => rest);

      const data: StoreCatalogData = {
        products,
        spuGroups,
        settings: {
          memberQuotaPolicy: {
            monthlyLimit: asNum(quotaPolicyRaw.monthlyLimit ?? rawSettings.memberMonthlyOrderLimit, 3),
            annualLimit: asNum(quotaPolicyRaw.annualLimit ?? rawSettings.memberAnnualOrderLimit, 18),
          },
          onlineEnabled: rawSettings.onlineEnabled !== false && raw.onlineGlobalEnabled !== false,
          confirmedSkus: Array.isArray(rawSettings.confirmedSkus)
            ? rawSettings.confirmedSkus.map((s) => asStr(s)).filter(Boolean)
            : [],
          accountsEnabled: rawSettings.accountsEnabled !== false,
          cookieMode,
          contactWechat: asStr(rawSettings.contactWechat) || DEFAULT_WECHAT_ID,
          afterSaleNotice: asStr(rawSettings.afterSaleNotice) || DEFAULT_AFTER_SALE_NOTICE,
          promoBanner: promos[0] || null,
        },
        promos,
        tutorials,
        membershipSku,
      };
      cachedCatalog = data;
      return data;
    } catch {
      const fb = getFallbackCatalog();
      cachedCatalog = fb;
      return fb;
    } finally {
      inflightCatalog = null;
    }
  })();

  return inflightCatalog;
}

export function findProductBySku(catalog: StoreCatalogData, skuId: string): StoreProduct | null {
  return catalog.products.find((p) => p.skuId === skuId) || null;
}

export function findSpuGroup(catalog: StoreCatalogData, idOrSku: string): StoreSpuGroup | null {
  if (!idOrSku) return null;
  if (idOrSku === 'store-pro' && catalog.membershipSku) {
    const m = catalog.membershipSku;
    return {
      spuId: 'store-pro',
      title: m.name,
      subtitle: m.subtitle,
      description: m.content.detailMd,
      category: 'membership',
      imageUrl: m.imageUrl,
      badge: m.badge,
      promoTag: m.promoTag,
      sortOrder: 0,
      defaultSkuId: m.skuId,
      hasMultipleSpecs: false,
      specCount: 1,
      minPriceCents: m.priceCents,
      minMemberPriceCents: m.memberPriceCents,
      skus: [m],
    };
  }
  const bySpu = catalog.spuGroups.find((g) => g.spuId === idOrSku);
  if (bySpu) return bySpu;
  return catalog.spuGroups.find((g) => g.skus.some((s) => s.skuId === idOrSku)) || null;
}
