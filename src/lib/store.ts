/**
 * 独立商店专用 API 客户端与状态工具（仅由 /store/ 及 /store/terms/ 引用）。
 * 严格零浏览器本地订单/卡密/凭证存储：所有查单结果与会员态仅保存在页面内存。
 */
import { SITE_CONFIG } from '../data/site-config';
import { STORE_API_BASE } from '../data/store-env';

const DEFAULT_CONTACT_WECHAT = SITE_CONFIG.wechatId || 'zhangfacai_ecom';

export const DEFAULT_STORE_AFTER_SALE_NOTICE =
  '商店会员权益（¥99/年）：除 Claude 外，正常使用下单 7 天内异常退全款，超过 7 天根据订单时间按剩余使用时间比例退款，具体以 /store/terms/ 说明为准。';

export const DEFAULT_STORE_TERMS_TITLE = '商店会员权益与售后保障说明';

export const DEFAULT_STORE_TERMS_CONTENT =
  '欢迎使用本商店。为保障您的会员权益与售后体验，请在购买前仔细阅读以下说明：\n' +
  '1. 商店会员权益（¥99/年）：自付款开通之日起 365 天内有效，享全店商品会员专享价、优先稳妥渠道与专属售后保障；到期前可按年续费。\n' +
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
  stockRemaining: number;
  lowStock: boolean;
  soldCount: number;
}

export interface StorePromoBanner {
  enabled: boolean;
  text: string;
  endsAt: string;
  ctaText: string;
  ctaSku: string;
}

export interface StoreCatalogSettings {
  promoBanner: StorePromoBanner;
  contactWechat: string;
  afterSaleNotice: string;
  showSoldCount: boolean;
  showLowStockBadge: boolean;
  termsTitle?: string;
  termsContent?: string;
}

export interface StoreCatalogResponse {
  ok: true;
  products: StoreCatalogProduct[];
  settings: StoreCatalogSettings;
  onlineGlobalEnabled: boolean;
}

export interface StoreTermsResponse {
  ok: true;
  termsTitle: string;
  termsContent: string;
  afterSaleNotice: string;
  contactWechat: string;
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
}

export interface StoreAccountLookupResponse {
  ok: true;
  contact: string;
  membership: StoreAccountMembership;
  orders: StoreAccountOrderItem[];
}

export interface StoreManualOrderRequest {
  skuId: string;
  quantity: number;
  requestId: string;
  expectedAmount: number;
  contact: string;
  queryPin: string;
  accountInfo?: string;
  couponCode?: string;
  memberProof?: string;
  memberContact?: string;
  memberQueryPin?: string;
}

export interface StoreManualOrderResponse {
  orderId: string;
  queryToken: string;
  amount: number;
  status: string;
  memberProof?: string;
}

export interface StoreOnlineOrderRequest {
  skuId: string;
  quantity: number;
  contact: string;
  queryPin: string;
  accountInfo?: string;
  couponCode?: string;
  expectedAmount: number;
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
}

export class StoreApiError extends Error {
  code: string;
  httpStatus: number;
  retryAfter: number;

  constructor(message: string, code: string, httpStatus: number, retryAfter = 0) {
    super(message);
    this.name = 'StoreApiError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryAfter = retryAfter;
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
    throw new StoreApiError(message, code, response.status, retryAfter);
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

export async function createStoreManualOrder(
  apiBase: string,
  payload: StoreManualOrderRequest,
  options?: StoreRequestOptions,
): Promise<StoreManualOrderResponse> {
  const body: Record<string, unknown> = {
    skuId: trimmedString(payload.skuId),
    quantity: payload.quantity,
    requestId: trimmedString(payload.requestId),
    expectedAmount: payload.expectedAmount,
    contact: trimmedString(payload.contact),
    queryPin: trimmedString(payload.queryPin),
  };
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
    status,
    memberProof: trimmedString(data.memberProof) || undefined,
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
    expectedAmount: payload.expectedAmount,
    returnUrl: payload.returnUrl,
  };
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

export function formatStoreAmount(value: number | string): string {
  const numeric = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isFinite(numeric)) return String(value ?? '');
  const rounded = Math.round((numeric + Number.EPSILON) * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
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
