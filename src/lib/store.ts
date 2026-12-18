/**
 * 独立商店专用 API 客户端与状态工具（仅由 /store/ 及 /store/terms/ 引用）。
 * 严格零浏览器本地订单/卡密/凭证存储：所有查单结果与会员态仅保存在页面内存。
 */
import { SITE_CONFIG } from '../data/site-config';
import { STORE_API_BASE } from '../data/store-env';

const DEFAULT_CONTACT_WECHAT = SITE_CONFIG.wechatId || 'zhangfacai_ecom';

export const DEFAULT_MEMBER_MONTHLY_ORDER_LIMIT = 3;
export const DEFAULT_MEMBER_ANNUAL_ORDER_LIMIT = 18;

export const DEFAULT_STORE_AFTER_SALE_NOTICE =
  '商店会员权益（¥99/年）：除 Claude 外，正常使用下单 7 天内异常退全款，超过 7 天根据订单时间按剩余使用时间比例退款，具体以 /store/terms/ 说明为准。';

export const DEFAULT_STORE_TERMS_TITLE = '商店会员权益与售后保障说明';

export const DEFAULT_STORE_TERMS_CONTENT =
  '欢迎使用本商店。为保障您的会员权益与售后体验，请在购买前仔细阅读以下说明：\n' +
  '1. 商店会员权益（¥99/年）：自付款开通之日起 365 天内有效，享全店商品会员专享价、优先稳妥渠道与专属售后保障；到期前可按年续费。每个年度会员每月限享会员权益订单 3 单，全年上限 18 单，超限后仍可正常下单并自动按非会员价结算；商店会员权益仅限本人合理自用，禁止共享或用于商业代购，违规平台有权收回权益。\n' +
  '2. 会员专属售后保障（除 Claude 外）：仅限有效期内「商店会员权益」会员，在正常使用前提下，除 Claude 相关商品外：下单 7 天内（自下单付款起算 7×24 小时内）出现渠道异常，支持全额退款；超过 7 天出现渠道异常，根据订单下单时间按剩余未使用天数比例折算退款（单笔退款上限不超过该笔订单实付金额）。\n' +
  '3. Claude 商品特别说明：受上游平台风控策略限制，Claude 相关商品不适用上述 7 天全额退款及超过 7 天按剩余时间比例退款条款，具体售后口径以商品详情及客服人工核对为准。\n' +
  '4. 正常使用前提与不适用情形：上述保障仅适用于合规个人正常自用引发的渠道端异常；因多人共享账号、违反官方服务条款、滥用/违规脚本或高危节点触发封号，或拒绝配合提供异常截图/录屏核验的情形，不适用本保障。\n' +
  '5. 订单查询与售后申请方式：本商店不在用户浏览器本地保存订单与卡密，请务必在下单时填写本人常用邮箱或 QQ 号并牢记自设的 4–6 位查单密码；随时可在商店页凭「邮箱/QQ 号 + 查单密码」查询名下订单、卡密与会员到期日。申请售后请携带订单号联系页面公示客服微信处理。';

export interface StoreRequestOptions {
  signal?: AbortSignal;
}

export interface StoreCatalogProduct {
  skuId: string;
  name: string;
  subtitle: string;
  category: string;
  badge: string;
  promoTag: string;
  description: string;
  features: string[];
  imageUrl: string;
  price: number;
  priceCents: number;
  memberPrice: number;
  memberPriceCents: number;
  originalPrice: number;
  originalPriceCents: number;
  checkoutMode: 'online' | 'manual' | 'inquiry';
  onlineEnabled: boolean;
  fulfillmentKind: string;
  bundleTargetSku: string;
  requiresAccountInput: boolean;
  accountInputLabel: string;
  sortOrder: number;
  spuId?: string;
  specLabel?: string;
  specSortOrder?: number;
  isDefaultSpec?: boolean;
  stockRemaining: number;
  lowStock: boolean;
  soldCount: number;
}

export interface StoreCatalogSpuGroup {
  spuId: string;
  title: string;
  subtitle: string;
  description: string;
  category: string;
  imageUrl: string;
  badge: string;
  promoTag: string;
  sortOrder: number;
  defaultSkuId: string;
  hasMultipleSpecs: boolean;
  specCount: number;
  minPriceCents: number;
  minMemberPriceCents: number;
  skus: StoreCatalogProduct[];
}

export interface StorePromoBanner {
  enabled: boolean;
  text: string;
  endsAt: string;
  ctaText: string;
  ctaSku: string;
}

export interface StoreMemberQuotaPolicy {
  monthlyLimit: number;
  annualLimit: number;
}

export interface StoreMemberQuota {
  monthlyUsed: number;
  monthlyLimit: number;
  monthlyRemaining: number | null;
  annualUsed: number;
  annualLimit: number;
  annualRemaining: number | null;
  eligible: boolean;
  exceededType: 'monthly' | 'annual' | null;
}

export interface StoreCatalogSettings {
  promoBanner: StorePromoBanner;
  contactWechat: string;
  afterSaleNotice: string;
  showSoldCount: boolean;
  showLowStockBadge: boolean;
  termsTitle?: string;
  termsContent?: string;
  memberMonthlyOrderLimit?: number;
  memberAnnualOrderLimit?: number;
}

export interface StoreCatalogResponse {
  ok: true;
  products: StoreCatalogProduct[];
  spuGroups?: StoreCatalogSpuGroup[];
  settings: StoreCatalogSettings;
  memberQuotaPolicy?: StoreMemberQuotaPolicy;
  onlineGlobalEnabled: boolean;
}

export interface StoreTermsResponse {
  ok: true;
  termsTitle: string;
  termsContent: string;
  afterSaleNotice: string;
  contactWechat: string;
  memberQuotaPolicy?: StoreMemberQuotaPolicy;
  updatedAt: string;
}

export interface StoreCouponPreviewRequest {
  code: string;
  skuId: string;
  quantity: number;
  isMember?: boolean;
  memberProof?: string;
  memberContact?: string;
  memberQueryPin?: string;
}

export interface StoreCouponPreviewResponse {
  ok: true;
  valid: boolean;
  code: string;
  title?: string;
  error?: string;
  discountType?: 'fixed_cents' | 'percent';
  discountValue?: number;
  subtotalCents?: number;
  discountCents?: number;
  finalCents?: number;
  subtotal?: number;
  discount?: number;
  finalAmount?: number;
  skuId?: string;
  quantity?: number;
  isMember?: boolean;
}

export interface StoreAccountOrderItem {
  orderId: string;
  skuId: string;
  skuName: string;
  quantity: number;
  amount: number;
  subtotal: number;
  discount: number;
  couponCode: string;
  status: string;
  fulfillmentStatus: string;
  fulfillmentKind: string;
  accountInfo: string;
  voucherCode?: string;
  deliveryCode?: string;
  createdAt: string;
  paidAt: string;
  deliveredAt: string;
  expiresAt: string;
}

export interface StoreAccountMembership {
  active: boolean;
  expiresAt: string | null;
  memberOrderId?: string;
  memberProof?: string;
  quota?: StoreMemberQuota | null;
}

export interface StoreAccountLookupResponse {
  ok: true;
  contact: string;
  membership: StoreAccountMembership;
  orders: StoreAccountOrderItem[];
}

export interface StoreCheckoutMemberCheckRequest {
  contact: string;
  queryPassword: string;
  skuId?: string;
  quantity?: number;
  couponCode?: string;
  includeMembership?: boolean;
}

export interface StoreCheckoutMemberCheckResponse {
  ok: true;
  recognized: boolean;
  isMember: boolean;
  membershipStatus: 'active' | 'revoked' | 'expired' | 'none';
  membershipId: string | null;
  expiresAt: string | null;
  quotaEligible: boolean;
  quota: StoreMemberQuota | null;
  quotaFallbackReason: 'monthly_limit' | 'annual_limit' | null;
  pricingTier: 'member' | 'non_member';
  bundleMembershipIncluded: boolean;
  alreadyMember: boolean;
  includeMembershipIgnored: boolean;
  unitPriceCents?: number;
  memberPriceCents?: number;
  regularPriceCents?: number;
  productSubtotalCents?: number;
  membershipPriceCents?: number;
  subtotalCents?: number;
  discountCents?: number;
  finalTotalCents?: number;
  memberSavingsCents?: number;
  savingsCents?: number;
  couponCode?: string;
  couponApplied?: boolean;
  couponError?: string | null;
  pricing?: Record<string, unknown>;
}

export interface StoreManualOrderRequest {
  skuId: string;
  quantity: number;
  requestId: string;
  expectedAmount?: number;
  expectedTotalCents?: number;
  contact: string;
  queryPin: string;
  accountInfo?: string;
  couponCode?: string;
  includeMembership?: boolean;
  memberProof?: string;
  memberContact?: string;
  memberQueryPin?: string;
}

export interface StoreManualOrderResponse {
  orderId: string;
  queryToken: string;
  amount: number;
  amountCents?: number;
  status: string;
  memberProof?: string;
  pricingTier?: 'member' | 'non_member';
  quotaFallbackReason?: 'monthly_limit' | 'annual_limit' | null;
  bundleMembershipIncluded?: boolean;
  membershipPriceCents?: number;
  quota?: StoreMemberQuota | null;
}

export interface StoreOnlineOrderRequest {
  skuId: string;
  quantity: number;
  contact: string;
  queryPin: string;
  accountInfo?: string;
  couponCode?: string;
  expectedAmount?: number;
  expectedTotalCents?: number;
  includeMembership?: boolean;
  memberProof?: string;
  memberContact?: string;
  memberQueryPin?: string;
  returnUrl: string;
}

export interface StoreOnlineOrderResponse {
  ok: true;
  orderNo: string;
  queryToken: string;
  skuId: string;
  skuTitle: string;
  skuName: string;
  bizType: string;
  quantity: number;
  unitPrice: string;
  amount: string;
  amountCents?: number;
  status: string;
  mode: string;
  payMethod: string;
  payRedirectUrl: string;
  payFormHtml?: string;
  returnUrl: string;
  expiresAt: string;
  isStorePro: boolean;
  subtotal?: string;
  discount?: string;
  couponCode?: string;
  pricingTier?: 'member' | 'non_member';
  quotaFallbackReason?: 'monthly_limit' | 'annual_limit' | null;
  bundleMembershipIncluded?: boolean;
  membershipPriceCents?: number;
  quota?: StoreMemberQuota | null;
}

export class StoreApiError extends Error {
  code: string;
  httpStatus: number;
  retryAfter: number;
  data?: Record<string, unknown>;

  constructor(
    message: string,
    code: string,
    httpStatus: number,
    retryAfter = 0,
    data?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'StoreApiError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryAfter = retryAfter;
    this.data = data;
  }
}

export function createAbortError(): Error {
  try {
    return new DOMException('Aborted', 'AbortError');
  } catch {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    return err;
  }
}

export function isStoreApiAbortError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'name' in error &&
      (error as { name?: unknown }).name === 'AbortError',
  );
}

export function isStoreApiError(error: unknown): error is StoreApiError {
  return error instanceof StoreApiError;
}

export function sanitizeStoreApiBase(raw: string): string {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) return '';
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function readLocalQueryApiOverride(): string {
  if (typeof window === 'undefined') return '';
  const host = window.location.hostname;
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1') return '';
  try {
    const fromQuery = new URLSearchParams(window.location.search).get('storeApi') || '';
    return sanitizeStoreApiBase(fromQuery);
  } catch {
    return '';
  }
}

export function resolveStoreApiBase(defaultBase: string = STORE_API_BASE): string {
  const override = readLocalQueryApiOverride();
  return override || sanitizeStoreApiBase(defaultBase);
}

export function resolveMediaImageUrl(imageUrl: string, apiBase: string): string {
  const clean = String(imageUrl || '').trim();
  if (!clean) return '';
  if (/^\/api\/store\/media\/[A-Za-z0-9_-]{8,64}$/.test(clean)) {
    const base = sanitizeStoreApiBase(apiBase);
    return base ? `${base}${clean}` : clean;
  }
  if (/^https:\/\//i.test(clean)) {
    try {
      const parsed = new URL(clean);
      if (parsed.protocol === 'https:' && parsed.hostname) return parsed.toString();
    } catch {
      return '';
    }
  }
  return '';
}

const BUYER_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const BUYER_QQ_RE = /^(?:qq\s*[:：]?\s*)?([1-9]\d{4,11})$/i;
const QUERY_PIN_RE = /^[A-Za-z0-9]{4,6}$/;

export function isValidBuyerContact(raw: string): boolean {
  const clean = String(raw || '').trim();
  if (!clean || clean.length > 120) return false;
  return BUYER_EMAIL_RE.test(clean) || BUYER_QQ_RE.test(clean);
}

export function isValidQueryPin(raw: string): boolean {
  return QUERY_PIN_RE.test(String(raw || '').trim());
}

export function createStoreRequestId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `req_${crypto.randomUUID()}`;
    }
  } catch {
    /* ignore */
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `req_${Date.now().toString(36)}_${rand}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

async function requestStoreJson(
  apiBase: string,
  method: 'GET' | 'POST',
  path: string,
  payload?: Record<string, unknown>,
  options?: StoreRequestOptions,
): Promise<Record<string, unknown>> {
  const base = sanitizeStoreApiBase(apiBase);
  if (!base) {
    throw new StoreApiError(
      `订单服务暂不可用，请添加客服微信 ${DEFAULT_CONTACT_WECHAT} 人工核对。`,
      'STORE_API_NOT_CONFIGURED',
      0,
    );
  }
  if (options?.signal?.aborted) throw createAbortError();

  let response: Response;
  try {
    const init: RequestInit = {
      method,
      headers: method === 'POST'
        ? { 'Content-Type': 'application/json', Accept: 'application/json' }
        : { Accept: 'application/json' },
      signal: options?.signal,
      cache: 'no-store',
    };
    if (method === 'POST' && payload !== undefined) {
      init.body = JSON.stringify(payload);
    }
    response = await fetch(`${base}${path}`, init);
  } catch (error) {
    if (options?.signal?.aborted || isStoreApiAbortError(error)) throw createAbortError();
    throw new StoreApiError(
      `暂时无法连接商店服务，请稍后重试；如急需帮助请联系客服微信 ${DEFAULT_CONTACT_WECHAT}。`,
      'NETWORK_ERROR',
      0,
    );
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch (error) {
    if (options?.signal?.aborted || isStoreApiAbortError(error)) throw createAbortError();
    throw new StoreApiError(
      `服务返回异常（状态码 ${response.status}），请稍后重试。`,
      'INVALID_RESPONSE',
      response.status,
    );
  }
  if (options?.signal?.aborted) throw createAbortError();

  const record = asRecord(parsed);
  const retryAfter = Number(response.headers.get('Retry-After')) || 0;
  if (!response.ok) {
    const message =
      (record && trimmedString(record.error)) ||
      `请求失败（状态码 ${response.status}），请稍后重试。`;
    const code = (record && trimmedString(record.code)) || `HTTP_${response.status}`;
    throw new StoreApiError(message, code, response.status, retryAfter, record ?? undefined);
  }
  if (!record) {
    throw new StoreApiError('服务返回数据格式异常，请稍后重试。', 'INVALID_RESPONSE', response.status);
  }
  return record;
}

export async function fetchStoreCatalog(
  apiBase: string,
  options?: StoreRequestOptions,
): Promise<StoreCatalogResponse> {
  const data = await requestStoreJson(apiBase, 'GET', '/api/store/catalog', undefined, options);
  if (data.ok !== true || !Array.isArray(data.products)) {
    throw new StoreApiError('商品目录加载失败，请稍后刷新重试。', 'INVALID_RESPONSE', 200);
  }
  return data as unknown as StoreCatalogResponse;
}

export async function fetchStoreTerms(
  apiBase: string,
  options?: StoreRequestOptions,
): Promise<StoreTermsResponse> {
  const data = await requestStoreJson(apiBase, 'GET', '/api/store/terms', undefined, options);
  if (data.ok !== true || typeof data.termsContent !== 'string') {
    throw new StoreApiError('说明内容加载失败，请稍后刷新重试。', 'INVALID_RESPONSE', 200);
  }
  return data as unknown as StoreTermsResponse;
}

export async function previewStoreCoupon(
  apiBase: string,
  payload: StoreCouponPreviewRequest,
  options?: StoreRequestOptions,
): Promise<StoreCouponPreviewResponse> {
  const body: Record<string, unknown> = {
    code: trimmedString(payload.code),
    skuId: trimmedString(payload.skuId),
    quantity: payload.quantity,
  };
  if (typeof payload.isMember === 'boolean') body.isMember = payload.isMember;
  if (trimmedString(payload.memberProof)) body.memberProof = trimmedString(payload.memberProof);
  else if (trimmedString(payload.memberContact) && trimmedString(payload.memberQueryPin)) {
    body.memberContact = trimmedString(payload.memberContact);
    body.memberQueryPin = trimmedString(payload.memberQueryPin);
  }
  const data = await requestStoreJson(apiBase, 'POST', '/api/store/coupon/preview', body, options);
  return data as unknown as StoreCouponPreviewResponse;
}

export async function lookupStoreAccount(
  apiBase: string,
  payload: { contact: string; queryPin: string },
  options?: StoreRequestOptions,
): Promise<StoreAccountLookupResponse> {
  const contact = trimmedString(payload.contact);
  const queryPin = trimmedString(payload.queryPin);
  const data = await requestStoreJson(
    apiBase,
    'POST',
    '/api/store/account/lookup',
    { contact, queryPin },
    options,
  );
  if (data.ok !== true || !Array.isArray(data.orders)) {
    throw new StoreApiError('查单服务返回异常，请稍后重试。', 'INVALID_RESPONSE', 200);
  }
  return data as unknown as StoreAccountLookupResponse;
}

export async function checkStoreCheckoutMember(
  apiBase: string,
  payload: StoreCheckoutMemberCheckRequest,
  options?: StoreRequestOptions,
): Promise<StoreCheckoutMemberCheckResponse> {
  const body: Record<string, unknown> = {
    contact: trimmedString(payload.contact),
    queryPassword: trimmedString(payload.queryPassword),
  };
  if (trimmedString(payload.skuId)) body.skuId = trimmedString(payload.skuId);
  if (typeof payload.quantity === 'number' && Number.isInteger(payload.quantity) && payload.quantity >= 1) {
    body.quantity = payload.quantity;
  }
  if (trimmedString(payload.couponCode)) body.couponCode = trimmedString(payload.couponCode);
  if (typeof payload.includeMembership === 'boolean') {
    body.includeMembership = payload.includeMembership;
  }
  const data = await requestStoreJson(
    apiBase,
    'POST',
    '/api/store/checkout/member-check',
    body,
    options,
  );
  if (data.ok !== true) {
    throw new StoreApiError('会员核验返回异常，请稍后重试。', 'INVALID_RESPONSE', 200);
  }
  return data as unknown as StoreCheckoutMemberCheckResponse;
}

export async function createStoreManualOrder(
  apiBase: string,
  payload: StoreManualOrderRequest,
  options?: StoreRequestOptions,
): Promise<StoreManualOrderResponse> {
  const body: Record<string, unknown> = {
    skuId: trimmedString(payload.skuId),
    quantity: payload.quantity,
    requestId: trimmedString(payload.requestId),
    contact: trimmedString(payload.contact),
    queryPin: trimmedString(payload.queryPin),
  };
  if (
    typeof payload.expectedTotalCents === 'number' &&
    Number.isSafeInteger(payload.expectedTotalCents) &&
    payload.expectedTotalCents > 0
  ) {
    body.expectedTotalCents = payload.expectedTotalCents;
    body.expectedAmount = Number((payload.expectedTotalCents / 100).toFixed(2));
  } else if (typeof payload.expectedAmount === 'number' && payload.expectedAmount > 0) {
    body.expectedAmount = payload.expectedAmount;
  }
  if (typeof payload.includeMembership === 'boolean' && payload.includeMembership) {
    body.includeMembership = true;
  }
  if (trimmedString(payload.accountInfo)) body.accountInfo = trimmedString(payload.accountInfo).slice(0, 200);
  if (trimmedString(payload.couponCode)) body.couponCode = trimmedString(payload.couponCode);
  if (payload.skuId !== 'store-pro') {
    if (trimmedString(payload.memberProof)) {
      body.memberProof = trimmedString(payload.memberProof);
    } else if (trimmedString(payload.memberContact) && trimmedString(payload.memberQueryPin)) {
      body.memberContact = trimmedString(payload.memberContact);
      body.memberQueryPin = trimmedString(payload.memberQueryPin);
    }
  }
  const data = await requestStoreJson(apiBase, 'POST', '/api/store/manual', body, options);
  const orderId = trimmedString(data.orderId);
  const queryToken = trimmedString(data.queryToken);
  const status = trimmedString(data.status);
  if (!orderId || !queryToken || !status || typeof data.amount !== 'number') {
    throw new StoreApiError('订单创建返回不完整，请联系客服核对。', 'INVALID_RESPONSE', 200);
  }
  return {
    orderId,
    queryToken,
    amount: data.amount,
    amountCents: typeof data.amountCents === 'number' ? data.amountCents : undefined,
    status,
    memberProof: trimmedString(data.memberProof) || undefined,
    pricingTier:
      data.pricingTier === 'member' || data.pricingTier === 'non_member' ? data.pricingTier : undefined,
    quotaFallbackReason:
      data.quotaFallbackReason === 'monthly_limit' || data.quotaFallbackReason === 'annual_limit'
        ? data.quotaFallbackReason
        : null,
    bundleMembershipIncluded: data.bundleMembershipIncluded === true,
    membershipPriceCents:
      typeof data.membershipPriceCents === 'number' ? data.membershipPriceCents : undefined,
    quota: asRecord(data.quota) ? (data.quota as unknown as StoreMemberQuota) : null,
  };
}

export async function createStoreOnlineOrder(
  apiBase: string,
  payload: StoreOnlineOrderRequest,
  options?: StoreRequestOptions,
): Promise<StoreOnlineOrderResponse> {
  const body: Record<string, unknown> = {
    skuId: trimmedString(payload.skuId),
    quantity: payload.quantity,
    bizType: 'store',
    contact: trimmedString(payload.contact),
    queryPin: trimmedString(payload.queryPin),
    returnUrl: payload.returnUrl,
  };
  if (
    typeof payload.expectedTotalCents === 'number' &&
    Number.isSafeInteger(payload.expectedTotalCents) &&
    payload.expectedTotalCents > 0
  ) {
    body.expectedTotalCents = payload.expectedTotalCents;
    body.expectedAmount = Number((payload.expectedTotalCents / 100).toFixed(2));
  } else if (typeof payload.expectedAmount === 'number' && payload.expectedAmount > 0) {
    body.expectedAmount = payload.expectedAmount;
  }
  if (typeof payload.includeMembership === 'boolean' && payload.includeMembership) {
    body.includeMembership = true;
  }
  if (trimmedString(payload.accountInfo)) body.accountInfo = trimmedString(payload.accountInfo).slice(0, 200);
  if (trimmedString(payload.couponCode)) body.couponCode = trimmedString(payload.couponCode);
  if (payload.skuId !== 'store-pro') {
    if (trimmedString(payload.memberProof)) {
      body.memberProof = trimmedString(payload.memberProof);
    } else if (trimmedString(payload.memberContact) && trimmedString(payload.memberQueryPin)) {
      body.memberContact = trimmedString(payload.memberContact);
      body.memberQueryPin = trimmedString(payload.memberQueryPin);
    }
  }
  const data = await requestStoreJson(apiBase, 'POST', '/api/orders/create', body, options);
  if (data.ok !== true || !trimmedString(data.orderNo) || !trimmedString(data.payRedirectUrl)) {
    throw new StoreApiError('收银台创建失败，请稍后重试。', 'INVALID_RESPONSE', 200);
  }
  return data as unknown as StoreOnlineOrderResponse;
}

export function normalizeMemberQuotaPolicy(
  rawPolicy?: Partial<StoreMemberQuotaPolicy> | null,
  settings?: Partial<StoreCatalogSettings> | null,
): StoreMemberQuotaPolicy {
  const parseLimit = (val: unknown, fallback: number): number => {
    if (typeof val === 'number' && Number.isSafeInteger(val) && val >= 0) return val;
    return fallback;
  };
  const monthlyLimit = parseLimit(
    rawPolicy?.monthlyLimit ?? settings?.memberMonthlyOrderLimit,
    DEFAULT_MEMBER_MONTHLY_ORDER_LIMIT,
  );
  const annualLimit = parseLimit(
    rawPolicy?.annualLimit ?? settings?.memberAnnualOrderLimit,
    DEFAULT_MEMBER_ANNUAL_ORDER_LIMIT,
  );
  return { monthlyLimit, annualLimit };
}

export function formatMemberQuotaPolicyBrief(policy: StoreMemberQuotaPolicy): string {
  const m = policy.monthlyLimit;
  const a = policy.annualLimit;
  if (m > 0 && a > 0) {
    return `每个会员每月限享 ${m} 单会员价，全年上限 ${a} 单，超限仍可按非会员价下单`;
  }
  if (m > 0 && a === 0) {
    return `每个会员每月限享 ${m} 单会员价（全年不限次数），超限仍可按非会员价下单`;
  }
  if (m === 0 && a > 0) {
    return `每个会员全年上限 ${a} 单会员价（每月不限次数），超限仍可按非会员价下单`;
  }
  return '会员有效期内全店商品均享会员专享价，本人合理自用不限次数';
}

export function formatMemberQuotaPolicyClause(policy: StoreMemberQuotaPolicy): string {
  const m = policy.monthlyLimit;
  const a = policy.annualLimit;
  let limitDesc = '';
  if (m > 0 && a > 0) {
    limitDesc = `每个年度会员每月限享会员权益订单 ${m} 单，全年上限 ${a} 单，超限后仍可正常下单并自动按非会员价结算`;
  } else if (m > 0 && a === 0) {
    limitDesc = `每个年度会员每月限享会员权益订单 ${m} 单（全年不限次数），超限后仍可正常下单并自动按非会员价结算`;
  } else if (m === 0 && a > 0) {
    limitDesc = `每个年度会员全年上限会员权益订单 ${a} 单（每月不限次数），超限后仍可正常下单并自动按非会员价结算`;
  } else {
    limitDesc = '每个年度会员在有效期内不限享权单数';
  }
  return `${limitDesc}；商店会员权益仅限本人合理自用，禁止共享或用于商业代购，违规平台有权收回权益。`;
}

export function formatStoreAmount(value: number | string): string {
  const numeric = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isFinite(numeric)) return String(value ?? '');
  const rounded = Math.round((numeric + Number.EPSILON) * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
}

/**
 * 将平铺商品列表优雅聚合为 SPU 商品组（当接口未返回 spuGroups 或使用静态回退数据时使用）。
 * 自动排除 store-pro（会员权益卡单独展示），同组 SKU 按 specSortOrder ASC, sortOrder ASC, skuId ASC 排序。
 */
export function buildFallbackSpuGroups(products: StoreCatalogProduct[]): StoreCatalogSpuGroup[] {
  const buckets = new Map<string, StoreCatalogProduct[]>();
  for (const p of products) {
    if (!p || !p.skuId || p.skuId === 'store-pro') continue;
    const spuId = String(p.spuId || '').trim() || p.skuId;
    if (spuId === 'store-pro') continue;
    const list = buckets.get(spuId);
    if (list) list.push(p);
    else buckets.set(spuId, [p]);
  }

  const groups: StoreCatalogSpuGroup[] = [];
  for (const [spuId, rawSkus] of buckets.entries()) {
    const skus = rawSkus.slice().sort((a, b) => {
      const aSpecSort = typeof a.specSortOrder === 'number' ? a.specSortOrder : Number(a.sortOrder) || 0;
      const bSpecSort = typeof b.specSortOrder === 'number' ? b.specSortOrder : Number(b.sortOrder) || 0;
      if (aSpecSort !== bSpecSort) return aSpecSort - bSpecSort;
      const aSort = Number(a.sortOrder) || 0;
      const bSort = Number(b.sortOrder) || 0;
      if (aSort !== bSort) return aSort - bSort;
      return a.skuId < b.skuId ? -1 : a.skuId > b.skuId ? 1 : 0;
    });
    if (skus.length === 0) continue;
    const defaultSku = skus.find((s) => s.isDefaultSpec === true) || skus[0];
    const regularCentsList = skus.map((s) =>
      typeof s.priceCents === 'number' && s.priceCents >= 0
        ? Math.round(s.priceCents)
        : Math.round(Number(s.price || 0) * 100),
    );
    const memberCentsList = skus.map((s) => {
      const reg =
        typeof s.priceCents === 'number' && s.priceCents >= 0
          ? Math.round(s.priceCents)
          : Math.round(Number(s.price || 0) * 100);
      const mem =
        typeof s.memberPriceCents === 'number' && s.memberPriceCents > 0
          ? Math.round(s.memberPriceCents)
          : s.memberPrice > 0
            ? Math.round(s.memberPrice * 100)
            : reg;
      return mem;
    });
    groups.push({
      spuId,
      title: defaultSku.name || spuId,
      subtitle: defaultSku.subtitle || '',
      description: defaultSku.description || '',
      category: defaultSku.category || 'ai',
      imageUrl: defaultSku.imageUrl || '',
      badge: defaultSku.badge || '',
      promoTag: defaultSku.promoTag || '',
      sortOrder: Number(defaultSku.sortOrder) || 0,
      defaultSkuId: defaultSku.skuId,
      hasMultipleSpecs: skus.length > 1,
      specCount: skus.length,
      minPriceCents: regularCentsList.length ? Math.min(...regularCentsList) : 0,
      minMemberPriceCents: memberCentsList.length ? Math.min(...memberCentsList) : 0,
      skus,
    });
  }

  groups.sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.spuId < b.spuId ? -1 : a.spuId > b.spuId ? 1 : 0;
  });
  return groups;
}

/**
 * 优先使用服务端下发的 spuGroups；若缺失则从平铺 products 优雅回退聚合，确保零白屏。
 */
export function resolveCatalogSpuGroups(
  products: StoreCatalogProduct[],
  rawGroups?: StoreCatalogSpuGroup[] | null,
): StoreCatalogSpuGroup[] {
  if (Array.isArray(rawGroups)) {
    const valid = rawGroups
      .filter((g) => g && g.spuId && g.spuId !== 'store-pro' && Array.isArray(g.skus) && g.skus.length > 0)
      .map((g) => {
        const skus = g.skus.filter((s) => s && s.skuId && s.skuId !== 'store-pro');
        const defaultSku =
          skus.find((s) => s.skuId === g.defaultSkuId) ||
          skus.find((s) => s.isDefaultSpec === true) ||
          skus[0];
        return {
          ...g,
          defaultSkuId: defaultSku ? defaultSku.skuId : g.defaultSkuId,
          hasMultipleSpecs: skus.length > 1,
          specCount: skus.length,
          skus,
        };
      })
      .filter((g) => g.skus.length > 0);
    if (valid.length > 0 || products.filter((p) => p.skuId !== 'store-pro').length === 0) {
      return valid;
    }
  }
  return buildFallbackSpuGroups(products);
}

export function formatStoreDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return String(iso);
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export type StorePaymentStage = 'submitted' | 'paid' | 'refunded' | 'closed' | 'after_sale' | 'revoked';
export type StoreFulfillmentStage =
  | 'unknown'
  | 'not_started'
  | 'wait_restock'
  | 'processing'
  | 'completed'
  | 'after_sale'
  | 'revoked';

export interface StoreOrderStatusView {
  paymentStage: StorePaymentStage;
  fulfillmentStage: StoreFulfillmentStage;
  paymentLabel: string;
  fulfillmentLabel: string;
  summaryLabel: string;
  delivered: boolean;
  revoked: boolean;
  needsManualReview: boolean;
}

const AFTER_SALE_RE =
  /(?:^|_)(?:after_?sale|aftersale|chargeback|charge_back|dispute)(?:_|$)|(?:^|_)refund_(?:pending|requested|processing|review|reviewing|applying)(?:_|$)/;
const REVOKED_RE = /(?:^|_)(?:revoke|revoked|revoking|revocation)(?:_|$)/;
const RESTOCK_RE =
  /(?:^|_)(?:wait_restock|waiting_restock|restock|restocking|out_of_stock|awaiting_restock|waiting_for_stock)(?:_|$)/;
const REFUND_RE = /(?:^|_)(?:refund|refunded|refunding)(?:_|$)/;
const CLOSED_RE = /(?:^|_)(?:closed|cancel(?:led|ed)?|void|expired|timeout|timed_out)(?:_|$)/;
const PAID_RE =
  /(?:^|_)(?:paid|payment_confirmed|confirmed_paid|confirm_paid|payment_received|received|settled)(?:_|$)/;
const COMPLETED_RE =
  /(?:^|_)(?:complete|completed|fulfilled|delivered|done|finished|success|succeeded)(?:_|$)/;
const PROCESSING_RE =
  /(?:^|_)(?:processing|in_progress|inprogress|started|fulfilling|delivering|doing|ongoing|running)(?:_|$)/;
const NOT_STARTED_RE =
  /(?:^|_)(?:pending|not_started|unstarted|none|waiting|queued|created|new|todo|unfulfilled)(?:_|$)/;

function normalizeStatusToken(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function describeStoreOrder(
  statusRaw: unknown,
  fulfillmentRaw?: unknown,
): StoreOrderStatusView {
  const status = normalizeStatusToken(statusRaw);
  const fulfillment = normalizeStatusToken(fulfillmentRaw);

  let paymentStage: StorePaymentStage = 'submitted';
  if (REVOKED_RE.test(status)) paymentStage = 'revoked';
  else if (AFTER_SALE_RE.test(status)) paymentStage = 'after_sale';
  else if (REFUND_RE.test(status)) paymentStage = 'refunded';
  else if (CLOSED_RE.test(status)) paymentStage = 'closed';
  else if (PAID_RE.test(status)) paymentStage = 'paid';

  let fulfillmentStage: StoreFulfillmentStage = 'unknown';
  if (fulfillment) {
    if (REVOKED_RE.test(fulfillment)) fulfillmentStage = 'revoked';
    else if (AFTER_SALE_RE.test(fulfillment)) fulfillmentStage = 'after_sale';
    else if (REFUND_RE.test(fulfillment) || CLOSED_RE.test(fulfillment)) fulfillmentStage = 'revoked';
    else if (RESTOCK_RE.test(fulfillment)) fulfillmentStage = 'wait_restock';
    else if (COMPLETED_RE.test(fulfillment)) fulfillmentStage = 'completed';
    else if (PROCESSING_RE.test(fulfillment)) fulfillmentStage = 'processing';
    else if (NOT_STARTED_RE.test(fulfillment)) fulfillmentStage = 'not_started';
  }

  const afterSaleRegistered = paymentStage === 'after_sale' || fulfillmentStage === 'after_sale';
  const revoked =
    paymentStage === 'refunded' ||
    paymentStage === 'closed' ||
    paymentStage === 'revoked' ||
    fulfillmentStage === 'revoked';
  const paid = paymentStage === 'paid';
  const delivered = paid && fulfillmentStage === 'completed' && !revoked && !afterSaleRegistered;
  const needsManualReview = !paid && !revoked && !afterSaleRegistered;

  let paymentLabel = '待付款 / 待核款';
  if (paymentStage === 'refunded') paymentLabel = '已退款 · 已撤权';
  else if (paymentStage === 'closed') paymentLabel = '已关闭 · 不交付';
  else if (paymentStage === 'revoked') paymentLabel = '已撤权 · 不交付';
  else if (paymentStage === 'after_sale') paymentLabel = '售后处理中';
  else if (paid) paymentLabel = '已收款';

  let fulfillmentLabel = '未开始';
  if (revoked) fulfillmentLabel = '已撤权 · 无可用卡密';
  else if (afterSaleRegistered) fulfillmentLabel = '售后登记中';
  else if (!paid) fulfillmentLabel = '未核款不发货';
  else if (fulfillmentStage === 'completed') fulfillmentLabel = '已完成交付';
  else if (fulfillmentStage === 'processing') fulfillmentLabel = '履约处理中';
  else if (fulfillmentStage === 'wait_restock') fulfillmentLabel = '排队补发中';
  else if (fulfillmentStage === 'not_started') fulfillmentLabel = '待履约发货';

  let summaryLabel = '待核款';
  if (paymentStage === 'refunded') summaryLabel = '已退款 · 已撤权';
  else if (paymentStage === 'closed') summaryLabel = '已关闭';
  else if (paymentStage === 'revoked') summaryLabel = '已撤权';
  else if (afterSaleRegistered) summaryLabel = '售后处理中';
  else if (paid) {
    if (fulfillmentStage === 'completed') summaryLabel = '已收款 · 已完成';
    else if (fulfillmentStage === 'processing') summaryLabel = '已收款 · 履约中';
    else if (fulfillmentStage === 'wait_restock') summaryLabel = '已收款 · 待补发';
    else summaryLabel = '已收款 · 待发货';
  }

  return {
    paymentStage,
    fulfillmentStage,
    paymentLabel,
    fulfillmentLabel,
    summaryLabel,
    delivered,
    revoked,
    needsManualReview,
  };
}
