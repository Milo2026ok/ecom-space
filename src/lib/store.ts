/**
 * 商店专用订单服务客户端与订单状态文案映射。
 * 与主站支付 API 隔离：新接口统一 POST JSON，无外层包装；非 2xx 读取 error 字段。
 */
import { SITE_CONFIG, STORE_API_BASE } from '../data/site-config';

export const STORE_API_OVERRIDE_STORAGE_KEY = 'ecom_space_store_api_base';

const CONTACT_WECHAT = SITE_CONFIG.wechatId || 'zhangfacai_ecom';

export interface StoreRequestOptions {
  signal?: AbortSignal;
}

export interface StoreManualOrderRequest {
  skuId: string;
  quantity: number;
  requestId: string;
}

export interface StoreManualOrderResponse {
  orderId: string;
  queryToken: string;
  amount: number;
  status: string;
  memberProof?: string;
}

export interface StoreOrderLookupResponse {
  orderId: string;
  skuId: string;
  quantity: number;
  amount: number;
  status: string;
  fulfillmentStatus: string;
  expiresAt?: string;
  memberProof?: string;
}

export interface StoreMemberCredentials {
  orderId?: string;
  queryToken?: string;
  memberProof?: string;
}

export interface StoreMemberResponse {
  active: boolean;
  expiresAt?: string;
  memberProof?: string;
}

export class StoreApiError extends Error {
  code: string;
  httpStatus: number;

  constructor(message: string, code: string, httpStatus: number) {
    super(message);
    this.name = 'StoreApiError';
    this.code = code;
    this.httpStatus = httpStatus;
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

function readDebugOverride(): string {
  if (typeof window === 'undefined') return '';
  const host = window.location.hostname;
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1') return '';
  try {
    const fromQuery = new URLSearchParams(window.location.search).get('storeApi') || '';
    if (fromQuery) {
      const clean = sanitizeStoreApiBase(fromQuery);
      if (clean) {
        try {
          window.localStorage.setItem(STORE_API_OVERRIDE_STORAGE_KEY, clean);
        } catch {
          /* ignore storage failures */
        }
      }
      return clean;
    }
    const stored = window.localStorage.getItem(STORE_API_OVERRIDE_STORAGE_KEY) || '';
    return sanitizeStoreApiBase(stored);
  } catch {
    return '';
  }
}

export function resolveStoreApiBase(defaultBase: string = STORE_API_BASE): string {
  const cleanDefault = sanitizeStoreApiBase(defaultBase);
  const override = readDebugOverride();
  return override || cleanDefault;
}

export function createStoreRequestId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `req_${crypto.randomUUID()}`;
    }
  } catch {
    /* fall through to timestamp-based id */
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

function optionalString(value: unknown): string | undefined {
  const text = trimmedString(value);
  return text || undefined;
}

async function postStoreJson(
  apiBase: string,
  path: string,
  payload: Record<string, unknown>,
  options?: StoreRequestOptions,
): Promise<Record<string, unknown>> {
  const base = sanitizeStoreApiBase(apiBase);
  if (!base) {
    throw new StoreApiError(
      `订单服务暂不可用，请添加客服微信 ${CONTACT_WECHAT} 人工核对。`,
      'STORE_API_NOT_CONFIGURED',
      0,
    );
  }
  if (options?.signal?.aborted) throw createAbortError();

  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: options?.signal,
      cache: 'no-store',
    });
  } catch (error) {
    if (options?.signal?.aborted || isStoreApiAbortError(error)) throw createAbortError();
    throw new StoreApiError(
      `暂时无法连接订单服务，请稍后重试；如已完成付款请联系客服微信 ${CONTACT_WECHAT} 人工核对。`,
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
      `订单服务返回异常（状态码 ${response.status}），请稍后重试或联系客服微信 ${CONTACT_WECHAT} 核对。`,
      'INVALID_RESPONSE',
      response.status,
    );
  }
  if (options?.signal?.aborted) throw createAbortError();

  const record = asRecord(parsed);
  if (!response.ok) {
    const message =
      (record && trimmedString(record.error)) ||
      `订单请求失败（状态码 ${response.status}），请稍后重试或联系客服微信 ${CONTACT_WECHAT} 核对。`;
    const code =
      (record && trimmedString(record.code)) || `HTTP_${response.status}`;
    throw new StoreApiError(message, code, response.status);
  }
  if (!record) {
    throw new StoreApiError(
      `订单服务返回数据异常，请稍后重试或联系客服微信 ${CONTACT_WECHAT} 核对。`,
      'INVALID_RESPONSE',
      response.status,
    );
  }
  return record;
}

function isFiniteAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export async function createStoreManualOrder(
  apiBase: string,
  payload: StoreManualOrderRequest,
  options?: StoreRequestOptions,
): Promise<StoreManualOrderResponse> {
  const skuId = trimmedString(payload.skuId);
  const quantity = Number.isInteger(payload.quantity) ? payload.quantity : 0;
  const requestId = trimmedString(payload.requestId);
  if (!skuId || quantity < 1 || !requestId) {
    throw new StoreApiError('订单信息不完整，请刷新页面后重试。', 'INVALID_REQUEST', 0);
  }
  const data = await postStoreJson(
    apiBase,
    '/api/store/manual',
    { skuId, quantity, requestId },
    options,
  );
  const orderId = trimmedString(data.orderId);
  const queryToken = trimmedString(data.queryToken);
  const status = trimmedString(data.status);
  if (!orderId || !queryToken || !status || !isFiniteAmount(data.amount)) {
    throw new StoreApiError(
      `订单服务返回数据不完整，请保留当前页面信息并联系客服微信 ${CONTACT_WECHAT} 核对。`,
      'INVALID_RESPONSE',
      200,
    );
  }
  return {
    orderId,
    queryToken,
    amount: data.amount,
    status,
    memberProof: optionalString(data.memberProof),
  };
}

export async function lookupStoreOrder(
  apiBase: string,
  credentials: { orderId: string; queryToken: string },
  options?: StoreRequestOptions,
): Promise<StoreOrderLookupResponse> {
  const orderId = trimmedString(credentials.orderId);
  const queryToken = trimmedString(credentials.queryToken);
  if (!orderId || !queryToken) {
    throw new StoreApiError('请输入订单号和查询凭证。', 'INVALID_REQUEST', 0);
  }
  const data = await postStoreJson(
    apiBase,
    '/api/store/lookup',
    { orderId, queryToken },
    options,
  );
  const responseOrderId = trimmedString(data.orderId);
  const skuId = trimmedString(data.skuId);
  const status = trimmedString(data.status);
  const fulfillmentStatus = trimmedString(data.fulfillmentStatus);
  const quantity = typeof data.quantity === 'number' && Number.isInteger(data.quantity) ? data.quantity : 0;
  if (
    !responseOrderId ||
    !skuId ||
    !status ||
    quantity < 1 ||
    !isFiniteAmount(data.amount)
  ) {
    throw new StoreApiError(
      `订单服务返回数据不完整，请稍后重试或联系客服微信 ${CONTACT_WECHAT} 核对。`,
      'INVALID_RESPONSE',
      200,
    );
  }
  return {
    orderId: responseOrderId,
    skuId,
    quantity,
    amount: data.amount,
    status,
    fulfillmentStatus,
    expiresAt: optionalString(data.expiresAt),
    memberProof: optionalString(data.memberProof),
  };
}

export function buildStoreMemberRequestBody(
  credentials: StoreMemberCredentials,
): Record<string, string> {
  const memberProof = trimmedString(credentials.memberProof);
  if (memberProof) return { memberProof };
  const orderId = trimmedString(credentials.orderId);
  const queryToken = trimmedString(credentials.queryToken);
  if (orderId && queryToken) return { orderId, queryToken };
  throw new StoreApiError('缺少年卡订单号或查询凭证。', 'INVALID_REQUEST', 0);
}

export async function queryStoreMember(
  apiBase: string,
  credentials: StoreMemberCredentials,
  options?: StoreRequestOptions,
): Promise<StoreMemberResponse> {
  const body = buildStoreMemberRequestBody(credentials);
  const data = await postStoreJson(apiBase, '/api/store/member', body, options);
  if (typeof data.active !== 'boolean') {
    throw new StoreApiError(
      `年卡状态返回异常，请稍后重试或联系客服微信 ${CONTACT_WECHAT} 核对。`,
      'INVALID_RESPONSE',
      200,
    );
  }
  return {
    active: data.active,
    expiresAt: optionalString(data.expiresAt),
    memberProof: optionalString(data.memberProof),
  };
}

export function isStoreMemberActive(
  response: Pick<StoreMemberResponse, 'active' | 'expiresAt'>,
  now: number = Date.now(),
): boolean {
  if (response.active !== true) return false;
  if (response.expiresAt) {
    const expiry = Date.parse(response.expiresAt);
    if (Number.isFinite(expiry) && expiry <= now) return false;
  }
  return true;
}

export function formatStoreAmount(value: number | string): string {
  const numeric = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isFinite(numeric)) return String(value ?? '');
  const rounded = Math.round((numeric + Number.EPSILON) * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
}

export type StorePaymentStage = 'submitted' | 'paid' | 'refunded' | 'closed' | 'after_sale';
export type StoreFulfillmentStage =
  | 'unknown'
  | 'not_started'
  | 'processing'
  | 'completed'
  | 'after_sale';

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
  /(?:^|_)(?:after_?sale|aftersale|revoke|revoked|revoking|chargeback|charge_back|dispute)(?:_|$)|(?:^|_)refund_(?:pending|requested|processing|review|reviewing|applying)(?:_|$)/;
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
  if (AFTER_SALE_RE.test(status)) paymentStage = 'after_sale';
  else if (REFUND_RE.test(status)) paymentStage = 'refunded';
  else if (CLOSED_RE.test(status)) paymentStage = 'closed';
  else if (PAID_RE.test(status)) paymentStage = 'paid';

  let fulfillmentStage: StoreFulfillmentStage = 'unknown';
  if (fulfillment) {
    if (
      AFTER_SALE_RE.test(fulfillment) ||
      REFUND_RE.test(fulfillment) ||
      CLOSED_RE.test(fulfillment)
    ) {
      fulfillmentStage = 'after_sale';
    } else if (COMPLETED_RE.test(fulfillment)) {
      fulfillmentStage = 'completed';
    } else if (PROCESSING_RE.test(fulfillment)) {
      fulfillmentStage = 'processing';
    } else if (NOT_STARTED_RE.test(fulfillment)) {
      fulfillmentStage = 'not_started';
    }
  }

  const revoked =
    paymentStage === 'refunded' ||
    paymentStage === 'closed' ||
    paymentStage === 'after_sale' ||
    fulfillmentStage === 'after_sale';
  const paid = paymentStage === 'paid';
  const effectivePaymentStage: StorePaymentStage = revoked
    ? fulfillmentStage === 'after_sale' && paid
      ? 'paid'
      : paymentStage
    : paymentStage;
  const delivered = paid && fulfillmentStage === 'completed' && !revoked;
  const needsManualReview = !paid && !revoked;

  let paymentLabel: string;
  if (paymentStage === 'refunded') paymentLabel = '已退款 · 已撤权';
  else if (paymentStage === 'closed') paymentLabel = '订单已关闭 · 不交付';
  else if (paymentStage === 'after_sale') paymentLabel = '售后处理中 · 已撤权';
  else if (paid) {
    paymentLabel =
      revoked && fulfillmentStage === 'after_sale'
        ? '已收款（订单已进入售后）'
        : '已收款';
  } else paymentLabel = '已提交 · 待人工核对（未核款不发货）';

  let fulfillmentLabel: string;
  if (revoked) {
    if (fulfillmentStage === 'after_sale') fulfillmentLabel = '售后处理中 · 已撤权';
    else if (paymentStage === 'refunded') fulfillmentLabel = '已退款撤权 · 不发货';
    else if (paymentStage === 'closed') fulfillmentLabel = '订单关闭 · 不发货';
    else fulfillmentLabel = '已撤权 · 不发货';
  } else if (!paid) {
    fulfillmentLabel = '未开始（未核款不发货）';
  } else if (fulfillmentStage === 'completed') fulfillmentLabel = '实际完成';
  else if (fulfillmentStage === 'processing') fulfillmentLabel = '履约中 · 尚未完成';
  else if (fulfillmentStage === 'not_started') fulfillmentLabel = '待履约 · 尚未完成';
  else fulfillmentLabel = '履约状态待核对（尚未确认完成）';

  let summaryLabel: string;
  if (paymentStage === 'refunded') summaryLabel = '已退款 · 已撤权';
  else if (paymentStage === 'closed') summaryLabel = '已关闭 · 不交付';
  else if (paymentStage === 'after_sale' || (revoked && fulfillmentStage === 'after_sale')) {
    summaryLabel = paid ? '已收款 · 售后处理中（已撤权）' : '售后处理中 · 已撤权';
  } else if (paid) {
    if (fulfillmentStage === 'completed') summaryLabel = '已收款 · 实际完成';
    else if (fulfillmentStage === 'processing') summaryLabel = '已收款 · 履约中（尚未完成）';
    else if (fulfillmentStage === 'not_started') summaryLabel = '已收款 · 待履约（尚未完成）';
    else summaryLabel = '已收款 · 履约状态待核对';
  } else {
    summaryLabel = '已提交 · 待人工核对';
  }

  return {
    paymentStage: effectivePaymentStage,
    fulfillmentStage,
    paymentLabel,
    fulfillmentLabel,
    summaryLabel,
    delivered,
    revoked,
    needsManualReview,
  };
}
