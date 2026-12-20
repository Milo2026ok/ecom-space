import {
  DEFAULT_AFTER_SALE_NOTICE,
  FALLBACK_MEMBERSHIP_SKU,
  FALLBACK_PRODUCTS,
  FALLBACK_TERMS,
  FALLBACK_TUTORIALS,
} from './fallback-data';
import { TUTORIALS_ENABLED } from './feature-flags';
import { DEFAULT_WECHAT_ID, isValidContact, isValidEmail, isValidPin } from './format';
import type { GuestCartEntry, OrderDetail, StoreProduct } from './types';

const LOCAL_MOCK_FLAG_KEY = 'store_local_preview_flag';
const LOCAL_MOCK_STATE_KEY = 'store_local_preview_state';

function isLocalhost(): boolean {
  if (typeof window === 'undefined') return false;
  const h = window.location.hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

export function isLocalMockEnabled(): boolean {
  if (!isLocalhost()) return false;
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('mock');
    if (raw === '1' || raw === 'true') {
      sessionStorage.setItem(LOCAL_MOCK_FLAG_KEY, '1');
      return true;
    }
    if (raw === '0' || raw === 'false') {
      sessionStorage.removeItem(LOCAL_MOCK_FLAG_KEY);
      return false;
    }
    return sessionStorage.getItem(LOCAL_MOCK_FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

interface LocalMockState {
  loggedInEmail: string | null;
  isMember: boolean;
  memberExpiresAt: string | null;
  monthlyUsed: number;
  annualUsed: number;
  cart: GuestCartEntry[];
  orders: OrderDetail[];
  claimedCount: number;
  loginFailures: number;
}

function createInitialState(): LocalMockState {
  const now = Date.now();
  const expiresAt = new Date(now + 248 * 24 * 3600 * 1000).toISOString();
  const created1 = new Date(now - 3 * 24 * 3600 * 1000).toISOString();
  const created2 = new Date(now - 12 * 24 * 3600 * 1000).toISOString();
  return {
    loggedInEmail: null,
    isMember: true,
    memberExpiresAt: expiresAt,
    monthlyUsed: 1,
    annualUsed: 4,
    cart: [
      { skuId: 'chatgpt-plus-1m', quantity: 1 },
      { skuId: 'us-apple-gift-10', quantity: 1 },
    ],
    orders: [
      {
        orderId: 'ORD20261217001',
        status: 'PAID',
        fulfillmentStatus: 'COMPLETED',
        amountCents: 21300,
        subtotalCents: 21300,
        discountCents: 0,
        itemCount: 2,
        skuName: 'ChatGPT Plus 官方月度代充 等 2 件',
        contact: 'member@quceku.app',
        createdAt: created1,
        paidAt: created1,
        instructions: '请在 24 小时内核对到账状态与兑换码，如有疑问请联系客服微信。',
        items: [
          {
            lineNo: 1,
            skuId: 'chatgpt-plus-1m',
            spuId: 'chatgpt-plus',
            name: 'ChatGPT Plus 官方月度代充',
            specLabel: '官方月度续费（1 个月）',
            quantity: 1,
            unitPriceCents: 13800,
            lineAmountCents: 13800,
            fulfillmentStatus: 'COMPLETED',
            deliveryCode: 'GPT-PLUS-2612-8841',
            usageSteps: FALLBACK_PRODUCTS[0].content.usageSteps,
            tutorialSlug: 'chatgpt-plus-recharge-guide',
          },
          {
            lineNo: 2,
            skuId: 'us-apple-gift-10',
            spuId: 'us-apple-gift',
            name: '美区 Apple ID 官方礼品卡',
            specLabel: '$10 面额（美区）',
            quantity: 1,
            unitPriceCents: 7500,
            lineAmountCents: 7500,
            fulfillmentStatus: 'COMPLETED',
            deliveryCode: 'XUS9-4K2P-8M7Q-119A',
            usageSteps: FALLBACK_PRODUCTS[4].content.usageSteps,
            tutorialSlug: 'apple-gift-card-redeem',
          },
        ],
      },
      {
        orderId: 'ORD20261208002',
        status: 'PAID_WAIT_RESTOCK',
        fulfillmentStatus: 'WAIT_RESTOCK',
        amountCents: 11800,
        subtotalCents: 11800,
        discountCents: 0,
        itemCount: 1,
        skuName: 'Cursor Pro 官方代充',
        contact: 'member@quceku.app',
        createdAt: created2,
        paidAt: created2,
        items: [
          {
            lineNo: 1,
            skuId: 'cursor-pro',
            spuId: 'cursor-pro',
            name: 'Cursor Pro 官方代充',
            specLabel: '官方月度 Pro',
            quantity: 1,
            unitPriceCents: 11800,
            lineAmountCents: 11800,
            fulfillmentStatus: 'WAIT_RESTOCK',
            usageSteps: FALLBACK_PRODUCTS[3].content.usageSteps,
            tutorialSlug: 'chatgpt-plus-recharge-guide',
          },
        ],
      },
    ],
    claimedCount: 0,
    loginFailures: 0,
  };
}

function loadState(): LocalMockState {
  try {
    const raw = sessionStorage.getItem(LOCAL_MOCK_STATE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as LocalMockState;
      if (parsed && Array.isArray(parsed.orders)) return parsed;
    }
  } catch {
    /* ignore */
  }
  const init = createInitialState();
  saveState(init);
  return init;
}

function saveState(state: LocalMockState): void {
  try {
    sessionStorage.setItem(LOCAL_MOCK_STATE_KEY, JSON.stringify(state));
  } catch {
    /* ignore */
  }
}

function allProducts(): StoreProduct[] {
  return [FALLBACK_MEMBERSHIP_SKU, ...FALLBACK_PRODUCTS];
}

function findSku(skuId: string): StoreProduct | undefined {
  return allProducts().find((p) => p.skuId === skuId);
}

function buildCartResponse(state: LocalMockState) {
  const memberActive = Boolean(state.loggedInEmail && state.isMember);
  let totalQuantity = 0;
  let subtotalCents = 0;
  let memberSubtotalCents = 0;
  let guestSubtotalCents = 0;

  const items = state.cart.map((entry) => {
    const sku = findSku(entry.skuId);
    if (!sku || !sku.active) {
      return {
        skuId: entry.skuId,
        spuId: entry.skuId,
        name: '已下架商品',
        specLabel: '',
        imageUrl: '',
        category: 'ai',
        quantity: entry.quantity,
        unitPriceCents: 0,
        memberPriceCents: 0,
        appliedUnitPriceCents: 0,
        originalUnitPriceCents: 0,
        purchaseMode: 'guest' as const,
        stockStatus: 'out_of_stock' as const,
        stockRemaining: 0,
        deliveryLabel: '',
        lineAmountCents: 0,
        available: false,
        reason: 'SKU_UNAVAILABLE',
      };
    }

    let available = true;
    let reason: string | null = null;
    if (sku.stockStatus === 'out_of_stock' || sku.stockRemaining <= 0) {
      available = false;
      reason = 'OUT_OF_STOCK';
    } else if (sku.purchaseMode === 'member_only' && !memberActive) {
      available = false;
      reason = 'MEMBER_ONLY';
    }

    const appliedUnit = memberActive && sku.memberPriceCents > 0 ? sku.memberPriceCents : sku.priceCents;
    const lineAmountCents = appliedUnit * entry.quantity;
    if (available) {
      totalQuantity += entry.quantity;
      subtotalCents += lineAmountCents;
      memberSubtotalCents += (sku.memberPriceCents || sku.priceCents) * entry.quantity;
      guestSubtotalCents += sku.priceCents * entry.quantity;
    }

    return {
      skuId: sku.skuId,
      spuId: sku.spuId,
      name: sku.name,
      specLabel: sku.specLabel,
      imageUrl: sku.imageUrl,
      category: sku.category,
      quantity: entry.quantity,
      unitPriceCents: sku.priceCents,
      memberPriceCents: sku.memberPriceCents,
      appliedUnitPriceCents: appliedUnit,
      originalUnitPriceCents: sku.originalPriceCents || sku.priceCents,
      purchaseMode: sku.purchaseMode,
      stockStatus: sku.stockStatus,
      stockRemaining: sku.stockRemaining,
      deliveryLabel: sku.deliveryLabel,
      lineAmountCents,
      available,
      reason,
    };
  });

  return {
    ok: true,
    items,
    summary: {
      itemCount: items.length,
      totalQuantity,
      subtotalCents,
      memberSubtotalCents,
      guestSubtotalCents,
    },
  };
}

function buildQuote(state: LocalMockState, body: Record<string, unknown>) {
  const rawItems = Array.isArray(body.items) ? (body.items as Array<{ skuId: string; quantity: number }>) : [];
  const includeMembership = body.includeMembership === true;
  const couponCode = typeof body.couponCode === 'string' ? body.couponCode.trim().toUpperCase() : '';
  const contact = typeof body.contact === 'string' ? body.contact.trim().toLowerCase() : '';
  const queryPin = typeof body.queryPin === 'string' ? body.queryPin.trim() : '';

  const guestRecognizedMember =
    !state.loggedInEmail && contact === 'member@quceku.app' && queryPin === '123456';
  const memberActive = Boolean((state.loggedInEmail && state.isMember) || guestRecognizedMember);
  const quotaEligible = memberActive && state.monthlyUsed < 3 && state.annualUsed < 18;
  const effectiveMember = quotaEligible || (!memberActive && includeMembership);

  const items = rawItems
    .filter((i) => i && typeof i.skuId === 'string')
    .map((entry) => {
      const sku = findSku(entry.skuId);
      const qty = Math.max(1, Math.min(20, Math.floor(Number(entry.quantity) || 1)));
      if (!sku) {
        return {
          skuId: entry.skuId,
          spuId: entry.skuId,
          name: '未知商品',
          specLabel: '',
          quantity: qty,
          unitPriceCents: 0,
          originalUnitPriceCents: 0,
          memberPriced: false,
          lineSubtotalCents: 0,
          lineDiscountCents: 0,
          lineAmountCents: 0,
          available: false,
          reason: 'SKU_NOT_FOUND',
          purchaseMode: 'guest' as const,
          deliveryLabel: '',
        };
      }

      const memberOnlyBlocked = sku.purchaseMode === 'member_only' && !effectiveMember;
      const outOfStock = sku.stockStatus === 'out_of_stock' || sku.stockRemaining <= 0;
      const available = !memberOnlyBlocked && !outOfStock;
      const reason = outOfStock ? 'OUT_OF_STOCK' : memberOnlyBlocked ? 'MEMBER_ONLY' : null;
      const useMemberPrice =
        sku.skuId !== 'store-pro' &&
        effectiveMember &&
        sku.memberPriceCents > 0 &&
        sku.memberPriceCents < sku.priceCents;
      const unitPriceCents = useMemberPrice ? sku.memberPriceCents : sku.priceCents;
      const lineSubtotalCents = unitPriceCents * qty;

      return {
        skuId: sku.skuId,
        spuId: sku.spuId,
        name: sku.name,
        specLabel: sku.specLabel,
        quantity: qty,
        unitPriceCents,
        originalUnitPriceCents: sku.priceCents,
        memberPriced: useMemberPrice,
        lineSubtotalCents,
        lineDiscountCents: 0,
        lineAmountCents: lineSubtotalCents,
        available,
        reason,
        purchaseMode: sku.purchaseMode,
        deliveryLabel: sku.deliveryLabel,
      };
    });

  const hasStoreProInItems = items.some((i) => i.skuId === 'store-pro');
  const bundleMembershipIncluded = includeMembership && !memberActive && !hasStoreProInItems;
  const membershipCents = bundleMembershipIncluded ? 9900 : 0;

  let subtotalCents = 0;
  let originalProductCents = 0;
  for (const item of items) {
    if (item.skuId !== 'store-pro') {
      subtotalCents += item.lineSubtotalCents;
      originalProductCents += item.originalUnitPriceCents * item.quantity;
    } else {
      subtotalCents += item.lineSubtotalCents;
      originalProductCents += item.lineSubtotalCents;
    }
  }

  let coupon = null;
  let productDiscountCents = 0;
  const discountableBase = items
    .filter((i) => i.skuId !== 'store-pro' && i.available)
    .reduce((acc, i) => acc + i.lineSubtotalCents, 0);

  if (couponCode) {
    if (couponCode === 'SAVE10' && discountableBase >= 5000) {
      productDiscountCents = Math.min(1000, discountableBase);
      coupon = { code: 'SAVE10', title: '满 ¥50 减 ¥10 专享券', discountCents: productDiscountCents, valid: true, reason: null };
    } else if (couponCode === 'VIP20' && discountableBase >= 15000) {
      productDiscountCents = Math.min(2000, discountableBase);
      coupon = { code: 'VIP20', title: '满 ¥150 减 ¥20 满减券', discountCents: productDiscountCents, valid: true, reason: null };
    } else {
      coupon = { code: couponCode, title: '', discountCents: 0, valid: false, reason: '优惠券无效或未达到使用门槛' };
    }
  }

  if (productDiscountCents > 0 && discountableBase > 0) {
    let remaining = productDiscountCents;
    const eligibleItems = items.filter((i) => i.skuId !== 'store-pro' && i.available);
    eligibleItems.forEach((item, idx) => {
      const share =
        idx === eligibleItems.length - 1
          ? remaining
          : Math.floor((productDiscountCents * item.lineSubtotalCents) / discountableBase);
      item.lineDiscountCents = Math.min(share, item.lineSubtotalCents);
      item.lineAmountCents = item.lineSubtotalCents - item.lineDiscountCents;
      remaining -= item.lineDiscountCents;
    });
  }

  const totalCents = Math.max(0, subtotalCents - productDiscountCents + membershipCents);
  const memberSavingsCents = Math.max(0, originalProductCents - subtotalCents);

  return {
    items,
    subtotalCents,
    productDiscountCents,
    membershipCents,
    totalCents,
    memberSavingsCents,
    pricingTier: effectiveMember ? 'member' : memberActive && !quotaEligible ? 'guest_fallback' : 'guest',
    quotaFallbackReason:
      memberActive && !quotaEligible
        ? state.monthlyUsed >= 3
          ? 'MONTHLY_LIMIT_REACHED'
          : 'ANNUAL_LIMIT_REACHED'
        : null,
    bundleMembershipIncluded,
    bundleEligible: !memberActive && !hasStoreProInItems,
    coupon,
    quota: memberActive
      ? {
          limit: { monthly: 3, annual: 18 },
          used: { monthly: state.monthlyUsed, annual: state.annualUsed },
          remaining: {
            monthly: Math.max(0, 3 - state.monthlyUsed),
            annual: Math.max(0, 18 - state.annualUsed),
          },
          countsThisOrder: 1,
        }
      : null,
    expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
  };
}

export interface LocalMockResponse {
  status: number;
  body: Record<string, unknown>;
}

export async function handleLocalMockRequest(
  method: string,
  path: string,
  body?: Record<string, unknown>,
): Promise<LocalMockResponse> {
  const state = loadState();
  const [cleanPath, queryStr = ''] = path.split('?');
  const params = new URLSearchParams(queryStr);

  if (method === 'GET' && cleanPath === '/api/store/catalog') {
    return {
      status: 200,
      body: {
        ok: true,
        products: allProducts(),
        settings: {
          memberQuotaPolicy: { monthlyLimit: 3, annualLimit: 18 },
          onlineEnabled: true,
          confirmedSkus: allProducts().map((p) => p.skuId),
          accountsEnabled: true,
          cookieMode: 'cookie',
          contactWechat: DEFAULT_WECHAT_ID,
          afterSaleNotice: DEFAULT_AFTER_SALE_NOTICE,
        },
        promos: [
          {
            id: 'member-annual-save',
            enabled: true,
            text: '年度会员限时 ¥99/年（省 ¥100）· 享全店会员价与售后保障',
            ctaText: '开通会员',
            ctaHref: '/product/?id=store-pro',
          },
        ],
        tutorials: TUTORIALS_ENABLED
          ? FALLBACK_TUTORIALS.map(({ contentMd: _c, ...rest }) => rest)
          : [],
      },
    };
  }

  if (method === 'GET' && cleanPath === '/api/store/terms') {
    return {
      status: 200,
      body: {
        ok: true,
        ...FALLBACK_TERMS,
        updatedAt: '2026-12-18T10:00:00Z',
      },
    };
  }

  if (TUTORIALS_ENABLED && method === 'GET' && cleanPath === '/api/store/tutorials') {
    return {
      status: 200,
      body: {
        ok: true,
        tutorials: FALLBACK_TUTORIALS.map(({ contentMd: _c, ...rest }) => rest),
      },
    };
  }

  if (TUTORIALS_ENABLED && method === 'GET' && cleanPath.startsWith('/api/store/tutorials/')) {
    const slug = decodeURIComponent(cleanPath.slice('/api/store/tutorials/'.length));
    const found = FALLBACK_TUTORIALS.find((t) => t.slug === slug);
    if (!found) {
      return { status: 404, body: { ok: false, code: 'TUTORIAL_NOT_FOUND', error: '未找到对应教程内容' } };
    }
    return { status: 200, body: { ok: true, tutorial: found } };
  }

  if (method === 'GET' && cleanPath === '/api/store/auth/session') {
    if (!state.loggedInEmail) {
      return { status: 200, body: { ok: true, authenticated: false, cookieMode: 'cookie' } };
    }
    return {
      status: 200,
      body: {
        ok: true,
        authenticated: true,
        cookieMode: 'cookie',
        user: { email: state.loggedInEmail, displayName: state.loggedInEmail.split('@')[0], emailVerified: true },
        membership: {
          active: state.isMember,
          expiresAt: state.isMember ? state.memberExpiresAt : null,
          skuId: 'store-pro',
        },
        quota: {
          monthlyLimit: 3,
          monthlyUsed: state.monthlyUsed,
          monthlyRemaining: Math.max(0, 3 - state.monthlyUsed),
          annualLimit: 18,
          annualUsed: state.annualUsed,
          annualRemaining: Math.max(0, 18 - state.annualUsed),
          eligible: state.monthlyUsed < 3 && state.annualUsed < 18,
        },
      },
    };
  }

  if (method === 'POST' && cleanPath === '/api/store/auth/login') {
    const email = String(body?.email || '').trim().toLowerCase();
    const password = String(body?.password || '');
    if (!isValidEmail(email) || password.length < 6) {
      return { status: 401, body: { ok: false, code: 'INVALID_CREDENTIALS', error: '邮箱或密码错误' } };
    }
    if (password === 'wrongpass1') {
      state.loginFailures += 1;
      saveState(state);
      if (state.loginFailures >= 5) {
        return {
          status: 429,
          body: { ok: false, code: 'TOO_MANY_ATTEMPTS', error: '尝试次数过多，请稍后再试', retryAfterSeconds: 60 },
        };
      }
      return { status: 401, body: { ok: false, code: 'INVALID_CREDENTIALS', error: '邮箱或密码错误' } };
    }
    state.loggedInEmail = email;
    state.isMember = !email.startsWith('guest');
    if (email.startsWith('quota-full')) {
      state.isMember = true;
      state.monthlyUsed = 3;
      state.annualUsed = 18;
    } else if (state.isMember) {
      state.monthlyUsed = 1;
      state.annualUsed = 4;
    }
    state.loginFailures = 0;
    saveState(state);
    return {
      status: 200,
      body: {
        ok: true,
        authenticated: true,
        user: { email, displayName: email.split('@')[0] },
      },
    };
  }

  if (method === 'POST' && cleanPath === '/api/store/auth/register') {
    const email = String(body?.email || '').trim().toLowerCase();
    const password = String(body?.password || '');
    if (!isValidEmail(email)) {
      return { status: 400, body: { ok: false, code: 'INVALID_EMAIL', error: '请输入有效邮箱地址' } };
    }
    if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
      return { status: 400, body: { ok: false, code: 'WEAK_PASSWORD', error: '密码需 8–64 位并同时包含字母与数字' } };
    }
    state.loggedInEmail = email;
    state.isMember = false;
    state.monthlyUsed = 0;
    state.annualUsed = 0;
    saveState(state);
    return {
      status: 200,
      body: { ok: true, authenticated: true, user: { email, displayName: email.split('@')[0] } },
    };
  }

  if (method === 'POST' && cleanPath === '/api/store/auth/logout') {
    state.loggedInEmail = null;
    saveState(state);
    return { status: 200, body: { ok: true } };
  }

  if (method === 'POST' && cleanPath === '/api/store/auth/password/reset/request') {
    return { status: 200, body: { ok: true, message: '若该邮箱已注册，验证码已发送至邮箱，请注意查收。' } };
  }

  if (method === 'POST' && cleanPath === '/api/store/auth/password/reset/confirm') {
    const code = String(body?.code || '').trim();
    if (!/^\d{6}$/.test(code)) {
      return { status: 400, body: { ok: false, code: 'INVALID_CODE', error: '请输入 6 位数字验证码' } };
    }
    return { status: 200, body: { ok: true } };
  }

  if (method === 'GET' && cleanPath === '/api/store/cart') {
    if (!state.loggedInEmail) return { status: 401, body: { ok: false, code: 'SESSION_EXPIRED', error: '请先登录' } };
    return { status: 200, body: buildCartResponse(state) };
  }

  if (method === 'POST' && cleanPath === '/api/store/cart/items') {
    if (!state.loggedInEmail) return { status: 401, body: { ok: false, code: 'SESSION_EXPIRED', error: '请先登录' } };
    const skuId = String(body?.skuId || '').trim();
    const qty = Math.max(1, Math.min(20, Math.floor(Number(body?.quantity) || 1)));
    const existing = state.cart.find((c) => c.skuId === skuId);
    if (existing) existing.quantity = Math.min(20, existing.quantity + qty);
    else state.cart.push({ skuId, quantity: qty });
    saveState(state);
    return { status: 200, body: buildCartResponse(state) };
  }

  if (method === 'PATCH' && cleanPath.startsWith('/api/store/cart/items/')) {
    if (!state.loggedInEmail) return { status: 401, body: { ok: false, code: 'SESSION_EXPIRED', error: '请先登录' } };
    const skuId = decodeURIComponent(cleanPath.slice('/api/store/cart/items/'.length));
    const qty = Math.floor(Number(body?.quantity) || 0);
    if (qty <= 0) {
      state.cart = state.cart.filter((c) => c.skuId !== skuId);
    } else {
      const existing = state.cart.find((c) => c.skuId === skuId);
      if (existing) existing.quantity = Math.min(20, qty);
      else state.cart.push({ skuId, quantity: Math.min(20, qty) });
    }
    saveState(state);
    return { status: 200, body: buildCartResponse(state) };
  }

  if (method === 'DELETE' && cleanPath.startsWith('/api/store/cart/items/')) {
    if (!state.loggedInEmail) return { status: 401, body: { ok: false, code: 'SESSION_EXPIRED', error: '请先登录' } };
    const skuId = decodeURIComponent(cleanPath.slice('/api/store/cart/items/'.length));
    state.cart = state.cart.filter((c) => c.skuId !== skuId);
    saveState(state);
    return { status: 200, body: buildCartResponse(state) };
  }

  if (method === 'DELETE' && cleanPath === '/api/store/cart') {
    if (!state.loggedInEmail) return { status: 401, body: { ok: false, code: 'SESSION_EXPIRED', error: '请先登录' } };
    state.cart = [];
    saveState(state);
    return { status: 200, body: buildCartResponse(state) };
  }

  if (method === 'POST' && cleanPath === '/api/store/cart/merge') {
    if (!state.loggedInEmail) return { status: 401, body: { ok: false, code: 'SESSION_EXPIRED', error: '请先登录' } };
    const incoming = Array.isArray(body?.items) ? (body.items as GuestCartEntry[]) : [];
    for (const item of incoming) {
      if (!item || !findSku(item.skuId)) continue;
      const qty = Math.max(1, Math.min(20, Math.floor(Number(item.quantity) || 1)));
      const existing = state.cart.find((c) => c.skuId === item.skuId);
      if (existing) existing.quantity = Math.min(20, existing.quantity + qty);
      else state.cart.push({ skuId: item.skuId, quantity: qty });
    }
    saveState(state);
    return { status: 200, body: buildCartResponse(state) };
  }

  if (method === 'POST' && cleanPath === '/api/store/checkout/quote') {
    const quote = buildQuote(state, body || {});
    return { status: 200, body: { ok: true, quote } };
  }

  if (method === 'POST' && cleanPath === '/api/orders/create') {
    const payload = body || {};
    const quote = buildQuote(state, payload);
    const unavailable = quote.items.find((i) => !i.available);
    if (unavailable) {
      if (unavailable.reason === 'MEMBER_ONLY') {
        return {
          status: 403,
          body: { ok: false, code: 'MEMBER_ONLY_SKU', error: `商品「${unavailable.name}」为商店会员专享，请先开通会员或登录后下单` },
        };
      }
      return {
        status: 409,
        body: { ok: false, code: 'CART_ITEM_UNAVAILABLE', error: `商品「${unavailable.name}」暂不可购，请调整清单` },
      };
    }

    if (typeof payload.expectedTotalCents === 'number' && payload.expectedTotalCents !== quote.totalCents) {
      return {
        status: 409,
        body: {
          ok: false,
          code: 'EXPECTED_AMOUNT_MISMATCH',
          error: '订单价格已更新，请核对最新报价后重新提交',
          totalCents: quote.totalCents,
          quote,
        },
      };
    }

    const orderId = `ORD${Date.now().toString().slice(-10)}`;
    const token = `tk_${Math.random().toString(36).slice(2, 12)}`;
    const nowIso = new Date().toISOString();
    const orderItems = quote.items.map((item, idx) => ({
      lineNo: idx + 1,
      skuId: item.skuId,
      spuId: item.spuId,
      name: item.name,
      specLabel: item.specLabel,
      quantity: item.quantity,
      unitPriceCents: item.unitPriceCents,
      lineAmountCents: item.lineAmountCents,
      fulfillmentStatus: 'COMPLETED',
      deliveryCode: `${item.skuId.toUpperCase().slice(0, 6)}-${Math.random().toString(36).slice(2, 6).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`,
      usageSteps: findSku(item.skuId)?.content.usageSteps || [],
      tutorialSlug: findSku(item.skuId)?.tutorialSlug || null,
    }));
    if (quote.bundleMembershipIncluded) {
      orderItems.push({
        lineNo: orderItems.length + 1,
        skuId: 'store-pro',
        spuId: 'store-pro',
        name: '商店会员权益（365 天年度通卡）',
        specLabel: '年度会员（365 天）',
        quantity: 1,
        unitPriceCents: 9900,
        lineAmountCents: 9900,
        fulfillmentStatus: 'COMPLETED',
        deliveryCode: `PRO-365-${Math.floor(100000 + Math.random() * 900000)}`,
        usageSteps: FALLBACK_MEMBERSHIP_SKU.content.usageSteps,
        tutorialSlug: null,
      });
      state.isMember = true;
      const baseMs = state.memberExpiresAt ? Math.max(Date.now(), Date.parse(state.memberExpiresAt)) : Date.now();
      state.memberExpiresAt = new Date(baseMs + 365 * 24 * 3600 * 1000).toISOString();
    }
    if (orderItems.some((i) => i.skuId === 'store-pro') && !quote.bundleMembershipIncluded) {
      state.isMember = true;
      const baseMs = state.memberExpiresAt ? Math.max(Date.now(), Date.parse(state.memberExpiresAt)) : Date.now();
      state.memberExpiresAt = new Date(baseMs + 365 * 24 * 3600 * 1000).toISOString();
    }

    const newOrder: OrderDetail = {
      orderId,
      status: 'PAID',
      fulfillmentStatus: 'COMPLETED',
      amountCents: quote.totalCents,
      subtotalCents: quote.subtotalCents,
      discountCents: quote.productDiscountCents,
      couponCode: quote.coupon?.valid ? quote.coupon.code : null,
      itemCount: orderItems.length,
      skuName:
        orderItems.length === 1 ? orderItems[0].name : `${orderItems[0].name} 等 ${orderItems.length} 件`,
      contact: state.loggedInEmail || String(payload.contact || ''),
      accountInfo: String(payload.accountInfo || ''),
      createdAt: nowIso,
      paidAt: nowIso,
      instructions: '请核对下方交付凭证与使用步骤，如遇问题请携带订单号联系客服微信。',
      items: orderItems,
    };

    state.orders.unshift(newOrder);
    if (state.loggedInEmail && payload.checkoutSource !== 'single') {
      state.cart = [];
    }
    saveState(state);

    const ret = `/pay/result/?biz=store&mock=1`;
    return {
      status: 200,
      body: {
        ok: true,
        orderNo: orderId,
        queryToken: token,
        amount: (quote.totalCents / 100).toFixed(2),
        totalCents: quote.totalCents,
        items: orderItems,
        pricingTier: quote.pricingTier,
        quota: quote.quota,
        bundleMembershipIncluded: quote.bundleMembershipIncluded,
        payRedirectUrl: ret,
        returnUrl: ret,
        expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      },
    };
  }

  if (method === 'GET' && cleanPath === '/api/orders/status') {
    const refId = params.get('orderNo') || '';
    const found = state.orders.find((o) => o.orderId === refId) || state.orders[0];
    if (!found) {
      return { status: 404, body: { ok: false, code: 'ORDER_NOT_FOUND', error: '未找到对应订单' } };
    }
    return {
      status: 200,
      body: {
        ok: true,
        orderNo: found.orderId,
        status: found.status,
        fulfillmentStatus: found.fulfillmentStatus,
        amount: (found.amountCents / 100).toFixed(2),
        amountCents: found.amountCents,
        items: found.items,
        instructions: found.instructions,
        paidAt: found.paidAt,
        createdAt: found.createdAt,
      },
    };
  }

  if (method === 'GET' && cleanPath === '/api/store/account/overview') {
    if (!state.loggedInEmail) return { status: 401, body: { ok: false, code: 'SESSION_EXPIRED', error: '请先登录' } };
    return {
      status: 200,
      body: {
        ok: true,
        user: { email: state.loggedInEmail, displayName: state.loggedInEmail.split('@')[0], emailVerified: true },
        membership: {
          active: state.isMember,
          expiresAt: state.isMember ? state.memberExpiresAt : null,
          skuId: 'store-pro',
        },
        quota: {
          monthly: { limit: 3, used: state.monthlyUsed, remaining: Math.max(0, 3 - state.monthlyUsed) },
          annual: { limit: 18, used: state.annualUsed, remaining: Math.max(0, 18 - state.annualUsed) },
        },
        orderCount: state.orders.length,
        latestOrders: state.orders.slice(0, 5),
      },
    };
  }

  if (method === 'GET' && cleanPath === '/api/store/account/orders') {
    if (!state.loggedInEmail) return { status: 401, body: { ok: false, code: 'SESSION_EXPIRED', error: '请先登录' } };
    return {
      status: 200,
      body: {
        ok: true,
        orders: state.orders.map(({ items, ...rest }) => ({
          ...rest,
          items: items.map(({ deliveryCode: _d, voucherCode: _v, ...itemRest }) => itemRest),
        })),
        nextCursor: null,
      },
    };
  }

  if (method === 'GET' && cleanPath.startsWith('/api/store/account/orders/')) {
    if (!state.loggedInEmail) return { status: 401, body: { ok: false, code: 'SESSION_EXPIRED', error: '请先登录' } };
    const id = decodeURIComponent(cleanPath.slice('/api/store/account/orders/'.length));
    const found = state.orders.find((o) => o.orderId === id);
    if (!found) return { status: 404, body: { ok: false, code: 'ORDER_NOT_FOUND', error: '未找到该订单' } };
    return { status: 200, body: { ok: true, order: found } };
  }

  if (method === 'POST' && cleanPath === '/api/store/account/orders/claim/email-code') {
    if (!state.loggedInEmail) return { status: 401, body: { ok: false, code: 'SESSION_EXPIRED', error: '请先登录' } };
    return { status: 200, body: { ok: true, message: '归集验证码已发送至当前账号邮箱，10 分钟内有效。' } };
  }

  if (method === 'POST' && cleanPath === '/api/store/account/orders/claim') {
    if (!state.loggedInEmail) return { status: 401, body: { ok: false, code: 'SESSION_EXPIRED', error: '请先登录' } };
    const pin = String(body?.queryPin || '').trim();
    const emailCode = String(body?.emailCode || '').trim();
    if (pin === '123456' || emailCode === '654321') {
      state.claimedCount += 1;
      saveState(state);
      return { status: 200, body: { ok: true, claimedCount: 2, message: '已成功归集 2 笔历史订单至当前账号' } };
    }
    return {
      status: 404,
      body: { ok: false, code: 'CLAIM_NOT_FOUND', error: '未找到匹配的历史订单，请核对查单密码或验证码' },
    };
  }

  if (method === 'POST' && (cleanPath === '/api/store/account/lookup' || cleanPath === '/api/store/orders/lookup')) {
    const contact = String(body?.contact || '').trim();
    const pin = String(body?.queryPin || '').trim();
    if (!isValidContact(contact) || !isValidPin(pin)) {
      return { status: 400, body: { ok: false, code: 'INVALID_PARAMS', error: '请填写有效的邮箱/QQ 号及 4–6 位查单密码' } };
    }
    if (pin !== '123456') {
      return {
        status: 404,
        body: { ok: false, code: 'ACCOUNT_ORDERS_NOT_FOUND', error: '未找到匹配的订单记录，请核对联系方式与查单密码' },
      };
    }
    return {
      status: 200,
      body: {
        ok: true,
        contact,
        membership: {
          active: true,
          expiresAt: state.memberExpiresAt,
          quota: {
            monthlyLimit: 3,
            monthlyUsed: state.monthlyUsed,
            monthlyRemaining: Math.max(0, 3 - state.monthlyUsed),
            annualLimit: 18,
            annualUsed: state.annualUsed,
            annualRemaining: Math.max(0, 18 - state.annualUsed),
            eligible: true,
          },
        },
        orders: state.orders,
      },
    };
  }

  return { status: 404, body: { ok: false, code: 'NOT_FOUND', error: '请求的服务暂不可用' } };
}
