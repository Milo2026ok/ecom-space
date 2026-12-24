/**
 * 电商策库 · 支付宝 AI 付（Vibe Pay）统一收款与自动发卡密 Worker
 * ---------------------------------------------------------------------------
 * 运行环境：Cloudflare Workers + KV（Web Crypto API，零 Node 原生依赖）
 *
 * 接口一览：
 *   GET  /api/health                       运行模式 / 可用 SKU 数 / CORS 配置状态（无密钥）
 *   POST /api/orders/create                创建订单（服务端定价 + alipay.trade.page.pay）
 *   GET  /api/orders/pay                   凭 orderNo + token 打开收银台（标准 POST 自动提交表单 / demo 演示确认页）
 *   POST /api/orders/demo-confirm          仅 demo 模式：模拟支付成功（生产/沙箱返回 403）
 *   POST /api/orders/mock-pay              旧版兼容别名（仅 demo 模式，否则 404 MOCK_DISABLED）
 *   GET  /api/orders/status                凭 orderNo + token 查状态；PENDING 时主动 alipay.trade.query 兜底
 *   POST /api/alipay/notify                支付宝异步通知（RSA2 验签 + 金额核对 + 幂等发卡）
 *   POST /api/admin/orders/refund          管理员：alipay.trade.refund 退款
 *   GET  /api/admin/orders/refund-query    管理员：alipay.trade.fastpay.refund.query 退款查询
 *   POST /api/admin/orders/close           管理员：alipay.trade.close 关闭未支付订单
 *   POST /api/admin/stock/import           管理员：批量导入卡密到 stock:<skuId>
 *   GET  /api/admin/stock/summary          管理员：各 SKU 剩余卡密 + 待补发订单
 *   POST /api/admin/catalog/sync           管理员：同步脱敏零售价目录到 KV catalog:default
 *   POST /api/admin/orders/fulfill         管理员：补货后重试补发 PAID_WAIT_RESTOCK 订单
 *
 * 安全底线：
 *   1. 订单金额只按服务端目录（KV 覆盖 + 内置默认）计算，绝不信任前端传入价格；
 *   2. 异步通知必须 RSA2 验签通过，并核对 app_id / out_trade_no / total_amount / trade_status，
 *      校验失败返回 HTTP 400 + 纯文本 failure；
 *   3. 主动查单响应必须通过支付宝公钥验签 + 金额/单号核对，才触发同一幂等发卡逻辑；
 *   4. 发卡幂等：重复通知 / 重复查单 / 并发回调不会重复扣减库存；
 *   5. 管理接口必须携带 Authorization: Bearer <ADMIN_TOKEN>；
 *   6. CORS 仅回显白名单 Origin；returnUrl 必须通过 Origin 白名单校验（防开放重定向）；
 *   7. demo 演示模式与真实支付（sandbox / production）严格隔离。
 */

import type {
  BizType,
  CatalogItem,
  Env,
  KVNamespace,
  OrderRecord,
  OrderRecordItem,
  OrderStatus,
  PaymentMode,
  RefundRecord,
  RefundStatus,
} from './types.ts';
import {
  CATALOG_KEY,
  DEFAULT_CATALOG,
  formatCents,
  getEffectiveCatalog,
  mergeCatalogForStorage,
  parseAmountToCents,
  resolveOrderInstructions,
  resolveUnitPriceCents,
  sanitizeText,
} from './catalog.ts';
import {
  buildAutoSubmitFormHtml,
  buildCloseParams,
  buildPagePayParams,
  buildRefundParams,
  buildRefundQueryParams,
  buildTradeQueryParams,
  escapeHtml,
  getAlipayGatewayUrl,
  parseNotifyForm,
  postAlipayGateway,
  resolveAlipayGatewayUrl,
  verifyAlipayNotify,
  verifyAlipayResponseSign,
} from './alipay.ts';
import { ApiError } from './errors.ts';
import { withKeyLock } from './locks.ts';
import {
  adminFulfillStoreOrder,
  adminUpdateMembershipStatus,
  assertSkuPurchasable,
  checkoutMemberCheck,
  closeManualStoreOrder,
  createManualStoreOrder,
  getStoreHealthInfo,
  getStoreMember,
  isOnlineStoreSkuConfirmed,
  isProductionEnvironment,
  isPublicStoreOnlineFlagOn,
  isStoreDbEnabled,
  listAdminStoreOrders,
  lookupAccountOrders,
  lookupStoreOrder,
  markStoreOrderPaid,
  mirrorStockImportToStoreDb,
  onLegacyStoreOrderClosed,
  onLegacyStoreOrderRefund,
  refundManualStoreOrder,
  registerOnlineStoreOrder,
  requiresOnlineSkuAllowlist,
  resetStoreOrderQueryPin,
  resolveFulfillmentKind,
  resolveStoreMemberIdentityForCheckout,
  retryStoreFulfillmentForLegacy,
  storeOrderExists,
  syncKvOrderFromStore,
} from './store.ts';
import {
  handleAdminNotifyConfigGet,
  handleAdminNotifyConfigUpdate,
  handleAdminNotifyTest,
  scheduleLegacyOrderPaidNotify,
  type WaitUntilLike,
} from './feishu-notify.ts';
import {
  buildOrderAccessCredential,
  buildUserBoundOrderAccess,
  type OrderAccessWrite,
} from './store-access.ts';
import {
  getOptionalStoreSession,
  getStoreCookieMode,
  handleAccountOrderDetail,
  handleAccountOrders,
  handleAccountOverview,
  handleAuthLogin,
  handleAuthLogout,
  handleAuthRegister,
  handleAuthSession,
  handleClaimEmailCode,
  handleClaimOrders,
  handlePasswordChange,
  handlePasswordResetConfirm,
  handlePasswordResetRequest,
  isAccountsEnabled,
  normalizeStoreEmail,
  resolveMembershipForUser,
  type StoreSessionUser,
} from './accounts.ts';
import {
  STORE_PRO_SKU_ID as CART_STORE_PRO_SKU_ID,
  handleCartAdd,
  handleCartClear,
  handleCartDeleteItem,
  handleCartGet,
  handleCartMerge,
  handleCartUpdate,
} from './cart.ts';
import {
  parseQuoteItems,
  quoteStoreCheckout,
  toPublicQuote,
  type QuoteIdentity,
} from './checkout-quote.ts';
import {
  handleAdminTutorialsDelete,
  handleAdminTutorialsList,
  handleAdminTutorialsToggle,
  handleAdminTutorialsUpsert,
  handlePublicTutorialDetail,
  handlePublicTutorials,
} from './tutorials.ts';
import {
  findDynamicProduct,
  handleAdminCouponsList,
  handleAdminCouponsToggle,
  handleAdminCouponsUpsert,
  handleAdminMediaUpload,
  handleAdminProductsDelete,
  handleAdminProductsList,
  handleAdminSpuUpdate,
  handleAdminSettingsGet,
  handleAdminSettingsUpdate,
  handleCouponPreview,
  handlePublicStoreCatalog,
  handlePublicStoreTerms,
  handleStoreMediaRequest,
  getStoreV2Settings,
  normalizeCouponCode,
  parseAccountInfoField,
  releaseCouponRedemption,
  redeemCouponAtomic,
  resolveCouponForOrder,
  resolveDynamicUnitPriceCents,
  resolveStoreProMembershipPriceCents,
} from './catalog-promo.ts';
import {
  buildQuotaSummary,
  computeMemberQuota,
  extractQueryPinInput,
  getMemberQuotaLimits,
  parseExpectedTotalCents,
  parseIncludeMembershipFlag,
  quotaFallbackReasonFromQuota,
  type MemberQuotaSummary,
  type PricingTier,
  type QuotaFallbackReason,
} from './member-quota.ts';
import {
  getMembershipHealthInfo,
  isMembershipDbEnabled,
  isMembershipOrder,
  issueMembershipCodeForOrder,
  redeemMembershipCode,
  revokeMembershipCodeForOrder,
} from './membership.ts';
import { CONSOLE_HTML } from './console-html.ts';
import {
  getClientIp,
  getValidConsolePath,
  handleConsoleMemberships,
  handleConsoleOrderDetail,
  handleConsoleOrders,
  handleConsoleSummary,
  requireAdminWithRateLimit,
  timingSafeEqual,
} from './console.ts';

import { aiApi } from './ai-api.ts';
import { adminProduct } from './ai-commerce.ts';
import { audit, enrichOps, hasOps } from './ai-data.ts';
import { runSourcesMonitorCheck } from './ai-ops.ts';
import { runHeartbeatMonitorCheck } from './heartbeat.ts';
import {
  loadOrderItemsSafe,
  rollupOrderFulfillmentStatus,
} from './order-items.ts';

export { ApiError };

const DEFAULT_ALLOWED_ORIGINS = [
  'https://milo2026ok.github.io',
  'http://localhost:4321',
  'http://127.0.0.1:4321',
];

const DEFAULT_ALLOWED_RETURN_ORIGINS = [
  'https://milo2026ok.github.io',
  'http://localhost:4321',
  'http://127.0.0.1:4321',
];

const DEFAULT_PUBLIC_SITE_URL = 'https://milo2026ok.github.io/ecom-space';

const PAY_METHOD_PAGE_PAY = 'alipay_page_pay';
const DEFAULT_ORDER_TTL_SECONDS = 900; // 15 分钟待支付有效期
const DEFAULT_ORDER_RETENTION_SECONDS = 7 * 24 * 60 * 60; // 已支付订单保留 7 天便于查码
const REFUNDED_ORDER_RETENTION_SECONDS = 30 * 24 * 60 * 60; // 含退款记录的订单保留 30 天
const DEFAULT_RESTOCK_THRESHOLD = 5;
const MAX_QUANTITY = 20;
const MAX_IMPORT_CODES = 10000;
const MAX_CODE_LENGTH = 512;
const VALID_ORDER_NO = /^[A-Za-z0-9_-]{1,64}$/;
const VALID_SKU_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const VALID_OUT_REQUEST_NO = /^[A-Za-z0-9_-]{1,64}$/;

const textEncoder = new TextEncoder();

function isTruthyFlag(value: string | undefined): boolean {
  return String(value ?? '').trim().toLowerCase() === 'true';
}

function trimEnv(value: string | undefined): string {
  return String(value ?? '').trim();
}

function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      headers.set(key, value);
    }
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function textResponse(text: string, status = 200): Response {
  return new Response(text, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

function htmlRedirect(location: string, status = 302): Response {
  return new Response(null, {
    status,
    headers: {
      Location: location,
      'Cache-Control': 'no-store',
    },
  });
}

/** 隐藏管理后台页面安全响应头（Stage 1 契约，勿删减） */
const CONSOLE_SECURITY_HEADERS: Record<string, string> = {
  'Content-Type': 'text/html; charset=utf-8',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Cache-Control': 'no-store, max-age=0',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

/** 普通 404（不泄露隐藏路径 / 非 API 路由是否存在） */
function plainNotFoundResponse(): Response {
  return textResponse('404 Not Found', 404);
}

function consoleHtmlResponse(): Response {
  return new Response(CONSOLE_HTML, { status: 200, headers: CONSOLE_SECURITY_HEADERS });
}

/** 请求来源放行：无 Origin、同源（Origin === 请求 origin）或位于 ALLOWED_ORIGINS 白名单 */
function isOriginAllowed(origin: string | null, requestUrl: URL, env: Env): boolean {
  if (!origin) return true;
  if (origin === requestUrl.origin) return true;
  return getAllowedOrigins(env).includes(origin);
}

/** 严格解析 Origin 白名单：仅接受具体 https Origin（本地 localhost 允许 http），拒绝通配符/路径/用户信息 */
function sanitizeOriginList(raw: string): string[] {
  const out: string[] = [];
  for (const piece of raw.split(',')) {
    const trimmed = piece.trim().replace(/\/+$/, '');
    if (!trimmed || trimmed.includes('*')) continue;
    try {
      const url = new URL(trimmed);
      if (url.username || url.password) continue;
      if (url.search || url.hash) continue;
      if (url.pathname !== '/' && url.pathname !== '') continue;
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalHostname(url.hostname))) continue;
      if (url.origin !== trimmed) continue;
      if (!out.includes(url.origin)) out.push(url.origin);
    } catch {
      continue;
    }
  }
  return out;
}

function getAllowedOrigins(env: Env): string[] {
  const raw = env && typeof env.ALLOWED_ORIGINS === 'string' ? env.ALLOWED_ORIGINS.trim() : '';
  if (raw) return sanitizeOriginList(raw);
  return DEFAULT_ALLOWED_ORIGINS.slice();
}

function getAllowedReturnOrigins(env: Env): string[] {
  const raw = env && typeof env.ALLOWED_RETURN_ORIGINS === 'string' ? env.ALLOWED_RETURN_ORIGINS.trim() : '';
  if (raw) return sanitizeOriginList(raw);
  return DEFAULT_ALLOWED_RETURN_ORIGINS.slice();
}

function applyCors(response: Response, request: Request, env: Env): Response {
  const origin = request.headers.get('Origin');
  const allowed = getAllowedOrigins(env);
  if (origin && allowed.includes(origin)) {
    response.headers.set('Access-Control-Allow-Origin', origin);
    response.headers.set('Access-Control-Allow-Credentials', 'true');
  }
  response.headers.set('Vary', 'Origin');
  response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  response.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-AI-Actor, X-Store-Require-Review');
  response.headers.set('Access-Control-Max-Age', '86400');
  return response;
}

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) {
    return pathname.replace(/\/+$/, '') || '/';
  }
  return pathname;
}

async function readJsonBody(request: Request, maxBytes = 65536): Promise<unknown> {
  const text = await request.text();
  if (text.length > maxBytes) {
    throw new ApiError(413, 'PAYLOAD_TOO_LARGE', '请求体过大');
  }
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, 'INVALID_JSON', '请求体不是合法 JSON');
  }
}

function asObject(value: unknown, message = '请求体必须为 JSON 对象'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ApiError(400, 'INVALID_BODY', message);
  }
  return value as Record<string, unknown>;
}

function safeEqual(a: string, b: string): boolean {
  const left = textEncoder.encode(String(a ?? ''));
  const right = textEncoder.encode(String(b ?? ''));
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function generateOrderNo(now: Date = new Date()): string {
  const beijing = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp =
    `${beijing.getUTCFullYear()}${pad(beijing.getUTCMonth() + 1)}${pad(beijing.getUTCDate())}` +
    `${pad(beijing.getUTCHours())}${pad(beijing.getUTCMinutes())}${pad(beijing.getUTCSeconds())}`;
  return `EC${stamp}${randomHex(4).toUpperCase()}`;
}

function getOrderTtlSeconds(env: Env): number {
  const parsed = Number.parseInt(String(env.ORDER_TTL_SECONDS ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed < 60 || parsed > 86400) {
    return DEFAULT_ORDER_TTL_SECONDS;
  }
  return parsed;
}

function getRestockThreshold(env: Env): number {
  const parsed = Number.parseInt(String(env.RESTOCK_THRESHOLD ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100000) {
    return DEFAULT_RESTOCK_THRESHOLD;
  }
  return parsed;
}

function requireKv(env: Env): KVNamespace {
  if (!env || !env.STORE_KV || typeof env.STORE_KV.get !== 'function') {
    throw new ApiError(500, 'KV_NOT_CONFIGURED', '服务端未绑定 KV 命名空间 STORE_KV');
  }
  return env.STORE_KV;
}

/**
 * 解析运行模式：
 * - 生产环境（ENVIRONMENT=production/prod）：硬锁禁止 demo，PAYMENT_MODE=demo / MOCK_MODE=true 一律忽略；
 *   未配置 ALIPAY_APP_ID / ALIPAY_PRIVATE_KEY 时不再回落 demo，而是返回 production，
 *   由下单流程明确拒绝（PAYMENT_NOT_CONFIGURED），此时仍可仅人工接单；
 * - 非生产环境：PAYMENT_MODE=demo 或旧版 MOCK_MODE=true → demo；
 *   未配置 ALIPAY_APP_ID / ALIPAY_PRIVATE_KEY → 自动进入 demo（不伪装真实支付）；
 * - PAYMENT_MODE=sandbox|production → 显式指定；
 * - ALIPAY_ENV=sandbox|production → 指定网关环境；
 * - 旧版 ALIPAY_SANDBOX=true → sandbox；均未设置时默认 production。
 */
export function getPaymentMode(env: Env): PaymentMode {
  const productionLocked = isProductionEnvironment(env);
  const paymentMode = trimEnv(env.PAYMENT_MODE).toLowerCase();
  if (!productionLocked && (paymentMode === 'demo' || isTruthyFlag(env.MOCK_MODE))) return 'demo';

  const appId = trimEnv(env.ALIPAY_APP_ID);
  const privateKey = trimEnv(env.ALIPAY_PRIVATE_KEY);
  if (!appId || !privateKey) return productionLocked ? 'production' : 'demo';

  if (paymentMode === 'sandbox') return productionLocked ? 'production' : 'sandbox';
  if (paymentMode === 'production' || paymentMode === 'prod') return 'production';

  const alipayEnv = trimEnv(env.ALIPAY_ENV).toLowerCase();
  if (alipayEnv === 'sandbox') return productionLocked ? 'production' : 'sandbox';
  if (alipayEnv === 'production' || alipayEnv === 'prod') return 'production';
  if (isTruthyFlag(env.ALIPAY_SANDBOX)) return productionLocked ? 'production' : 'sandbox';
  return 'production';
}

function resolveGatewayUrl(env: Env, mode: 'sandbox' | 'production'): string {
  return resolveAlipayGatewayUrl(trimEnv(env.ALIPAY_GATEWAY_URL) || undefined, mode);
}

function isLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1' || host === '[::1]';
}

function resolveWorkerBase(env: Env, request: Request): string {
  const configured = trimEnv(env.WORKER_PUBLIC_URL).replace(/\/+$/, '');
  if (configured) return configured;
  return new URL(request.url).origin;
}

/** 解析异步通知地址：显式 ALIPAY_NOTIFY_URL > WORKER_PUBLIC_URL > 非本地请求来源；本地且未配置时返回空串（由主动查单兜底） */
function resolveNotifyUrl(env: Env, request: Request): string {
  const explicit = trimEnv(env.ALIPAY_NOTIFY_URL);
  if (explicit) return explicit;
  const workerBase = trimEnv(env.WORKER_PUBLIC_URL).replace(/\/+$/, '');
  if (workerBase) return `${workerBase}/api/alipay/notify`;
  const url = new URL(request.url);
  if (!isLocalHostname(url.hostname)) return `${url.origin}/api/alipay/notify`;
  return '';
}

function getPublicSiteUrl(env: Env): string {
  const storeSite = trimEnv(env.STORE_PUBLIC_SITE_URL).replace(/\/+$/, '');
  const raw = (storeSite || trimEnv(env.PUBLIC_SITE_URL)).replace(/\/+$/, '');
  if (raw) {
    try {
      const url = new URL(raw);
      if (url.protocol === 'https:' || url.protocol === 'http:') return raw;
    } catch {
      // 非法配置回退默认值
    }
  }
  return DEFAULT_PUBLIC_SITE_URL;
}

function buildDefaultReturnBase(env: Env): string {
  const site = getPublicSiteUrl(env);
  if (/\/pay\/result\/?$/.test(site)) {
    return site.endsWith('/') ? site : `${site}/`;
  }
  return `${site}/pay/result/`;
}

function appendOrderNo(baseUrl: string, orderNo: string): string {
  const url = new URL(baseUrl);
  url.searchParams.set('orderNo', orderNo);
  return url.toString();
}

/**
 * returnUrl 白名单校验（防开放重定向）：
 * - 缺省时使用 `${PUBLIC_SITE_URL}/pay/result/?orderNo=...`；
 * - 显式传入时必须为 https（localhost / 127.0.0.1 允许 http）、无 userinfo，
 *   且 Origin 必须命中 ALLOWED_RETURN_ORIGINS（或默认上线站点 + 本地 4321）。
 */
export function resolveReturnUrl(env: Env, rawReturnUrl: unknown, orderNo: string): string {
  if (rawReturnUrl === undefined || rawReturnUrl === null || rawReturnUrl === '') {
    return appendOrderNo(buildDefaultReturnBase(env), orderNo);
  }
  if (typeof rawReturnUrl !== 'string') {
    throw new ApiError(400, 'INVALID_RETURN_URL', 'returnUrl 必须为字符串');
  }
  const text = rawReturnUrl.trim();
  if (!text || text.length > 512 || /[\u0000-\u001f\u007f]/.test(text)) {
    throw new ApiError(400, 'INVALID_RETURN_URL', 'returnUrl 不合法');
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ApiError(400, 'INVALID_RETURN_URL', 'returnUrl 不合法');
  }
  if (url.username || url.password) {
    throw new ApiError(400, 'INVALID_RETURN_URL', 'returnUrl 不允许包含用户信息');
  }
  const local = isLocalHostname(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new ApiError(400, 'INVALID_RETURN_URL', 'returnUrl 必须使用 https（本地调试除外）');
  }
  const allowed = getAllowedReturnOrigins(env);
  if (!allowed.includes(url.origin)) {
    throw new ApiError(400, 'INVALID_RETURN_URL', 'returnUrl 不在允许的域名白名单内');
  }
  const returnPath = url.pathname || '/';
  const pathAllowed =
    returnPath === '/' ||
    /^\/pay\/result(?:\/|$)/.test(returnPath) ||
    /\/pay\/result\/?$/.test(returnPath);
  if (!pathAllowed) {
    throw new ApiError(400, 'INVALID_RETURN_URL', 'returnUrl 路径仅允许 / 或 /pay/result');
  }
  url.searchParams.set('orderNo', orderNo);
  return url.toString();
}

/* -------------------------------------------------------------------------- */
/* KV 数据访问（withKeyLock 已移至 ./locks.ts 供 index 与 store 共用）           */
/* -------------------------------------------------------------------------- */

function orderKey(orderNo: string): string {
  return `order:${orderNo}`;
}

function stockKey(skuId: string): string {
  return `stock:${skuId}`;
}

function parseStoredStock(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter(Boolean);
      }
    } catch {
      // 兼容按行存储的旧格式
      return raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    }
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }
  return [];
}

async function readStock(kv: KVNamespace, skuId: string): Promise<string[]> {
  const raw = await kv.get(stockKey(skuId));
  return parseStoredStock(raw);
}

async function writeStock(kv: KVNamespace, skuId: string, codes: string[]): Promise<void> {
  await kv.put(stockKey(skuId), JSON.stringify(codes));
}

async function getOrder(kv: KVNamespace, orderNo: string): Promise<OrderRecord | null> {
  if (!VALID_ORDER_NO.test(orderNo)) return null;
  const raw = await kv.get(orderKey(orderNo));
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      return parsed as OrderRecord;
    } catch {
      return null;
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as OrderRecord;
  }
  return null;
}

async function saveOrder(kv: KVNamespace, order: OrderRecord, ttlSeconds?: number): Promise<void> {
  const options = ttlSeconds && ttlSeconds > 0 ? { expirationTtl: ttlSeconds } : undefined;
  await kv.put(orderKey(order.orderNo), JSON.stringify(order), options);
}

async function listAllKeys(kv: KVNamespace, prefix: string): Promise<string[]> {
  const names: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 200; page += 1) {
    const result = await kv.list({ prefix, limit: 1000, cursor });
    const keys = Array.isArray(result?.keys) ? result.keys : [];
    for (const key of keys) {
      if (key && typeof key.name === 'string') names.push(key.name);
    }
    if (!result || result.list_complete || !result.cursor) break;
    cursor = result.cursor;
  }
  return names;
}

/* -------------------------------------------------------------------------- */
/* 管理员鉴权                                                                  */
/* -------------------------------------------------------------------------- */

// 统一鉴权 + IP 失败限流：实现位于 ./console.ts 的 requireAdminWithRateLimit，
// 所有 /api/admin/* 路由必须 await 调用，禁止在本文件另写绕过版本。

/* -------------------------------------------------------------------------- */
/* 订单履约（幂等扣库存 + 发卡）                                                */
/* -------------------------------------------------------------------------- */

async function fulfillOrder(
  env: Env,
  orderNo: string,
  payment: { tradeNo?: string; paidAmountCents?: number; source?: string },
  ctx?: WaitUntilLike
): Promise<OrderRecord> {
  const kv = requireKv(env);
  return withKeyLock(`order:${orderNo}`, async () => {
    const order = await getOrder(kv, orderNo);
    if (!order) {
      throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
    }

    // 商店订单（D1 已绑定且已登记）：支付确认/发码/凭证全部以 D1 为准，
    // 完成后镜像回 KV 订单视图，供旧查单接口 /api/orders/status 读取。
    if (order.bizType === 'store' && isStoreDbEnabled(env) && (await storeOrderExists(env, orderNo))) {
      if (order.status === 'CLOSED' || order.status === 'REFUNDED') {
        throw new ApiError(409, 'ORDER_CLOSED', '订单已关闭或已退款，不能再次履约');
      }
      // 幂等：已支付（含待补发）时补做可能的 D1 对账并同步 KV 视图，绝不重复扣库存
      const row = await markStoreOrderPaid(
        env,
        orderNo,
        {
          tradeNo: payment.tradeNo,
          paidAmountCents: payment.paidAmountCents ?? order.amountCents,
          source: payment.source || 'payment',
        },
        ctx
      );
      if (row) {
        await syncKvOrderFromStore(env, orderNo);
        const fresh = await getOrder(kv, orderNo);
        if (fresh) return fresh;
        if (order.status === 'PAID' || order.status === 'PAID_WAIT_RESTOCK') return order;
      }
    }

    // 幂等：已支付（含待补发）直接返回，绝不再扣减库存
    if (order.status === 'PAID' || order.status === 'PAID_WAIT_RESTOCK') {
      return order;
    }
    if (order.status === 'CLOSED' || order.status === 'REFUNDED') {
      throw new ApiError(409, 'ORDER_CLOSED', '订单已关闭或已退款，不能再次履约');
    }

    return withKeyLock(`stock:${order.skuId}`, async () => {
      const stock = await readStock(kv, order.skuId);
      const paidAt = new Date().toISOString();
      const updated: OrderRecord = {
        ...order,
        status: 'PAID_WAIT_RESTOCK',
        paidAt,
        tradeNo: payment.tradeNo ?? order.tradeNo,
        paidAmountCents: payment.paidAmountCents ?? order.amountCents,
      };
      // 主站会员订单（D1 已绑定）：优先消费人工预导入 KV 库存并登记 D1；
      // 库存为空时由 CSPRNG 自动签发唯一卡密，绝不停留在 PAID_WAIT_RESTOCK。
      // 按 order_id 幂等：重复通知 / 并发查单只返回同一张卡密。
      if (isMembershipOrder(order) && isMembershipDbEnabled(env)) {
        const preferredRaw = stock.length > 0 ? stock[0] : '';
        const row = await issueMembershipCodeForOrder(env, {
          orderId: order.orderNo,
          skuId: order.skuId,
          issuedAt: paidAt,
          preferredCode: preferredRaw || undefined,
          source: preferredRaw ? 'kv_stock' : 'auto',
        });
        // 占用的库存槽位（含演示码/非法码/已被占用的碰撞码）一律移除，避免后续订单反复碰撞；
        // 例外：D1 已有 kv_stock 记录且与当前队首不一致（库存后来被人工调整），此时不动库存。
        const preferredUpper = preferredRaw.trim().toUpperCase();
        const shouldConsumePreferred =
          Boolean(preferredRaw) && (row.source !== 'kv_stock' || row.code === preferredUpper);
        if (shouldConsumePreferred) {
          await writeStock(kv, order.skuId, stock.slice(1));
        }
        updated.status = 'PAID';
        updated.activationCode = row.code;
      } else if (stock.length >= order.quantity) {
        const issued = stock.slice(0, order.quantity);
        const remaining = stock.slice(order.quantity);
        await writeStock(kv, order.skuId, remaining);
        updated.status = 'PAID';
        updated.activationCode = issued.join('\n');
      }
      await saveOrder(kv, updated, DEFAULT_ORDER_RETENTION_SECONDS);
      // 旧版 KV 订单支付确认成功后同样推送飞书（非阻塞；dedup_key = paid:<orderNo>）
      if (updated.status === 'PAID' || updated.status === 'PAID_WAIT_RESTOCK') {
        scheduleLegacyOrderPaidNotify(env, ctx, {
          orderId: orderNo,
          skuId: order.skuId,
          skuName: order.skuName,
          quantity: order.quantity,
          paidCents: updated.paidAmountCents ?? order.amountCents,
          priceLabel: order.isStorePro ? '会员价' : '非会员价',
          contact: order.contact || '',
          accountInfo: '',
          fulfillmentLabel:
            updated.status === 'PAID_WAIT_RESTOCK'
              ? '缺货待补'
              : updated.activationCode
                ? '已自动发卡'
                : '待履约',
          timeIso: paidAt,
        });
      }
      return updated;
    });
  });
}

interface PublicOrderView {
  ok: true;
  orderNo: string;
  status: OrderStatus | 'EXPIRED';
  skuId: string;
  skuName: string;
  skuTitle: string;
  bizType: BizType;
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
  items?: OrderRecordItem[];
  totalCents?: number;
  itemCount?: number;
  fulfillmentStatus?: string;
}

function buildPublicOrderView(order: OrderRecord, nowMs: number = Date.now()): PublicOrderView {
  const skuTitle = order.skuTitle || order.skuName;
  const bizType: BizType = order.bizType || (order.skuId.startsWith('pro-') ? 'membership' : 'store');
  // 存量旧单可能保存了旧版目录说明，按订单已保存权益与商品售后口径统一回显
  const instructions = resolveOrderInstructions({
    skuId: order.skuId,
    bizType,
    isStorePro: order.isStorePro,
    instructions: order.instructions || '',
  });
  const baseItems: OrderRecordItem[] =
    order.items && order.items.length > 0
      ? order.items.map((item, index) => ({
          ...item,
          lineNo: item.lineNo ?? index + 1,
          name: item.name || item.skuName || item.skuId,
          skuName: item.skuName || item.name || item.skuId,
        }))
      : [
          {
            lineNo: 1,
            skuId: order.skuId,
            spuId: order.skuId,
            name: order.skuName,
            skuName: order.skuName,
            specLabel: '',
            quantity: order.quantity,
            unitPriceCents: order.unitPriceCents,
            originalUnitPriceCents: order.unitPriceCents,
            memberPriced: order.isStorePro === true,
            lineSubtotalCents: order.unitPriceCents * order.quantity,
            lineDiscountCents: 0,
            lineAmountCents: order.amountCents,
            fulfillmentKind: resolveFulfillmentKind(order.skuId),
            ...(order.status === 'PAID' && order.activationCode
              ? { deliveryCode: order.activationCode }
              : {}),
          },
        ];
  const baseFulfillmentStatus =
    order.status === 'PENDING'
      ? 'UNFULFILLED'
      : order.status === 'PAID'
        ? 'COMPLETED'
        : order.status === 'PAID_WAIT_RESTOCK'
          ? 'WAIT_RESTOCK'
          : 'REVOKED';
  const base: PublicOrderView = {
    ok: true,
    orderNo: order.orderNo,
    status: order.status,
    skuId: order.skuId,
    skuName: order.skuName,
    skuTitle,
    bizType,
    quantity: order.quantity,
    amount: order.amount,
    mode: order.mode,
    // 存量旧单可能存入非布尔值（如字符串 "true"），仅严格布尔 true 才回显为已确认会员，与售后条款的严格核验保持一致
    isStorePro: order.isStorePro === true,
    expiresAt: order.expiresAt,
    items: baseItems,
    totalCents: order.amountCents,
    itemCount: baseItems.length,
    fulfillmentStatus: baseFulfillmentStatus,
  };
  const refundedAmount =
    typeof order.refundedAmountCents === 'number' && order.refundedAmountCents > 0
      ? formatCents(order.refundedAmountCents)
      : undefined;

  if (order.status === 'PAID') {
    return {
      ...base,
      status: 'PAID',
      activationCode: order.activationCode || '',
      instructions,
      paidAt: order.paidAt || '',
      ...(refundedAmount ? { refundedAmount } : {}),
    };
  }
  if (order.status === 'PAID_WAIT_RESTOCK') {
    return {
      ...base,
      status: 'PAID_WAIT_RESTOCK',
      paidAt: order.paidAt || '',
      instructions,
      message: '支付已成功，当前卡密库存暂缺，客服正在补发，请稍后刷新查询。',
      ...(refundedAmount ? { refundedAmount } : {}),
    };
  }
  if (order.status === 'CLOSED') {
    return {
      ...base,
      status: 'CLOSED',
      closedAt: order.closedAt || '',
      message: '订单已关闭，请重新下单。',
    };
  }
  if (order.status === 'REFUNDED') {
    return {
      ...base,
      status: 'REFUNDED',
      paidAt: order.paidAt || '',
      refundedAmount: refundedAmount || order.amount,
      message: '订单已退款。',
    };
  }
  const expiresMs = Date.parse(order.expiresAt);
  if (Number.isFinite(expiresMs) && nowMs >= expiresMs) {
    return {
      ...base,
      status: 'EXPIRED',
      message: '订单已超过支付时限，请重新下单。',
    };
  }
  return { ...base, status: 'PENDING' };
}

/* -------------------------------------------------------------------------- */
/* HTML 页面                                                                    */
/* -------------------------------------------------------------------------- */

function buildMessagePageHtml(title: string, message: string, returnUrl: string, actionLabel = '返回订单页'): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex,nofollow" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; background: #f6f1e7; color: #2b2118; }
    main { max-width: 460px; margin: 12vh auto 0; padding: 28px 24px; background: #fffdf8; border: 1px solid #e6d9c4; border-radius: 16px; text-align: center; }
    h1 { font-size: 20px; margin: 0 0 12px; }
    p { font-size: 14px; line-height: 1.7; color: #6b5a47; margin: 0 0 20px; }
    a { display: inline-block; padding: 10px 22px; border-radius: 999px; background: #a63a2a; color: #fff; text-decoration: none; font-size: 14px; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    <a href="${escapeHtml(returnUrl)}">${escapeHtml(actionLabel)}</a>
  </main>
</body>
</html>`;
}

function buildDemoPayFormHtml(
  workerBase: string,
  orderNo: string,
  token: string,
  skuTitle: string,
  amount: string
): string {
  return `<form id="demo-pay-form" method="GET" action="${escapeHtml(workerBase)}/api/orders/pay" style="display:inline-block">
  <input type="hidden" name="orderNo" value="${escapeHtml(orderNo)}" />
  <input type="hidden" name="token" value="${escapeHtml(token)}" />
  <button type="submit" data-demo-order="${escapeHtml(orderNo)}" data-demo-amount="${escapeHtml(amount)}">打开演示付款页（${escapeHtml(skuTitle)} ¥${escapeHtml(amount)}）</button>
</form>`;
}

function buildDemoPayPageHtml(order: OrderRecord, token: string, returnUrl: string): string {
  const skuTitle = order.skuTitle || order.skuName;
  const safeJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex,nofollow" />
  <title>演示付款确认 · ${escapeHtml(skuTitle)}</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; background: #f6f1e7; color: #2b2118; }
    main { max-width: 480px; margin: 8vh auto 0; padding: 28px 24px; background: #fffdf8; border: 1px solid #e6d9c4; border-radius: 16px; }
    .badge { display: inline-block; padding: 4px 12px; border-radius: 999px; background: #f4e2b8; color: #7a4a12; font-size: 12px; font-weight: 600; letter-spacing: 0.04em; }
    h1 { font-size: 20px; margin: 14px 0 8px; }
    .notice { font-size: 13px; line-height: 1.7; color: #8a5a1f; background: #fff6de; border: 1px dashed #e2bd73; border-radius: 10px; padding: 10px 12px; margin: 0 0 18px; }
    dl { margin: 0 0 20px; font-size: 14px; }
    .row { display: flex; justify-content: space-between; gap: 12px; padding: 8px 0; border-bottom: 1px solid #f0e6d4; }
    dt { color: #7c6a56; flex: none; }
    dd { margin: 0; text-align: right; word-break: break-all; }
    .amount { color: #a63a2a; font-weight: 700; font-size: 18px; }
    button { width: 100%; padding: 13px 18px; border: 0; border-radius: 999px; background: #a63a2a; color: #fff; font-size: 15px; font-weight: 600; cursor: pointer; }
    button[disabled] { opacity: 0.6; cursor: not-allowed; }
    .error { min-height: 20px; margin: 12px 0 0; color: #b3261e; font-size: 13px; text-align: center; }
    .cancel { display: block; margin-top: 14px; text-align: center; color: #7c6a56; font-size: 13px; }
  </style>
</head>
<body>
  <main>
    <span class="badge">DEMO 演示模式 · 非真实支付</span>
    <h1>模拟付款确认</h1>
    <p class="notice">当前服务未配置支付宝真实凭证（或显式开启 PAYMENT_MODE=demo），本页面仅用于本地全链路验收：点击下方按钮会直接模拟支付成功，不会产生任何真实扣款。</p>
    <dl>
      <div class="row"><dt>订单号</dt><dd>${escapeHtml(order.orderNo)}</dd></div>
      <div class="row"><dt>商品</dt><dd>${escapeHtml(skuTitle)}</dd></div>
      <div class="row"><dt>数量</dt><dd>${escapeHtml(order.quantity)}</dd></div>
      <div class="row"><dt>应付金额</dt><dd class="amount">¥${escapeHtml(order.amount)}</dd></div>
      <div class="row"><dt>支付时限</dt><dd>${escapeHtml(order.expiresAt)}</dd></div>
    </dl>
    <form id="demo-pay-form" method="POST" action="/api/orders/demo-confirm">
      <input type="hidden" name="orderNo" value="${escapeHtml(order.orderNo)}" />
      <input type="hidden" name="token" value="${escapeHtml(token)}" />
      <button id="demo-pay-btn" type="submit">模拟支付成功并返回</button>
    </form>
    <p id="demo-error" class="error" role="alert"></p>
    <a class="cancel" href="${escapeHtml(returnUrl)}">取消并返回订单页</a>
  </main>
  <script>
    (function () {
      var form = document.getElementById('demo-pay-form');
      var btn = document.getElementById('demo-pay-btn');
      var msg = document.getElementById('demo-error');
      var orderNo = ${safeJson(order.orderNo)};
      var token = ${safeJson(token)};
      var returnUrl = ${safeJson(returnUrl)};
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        btn.disabled = true;
        btn.textContent = '正在模拟支付…';
        msg.textContent = '';
        fetch('/api/orders/demo-confirm', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ orderNo: orderNo, token: token })
        }).then(function (res) {
          return res.json().then(function (data) { return { ok: res.ok, data: data }; });
        }).then(function (result) {
          if (result.ok && (result.data.status === 'PAID' || result.data.status === 'PAID_WAIT_RESTOCK')) {
            window.location.href = returnUrl;
            return;
          }
          btn.disabled = false;
          btn.textContent = '模拟支付成功并返回';
          msg.textContent = (result.data && (result.data.error || result.data.message)) || '模拟支付失败，请重试';
        }).catch(function () {
          btn.disabled = false;
          btn.textContent = '模拟支付成功并返回';
          msg.textContent = '网络异常，请重试';
        });
      });
    })();
  </script>
</body>
</html>`;
}

/* -------------------------------------------------------------------------- */
/* 支付宝主动查单（alipay.trade.query）                                         */
/* -------------------------------------------------------------------------- */

/**
 * 对本地仍为 PENDING 的 sandbox / production 订单主动调用 alipay.trade.query：
 * - 响应成功（code=10000）必须通过支付宝公钥验签 + out_trade_no / total_amount 核对；
 * - TRADE_SUCCESS / TRADE_FINISHED → 同一幂等发卡逻辑履约；
 * - TRADE_CLOSED → 本地标记 CLOSED；
 * - WAIT_BUYER_PAY / ACQ.TRADE_NOT_EXIST / 网络异常 / 验签失败 → 保持 PENDING（不误发卡）。
 */
async function queryAlipayAndSync(
  env: Env,
  order: OrderRecord,
  ctx?: WaitUntilLike
): Promise<OrderRecord> {
  const kv = requireKv(env);
  if (order.mode !== 'sandbox' && order.mode !== 'production') return order;
  const appId = trimEnv(env.ALIPAY_APP_ID);
  const privateKey = trimEnv(env.ALIPAY_PRIVATE_KEY);
  if (!appId || !privateKey) return order;

  const gatewayMode: 'sandbox' | 'production' = order.mode === 'sandbox' ? 'sandbox' : 'production';
  const gateway = resolveGatewayUrl(env, gatewayMode);

  let params: Record<string, string>;
  try {
    params = await buildTradeQueryParams({
      appId,
      privateKeyPem: privateKey,
      outTradeNo: order.orderNo,
    });
  } catch (error) {
    console.error('构造 alipay.trade.query 参数失败:', error instanceof Error ? error.message : error);
    return order;
  }

  let raw;
  try {
    raw = await postAlipayGateway(gateway, params, 'alipay.trade.query');
  } catch (error) {
    console.error('调用 alipay.trade.query 失败:', error instanceof Error ? error.message : error);
    return order;
  }
  const node = raw.node;
  if (!node) {
    console.error('alipay.trade.query 响应缺少业务节点');
    return order;
  }
  const code = String(node.code ?? '');
  if (code !== '10000') {
    // 例如 40004 ACQ.TRADE_NOT_EXIST：买家尚未打开收银台 / 尚未创建交易，保持 PENDING
    return order;
  }
  const publicKey = trimEnv(env.ALIPAY_PUBLIC_KEY);
  const signValid = publicKey ? await verifyAlipayResponseSign(raw.rawText, raw.nodeKey, raw.sign, publicKey) : false;
  if (!signValid) {
    console.error('alipay.trade.query 响应验签失败，已拒绝自动发卡');
    return order;
  }
  const respOrderNo = sanitizeText(node.out_trade_no ?? '', 64);
  if (respOrderNo && respOrderNo !== order.orderNo) {
    console.error('alipay.trade.query 返回的 out_trade_no 与本地订单不一致');
    return order;
  }
  const tradeStatus = String(node.trade_status ?? '');
  if (tradeStatus === 'TRADE_SUCCESS' || tradeStatus === 'TRADE_FINISHED') {
    const paidCents = parseAmountToCents(node.total_amount ?? '');
    if (paidCents === null || paidCents !== order.amountCents) {
      throw new ApiError(502, 'ALIPAY_AMOUNT_MISMATCH', '支付宝查单金额与订单金额不一致，已阻止自动发卡');
    }
    return fulfillOrder(
      env,
      order.orderNo,
      {
        tradeNo: sanitizeText(node.trade_no ?? '', 128) || undefined,
        paidAmountCents: paidCents,
        source: 'alipay_query',
      },
      ctx
    );
  }
  if (tradeStatus === 'TRADE_CLOSED') {
    const closedOrder = await withKeyLock(`order:${order.orderNo}`, async () => {
      const fresh = await getOrder(kv, order.orderNo);
      if (!fresh || fresh.status !== 'PENDING') return fresh ?? order;
      const closed: OrderRecord = {
        ...fresh,
        status: 'CLOSED',
        closedAt: new Date().toISOString(),
      };
      await saveOrder(kv, closed, DEFAULT_ORDER_RETENTION_SECONDS);
      return closed;
    });
    if (isStoreDbEnabled(env) && closedOrder.status === 'CLOSED') {
      await onLegacyStoreOrderClosed(env, order.orderNo, closedOrder.closedAt);
    }
    return closedOrder;
  }
  return order;
}

/* -------------------------------------------------------------------------- */
/* 接口实现                                                                    */
/* -------------------------------------------------------------------------- */

function buildPublicOrderItemsFromInput(
  items: Array<{
    skuId: string;
    spuId?: string;
    skuName: string;
    specLabel?: string;
    quantity: number;
    unitPriceCents: number;
    originalUnitPriceCents?: number;
    memberPriced?: boolean;
    lineSubtotalCents: number;
    lineDiscountCents?: number;
    lineAmountCents: number;
    fulfillmentKind: string;
  }>
): Record<string, unknown>[] {
  return items.map((item, index) => ({
    lineNo: index + 1,
    skuId: item.skuId,
    spuId: item.spuId || item.skuId,
    name: item.skuName,
    skuName: item.skuName,
    specLabel: item.specLabel || '',
    quantity: item.quantity,
    unitPriceCents: item.unitPriceCents,
    originalUnitPriceCents: item.originalUnitPriceCents ?? item.unitPriceCents,
    memberPriced: item.memberPriced === true,
    lineSubtotalCents: item.lineSubtotalCents,
    lineDiscountCents: item.lineDiscountCents || 0,
    lineAmountCents: item.lineAmountCents,
    fulfillmentKind: item.fulfillmentKind,
  }));
}

/** POST /api/orders/create（items[] 多商品 / 购物车结算路径） */
async function handleCreateMultiItemOrder(
  request: Request,
  env: Env,
  body: Record<string, unknown>
): Promise<Response> {
  const kv = requireKv(env);
  if (!isStoreDbEnabled(env)) {
    throw new ApiError(503, 'STORE_NOT_CONFIGURED', '商店数据库尚未配置，暂不支持多商品结算');
  }
  const now = new Date();
  const nowMs = now.getTime();
  const session = await getOptionalStoreSession(request, env, nowMs);
  const v2Settings = await getStoreV2Settings(env);
  if (!session && v2Settings.guestCheckoutEnabled === false) {
    throw new ApiError(403, 'GUEST_CHECKOUT_DISABLED', '当前仅支持登录后下单，请先登录');
  }

  const itemsInput = parseQuoteItems(body.items);
  let contact = typeof body.contact === 'string' ? sanitizeText(body.contact, 200) : '';
  if (session) {
    if (contact) {
      if (normalizeStoreEmail(contact) !== session.emailNorm) {
        throw new ApiError(400, 'CONTACT_MISMATCH', '联系邮箱需与登录账号邮箱一致');
      }
    } else {
      contact = session.emailRaw;
    }
  }
  const queryPinInput = extractQueryPinInput(body);
  if (!session) {
    if (!contact) {
      throw new ApiError(400, 'INVALID_BUYER_CONTACT', '请填写有效的邮箱地址或 QQ 号');
    }
    if (queryPinInput === undefined || queryPinInput === null || queryPinInput === '') {
      throw new ApiError(400, 'INVALID_QUERY_PIN', '查单密码必须为 4–6 位数字或字母');
    }
    // 校验 contact 与 queryPin 格式（非法抛 400 INVALID_BUYER_CONTACT / INVALID_QUERY_PIN）
    await buildOrderAccessCredential(contact, queryPinInput);
  }
  const accountInfo = parseAccountInfoField(body);
  const expectedAmountCents = parseExpectedTotalCents(body, parseAmountToCents);
  const includeMembership = parseIncludeMembershipFlag(body.includeMembership);
  let couponCodeInput = '';
  if (body.couponCode !== undefined && body.couponCode !== null && body.couponCode !== '') {
    if (typeof body.couponCode !== 'string') {
      throw new ApiError(400, 'COUPON_INVALID', 'couponCode 必须为字符串');
    }
    couponCodeInput = normalizeCouponCode(body.couponCode);
  }

  let identity: QuoteIdentity;
  if (session) {
    const userMembership = await resolveMembershipForUser(env, session.userId, nowMs);
    const active = userMembership.active && Boolean(userMembership.orderId);
    identity = {
      userId: session.userId,
      memberActive: active,
      membershipId: userMembership.orderId,
      membershipExpiresAt: userMembership.expiresAt,
      source: active ? 'session' : 'none',
    };
  } else {
    const resolved = await resolveStoreMemberIdentityForCheckout(env, body, {
      skuId: '__multi__',
      queryPinInput,
      includeMembership,
      strictExplicitMemberProofErrorStatus: 403,
      requireProofWhenIsStorePro: false,
      nowMs,
    });
    identity = {
      userId: null,
      memberActive: resolved.recognized && Boolean(resolved.membershipId),
      membershipId: resolved.membershipId,
      membershipExpiresAt: resolved.expiresAt,
      source: resolved.recognized ? (resolved.source === 'none' ? 'none' : resolved.source) : 'none',
    };
  }

  if (includeMembership && identity.memberActive && identity.membershipId) {
    throw new ApiError(409, 'ALREADY_ACTIVE_MEMBER', '您已是有效商店会员，无需重复开通年度会员');
  }

  const quote = await quoteStoreCheckout(
    env,
    {
      items: itemsInput,
      couponCode: couponCodeInput || undefined,
      includeMembership,
      nowMs,
      guestCheckoutEnabled: v2Settings.guestCheckoutEnabled !== false,
      strictCoupon: true,
    },
    identity
  );

  const memberOnlyLines = quote.items.filter((line) => line.reason === 'MEMBER_ONLY');
  if (memberOnlyLines.length > 0) {
    throw new ApiError(403, 'MEMBER_ONLY_SKU', '该商品仅限有效商店会员购买', undefined, {
      skus: memberOnlyLines.map((line) => line.skuId),
    });
  }
  if (quote.hasUnavailable) {
    const unavailable = quote.items.filter((line) => !line.available);
    throw new ApiError(409, 'CART_ITEM_UNAVAILABLE', '存在暂不可购买的商品', undefined, {
      items: unavailable.map((line) => ({ skuId: line.skuId, reason: line.reason })),
    });
  }

  const finalCents = quote.totalCents;
  if (expectedAmountCents !== null && expectedAmountCents !== finalCents) {
    throw new ApiError(
      409,
      'EXPECTED_AMOUNT_MISMATCH',
      `订单应付金额 ${formatCents(finalCents)} 元与 expectedAmount ${formatCents(expectedAmountCents)} 元不一致`,
      undefined,
      {
        expectedTotalCents: expectedAmountCents,
        actualTotalCents: finalCents,
        finalTotalCents: finalCents,
        totalCents: finalCents,
        amount: formatCents(finalCents),
        quote,
        pricingTier: quote.pricingTier,
        quotaFallbackReason: quote.quotaFallbackReason,
        quota: quote.quota,
        subtotalCents: quote.subtotalCents,
        membershipCents: quote.membershipCents,
        discountCents: quote.productDiscountCents,
        bundleMembershipIncluded: quote.bundleMembershipIncluded,
      }
    );
  }

  const orderItems = quote.items.map((line) => ({
    skuId: line.skuId,
    spuId: line.spuId,
    skuName: line.name,
    specLabel: line.specLabel,
    quantity: line.quantity,
    unitPriceCents: line.unitPriceCents,
    originalUnitPriceCents: line.originalUnitPriceCents,
    memberPriced: line.memberPriced,
    lineSubtotalCents: line.lineSubtotalCents,
    lineDiscountCents: line.lineDiscountCents,
    lineAmountCents: line.lineAmountCents,
    fulfillmentKind: line.fulfillmentKind || resolveFulfillmentKind(line.skuId),
  }));

  const productLines = quote.items.filter((line) => !line.isMembershipLine);
  const totalQuantity = quote.items.reduce((sum, line) => sum + line.quantity, 0);
  const firstLine = quote.items[0];
  const singleLine = quote.items.length === 1;
  const skuId = singleLine ? firstLine.skuId : '__multi__';
  const skuTitle = singleLine
    ? firstLine.name
    : `${productLines[0]?.name || firstLine.name} 等${quote.items.length}件`;
  const headerFulfillmentKind = singleLine
    ? firstLine.fulfillmentKind || resolveFulfillmentKind(firstLine.skuId)
    : 'multi';
  const appliedCouponCode = quote.coupon.valid ? quote.coupon.code : '';
  const amount = formatCents(finalCents);

  let orderAccess: OrderAccessWrite | null = null;
  if (queryPinInput !== undefined && queryPinInput !== null && queryPinInput !== '') {
    const baseAccess = await buildOrderAccessCredential(contact, queryPinInput);
    orderAccess = session && baseAccess
      ? { ...baseAccess, userId: session.userId, claimSource: 'checkout', claimedAt: now.toISOString() }
      : baseAccess;
  } else if (session) {
    orderAccess = await buildUserBoundOrderAccess(contact || session.emailRaw, session.userId, 'checkout');
  }

  const orderNo = generateOrderNo(now);
  const queryToken = randomHex(24);
  const ttlSeconds = getOrderTtlSeconds(env);
  const expiresAt = new Date(nowMs + ttlSeconds * 1000).toISOString();
  const returnUrl = resolveReturnUrl(env, body.returnUrl, orderNo);
  const mode = getPaymentMode(env);
  const workerBase = resolveWorkerBase(env, request);
  const payRedirectUrl = `${workerBase}/api/orders/pay?orderNo=${encodeURIComponent(orderNo)}&token=${encodeURIComponent(queryToken)}`;
  const notifyUrl = resolveNotifyUrl(env, request);
  const subject = sanitizeText(`电商策库-${skuTitle}`, 200);

  let payFormHtml: string;
  if (mode === 'demo') {
    payFormHtml = buildDemoPayFormHtml(workerBase, orderNo, queryToken, skuTitle, amount);
  } else {
    const appId = trimEnv(env.ALIPAY_APP_ID);
    const privateKey = trimEnv(env.ALIPAY_PRIVATE_KEY);
    if (!appId || !privateKey) {
      throw new ApiError(500, 'PAYMENT_NOT_CONFIGURED', '支付服务尚未配置，请联系管理员');
    }
    let params: Record<string, string>;
    try {
      params = await buildPagePayParams({
        appId,
        privateKeyPem: privateKey,
        outTradeNo: orderNo,
        amount,
        subject,
        returnUrl,
        notifyUrl: notifyUrl || undefined,
        timeoutExpress: `${Math.max(1, Math.ceil(ttlSeconds / 60))}m`,
      });
    } catch (error) {
      console.error('构造支付宝 page.pay 签名失败:', error instanceof Error ? error.message : error);
      throw new ApiError(500, 'PAYMENT_SIGN_ERROR', '支付签名配置异常，请联系管理员');
    }
    const gateway = resolveGatewayUrl(env, mode);
    payFormHtml = buildAutoSubmitFormHtml(gateway, params);
  }

  const order: OrderRecord = {
    orderNo,
    queryToken,
    skuId,
    skuName: skuTitle,
    skuTitle,
    bizType: 'store',
    quantity: totalQuantity,
    unitPriceCents: firstLine.unitPriceCents,
    amountCents: finalCents,
    amount,
    contact,
    isStorePro: false,
    status: 'PENDING',
    createdAt: now.toISOString(),
    expiresAt,
    mode,
    payMethod: PAY_METHOD_PAGE_PAY,
    returnUrl,
    notifyUrl: notifyUrl || undefined,
    instructions: resolveOrderInstructions({
      skuId,
      bizType: 'store',
      isStorePro: false,
      instructions: '',
    }),
    items: orderItems.map((item) => ({ ...item, name: item.skuName })),
    itemCount: orderItems.length,
    checkoutSource: 'cart',
    userId: session?.userId,
    discountCents: quote.productDiscountCents,
    pricingTier: quote.pricingTier,
    quotaFallbackReason: quote.quotaFallbackReason,
    bundleMembershipIncluded: quote.bundleMembershipIncluded,
  };

  let couponRedeemed = false;
  if (appliedCouponCode) {
    const redeemed = await redeemCouponAtomic(env, appliedCouponCode, now.toISOString());
    if (!redeemed) {
      throw new ApiError(409, 'COUPON_EXHAUSTED', '优惠券使用次数已达上限');
    }
    couponRedeemed = true;
  }
  try {
    await saveOrder(kv, order, ttlSeconds);
  } catch (error) {
    if (couponRedeemed) {
      await releaseCouponRedemption(env, appliedCouponCode, new Date().toISOString());
    }
    throw error;
  }

  try {
    await registerOnlineStoreOrder(env, order, {
      memberProofOrderId: identity.membershipId,
      memberPricingApplied: quote.pricingTier === 'member' && identity.memberActive,
      membershipId: quote.bundleMembershipIncluded ? orderNo : identity.membershipId,
      bundleMembershipIncluded: quote.bundleMembershipIncluded,
      quotaFallbackReason:
        quote.quotaFallbackReason === 'ANNUAL_LIMIT_REACHED'
          ? 'annual_limit'
          : quote.quotaFallbackReason === 'MONTHLY_LIMIT_REACHED'
            ? 'monthly_limit'
            : null,
      fulfillmentKind: headerFulfillmentKind,
      bundleTargetSku: '',
      subtotalCents: quote.subtotalCents + quote.membershipCents,
      discountCents: quote.productDiscountCents,
      couponCode: appliedCouponCode,
      accountInfo,
      orderAccess,
      items: orderItems,
      userId: session?.userId ?? null,
      checkoutSource: 'cart',
    });
  } catch (error) {
    try {
      await kv.delete(orderKey(orderNo));
    } catch {
      // 清理失败不覆盖原始错误
    }
    if (couponRedeemed) {
      await releaseCouponRedemption(env, appliedCouponCode, new Date().toISOString());
    }
    if (error instanceof ApiError) throw error;
    console.error('登记 D1 多商品订单失败:', error instanceof Error ? error.message : error);
    throw new ApiError(500, 'STORE_PERSIST_FAILED', '订单保存失败，请稍后重试');
  }

  const responseBody: Record<string, unknown> = {
    ok: true,
    orderNo,
    queryToken,
    skuId,
    skuTitle,
    skuName: skuTitle,
    bizType: 'store',
    quantity: totalQuantity,
    unitPrice: formatCents(firstLine.unitPriceCents),
    amount,
    amountCents: finalCents,
    totalCents: finalCents,
    subtotalCents: quote.subtotalCents + quote.membershipCents,
    subtotal: formatCents(quote.subtotalCents + quote.membershipCents),
    discountCents: quote.productDiscountCents,
    discount: formatCents(quote.productDiscountCents),
    membershipCents: quote.membershipCents,
    status: 'PENDING',
    mode,
    payMethod: PAY_METHOD_PAGE_PAY,
    payRedirectUrl,
    payFormHtml,
    returnUrl,
    expiresAt,
    isStorePro: false,
    pricingTier: quote.pricingTier,
    quotaFallbackReason: quote.quotaFallbackReason,
    bundleMembershipIncluded: quote.bundleMembershipIncluded,
    items: buildPublicOrderItemsFromInput(orderItems),
    itemCount: orderItems.length,
    quota: quote.quota,
  };
  if (appliedCouponCode) {
    responseBody.couponCode = appliedCouponCode;
    responseBody.coupon = quote.coupon;
  }
  return jsonResponse(responseBody);
}

async function handleCreateOrder(request: Request, env: Env): Promise<Response> {
  const kv = requireKv(env);
  const body = asObject(await readJsonBody(request));

  if (body.items !== undefined && body.items !== null) {
    if (!Array.isArray(body.items) || body.items.length === 0) {
      throw new ApiError(400, 'INVALID_ITEMS', 'items 必须为非空数组');
    }
  }
  const hasItems = Array.isArray(body.items) && body.items.length > 0;
  const rawSkuProvided =
    body.skuId !== undefined && body.skuId !== null && String(body.skuId).trim() !== '';
  if (hasItems && rawSkuProvided) {
    throw new ApiError(400, 'AMBIGUOUS_ITEMS', 'items 与 skuId 不能同时传入');
  }
  if (hasItems) {
    return handleCreateMultiItemOrder(request, env, body);
  }

  const skuId = sanitizeText(body.skuId, 64);
  if (!skuId) {
    throw new ApiError(400, 'MISSING_SKU', '缺少 skuId');
  }
  if (!VALID_SKU_ID.test(skuId)) {
    throw new ApiError(400, 'INVALID_SKU', 'skuId 格式不合法');
  }

  const rawQuantity = body.quantity === undefined || body.quantity === null ? 1 : body.quantity;
  if (
    typeof rawQuantity !== 'number' ||
    !Number.isInteger(rawQuantity) ||
    rawQuantity < 1 ||
    rawQuantity > MAX_QUANTITY
  ) {
    throw new ApiError(400, 'INVALID_QUANTITY', `quantity 必须为 1–${MAX_QUANTITY} 的整数`);
  }
  const quantity = rawQuantity;

  let contact = '';
  if (typeof body.contact === 'string') {
    contact = sanitizeText(body.contact, 200);
  }
  const accountInfo = parseAccountInfoField(body);
  const expectedAmountCents = parseExpectedTotalCents(body, parseAmountToCents);
  const includeMembership = parseIncludeMembershipFlag(body.includeMembership);
  const queryPinInput = extractQueryPinInput(body);
  let couponCodeInput = '';
  if (body.couponCode !== undefined && body.couponCode !== null && body.couponCode !== '') {
    if (typeof body.couponCode !== 'string') {
      throw new ApiError(400, 'COUPON_INVALID', 'couponCode 必须为字符串');
    }
    couponCodeInput = normalizeCouponCode(body.couponCode);
  }

  const isStorePro = body.isStorePro === true;

  let requestedBizType: BizType | null = null;
  if (body.bizType !== undefined && body.bizType !== null && body.bizType !== '') {
    if (typeof body.bizType !== 'string') {
      throw new ApiError(400, 'INVALID_BIZ_TYPE', 'bizType 必须为 membership 或 store');
    }
    const normalized = body.bizType.trim().toLowerCase();
    if (normalized !== 'membership' && normalized !== 'store') {
      throw new ApiError(400, 'INVALID_BIZ_TYPE', 'bizType 必须为 membership 或 store');
    }
    requestedBizType = normalized;
  }

  const catalog = await getEffectiveCatalog(kv);
  const legacySku = catalog.find((item) => item.skuId === skuId) ?? null;
  const dynamic = await findDynamicProduct(env, skuId);
  const explicitDynamic = dynamic && dynamic.explicit ? dynamic : null;
  const storeDbAvailable = isStoreDbEnabled(env);

  let skuTitle = '';
  let bizType: BizType = 'store';
  let isStoreSku = false;
  let isMembershipSku = false;
  let effectiveFulfillmentKind = 'voucher_topup';
  let bundleTargetSku = '';
  let legacySkuItem: CatalogItem | null = null;

  if (explicitDynamic) {
    // 管理端显式保存过的动态商品：D1 为唯一权威（上下架 / 收款模式 / 价格 / 履约类型）
    if (explicitDynamic.active !== 1) {
      throw new ApiError(400, 'SKU_INACTIVE', '商品已下架，暂不可购买');
    }
    if (requestedBizType && requestedBizType !== 'store') {
      throw new ApiError(
        400,
        'BIZ_TYPE_MISMATCH',
        `sku ${skuId} 属于 store，与传入 bizType=${requestedBizType} 不一致`
      );
    }
    isStoreSku = true;
    isMembershipSku = false;
    bizType = 'store';
    skuTitle = sanitizeText(explicitDynamic.name, 120) || skuId;
    if (skuId === 'store-pro' && quantity !== 1) {
      throw new ApiError(400, 'INVALID_QUANTITY', '年卡会员每单仅限购买 1 份');
    }
    if (explicitDynamic.checkout_mode === 'inquiry') {
      throw new ApiError(403, 'SKU_INQUIRY_ONLY', '该商品仅支持询价，暂不支持直接下单');
    }
    if (explicitDynamic.checkout_mode === 'manual') {
      throw new ApiError(403, 'ONLINE_SKU_NOT_CONFIRMED', '该商品仅支持人工核单，请使用人工接单入口');
    }
    // checkout_mode === 'online'：生产环境仍需显式开启线上支付总开关
    if (isProductionEnvironment(env) && !isPublicStoreOnlineFlagOn(env)) {
      throw new ApiError(403, 'ONLINE_SKU_NOT_CONFIRMED', '线上支付总开关未开启，暂不可在线下单');
    }
    effectiveFulfillmentKind = explicitDynamic.fulfillment_kind;
    bundleTargetSku = explicitDynamic.bundle_target_sku || '';
  } else {
    // 未显式保存的种子商品 / 无 D1 记录：保持旧目录与白名单规则 100% 向后兼容
    if (!legacySku) {
      throw new ApiError(404, 'SKU_NOT_FOUND', '商品不存在或已下架');
    }
    if (!legacySku.active) {
      throw new ApiError(409, 'SKU_INACTIVE', '商品已下架，暂不可购买');
    }
    if (requestedBizType && requestedBizType !== legacySku.bizType) {
      throw new ApiError(
        400,
        'BIZ_TYPE_MISMATCH',
        `sku ${legacySku.skuId} 属于 ${legacySku.bizType}，与传入 bizType=${requestedBizType} 不一致`
      );
    }
    isStoreSku = legacySku.bizType === 'store';
    isMembershipSku = legacySku.bizType === 'membership';
    bizType = legacySku.bizType;
    skuTitle = sanitizeText(legacySku.name, 120);
    if (isMembershipSku && quantity !== 1) {
      throw new ApiError(400, 'INVALID_QUANTITY', '主站会员每单仅限购买 1 份');
    }
    if (isStoreSku && requiresOnlineSkuAllowlist(env) && !isOnlineStoreSkuConfirmed(env, skuId)) {
      throw new ApiError(403, 'ONLINE_SKU_NOT_CONFIRMED', '该商品尚未确认开放线上支付，请使用人工接单');
    }
    // 询价礼卡禁止直接下单；年卡每单仅限 1 份（人工与在线共用同一服务端校验）
    if (isStoreSku) assertSkuPurchasable(skuId, quantity);
    effectiveFulfillmentKind = resolveFulfillmentKind(skuId);
    bundleTargetSku = '';
    legacySkuItem = legacySku;
  }

  const now = new Date();
  const nowMs = now.getTime();

  // 登录态识别 + 游客结算开关 + 查单凭据（兼容 queryPin / queryPassword；登录态自动绑定 user_id）
  const session =
    isStoreSku && storeDbAvailable ? await getOptionalStoreSession(request, env, nowMs) : null;
  if (isStoreSku && storeDbAvailable) {
    const v2Settings = await getStoreV2Settings(env);
    if (!session && v2Settings.guestCheckoutEnabled === false) {
      throw new ApiError(403, 'GUEST_CHECKOUT_DISABLED', '当前仅支持登录后下单，请先登录');
    }
  }
  if (session) {
    if (contact) {
      if (normalizeStoreEmail(contact) !== session.emailNorm) {
        throw new ApiError(400, 'CONTACT_MISMATCH', '联系邮箱需与登录账号邮箱一致');
      }
    } else {
      contact = session.emailRaw;
    }
  }
  let orderAccess: OrderAccessWrite | null = null;
  if (isStoreSku) {
    if (queryPinInput !== undefined && queryPinInput !== null && queryPinInput !== '') {
      const baseAccess = await buildOrderAccessCredential(contact, queryPinInput);
      orderAccess =
        session && baseAccess
          ? { ...baseAccess, userId: session.userId, claimSource: 'checkout', claimedAt: now.toISOString() }
          : baseAccess;
    } else if (session) {
      orderAccess = await buildUserBoundOrderAccess(
        contact || session.emailRaw,
        session.userId,
        'checkout'
      );
    }
  }

  if (includeMembership) {
    if (!isStoreSku) {
      throw new ApiError(400, 'INCLUDE_MEMBERSHIP_UNSUPPORTED', '仅商店商品支持顺手加购商店年度会员');
    }
    if (!storeDbAvailable) {
      throw new ApiError(503, 'STORE_NOT_CONFIGURED', '商店数据库尚未配置，暂不支持顺手加购会员');
    }
    if (skuId === 'store-pro') {
      throw new ApiError(400, 'INCLUDE_MEMBERSHIP_UNSUPPORTED', '购买商店会员本身无需重复加购年度会员');
    }
    if (effectiveFulfillmentKind === 'bundle_pro_plus_sku') {
      throw new ApiError(400, 'INCLUDE_MEMBERSHIP_UNSUPPORTED', '该组合商品已包含年度会员，无需重复加购');
    }
  }

  // 会员身份服务端核验：绝不信任前端 isStorePro / isMember；
  // 登录态优先按账号归集会员判定，游客支持 memberProof、memberContact+Pin 与 contact+queryPin 静默识别
  let identity: {
    recognized: boolean;
    membershipId: string | null;
    expiresAt: string | null;
    source: 'member_proof' | 'member_contact' | 'auto_contact' | 'none';
  } = { recognized: false, membershipId: null, expiresAt: null, source: 'none' };
  if (isStoreSku && storeDbAvailable) {
    if (session) {
      const userMembership = await resolveMembershipForUser(env, session.userId, nowMs);
      if (userMembership.active && userMembership.orderId) {
        identity = {
          recognized: true,
          membershipId: userMembership.orderId,
          expiresAt: userMembership.expiresAt,
          source: 'none',
        };
      }
    } else {
      identity = await resolveStoreMemberIdentityForCheckout(env, body, {
        skuId,
        queryPinInput,
        includeMembership,
        strictExplicitMemberProofErrorStatus: 403,
        requireProofWhenIsStorePro: true,
        nowMs,
      });
    }
  }

  // 会员专享商品：需登录且为有效会员（或游客凭有效会员凭证识别）
  if (
    isStoreSku &&
    explicitDynamic &&
    (explicitDynamic.purchase_mode || 'guest') === 'member_only' &&
    !(identity.recognized && identity.membershipId)
  ) {
    throw new ApiError(403, 'MEMBER_ONLY_SKU', '该商品仅限有效商店会员购买');
  }

  // 已是有效会员却传 includeMembership=true：拒绝重复收取 ¥99
  if (includeMembership && identity.recognized && identity.membershipId) {
    const existingQuota = await computeMemberQuota(env, identity.membershipId, nowMs);
    throw new ApiError(
      409,
      'ALREADY_ACTIVE_MEMBER',
      '您已是有效商店会员，无需重复开通年度会员',
      undefined,
      {
        alreadyMember: true,
        membershipId: identity.membershipId,
        expiresAt: identity.expiresAt,
        quota: existingQuota,
      }
    );
  }

  const executeOnlineOrderCreation = async (): Promise<Response> => {
    let effectiveIsStorePro = isStoreSku && storeDbAvailable ? false : isStorePro;
    let memberProofOrderId: string | null = null;
    let memberPricingApplied = false;
    let bundleMembershipIncluded = false;
    let membershipPriceCents = 0;
    let quotaBefore: MemberQuotaSummary | null = null;
    let quotaFallbackReason: QuotaFallbackReason = null;
    let pricingTier: PricingTier = 'non_member';
    let finalSkuTitle = skuTitle;
    let finalFulfillmentKind = effectiveFulfillmentKind;
    let finalBundleTargetSku = bundleTargetSku;

    if (isStoreSku && storeDbAvailable) {
      if (identity.recognized && identity.membershipId) {
        quotaBefore = await computeMemberQuota(env, identity.membershipId, nowMs);
        if (quotaBefore.eligible) {
          effectiveIsStorePro = true;
          memberPricingApplied = true;
          pricingTier = 'member';
          memberProofOrderId = identity.membershipId;
        } else {
          // 达到月/年上限不拦截，自动回退非会员价结算
          effectiveIsStorePro = false;
          memberPricingApplied = false;
          pricingTier = 'non_member';
          quotaFallbackReason = quotaFallbackReasonFromQuota(quotaBefore);
          memberProofOrderId = null;
        }
      } else if (includeMembership) {
        membershipPriceCents = await resolveStoreProMembershipPriceCents(env);
        bundleMembershipIncluded = true;
        effectiveIsStorePro = true;
        memberPricingApplied = true;
        pricingTier = 'member';
        finalFulfillmentKind = 'bundle_pro_plus_sku';
        finalBundleTargetSku = skuId;
        finalSkuTitle = sanitizeText(`${skuTitle} + 商店年度会员`, 120) || skuTitle;
      } else if (skuId === 'store-pro') {
        effectiveIsStorePro = isStorePro;
        pricingTier = 'non_member';
      }
    } else if (effectiveIsStorePro) {
      pricingTier = 'member';
    }

    // 只按服务端目录 / 动态商品价计算金额，忽略前端传入的任何 price / amount / total_amount 字段
    let unitPriceCents: number | null;
    if (explicitDynamic) {
      unitPriceCents = resolveDynamicUnitPriceCents(
        explicitDynamic,
        effectiveIsStorePro || skuId === 'store-pro'
      );
    } else {
      unitPriceCents = resolveUnitPriceCents(legacySkuItem as CatalogItem, effectiveIsStorePro);
    }
    if (unitPriceCents === null || unitPriceCents <= 0) {
      throw new ApiError(500, 'INVALID_CATALOG_PRICE', '商品目录价格配置异常');
    }
    const productSubtotalCents = unitPriceCents * quantity;
    if (!Number.isSafeInteger(productSubtotalCents) || productSubtotalCents <= 0) {
      throw new ApiError(500, 'INVALID_CATALOG_PRICE', '商品目录价格配置异常');
    }

    // 优惠券仅作用于商品部分（防负价，商品实付保底 ≥ 1 分）；顺手加购年度会员费不参与商品券抵扣
    let discountCents = 0;
    let productFinalCents = productSubtotalCents;
    let appliedCouponCode = '';
    if (couponCodeInput) {
      if (!isStoreSku) {
        throw new ApiError(400, 'COUPON_INVALID', '优惠券仅支持商店商品使用');
      }
      const resolvedCoupon = await resolveCouponForOrder(env, {
        code: couponCodeInput,
        skuId,
        subtotalCents: productSubtotalCents,
        nowMs,
      });
      appliedCouponCode = resolvedCoupon.code;
      discountCents = resolvedCoupon.discountCents;
      productFinalCents = resolvedCoupon.finalCents;
    }
    const subtotalCents = productSubtotalCents + membershipPriceCents;
    const finalCents = productFinalCents + membershipPriceCents;
    if (!Number.isSafeInteger(finalCents) || finalCents <= 0) {
      throw new ApiError(500, 'INVALID_CATALOG_PRICE', '订单金额计算异常');
    }
    if (expectedAmountCents !== null && expectedAmountCents !== finalCents) {
      throw new ApiError(
        409,
        'EXPECTED_AMOUNT_MISMATCH',
        `订单应付金额 ${formatCents(finalCents)} 元与 expectedAmount ${formatCents(expectedAmountCents)} 元不一致`,
        undefined,
        {
          expectedTotalCents: expectedAmountCents,
          actualTotalCents: finalCents,
          finalTotalCents: finalCents,
          amount: formatCents(finalCents),
          pricingTier,
          quotaFallbackReason,
          quota: quotaBefore,
          unitPriceCents,
          subtotalCents,
          membershipPriceCents,
          discountCents,
          bundleMembershipIncluded,
        }
      );
    }
    const amount = formatCents(finalCents);

    // 商店订单（D1 已绑定）：允许先收款后补发，不在下单前拦截库存；
    // 主站会员订单（D1 已绑定）：支付成功后自动签发卡密，不再因 KV 库存为空返回 409 OUT_OF_STOCK；
    // 未绑定 D1 的旧流程保持原预检。
    if (!(storeDbAvailable && (isStoreSku || isMembershipSku))) {
      const stock = await readStock(kv, skuId);
      if (stock.length < quantity) {
        throw new ApiError(409, 'OUT_OF_STOCK', '该商品卡密库存不足，请稍后再试');
      }
    }

    const orderNo = generateOrderNo(now);
    const queryToken = randomHex(24);
    const ttlSeconds = getOrderTtlSeconds(env);
    const expiresAt = new Date(nowMs + ttlSeconds * 1000).toISOString();

    // returnUrl 白名单校验（防开放重定向）；默认 `${PUBLIC_SITE_URL}/pay/result/`
    const returnUrl = resolveReturnUrl(env, body.returnUrl, orderNo);

    const mode = getPaymentMode(env);
    const workerBase = resolveWorkerBase(env, request);
    const payRedirectUrl = `${workerBase}/api/orders/pay?orderNo=${encodeURIComponent(orderNo)}&token=${encodeURIComponent(queryToken)}`;
    const notifyUrl = resolveNotifyUrl(env, request);
    const subject = sanitizeText(`电商策库-${finalSkuTitle}`, 200);

    let payFormHtml: string;
    if (mode === 'demo') {
      payFormHtml = buildDemoPayFormHtml(workerBase, orderNo, queryToken, finalSkuTitle, amount);
    } else {
      const appId = trimEnv(env.ALIPAY_APP_ID);
      const privateKey = trimEnv(env.ALIPAY_PRIVATE_KEY);
      if (!appId || !privateKey) {
        throw new ApiError(500, 'PAYMENT_NOT_CONFIGURED', '支付服务尚未配置，请联系管理员');
      }
      let params: Record<string, string>;
      try {
        params = await buildPagePayParams({
          appId,
          privateKeyPem: privateKey,
          outTradeNo: orderNo,
          amount,
          subject,
          returnUrl,
          notifyUrl: notifyUrl || undefined,
          timeoutExpress: `${Math.max(1, Math.ceil(ttlSeconds / 60))}m`,
        });
      } catch (error) {
        console.error('构造支付宝 page.pay 签名失败:', error instanceof Error ? error.message : error);
        throw new ApiError(500, 'PAYMENT_SIGN_ERROR', '支付签名配置异常，请联系管理员');
      }
      const gateway = resolveGatewayUrl(env, mode);
      payFormHtml = buildAutoSubmitFormHtml(gateway, params);
    }

    const singleOrderItems = [
      {
        skuId,
        spuId: skuId,
        skuName: finalSkuTitle,
        specLabel: '',
        quantity,
        unitPriceCents,
        originalUnitPriceCents: unitPriceCents,
        memberPriced: memberPricingApplied,
        lineSubtotalCents: productSubtotalCents,
        lineDiscountCents: discountCents,
        lineAmountCents: productFinalCents,
        fulfillmentKind: finalFulfillmentKind,
      },
    ];
    if (bundleMembershipIncluded && membershipPriceCents > 0) {
      singleOrderItems.push({
        skuId: 'store-pro',
        spuId: 'store-pro',
        skuName: '商店年度会员',
        specLabel: '',
        quantity: 1,
        unitPriceCents: membershipPriceCents,
        originalUnitPriceCents: membershipPriceCents,
        memberPriced: false,
        lineSubtotalCents: membershipPriceCents,
        lineDiscountCents: 0,
        lineAmountCents: membershipPriceCents,
        fulfillmentKind: 'membership_annual',
      });
    }
    const orderIdempotent: OrderRecord = {
      orderNo,
      queryToken,
      skuId,
      skuName: finalSkuTitle,
      skuTitle: finalSkuTitle,
      bizType,
      quantity,
      unitPriceCents,
      amountCents: finalCents,
      amount,
      contact,
      isStorePro: effectiveIsStorePro,
      status: 'PENDING',
      createdAt: now.toISOString(),
      expiresAt,
      mode,
      payMethod: PAY_METHOD_PAGE_PAY,
      returnUrl,
      notifyUrl: notifyUrl || undefined,
      instructions: resolveOrderInstructions({
        skuId,
        bizType,
        isStorePro: effectiveIsStorePro,
        instructions: legacySkuItem?.instructions || (explicitDynamic ? explicitDynamic.description : '') || '',
      }),
      items: singleOrderItems.map((item) => ({ ...item, name: item.skuName })),
      itemCount: singleOrderItems.length,
      checkoutSource: 'single',
      userId: session?.userId,
      discountCents,
      pricingTier,
      quotaFallbackReason,
      bundleMembershipIncluded,
    };
    const order: OrderRecord = orderIdempotent;

    let couponRedeemed = false;
    if (appliedCouponCode) {
      const redeemed = await redeemCouponAtomic(env, appliedCouponCode, now.toISOString());
      if (!redeemed) {
        throw new ApiError(409, 'COUPON_EXHAUSTED', '优惠券使用次数已达上限');
      }
      couponRedeemed = true;
    }
    try {
      await saveOrder(kv, order, ttlSeconds);
    } catch (error) {
      if (couponRedeemed) {
        await releaseCouponRedemption(env, appliedCouponCode, new Date().toISOString());
      }
      throw error;
    }

    if (isStoreSku && storeDbAvailable) {
      try {
        await registerOnlineStoreOrder(env, order, {
          memberProofOrderId: bundleMembershipIncluded ? orderNo : memberProofOrderId,
          memberPricingApplied: skuId === 'store-pro' ? false : memberPricingApplied,
          membershipId: bundleMembershipIncluded ? orderNo : identity.membershipId,
          bundleMembershipIncluded,
          quotaFallbackReason,
          fulfillmentKind: finalFulfillmentKind,
          bundleTargetSku: finalBundleTargetSku,
          subtotalCents,
          discountCents,
          couponCode: appliedCouponCode,
          accountInfo,
          orderAccess,
          items: singleOrderItems,
          userId: session?.userId ?? null,
          checkoutSource: 'single',
        });
      } catch (error) {
        try {
          await kv.delete(orderKey(orderNo));
        } catch {
          // 清理失败不覆盖原始错误
        }
        if (couponRedeemed) {
          await releaseCouponRedemption(env, appliedCouponCode, new Date().toISOString());
        }
        if (error instanceof ApiError) throw error;
        console.error('登记 D1 商店订单失败:', error instanceof Error ? error.message : error);
        throw new ApiError(500, 'STORE_PERSIST_FAILED', '订单保存失败，请稍后重试');
      }
    }

    let quotaAfter: MemberQuotaSummary | undefined;
    if (quotaBefore) {
      const limits = { monthlyLimit: quotaBefore.monthlyLimit, annualLimit: quotaBefore.annualLimit };
      quotaAfter = memberPricingApplied
        ? buildQuotaSummary(quotaBefore.monthlyUsed + 1, quotaBefore.annualUsed + 1, limits)
        : quotaBefore;
    } else if (bundleMembershipIncluded) {
      const limits = await getMemberQuotaLimits(env);
      quotaAfter = buildQuotaSummary(1, 1, limits);
    }

    const responseBody: Record<string, unknown> = {
      ok: true,
      orderNo,
      queryToken,
      skuId,
      skuTitle: finalSkuTitle,
      skuName: finalSkuTitle,
      bizType,
      quantity,
      unitPrice: formatCents(unitPriceCents),
      amount,
      amountCents: finalCents,
      status: 'PENDING',
      mode,
      payMethod: PAY_METHOD_PAGE_PAY,
      payRedirectUrl,
      payFormHtml,
      returnUrl,
      expiresAt,
      isStorePro: effectiveIsStorePro,
      pricingTier,
      quotaFallbackReason,
      bundleMembershipIncluded,
      totalCents: finalCents,
      itemCount: singleOrderItems.length,
      items: buildPublicOrderItemsFromInput(singleOrderItems),
    };
    if (membershipPriceCents > 0) {
      responseBody.membershipPriceCents = membershipPriceCents;
      responseBody.subtotalCents = subtotalCents;
      responseBody.subtotal = formatCents(subtotalCents);
    }
    if (quotaAfter) {
      responseBody.quota = quotaAfter;
    }
    if (appliedCouponCode) {
      responseBody.subtotalCents = subtotalCents;
      responseBody.subtotal = formatCents(subtotalCents);
      responseBody.discountCents = discountCents;
      responseBody.discount = formatCents(discountCents);
      responseBody.couponCode = appliedCouponCode;
    }
    return jsonResponse(responseBody);
  };

  if (identity.recognized && identity.membershipId) {
    return withKeyLock(`member-quota:${identity.membershipId}`, executeOnlineOrderCreation);
  }
  return executeOnlineOrderCreation();
}

/** GET /api/orders/pay：校验 orderNo + queryToken 后输出支付宝收银台自动提交表单（或 demo 演示确认页） */
async function handlePayPage(request: Request, env: Env): Promise<Response> {
  const kv = requireKv(env);
  const url = new URL(request.url);
  const orderNo = sanitizeText(url.searchParams.get('orderNo') ?? '', 64);
  const token = sanitizeText(url.searchParams.get('token') ?? url.searchParams.get('queryToken') ?? '', 128);
  if (!orderNo || !token) {
    throw new ApiError(400, 'MISSING_PARAMS', '缺少 orderNo 或 token');
  }
  if (!VALID_ORDER_NO.test(orderNo)) {
    throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
  }
  const order = await getOrder(kv, orderNo);
  if (!order) {
    throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
  }
  if (!safeEqual(token, order.queryToken)) {
    throw new ApiError(403, 'FORBIDDEN', '查询令牌不正确');
  }

  const finalReturnUrl = order.returnUrl || appendOrderNo(buildDefaultReturnBase(env), order.orderNo);

  if (order.status === 'PAID' || order.status === 'PAID_WAIT_RESTOCK' || order.status === 'REFUNDED') {
    return htmlRedirect(finalReturnUrl);
  }
  if (order.status === 'CLOSED') {
    return htmlResponse(buildMessagePageHtml('订单已关闭', '该订单已关闭，请返回重新下单。', finalReturnUrl), 409);
  }
  if (order.status === 'PENDING') {
    const expiresMs = Date.parse(order.expiresAt);
    if (Number.isFinite(expiresMs) && Date.now() >= expiresMs) {
      return htmlResponse(
        buildMessagePageHtml('订单已过期', '订单已超过支付时限，请返回重新下单。', finalReturnUrl),
        410
      );
    }
  }

  if (order.mode === 'demo') {
    if (isProductionEnvironment(env)) {
      throw new ApiError(403, 'DEMO_DISABLED', '生产环境已禁用演示支付');
    }
    return htmlResponse(buildDemoPayPageHtml(order, token, finalReturnUrl));
  }

  const effectiveMode = getPaymentMode(env);
  if (effectiveMode === 'demo') {
    throw new ApiError(503, 'PAYMENT_NOT_CONFIGURED', '支付服务尚未配置，无法唤起支付宝收银台');
  }
  const appId = trimEnv(env.ALIPAY_APP_ID);
  const privateKey = trimEnv(env.ALIPAY_PRIVATE_KEY);
  if (!appId || !privateKey) {
    throw new ApiError(503, 'PAYMENT_NOT_CONFIGURED', '支付服务尚未配置，无法唤起支付宝收银台');
  }
  const gatewayMode: 'sandbox' | 'production' = order.mode === 'sandbox' ? 'sandbox' : 'production';
  const gateway = resolveGatewayUrl(env, gatewayMode);
  const notifyUrl = order.notifyUrl || resolveNotifyUrl(env, request);
  const skuTitle = order.skuTitle || order.skuName;
  const ttlSeconds = getOrderTtlSeconds(env);

  let params: Record<string, string>;
  try {
    params = await buildPagePayParams({
      appId,
      privateKeyPem: privateKey,
      outTradeNo: order.orderNo,
      amount: order.amount,
      subject: sanitizeText(`电商策库-${skuTitle}`, 200),
      returnUrl: finalReturnUrl,
      notifyUrl: notifyUrl || undefined,
      timeoutExpress: `${Math.max(1, Math.ceil(ttlSeconds / 60))}m`,
    });
  } catch (error) {
    console.error('构造支付宝 page.pay 表单失败:', error instanceof Error ? error.message : error);
    throw new ApiError(500, 'PAYMENT_SIGN_ERROR', '支付签名配置异常，请联系管理员');
  }
  return htmlResponse(buildAutoSubmitFormHtml(gateway, params));
}

/** 模拟支付公共逻辑（demo-confirm 与旧版 mock-pay 复用）；仅在 demo 模式下可用 */
async function performDemoPay(
  request: Request,
  env: Env,
  options: { tradePrefix: string; allowFormRedirect: boolean },
  ctx?: WaitUntilLike
): Promise<Response> {
  if (isProductionEnvironment(env) || getPaymentMode(env) !== 'demo') {
    throw new ApiError(403, 'DEMO_DISABLED', '生产环境或非演示模式下禁止模拟支付成功');
  }
  const kv = requireKv(env);
  const contentType = (request.headers.get('Content-Type') || '').toLowerCase();
  let orderNo = '';
  let token = '';
  let wantsRedirect = false;

  if (options.allowFormRedirect && contentType.includes('application/x-www-form-urlencoded')) {
    const form = new URLSearchParams(await request.text());
    orderNo = sanitizeText(form.get('orderNo') ?? '', 64);
    token = sanitizeText(form.get('token') ?? form.get('queryToken') ?? '', 128);
    wantsRedirect = true;
  } else {
    const body = asObject(await readJsonBody(request));
    orderNo = sanitizeText(body.orderNo, 64);
    token = sanitizeText(body.token ?? body.queryToken, 128);
    if (options.allowFormRedirect) {
      const accept = (request.headers.get('Accept') || '').toLowerCase();
      wantsRedirect = accept.includes('text/html');
    }
  }

  if (!orderNo || !token) {
    throw new ApiError(400, 'MISSING_PARAMS', '缺少 orderNo 或 token');
  }
  const order = await getOrder(kv, orderNo);
  if (!order) {
    throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
  }
  if (!safeEqual(token, order.queryToken)) {
    throw new ApiError(403, 'FORBIDDEN', '查询令牌不正确');
  }
  if (order.mode !== 'demo') {
    throw new ApiError(409, 'MODE_MISMATCH', '该订单不是演示订单，不能模拟支付');
  }
  if (order.status === 'PENDING') {
    const expiresMs = Date.parse(order.expiresAt);
    if (Number.isFinite(expiresMs) && Date.now() >= expiresMs) {
      throw new ApiError(409, 'ORDER_EXPIRED', '订单已超过支付时限，请重新下单');
    }
  } else if (order.status === 'CLOSED') {
    throw new ApiError(409, 'ORDER_CLOSED', '订单已关闭');
  }

  const updated =
    order.status === 'PENDING'
      ? await fulfillOrder(
          env,
          orderNo,
          {
            tradeNo: `${options.tradePrefix}-${orderNo}`,
            paidAmountCents: order.amountCents,
            source: 'demo',
          },
          ctx
        )
      : order;

  if (wantsRedirect) {
    const target = updated.returnUrl || appendOrderNo(buildDefaultReturnBase(env), updated.orderNo);
    return htmlRedirect(target, 303);
  }
  return jsonResponse(buildPublicOrderView(updated));
}

/** POST /api/orders/demo-confirm：仅 demo 模式允许，生产/沙箱模式返回 403 */
async function handleDemoConfirm(
  request: Request,
  env: Env,
  ctx?: WaitUntilLike
): Promise<Response> {
  if (isProductionEnvironment(env) || getPaymentMode(env) !== 'demo') {
    throw new ApiError(403, 'DEMO_DISABLED', '仅演示模式（demo）下允许模拟支付确认');
  }
  return performDemoPay(request, env, { tradePrefix: 'DEMO', allowFormRedirect: true }, ctx);
}

/** POST /api/orders/mock-pay：旧版接口兼容别名，仅 demo 模式可用；其他模式保持旧版 404 MOCK_DISABLED */
async function handleMockPay(
  request: Request,
  env: Env,
  ctx?: WaitUntilLike
): Promise<Response> {
  if (isProductionEnvironment(env) || getPaymentMode(env) !== 'demo') {
    throw new ApiError(404, 'MOCK_DISABLED', '离线模拟支付未启用');
  }
  return performDemoPay(request, env, { tradePrefix: 'MOCK', allowFormRedirect: false }, ctx);
}

async function handleOrderStatus(
  request: Request,
  env: Env,
  ctx?: WaitUntilLike
): Promise<Response> {
  const kv = requireKv(env);
  const url = new URL(request.url);
  const orderNo = sanitizeText(url.searchParams.get('orderNo') ?? '', 64);
  const token = sanitizeText(url.searchParams.get('token') ?? url.searchParams.get('queryToken') ?? '', 128);
  if (!orderNo || !token) {
    throw new ApiError(400, 'MISSING_PARAMS', '缺少 orderNo 或 token');
  }
  const order = await getOrder(kv, orderNo);
  if (!order) {
    throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
  }
  if (!safeEqual(token, order.queryToken)) {
    throw new ApiError(403, 'FORBIDDEN', '查询令牌不正确');
  }

  let current = order;
  if (
    current.status === 'PENDING' &&
    (current.mode === 'sandbox' || current.mode === 'production') &&
    getPaymentMode(env) !== 'demo'
  ) {
    current = await queryAlipayAndSync(env, current, ctx);
  }
  let fulfillmentStatus: string | undefined;
  if (isStoreDbEnabled(env) && current.bizType === 'store') {
    try {
      const lineRows = await loadOrderItemsSafe(env, current.orderNo);
      if (lineRows.length > 0) {
        const revealCodes = current.status === 'PAID';
        current = {
          ...current,
          items: lineRows.map((row) => ({
            lineNo: Number(row.line_no),
            skuId: String(row.sku_id),
            spuId: String(row.spu_id || row.sku_id),
            name: String(row.sku_name),
            skuName: String(row.sku_name),
            specLabel: String(row.spec_label || ''),
            quantity: Number(row.quantity),
            unitPriceCents: Number(row.unit_price_cents),
            originalUnitPriceCents: Number(row.original_unit_price_cents ?? row.unit_price_cents),
            memberPriced: Number(row.member_priced) === 1,
            lineSubtotalCents: Number(row.line_subtotal_cents),
            lineDiscountCents: Number(row.line_discount_cents),
            lineAmountCents: Number(row.line_amount_cents),
            fulfillmentKind: String(row.fulfillment_kind || ''),
            fulfillmentStatus: String(row.fulfillment_status || ''),
            ...(revealCodes && row.fulfillment_status !== 'REVOKED'
              ? {
                  deliveryCode: row.delivery_code || undefined,
                  voucherCode: row.voucher_code || undefined,
                  deliveredAt: row.delivered_at || undefined,
                }
              : {}),
          })),
        };
        fulfillmentStatus = rollupOrderFulfillmentStatus(
          lineRows.map((row) => String(row.fulfillment_status))
        );
      }
    } catch {
      // D1 行读取失败时保持 KV 镜像视图
    }
  }
  const view = buildPublicOrderView(current);
  if (fulfillmentStatus) view.fulfillmentStatus = fulfillmentStatus;
  return jsonResponse(view);
}

async function handleAlipayNotify(
  request: Request,
  env: Env,
  ctx?: WaitUntilLike
): Promise<Response> {
  try {
    const rawBody = await request.text();
    const params = parseNotifyForm(rawBody);
    const publicKey = trimEnv(env.ALIPAY_PUBLIC_KEY);
    const expectedAppId = trimEnv(env.ALIPAY_APP_ID);
    if (!publicKey || !expectedAppId) {
      console.error('支付宝异步通知缺少 ALIPAY_PUBLIC_KEY 或 ALIPAY_APP_ID 配置');
      return textResponse('failure', 400);
    }
    if (!params.sign || !params.sign_type) {
      return textResponse('failure', 400);
    }
    const verified = await verifyAlipayNotify(params, publicKey);
    if (!verified) {
      return textResponse('failure', 400);
    }
    if (params.app_id !== expectedAppId) {
      return textResponse('failure', 400);
    }
    const expectedSeller = trimEnv(env.ALIPAY_SELLER_ID);
    if (expectedSeller && params.seller_id !== expectedSeller) {
      return textResponse('failure', 400);
    }
    if (params.trade_status !== 'TRADE_SUCCESS' && params.trade_status !== 'TRADE_FINISHED') {
      return textResponse('failure', 400);
    }
    const orderNo = sanitizeText(params.out_trade_no ?? '', 64);
    if (!orderNo || !VALID_ORDER_NO.test(orderNo)) {
      return textResponse('failure', 400);
    }
    const kv = requireKv(env);
    const order = await getOrder(kv, orderNo);
    if (!order) {
      return textResponse('failure', 400);
    }
    if (order.mode === 'demo') {
      // 演示订单不接受真实支付宝通知
      return textResponse('failure', 400);
    }
    const paidCents = parseAmountToCents(params.total_amount ?? '');
    if (paidCents === null || paidCents !== order.amountCents) {
      return textResponse('failure', 400);
    }

    // 幂等：已支付 / 待补发订单重复通知时直接返回 success，不重复扣库存
    if (order.status === 'PAID' || order.status === 'PAID_WAIT_RESTOCK') {
      if (isStoreDbEnabled(env) && order.bizType === 'store' && (await storeOrderExists(env, orderNo))) {
        await markStoreOrderPaid(
          env,
          orderNo,
          {
            tradeNo: params.trade_no ? sanitizeText(params.trade_no, 128) : undefined,
            paidAmountCents: paidCents,
            source: 'alipay_notify',
          },
          ctx
        );
        await syncKvOrderFromStore(env, orderNo);
      }
      return textResponse('success');
    }
    if (order.status === 'CLOSED' || order.status === 'REFUNDED') {
      return textResponse('failure', 400);
    }

    await fulfillOrder(
      env,
      orderNo,
      {
        tradeNo: params.trade_no ? sanitizeText(params.trade_no, 128) : undefined,
        paidAmountCents: paidCents,
        source: 'alipay_notify',
      },
      ctx
    );
    return textResponse('success');
  } catch (error) {
    console.error('处理支付宝异步通知异常:', error instanceof Error ? error.message : error);
    return textResponse('failure', 400);
  }
}

/* -------------------------------------------------------------------------- */
/* 管理员：退款 / 退款查询 / 关单                                               */
/* -------------------------------------------------------------------------- */

function getRealGatewayContext(env: Env, order: OrderRecord): {
  gatewayMode: 'sandbox' | 'production';
  appId: string;
  privateKey: string;
  publicKey: string;
  gateway: string;
} {
  if (getPaymentMode(env) === 'demo') {
    throw new ApiError(503, 'PAYMENT_NOT_CONFIGURED', '未配置支付宝凭证，无法对真实订单执行该操作');
  }
  const appId = trimEnv(env.ALIPAY_APP_ID);
  const privateKey = trimEnv(env.ALIPAY_PRIVATE_KEY);
  if (!appId || !privateKey) {
    throw new ApiError(503, 'PAYMENT_NOT_CONFIGURED', '未配置支付宝凭证，无法对真实订单执行该操作');
  }
  const gatewayMode: 'sandbox' | 'production' = order.mode === 'sandbox' ? 'sandbox' : 'production';
  return {
    gatewayMode,
    appId,
    privateKey,
    publicKey: trimEnv(env.ALIPAY_PUBLIC_KEY),
    gateway: resolveGatewayUrl(env, gatewayMode),
  };
}

/** POST /api/admin/orders/refund：调用 alipay.trade.refund，并更新订单退款记录 */
async function handleAdminRefund(request: Request, env: Env): Promise<Response> {
  await requireAdminWithRateLimit(request, env);
  const kv = requireKv(env);
  const body = asObject(await readJsonBody(request));
  const orderNo = sanitizeText(body.orderNo, 64);
  if (!orderNo || !VALID_ORDER_NO.test(orderNo)) {
    throw new ApiError(400, 'MISSING_ORDER_NO', '缺少合法的 orderNo');
  }
  const reason = sanitizeText(body.reason ?? body.refundReason ?? '', 256);
  const rawAmount = body.refundAmount !== undefined ? body.refundAmount : body.amount;
  const explicitOutRequestNo = sanitizeText(body.outRequestNo ?? '', 64);
  if (explicitOutRequestNo && !VALID_OUT_REQUEST_NO.test(explicitOutRequestNo)) {
    throw new ApiError(400, 'INVALID_OUT_REQUEST_NO', 'outRequestNo 格式不合法');
  }

  return withKeyLock(`order:${orderNo}`, async () => {
    const order = await getOrder(kv, orderNo);
    if (!order) {
      // 人工接单只有 D1 记录、无 KV 订单：回退到 D1 人工订单退款登记（线下退款，撤销年卡权益）
      if (isStoreDbEnabled(env)) {
        const manualResult = await refundManualStoreOrder(env, {
          orderId: orderNo,
          rawAmount,
          reason,
          explicitOutRequestNo,
        });
        return jsonResponse(manualResult);
      }
      throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
    }
    const paidCents = typeof order.paidAmountCents === 'number' ? order.paidAmountCents : order.amountCents;
    const refundedCents = order.refundedAmountCents ?? 0;
    const remainingCents = paidCents - refundedCents;

    // 幂等重放优先于状态/剩余可退校验：同 outRequestNo 已成功登记则返回原回执（含全额退款后 REFUNDED）
    if (explicitOutRequestNo) {
      const existing = (order.refunds ?? []).find((item) => item.outRequestNo === explicitOutRequestNo);
      if (existing) {
        // 幂等重放：若此前已全额退款但撤销未完成（异常中断），补做会员卡密撤销（幂等）
        if (order.status === 'REFUNDED' && isMembershipOrder(order) && isMembershipDbEnabled(env)) {
          await revokeMembershipCodeForOrder(env, {
            orderId: orderNo,
            reason: reason || existing.reason || '订单全额退款，自动撤销激活卡密',
            revokedAt: existing.updatedAt || undefined,
          });
        }
        return jsonResponse({
          ok: true,
          orderNo,
          outRequestNo: explicitOutRequestNo,
          refundAmount: existing.amount,
          refundedAmount: formatCents(order.refundedAmountCents ?? 0),
          remainingRefundable: formatCents(Math.max(0, remainingCents)),
          refundStatus: existing.status,
          fundChange: existing.fundChange || '',
          status: order.status,
          idempotent: true,
          refund: existing,
        });
      }
    }

    if (order.status !== 'PAID' && order.status !== 'PAID_WAIT_RESTOCK') {
      throw new ApiError(409, 'ORDER_NOT_REFUNDABLE', '仅已支付订单可申请退款');
    }
    if (remainingCents <= 0) {
      throw new ApiError(409, 'ALREADY_REFUNDED', '订单已全额退款');
    }

    let amountCents: number;
    if (rawAmount === undefined || rawAmount === null || rawAmount === '') {
      amountCents = remainingCents;
    } else {
      const parsed = parseAmountToCents(rawAmount);
      if (parsed === null || parsed <= 0) {
        throw new ApiError(400, 'INVALID_REFUND_AMOUNT', '退款金额必须为大于 0 且最多两位小数的数值');
      }
      amountCents = parsed;
    }
    if (amountCents > remainingCents) {
      throw new ApiError(
        400,
        'REFUND_AMOUNT_EXCEEDED',
        `退款金额不能超过剩余可退金额 ${formatCents(remainingCents)}`
      );
    }
    const refundAmount = formatCents(amountCents);

    let outRequestNo = explicitOutRequestNo;
    if (!outRequestNo) {
      outRequestNo = `RF${orderNo}${randomHex(3).toUpperCase()}`;
    }

    let fundChange = 'Y';
    let refundFee = refundAmount;
    let refundTradeNo = order.tradeNo || '';
    let refundStatus: RefundStatus = 'SUCCESS';

    if (order.mode !== 'demo') {
      const ctx = getRealGatewayContext(env, order);
      let params: Record<string, string>;
      try {
        params = await buildRefundParams({
          appId: ctx.appId,
          privateKeyPem: ctx.privateKey,
          outTradeNo: orderNo,
          refundAmount,
          outRequestNo,
          reason: reason || undefined,
        });
      } catch (error) {
        console.error('构造 alipay.trade.refund 参数失败:', error instanceof Error ? error.message : error);
        throw new ApiError(500, 'PAYMENT_SIGN_ERROR', '支付签名配置异常，请联系管理员');
      }
      let raw;
      try {
        raw = await postAlipayGateway(ctx.gateway, params, 'alipay.trade.refund');
      } catch (error) {
        console.error('调用 alipay.trade.refund 失败:', error instanceof Error ? error.message : error);
        throw new ApiError(502, 'ALIPAY_GATEWAY_ERROR', '无法连接支付宝网关，请稍后重试');
      }
      const node = raw.node;
      if (!node) {
        throw new ApiError(502, 'ALIPAY_REFUND_FAILED', '支付宝退款响应异常');
      }
      if (String(node.code ?? '') !== '10000') {
        const why = sanitizeText(node.sub_msg || node.msg || '支付宝退款失败', 160);
        throw new ApiError(502, 'ALIPAY_REFUND_FAILED', `支付宝退款失败：${why}`);
      }
      const signValid = ctx.publicKey
        ? await verifyAlipayResponseSign(raw.rawText, raw.nodeKey, raw.sign, ctx.publicKey)
        : false;
      if (!signValid) {
        throw new ApiError(502, 'ALIPAY_RESPONSE_SIGN_INVALID', '支付宝退款响应验签失败');
      }
      fundChange = sanitizeText(node.fund_change ?? 'Y', 4) || 'Y';
      refundFee = sanitizeText(node.refund_fee ?? refundAmount, 20) || refundAmount;
      refundTradeNo = sanitizeText(node.trade_no ?? refundTradeNo, 128) || refundTradeNo;
      // 支付宝退款同步返回成功通常 fund_change=Y；fund_change=N 视为处理中，等待退款查询确认
      refundStatus = fundChange === 'N' ? 'PROCESSING' : 'SUCCESS';
    }

    const nowIso = new Date().toISOString();
    const record: RefundRecord = {
      outRequestNo,
      amount: refundAmount,
      amountCents,
      reason,
      status: refundStatus,
      fundChange,
      refundFee,
      tradeNo: refundTradeNo,
      mode: order.mode,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const newRefundedCents = refundedCents + (refundStatus === 'SUCCESS' ? amountCents : 0);
    const updated: OrderRecord = {
      ...order,
      refunds: [...(order.refunds ?? []), record],
      refundedAmountCents: newRefundedCents,
      status: refundStatus === 'SUCCESS' && newRefundedCents >= paidCents ? 'REFUNDED' : order.status,
    };
    await saveOrder(
      kv,
      updated,
      updated.status === 'REFUNDED' ? REFUNDED_ORDER_RETENTION_SECONDS : DEFAULT_ORDER_RETENTION_SECONDS
    );

    if (refundStatus === 'SUCCESS' && isStoreDbEnabled(env)) {
      await onLegacyStoreOrderRefund(env, {
        orderId: orderNo,
        amountCents,
        refundedAmountCents: newRefundedCents,
        full: updated.status === 'REFUNDED',
        outRequestNo,
        reason,
      });
    }

    // 主站会员订单：仅全额退款时自动撤销 D1 激活码；部分退款不撤销
    if (
      refundStatus === 'SUCCESS' &&
      updated.status === 'REFUNDED' &&
      isMembershipOrder(updated) &&
      isMembershipDbEnabled(env)
    ) {
      await revokeMembershipCodeForOrder(env, {
        orderId: orderNo,
        reason: reason || '订单全额退款，自动撤销激活卡密',
        revokedAt: nowIso,
      });
    }

    return jsonResponse({
      ok: true,
      orderNo,
      outRequestNo,
      refundAmount,
      refundedAmount: formatCents(newRefundedCents),
      remainingRefundable: formatCents(Math.max(0, paidCents - newRefundedCents)),
      refundStatus,
      fundChange,
      status: updated.status,
      mode: updated.mode,
      refund: record,
    });
  });
}

/** GET /api/admin/orders/refund-query?orderNo=&outRequestNo=：调用 alipay.trade.fastpay.refund.query */
async function handleAdminRefundQuery(request: Request, env: Env): Promise<Response> {
  await requireAdminWithRateLimit(request, env);
  const kv = requireKv(env);
  const url = new URL(request.url);
  const orderNo = sanitizeText(url.searchParams.get('orderNo') ?? '', 64);
  const outRequestNo = sanitizeText(
    url.searchParams.get('outRequestNo') ?? url.searchParams.get('out_request_no') ?? '',
    64
  );
  if (!orderNo || !VALID_ORDER_NO.test(orderNo)) {
    throw new ApiError(400, 'MISSING_ORDER_NO', '缺少合法的 orderNo');
  }
  if (!outRequestNo) {
    throw new ApiError(400, 'MISSING_OUT_REQUEST_NO', '缺少 outRequestNo');
  }
  if (!VALID_OUT_REQUEST_NO.test(outRequestNo)) {
    throw new ApiError(400, 'INVALID_OUT_REQUEST_NO', 'outRequestNo 格式不合法');
  }
  const order = await getOrder(kv, orderNo);
  if (!order) {
    throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
  }
  const stored = (order.refunds ?? []).find((item) => item.outRequestNo === outRequestNo) ?? null;

  if (order.mode === 'demo') {
    if (!stored) {
      return jsonResponse({
        ok: true,
        orderNo,
        outRequestNo,
        found: false,
        refundStatus: 'NOT_FOUND',
        mode: 'demo',
        orderStatus: order.status,
        message: '未找到对应退款记录',
      });
    }
    return jsonResponse({
      ok: true,
      orderNo,
      outRequestNo,
      found: true,
      refundStatus: stored.status === 'SUCCESS' ? 'REFUND_SUCCESS' : stored.status,
      refundAmount: stored.amount,
      refundFee: stored.refundFee || stored.amount,
      totalAmount: order.amount,
      tradeNo: stored.tradeNo || order.tradeNo || '',
      mode: 'demo',
      orderStatus: order.status,
    });
  }

  const ctx = getRealGatewayContext(env, order);
  let params: Record<string, string>;
  try {
    params = await buildRefundQueryParams({
      appId: ctx.appId,
      privateKeyPem: ctx.privateKey,
      outTradeNo: orderNo,
      outRequestNo,
    });
  } catch (error) {
    console.error('构造 alipay.trade.fastpay.refund.query 参数失败:', error instanceof Error ? error.message : error);
    throw new ApiError(500, 'PAYMENT_SIGN_ERROR', '支付签名配置异常，请联系管理员');
  }
  let raw;
  try {
    raw = await postAlipayGateway(ctx.gateway, params, 'alipay.trade.fastpay.refund.query');
  } catch (error) {
    console.error('调用 alipay.trade.fastpay.refund.query 失败:', error instanceof Error ? error.message : error);
    throw new ApiError(502, 'ALIPAY_GATEWAY_ERROR', '无法连接支付宝网关，请稍后重试');
  }
  const node = raw.node;
  if (!node) {
    throw new ApiError(502, 'ALIPAY_REFUND_QUERY_FAILED', '支付宝退款查询响应异常');
  }
  const code = String(node.code ?? '');
  if (code === '40004' && String(node.sub_code ?? '').includes('ACQ.TRADE_NOT_EXIST')) {
    return jsonResponse({
      ok: true,
      orderNo,
      outRequestNo,
      found: false,
      refundStatus: 'NOT_FOUND',
      orderStatus: order.status,
      mode: order.mode,
      message: '支付宝侧未找到该交易，退款未发生',
    });
  }
  if (code !== '10000') {
    const why = sanitizeText(node.sub_msg || node.msg || '支付宝退款查询失败', 160);
    throw new ApiError(502, 'ALIPAY_REFUND_QUERY_FAILED', `支付宝退款查询失败：${why}`);
  }
  const signValid = ctx.publicKey
    ? await verifyAlipayResponseSign(raw.rawText, raw.nodeKey, raw.sign, ctx.publicKey)
    : false;
  if (!signValid) {
    throw new ApiError(502, 'ALIPAY_RESPONSE_SIGN_INVALID', '支付宝退款查询响应验签失败');
  }

  const refundStatusRaw = sanitizeText(node.refund_status ?? '', 40);
  const refundAmountRaw =
    node.refund_amount !== undefined && node.refund_amount !== null
      ? sanitizeText(String(node.refund_amount), 20)
      : '';
  const refundFeeRaw =
    node.refund_fee !== undefined && node.refund_fee !== null ? sanitizeText(String(node.refund_fee), 20) : '';
  const totalAmountRaw =
    node.total_amount !== undefined && node.total_amount !== null
      ? sanitizeText(String(node.total_amount), 20)
      : order.amount;
  const tradeNoRaw =
    node.trade_no !== undefined && node.trade_no !== null
      ? sanitizeText(String(node.trade_no), 128)
      : order.tradeNo || '';
  const found = refundStatusRaw === 'REFUND_SUCCESS' || Boolean(refundAmountRaw);
  const nextStatus: RefundStatus =
    refundStatusRaw === 'REFUND_SUCCESS' ? 'SUCCESS' : found ? 'PROCESSING' : 'NOT_FOUND';

  let latest = order;
  if (stored) {
    latest = await withKeyLock(`order:${orderNo}`, async () => {
      const fresh = await getOrder(kv, orderNo);
      if (!fresh) return order;
      const refunds = [...(fresh.refunds ?? [])];
      const idx = refunds.findIndex((item) => item.outRequestNo === outRequestNo);
      if (idx < 0) return fresh;
      const prev = refunds[idx];
      if (prev.status === nextStatus && prev.status !== 'PROCESSING') return fresh;
      const nowIso = new Date().toISOString();
      const nextRecord: RefundRecord = {
        ...prev,
        status: nextStatus,
        refundFee: refundFeeRaw || prev.refundFee,
        tradeNo: tradeNoRaw || prev.tradeNo,
        updatedAt: nowIso,
      };
      refunds[idx] = nextRecord;
      let refundedCents = fresh.refundedAmountCents ?? 0;
      if (prev.status !== 'SUCCESS' && nextStatus === 'SUCCESS') {
        refundedCents += prev.amountCents;
      }
      const paidCents = typeof fresh.paidAmountCents === 'number' ? fresh.paidAmountCents : fresh.amountCents;
      const updated: OrderRecord = {
        ...fresh,
        refunds,
        refundedAmountCents: refundedCents,
        status: refundedCents >= paidCents && fresh.status === 'PAID_WAIT_RESTOCK' || refundedCents >= paidCents && fresh.status === 'PAID'
          ? 'REFUNDED'
          : fresh.status,
      };
      await saveOrder(kv, updated, updated.status === 'REFUNDED' ? REFUNDED_ORDER_RETENTION_SECONDS : DEFAULT_ORDER_RETENTION_SECONDS);
      if (prev.status !== 'SUCCESS' && nextStatus === 'SUCCESS' && isStoreDbEnabled(env)) {
        await onLegacyStoreOrderRefund(env, {
          orderId: orderNo,
          amountCents: prev.amountCents,
          refundedAmountCents: refundedCents,
          full: updated.status === 'REFUNDED',
          outRequestNo,
          reason: prev.reason || '',
        });
      }
      // 主站会员订单：退款查询确认全额退款成功时，同步撤销 D1 激活码
      if (
        prev.status !== 'SUCCESS' &&
        nextStatus === 'SUCCESS' &&
        updated.status === 'REFUNDED' &&
        isMembershipOrder(updated) &&
        isMembershipDbEnabled(env)
      ) {
        await revokeMembershipCodeForOrder(env, {
          orderId: orderNo,
          reason: prev.reason || '订单全额退款，自动撤销激活卡密',
          revokedAt: nowIso,
        });
      }
      return updated;
    });
  }

  return jsonResponse({
    ok: true,
    orderNo,
    outRequestNo,
    found,
    refundStatus: refundStatusRaw || (found ? 'PROCESSING' : 'NOT_FOUND'),
    refundAmount: refundAmountRaw,
    refundFee: refundFeeRaw || refundAmountRaw,
    totalAmount: totalAmountRaw,
    tradeNo: tradeNoRaw,
    orderStatus: latest.status,
    mode: order.mode,
  });
}

/** POST /api/admin/orders/close：调用 alipay.trade.close 关闭未支付订单 */
async function handleAdminClose(request: Request, env: Env): Promise<Response> {
  await requireAdminWithRateLimit(request, env);
  const kv = requireKv(env);
  const body = asObject(await readJsonBody(request));
  const orderNo = sanitizeText(body.orderNo, 64);
  if (!orderNo || !VALID_ORDER_NO.test(orderNo)) {
    throw new ApiError(400, 'MISSING_ORDER_NO', '缺少合法的 orderNo');
  }
  const closeReason = sanitizeText(body.reason, 256);

  return withKeyLock(`order:${orderNo}`, async () => {
    const order = await getOrder(kv, orderNo);
    if (!order) {
      // D1 人工订单不在 KV 中：回退到 D1 人工订单关闭（仅 PENDING 可关，已支付拒绝）
      if (isStoreDbEnabled(env)) {
        const closedManual = await closeManualStoreOrder(env, { orderId: orderNo, reason: closeReason });
        if (closedManual) return jsonResponse(closedManual);
      }
      throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
    }
    if (order.status === 'PAID' || order.status === 'PAID_WAIT_RESTOCK' || order.status === 'REFUNDED') {
      throw new ApiError(409, 'ORDER_PAID', '已支付订单不能关闭，请使用退款接口');
    }
    if (order.status === 'CLOSED') {
      return jsonResponse({
        ok: true,
        orderNo,
        status: 'CLOSED',
        closedAt: order.closedAt || '',
        alreadyClosed: true,
        mode: order.mode,
      });
    }

    if (order.mode !== 'demo') {
      const ctx = getRealGatewayContext(env, order);
      let params: Record<string, string>;
      try {
        params = await buildCloseParams({
          appId: ctx.appId,
          privateKeyPem: ctx.privateKey,
          outTradeNo: orderNo,
        });
      } catch (error) {
        console.error('构造 alipay.trade.close 参数失败:', error instanceof Error ? error.message : error);
        throw new ApiError(500, 'PAYMENT_SIGN_ERROR', '支付签名配置异常，请联系管理员');
      }
      let raw;
      try {
        raw = await postAlipayGateway(ctx.gateway, params, 'alipay.trade.close');
      } catch (error) {
        console.error('调用 alipay.trade.close 失败:', error instanceof Error ? error.message : error);
        throw new ApiError(502, 'ALIPAY_GATEWAY_ERROR', '无法连接支付宝网关，请稍后重试');
      }
      const node = raw.node;
      if (!node) {
        throw new ApiError(502, 'ALIPAY_CLOSE_FAILED', '支付宝关单响应异常');
      }
      const code = String(node.code ?? '');
      const subCode = String(node.sub_code ?? '');
      // 买家尚未打开收银台时支付宝侧无交易，按已关单处理，允许关闭本地待支付单；
      // 真实签名错误（isv.invalid-signature）/网络错误仍走下方 502 fail-closed。
      const notExist = code === '40004' && subCode === 'ACQ.TRADE_NOT_EXIST';
      if (code !== '10000' && !notExist) {
        const why = sanitizeText(node.sub_msg || node.msg || '支付宝关单失败', 160);
        throw new ApiError(502, 'ALIPAY_CLOSE_FAILED', `支付宝关单失败：${why}`);
      }
      if (code === '10000') {
        const signValid = ctx.publicKey
          ? await verifyAlipayResponseSign(raw.rawText, raw.nodeKey, raw.sign, ctx.publicKey)
          : false;
        if (!signValid) {
          throw new ApiError(502, 'ALIPAY_RESPONSE_SIGN_INVALID', '支付宝关单响应验签失败');
        }
      }
    }

    const closedAt = new Date().toISOString();
    const updated: OrderRecord = {
      ...order,
      status: 'CLOSED',
      closedAt,
    };
    await saveOrder(kv, updated, DEFAULT_ORDER_RETENTION_SECONDS);
    if (isStoreDbEnabled(env)) {
      await onLegacyStoreOrderClosed(env, orderNo, closedAt);
    }
    return jsonResponse({
      ok: true,
      orderNo,
      status: 'CLOSED',
      closedAt,
      alreadyClosed: false,
      mode: order.mode,
    });
  });
}

/* -------------------------------------------------------------------------- */
/* 管理员：卡密库存与目录（保持向后兼容）                                        */
/* -------------------------------------------------------------------------- */

function normalizeCodeList(raw: unknown): string[] {
  let list: unknown[];
  if (typeof raw === 'string') {
    list = raw.split(/\r?\n/);
  } else if (Array.isArray(raw)) {
    if (raw.length > MAX_IMPORT_CODES) {
      throw new ApiError(400, 'TOO_MANY_CODES', `单次最多导入 ${MAX_IMPORT_CODES} 条卡密`);
    }
    list = raw;
  } else {
    throw new ApiError(400, 'INVALID_CODES', 'codes 必须为字符串数组或按行分隔的文本');
  }
  if (list.length > MAX_IMPORT_CODES) {
    throw new ApiError(400, 'TOO_MANY_CODES', `单次最多导入 ${MAX_IMPORT_CODES} 条卡密`);
  }
  const normalized: string[] = [];
  for (const entry of list) {
    if (typeof entry !== 'string') {
      throw new ApiError(400, 'INVALID_CODES', '卡密必须为字符串');
    }
    const code = entry.trim();
    if (!code) continue;
    if (code.length > MAX_CODE_LENGTH) {
      throw new ApiError(400, 'CODE_TOO_LONG', `单条卡密长度不能超过 ${MAX_CODE_LENGTH} 字符`);
    }
    normalized.push(code);
  }
  return normalized;
}

interface StockImportEntry {
  skuId: string;
  codes: string[];
}

function parseStockImportBody(body: unknown): StockImportEntry[] {
  if (Array.isArray(body)) {
    return body.map((entry, index) => parseStockImportEntry(entry, index));
  }
  const obj = asObject(body);
  if (Array.isArray(obj.items)) {
    if (obj.items.length === 0) {
      throw new ApiError(400, 'MISSING_ITEMS', 'items 不能为空');
    }
    if (obj.items.length > 100) {
      throw new ApiError(400, 'TOO_MANY_ITEMS', '单次最多导入 100 个 SKU');
    }
    return obj.items.map((entry, index) => parseStockImportEntry(entry, index));
  }
  if (obj.skuId !== undefined || obj.codes !== undefined) {
    return [parseStockImportEntry(obj, 0)];
  }
  throw new ApiError(400, 'MISSING_FIELDS', '请求体需包含 skuId 与 codes');
}

function parseStockImportEntry(entry: unknown, index: number): StockImportEntry {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new ApiError(400, 'INVALID_BODY', `items[${index}] 必须为对象`);
  }
  const obj = entry as Record<string, unknown>;
  const skuId = sanitizeText(obj.skuId, 64);
  if (!skuId || !VALID_SKU_ID.test(skuId)) {
    throw new ApiError(400, 'INVALID_SKU', `items[${index}] 的 skuId 无效`);
  }
  if (obj.codes === undefined) {
    throw new ApiError(400, 'MISSING_CODES', `items[${index}] 缺少 codes`);
  }
  return { skuId, codes: normalizeCodeList(obj.codes) };
}

async function importStockEntry(
  env: Env,
  kv: KVNamespace,
  entry: StockImportEntry
): Promise<{ skuId: string; added: number; duplicates: number; total: number }> {
  return withKeyLock(`stock:${entry.skuId}`, async () => {
    const existing = await readStock(kv, entry.skuId);
    const seen = new Set(existing);
    const addedCodes: string[] = [];
    let duplicates = 0;
    for (const code of entry.codes) {
      if (seen.has(code)) {
        duplicates += 1;
        continue;
      }
      seen.add(code);
      addedCodes.push(code);
    }
    if (addedCodes.length > 0) {
      await writeStock(kv, entry.skuId, existing.concat(addedCodes));
      if (isStoreDbEnabled(env)) {
        await mirrorStockImportToStoreDb(env, entry.skuId, addedCodes);
      }
    }
    return {
      skuId: entry.skuId,
      added: addedCodes.length,
      duplicates,
      total: existing.length + addedCodes.length,
    };
  });
}

async function handleAdminStockImport(request: Request, env: Env): Promise<Response> {
  await requireAdminWithRateLimit(request, env);
  const kv = requireKv(env);
  const body = await readJsonBody(request, 1024 * 1024);
  const entries = parseStockImportBody(body);
  const results = [];
  for (const entry of entries) {
    results.push(await importStockEntry(env, kv, entry));
  }
  if (results.length === 1) {
    return jsonResponse({ ok: true, ...results[0] });
  }
  const added = results.reduce((sum, item) => sum + item.added, 0);
  const duplicates = results.reduce((sum, item) => sum + item.duplicates, 0);
  return jsonResponse({ ok: true, added, duplicates, results });
}

async function handleAdminStockSummary(request: Request, env: Env): Promise<Response> {
  await requireAdminWithRateLimit(request, env);
  const kv = requireKv(env);
  const catalog = await getEffectiveCatalog(kv);
  const stockKeys = await listAllKeys(kv, 'stock:');
  const stocksMap = new Map<string, number>();
  for (const key of stockKeys) {
    const skuId = key.slice('stock:'.length);
    if (!skuId) continue;
    const codes = await readStock(kv, skuId);
    stocksMap.set(skuId, codes.length);
  }
  const threshold = getRestockThreshold(env);
  const known = new Set<string>();
  const stocks: Array<{
    skuId: string;
    name: string;
    bizType: BizType;
    active: boolean;
    remaining: number;
    lowStock: boolean;
  }> = [];
  for (const item of catalog) {
    known.add(item.skuId);
    const remaining = stocksMap.get(item.skuId) ?? 0;
    stocks.push({
      skuId: item.skuId,
      name: item.name,
      bizType: item.bizType,
      active: Boolean(item.active),
      remaining,
      lowStock: remaining <= threshold,
    });
  }
  const extras = Array.from(stocksMap.keys())
    .filter((skuId) => !known.has(skuId))
    .sort();
  for (const skuId of extras) {
    const remaining = stocksMap.get(skuId) ?? 0;
    stocks.push({
      skuId,
      name: skuId,
      bizType: skuId.startsWith('pro-') ? 'membership' : 'store',
      active: false,
      remaining,
      lowStock: remaining <= threshold,
    });
  }

  const orderKeys = await listAllKeys(kv, 'order:');
  const waitRestockOrders: Array<{
    orderNo: string;
    skuId: string;
    skuName: string;
    quantity: number;
    amount: string;
    contact: string;
    paidAt: string;
    createdAt: string;
  }> = [];
  for (const key of orderKeys) {
    const orderNo = key.slice('order:'.length);
    if (!VALID_ORDER_NO.test(orderNo)) continue;
    const order = await getOrder(kv, orderNo);
    if (!order || order.status !== 'PAID_WAIT_RESTOCK') continue;
    waitRestockOrders.push({
      orderNo: order.orderNo,
      skuId: order.skuId,
      skuName: order.skuName,
      quantity: order.quantity,
      amount: order.amount,
      contact: order.contact || '',
      paidAt: order.paidAt || '',
      createdAt: order.createdAt || '',
    });
  }
  waitRestockOrders.sort((a, b) =>
    String(a.paidAt || a.createdAt).localeCompare(String(b.paidAt || b.createdAt))
  );

  const totalCodes = stocks.reduce((sum, item) => sum + item.remaining, 0);
  return jsonResponse({
    ok: true,
    stocks,
    waitRestockOrders,
    restockThreshold: threshold,
    totals: {
      skuCount: stocks.length,
      totalCodes,
      waitRestockCount: waitRestockOrders.length,
    },
    updatedAt: new Date().toISOString(),
  });
}

async function handleAdminCatalogSync(request: Request, env: Env): Promise<Response> {
  await requireAdminWithRateLimit(request, env);
  const kv = requireKv(env);
  const rawBody = await readJsonBody(request, 1024 * 1024);
  let rawItems: unknown;
  let source = 'supplier-monitor';
  let syncedAt = new Date().toISOString();
  if (Array.isArray(rawBody)) {
    rawItems = rawBody;
  } else {
    const obj = asObject(rawBody);
    if (obj.items !== undefined) rawItems = obj.items;
    else if (obj.products !== undefined) rawItems = obj.products;
    else if (obj.catalog !== undefined) rawItems = obj.catalog;
    else if (obj.data !== undefined) rawItems = obj.data;
    if (typeof obj.source === 'string') source = sanitizeText(obj.source, 60) || source;
    if (typeof obj.syncedAt === 'string' && obj.syncedAt.trim()) {
      syncedAt = sanitizeText(obj.syncedAt, 40);
    }
  }
  if (rawItems === undefined) {
    throw new ApiError(400, 'MISSING_ITEMS', '请求体需包含 items 数组');
  }
  let items: CatalogItem[];
  try {
    // 白名单清洗：任何 cost / margin / profit 等字段都会被丢弃，写入 catalog:default
    items = await mergeCatalogForStorage(kv, rawItems);
  } catch (error) {
    throw new ApiError(400, 'INVALID_CATALOG', error instanceof Error ? error.message : '商品目录格式不正确');
  }
  const synced = Array.isArray(rawItems) ? rawItems.length : 0;
  return jsonResponse({
    ok: true,
    synced,
    total: items.length,
    skus: items.map((item) => item.skuId),
    source,
    updatedAt: syncedAt,
  });
}

async function handleAdminFulfill(
  request: Request,
  env: Env,
  ctx?: WaitUntilLike,
  parsedBody?: Record<string, unknown>,
  alreadyAuthorized = false
): Promise<Response> {
  if (!alreadyAuthorized) await requireAdminWithRateLimit(request, env);
  const kv = requireKv(env);
  const body = parsedBody || asObject(await readJsonBody(request));
  const orderNo = sanitizeText(body.orderNo, 64);
  if (!orderNo || !VALID_ORDER_NO.test(orderNo)) {
    throw new ApiError(400, 'MISSING_ORDER_NO', '缺少合法的 orderNo');
  }
  const order = await withKeyLock(`order:${orderNo}`, async () => {
    const current = await getOrder(kv, orderNo);
    if (!current) throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
    if (current.status === 'PENDING') {
      throw new ApiError(409, 'ORDER_NOT_PAID', '订单尚未支付，不能发放卡密');
    }
    if (current.status === 'PAID') return current;
    if (current.status === 'CLOSED' || current.status === 'REFUNDED') {
      throw new ApiError(409, 'ORDER_CLOSED', '订单已关闭或已退款，不能补发卡密');
    }
    // 商店订单（D1 已登记）：补发走 D1 库存池与统一履约状态，避免 KV/D1 双池不一致
    if (isStoreDbEnabled(env) && current.bizType === 'store' && (await storeOrderExists(env, orderNo))) {
      await retryStoreFulfillmentForLegacy(env, orderNo, ctx);
      await syncKvOrderFromStore(env, orderNo);
      const fresh = await getOrder(kv, orderNo);
      if (fresh) return fresh;
      return current;
    }
    // PAID_WAIT_RESTOCK：补货后补发
    return withKeyLock(`stock:${current.skuId}`, async () => {
      const stock = await readStock(kv, current.skuId);
      const paidAt = current.paidAt || new Date().toISOString();
      // 主站会员订单（D1 已绑定）：优先消费 KV 库存并登记 D1，库存为空时自动签发，
      // 不再返回 STILL_OUT_OF_STOCK。
      if (isMembershipOrder(current) && isMembershipDbEnabled(env)) {
        const preferredRaw = stock.length > 0 ? stock[0] : '';
        const row = await issueMembershipCodeForOrder(env, {
          orderId: orderNo,
          skuId: current.skuId,
          issuedAt: paidAt,
          preferredCode: preferredRaw || undefined,
          source: preferredRaw ? 'kv_stock' : 'auto',
        });
        // 与 fulfillOrder 一致：占用一个库存槽位（含演示码/非法码/碰撞码）即移除队首
        const preferredUpper = preferredRaw.trim().toUpperCase();
        const shouldConsumePreferred =
          Boolean(preferredRaw) && (row.source !== 'kv_stock' || row.code === preferredUpper);
        if (shouldConsumePreferred) {
          await writeStock(kv, current.skuId, stock.slice(1));
        }
        const updated: OrderRecord = {
          ...current,
          status: 'PAID',
          activationCode: row.code,
          paidAt,
        };
        await saveOrder(kv, updated, DEFAULT_ORDER_RETENTION_SECONDS);
        return updated;
      }
      if (stock.length < current.quantity) {
        throw new ApiError(
          409,
          'STILL_OUT_OF_STOCK',
          `库存仍不足：需要 ${current.quantity} 条，当前仅剩 ${stock.length} 条`
        );
      }
      const issued = stock.slice(0, current.quantity);
      const remaining = stock.slice(current.quantity);
      await writeStock(kv, current.skuId, remaining);
      const updated: OrderRecord = {
        ...current,
        status: 'PAID',
        activationCode: issued.join('\n'),
        paidAt,
      };
      await saveOrder(kv, updated, DEFAULT_ORDER_RETENTION_SECONDS);
      return updated;
    });
  });
  return jsonResponse(buildPublicOrderView(order));
}

/* -------------------------------------------------------------------------- */
/* 主站会员激活卡密线上兑换                                                     */
/* -------------------------------------------------------------------------- */

/** POST /api/redeem：校验主站会员激活卡密并返回解锁页所需权益信息（重复兑换幂等回显） */
async function handleRedeem(request: Request, env: Env): Promise<Response> {
  const body = asObject(await readJsonBody(request));
  const result = await redeemMembershipCode(env, body.code);
  return jsonResponse(result);
}

/* -------------------------------------------------------------------------- */
/* 健康检查                                                                    */
/* -------------------------------------------------------------------------- */

async function handleHealth(env: Env): Promise<Response> {
  const mode = getPaymentMode(env);
  let catalog: CatalogItem[] = DEFAULT_CATALOG;
  try {
    if (env && env.STORE_KV && typeof env.STORE_KV.get === 'function') {
      catalog = await getEffectiveCatalog(env.STORE_KV);
    }
  } catch {
    catalog = DEFAULT_CATALOG;
  }
  const activeSkuCount = catalog.filter((item) => item.active).length;
  const originConfig = trimEnv(env.ALLOWED_ORIGINS);
  const returnOriginConfig = trimEnv(env.ALLOWED_RETURN_ORIGINS);
  return jsonResponse({
    ok: true,
    service: 'alipay-store-api',
    version: '2.1.0',
    mode,
    gateway: mode === 'demo' ? 'demo' : resolveGatewayUrl(env, mode),
    paymentConfigured: Boolean(trimEnv(env.ALIPAY_APP_ID) && trimEnv(env.ALIPAY_PRIVATE_KEY)),
    payMethod: PAY_METHOD_PAGE_PAY,
    skuCount: catalog.length,
    activeSkuCount,
    notifyUrlConfigured: Boolean(trimEnv(env.ALIPAY_NOTIFY_URL) || trimEnv(env.WORKER_PUBLIC_URL)),
    store: getStoreHealthInfo(env),
    membership: getMembershipHealthInfo(env),
    storeAccountsEnabled: isAccountsEnabled(env),
    cookieMode: getStoreCookieMode(env),
    storePublicSiteUrl: getPublicSiteUrl(env),
    features: {
      cart: true,
      accounts: isAccountsEnabled(env),
      // 使用教程前台与后台入口临时停用；教程数据表与 /api/store/tutorials、/api/admin/tutorials/* 保持兼容
      tutorials: false,
    },
    cors: {
      configured: Boolean(originConfig),
      allowedOrigins: getAllowedOrigins(env),
      returnUrlOrigins: getAllowedReturnOrigins(env),
      returnUrlOriginsConfigured: Boolean(returnOriginConfig),
      publicSiteUrl: getPublicSiteUrl(env),
    },
    time: new Date().toISOString(),
  });
}

const STORE_CONTRACT_PATHS = new Set([
  '/api/store/manual',
  '/api/store/lookup',
  '/api/store/member',
  '/api/admin/orders',
  '/api/admin/fulfill',
  '/api/admin/orders/confirm-paid',
  '/api/admin/orders/start',
  '/api/admin/orders/complete',
  '/api/admin/orders/after-sale',
]);

/** 管理端商店目录 / 媒体 / 优惠券 / 设置接口（全部需 ADMIN_TOKEN + IP 限流 + 来源校验） */
const ADMIN_CATALOG_PATHS = new Set([
  '/api/admin/products/list',
  '/api/admin/products/upsert',
  '/api/admin/products/delete',
  '/api/admin/media/upload',
  '/api/admin/coupons/list',
  '/api/admin/coupons/upsert',
  '/api/admin/coupons/toggle',
  '/api/admin/settings/get',
  '/api/admin/settings/update',
]);

/** 管理端履约动作别名（与 POST /api/admin/fulfill 的 action 等价） */
const ADMIN_FULFILL_ALIAS_ACTIONS: Record<string, 'confirm_paid' | 'start' | 'complete' | 'after_sale'> = {
  '/api/admin/orders/confirm-paid': 'confirm_paid',
  '/api/admin/orders/start': 'start',
  '/api/admin/orders/complete': 'complete',
  '/api/admin/orders/after-sale': 'after_sale',
};

async function routeApi(
  request: Request,
  env: Env,
  pathname: string,
  method: string,
  ctx?: WaitUntilLike
): Promise<Response> {
  if (pathname.startsWith('/api/ai/') || pathname.startsWith('/api/admin/ai/')) {
    return aiApi(request, env, pathname, ctx, {
      refund: async (body) => {
        const refund = await handleAdminRefund(new Request(request.url, {
          method: 'POST', headers: { Authorization: `Bearer ${(env.ADMIN_TOKEN ?? '').trim()}` },
          body: JSON.stringify(body),
        }), env);
        return asObject(await refund.json());
      },
      stock: async (body, dryRun) => {
        const entry = parseStockImportEntry(body, 0);
        if (dryRun) return { skuId: entry.skuId, count: entry.codes.length };
        return importStockEntry(env, requireKv(env), entry);
      },
    });
  }
  if (pathname === '/api/health' && method === 'GET') {
    return handleHealth(env);
  }
  if (pathname === '/api/redeem') {
    if (method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    }
    return handleRedeem(request, env);
  }
  if (pathname === '/api/orders/create' && method === 'POST') {
    return handleCreateOrder(request, env);
  }
  if (pathname === '/api/orders/pay' && method === 'GET') {
    return handlePayPage(request, env);
  }
  if (pathname === '/api/orders/demo-confirm' && method === 'POST') {
    return handleDemoConfirm(request, env, ctx);
  }
  if (pathname === '/api/orders/mock-pay' && method === 'POST') {
    return handleMockPay(request, env, ctx);
  }
  if (pathname === '/api/orders/status' && method === 'GET') {
    return handleOrderStatus(request, env, ctx);
  }
  if (pathname === '/api/store/auth/register') {
    if (method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    const body = asObject(await readJsonBody(request));
    return handleAuthRegister(request, env, body, getClientIp(request));
  }
  if (pathname === '/api/store/auth/login') {
    if (method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    const body = asObject(await readJsonBody(request));
    return handleAuthLogin(request, env, body, getClientIp(request));
  }
  if (pathname === '/api/store/auth/logout') {
    if (method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    return handleAuthLogout(request, env);
  }
  if (pathname === '/api/store/auth/session') {
    if (method !== 'GET') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 GET');
    return handleAuthSession(request, env);
  }
  if (pathname === '/api/store/auth/password/change') {
    if (method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    const body = asObject(await readJsonBody(request));
    return handlePasswordChange(request, env, body, getClientIp(request));
  }
  if (pathname === '/api/store/auth/password/reset/request') {
    if (method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    const body = asObject(await readJsonBody(request));
    return handlePasswordResetRequest(env, body, getClientIp(request));
  }
  if (pathname === '/api/store/auth/password/reset/confirm') {
    if (method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    const body = asObject(await readJsonBody(request));
    return handlePasswordResetConfirm(env, body, getClientIp(request));
  }
  if (pathname === '/api/store/account/orders/claim/email-code') {
    if (method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    return handleClaimEmailCode(request, env, getClientIp(request));
  }
  if (pathname === '/api/store/account/orders/claim') {
    if (method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    const body = asObject(await readJsonBody(request));
    return handleClaimOrders(request, env, body, getClientIp(request));
  }
  if (pathname === '/api/store/account/overview') {
    if (method !== 'GET') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 GET');
    return handleAccountOverview(request, env);
  }
  if (pathname === '/api/store/account/orders') {
    if (method !== 'GET') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 GET');
    return handleAccountOrders(request, env, new URL(request.url));
  }
  const accountOrderDetailMatch = /^\/api\/store\/account\/orders\/([^/]+)$/.exec(pathname);
  if (accountOrderDetailMatch) {
    if (method !== 'GET') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 GET');
    let orderId: string;
    try {
      orderId = decodeURIComponent(accountOrderDetailMatch[1]);
    } catch {
      throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
    }
    return handleAccountOrderDetail(request, env, orderId);
  }
  if (pathname === '/api/store/cart') {
    if (method === 'GET') return handleCartGet(request, env);
    if (method === 'DELETE') return handleCartClear(request, env);
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 GET / DELETE');
  }
  if (pathname === '/api/store/cart/items') {
    if (method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    const body = asObject(await readJsonBody(request));
    return handleCartAdd(request, env, body);
  }
  const cartItemMatch = /^\/api\/store\/cart\/items\/([^/]+)$/.exec(pathname);
  if (cartItemMatch) {
    let rawSkuId: string;
    try {
      rawSkuId = decodeURIComponent(cartItemMatch[1]);
    } catch {
      throw new ApiError(400, 'INVALID_SKU', 'skuId 编码不合法');
    }
    if (method === 'PATCH') {
      const body = asObject(await readJsonBody(request));
      return handleCartUpdate(request, env, rawSkuId, body);
    }
    if (method === 'DELETE') return handleCartDeleteItem(request, env, rawSkuId);
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 PATCH / DELETE');
  }
  if (pathname === '/api/store/cart/merge') {
    if (method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    const body = asObject(await readJsonBody(request));
    return handleCartMerge(request, env, body);
  }
  if (pathname === '/api/store/checkout/quote') {
    if (method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    const quoteBody = asObject(await readJsonBody(request));
    const nowMs = Date.now();
    const session = await getOptionalStoreSession(request, env, nowMs);
    const v2Settings = await getStoreV2Settings(env);
    const includeMembership = parseIncludeMembershipFlag(quoteBody.includeMembership);
    const queryPinInput = extractQueryPinInput(quoteBody);
    let identity: QuoteIdentity;
    if (session) {
      const userMembership = await resolveMembershipForUser(env, session.userId, nowMs);
      const active = userMembership.active && Boolean(userMembership.orderId);
      identity = {
        userId: session.userId,
        memberActive: active,
        membershipId: userMembership.orderId,
        membershipExpiresAt: userMembership.expiresAt,
        source: active ? 'session' : 'none',
      };
    } else {
      const resolved = await resolveStoreMemberIdentityForCheckout(env, quoteBody, {
        skuId: '__multi__',
        queryPinInput,
        includeMembership,
        strictExplicitMemberProofErrorStatus: 403,
        requireProofWhenIsStorePro: false,
        nowMs,
      });
      identity = {
        userId: null,
        memberActive: resolved.recognized && Boolean(resolved.membershipId),
        membershipId: resolved.membershipId,
        membershipExpiresAt: resolved.expiresAt,
        source: resolved.recognized ? (resolved.source === 'none' ? 'none' : resolved.source) : 'none',
      };
    }
    let couponCode = '';
    if (quoteBody.couponCode !== undefined && quoteBody.couponCode !== null && quoteBody.couponCode !== '') {
      if (typeof quoteBody.couponCode !== 'string') {
        throw new ApiError(400, 'COUPON_INVALID', 'couponCode 必须为字符串');
      }
      couponCode = normalizeCouponCode(quoteBody.couponCode);
    }
    const quote = await quoteStoreCheckout(
      env,
      {
        items: parseQuoteItems(quoteBody.items),
        couponCode: couponCode || undefined,
        includeMembership,
        nowMs,
        guestCheckoutEnabled: v2Settings.guestCheckoutEnabled !== false,
        strictCoupon: false,
      },
      identity
    );
    return jsonResponse({
      ok: true,
      quote: toPublicQuote(quote),
      memberOnlyBlocked: quote.items.some((line) => line.reason === 'MEMBER_ONLY'),
    });
  }
  if (pathname === '/api/store/tutorials') {
    if (method !== 'GET') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 GET');
    return jsonResponse(await handlePublicTutorials(env));
  }
  const tutorialDetailMatch = /^\/api\/store\/tutorials\/([^/]+)$/.exec(pathname);
  if (tutorialDetailMatch) {
    if (method !== 'GET') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 GET');
    let slug: string;
    try {
      slug = decodeURIComponent(tutorialDetailMatch[1]);
    } catch {
      throw new ApiError(404, 'TUTORIAL_NOT_FOUND', '教程不存在');
    }
    return jsonResponse(await handlePublicTutorialDetail(env, slug));
  }
  if (
    pathname === '/api/admin/tutorials/list' ||
    pathname === '/api/admin/tutorials/upsert' ||
    pathname === '/api/admin/tutorials/toggle' ||
    pathname === '/api/admin/tutorials/delete'
  ) {
    if (method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    await requireAdminWithRateLimit(request, env);
    const tutorialBody = asObject(await readJsonBody(request));
    if (pathname === '/api/admin/tutorials/list') {
      return jsonResponse(await handleAdminTutorialsList(env, tutorialBody));
    }
    if (pathname === '/api/admin/tutorials/upsert') {
      return jsonResponse(await handleAdminTutorialsUpsert(env, tutorialBody));
    }
    if (pathname === '/api/admin/tutorials/toggle') {
      return jsonResponse(await handleAdminTutorialsToggle(env, tutorialBody));
    }
    return jsonResponse(await handleAdminTutorialsDelete(env, tutorialBody));
  }
  if (pathname === '/api/store/catalog') {
    if (method !== 'GET') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 GET');
    }
    return jsonResponse(await handlePublicStoreCatalog(env));
  }
  if (pathname === '/api/store/terms') {
    if (method !== 'GET') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 GET');
    }
    return jsonResponse(await handlePublicStoreTerms(env));
  }
  if (pathname === '/api/store/coupon/preview') {
    if (method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    }
    const previewBody = asObject(await readJsonBody(request));
    return jsonResponse(await handleCouponPreview(env, previewBody));
  }
  if (pathname === '/api/store/account/lookup' || pathname === '/api/store/orders/lookup') {
    if (method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    }
    const lookupBody = asObject(await readJsonBody(request));
    return jsonResponse(await lookupAccountOrders(env, lookupBody, getClientIp(request), ctx));
  }
  if (pathname === '/api/store/checkout/member-check') {
    if (method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    }
    const checkBody = asObject(await readJsonBody(request));
    return jsonResponse(await checkoutMemberCheck(env, checkBody, getClientIp(request)));
  }
  const storeAdminMembershipStatusMatch = /^\/api\/store\/admin\/memberships\/([^/]+)\/status$/.exec(pathname);
  if (storeAdminMembershipStatusMatch) {
    if (method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    }
    await requireAdminWithRateLimit(request, env);
    const statusBody = asObject(await readJsonBody(request));
    const membershipId = decodeURIComponent(storeAdminMembershipStatusMatch[1]);
    return jsonResponse(await adminUpdateMembershipStatus(env, membershipId, statusBody));
  }
  if (pathname === '/api/admin/memberships/status') {
    if (method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    }
    await requireAdminWithRateLimit(request, env);
    const statusBody = asObject(await readJsonBody(request));
    const membershipId = statusBody.membershipId ?? statusBody.orderId;
    return jsonResponse(await adminUpdateMembershipStatus(env, membershipId, statusBody));
  }
  if (pathname === '/api/admin/settings') {
    if (method === 'GET') {
      await requireAdminWithRateLimit(request, env);
      return jsonResponse(await handleAdminSettingsGet(env, {}));
    }
    if (method === 'PUT') {
      await requireAdminWithRateLimit(request, env);
      const putBody = asObject(await readJsonBody(request));
      return jsonResponse(await handleAdminSettingsUpdate(env, putBody));
    }
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 GET / PUT');
  }
  // 管理端：飞书推送配置与连通测试（Bearer ADMIN_TOKEN + 同源/白名单 CORS）
  if (pathname === '/api/admin/notify/config') {
    if (method === 'GET') {
      await requireAdminWithRateLimit(request, env);
      return jsonResponse(await handleAdminNotifyConfigGet(env, {}));
    }
    if (method === 'PUT') {
      await requireAdminWithRateLimit(request, env);
      const notifyBody = asObject(await readJsonBody(request));
      return jsonResponse(await handleAdminNotifyConfigUpdate(env, notifyBody));
    }
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 GET / PUT');
  }
  if (pathname === '/api/admin/notify/config/get') {
    if (method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    }
    await requireAdminWithRateLimit(request, env);
    const notifyBody = asObject(await readJsonBody(request));
    return jsonResponse(await handleAdminNotifyConfigGet(env, notifyBody));
  }
  if (pathname === '/api/admin/notify/config/update') {
    if (method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    }
    await requireAdminWithRateLimit(request, env);
    const notifyBody = asObject(await readJsonBody(request));
    return jsonResponse(await handleAdminNotifyConfigUpdate(env, notifyBody));
  }
  if (pathname === '/api/admin/notify/test') {
    if (method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    }
    await requireAdminWithRateLimit(request, env);
    const notifyBody = asObject(await readJsonBody(request));
    return jsonResponse(await handleAdminNotifyTest(env, notifyBody));
  }
  if (pathname.startsWith('/api/store/media/')) {
    if (method !== 'GET' && method !== 'HEAD') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 GET / HEAD');
    }
    const mediaId = pathname.slice('/api/store/media/'.length);
    return handleStoreMediaRequest(env, mediaId, method);
  }
  if (pathname === '/api/admin/auth/verify') {
    if (method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    }
    await requireAdminWithRateLimit(request, env);
    return jsonResponse({
      ok: true,
      mode: getPaymentMode(env),
      service: 'alipay-store-api',
      time: new Date().toISOString(),
    });
  }
  if (pathname === '/api/admin/console/summary') {
    if (method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    }
    await requireAdminWithRateLimit(request, env);
    return jsonResponse(await handleConsoleSummary(env, getPaymentMode(env)));
  }
  if (
    pathname === '/api/admin/console/orders' ||
    pathname === '/api/admin/console/memberships' ||
    pathname === '/api/admin/console/order-detail'
  ) {
    if (method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    }
    await requireAdminWithRateLimit(request, env);
    const consoleBody = asObject(await readJsonBody(request));
    if (pathname === '/api/admin/console/orders') {
      return jsonResponse(await enrichOps(env, await handleConsoleOrders(env, consoleBody)));
    }
    if (pathname === '/api/admin/console/memberships') {
      return jsonResponse(await handleConsoleMemberships(env, consoleBody));
    }
    return jsonResponse(await enrichOps(env, await handleConsoleOrderDetail(env, consoleBody)));
  }
  if (pathname === '/api/admin/orders/reset-pin') {
    if (method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    }
    await requireAdminWithRateLimit(request, env);
    const resetBody = asObject(await readJsonBody(request));
    return jsonResponse(await resetStoreOrderQueryPin(env, resetBody));
  }
  const fulfillAliasAction = ADMIN_FULFILL_ALIAS_ACTIONS[pathname];
  if (fulfillAliasAction) {
    if (method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    }
    await requireAdminWithRateLimit(request, env);
    const fulfillBody = asObject(await readJsonBody(request));
    return jsonResponse(await adminFulfillStoreOrder(env, { ...fulfillBody, action: fulfillAliasAction }, ctx));
  }
  if (pathname === '/api/admin/orders/refund' && method === 'POST') {
    return handleAdminRefund(request, env);
  }
  if (pathname === '/api/admin/orders/refund-query' && method === 'GET') {
    return handleAdminRefundQuery(request, env);
  }
  if (pathname === '/api/admin/orders/close' && method === 'POST') {
    return handleAdminClose(request, env);
  }
  if (pathname === '/api/admin/stock/import' && method === 'POST') {
    return handleAdminStockImport(request, env);
  }
  if (pathname === '/api/admin/stock/summary' && method === 'GET') {
    return handleAdminStockSummary(request, env);
  }
  if (pathname === '/api/admin/catalog/sync' && method === 'POST') {
    return handleAdminCatalogSync(request, env);
  }
  if (pathname === '/api/admin/orders/fulfill' && method === 'POST') {
    const fulfillBody = asObject(await readJsonBody(request));
    // The console uses the multi-line D1 contract. Keep the legacy orderNo-only
    // retry path intact for older callers and PAID_WAIT_RESTOCK replenishment.
    if (fulfillBody.orderId !== undefined && fulfillBody.action !== undefined) {
      await requireAdminWithRateLimit(request, env);
      return jsonResponse(await adminFulfillStoreOrder(env, fulfillBody, ctx));
    }
    return handleAdminFulfill(request, env, ctx, fulfillBody);
  }
  // 管理端商品 REST 兼容与 SPU 多规格接口（与 /api/admin/products/list|upsert 等 POST 别名等价）
  if (pathname === '/api/admin/products') {
    if (method === 'GET') {
      await requireAdminWithRateLimit(request, env);
      return jsonResponse(await enrichOps(env, await handleAdminProductsList(env, {})));
    }
    if (method === 'POST') {
      await requireAdminWithRateLimit(request, env);
      const productBody = asObject(await readJsonBody(request));
      return jsonResponse(await adminProduct(env, productBody));
    }
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 GET / POST');
  }
  const adminProductPutMatch = /^\/api\/admin\/products\/([^/]+)$/.exec(pathname);
  if (adminProductPutMatch && !ADMIN_CATALOG_PATHS.has(pathname)) {
    if (method !== 'PUT') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 PUT');
    }
    await requireAdminWithRateLimit(request, env);
    const putBody = asObject(await readJsonBody(request));
    let skuId: string;
    try {
      skuId = decodeURIComponent(adminProductPutMatch[1]);
    } catch {
      throw new ApiError(400, 'INVALID_SKU_ID', 'skuId 编码不合法');
    }
    return jsonResponse(await adminProduct(env, { ...putBody, skuId }));
  }
  if (pathname === '/api/admin/spus/update') {
    if (method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    }
    await requireAdminWithRateLimit(request, env);
    const spuBody = asObject(await readJsonBody(request));
    return jsonResponse(await handleAdminSpuUpdate(env, '', spuBody));
  }
  const adminSpuCreateSkuMatch = /^\/api\/admin\/spus\/([^/]+)\/skus$/.exec(pathname);
  if (adminSpuCreateSkuMatch) {
    if (method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    }
    await requireAdminWithRateLimit(request, env);
    const skuBody = asObject(await readJsonBody(request));
    let spuId: string;
    try {
      spuId = decodeURIComponent(adminSpuCreateSkuMatch[1]);
    } catch {
      throw new ApiError(400, 'INVALID_SPU_ID', 'spuId 编码不合法');
    }
    return jsonResponse(await adminProduct(env, skuBody, spuId));
  }
  const adminSpuUpdateMatch = /^\/api\/admin\/spus\/([^/]+)$/.exec(pathname);
  if (adminSpuUpdateMatch) {
    if (method !== 'PUT') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 PUT');
    }
    await requireAdminWithRateLimit(request, env);
    const spuBody = asObject(await readJsonBody(request));
    let spuId: string;
    try {
      spuId = decodeURIComponent(adminSpuUpdateMatch[1]);
    } catch {
      throw new ApiError(400, 'INVALID_SPU_ID', 'spuId 编码不合法');
    }
    return jsonResponse(await handleAdminSpuUpdate(env, spuId, spuBody));
  }
  if (ADMIN_CATALOG_PATHS.has(pathname)) {
    if (method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    }
    await requireAdminWithRateLimit(request, env);
    if (pathname === '/api/admin/media/upload') {
      return jsonResponse(await handleAdminMediaUpload(request, env));
    }
    const adminCatalogBody = asObject(await readJsonBody(request));
    if (pathname === '/api/admin/products/list') {
      return jsonResponse(await enrichOps(env, await handleAdminProductsList(env, adminCatalogBody)));
    }
    if (pathname === '/api/admin/products/upsert') {
      return jsonResponse(await adminProduct(env, adminCatalogBody));
    }
    if (pathname === '/api/admin/products/delete') {
      return jsonResponse(await handleAdminProductsDelete(env, adminCatalogBody));
    }
    if (pathname === '/api/admin/coupons/list') {
      return jsonResponse(await handleAdminCouponsList(env, adminCatalogBody));
    }
    if (pathname === '/api/admin/coupons/upsert') {
      return jsonResponse(await handleAdminCouponsUpsert(env, adminCatalogBody));
    }
    if (pathname === '/api/admin/coupons/toggle') {
      return jsonResponse(await handleAdminCouponsToggle(env, adminCatalogBody));
    }
    if (pathname === '/api/admin/settings/get') {
      return jsonResponse(await handleAdminSettingsGet(env, adminCatalogBody));
    }
    return jsonResponse(await handleAdminSettingsUpdate(env, adminCatalogBody));
  }
  if (STORE_CONTRACT_PATHS.has(pathname)) {
    if (method !== 'POST') {
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', '该接口仅支持 POST JSON');
    }
    if (pathname === '/api/store/manual') {
      const body = asObject(await readJsonBody(request));
      return jsonResponse(await createManualStoreOrder(env, body, ctx));
    }
    if (pathname === '/api/store/lookup') {
      const body = asObject(await readJsonBody(request));
      return jsonResponse(await lookupStoreOrder(env, body, ctx));
    }
    if (pathname === '/api/store/member') {
      const body = asObject(await readJsonBody(request));
      return jsonResponse(await getStoreMember(env, body));
    }
    if (pathname === '/api/admin/orders') {
      await requireAdminWithRateLimit(request, env);
      const body = asObject(await readJsonBody(request));
      return jsonResponse(await listAdminStoreOrders(env, body));
    }
    // /api/admin/fulfill
    await requireAdminWithRateLimit(request, env);
    const body = asObject(await readJsonBody(request));
    return jsonResponse(await adminFulfillStoreOrder(env, body, ctx));
  }
  throw new ApiError(404, 'NOT_FOUND', '接口不存在');
}

export async function handleRequest(
  request: Request,
  env: Env,
  ctx?: WaitUntilLike
): Promise<Response> {
  const url = new URL(request.url);
  const rawPathname = url.pathname;
  const pathname = normalizePath(rawPathname);
  const method = request.method.toUpperCase();
  const origin = request.headers.get('Origin');

  // 1) 隐藏管理后台路径：仅 GET /c/<CONSOLE_PATH> 与 /c/<CONSOLE_PATH>/ 返回页面；
  //    CONSOLE_PATH 未配置/非法、路径不匹配或非 GET 一律普通 404，不泄露任何存在信号。
  if (rawPathname === '/c' || rawPathname.startsWith('/c/')) {
    const consoleMatch = /^\/c\/([^/]+)\/?$/.exec(rawPathname);
    const validConsolePath = getValidConsolePath(env);
    if (
      method !== 'GET' ||
      !validConsolePath ||
      !consoleMatch ||
      !timingSafeEqual(consoleMatch[1], validConsolePath)
    ) {
      return plainNotFoundResponse();
    }
    if (!isOriginAllowed(origin, url, env)) {
      return jsonResponse({ ok: false, error: '不允许的跨域来源', code: 'CORS_FORBIDDEN' }, 403);
    }
    return consoleHtmlResponse();
  }

  // 2) 非 /api 路径：若存在 Static Assets 绑定则交给同域静态站点；否则保持普通 404
  if (pathname !== '/api' && !pathname.startsWith('/api/')) {
    if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') {
      return env.ASSETS.fetch(request);
    }
    return plainNotFoundResponse();
  }

  // 3) CORS 预检：无 Origin、同源或白名单 Origin 放行；跨站非白名单 403
  if (method === 'OPTIONS') {
    if (!isOriginAllowed(origin, url, env)) {
      return jsonResponse({ ok: false, error: '不允许的跨域来源', code: 'CORS_FORBIDDEN' }, 403);
    }
    const preflight = new Response(null, { status: 204 });
    return applyCors(preflight, request, env);
  }

  // 4) 管理端接口、健康检查与公开商店敏感读接口强制同源 / 白名单来源；跨站非白名单直接 403（不进入业务逻辑）
  const isAdminPath =
    pathname.startsWith('/api/ai/') ||
    pathname === '/api/admin' ||
    pathname.startsWith('/api/admin/') ||
    pathname === '/api/store/admin' ||
    pathname.startsWith('/api/store/admin/');
  const isStorePublicProtected =
    pathname === '/api/store/catalog' ||
    pathname === '/api/store/coupon/preview' ||
    pathname === '/api/store/account/lookup' ||
    pathname === '/api/store/orders/lookup' ||
    pathname === '/api/store/checkout/member-check' ||
    pathname === '/api/store/terms' ||
    pathname.startsWith('/api/store/auth/') ||
    pathname.startsWith('/api/store/account/') ||
    pathname === '/api/store/cart' ||
    pathname.startsWith('/api/store/cart/') ||
    pathname === '/api/store/checkout/quote' ||
    pathname === '/api/store/tutorials' ||
    pathname.startsWith('/api/store/tutorials/');
  if ((isAdminPath || isStorePublicProtected || pathname === '/api/health') && !isOriginAllowed(origin, url, env)) {
    return applyCors(
      jsonResponse({ ok: false, error: '不允许的跨域来源', code: 'CORS_FORBIDDEN' }, 403),
      request,
      env
    );
  }

  try {
    let response: Response;
    if (pathname === '/api/alipay/notify') {
      if (method !== 'POST') {
        response = jsonResponse({ ok: false, error: '请求方法不允许', code: 'METHOD_NOT_ALLOWED' }, 405);
      } else {
        response = await handleAlipayNotify(request, env, ctx);
      }
    } else {
      response = await routeApi(request, env, pathname, method, ctx);
      // Existing admin actions may carry payment details, codes or secrets. Record metadata only.
      const legacyWrite = pathname.startsWith('/api/admin/') && method !== 'GET' &&
        !/^\/api\/admin\/(?:ai\/|console\/|auth\/|orders$|products$|products\/(?!delete$)|spus\/[^/]+\/skus$)/.test(pathname) &&
        !/\/(?:list|get)$/.test(pathname);
      if (response.ok && legacyWrite && env.STORE_DB) {
        try {
          if (await hasOps(env)) {
            await audit(env.STORE_DB, { actor: 'owner', reason: '', dryRun: false }, 'admin_write',
              'route', pathname, {}, { method, status: response.status }).run();
          }
        } catch {
          // Never report an executed legacy payment as failed because of an audit outage.
          console.error('旧管理接口审计记录写入失败');
        }
      }
    }
    return applyCors(response, request, env);
  } catch (error) {
    let response: Response;
    // 新商店契约接口（/api/store/*、/api/admin/orders、/api/admin/fulfill 及履约动作别名）统一无外层包装：
    // 成功直接返回对象，非 2xx 返回 { error, code }；旧接口保持 { ok:false, error, code } 兼容。
    const newContract = STORE_CONTRACT_PATHS.has(pathname);
    if (error instanceof ApiError) {
      const payload: Record<string, unknown> = newContract
        ? { error: error.message, code: error.code, ...(error.data ?? {}) }
        : { ok: false, error: error.message, code: error.code, ...(error.data ?? {}) };
      response = jsonResponse(payload, error.status, error.headers);
    } else {
      console.error('alipay-store-api 未处理异常:', error);
      response = newContract
        ? jsonResponse({ error: '服务器内部错误', code: 'INTERNAL_ERROR' }, 500)
        : jsonResponse({ ok: false, error: '服务器内部错误', code: 'INTERNAL_ERROR' }, 500);
    }
    return applyCors(response, request, env);
  }
}

export async function scheduled(_event: unknown, env: Env, ctx: WaitUntilLike) {
  const sources = await runSourcesMonitorCheck(env, {}, ctx);
  const heartbeats = await runHeartbeatMonitorCheck(env, ctx);
  return { sources, heartbeats };
}

export default {
  scheduled,
  async fetch(request: Request, env: Env, ctx?: WaitUntilLike): Promise<Response> {
    return handleRequest(request, env, ctx);
  },
};
