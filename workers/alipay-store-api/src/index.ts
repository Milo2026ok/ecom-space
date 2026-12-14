/**
 * 电商策库 · 独立商店支付与卡密交付 Worker
 * ---------------------------------------------------------------------------
 * 运行环境：Cloudflare Workers + KV（Web Crypto API，零 Node 原生依赖）
 *
 * 接口一览：
 *   GET  /api/health
 *   POST /api/orders/create          创建订单（服务端定价 + 支付宝当面付预下单）
 *   POST /api/orders/mock-pay        仅 MOCK_MODE=true 时启用，离线模拟支付成功
 *   GET  /api/orders/status          凭 orderNo + token 查询支付状态与卡密
 *   POST /api/alipay/notify          支付宝异步通知（RSA2 验签 + 幂等发卡）
 *   POST /api/admin/stock/import     管理员：批量导入卡密到 stock:<skuId>
 *   GET  /api/admin/stock/summary    管理员：各 SKU 剩余卡密 + 待补发订单
 *   POST /api/admin/catalog/sync     管理员：同步脱敏零售价目录到 KV
 *   POST /api/admin/orders/fulfill   管理员：补货后重试补发 PAID_WAIT_RESTOCK 订单
 *
 * 安全底线：
 *   1. 订单金额只按服务端目录（KV 覆盖 + 内置默认）计算，绝不信任前端传入价格；
 *   2. 异步通知必须 RSA2 验签通过，并核对 app_id / out_trade_no / total_amount / trade_status；
 *   3. 发卡幂等：重复通知不会重复扣减库存；
 *   4. 管理接口必须携带 Authorization: Bearer <ADMIN_TOKEN>；
 *   5. CORS 仅回显白名单 Origin（默认生产站点 + 本地 4321）。
 */

import type { CatalogItem, Env, KVNamespace, OrderRecord, OrderStatus } from './types.ts';
import {
  CATALOG_KEY,
  formatCents,
  getEffectiveCatalog,
  mergeCatalogForStorage,
  parseAmountToCents,
  sanitizeCatalogItems,
  sanitizeText,
} from './catalog.ts';
import {
  buildPrecreateParams,
  getAlipayGatewayUrl,
  parseNotifyForm,
  verifyAlipayNotify,
} from './alipay.ts';

export const DEFAULT_ALLOWED_ORIGINS = [
  'https://milo2026ok.github.io',
  'http://localhost:4321',
];

const DEFAULT_ORDER_TTL_SECONDS = 900; // 15 分钟待支付有效期
const DEFAULT_ORDER_RETENTION_SECONDS = 7 * 24 * 60 * 60; // 已支付订单保留 7 天便于查码
const DEFAULT_RESTOCK_THRESHOLD = 5;
const MAX_QUANTITY = 20;
const MAX_IMPORT_CODES = 10000;
const MAX_CODE_LENGTH = 512;
const VALID_ORDER_NO = /^[A-Za-z0-9_-]{1,64}$/;
const VALID_SKU_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const textEncoder = new TextEncoder();

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function isTruthyFlag(value: string | undefined): boolean {
  return String(value ?? '').trim().toLowerCase() === 'true';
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

function getAllowedOrigins(env: Env): string[] {
  const raw = env && typeof env.ALLOWED_ORIGINS === 'string' ? env.ALLOWED_ORIGINS.trim() : '';
  if (raw) {
    return raw
      .split(',')
      .map((origin) => origin.trim().replace(/\/+$/, ''))
      .filter(Boolean);
  }
  return DEFAULT_ALLOWED_ORIGINS.slice();
}

function applyCors(response: Response, request: Request, env: Env): Response {
  const origin = request.headers.get('Origin');
  const allowed = getAllowedOrigins(env);
  if (origin && allowed.includes(origin)) {
    response.headers.set('Access-Control-Allow-Origin', origin);
  }
  response.headers.set('Vary', 'Origin');
  response.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  response.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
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

function isMockMode(env: Env): boolean {
  return isTruthyFlag(env.MOCK_MODE);
}

function isSandboxMode(env: Env): boolean {
  return isTruthyFlag(env.ALIPAY_SANDBOX);
}

/* -------------------------------------------------------------------------- */
/* 通用键控互斥锁（同一 isolate 内串行化同一订单/同一 SKU 的库存读写）              */
/* -------------------------------------------------------------------------- */

const keyLocks = new Map<string, Promise<void>>();

async function withKeyLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = keyLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => gate);
  keyLocks.set(key, chained);
  await previous;
  try {
    return await task();
  } finally {
    release();
    if (keyLocks.get(key) === chained) {
      keyLocks.delete(key);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* KV 数据访问                                                                 */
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

function requireAdmin(request: Request, env: Env): void {
  const expected = String(env.ADMIN_TOKEN ?? '').trim();
  if (!expected) {
    throw new ApiError(503, 'ADMIN_NOT_CONFIGURED', '管理接口尚未配置 ADMIN_TOKEN');
  }
  const header = request.headers.get('Authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match || !safeEqual(match[1].trim(), expected)) {
    throw new ApiError(401, 'UNAUTHORIZED', '管理员令牌无效或缺失');
  }
}

/* -------------------------------------------------------------------------- */
/* 订单履约（幂等扣库存 + 发卡）                                                */
/* -------------------------------------------------------------------------- */

async function fulfillOrder(
  env: Env,
  orderNo: string,
  payment: { tradeNo?: string; paidAmountCents?: number }
): Promise<OrderRecord> {
  const kv = requireKv(env);
  return withKeyLock(`order:${orderNo}`, async () => {
    const order = await getOrder(kv, orderNo);
    if (!order) {
      throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
    }
    // 幂等：已支付（含待补发）直接返回，绝不再扣减库存
    if (order.status === 'PAID' || order.status === 'PAID_WAIT_RESTOCK') {
      return order;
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
      if (stock.length >= order.quantity) {
        const issued = stock.slice(0, order.quantity);
        const remaining = stock.slice(order.quantity);
        await writeStock(kv, order.skuId, remaining);
        updated.status = 'PAID';
        updated.activationCode = issued.join('\n');
      }
      await saveOrder(kv, updated, DEFAULT_ORDER_RETENTION_SECONDS);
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
  quantity: number;
  amount: string;
  expiresAt: string;
  paidAt?: string;
  activationCode?: string;
  instructions?: string;
  message?: string;
}

function buildPublicOrderView(order: OrderRecord, nowMs: number = Date.now()): PublicOrderView {
  const base: PublicOrderView = {
    ok: true,
    orderNo: order.orderNo,
    status: order.status,
    skuId: order.skuId,
    skuName: order.skuName,
    quantity: order.quantity,
    amount: order.amount,
    expiresAt: order.expiresAt,
  };
  if (order.status === 'PAID') {
    return {
      ...base,
      status: 'PAID',
      activationCode: order.activationCode || '',
      instructions: order.instructions || '',
      paidAt: order.paidAt || '',
    };
  }
  if (order.status === 'PAID_WAIT_RESTOCK') {
    return {
      ...base,
      status: 'PAID_WAIT_RESTOCK',
      paidAt: order.paidAt || '',
      instructions: order.instructions || '',
      message: '支付已成功，当前卡密库存暂缺，客服正在补发，请稍后刷新查询。',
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
/* 接口实现                                                                    */
/* -------------------------------------------------------------------------- */

async function handleCreateOrder(request: Request, env: Env): Promise<Response> {
  const kv = requireKv(env);
  const body = asObject(await readJsonBody(request));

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
    contact = sanitizeText(body.contact, 128);
  }
  const isStorePro = body.isStorePro === true;

  const catalog = await getEffectiveCatalog(kv);
  const sku = catalog.find((item) => item.skuId === skuId);
  if (!sku) {
    throw new ApiError(404, 'SKU_NOT_FOUND', '商品不存在或已下架');
  }
  if (!sku.active) {
    throw new ApiError(409, 'SKU_INACTIVE', '商品已下架，暂不可购买');
  }

  // 只按服务端目录价计算金额，忽略前端传入的任何 price/amount 字段
  const unitPriceRaw = isStorePro ? sku.memberPrice : sku.referencePrice;
  const unitPriceCents = parseAmountToCents(unitPriceRaw);
  if (unitPriceCents === null || unitPriceCents <= 0) {
    throw new ApiError(500, 'INVALID_CATALOG_PRICE', '商品目录价格配置异常');
  }
  const amountCents = unitPriceCents * quantity;
  const amount = formatCents(amountCents);

  const stock = await readStock(kv, sku.skuId);
  if (stock.length < quantity) {
    throw new ApiError(409, 'OUT_OF_STOCK', '该商品卡密库存不足，请稍后再试');
  }

  const now = new Date();
  const orderNo = generateOrderNo(now);
  const queryToken = randomHex(24);
  const ttlSeconds = getOrderTtlSeconds(env);
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000).toISOString();

  let qrCode: string;
  let mode: OrderRecord['mode'];
  if (isMockMode(env)) {
    mode = 'mock';
    qrCode = `mockpay://alipay?orderNo=${orderNo}&amount=${amount}`;
  } else {
    const appId = String(env.ALIPAY_APP_ID ?? '').trim();
    const privateKey = String(env.ALIPAY_PRIVATE_KEY ?? '').trim();
    if (!appId || !privateKey) {
      throw new ApiError(500, 'PAYMENT_NOT_CONFIGURED', '支付服务尚未配置，请联系管理员');
    }
    const sandbox = isSandboxMode(env);
    const notifyUrl =
      String(env.ALIPAY_NOTIFY_URL ?? '').trim() ||
      new URL('/api/alipay/notify', request.url).toString();
    const subject = sanitizeText(`电商策库-${sku.name}`, 200);
    let params: Record<string, string>;
    try {
      params = await buildPrecreateParams({
        appId,
        privateKeyPem: privateKey,
        outTradeNo: orderNo,
        amount,
        subject,
        notifyUrl,
      });
    } catch (error) {
      console.error('构造支付宝预下单签名失败:', error instanceof Error ? error.message : error);
      throw new ApiError(500, 'PAYMENT_SIGN_ERROR', '支付签名配置异常，请联系管理员');
    }
    const gateway = getAlipayGatewayUrl(sandbox);
    const formBody = new URLSearchParams(params).toString();
    let response: Response;
    try {
      response = await fetch(gateway, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
        body: formBody,
      });
    } catch (error) {
      console.error('调用支付宝网关失败:', error instanceof Error ? error.message : error);
      throw new ApiError(502, 'ALIPAY_GATEWAY_ERROR', '无法连接支付宝网关，请稍后重试');
    }
    const responseText = await response.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(responseText) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
    const precreate = parsed
      ? (parsed.alipay_trade_precreate_response as Record<string, unknown> | undefined)
      : undefined;
    if (!response.ok || !precreate || String(precreate.code) !== '10000') {
      const reason = sanitizeText(
        (precreate && (precreate.sub_msg || precreate.msg)) || '支付宝预下单失败',
        120
      );
      throw new ApiError(502, 'ALIPAY_PRECREATE_FAILED', `支付宝预下单失败：${reason}`);
    }
    const code = typeof precreate.qr_code === 'string' ? precreate.qr_code.trim() : '';
    if (!code) {
      throw new ApiError(502, 'ALIPAY_PRECREATE_FAILED', '支付宝未返回收款二维码');
    }
    qrCode = code;
    mode = sandbox ? 'sandbox' : 'live';
  }

  const order: OrderRecord = {
    orderNo,
    queryToken,
    skuId: sku.skuId,
    skuName: sku.name,
    quantity,
    unitPriceCents,
    amountCents,
    amount,
    contact,
    isStorePro,
    status: 'PENDING',
    createdAt: now.toISOString(),
    expiresAt,
    qrCode,
    mode,
    instructions: sku.instructions || '',
  };
  await saveOrder(kv, order, ttlSeconds);

  return jsonResponse({
    ok: true,
    orderNo,
    queryToken,
    amount,
    qrCode,
    expiresAt,
    mode,
    status: 'PENDING',
    skuId: sku.skuId,
    skuName: sku.name,
    quantity,
    unitPrice: formatCents(unitPriceCents),
    isStorePro,
  });
}

async function handleMockPay(request: Request, env: Env): Promise<Response> {
  if (!isMockMode(env)) {
    throw new ApiError(404, 'MOCK_DISABLED', '离线模拟支付未启用');
  }
  const kv = requireKv(env);
  const body = asObject(await readJsonBody(request));
  const orderNo = sanitizeText(body.orderNo, 64);
  const token = sanitizeText(body.token ?? body.queryToken, 128);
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
  if (order.status === 'PENDING') {
    const expiresMs = Date.parse(order.expiresAt);
    if (Number.isFinite(expiresMs) && Date.now() >= expiresMs) {
      throw new ApiError(409, 'ORDER_EXPIRED', '订单已超过支付时限，请重新下单');
    }
  }
  const updated =
    order.status === 'PENDING'
      ? await fulfillOrder(env, orderNo, {
          tradeNo: `MOCK-${orderNo}`,
          paidAmountCents: order.amountCents,
        })
      : order;
  return jsonResponse(buildPublicOrderView(updated));
}

async function handleOrderStatus(request: Request, env: Env): Promise<Response> {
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
  return jsonResponse(buildPublicOrderView(order));
}

async function handleAlipayNotify(request: Request, env: Env): Promise<Response> {
  try {
    const rawBody = await request.text();
    const params = parseNotifyForm(rawBody);
    const publicKey = String(env.ALIPAY_PUBLIC_KEY ?? '').trim();
    const expectedAppId = String(env.ALIPAY_APP_ID ?? '').trim();
    if (!publicKey || !expectedAppId) {
      console.error('支付宝异步通知缺少 ALIPAY_PUBLIC_KEY 或 ALIPAY_APP_ID 配置');
      return textResponse('failure');
    }
    if (!params.sign || !params.sign_type) {
      return textResponse('failure');
    }
    const verified = await verifyAlipayNotify(params, publicKey);
    if (!verified) {
      return textResponse('failure');
    }
    if (params.app_id !== expectedAppId) {
      return textResponse('failure');
    }
    const expectedSeller = String(env.ALIPAY_SELLER_ID ?? '').trim();
    if (expectedSeller && params.seller_id !== expectedSeller) {
      return textResponse('failure');
    }
    if (params.trade_status !== 'TRADE_SUCCESS' && params.trade_status !== 'TRADE_FINISHED') {
      return textResponse('failure');
    }
    const orderNo = sanitizeText(params.out_trade_no ?? '', 64);
    if (!orderNo || !VALID_ORDER_NO.test(orderNo)) {
      return textResponse('failure');
    }
    const kv = requireKv(env);
    const order = await getOrder(kv, orderNo);
    if (!order) {
      return textResponse('failure');
    }
    const paidCents = parseAmountToCents(params.total_amount ?? '');
    if (paidCents === null || paidCents !== order.amountCents) {
      return textResponse('failure');
    }

    // 幂等：已支付/待补发订单重复通知时直接返回 success，不重复扣库存
    if (order.status === 'PAID' || order.status === 'PAID_WAIT_RESTOCK') {
      return textResponse('success');
    }

    await fulfillOrder(env, orderNo, {
      tradeNo: params.trade_no ? sanitizeText(params.trade_no, 128) : undefined,
      paidAmountCents: paidCents,
    });
    return textResponse('success');
  } catch (error) {
    console.error('处理支付宝异步通知异常:', error instanceof Error ? error.message : error);
    return textResponse('failure');
  }
}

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
  requireAdmin(request, env);
  const kv = requireKv(env);
  const body = await readJsonBody(request, 1024 * 1024);
  const entries = parseStockImportBody(body);
  const results = [];
  for (const entry of entries) {
    results.push(await importStockEntry(kv, entry));
  }
  if (results.length === 1) {
    return jsonResponse({ ok: true, ...results[0] });
  }
  const added = results.reduce((sum, item) => sum + item.added, 0);
  const duplicates = results.reduce((sum, item) => sum + item.duplicates, 0);
  return jsonResponse({ ok: true, added, duplicates, results });
}

async function handleAdminStockSummary(request: Request, env: Env): Promise<Response> {
  requireAdmin(request, env);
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
  waitRestockOrders.sort((a, b) => String(a.paidAt || a.createdAt).localeCompare(String(b.paidAt || b.createdAt)));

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
  requireAdmin(request, env);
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
  let incoming: CatalogItem[];
  try {
    // 白名单清洗：任何 cost / margin / profit 等字段都会被丢弃
    incoming = sanitizeCatalogItems(rawItems);
  } catch (error) {
    throw new ApiError(400, 'INVALID_CATALOG', error instanceof Error ? error.message : '商品目录格式不正确');
  }
  const existing = await getEffectiveCatalog(kv);
  const stored = mergeCatalogForStorage(existing, incoming, source, syncedAt);
  await kv.put(CATALOG_KEY, JSON.stringify(stored));
  return jsonResponse({
    ok: true,
    synced: incoming.length,
    total: stored.items.length,
    skus: stored.items.map((item) => item.skuId),
    source: stored.source,
    updatedAt: stored.syncedAt,
  });
}

async function handleAdminFulfill(request: Request, env: Env): Promise<Response> {
  requireAdmin(request, env);
  const kv = requireKv(env);
  const body = asObject(await readJsonBody(request));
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
    // PAID_WAIT_RESTOCK：补货后补发
    return withKeyLock(`stock:${current.skuId}`, async () => {
      const stock = await readStock(kv, current.skuId);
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
        paidAt: current.paidAt || new Date().toISOString(),
      };
      await saveOrder(kv, updated, DEFAULT_ORDER_RETENTION_SECONDS);
      return updated;
    });
  });
  return jsonResponse(buildPublicOrderView(order));
}

async function routeApi(
  request: Request,
  env: Env,
  pathname: string,
  method: string
): Promise<Response> {
  if (pathname === '/api/health' && method === 'GET') {
    const mode = isMockMode(env) ? 'mock' : isSandboxMode(env) ? 'sandbox' : 'live';
    return jsonResponse({
      ok: true,
      service: 'alipay-store-api',
      mode,
      time: new Date().toISOString(),
    });
  }
  if (pathname === '/api/orders/create' && method === 'POST') {
    return handleCreateOrder(request, env);
  }
  if (pathname === '/api/orders/mock-pay' && method === 'POST') {
    return handleMockPay(request, env);
  }
  if (pathname === '/api/orders/status' && method === 'GET') {
    return handleOrderStatus(request, env);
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
    return handleAdminFulfill(request, env);
  }
  throw new ApiError(404, 'NOT_FOUND', '接口不存在');
}

export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const pathname = normalizePath(url.pathname);
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    const origin = request.headers.get('Origin');
    if (origin && !getAllowedOrigins(env).includes(origin)) {
      return jsonResponse(
        { ok: false, error: '不允许的跨域来源', code: 'CORS_FORBIDDEN' },
        403
      );
    }
    const preflight = new Response(null, { status: 204 });
    return applyCors(preflight, request, env);
  }

  try {
    let response: Response;
    if (pathname === '/api/alipay/notify') {
      if (method !== 'POST') {
        response = jsonResponse({ ok: false, error: '请求方法不允许', code: 'METHOD_NOT_ALLOWED' }, 405);
      } else {
        response = await handleAlipayNotify(request, env);
      }
    } else {
      response = await routeApi(request, env, pathname, method);
    }
    return applyCors(response, request, env);
  } catch (error) {
    let response: Response;
    if (error instanceof ApiError) {
      response = jsonResponse(
        { ok: false, error: error.message, code: error.code },
        error.status
      );
    } else {
      console.error('alipay-store-api 未处理异常:', error);
      response = jsonResponse(
        { ok: false, error: '服务器内部错误', code: 'INTERNAL_ERROR' },
        500
      );
    }
    return applyCors(response, request, env);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env);
  },
};
