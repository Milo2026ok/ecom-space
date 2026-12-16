import {
  PAYMENT_API_BASE,
  isQuoteOnly,
  PAYMENT_API_OVERRIDE_STORAGE_KEY,
  PAYMENT_ORDERS_STORAGE_KEY,
  STORE_CONFIG,
  type PaymentBizType,
  type PaymentSkuId,
} from '../data/site-config';

export type PaymentMode = 'demo' | 'sandbox' | 'production';
export type PaymentOrderStatus =
  | 'PENDING'
  | 'PAID'
  | 'PAID_WAIT_RESTOCK'
  | 'EXPIRED'
  | 'CLOSED'
  | 'REFUNDED';

export interface StoredPayOrder {
  orderNo: string;
  queryToken: string;
  skuId: string;
  skuTitle: string;
  bizType: PaymentBizType;
  quantity: number;
  amount: string;
  status: PaymentOrderStatus;
  mode: PaymentMode;
  isStorePro?: boolean;
  contact?: string;
  payRedirectUrl?: string;
  returnUrl?: string;
  expiresAt?: string;
  paidAt?: string;
  activationCode?: string;
  instructions?: string;
  refundedAmount?: string;
  closedAt?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface CreateOrderRequest {
  skuId: PaymentSkuId;
  quantity?: number;
  contact?: string;
  isStorePro?: boolean;
  memberProof?: string;
  bizType: PaymentBizType;
  returnUrl: string;
}

export interface CreateOrderResponse {
  ok: true;
  orderNo: string;
  queryToken: string;
  skuId: string;
  skuTitle: string;
  skuName: string;
  bizType: PaymentBizType;
  quantity: number;
  unitPrice: string;
  amount: string;
  status: PaymentOrderStatus;
  mode: PaymentMode;
  payMethod: string;
  payRedirectUrl: string;
  payFormHtml?: string;
  returnUrl: string;
  expiresAt: string;
  isStorePro: boolean;
}

export interface OrderStatusResponse {
  ok: true;
  orderNo: string;
  status: PaymentOrderStatus;
  skuId: string;
  skuName: string;
  skuTitle: string;
  bizType: PaymentBizType;
  quantity: number;
  amount: string;
  mode: PaymentMode;
  isStorePro: boolean;
  expiresAt: string;
  paidAt?: string;
  activationCode?: string;
  instructions?: string;
  message?: string;
  refundedAmount?: string;
  closedAt?: string;
}

export type OrderStatusResult =
  | { ok: true; data: OrderStatusResponse }
  | { ok: false; code: string; error: string; httpStatus: number };

export interface CreateOrderOptions {
  signal?: AbortSignal;
}

const MAX_STORED_ORDERS = 50;

export function isPaymentAbortError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      ((err as { name?: unknown }).name === 'AbortError' ||
        (err as { code?: unknown }).code === 'ABORT_ERR')
  );
}

function createAbortError(): Error {
  const err = new Error('请求已取消');
  err.name = 'AbortError';
  return err;
}

function parseMoneyAmount(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  const num = Number(text);
  return Number.isFinite(num) ? num : null;
}

/**
 * 仅当订单已退款且退款金额覆盖实付金额（或服务端未回传退款金额，后端仅在全额退款时将状态置为 REFUNDED）时视为全额退款。
 */
export function isFullRefundOrder(
  order: Pick<StoredPayOrder, 'status' | 'amount' | 'refundedAmount'>
): boolean {
  if (order.status !== 'REFUNDED') return false;
  const amount = parseMoneyAmount(order.amount);
  const refunded = parseMoneyAmount(order.refundedAmount);
  if (amount === null || refunded === null) return true;
  return refunded + 0.005 >= amount;
}

function sanitizeStoredOrderDelivery(order: StoredPayOrder): StoredPayOrder {
  if (order.status === 'PAID') return order;
  if (order.activationCode === undefined && order.instructions === undefined) return order;
  const next: StoredPayOrder = { ...order };
  delete next.activationCode;
  delete next.instructions;
  return next;
}

export function isLocalDebugHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = (window.location.hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

function sanitizeApiBase(raw: string): string {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
    if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLocal)) {
      return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
    }
  } catch {
    return '';
  }
  return '';
}

/**
 * 解析当前生效的统一支付接口地址：
 * - 线上环境仅采用构建配置 PAYMENT_API_BASE，绝不信任 URL 或本地存储覆盖；
 * - 仅在 localhost / 127.0.0.1 本地联调时，允许通过 ?payApi=... 或 localStorage 覆写以便端到端测试。
 */
export function resolvePaymentApiBase(defaultBase: string = PAYMENT_API_BASE): string {
  const configured = sanitizeApiBase(defaultBase);
  if (typeof window !== 'undefined' && isLocalDebugHost()) {
    try {
      const params = new URLSearchParams(window.location.search);
      const paramValue = (params.get('payApi') || params.get('paymentApi') || '').trim();
      if (paramValue) {
        if (paramValue === 'clear' || paramValue === 'off' || paramValue === 'none') {
          window.localStorage.removeItem(PAYMENT_API_OVERRIDE_STORAGE_KEY);
          return configured;
        }
        const cleaned = sanitizeApiBase(paramValue);
        if (cleaned) {
          window.localStorage.setItem(PAYMENT_API_OVERRIDE_STORAGE_KEY, cleaned);
          return cleaned;
        }
      }
      const saved = sanitizeApiBase(
        window.localStorage.getItem(PAYMENT_API_OVERRIDE_STORAGE_KEY) || ''
      );
      if (saved) return saved;
    } catch {
      // 忽略本地存储异常
    }
  }
  return configured;
}

/**
 * 构造绝对同步回跳地址（严格指向当前站点的 /pay/result/，适配子路径）
 */
export function buildPayResultReturnUrl(payResultPath: string): string {
  const normalized = payResultPath.endsWith('/') ? payResultPath : `${payResultPath}/`;
  if (typeof window === 'undefined') return normalized;
  return new URL(normalized, window.location.origin).toString();
}

function safeParseOrders(raw: string | null): StoredPayOrder[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is StoredPayOrder =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as StoredPayOrder).orderNo === 'string'
    );
  } catch {
    return [];
  }
}

export function readPayOrders(): StoredPayOrder[] {
  if (typeof window === 'undefined') return [];
  const merged = new Map<string, StoredPayOrder>();
  try {
    const fromSession = safeParseOrders(
      window.sessionStorage.getItem(PAYMENT_ORDERS_STORAGE_KEY)
    );
    for (const item of fromSession) {
      merged.set(item.orderNo, item);
    }
  } catch {
    // ignore
  }
  try {
    const fromLocal = safeParseOrders(
      window.localStorage.getItem(PAYMENT_ORDERS_STORAGE_KEY)
    );
    for (const item of fromLocal) {
      const existing = merged.get(item.orderNo);
      if (!existing) {
        merged.set(item.orderNo, item);
      } else {
        const existingTs = Date.parse(existing.updatedAt || existing.createdAt || '') || 0;
        const incomingTs = Date.parse(item.updatedAt || item.createdAt || '') || 0;
        if (incomingTs >= existingTs) {
          merged.set(item.orderNo, { ...existing, ...item });
        }
      }
    }
  } catch {
    // ignore
  }
  return Array.from(merged.values())
    .map(sanitizeStoredOrderDelivery)
    .sort((a, b) => {
      const ta = Date.parse(a.createdAt || '') || 0;
      const tb = Date.parse(b.createdAt || '') || 0;
      return tb - ta;
    });
}

function persistOrders(list: StoredPayOrder[]): void {
  const trimmed = list.slice(0, MAX_STORED_ORDERS);
  const serialized = JSON.stringify(trimmed);
  try {
    window.localStorage.setItem(PAYMENT_ORDERS_STORAGE_KEY, serialized);
  } catch {
    // ignore
  }
  try {
    window.sessionStorage.setItem(PAYMENT_ORDERS_STORAGE_KEY, serialized);
  } catch {
    // ignore
  }
}

export function upsertPayOrder(
  patch: Partial<StoredPayOrder> & { orderNo: string }
): StoredPayOrder[] {
  const list = readPayOrders();
  const idx = list.findIndex((item) => item.orderNo === patch.orderNo);
  const nowIso = new Date().toISOString();
  if (idx >= 0) {
    const prev = list[idx];
    const next = sanitizeStoredOrderDelivery({
      ...prev,
      ...patch,
      queryToken: patch.queryToken || prev.queryToken,
      createdAt: prev.createdAt || patch.createdAt || nowIso,
      updatedAt: nowIso,
    });
    list.splice(idx, 1);
    list.unshift(next);
  } else {
    const created = sanitizeStoredOrderDelivery({
      orderNo: patch.orderNo,
      queryToken: patch.queryToken || '',
      skuId: patch.skuId || '',
      skuTitle: patch.skuTitle || '订单商品',
      bizType: patch.bizType || 'membership',
      quantity: patch.quantity || 1,
      amount: patch.amount || '0.00',
      status: patch.status || 'PENDING',
      mode: patch.mode || 'demo',
      isStorePro: patch.isStorePro,
      contact: patch.contact,
      payRedirectUrl: patch.payRedirectUrl,
      returnUrl: patch.returnUrl,
      expiresAt: patch.expiresAt,
      paidAt: patch.paidAt,
      activationCode: patch.activationCode,
      instructions: patch.instructions,
      refundedAmount: patch.refundedAmount,
      closedAt: patch.closedAt,
      createdAt: patch.createdAt || nowIso,
      updatedAt: nowIso,
    });
    list.unshift(created);
  }
  persistOrders(list);
  return list;
}

export function findPayOrder(orderNo: string): StoredPayOrder | null {
  const clean = String(orderNo || '').trim();
  if (!clean) return null;
  const list = readPayOrders();
  return list.find((item) => item.orderNo === clean) || null;
}

export function clearPayOrders(): void {
  try {
    window.localStorage.removeItem(PAYMENT_ORDERS_STORAGE_KEY);
  } catch {
    // ignore
  }
  try {
    window.sessionStorage.removeItem(PAYMENT_ORDERS_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function clearStorePayOrders(): void {
  const remaining = readPayOrders().filter((item) => item.bizType !== 'store');
  if (remaining.length === 0) {
    clearPayOrders();
    return;
  }
  persistOrders(remaining);
}

function removeStoreOrderCopy(orderNo: string): void {
  const clean = String(orderNo || '').trim();
  if (!clean) return;
  const stripOrder = (raw: string | null): string | null => {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return null;
      const kept = parsed.filter(
        (item) =>
          !(
            item &&
            typeof item === 'object' &&
            String((item as { orderId?: unknown }).orderId || '').trim() === clean
          )
      );
      if (kept.length === parsed.length) return null;
      return JSON.stringify(kept.slice(0, 50));
    } catch {
      return null;
    }
  };
  try {
    const next = stripOrder(window.localStorage.getItem(STORE_CONFIG.ordersStorageKey));
    if (next !== null) window.localStorage.setItem(STORE_CONFIG.ordersStorageKey, next);
  } catch {
    // ignore
  }
  for (const legacyKey of STORE_CONFIG.legacyOrdersStorageKeys) {
    try {
      const next = stripOrder(window.localStorage.getItem(legacyKey));
      if (next !== null) window.localStorage.setItem(legacyKey, next);
    } catch {
      // ignore
    }
  }
}

function revokeStoreProMembershipForOrder(orderNo: string): void {
  const clean = String(orderNo || '').trim();
  if (!clean) return;
  try {
    const raw = window.localStorage.getItem(STORE_CONFIG.memberStorageKey);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { orderNo?: unknown };
    if (
      parsed &&
      typeof parsed === 'object' &&
      String(parsed.orderNo || '').trim() === clean
    ) {
      window.localStorage.removeItem(STORE_CONFIG.memberStorageKey);
    }
  } catch {
    // ignore malformed membership cache
  }
}

/**
 * 若商店订单已由服务端确认发码，同步写入/更新商店本地记录，方便在 /store/ 直接回看；
 * 查单确认全额退款后，同步清理同单商店副本，并仅撤销归属该退款单的商店 Pro 本机会员状态。
 */
export function syncPaidStoreOrder(order: StoredPayOrder): void {
  if (typeof window === 'undefined') return;
  if (order.bizType !== 'store') return;
  if (order.status === 'REFUNDED') {
    if (isFullRefundOrder(order)) {
      removeStoreOrderCopy(order.orderNo);
      revokeStoreProMembershipForOrder(order.orderNo);
    }
    return;
  }
  if (order.status !== 'PAID' || order.mode !== 'production' || !order.activationCode) {
    return;
  }
  try {
    const raw = window.localStorage.getItem(STORE_CONFIG.ordersStorageKey);
    const parsed = raw ? JSON.parse(raw) : [];
    const list: Array<Record<string, unknown>> = Array.isArray(parsed)
      ? (parsed.filter(
          (item) => item && typeof item === 'object'
        ) as Array<Record<string, unknown>>)
      : [];
    const idx = list.findIndex(
      (item) => String(item.orderId || '').trim() === order.orderNo
    );
    const existingCreatedAt =
      idx >= 0 && typeof list[idx].createdAt === 'number' ? list[idx].createdAt : undefined;
    const copy: Record<string, unknown> = {
      orderId: order.orderNo,
      productId: order.skuId,
      productName: order.skuTitle,
      amount: order.amount,
      includedPro: false,
      code: order.activationCode,
      contact: order.contact || '',
      source: 'backend_verified',
      mode: order.mode,
      createdAt:
        existingCreatedAt ?? (Date.parse(order.paidAt || order.createdAt) || Date.now()),
    };
    if (idx >= 0) {
      list[idx] = { ...list[idx], ...copy };
    } else {
      list.unshift(copy);
    }
    window.localStorage.setItem(
      STORE_CONFIG.ordersStorageKey,
      JSON.stringify(list.slice(0, 50))
    );
  } catch {
    // ignore
  }
}

/**
 * 在商店启动时核对本机支付历史里已核实的全额退款单：清理同单商店副本，并仅撤销归属该退款单的会员状态。
 * 不触碰其他有效会员，也不因单纯清空记录而撤销会员。
 */
export function reconcileStoreOrdersFromPayOrders(): void {
  if (typeof window === 'undefined') return;
  for (const order of readPayOrders()) {
    if (order.bizType !== 'store' || !isFullRefundOrder(order)) continue;
    removeStoreOrderCopy(order.orderNo);
    revokeStoreProMembershipForOrder(order.orderNo);
  }
}

/**
 * 统一创建订单（仅提交商品 ID、数量、联系方式、会员标记、业务线与回跳地址，绝不提交金额）
 */
export async function createPaymentOrder(
  apiBase: string,
  payload: CreateOrderRequest,
  options?: CreateOrderOptions
): Promise<CreateOrderResponse> {
  if (isQuoteOnly(payload.skuId)) throw new Error('礼品卡请先联系客服确认面额与报价。');
  const base = sanitizeApiBase(apiBase);
  if (!base) {
    throw new Error('在线收银通道维护中，请添加客服微信 zhangfacai_ecom 并备注口令人工核验开通');
  }
  const body: Record<string, unknown> = {
    skuId: payload.skuId,
    bizType: payload.bizType,
    returnUrl: payload.returnUrl,
  };
  if (typeof payload.quantity === 'number' && Number.isInteger(payload.quantity)) {
    body.quantity = payload.quantity;
  }
  if (typeof payload.contact === 'string' && payload.contact.trim()) {
    body.contact = payload.contact.trim().slice(0, 128);
  }
  if (typeof payload.isStorePro === 'boolean') {
    body.isStorePro = payload.isStorePro;
  }
  if (typeof payload.memberProof === 'string' && payload.memberProof.trim()) {
    body.memberProof = payload.memberProof.trim().slice(0, 256);
  }

  if (options?.signal?.aborted) throw createAbortError();

  let res: Response;
  try {
    res = await fetch(`${base}/api/orders/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: options?.signal,
    });
  } catch (err) {
    if (options?.signal?.aborted || isPaymentAbortError(err)) throw createAbortError();
    throw new Error('暂时无法连接收银台服务，请检查网络后重试');
  }

  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch (err) {
    if (options?.signal?.aborted || isPaymentAbortError(err)) throw createAbortError();
    throw new Error(`收银台服务返回异常（状态码 ${res.status}）`);
  }
  if (options?.signal?.aborted) throw createAbortError();

  if (!res.ok || !data?.ok) {
    const message =
      typeof data?.error === 'string' && data.error
        ? data.error
        : `创建订单失败（状态码 ${res.status}）`;
    throw new Error(message);
  }

  return data as unknown as CreateOrderResponse;
}

/**
 * 权威订单状态查询（服务端主动向支付宝核对并幂等发卡）
 */
export async function queryPaymentOrderStatus(
  apiBase: string,
  orderNo: string,
  token: string
): Promise<OrderStatusResult> {
  const base = sanitizeApiBase(apiBase);
  if (!base) {
    return {
      ok: false,
      code: 'API_NOT_CONFIGURED',
      error: '在线查单通道维护中，请保留订单编号联系客服微信 zhangfacai_ecom 人工核对',
      httpStatus: 0,
    };
  }
  const url = `${base}/api/orders/status?orderNo=${encodeURIComponent(orderNo)}&token=${encodeURIComponent(token)}`;
  let res: Response;
  try {
    res = await fetch(url, { cache: 'no-store' });
  } catch {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      error: '暂时无法连接订单核验服务，请稍后重试',
      httpStatus: 0,
    };
  }

  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    return {
      ok: false,
      code: 'INVALID_RESPONSE',
      error: `订单核验返回异常（状态码 ${res.status}）`,
      httpStatus: res.status,
    };
  }

  if (!res.ok || !data?.ok) {
    return {
      ok: false,
      code: typeof data?.code === 'string' ? data.code : 'QUERY_FAILED',
      error:
        typeof data?.error === 'string' && data.error
          ? data.error
          : `查询订单失败（状态码 ${res.status}）`,
      httpStatus: res.status,
    };
  }

  if (data.orderNo !== orderNo || !['PENDING', 'PAID', 'PAID_WAIT_RESTOCK', 'EXPIRED', 'CLOSED', 'REFUNDED'].includes(String(data.status))) {
    return { ok: false, code: 'INVALID_RESPONSE', error: '暂时无法核对该订单，请稍后重试。', httpStatus: res.status };
  }
  return { ok: true, data: data as unknown as OrderStatusResponse };
}

export function isProductionPayMode(mode?: string): boolean {
  return mode === 'production';
}

export function formatPayModeLabel(mode?: string): string {
  if (isProductionPayMode(mode)) return '支付宝官方核验';
  return '测试订单';
}

export function formatOrderStatusLabel(status?: string, mode?: string): string {
  const isNonProd = !isProductionPayMode(mode);
  switch (status) {
    case 'PAID':
      return isNonProd ? '测试订单 · 未实际扣款' : '支付成功 · 已发卡密';
    case 'PAID_WAIT_RESTOCK':
      return isNonProd ? '测试订单待补发（未实际扣款）' : '实付已确认 · 补货排队';
    case 'PENDING':
      return isNonProd ? '测试订单待确认，未实际扣款' : '待支付 / 核对中';
    case 'EXPIRED':
      return isNonProd ? '测试订单已过期，未实际扣款' : '已超时过期';
    case 'CLOSED':
      return isNonProd ? '测试订单已关闭，未实际扣款' : '已关闭';
    case 'REFUNDED':
      return isNonProd ? '测试退款记录，无实际资金变动' : '已退款';
    default:
      return isNonProd ? '测试订单待查询' : '待查询';
  }
}

export function formatDateTimeCN(iso?: string): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  } catch {
    return iso;
  }
}
