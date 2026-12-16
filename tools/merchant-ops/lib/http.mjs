/**
 * 商店/管理接口 HTTP 客户端
 * - 只读环境变量 PUBLIC_STORE_API_BASE（商店专用），绝不读取 PUBLIC_PAYMENT_API_BASE（主站专用）
 * - 管理员令牌只从 STORE_ADMIN_TOKEN / ALIPAY_ADMIN_TOKEN 读取，不落盘、不打印
 * - 新接口统一 POST JSON，无外层包装；非 2xx 响应带 error 字段
 */

export class ApiError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = options.status ?? 0;
    this.code = options.code ?? 'API_ERROR';
    this.body = options.body ?? null;
    this.retryable = Boolean(options.retryable);
  }
}

export function resolveBaseUrl(explicit, env = process.env) {
  const raw = String(explicit || env.PUBLIC_STORE_API_BASE || '').trim();
  if (!raw) {
    const hint = env.PUBLIC_PAYMENT_API_BASE
      ? '（检测到 PUBLIC_PAYMENT_API_BASE 是主站支付专用变量，本工具不会使用它）'
      : '';
    throw new ApiError(
      `缺少商店接口地址：请设置 PUBLIC_STORE_API_BASE 或传入 --base-url${hint}`,
      { code: 'MISSING_BASE_URL', retryable: false }
    );
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ApiError(`PUBLIC_STORE_API_BASE 不是合法 URL：${raw}`, { code: 'INVALID_BASE_URL' });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ApiError(`PUBLIC_STORE_API_BASE 仅支持 http/https：${raw}`, { code: 'INVALID_BASE_URL' });
  }
  return raw.replace(/\/+$/, '');
}

export function resolveAdminToken(explicit, env = process.env) {
  const token = String(explicit || env.STORE_ADMIN_TOKEN || env.ALIPAY_ADMIN_TOKEN || '').trim();
  if (!token) {
    throw new ApiError(
      '缺少管理员令牌：请设置环境变量 STORE_ADMIN_TOKEN（或 ALIPAY_ADMIN_TOKEN），本工具不接受命令行明文令牌',
      { code: 'MISSING_ADMIN_TOKEN', retryable: false }
    );
  }
  return token;
}

function extractError(body, fallback) {
  if (body && typeof body === 'object') {
    const err = body.error;
    if (typeof err === 'string' && err.trim()) return { code: err.trim(), message: err.trim() };
    if (err && typeof err === 'object') {
      const code = String(err.code || err.type || 'API_ERROR').trim();
      const message = String(err.message || err.msg || err.detail || code).trim();
      return { code, message };
    }
    if (body.message) return { code: String(body.code || 'API_ERROR'), message: String(body.message) };
  }
  return { code: 'API_ERROR', message: fallback };
}

export function createClient(options = {}) {
  const env = options.env || process.env;
  const baseUrl = resolveBaseUrl(options.baseUrl, env);
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 20000;

  async function request(method, pathname, { body, admin = false, query } = {}) {
    let url = `${baseUrl}${pathname}`;
    if (query && typeof query === 'object') {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
      }
      const qs = params.toString();
      if (qs) url += `?${qs}`;
    }
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (admin) headers.Authorization = `Bearer ${resolveAdminToken(options.adminToken, env)}`;

    let response;
    try {
      response = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const reason = error?.name === 'TimeoutError' ? `请求超时（${timeoutMs}ms）` : error?.message || '网络错误';
      throw new ApiError(`${method} ${pathname} 请求失败：${reason}`, {
        status: 0,
        code: error?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK_ERROR',
        retryable: true,
      });
    }

    const text = await response.text();
    let parsed = null;
    if (text.trim()) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    if (!response.ok) {
      const { code, message } = extractError(parsed, text.slice(0, 200) || response.statusText || '请求失败');
      throw new ApiError(`${method} ${pathname} 返回 HTTP ${response.status}（${code}）：${message}`, {
        status: response.status,
        code,
        body: parsed,
        // 4xx 为明确拒绝；5xx / 429 可能可重试
        retryable: response.status >= 500 || response.status === 429,
      });
    }
    if (parsed === null) {
      throw new ApiError(`${method} ${pathname} 返回了非 JSON 响应`, {
        status: response.status,
        code: 'INVALID_RESPONSE',
        body: text.slice(0, 300),
      });
    }
    return parsed;
  }

  return {
    baseUrl,
    adminPost(pathname, body) {
      return request('POST', pathname, { body, admin: true });
    },
    adminGet(pathname, query) {
      return request('GET', pathname, { admin: true, query });
    },
    storePost(pathname, body) {
      return request('POST', pathname, { body, admin: false });
    },
    rawRequest(method, pathname, opts = {}) {
      return request(method, pathname, opts);
    },
  };
}
