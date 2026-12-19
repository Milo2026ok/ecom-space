import { DEFAULT_WECHAT_ID } from './format';
import { handleLocalMockRequest, isLocalMockEnabled } from './mock-adapter';

const SESSION_TOKEN_KEY = 'store_session_token';
const PENDING_ORDER_KEY = 'store_pending_order';

const ENV_API_BASE = (import.meta.env.PUBLIC_STORE_API_BASE as string | undefined) || '';

let memoryBearerToken = '';
let activeCookieMode: 'cookie' | 'bearer' = 'cookie';

export function sanitizeApiBase(raw: string): string {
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

export function resolveApiBase(): string {
  if (typeof window !== 'undefined') {
    const h = window.location.hostname.toLowerCase();
    if (h === 'localhost' || h === '127.0.0.1' || h === '::1') {
      try {
        const override = new URLSearchParams(window.location.search).get('storeApi');
        if (override) {
          const clean = sanitizeApiBase(override);
          if (clean) return clean;
        }
      } catch {
        /* ignore */
      }
    }
  }
  return sanitizeApiBase(ENV_API_BASE);
}

export function setCookieMode(mode: 'cookie' | 'bearer'): void {
  activeCookieMode = mode;
}

export function getCookieMode(): 'cookie' | 'bearer' {
  return activeCookieMode;
}

export function getBearerToken(): string {
  if (memoryBearerToken) return memoryBearerToken;
  if (typeof window === 'undefined') return '';
  try {
    const val = sessionStorage.getItem(SESSION_TOKEN_KEY) || '';
    memoryBearerToken = val;
    return val;
  } catch {
    return '';
  }
}

export function setBearerToken(token: string | null): void {
  memoryBearerToken = token ? token.trim() : '';
  if (typeof window === 'undefined') return;
  try {
    if (memoryBearerToken) sessionStorage.setItem(SESSION_TOKEN_KEY, memoryBearerToken);
    else sessionStorage.removeItem(SESSION_TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

export interface PendingOrderRef {
  id: string;
  token: string;
  createdAt: number;
}

export function savePendingOrder(id: string, token: string): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: PendingOrderRef = { id, token, createdAt: Date.now() };
    sessionStorage.setItem(PENDING_ORDER_KEY, JSON.stringify(payload));
  } catch {
    /* ignore */
  }
}

export function readPendingOrder(): PendingOrderRef | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(PENDING_ORDER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingOrderRef>;
    if (typeof parsed.id === 'string' && parsed.id) {
      return {
        id: parsed.id,
        token: typeof parsed.token === 'string' ? parsed.token : '',
        createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : Date.now(),
      };
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function clearPendingOrder(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(PENDING_ORDER_KEY);
  } catch {
    /* ignore */
  }
}

export class StoreApiError extends Error {
  code: string;
  status: number;
  retryAfterSeconds: number;
  details?: Record<string, unknown>;

  constructor(
    message: string,
    code: string,
    status: number,
    retryAfterSeconds = 0,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'StoreApiError';
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
    this.details = details;
  }
}

export function mapErrorMessage(code: string, fallback: string, status: number): string {
  const map: Record<string, string> = {
    INVALID_EMAIL: '请输入格式正确的邮箱地址',
    WEAK_PASSWORD: '密码需 8–64 位，且同时包含字母与数字',
    INVALID_CREDENTIALS: '邮箱或密码错误，请核对后重试',
    SESSION_EXPIRED: '登录状态已失效，请重新登录',
    QUERY_PASSWORD_MISMATCH: '查单密码不正确，请核对后重试',
    MEMBER_ONLY_SKU: '该商品为商店会员专享，请先开通会员并登录后购买',
    ACCOUNT_DISABLED: '当前账号状态异常，请联系客服核实',
    GUEST_CHECKOUT_DISABLED: '当前仅支持登录账号下单，请先登录',
    ACCOUNT_ORDERS_NOT_FOUND: '未找到匹配的订单记录，请核对邮箱/QQ 号与查单密码',
    CLAIM_NOT_FOUND: '未找到可归集的历史订单，请核对原查单密码或验证码',
    ORDER_NOT_FOUND: '未找到对应订单记录',
    ALREADY_ACTIVE_MEMBER: '您当前已是有效商店会员，无需重复顺手加购年卡',
    EXPECTED_AMOUNT_MISMATCH: '商品价格或优惠已更新，请核对最新报价后再提交',
    COUPON_EXHAUSTED: '该优惠券已被领完或次数已用尽',
    COUPON_INVALID: '优惠券无效或未满足使用门槛',
    CART_ITEM_UNAVAILABLE: '清单中存在暂不可购商品，请移除后再结算',
    ORDER_ALREADY_CLAIMED: '该订单已被其他账号归集，如需协助请联系客服处理',
    EMAIL_ALREADY_REGISTERED: '该邮箱已注册，请直接登录或找回密码',
    TOO_MANY_ATTEMPTS: '操作过于频繁，请稍后再试',
    CONTACT_MISMATCH: '联系邮箱须与当前登录账号保持一致',
    EMAIL_CODE_REQUIRED: '请输入邮箱收到的 6 位验证码',
  };
  if (map[code]) return map[code];
  if (status === 429) return '操作过于频繁，请稍后重试';
  if (status === 401) return '登录已过期或凭证无效，请重新验证';
  if (status === 403) return fallback || '当前账号暂不满足该操作条件';
  return fallback || `请求失败，请稍后重试；如需帮助请联系客服微信 ${DEFAULT_WECHAT_ID}`;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: Record<string, unknown>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export async function requestStoreApi<T = Record<string, unknown>>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const method = options.method || 'GET';

  if (isLocalMockEnabled()) {
    const res = await handleLocalMockRequest(method, path, options.body);
    if (res.status >= 400 || res.body.ok === false) {
      const code = typeof res.body.code === 'string' ? res.body.code : `HTTP_${res.status}`;
      const rawMsg = typeof res.body.error === 'string' ? res.body.error : '';
      const retry = Number(res.body.retryAfterSeconds) || 0;
      throw new StoreApiError(mapErrorMessage(code, rawMsg, res.status), code, res.status, retry, res.body);
    }
    return res.body as T;
  }

  const base = resolveApiBase();
  const url = `${base}${path}`;

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 15000;
  const timer = typeof window !== 'undefined' ? window.setTimeout(() => controller.abort(), timeoutMs) : null;

  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const bearer = getBearerToken();
  if (bearer) {
    headers.Authorization = `Bearer ${bearer}`;
  }

  const isCrossOrigin = Boolean(base && /^https?:\/\//i.test(base) && typeof window !== 'undefined' && !base.startsWith(window.location.origin));

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      credentials: isCrossOrigin && activeCookieMode === 'bearer' ? 'omit' : 'include',
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch (err) {
    if (timer !== null) window.clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener('abort', onExternalAbort);
    const isAbort = err instanceof DOMException && err.name === 'AbortError';
    throw new StoreApiError(
      isAbort
        ? '请求超时，请检查网络后重试'
        : `暂时无法连接商店服务，请稍后重试；急需协助请联系客服微信 ${DEFAULT_WECHAT_ID}`,
      isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
      0,
    );
  } finally {
    if (timer !== null) window.clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener('abort', onExternalAbort);
  }

  let parsed: Record<string, unknown> | null = null;
  try {
    const raw = await response.json();
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      parsed = raw as Record<string, unknown>;
    }
  } catch {
    parsed = null;
  }

  const retryAfter =
    Number(parsed?.retryAfterSeconds) ||
    Number(response.headers.get('Retry-After')) ||
    0;

  if (!response.ok || (parsed && parsed.ok === false)) {
    const code = typeof parsed?.code === 'string' ? parsed.code : `HTTP_${response.status}`;
    const rawMsg = typeof parsed?.error === 'string' ? parsed.error : '';
    throw new StoreApiError(
      mapErrorMessage(code, rawMsg, response.status),
      code,
      response.status,
      retryAfter,
      parsed ?? undefined,
    );
  }

  if (!parsed) {
    throw new StoreApiError('服务返回数据格式异常，请稍后重试', 'INVALID_RESPONSE', response.status);
  }
  return parsed as T;
}

export function resolveMediaUrl(imageUrl: string | null | undefined): string {
  const clean = String(imageUrl || '').trim();
  if (!clean) return '';
  if (/^\/api\/store\/media\/[A-Za-z0-9_-]{8,64}$/.test(clean)) {
    const base = resolveApiBase();
    return base ? `${base}${clean}` : clean;
  }
  if (/^https:\/\//i.test(clean)) {
    try {
      const u = new URL(clean);
      if (u.protocol === 'https:' && u.hostname) return u.toString();
    } catch {
      return '';
    }
  }
  return '';
}
