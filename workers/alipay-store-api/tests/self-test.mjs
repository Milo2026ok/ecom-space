#!/usr/bin/env node
/**
 * workers/alipay-store-api 离线自测
 * ---------------------------------------------------------------------------
 * 零外部依赖、零真实网络请求：
 *   - 使用 Node 内置 crypto 临时生成 RSA-2048 密钥对模拟「应用私钥」与「支付宝密钥」；
 *   - 使用 MemoryKV 模拟 Cloudflare KV；
 *   - 使用 fetch stub 模拟支付宝网关（alipay.trade.query / refund / refund.query / close）。
 *
 * 运行：node workers/alipay-store-api/tests/self-test.mjs
 */

import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';

import worker from '../src/index.ts';
import {
  buildAutoSubmitFormHtml,
  buildCloseParams,
  buildPagePayParams,
  buildRefundParams,
  buildRefundQueryParams,
  buildNotifySignContent,
  buildRequestSignContent,
  buildTradeQueryParams,
  extractJsonNodeRaw,
  formatAlipayTimestamp,
  getAlipayGatewayUrl,
  normalizePem,
  parseNotifyForm,
  resolveAlipayGatewayUrl,
  signAlipayParams,
  signRsa2,
  verifyAlipayNotify,
  verifyAlipayResponseSign,
  verifyRsa2,
} from '../src/alipay.ts';
import {
  CATALOG_KEY,
  CLAUDE_WARRANTY_CLAUSE,
  DEFAULT_CATALOG,
  LEGACY_CATALOG_KEY,
  MEMBER_WARRANTY_CLAUSE,
  REGULAR_WARRANTY_CLAUSE,
  UNKNOWN_WARRANTY_CLAUSE,
  formatCents,
  getEffectiveCatalog,
  parseAmountToCents,
  resolveOrderInstructions,
  resolveUnitPriceCents,
  sanitizeCatalogItem,
  sanitizeCatalogItems,
} from '../src/catalog.ts';
import { getPaymentMode, handleRequest, resolveReturnUrl } from '../src/index.ts';

/* -------------------------------------------------------------------------- */
/* 测试基础设施                                                                */
/* -------------------------------------------------------------------------- */

let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    failed += 1;
    failures.push({ name, error });
    console.error(`  FAIL  ${name}`);
    console.error(`        ${error && error.stack ? error.stack.split('\n').slice(0, 4).join('\n        ') : error}`);
  }
}

function section(title) {
  console.log(`\n== ${title} ==`);
}

function makeRsaKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

const appKeys = makeRsaKeyPair();
const alipayKeys = makeRsaKeyPair();
const otherKeys = makeRsaKeyPair();

class MemoryKV {
  constructor() {
    this.store = new Map();
  }

  async get(key, options) {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAt && Date.now() >= entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    if (options && options.type === 'json') {
      try {
        return JSON.parse(entry.value);
      } catch {
        return null;
      }
    }
    return entry.value;
  }

  async put(key, value, options) {
    const expiresAt =
      options && options.expirationTtl ? Date.now() + options.expirationTtl * 1000 : undefined;
    this.store.set(key, { value: String(value), expiresAt });
  }

  async delete(key) {
    this.store.delete(key);
  }

  async list(options = {}) {
    const prefix = options.prefix || '';
    const limit = options.limit || 1000;
    const all = [...this.store.keys()].filter((key) => key.startsWith(prefix)).sort();
    const start = options.cursor ? Number(options.cursor) : 0;
    const slice = all.slice(start, start + limit);
    const next = start + slice.length;
    return {
      keys: slice.map((name) => ({ name })),
      list_complete: next >= all.length,
      cursor: next < all.length ? String(next) : undefined,
    };
  }
}

const ADMIN_TOKEN = 'test-admin-token-0001';
const BASE = 'https://api.example.com';

function makeEnv(overrides = {}) {
  return {
    STORE_KV: new MemoryKV(),
    ALIPAY_APP_ID: '2021000000000001',
    ALIPAY_PRIVATE_KEY: appKeys.privateKey,
    ALIPAY_PUBLIC_KEY: alipayKeys.publicKey,
    ADMIN_TOKEN,
    ALIPAY_ENV: 'sandbox',
    ALLOWED_ORIGINS: 'https://shop.example.com,http://localhost:4321',
    ORDER_TTL_SECONDS: '900',
    RESTOCK_THRESHOLD: '2',
    ...overrides,
  };
}

function makeDemoEnv(overrides = {}) {
  return makeEnv({
    ALIPAY_APP_ID: '',
    ALIPAY_PRIVATE_KEY: '',
    ALIPAY_PUBLIC_KEY: '',
    ALIPAY_ENV: '',
    ...overrides,
  });
}

async function call(env, method, path, options = {}) {
  const { body, rawBody, headers = {}, origin, accept, base = BASE } = options;
  const init = { method, headers: { ...headers } };
  if (origin) init.headers.Origin = origin;
  if (accept) init.headers.Accept = accept;
  if (rawBody !== undefined) {
    init.body = rawBody;
  } else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const request = new Request(`${base}${path}`, init);
  const response = await worker.fetch(request, env);
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, headers: response.headers, text, json };
}

const adminHeaders = (token = ADMIN_TOKEN) => ({ Authorization: `Bearer ${token}` });

async function importStock(env, skuId, codes) {
  const res = await call(env, 'POST', '/api/admin/stock/import', {
    headers: adminHeaders(),
    body: { skuId, codes },
  });
  assert.equal(res.status, 200, `导入卡密失败：${res.text}`);
  return res.json;
}

async function createOrder(env, body, options = {}) {
  return call(env, 'POST', '/api/orders/create', { body, ...options });
}

async function getOrderFromKv(env, orderNo) {
  const raw = await env.STORE_KV.get(`order:${orderNo}`);
  return raw ? JSON.parse(raw) : null;
}

async function readStockCodes(env, skuId) {
  const raw = await env.STORE_KV.get(`stock:${skuId}`);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function baseNotifyParams(env, order, overrides = {}) {
  return {
    notify_time: '2026-12-15 10:00:00',
    notify_type: 'trade_status_sync',
    notify_id: '2026121500222100000000000000000001',
    app_id: env.ALIPAY_APP_ID || '2021000000000001',
    charset: 'utf-8',
    version: '1.0',
    sign_type: 'RSA2',
    trade_no: '2026121522001400000000000001',
    out_trade_no: order.orderNo,
    trade_status: 'TRADE_SUCCESS',
    total_amount: order.amount,
    seller_id: '2088000000000001',
    buyer_id: '2088100000000001',
    ...overrides,
  };
}

async function postNotify(env, params, options = {}) {
  const signed = { ...params };
  if (!options.skipSign) {
    const content = buildNotifySignContent(signed);
    signed.sign = await signRsa2(content, options.privateKey || alipayKeys.privateKey);
  }
  if (options.mutate) options.mutate(signed);
  const form = new URLSearchParams(signed).toString();
  return call(env, 'POST', '/api/alipay/notify', {
    rawBody: form,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
}

async function notifyPaid(env, order, overrides = {}) {
  const params = baseNotifyParams(env, order, overrides);
  return postNotify(env, params);
}

async function signedGatewayResponse(nodeKey, node, privateKey = alipayKeys.privateKey) {
  const sign = await signRsa2(JSON.stringify(node), privateKey);
  return new Response(JSON.stringify({ [nodeKey]: node, sign }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function withFetchStub(handler, fn) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const rawBody = typeof init.body === 'string' ? init.body : '';
    const params = Object.fromEntries(new URLSearchParams(rawBody));
    const callRecord = {
      url: String(url),
      method: init.method || 'GET',
      headers: init.headers || {},
      params,
      rawBody,
    };
    calls.push(callRecord);
    return handler(callRecord, calls.length - 1);
  };
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function decodeHtml(value) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function extractFormParams(html) {
  const params = {};
  const re = /<input type="hidden" name="([^"]+)" value="([^"]*)"/g;
  let match;
  while ((match = re.exec(html))) {
    params[decodeHtml(match[1])] = decodeHtml(match[2]);
  }
  return params;
}

function extractFormAction(html) {
  const match = /<form[^>]*action="([^"]*)"/i.exec(html);
  return match ? decodeHtml(match[1]) : '';
}

/* -------------------------------------------------------------------------- */
/* 1. RSA2 签名与支付宝协议基础                                                */
/* -------------------------------------------------------------------------- */

section('1. RSA2 签名 / 协议 / 网关基础');

await test('buildRequestSignContent 仅剔除 sign 与空值并保留 sign_type；buildNotifySignContent 同时剔除 sign 与 sign_type', () => {
  const input = {
    b: '2',
    a: '1',
    sign: 'xxx',
    sign_type: 'RSA2',
    empty: '',
    nil: null,
    undef: undefined,
    app_id: '2021',
  };
  // 出站网关请求签名：必须包含 sign_type，按 ASCII 升序拼接
  const requestContent = buildRequestSignContent(input);
  assert.equal(requestContent, 'a=1&app_id=2021&b=2&sign_type=RSA2');
  assert.ok(!requestContent.includes('sign=xxx'));
  assert.ok(!requestContent.includes('empty='));
  assert.ok(!requestContent.includes('nil='));
  assert.ok(!requestContent.includes('undef='));
  // 入站异步通知验签：同时剔除 sign 与 sign_type
  const notifyContent = buildNotifySignContent(input);
  assert.equal(notifyContent, 'a=1&app_id=2021&b=2');
});

await test('normalizePem 支持完整 PEM、引号包裹、转义换行与纯 Base64', () => {
  const rawBody = appKeys.privateKey
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const fromBody = normalizePem(rawBody, 'private');
  assert.match(fromBody, /^-----BEGIN PRIVATE KEY-----/);
  assert.match(fromBody, /-----END PRIVATE KEY-----$/);
  const quoted = normalizePem(`"${appKeys.privateKey.replace(/\n/g, '\\n')}"`, 'private');
  assert.equal(quoted, appKeys.privateKey.trim());
  const pub = normalizePem(alipayKeys.publicKey, 'public');
  assert.match(pub, /^-----BEGIN PUBLIC KEY-----/);
});

await test('signRsa2 / verifyRsa2 验签通过且篡改内容或换公钥失败', async () => {
  const content = 'app_id=2021&method=alipay.trade.page.pay';
  const sign = await signRsa2(content, appKeys.privateKey);
  assert.equal(await verifyRsa2(content, sign, appKeys.publicKey), true);
  assert.equal(await verifyRsa2(`${content}&x=1`, sign, appKeys.publicKey), false);
  assert.equal(await verifyRsa2(content, sign, alipayKeys.publicKey), false);
  assert.equal(await verifyRsa2(content, 'not-base64!!', appKeys.publicKey), false);
});

await test('buildPagePayParams 构造官方 alipay.trade.page.pay 参数并可通过应用公钥验签', async () => {
  const params = await buildPagePayParams({
    appId: '2021000000000001',
    privateKeyPem: appKeys.privateKey,
    outTradeNo: 'EC20261215000000ABCDEF12',
    amount: '199.00',
    subject: '电商策库-测试商品',
    returnUrl: 'https://example.github.io/ecom-space/pay/result/?orderNo=EC1',
    notifyUrl: 'https://api.example.com/api/alipay/notify',
    timeoutExpress: '15m',
    timestamp: '2026-12-15 10:00:00',
  });
  assert.equal(params.method, 'alipay.trade.page.pay');
  assert.equal(params.app_id, '2021000000000001');
  assert.equal(params.sign_type, 'RSA2');
  assert.equal(params.charset, 'utf-8');
  assert.equal(params.version, '1.0');
  assert.equal(params.timestamp, '2026-12-15 10:00:00');
  assert.equal(params.return_url, 'https://example.github.io/ecom-space/pay/result/?orderNo=EC1');
  assert.equal(params.notify_url, 'https://api.example.com/api/alipay/notify');
  const biz = JSON.parse(params.biz_content);
  assert.equal(biz.out_trade_no, 'EC20261215000000ABCDEF12');
  assert.equal(biz.total_amount, '199.00');
  assert.equal(biz.subject, '电商策库-测试商品');
  assert.equal(biz.product_code, 'FAST_INSTANT_TRADE_PAY');
  assert.equal(biz.timeout_express, '15m');
  const content = buildRequestSignContent(params);
  assert.equal(await verifyRsa2(content, params.sign, appKeys.publicKey), true);
});

await test('buildAutoSubmitFormHtml 输出 POST 自动提交表单（action=<gateway>?charset=utf-8）并转义', () => {
  const html = buildAutoSubmitFormHtml('https://openapi-sandbox.dl.alipaydev.com/gateway.do', {
    app_id: '2021',
    biz_content: '{"subject":"<b>&\\"x\\"</b>"}',
    sign: 'abc+/=',
  });
  assert.match(html, /<form[^>]*method="POST"[^>]*action="https:\/\/openapi-sandbox\.dl\.alipaydev\.com\/gateway\.do\?charset=utf-8"/);
  assert.match(html, /id="alipaysubmit"/);
  assert.match(html, /document\.forms\['alipaysubmit'\]\.submit\(\)/);
  const params = extractFormParams(html);
  assert.equal(params.app_id, '2021');
  assert.equal(params.biz_content, '{"subject":"<b>&\\"x\\"</b>"}');
  assert.equal(params.sign, 'abc+/=');
  assert.ok(!html.includes('<b>'));
});

await test('verifyAlipayNotify 要求 sign_type=RSA2 且按「剔除 sign 与 sign_type」的规范串验签', async () => {
  const params = {
    app_id: '2021',
    out_trade_no: 'EC1',
    total_amount: '199.00',
    trade_status: 'TRADE_SUCCESS',
    sign_type: 'RSA2',
  };
  params.sign = await signRsa2(buildNotifySignContent(params), alipayKeys.privateKey);
  assert.equal(await verifyAlipayNotify(params, alipayKeys.publicKey), true);
  assert.equal(await verifyAlipayNotify({ ...params, sign_type: 'RSA' }, alipayKeys.publicKey), false);
  assert.equal(await verifyAlipayNotify({ ...params, sign_type: '' }, alipayKeys.publicKey), false);
  assert.equal(await verifyAlipayNotify({ ...params, sign: '' }, alipayKeys.publicKey), false);
  assert.equal(await verifyAlipayNotify({ ...params, total_amount: '0.01' }, alipayKeys.publicKey), false);

  // 若通知误按出站（含 sign_type）规范串签名，验签必须失败
  const wronglySigned = { ...params, sign: await signRsa2(buildRequestSignContent(params), alipayKeys.privateKey) };
  assert.equal(await verifyAlipayNotify(wronglySigned, alipayKeys.publicKey), false);
});

await test('回归：signAlipayParams 出站签名必须把 sign_type 纳入待签名串（含 sign_type 验签通过、剔除 sign_type 旧串验签失败）', async () => {
  const signed = await signAlipayParams(
    {
      app_id: '2021000000000001',
      method: 'alipay.trade.close',
      format: 'JSON',
      charset: 'utf-8',
      timestamp: '2026-12-15 10:00:00',
      version: '1.0',
      biz_content: '{"out_trade_no":"EC20261215000000ABCDEF12"}',
    },
    appKeys.privateKey
  );
  assert.equal(signed.sign_type, 'RSA2');
  assert.ok(signed.sign);
  // 新规范串：仅剔除 sign 与空值，sign_type 位于排序末尾
  const canonical = buildRequestSignContent(signed);
  assert.equal(
    canonical,
    'app_id=2021000000000001&biz_content={"out_trade_no":"EC20261215000000ABCDEF12"}&charset=utf-8&format=JSON&method=alipay.trade.close&sign_type=RSA2&timestamp=2026-12-15 10:00:00&version=1.0'
  );
  assert.ok(canonical.includes('&sign_type=RSA2'));
  assert.ok(!canonical.includes('sign='));
  assert.equal(await verifyRsa2(canonical, signed.sign, appKeys.publicKey), true);
  // 旧错误串（剔除 sign_type）必须验签失败
  const legacyWrong = canonical.replace('&sign_type=RSA2', '');
  assert.equal(legacyWrong.includes('sign_type'), false);
  assert.equal(await verifyRsa2(legacyWrong, signed.sign, appKeys.publicKey), false);
  // 四种服务端网关方法的参数都由同一出站规则签名
  const closeParams = await buildCloseParams({
    appId: '2021',
    privateKeyPem: appKeys.privateKey,
    outTradeNo: 'EC1',
    timestamp: '2026-12-15 10:00:00',
  });
  assert.ok(buildRequestSignContent(closeParams).includes('sign_type=RSA2'));
  assert.equal(await verifyRsa2(buildRequestSignContent(closeParams), closeParams.sign, appKeys.publicKey), true);
  assert.equal(
    await verifyRsa2(buildRequestSignContent(closeParams).replace('&sign_type=RSA2', ''), closeParams.sign, appKeys.publicKey),
    false
  );
});

await test('网关地址：sandbox / production / 自定义 ALIPAY_GATEWAY_URL 解析', () => {
  assert.equal(getAlipayGatewayUrl(true), 'https://openapi-sandbox.dl.alipaydev.com/gateway.do');
  assert.equal(getAlipayGatewayUrl(false), 'https://openapi.alipay.com/gateway.do');
  assert.equal(getAlipayGatewayUrl('sandbox'), 'https://openapi-sandbox.dl.alipaydev.com/gateway.do');
  assert.equal(getAlipayGatewayUrl('production'), 'https://openapi.alipay.com/gateway.do');
  assert.equal(resolveAlipayGatewayUrl('', 'sandbox'), 'https://openapi-sandbox.dl.alipaydev.com/gateway.do');
  assert.equal(resolveAlipayGatewayUrl('', 'production'), 'https://openapi.alipay.com/gateway.do');
  assert.equal(resolveAlipayGatewayUrl('https://gw.example.com/gateway.do', 'sandbox'), 'https://gw.example.com/gateway.do');
});

await test('formatAlipayTimestamp 为北京时间 yyyy-MM-dd HH:mm:ss', () => {
  const ts = formatAlipayTimestamp(new Date('2026-12-15T02:03:04.000Z'));
  assert.equal(ts, '2026-12-15 10:03:04');
});

await test('extractJsonNodeRaw / verifyAlipayResponseSign 按原始 JSON 节点文本验签', async () => {
  const nodeRaw = '{"code":"10000","msg":"Success","nested":{"a":"}"},"out_trade_no":"EC1"}';
  const sign = await signRsa2(nodeRaw, alipayKeys.privateKey);
  const rawText = `{\n  "alipay_trade_query_response" : ${nodeRaw},\n  "sign": "${sign}"\n}`;
  assert.equal(extractJsonNodeRaw(rawText, 'alipay_trade_query_response'), nodeRaw);
  assert.equal(
    await verifyAlipayResponseSign(rawText, 'alipay_trade_query_response', sign, alipayKeys.publicKey),
    true
  );
  assert.equal(
    await verifyAlipayResponseSign(rawText, 'alipay_trade_query_response', sign, otherKeys.publicKey),
    false
  );
  assert.equal(
    await verifyAlipayResponseSign(rawText.replace('10000', '10001'), 'alipay_trade_query_response', sign, alipayKeys.publicKey),
    false
  );
  assert.equal(extractJsonNodeRaw('not json', 'alipay_trade_query_response'), null);
});

await test('parseNotifyForm 解析 urlencoded 异步通知参数', () => {
  const params = parseNotifyForm('out_trade_no=EC1&total_amount=199.00&subject=%E7%94%B5%E5%95%86+%E7%AD%96%E5%BA%93');
  assert.equal(params.out_trade_no, 'EC1');
  assert.equal(params.total_amount, '199.00');
  assert.equal(params.subject, '电商 策库');
});

await test('服务端 API 参数构造：trade.query / refund / refund.query / close', async () => {
  const queryParams = await buildTradeQueryParams({
    appId: '2021',
    privateKeyPem: appKeys.privateKey,
    outTradeNo: 'EC1',
    timestamp: '2026-12-15 10:00:00',
  });
  assert.equal(queryParams.method, 'alipay.trade.query');
  assert.deepEqual(JSON.parse(queryParams.biz_content), { out_trade_no: 'EC1' });
  assert.equal(await verifyRsa2(buildRequestSignContent(queryParams), queryParams.sign, appKeys.publicKey), true);

  const refundParams = await buildRefundParams({
    appId: '2021',
    privateKeyPem: appKeys.privateKey,
    outTradeNo: 'EC1',
    refundAmount: '50.00',
    outRequestNo: 'RF-001',
    reason: '用户申请',
    timestamp: '2026-12-15 10:00:00',
  });
  assert.equal(refundParams.method, 'alipay.trade.refund');
  assert.deepEqual(JSON.parse(refundParams.biz_content), {
    out_trade_no: 'EC1',
    refund_amount: '50.00',
    out_request_no: 'RF-001',
    refund_reason: '用户申请',
  });
  assert.equal(await verifyRsa2(buildRequestSignContent(refundParams), refundParams.sign, appKeys.publicKey), true);

  const refundQueryParams = await buildRefundQueryParams({
    appId: '2021',
    privateKeyPem: appKeys.privateKey,
    outTradeNo: 'EC1',
    outRequestNo: 'RF-001',
  });
  assert.equal(refundQueryParams.method, 'alipay.trade.fastpay.refund.query');
  assert.deepEqual(JSON.parse(refundQueryParams.biz_content), {
    out_trade_no: 'EC1',
    out_request_no: 'RF-001',
  });

  const closeParams = await buildCloseParams({
    appId: '2021',
    privateKeyPem: appKeys.privateKey,
    outTradeNo: 'EC1',
  });
  assert.equal(closeParams.method, 'alipay.trade.close');
  assert.deepEqual(JSON.parse(closeParams.biz_content), { out_trade_no: 'EC1' });
});

/* -------------------------------------------------------------------------- */
/* 2. 目录与金额                                                               */
/* -------------------------------------------------------------------------- */

section('2. 统一目录 / 服务端计价 / 金额计算');

await test('parseAmountToCents / formatCents 严格两位小数', () => {
  assert.equal(parseAmountToCents('199.00'), 19900);
  assert.equal(parseAmountToCents('99.9'), 9990);
  assert.equal(parseAmountToCents('¥1,299.50'), 129950);
  assert.equal(parseAmountToCents(199), 19900);
  assert.equal(parseAmountToCents(1e300), null);
  assert.equal(parseAmountToCents(Number.MAX_SAFE_INTEGER), null);
  assert.equal(parseAmountToCents('199.001'), null);
  assert.equal(parseAmountToCents('-1'), null);
  assert.equal(parseAmountToCents('abc'), null);
  assert.equal(parseAmountToCents(NaN), null);
  assert.equal(formatCents(19900), '199.00');
  assert.equal(formatCents(9990), '99.90');
  assert.equal(formatCents(1), '0.01');
});

await test('DEFAULT_CATALOG 包含 3 个主站会员 + store-pro + 6 个商店商品，定价与 site-config 对齐', () => {
  assert.equal(DEFAULT_CATALOG.length, 10);
  const byId = Object.fromEntries(DEFAULT_CATALOG.map((item) => [item.skuId, item]));

  // 主站会员
  assert.equal(byId['pro-annual'].bizType, 'membership');
  assert.equal(byId['pro-annual'].memberPrice, 199);
  assert.equal(byId['pro-lifetime'].bizType, 'membership');
  assert.equal(byId['pro-lifetime'].memberPrice, 99);
  assert.equal(byId['pro-lifetime-regular'].bizType, 'membership');
  assert.equal(byId['pro-lifetime-regular'].memberPrice, 299);

  // 独立商店
  assert.equal(byId['store-pro'].bizType, 'store');
  assert.equal(byId['store-pro'].memberPrice, 99);
  const storeExpect = {
    'chatgpt-plus': [138, 168],
    'claude-pro': [148, 180],
    'cursor-pro': [118, 140],
    'us-apple-gift': [75, 88],
    'hk-apple-gift': [78, 92],
    'cloud-api': [99, 129],
  };
  for (const [skuId, [memberPrice, referencePrice]] of Object.entries(storeExpect)) {
    assert.equal(byId[skuId].bizType, 'store', skuId);
    assert.equal(byId[skuId].memberPrice, memberPrice, `${skuId} memberPrice`);
    assert.equal(byId[skuId].referencePrice, referencePrice, `${skuId} referencePrice`);
    assert.equal(byId[skuId].active, true, `${skuId} active`);
    assert.ok(byId[skuId].instructions && byId[skuId].instructions.length > 0, `${skuId} instructions`);
  }
});

await test('resolveUnitPriceCents：会员/store-pro 固定价，商店商品按 isStorePro 取会员价或常规价', () => {
  const byId = Object.fromEntries(DEFAULT_CATALOG.map((item) => [item.skuId, item]));
  // 主站会员：即使传 isStorePro=true 也不能打折/改价
  assert.equal(resolveUnitPriceCents(byId['pro-annual'], false), 19900);
  assert.equal(resolveUnitPriceCents(byId['pro-annual'], true), 19900);
  assert.equal(resolveUnitPriceCents(byId['pro-lifetime'], false), 9900);
  assert.equal(resolveUnitPriceCents(byId['pro-lifetime'], true), 9900);
  assert.equal(resolveUnitPriceCents(byId['pro-lifetime-regular'], true), 29900);
  // store-pro 固定 ¥99，不受 isStorePro 影响
  assert.equal(resolveUnitPriceCents(byId['store-pro'], false), 9900);
  assert.equal(resolveUnitPriceCents(byId['store-pro'], true), 9900);
  // 商店商品
  assert.equal(resolveUnitPriceCents(byId['chatgpt-plus'], false), 16800);
  assert.equal(resolveUnitPriceCents(byId['chatgpt-plus'], true), 13800);
  assert.equal(resolveUnitPriceCents(byId['cloud-api'], false), 12900);
  assert.equal(resolveUnitPriceCents(byId['cloud-api'], true), 9900);
});

await test('sanitizeCatalogItem 白名单清洗：丢弃 cost/margin/profit/secret，校验 bizType 与价格', () => {
  const item = sanitizeCatalogItem(
    {
      skuId: 'chatgpt-plus',
      name: 'ChatGPT Plus',
      memberPrice: '138.00',
      referencePrice: 168,
      active: true,
      cost: 80,
      margin: 0.5,
      profit: 58,
      internalNote: 'secret',
      supplierToken: 'abc',
    },
    { fallbackBizType: 'store' }
  );
  assert.deepEqual(item, {
    skuId: 'chatgpt-plus',
    name: 'ChatGPT Plus',
    bizType: 'store',
    memberPrice: 138,
    referencePrice: 168,
    active: true,
  });
  assert.ok(!('cost' in item) && !('margin' in item) && !('profit' in item));
  assert.equal(sanitizeCatalogItem({ skuId: 'pro-test', name: 'x', memberPrice: 1, referencePrice: 1 }).bizType, 'membership');
  assert.equal(sanitizeCatalogItem({ skuId: 'other', name: 'x', memberPrice: 1, referencePrice: 1 }).bizType, 'store');
  assert.throws(() => sanitizeCatalogItem({ skuId: 'bad id', name: 'x', memberPrice: 1, referencePrice: 1 }));
  assert.throws(() => sanitizeCatalogItem({ skuId: 'x', name: 'x', memberPrice: 10, referencePrice: 9 }));
  assert.throws(() => sanitizeCatalogItem({ skuId: 'x', name: 'x', memberPrice: 0, referencePrice: 1 }));
  assert.throws(() => sanitizeCatalogItem({ skuId: 'x', name: 'x', memberPrice: 1, referencePrice: 1, bizType: 'other' }));
  assert.throws(() => sanitizeCatalogItems([{ skuId: 'x', name: 'x', memberPrice: 1, referencePrice: 1 }, { skuId: 'x', name: 'y', memberPrice: 1, referencePrice: 1 }]));
});

await test('KV catalog:default 覆盖默认目录，缺失字段保留默认值；旧 key catalog:current 可回退读取', async () => {
  const kv = new MemoryKV();
  await kv.put(
    CATALOG_KEY,
    JSON.stringify({
      items: [{ skuId: 'chatgpt-plus', name: 'ChatGPT Plus 特惠', memberPrice: 139, referencePrice: 170 }],
      updatedAt: '2026-12-15T00:00:00.000Z',
    })
  );
  const catalog = await getEffectiveCatalog(kv);
  const sku = catalog.find((item) => item.skuId === 'chatgpt-plus');
  assert.equal(sku.memberPrice, 139);
  assert.equal(sku.referencePrice, 170);
  assert.equal(sku.bizType, 'store');
  assert.ok(sku.instructions.includes('专属激活凭证码'));
  assert.equal(catalog.length, 10);

  const legacyKv = new MemoryKV();
  await legacyKv.put(
    LEGACY_CATALOG_KEY,
    JSON.stringify([{ skuId: 'cloud-api', name: '海外云与 API 充值协助', memberPrice: 100, referencePrice: 120, active: false }])
  );
  const legacyCatalog = await getEffectiveCatalog(legacyKv);
  const cloud = legacyCatalog.find((item) => item.skuId === 'cloud-api');
  assert.equal(cloud.memberPrice, 100);
  assert.equal(cloud.active, false);
  assert.equal(cloud.bizType, 'store');
});

/* -------------------------------------------------------------------------- */
/* 3. 健康检查 / 运行模式隔离 / CORS                                            */
/* -------------------------------------------------------------------------- */

section('3. 运行模式 / 健康检查 / CORS');

await test('getPaymentMode：缺凭证自动 demo；PAYMENT_MODE=demo 与 MOCK_MODE=true 强制 demo；ALIPAY_ENV 区分 sandbox/production', () => {
  assert.equal(getPaymentMode(makeDemoEnv()), 'demo');
  assert.equal(getPaymentMode(makeEnv({ PAYMENT_MODE: 'demo' })), 'demo');
  assert.equal(getPaymentMode(makeEnv({ MOCK_MODE: 'true' })), 'demo');
  assert.equal(getPaymentMode(makeEnv({ ALIPAY_ENV: 'sandbox' })), 'sandbox');
  assert.equal(getPaymentMode(makeEnv({ ALIPAY_ENV: 'production' })), 'production');
  // 旧版兼容：ALIPAY_SANDBOX=true
  assert.equal(getPaymentMode(makeEnv({ ALIPAY_ENV: '', ALIPAY_SANDBOX: 'true' })), 'sandbox');
  // 均未设置时默认 production（生产凭证场景）
  assert.equal(getPaymentMode(makeEnv({ ALIPAY_ENV: '', ALIPAY_SANDBOX: '' })), 'production');
});

await test('GET /api/health：返回运行模式、可用 SKU 数、CORS 状态，不泄露任何密钥', async () => {
  const demoEnv = makeDemoEnv({ ALLOWED_ORIGINS: '' });
  const demoHealth = await call(demoEnv, 'GET', '/api/health');
  assert.equal(demoHealth.status, 200);
  assert.equal(demoHealth.json.ok, true);
  assert.equal(demoHealth.json.service, 'alipay-store-api');
  assert.equal(demoHealth.json.mode, 'demo');
  assert.equal(demoHealth.json.gateway, 'demo');
  assert.equal(demoHealth.json.skuCount, 10);
  assert.equal(demoHealth.json.activeSkuCount, 10);
  assert.equal(demoHealth.json.cors.configured, false);
  assert.deepEqual(demoHealth.json.cors.allowedOrigins, [
    'https://milo2026ok.github.io',
    'http://localhost:4321',
    'http://127.0.0.1:4321',
  ]);

  const sandboxEnv = makeEnv();
  const sandboxHealth = await call(sandboxEnv, 'GET', '/api/health');
  assert.equal(sandboxHealth.json.mode, 'sandbox');
  assert.equal(sandboxHealth.json.gateway, 'https://openapi-sandbox.dl.alipaydev.com/gateway.do');
  assert.equal(sandboxHealth.json.cors.configured, true);

  const prodHealth = await call(makeEnv({ ALIPAY_ENV: 'production' }), 'GET', '/api/health');
  assert.equal(prodHealth.json.mode, 'production');
  assert.equal(prodHealth.json.gateway, 'https://openapi.alipay.com/gateway.do');

  const customHealth = await call(makeEnv({ ALIPAY_GATEWAY_URL: 'https://gw.example.com/gateway.do' }), 'GET', '/api/health');
  assert.equal(customHealth.json.gateway, 'https://gw.example.com/gateway.do');

  // 任何密钥片段都不得出现在 health 响应中
  const privateKeyChunk = appKeys.privateKey.split('\n')[1].slice(0, 32);
  const publicKeyChunk = alipayKeys.publicKey.split('\n')[1].slice(0, 32);
  assert.ok(!sandboxHealth.text.includes(privateKeyChunk));
  assert.ok(!sandboxHealth.text.includes(publicKeyChunk));
  assert.ok(!sandboxHealth.text.includes(ADMIN_TOKEN));
  assert.ok(!sandboxHealth.text.includes('2021000000000001'));
});

await test('CORS：白名单 Origin 回显、预检 204，非白名单 403 / 不回声', async () => {
  const env = makeEnv();
  const allowed = await call(env, 'OPTIONS', '/api/orders/create', { origin: 'https://shop.example.com' });
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('Access-Control-Allow-Origin'), 'https://shop.example.com');
  assert.equal(allowed.headers.get('Vary'), 'Origin');

  const forbidden = await call(env, 'OPTIONS', '/api/orders/create', { origin: 'https://evil.example.com' });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.json.code, 'CORS_FORBIDDEN');

  const actual = await call(env, 'GET', '/api/health', { origin: 'https://shop.example.com' });
  assert.equal(actual.headers.get('Access-Control-Allow-Origin'), 'https://shop.example.com');
  const actualDenied = await call(env, 'GET', '/api/health', { origin: 'https://evil.example.com' });
  assert.equal(actualDenied.headers.get('Access-Control-Allow-Origin'), null);
});

/* -------------------------------------------------------------------------- */
/* 4. returnUrl 白名单                                                          */
/* -------------------------------------------------------------------------- */

section('4. returnUrl 防开放重定向');

await test('resolveReturnUrl：默认指向 `${PUBLIC_SITE_URL}/pay/result/` 并附带 orderNo', () => {
  const env = makeEnv({ PUBLIC_SITE_URL: '' });
  const url = resolveReturnUrl(env, undefined, 'EC20261215000000ABCDEF12');
  assert.equal(
    url,
    'https://milo2026ok.github.io/ecom-space/pay/result/?orderNo=EC20261215000000ABCDEF12'
  );

  const subpathEnv = makeEnv({ PUBLIC_SITE_URL: 'https://shop.example.com/app/' });
  assert.equal(
    resolveReturnUrl(subpathEnv, '', 'EC1'),
    'https://shop.example.com/app/pay/result/?orderNo=EC1'
  );
  const explicitResultEnv = makeEnv({ PUBLIC_SITE_URL: 'https://shop.example.com/app/pay/result' });
  assert.equal(
    resolveReturnUrl(explicitResultEnv, undefined, 'EC1'),
    'https://shop.example.com/app/pay/result/?orderNo=EC1'
  );
});

await test('resolveReturnUrl：白名单内 Origin 允许并保留原 query/hash；非法与绕过写法一律拒绝', () => {
  const env = makeEnv();
  const okGithub = resolveReturnUrl(env, 'https://milo2026ok.github.io/ecom-space/pay/result/?from=store#done', 'EC1');
  assert.equal(okGithub, 'https://milo2026ok.github.io/ecom-space/pay/result/?from=store&orderNo=EC1#done');
  assert.equal(resolveReturnUrl(env, 'http://localhost:4321/pay/result/', 'EC2'), 'http://localhost:4321/pay/result/?orderNo=EC2');
  assert.equal(resolveReturnUrl(env, 'http://127.0.0.1:4321/pay/result/', 'EC3'), 'http://127.0.0.1:4321/pay/result/?orderNo=EC3');

  const badInputs = [
    'https://evil.example.com/pay/result/',
    'https://milo2026ok.github.io.evil.example.com/pay/result/',
    'https://milo2026ok.github.io@evil.example.com/pay/result/',
    'https://evil.example.com#@milo2026ok.github.io',
    'http://milo2026ok.github.io/pay/result/',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    '//evil.example.com/pay/result/',
    'https://shop.example.com.evil.example.com/',
    'ftp://milo2026ok.github.io/x',
    'http://localhost:9999/pay/result/',
    'https://user:pass@milo2026ok.github.io/pay/result/',
    'not a url',
    'https://shop.example.com/' + 'a'.repeat(600),
  ];
  for (const bad of badInputs) {
    assert.throws(() => resolveReturnUrl(env, bad, 'EC1'), /returnUrl/, `应拒绝 ${bad}`);
  }
  assert.throws(() => resolveReturnUrl(env, 12345, 'EC1'));
});

await test('ALLOWED_RETURN_ORIGINS 环境变量可覆盖默认白名单（缺省 returnUrl 仍走 PUBLIC_SITE_URL）', () => {
  const env = makeEnv({ ALLOWED_RETURN_ORIGINS: 'https://pay.example.com', PUBLIC_SITE_URL: 'https://site.example.com/app' });
  assert.equal(resolveReturnUrl(env, 'https://pay.example.com/pay/result/', 'EC1'), 'https://pay.example.com/pay/result/?orderNo=EC1');
  assert.throws(() => resolveReturnUrl(env, 'https://pay.example.com/result', 'EC1'));
  assert.throws(() => resolveReturnUrl(env, 'https://pay.example.com/store/', 'EC1'));
  assert.throws(() => resolveReturnUrl(env, 'https://milo2026ok.github.io/pay/result/', 'EC1'));
  assert.equal(resolveReturnUrl(env, undefined, 'EC1'), 'https://site.example.com/app/pay/result/?orderNo=EC1');
});

await test('创建订单时非法 returnUrl 返回 400 INVALID_RETURN_URL，且不消耗库存', async () => {
  const env = makeDemoEnv();
  await importStock(env, 'pro-annual', ['PRO-1']);
  const res = await createOrder(env, { skuId: 'pro-annual', returnUrl: 'https://evil.example.com/steal' });
  assert.equal(res.status, 400);
  assert.equal(res.json.code, 'INVALID_RETURN_URL');
  assert.deepEqual(await readStockCodes(env, 'pro-annual'), ['PRO-1']);
});

/* -------------------------------------------------------------------------- */
/* 5. 创建订单（demo 模式）与服务端计价                                         */
/* -------------------------------------------------------------------------- */

section('5. 创建订单（demo 模式）+ 服务端计价权威');

await test('未配置凭证自动进入 demo 模式：返回完整 Vibe Pay 字段且不伪装真实支付', async () => {
  const env = makeDemoEnv();
  await importStock(env, 'pro-annual', ['PRO-ANNUAL-001', 'PRO-ANNUAL-002']);
  const res = await createOrder(env, { skuId: 'pro-annual', contact: 'buyer@example.com' });
  assert.equal(res.status, 200, res.text);
  const data = res.json;
  assert.equal(data.ok, true);
  assert.equal(data.status, 'PENDING');
  assert.equal(data.mode, 'demo');
  assert.equal(data.payMethod, 'alipay_page_pay');
  assert.equal(data.skuId, 'pro-annual');
  assert.equal(data.skuTitle, '电商策库 · 工具与资料年度会员');
  assert.equal(data.bizType, 'membership');
  assert.equal(data.amount, '199.00');
  assert.equal(data.unitPrice, '199.00');
  assert.equal(data.quantity, 1);
  assert.match(data.orderNo, /^EC\d{14}[0-9A-F]{8}$/);
  assert.match(data.queryToken, /^[0-9a-f]{48}$/);
  assert.match(data.payRedirectUrl, /^https:\/\/api\.example\.com\/api\/orders\/pay\?orderNo=EC/);
  assert.ok(data.payRedirectUrl.includes(`token=${data.queryToken}`));
  assert.ok(data.payFormHtml.includes('/api/orders/pay'));
  assert.ok(data.payFormHtml.includes(data.orderNo));
  assert.equal(data.returnUrl, `https://milo2026ok.github.io/ecom-space/pay/result/?orderNo=${data.orderNo}`);
  assert.ok(Date.parse(data.expiresAt) > Date.now());
  assert.equal(data.qrCode, undefined);

  const kvOrder = await getOrderFromKv(env, data.orderNo);
  assert.equal(kvOrder.mode, 'demo');
  assert.equal(kvOrder.status, 'PENDING');
  assert.equal(kvOrder.bizType, 'membership');
  assert.equal(kvOrder.payMethod, 'alipay_page_pay');
  assert.equal(kvOrder.returnUrl, data.returnUrl);
  assert.equal(kvOrder.amountCents, 19900);
  assert.equal(kvOrder.queryToken, data.queryToken);
});

await test('PAYMENT_MODE=demo 显式强制演示模式（即使已配置真实密钥）', async () => {
  const env = makeEnv({ PAYMENT_MODE: 'demo' });
  await importStock(env, 'pro-annual', ['PRO-1']);
  const res = await createOrder(env, { skuId: 'pro-annual' });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.mode, 'demo');
  assert.ok(res.json.payFormHtml.includes('/api/orders/pay'));
});

await test('MOCK_MODE=true 旧版开关映射为 demo 模式', async () => {
  const env = makeDemoEnv({ MOCK_MODE: 'true' });
  await importStock(env, 'pro-annual', ['PRO-1']);
  const res = await createOrder(env, { skuId: 'pro-annual' });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.mode, 'demo');
});

await test('服务端计价忽略前端 amount/price/total_amount；主站会员固定价不受 isStorePro 影响', async () => {
  const env = makeDemoEnv();
  await importStock(env, 'pro-annual', Array.from({ length: 10 }, (_, i) => `PA-${i}`));
  await importStock(env, 'pro-lifetime', Array.from({ length: 10 }, (_, i) => `PL-${i}`));
  await importStock(env, 'pro-lifetime-regular', Array.from({ length: 10 }, (_, i) => `PR-${i}`));
  await importStock(env, 'store-pro', Array.from({ length: 10 }, (_, i) => `SP-${i}`));
  await importStock(env, 'chatgpt-plus', Array.from({ length: 10 }, (_, i) => `GPT-${i}`));

  const annual = await createOrder(env, {
    skuId: 'pro-annual',
    isStorePro: true,
    amount: 0.01,
    price: 0.01,
    total_amount: '0.01',
  });
  assert.equal(annual.status, 200, annual.text);
  assert.equal(annual.json.amount, '199.00');

  const lifetime = await createOrder(env, { skuId: 'pro-lifetime', isStorePro: true, amount: 1 });
  assert.equal(lifetime.json.amount, '99.00');

  const lifetimeRegular = await createOrder(env, { skuId: 'pro-lifetime-regular', amount: '1.00' });
  assert.equal(lifetimeRegular.json.amount, '299.00');

  const storeProNonMember = await createOrder(env, { skuId: 'store-pro', isStorePro: false, amount: 0.01 });
  assert.equal(storeProNonMember.json.amount, '99.00');
  const storeProMember = await createOrder(env, { skuId: 'store-pro', isStorePro: true });
  assert.equal(storeProMember.json.amount, '99.00');

  const nonMember = await createOrder(env, { skuId: 'chatgpt-plus', quantity: 2, isStorePro: false, amount: 0.01 });
  assert.equal(nonMember.status, 200, nonMember.text);
  assert.equal(nonMember.json.amount, '336.00');
  assert.equal(nonMember.json.unitPrice, '168.00');
  assert.equal(nonMember.json.quantity, 2);

  const member = await createOrder(env, { skuId: 'chatgpt-plus', quantity: 2, isStorePro: true, amount: 0.01 });
  assert.equal(member.status, 200, member.text);
  assert.equal(member.json.amount, '276.00');
  assert.equal(member.json.unitPrice, '138.00');
  assert.equal(member.json.isStorePro, true);
});

await test('bizType 与 SKU 隔离：membership 传 store 或非法值被拒绝', async () => {
  const env = makeDemoEnv();
  await importStock(env, 'pro-annual', ['PA-1']);
  await importStock(env, 'chatgpt-plus', ['GPT-1']);

  const mismatch1 = await createOrder(env, { skuId: 'pro-annual', bizType: 'store' });
  assert.equal(mismatch1.status, 400);
  assert.equal(mismatch1.json.code, 'BIZ_TYPE_MISMATCH');
  const mismatch2 = await createOrder(env, { skuId: 'chatgpt-plus', bizType: 'membership' });
  assert.equal(mismatch2.status, 400);
  assert.equal(mismatch2.json.code, 'BIZ_TYPE_MISMATCH');
  const invalid = await createOrder(env, { skuId: 'pro-annual', bizType: 'vip' });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.code, 'INVALID_BIZ_TYPE');

  const ok = await createOrder(env, { skuId: 'pro-annual', bizType: 'membership' });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.bizType, 'membership');
  const okStore = await createOrder(env, { skuId: 'chatgpt-plus', bizType: 'store' });
  assert.equal(okStore.status, 200, okStore.text);
  assert.equal(okStore.json.bizType, 'store');
});

await test('参数与库存校验：缺 skuId / 非法数量 / 未知 SKU / 下架 / 库存不足', async () => {
  const env = makeDemoEnv();
  await importStock(env, 'chatgpt-plus', ['GPT-1']);
  await env.STORE_KV.put(
    CATALOG_KEY,
    JSON.stringify({ items: [{ skuId: 'hk-apple-gift', name: '港区 Apple 礼品卡', memberPrice: 78, referencePrice: 92, active: false }] })
  );

  const missingSku = await createOrder(env, {});
  assert.equal(missingSku.status, 400);
  assert.equal(missingSku.json.code, 'MISSING_SKU');

  const badSku = await createOrder(env, { skuId: '../etc' });
  assert.equal(badSku.status, 400);
  assert.equal(badSku.json.code, 'INVALID_SKU');

  for (const quantity of [0, 21, 1.5, '2']) {
    const res = await createOrder(env, { skuId: 'chatgpt-plus', quantity });
    assert.equal(res.status, 400, `quantity=${quantity}`);
    assert.equal(res.json.code, 'INVALID_QUANTITY');
  }

  const unknown = await createOrder(env, { skuId: 'not-exist' });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.json.code, 'SKU_NOT_FOUND');

  const inactive = await createOrder(env, { skuId: 'hk-apple-gift' });
  assert.equal(inactive.status, 409);
  assert.equal(inactive.json.code, 'SKU_INACTIVE');

  const noStock = await createOrder(env, { skuId: 'chatgpt-plus', quantity: 2 });
  assert.equal(noStock.status, 409);
  assert.equal(noStock.json.code, 'OUT_OF_STOCK');

  const ok = await createOrder(env, { skuId: 'chatgpt-plus', quantity: 1 });
  assert.equal(ok.status, 200, ok.text);
});

/* -------------------------------------------------------------------------- */
/* 6. alipay.trade.page.pay / GET /api/orders/pay                              */
/* -------------------------------------------------------------------------- */

section('6. 支付宝收银台 page.pay 与 GET /api/orders/pay');

await test('sandbox 模式创建订单：payFormHtml 为支付宝沙箱网关 POST 自动提交表单，签名可验', async () => {
  const env = makeEnv();
  await importStock(env, 'pro-annual', ['PA-1']);
  const res = await createOrder(env, { skuId: 'pro-annual', returnUrl: 'http://localhost:4321/ecom-space/pay/result/' });
  assert.equal(res.status, 200, res.text);
  const data = res.json;
  assert.equal(data.mode, 'sandbox');
  assert.equal(data.payMethod, 'alipay_page_pay');
  assert.equal(data.amount, '199.00');

  const html = data.payFormHtml;
  assert.equal(
    extractFormAction(html),
    'https://openapi-sandbox.dl.alipaydev.com/gateway.do?charset=utf-8'
  );
  assert.match(html, /method="POST"/);
  assert.match(html, /document\.forms\['alipaysubmit'\]\.submit\(\)/);

  const params = extractFormParams(html);
  assert.equal(params.method, 'alipay.trade.page.pay');
  assert.equal(params.app_id, '2021000000000001');
  assert.equal(params.sign_type, 'RSA2');
  assert.equal(params.return_url, `http://localhost:4321/ecom-space/pay/result/?orderNo=${data.orderNo}`);
  assert.equal(params.notify_url, 'https://api.example.com/api/alipay/notify');
  const biz = JSON.parse(params.biz_content);
  assert.equal(biz.out_trade_no, data.orderNo);
  assert.equal(biz.total_amount, '199.00');
  assert.equal(biz.product_code, 'FAST_INSTANT_TRADE_PAY');
  assert.ok(biz.subject.includes('电商策库'));
  assert.equal(await verifyRsa2(buildRequestSignContent(params), params.sign, appKeys.publicKey), true);
});

await test('本地请求且未配置公网地址时省略 notify_url；ALIPAY_NOTIFY_URL / WORKER_PUBLIC_URL 可显式配置', async () => {
  const env = makeEnv();
  await importStock(env, 'pro-annual', ['PA-1', 'PA-2', 'PA-3']);

  const localRes = await createOrder(env, { skuId: 'pro-annual' }, { base: 'http://127.0.0.1:8787' });
  assert.equal(localRes.status, 200, localRes.text);
  const localParams = extractFormParams(localRes.json.payFormHtml);
  assert.equal(localParams.notify_url, undefined);
  assert.equal(localRes.json.payRedirectUrl.startsWith('http://127.0.0.1:8787/api/orders/pay?'), true);

  const notifyEnv = makeEnv({ ALIPAY_NOTIFY_URL: 'https://hooks.example.com/alipay/notify' });
  await importStock(notifyEnv, 'pro-annual', ['PA-1']);
  const notifyRes = await createOrder(notifyEnv, { skuId: 'pro-annual' });
  assert.equal(extractFormParams(notifyRes.json.payFormHtml).notify_url, 'https://hooks.example.com/alipay/notify');

  const workerEnv = makeEnv({ WORKER_PUBLIC_URL: 'https://pay.example.workers.dev/' });
  await importStock(workerEnv, 'pro-annual', ['PA-1']);
  const workerRes = await createOrder(workerEnv, { skuId: 'pro-annual' }, { base: 'http://127.0.0.1:8787' });
  assert.equal(
    extractFormParams(workerRes.json.payFormHtml).notify_url,
    'https://pay.example.workers.dev/api/alipay/notify'
  );
  assert.equal(workerRes.json.payRedirectUrl.startsWith('https://pay.example.workers.dev/api/orders/pay?'), true);
});

await test('production 模式使用正式网关；旧版 ALIPAY_SANDBOX=true 走沙箱；ALIPAY_GATEWAY_URL 可覆盖', async () => {
  const prodEnv = makeEnv({ ALIPAY_ENV: 'production' });
  await importStock(prodEnv, 'pro-annual', ['PA-1']);
  const prodRes = await createOrder(prodEnv, { skuId: 'pro-annual' });
  assert.equal(prodRes.json.mode, 'production');
  assert.equal(extractFormAction(prodRes.json.payFormHtml), 'https://openapi.alipay.com/gateway.do?charset=utf-8');

  const legacyEnv = makeEnv({ ALIPAY_ENV: '', ALIPAY_SANDBOX: 'true' });
  await importStock(legacyEnv, 'pro-annual', ['PA-1']);
  const legacyRes = await createOrder(legacyEnv, { skuId: 'pro-annual' });
  assert.equal(legacyRes.json.mode, 'sandbox');
  assert.equal(
    extractFormAction(legacyRes.json.payFormHtml),
    'https://openapi-sandbox.dl.alipaydev.com/gateway.do?charset=utf-8'
  );

  const customEnv = makeEnv({ ALIPAY_GATEWAY_URL: 'https://gw.example.com/gateway.do' });
  await importStock(customEnv, 'pro-annual', ['PA-1']);
  const customRes = await createOrder(customEnv, { skuId: 'pro-annual' });
  assert.equal(extractFormAction(customRes.json.payFormHtml), 'https://gw.example.com/gateway.do?charset=utf-8');
  const payPage = await call(customEnv, 'GET', `/api/orders/pay?orderNo=${customRes.json.orderNo}&token=${customRes.json.queryToken}`);
  assert.equal(payPage.status, 200);
  assert.equal(extractFormAction(payPage.text), 'https://gw.example.com/gateway.do?charset=utf-8');
});

await test('GET /api/orders/pay：校验 token，返回 text/html 自动提交表单到支付宝收银台', async () => {
  const env = makeEnv();
  await importStock(env, 'pro-annual', ['PA-1']);
  const created = await createOrder(env, { skuId: 'pro-annual' });
  const { orderNo, queryToken } = created.json;

  const missing = await call(env, 'GET', '/api/orders/pay');
  assert.equal(missing.status, 400);
  assert.equal(missing.json.code, 'MISSING_PARAMS');

  const wrongToken = await call(env, 'GET', `/api/orders/pay?orderNo=${orderNo}&token=deadbeef`);
  assert.equal(wrongToken.status, 403);
  assert.equal(wrongToken.json.code, 'FORBIDDEN');

  const notFound = await call(env, 'GET', `/api/orders/pay?orderNo=EC00000000000000FFFFFFFF&token=deadbeef`);
  assert.equal(notFound.status, 404);
  assert.equal(notFound.json.code, 'ORDER_NOT_FOUND');

  const ok = await call(env, 'GET', `/api/orders/pay?orderNo=${orderNo}&token=${queryToken}`);
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('Content-Type') || '', /^text\/html; charset=utf-8$/);
  assert.equal(ok.headers.get('Cache-Control'), 'no-store');
  assert.equal(
    extractFormAction(ok.text),
    'https://openapi-sandbox.dl.alipaydev.com/gateway.do?charset=utf-8'
  );
  const params = extractFormParams(ok.text);
  assert.equal(params.method, 'alipay.trade.page.pay');
  assert.equal(params.app_id, '2021000000000001');
  const biz = JSON.parse(params.biz_content);
  assert.equal(biz.out_trade_no, orderNo);
  assert.equal(biz.total_amount, '199.00');
  assert.equal(biz.product_code, 'FAST_INSTANT_TRADE_PAY');
  assert.equal(params.return_url, created.json.returnUrl);
  assert.equal(await verifyRsa2(buildRequestSignContent(params), params.sign, appKeys.publicKey), true);
});

await test('GET /api/orders/pay（demo）：输出清晰的演示确认页，订单信息正确转义防 XSS', async () => {
  const env = makeDemoEnv();
  await env.STORE_KV.put(
    CATALOG_KEY,
    JSON.stringify({
      items: [
        {
          skuId: 'pro-annual',
          name: '<script>alert("xss")</script>年度会员',
          memberPrice: 199,
          referencePrice: 199,
        },
      ],
    })
  );
  await importStock(env, 'pro-annual', ['PA-1']);
  const created = await createOrder(env, { skuId: 'pro-annual' });
  assert.equal(created.status, 200, created.text);
  const { orderNo, queryToken } = created.json;

  const page = await call(env, 'GET', `/api/orders/pay?orderNo=${orderNo}&token=${queryToken}`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('Content-Type') || '', /^text\/html; charset=utf-8$/);
  assert.ok(page.text.includes('DEMO 演示模式 · 非真实支付'));
  assert.ok(page.text.includes('不会产生任何真实扣款'));
  assert.ok(page.text.includes(orderNo));
  assert.ok(page.text.includes('¥199.00'));
  assert.ok(page.text.includes('action="/api/orders/demo-confirm"'));
  assert.ok(page.text.includes(`value="${orderNo}"`));
  assert.ok(page.text.includes(`value="${queryToken}"`));
  assert.ok(page.text.includes(created.json.returnUrl));
  assert.ok(!page.text.includes('<script>alert("xss")</script>'));
  assert.ok(page.text.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;年度会员'));
});

await test('GET /api/orders/pay：已支付订单 302 回跳 returnUrl；过期 410；已关闭 409', async () => {
  const env = makeDemoEnv();
  await importStock(env, 'pro-annual', ['PA-1', 'PA-2']);
  const created = await createOrder(env, { skuId: 'pro-annual' });
  const { orderNo, queryToken } = created.json;
  await call(env, 'POST', '/api/orders/demo-confirm', { body: { orderNo, token: queryToken } });

  const paidPage = await call(env, 'GET', `/api/orders/pay?orderNo=${orderNo}&token=${queryToken}`);
  assert.equal(paidPage.status, 302);
  assert.equal(paidPage.headers.get('Location'), created.json.returnUrl);

  const expiredCreated = await createOrder(env, { skuId: 'pro-annual' });
  const expiredOrder = await getOrderFromKv(env, expiredCreated.json.orderNo);
  expiredOrder.expiresAt = new Date(Date.now() - 1000).toISOString();
  await env.STORE_KV.put(`order:${expiredOrder.orderNo}`, JSON.stringify(expiredOrder));
  const expiredPage = await call(
    env,
    'GET',
    `/api/orders/pay?orderNo=${expiredCreated.json.orderNo}&token=${expiredCreated.json.queryToken}`
  );
  assert.equal(expiredPage.status, 410);
  assert.ok(expiredPage.text.includes('订单已过期'));

  const closedCreated = await createOrder(env, { skuId: 'pro-annual' });
  const closeRes = await call(env, 'POST', '/api/admin/orders/close', {
    headers: adminHeaders(),
    body: { orderNo: closedCreated.json.orderNo },
  });
  assert.equal(closeRes.status, 200, closeRes.text);
  const closedPage = await call(
    env,
    'GET',
    `/api/orders/pay?orderNo=${closedCreated.json.orderNo}&token=${closedCreated.json.queryToken}`
  );
  assert.equal(closedPage.status, 409);
  assert.ok(closedPage.text.includes('订单已关闭'));
});

/* -------------------------------------------------------------------------- */
/* 7. demo-confirm / 旧版 mock-pay / 模式隔离                                   */
/* -------------------------------------------------------------------------- */

section('7. demo-confirm 与模式隔离');

await test('demo-confirm：模拟支付成功发卡、幂等重放不重复扣库存、token/过期校验', async () => {
  const env = makeDemoEnv();
  await importStock(env, 'pro-annual', ['PA-CODE-1', 'PA-CODE-2']);
  const created = await createOrder(env, { skuId: 'pro-annual' });
  const { orderNo, queryToken } = created.json;

  const missing = await call(env, 'POST', '/api/orders/demo-confirm', { body: { orderNo } });
  assert.equal(missing.status, 400);
  const wrong = await call(env, 'POST', '/api/orders/demo-confirm', { body: { orderNo, token: 'bad' } });
  assert.equal(wrong.status, 403);

  const confirmed = await call(env, 'POST', '/api/orders/demo-confirm', { body: { orderNo, token: queryToken } });
  assert.equal(confirmed.status, 200, confirmed.text);
  assert.equal(confirmed.json.status, 'PAID');
  assert.equal(confirmed.json.activationCode, 'PA-CODE-1');
  assert.ok(confirmed.json.instructions.includes('解锁会员'));
  assert.equal(confirmed.json.mode, 'demo');
  assert.equal(confirmed.json.skuTitle, '电商策库 · 工具与资料年度会员');
  assert.deepEqual(await readStockCodes(env, 'pro-annual'), ['PA-CODE-2']);

  const kvOrder = await getOrderFromKv(env, orderNo);
  assert.equal(kvOrder.status, 'PAID');
  assert.equal(kvOrder.tradeNo, `DEMO-${orderNo}`);
  assert.equal(kvOrder.paidAmountCents, 19900);

  const replay = await call(env, 'POST', '/api/orders/demo-confirm', { body: { orderNo, token: queryToken } });
  assert.equal(replay.status, 200);
  assert.equal(replay.json.status, 'PAID');
  assert.equal(replay.json.activationCode, 'PA-CODE-1');
  assert.deepEqual(await readStockCodes(env, 'pro-annual'), ['PA-CODE-2']);

  const expiredCreated = await createOrder(env, { skuId: 'pro-annual' });
  const expiredOrder = await getOrderFromKv(env, expiredCreated.json.orderNo);
  expiredOrder.expiresAt = new Date(Date.now() - 1000).toISOString();
  await env.STORE_KV.put(`order:${expiredOrder.orderNo}`, JSON.stringify(expiredOrder));
  const expired = await call(env, 'POST', '/api/orders/demo-confirm', {
    body: { orderNo: expiredCreated.json.orderNo, token: expiredCreated.json.queryToken },
  });
  assert.equal(expired.status, 409);
  assert.equal(expired.json.code, 'ORDER_EXPIRED');
});

await test('demo-confirm 支持 urlencoded 表单提交并 303 回跳 returnUrl（demo 页面无 JS 兜底）', async () => {
  const env = makeDemoEnv();
  await importStock(env, 'pro-annual', ['PA-1']);
  const created = await createOrder(env, { skuId: 'pro-annual' });
  const { orderNo, queryToken } = created.json;

  const res = await call(env, 'POST', '/api/orders/demo-confirm', {
    rawBody: new URLSearchParams({ orderNo, token: queryToken }).toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('Location'), created.json.returnUrl);
  const kvOrder = await getOrderFromKv(env, orderNo);
  assert.equal(kvOrder.status, 'PAID');
  assert.equal(kvOrder.activationCode, 'PA-1');
});

await test('demo-confirm 在 sandbox / production 模式返回 403 DEMO_DISABLED', async () => {
  for (const alipayEnv of ['sandbox', 'production']) {
    const env = makeEnv({ ALIPAY_ENV: alipayEnv });
    await importStock(env, 'pro-annual', ['PA-1']);
    const created = await createOrder(env, { skuId: 'pro-annual' });
    const res = await call(env, 'POST', '/api/orders/demo-confirm', {
      body: { orderNo: created.json.orderNo, token: created.json.queryToken },
    });
    assert.equal(res.status, 403, alipayEnv);
    assert.equal(res.json.code, 'DEMO_DISABLED');
    assert.equal((await getOrderFromKv(env, created.json.orderNo)).status, 'PENDING');
  }
});

await test('demo 模式下真实订单不能通过 demo-confirm 模拟支付（MODE_MISMATCH）', async () => {
  const sandboxEnv = makeEnv();
  await importStock(sandboxEnv, 'pro-annual', ['PA-1']);
  const created = await createOrder(sandboxEnv, { skuId: 'pro-annual' });
  assert.equal(created.json.mode, 'sandbox');

  // 同一份 KV 切换到 demo 环境（无密钥）
  const demoSameKvEnv = makeDemoEnv({ STORE_KV: sandboxEnv.STORE_KV });
  const res = await call(demoSameKvEnv, 'POST', '/api/orders/demo-confirm', {
    body: { orderNo: created.json.orderNo, token: created.json.queryToken },
  });
  assert.equal(res.status, 409);
  assert.equal(res.json.code, 'MODE_MISMATCH');
  assert.equal((await getOrderFromKv(sandboxEnv, created.json.orderNo)).status, 'PENDING');
});

await test('旧版 /api/orders/mock-pay：demo 下可用（tradeNo 前缀 MOCK-），非 demo 返回 404 MOCK_DISABLED', async () => {
  const demoEnv = makeDemoEnv();
  await importStock(demoEnv, 'pro-annual', ['PA-1']);
  const created = await createOrder(demoEnv, { skuId: 'pro-annual' });
  const ok = await call(demoEnv, 'POST', '/api/orders/mock-pay', {
    body: { orderNo: created.json.orderNo, token: created.json.queryToken },
  });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.status, 'PAID');
  assert.equal((await getOrderFromKv(demoEnv, created.json.orderNo)).tradeNo, `MOCK-${created.json.orderNo}`);

  const sandboxEnv = makeEnv();
  await importStock(sandboxEnv, 'pro-annual', ['PA-1']);
  const sandboxCreated = await createOrder(sandboxEnv, { skuId: 'pro-annual' });
  const disabled = await call(sandboxEnv, 'POST', '/api/orders/mock-pay', {
    body: { orderNo: sandboxCreated.json.orderNo, token: sandboxCreated.json.queryToken },
  });
  assert.equal(disabled.status, 404);
  assert.equal(disabled.json.code, 'MOCK_DISABLED');
});

await test('demo 订单拒绝真实支付宝异步通知（即使签名与金额都合法）', async () => {
  const env = makeEnv({ PAYMENT_MODE: 'demo' });
  await importStock(env, 'pro-annual', ['PA-1']);
  const created = await createOrder(env, { skuId: 'pro-annual' });
  assert.equal(created.json.mode, 'demo');

  const res = await notifyPaid(env, created.json);
  assert.equal(res.status, 400);
  assert.equal(res.text, 'failure');
  assert.equal((await getOrderFromKv(env, created.json.orderNo)).status, 'PENDING');
  assert.deepEqual(await readStockCodes(env, 'pro-annual'), ['PA-1']);
});

/* -------------------------------------------------------------------------- */
/* 8. 异步通知 POST /api/alipay/notify                                          */
/* -------------------------------------------------------------------------- */

section('8. 异步通知验签 / 金额核对 / 幂等发卡 / 缺货兜底');

await test('notify 校验失败一律返回 HTTP 400 + failure 且不发卡', async () => {
  const env = makeEnv({ ALIPAY_SELLER_ID: '2088000000000001' });
  await importStock(env, 'pro-annual', ['PA-1']);
  const created = await createOrder(env, { skuId: 'pro-annual' });
  const order = created.json;

  const base = baseNotifyParams(env, order);

  const cases = [
    ['缺少签名', await postNotify(env, base, { skipSign: true })],
    ['错误私钥签名', await postNotify(env, base, { privateKey: otherKeys.privateKey })],
    ['签名后篡改金额', await postNotify(env, base, { mutate: (p) => { p.total_amount = '0.01'; } })],
    ['签名后篡改单号', await postNotify(env, base, { mutate: (p) => { p.out_trade_no = 'EC99999999999999AAAAAAAA'; } })],
    ['sign_type 非 RSA2', await postNotify(env, base, { mutate: (p) => { p.sign_type = 'RSA'; } })],
    ['app_id 不一致', await notifyPaid(env, order, { app_id: '2021999999999999' })],
    ['seller_id 不一致', await notifyPaid(env, order, { seller_id: '2088999999999999' })],
    ['trade_status=WAIT_BUYER_PAY', await notifyPaid(env, order, { trade_status: 'WAIT_BUYER_PAY' })],
    ['trade_status=TRADE_CLOSED', await notifyPaid(env, order, { trade_status: 'TRADE_CLOSED' })],
    ['合法签名但金额少付', await notifyPaid(env, order, { total_amount: '0.01' })],
    ['未知订单', await notifyPaid(env, { orderNo: 'EC00000000000000FFFFFFFF', amount: '199.00' })],
    ['非法订单号', await notifyPaid(env, { orderNo: 'bad order!', amount: '199.00' })],
  ];
  for (const [label, res] of cases) {
    assert.equal(res.status, 400, label);
    assert.equal(res.text, 'failure', label);
  }

  const emptySignType = { ...base, sign_type: '' };
  const resEmpty = await postNotify(env, emptySignType);
  assert.equal(resEmpty.status, 400);

  // 缺少公钥配置时 fail closed
  const noKeyEnv = makeEnv({ ALIPAY_PUBLIC_KEY: '' });
  const noKeyRes = await postNotify(noKeyEnv, base);
  assert.equal(noKeyRes.status, 400);
  assert.equal(noKeyRes.text, 'failure');

  // 订单保持 PENDING，卡密未动
  assert.equal((await getOrderFromKv(env, order.orderNo)).status, 'PENDING');
  assert.deepEqual(await readStockCodes(env, 'pro-annual'), ['PA-1']);

  // 非 POST 方法不允许
  const notAllowed = await call(env, 'GET', '/api/alipay/notify');
  assert.equal(notAllowed.status, 405);
  assert.equal(notAllowed.json.code, 'METHOD_NOT_ALLOWED');
});

await test('notify 验签通过：返回 200 success，幂等发卡并记录支付凭证；重复通知/TRADE_FINISHED 不重复扣库存', async () => {
  const env = makeEnv();
  await importStock(env, 'pro-annual', ['PA-1', 'PA-2']);
  const created = await createOrder(env, { skuId: 'pro-annual' });
  const order = created.json;

  const first = await notifyPaid(env, order, { trade_no: '2026121522001400000000000009' });
  assert.equal(first.status, 200, first.text);
  assert.equal(first.text, 'success');
  const kvOrder = await getOrderFromKv(env, order.orderNo);
  assert.equal(kvOrder.status, 'PAID');
  assert.equal(kvOrder.activationCode, 'PA-1');
  assert.equal(kvOrder.tradeNo, '2026121522001400000000000009');
  assert.equal(kvOrder.paidAmountCents, 19900);
  assert.ok(kvOrder.paidAt);
  assert.deepEqual(await readStockCodes(env, 'pro-annual'), ['PA-2']);

  const replay = await notifyPaid(env, order);
  assert.equal(replay.status, 200);
  assert.equal(replay.text, 'success');
  const finished = await notifyPaid(env, order, { trade_status: 'TRADE_FINISHED' });
  assert.equal(finished.status, 200);
  assert.equal(finished.text, 'success');
  const after = await getOrderFromKv(env, order.orderNo);
  assert.equal(after.activationCode, 'PA-1');
  assert.deepEqual(await readStockCodes(env, 'pro-annual'), ['PA-2']);

  // 已支付订单再次通知但金额被篡改 → 400 failure，不得误报成功
  const tampered = await notifyPaid(env, order, { total_amount: '0.01' });
  assert.equal(tampered.status, 400);
  assert.equal(tampered.text, 'failure');
});

await test('并发通知 + 库存只剩 1 条：一个 PAID、一个 PAID_WAIT_RESTOCK，不丢订单、不重复发卡', async () => {
  const env = makeEnv();
  await importStock(env, 'pro-annual', ['PA-ONLY-1']);
  const createdA = await createOrder(env, { skuId: 'pro-annual' });
  const createdB = await createOrder(env, { skuId: 'pro-annual' });
  assert.equal(createdA.status, 200, createdA.text);
  assert.equal(createdB.status, 200, createdB.text);

  const [resA, resB] = await Promise.all([
    notifyPaid(env, createdA.json, { trade_no: '20261215220014000000000000A1' }),
    notifyPaid(env, createdB.json, { trade_no: '20261215220014000000000000B1' }),
  ]);
  assert.equal(resA.status, 200, resA.text);
  assert.equal(resB.status, 200, resB.text);
  assert.equal(resA.text, 'success');
  assert.equal(resB.text, 'success');

  const orderA = await getOrderFromKv(env, createdA.json.orderNo);
  const orderB = await getOrderFromKv(env, createdB.json.orderNo);
  const statuses = [orderA.status, orderB.status].sort();
  assert.deepEqual(statuses, ['PAID', 'PAID_WAIT_RESTOCK']);
  const paidOrder = orderA.status === 'PAID' ? orderA : orderB;
  const waitOrder = orderA.status === 'PAID_WAIT_RESTOCK' ? orderA : orderB;
  assert.equal(paidOrder.activationCode, 'PA-ONLY-1');
  assert.deepEqual(await readStockCodes(env, 'pro-annual'), []);
  // 缺货订单保留完整支付凭证
  assert.ok(waitOrder.paidAt);
  assert.equal(waitOrder.paidAmountCents, 19900);
  assert.ok(waitOrder.tradeNo);
  assert.equal(waitOrder.activationCode, undefined);

  // 重复通知仍返回 success 且状态不变
  const replayWait = await notifyPaid(env, { orderNo: waitOrder.orderNo, amount: waitOrder.amount });
  assert.equal(replayWait.status, 200);
  assert.equal(replayWait.text, 'success');
  assert.equal((await getOrderFromKv(env, waitOrder.orderNo)).status, 'PAID_WAIT_RESTOCK');

  // 状态查询返回 PAID_WAIT_RESTOCK 文案
  const waitCreated = orderA.status === 'PAID_WAIT_RESTOCK' ? createdA : createdB;
  const statusRes = await call(
    env,
    'GET',
    `/api/orders/status?orderNo=${waitOrder.orderNo}&token=${waitCreated.json.queryToken}`
  );
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.json.status, 'PAID_WAIT_RESTOCK');
  assert.ok(statusRes.json.message.includes('补发'));

  // 管理端补货后 fulfill 补发
  await importStock(env, 'pro-annual', ['PA-RESTOCK-1']);
  const fulfillRes = await call(env, 'POST', '/api/admin/orders/fulfill', {
    headers: adminHeaders(),
    body: { orderNo: waitOrder.orderNo },
  });
  assert.equal(fulfillRes.status, 200, fulfillRes.text);
  assert.equal(fulfillRes.json.status, 'PAID');
  assert.equal(fulfillRes.json.activationCode, 'PA-RESTOCK-1');
  assert.deepEqual(await readStockCodes(env, 'pro-annual'), []);
});

/* -------------------------------------------------------------------------- */
/* 9. 主动查单 GET /api/orders/status（alipay.trade.query）                      */
/* -------------------------------------------------------------------------- */

section('9. 主动查单兜底 alipay.trade.query');

await test('status 对 PENDING 的 sandbox 订单主动 trade.query，验签+金额核对后幂等发卡', async () => {
  const env = makeEnv();
  await importStock(env, 'pro-annual', ['PA-Q-1', 'PA-Q-2']);
  const created = await createOrder(env, { skuId: 'pro-annual' });
  const { orderNo, queryToken, amount } = created.json;

  await withFetchStub(
    async (entry) => {
      assert.equal(entry.method, 'POST');
      assert.equal(entry.url, 'https://openapi-sandbox.dl.alipaydev.com/gateway.do');
      assert.equal(entry.params.method, 'alipay.trade.query');
      assert.equal(entry.params.app_id, '2021000000000001');
      assert.equal(entry.params.sign_type, 'RSA2');
      assert.equal(await verifyRsa2(buildRequestSignContent(entry.params), entry.params.sign, appKeys.publicKey), true);
      assert.deepEqual(JSON.parse(entry.params.biz_content), { out_trade_no: orderNo });
      return signedGatewayResponse('alipay_trade_query_response', {
        code: '10000',
        msg: 'Success',
        out_trade_no: orderNo,
        trade_no: '2026121522001400000000000777',
        trade_status: 'TRADE_SUCCESS',
        total_amount: amount,
      });
    },
    async (calls) => {
      const res = await call(env, 'GET', `/api/orders/status?orderNo=${orderNo}&token=${queryToken}`);
      assert.equal(res.status, 200, res.text);
      assert.equal(calls.length, 1);
      assert.equal(res.json.status, 'PAID');
      assert.equal(res.json.activationCode, 'PA-Q-1');
      assert.equal(res.json.paidAt.length > 0, true);
      assert.ok(res.json.instructions.includes('解锁会员'));
      assert.equal(res.json.bizType, 'membership');
      assert.equal(res.json.skuTitle, '电商策库 · 工具与资料年度会员');
    }
  );

  const kvOrder = await getOrderFromKv(env, orderNo);
  assert.equal(kvOrder.status, 'PAID');
  assert.equal(kvOrder.tradeNo, '2026121522001400000000000777');
  assert.deepEqual(await readStockCodes(env, 'pro-annual'), ['PA-Q-2']);

  // 已支付后不再请求网关
  await withFetchStub(
    async () => {
      throw new Error('已支付订单不应再请求网关');
    },
    async (calls) => {
      const res = await call(env, 'GET', `/api/orders/status?orderNo=${orderNo}&token=${queryToken}`);
      assert.equal(res.status, 200);
      assert.equal(res.json.status, 'PAID');
      assert.equal(res.json.activationCode, 'PA-Q-1');
      assert.equal(calls.length, 0);
    }
  );
});

await test('trade.query 返回 WAIT_BUYER_PAY / ACQ.TRADE_NOT_EXIST / 网络异常 → 保持 PENDING 不发卡', async () => {
  const env = makeEnv();
  await importStock(env, 'pro-annual', ['PA-W-1', 'PA-W-2', 'PA-W-3']);
  const created = await createOrder(env, { skuId: 'pro-annual' });
  const { orderNo, queryToken, amount } = created.json;

  // WAIT_BUYER_PAY
  await withFetchStub(
    async () =>
      signedGatewayResponse('alipay_trade_query_response', {
        code: '10000',
        msg: 'Success',
        out_trade_no: orderNo,
        trade_status: 'WAIT_BUYER_PAY',
        total_amount: amount,
      }),
    async () => {
      const res = await call(env, 'GET', `/api/orders/status?orderNo=${orderNo}&token=${queryToken}`);
      assert.equal(res.status, 200);
      assert.equal(res.json.status, 'PENDING');
    }
  );

  // ACQ.TRADE_NOT_EXIST
  await withFetchStub(
    async () =>
      new Response(
        JSON.stringify({
          alipay_trade_query_response: {
            code: '40004',
            msg: 'Business Failed',
            sub_code: 'ACQ.TRADE_NOT_EXIST',
            sub_msg: '交易不存在',
          },
        }),
        { status: 200 }
      ),
    async () => {
      const res = await call(env, 'GET', `/api/orders/status?orderNo=${orderNo}&token=${queryToken}`);
      assert.equal(res.status, 200);
      assert.equal(res.json.status, 'PENDING');
    }
  );

  // 网络异常
  await withFetchStub(
    async () => {
      throw new Error('network down');
    },
    async () => {
      const res = await call(env, 'GET', `/api/orders/status?orderNo=${orderNo}&token=${queryToken}`);
      assert.equal(res.status, 200);
      assert.equal(res.json.status, 'PENDING');
    }
  );

  assert.equal((await getOrderFromKv(env, orderNo)).status, 'PENDING');
  assert.deepEqual(await readStockCodes(env, 'pro-annual'), ['PA-W-1', 'PA-W-2', 'PA-W-3']);
});

await test('trade.query 金额不一致 → 502 ALIPAY_AMOUNT_MISMATCH 阻止发卡；验签失败/单号不一致 → 保持 PENDING', async () => {
  const env = makeEnv();
  await importStock(env, 'pro-annual', ['PA-M-1', 'PA-M-2', 'PA-M-3']);
  const created = await createOrder(env, { skuId: 'pro-annual' });
  const { orderNo, queryToken, amount } = created.json;

  // 金额不一致
  await withFetchStub(
    async () =>
      signedGatewayResponse('alipay_trade_query_response', {
        code: '10000',
        out_trade_no: orderNo,
        trade_status: 'TRADE_SUCCESS',
        total_amount: '0.01',
        trade_no: 'T1',
      }),
    async () => {
      const res = await call(env, 'GET', `/api/orders/status?orderNo=${orderNo}&token=${queryToken}`);
      assert.equal(res.status, 502);
      assert.equal(res.json.code, 'ALIPAY_AMOUNT_MISMATCH');
    }
  );

  // 响应由错误私钥签名（验签失败）
  await withFetchStub(
    async () =>
      signedGatewayResponse(
        'alipay_trade_query_response',
        {
          code: '10000',
          out_trade_no: orderNo,
          trade_status: 'TRADE_SUCCESS',
          total_amount: amount,
          trade_no: 'T2',
        },
        otherKeys.privateKey
      ),
    async () => {
      const res = await call(env, 'GET', `/api/orders/status?orderNo=${orderNo}&token=${queryToken}`);
      assert.equal(res.status, 200);
      assert.equal(res.json.status, 'PENDING');
    }
  );

  // 响应缺少签名
  await withFetchStub(
    async () =>
      new Response(
        JSON.stringify({
          alipay_trade_query_response: {
            code: '10000',
            out_trade_no: orderNo,
            trade_status: 'TRADE_SUCCESS',
            total_amount: amount,
            trade_no: 'T3',
          },
        }),
        { status: 200 }
      ),
    async () => {
      const res = await call(env, 'GET', `/api/orders/status?orderNo=${orderNo}&token=${queryToken}`);
      assert.equal(res.status, 200);
      assert.equal(res.json.status, 'PENDING');
    }
  );

  // out_trade_no 与本地订单不一致
  await withFetchStub(
    async () =>
      signedGatewayResponse('alipay_trade_query_response', {
        code: '10000',
        out_trade_no: 'EC00000000000000FFFFFFFF',
        trade_status: 'TRADE_SUCCESS',
        total_amount: amount,
        trade_no: 'T4',
      }),
    async () => {
      const res = await call(env, 'GET', `/api/orders/status?orderNo=${orderNo}&token=${queryToken}`);
      assert.equal(res.status, 200);
      assert.equal(res.json.status, 'PENDING');
    }
  );

  assert.equal((await getOrderFromKv(env, orderNo)).status, 'PENDING');
  assert.deepEqual(await readStockCodes(env, 'pro-annual'), ['PA-M-1', 'PA-M-2', 'PA-M-3']);
});

await test('trade.query 返回 TRADE_CLOSED → 本地订单标记 CLOSED；production 模式走正式网关', async () => {
  const env = makeEnv({ ALIPAY_ENV: 'production' });
  await importStock(env, 'pro-annual', ['PA-C-1']);
  const created = await createOrder(env, { skuId: 'pro-annual' });
  const { orderNo, queryToken, amount } = created.json;

  await withFetchStub(
    async (entry) => {
      assert.equal(entry.url, 'https://openapi.alipay.com/gateway.do');
      return signedGatewayResponse('alipay_trade_query_response', {
        code: '10000',
        out_trade_no: orderNo,
        trade_status: 'TRADE_CLOSED',
        total_amount: amount,
      });
    },
    async () => {
      const res = await call(env, 'GET', `/api/orders/status?orderNo=${orderNo}&token=${queryToken}`);
      assert.equal(res.status, 200);
      assert.equal(res.json.status, 'CLOSED');
      assert.ok(res.json.message.includes('关闭'));
    }
  );
  const kvOrder = await getOrderFromKv(env, orderNo);
  assert.equal(kvOrder.status, 'CLOSED');
  assert.ok(kvOrder.closedAt);
  assert.deepEqual(await readStockCodes(env, 'pro-annual'), ['PA-C-1']);
});

await test('demo 订单 status 不触发 trade.query；token 校验保持生效', async () => {
  const env = makeDemoEnv();
  await importStock(env, 'pro-annual', ['PA-1']);
  const created = await createOrder(env, { skuId: 'pro-annual' });
  const { orderNo, queryToken } = created.json;

  await withFetchStub(
    async () => {
      throw new Error('demo 订单不应请求支付宝网关');
    },
    async (calls) => {
      const res = await call(env, 'GET', `/api/orders/status?orderNo=${orderNo}&token=${queryToken}`);
      assert.equal(res.status, 200);
      assert.equal(res.json.status, 'PENDING');
      assert.equal(res.json.mode, 'demo');
      assert.equal(calls.length, 0);
    }
  );

  const wrong = await call(env, 'GET', `/api/orders/status?orderNo=${orderNo}&token=bad`);
  assert.equal(wrong.status, 403);
  const missing = await call(env, 'GET', '/api/orders/status');
  assert.equal(missing.status, 400);
});

/* -------------------------------------------------------------------------- */
/* 10. 管理员退款 / 退款查询 / 关单                                             */
/* -------------------------------------------------------------------------- */

section('10. 管理端退款 / 退款查询 / 关单');

async function setupPaidSandboxOrder(env, skuId = 'pro-annual', codes = ['PA-1', 'PA-2']) {
  await importStock(env, skuId, codes);
  const created = await createOrder(env, { skuId });
  assert.equal(created.status, 200, created.text);
  const notify = await notifyPaid(env, created.json);
  assert.equal(notify.status, 200, notify.text);
  return created.json;
}

await test('新管理接口鉴权：缺失/错误 Bearer 返回 401；未配置 ADMIN_TOKEN 返回 503', async () => {
  const env = makeEnv();
  const noTokenEnv = makeEnv({ ADMIN_TOKEN: '' });
  const orderNo = 'EC20261215000000AAAAAAAA';

  const endpoints = [
    ['POST', '/api/admin/orders/refund', { orderNo }],
    ['POST', '/api/admin/orders/close', { orderNo }],
  ];
  for (const [method, path, body] of endpoints) {
    const missing = await call(env, method, path, { body });
    assert.equal(missing.status, 401, path);
    assert.equal(missing.json.code, 'UNAUTHORIZED');
    const wrong = await call(env, method, path, { body, headers: adminHeaders('wrong-token') });
    assert.equal(wrong.status, 401, path);
    const notConfigured = await call(noTokenEnv, method, path, { body, headers: adminHeaders() });
    assert.equal(notConfigured.status, 503, path);
    assert.equal(notConfigured.json.code, 'ADMIN_NOT_CONFIGURED');
  }
  const queryMissing = await call(env, 'GET', `/api/admin/orders/refund-query?orderNo=${orderNo}&outRequestNo=RF1`);
  assert.equal(queryMissing.status, 401);
  const queryNotConfigured = await call(noTokenEnv, 'GET', `/api/admin/orders/refund-query?orderNo=${orderNo}&outRequestNo=RF1`, {
    headers: adminHeaders(),
  });
  assert.equal(queryNotConfigured.status, 503);
});

await test('refund：调用 alipay.trade.refund（金额/请求号/原因/签名正确），全额退款后订单 REFUNDED', async () => {
  const env = makeEnv();
  const order = await setupPaidSandboxOrder(env, 'pro-annual', ['PA-1', 'PA-2']);

  await withFetchStub(
    async (entry) => {
      assert.equal(entry.url, 'https://openapi-sandbox.dl.alipaydev.com/gateway.do');
      assert.equal(entry.params.method, 'alipay.trade.refund');
      assert.equal(entry.params.app_id, '2021000000000001');
      assert.equal(await verifyRsa2(buildRequestSignContent(entry.params), entry.params.sign, appKeys.publicKey), true);
      const biz = JSON.parse(entry.params.biz_content);
      assert.equal(biz.out_trade_no, order.orderNo);
      assert.equal(biz.refund_amount, '199.00');
      assert.equal(biz.refund_reason, '用户申请退款');
      assert.match(biz.out_request_no, /^RFEC/);
      return signedGatewayResponse('alipay_trade_refund_response', {
        code: '10000',
        msg: 'Success',
        out_trade_no: order.orderNo,
        trade_no: '2026121522001400000000000777',
        refund_fee: '199.00',
        fund_change: 'Y',
      });
    },
    async (calls) => {
      const res = await call(env, 'POST', '/api/admin/orders/refund', {
        headers: adminHeaders(),
        body: { orderNo: order.orderNo, reason: '用户申请退款' },
      });
      assert.equal(res.status, 200, res.text);
      assert.equal(calls.length, 1);
      assert.equal(res.json.ok, true);
      assert.equal(res.json.refundAmount, '199.00');
      assert.equal(res.json.refundStatus, 'SUCCESS');
      assert.equal(res.json.fundChange, 'Y');
      assert.equal(res.json.refundedAmount, '199.00');
      assert.equal(res.json.remainingRefundable, '0.00');
      assert.equal(res.json.status, 'REFUNDED');
      assert.equal(res.json.outRequestNo, JSON.parse(calls[0].params.biz_content).out_request_no);
      assert.equal(res.json.refund.status, 'SUCCESS');
    }
  );

  const kvOrder = await getOrderFromKv(env, order.orderNo);
  assert.equal(kvOrder.status, 'REFUNDED');
  assert.equal(kvOrder.refundedAmountCents, 19900);
  assert.equal(kvOrder.refunds.length, 1);
  assert.equal(kvOrder.refunds[0].amount, '199.00');
  assert.equal(kvOrder.refunds[0].reason, '用户申请退款');
  assert.equal(kvOrder.refunds[0].mode, 'sandbox');

  const statusRes = await call(env, 'GET', `/api/orders/status?orderNo=${order.orderNo}&token=${order.queryToken}`);
  assert.equal(statusRes.json.status, 'REFUNDED');
  assert.equal(statusRes.json.refundedAmount, '199.00');

  // 已全额退款再次退款
  const again = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo: order.orderNo },
  });
  assert.equal(again.status, 409);
  assert.equal(again.json.code, 'ORDER_NOT_REFUNDABLE');
});

await test('部分退款：金额校验、累计退款、outRequestNo 幂等、超退拒绝', async () => {
  const env = makeEnv();
  const order = await setupPaidSandboxOrder(env, 'pro-annual', ['PA-1']);

  const invalid = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo: order.orderNo, amount: '10.555' },
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.code, 'INVALID_REFUND_AMOUNT');

  const exceeded = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo: order.orderNo, amount: '200.00' },
  });
  assert.equal(exceeded.status, 400);
  assert.equal(exceeded.json.code, 'REFUND_AMOUNT_EXCEEDED');

  await withFetchStub(
    async (entry) => {
      const biz = JSON.parse(entry.params.biz_content);
      return signedGatewayResponse('alipay_trade_refund_response', {
        code: '10000',
        msg: 'Success',
        out_trade_no: order.orderNo,
        trade_no: 'T1',
        refund_fee: biz.refund_amount,
        fund_change: 'Y',
      });
    },
    async (calls) => {
      const first = await call(env, 'POST', '/api/admin/orders/refund', {
        headers: adminHeaders(),
        body: { orderNo: order.orderNo, amount: '50.00', outRequestNo: 'RF-PART-1' },
      });
      assert.equal(first.status, 200, first.text);
      assert.equal(first.json.refundStatus, 'SUCCESS');
      assert.equal(first.json.refundedAmount, '50.00');
      assert.equal(first.json.remainingRefundable, '149.00');
      assert.equal(first.json.status, 'PAID');

      // 相同 outRequestNo 重放：幂等返回，不再调用网关
      const replay = await call(env, 'POST', '/api/admin/orders/refund', {
        headers: adminHeaders(),
        body: { orderNo: order.orderNo, amount: '50.00', outRequestNo: 'RF-PART-1' },
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.json.idempotent, true);
      assert.equal(replay.json.outRequestNo, 'RF-PART-1');
      assert.equal(replay.json.refundAmount, '50.00');
      assert.equal(calls.length, 1);

      const tooMuch = await call(env, 'POST', '/api/admin/orders/refund', {
        headers: adminHeaders(),
        body: { orderNo: order.orderNo, amount: '150.00' },
      });
      assert.equal(tooMuch.status, 400);
      assert.equal(tooMuch.json.code, 'REFUND_AMOUNT_EXCEEDED');

      const second = await call(env, 'POST', '/api/admin/orders/refund', {
        headers: adminHeaders(),
        body: { orderNo: order.orderNo, amount: '149.00', outRequestNo: 'RF-PART-2' },
      });
      assert.equal(second.status, 200, second.text);
      assert.equal(second.json.refundedAmount, '199.00');
      assert.equal(second.json.remainingRefundable, '0.00');
      assert.equal(second.json.status, 'REFUNDED');
      assert.equal(calls.length, 2);
      assert.equal(JSON.parse(calls[1].params.biz_content).out_request_no, 'RF-PART-2');
    }
  );

  const kvOrder = await getOrderFromKv(env, order.orderNo);
  assert.equal(kvOrder.refunds.length, 2);
  assert.equal(kvOrder.refundedAmountCents, 19900);
  assert.equal(kvOrder.status, 'REFUNDED');
});

await test('refund 异常分支：未支付 409、支付宝失败 502、响应验签失败 502 且订单不变、网关异常 502', async () => {
  const env = makeEnv();
  await importStock(env, 'pro-annual', ['PA-1']);
  const pending = await createOrder(env, { skuId: 'pro-annual' });
  const pendingRes = await call(env, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo: pending.json.orderNo },
  });
  assert.equal(pendingRes.status, 409);
  assert.equal(pendingRes.json.code, 'ORDER_NOT_REFUNDABLE');

  const order = await setupPaidSandboxOrder(env, 'pro-annual', ['PA-2']);

  // 支付宝业务失败
  await withFetchStub(
    async () =>
      new Response(
        JSON.stringify({
          alipay_trade_refund_response: {
            code: '40004',
            msg: 'Business Failed',
            sub_code: 'ACQ.TRADE_NOT_EXIST',
            sub_msg: '交易不存在',
          },
        }),
        { status: 200 }
      ),
    async () => {
      const res = await call(env, 'POST', '/api/admin/orders/refund', {
        headers: adminHeaders(),
        body: { orderNo: order.orderNo },
      });
      assert.equal(res.status, 502);
      assert.equal(res.json.code, 'ALIPAY_REFUND_FAILED');
      assert.ok(res.json.error.includes('交易不存在'));
    }
  );

  // 响应验签失败
  await withFetchStub(
    async () =>
      signedGatewayResponse(
        'alipay_trade_refund_response',
        {
          code: '10000',
          msg: 'Success',
          out_trade_no: order.orderNo,
          refund_fee: '199.00',
          fund_change: 'Y',
        },
        otherKeys.privateKey
      ),
    async () => {
      const res = await call(env, 'POST', '/api/admin/orders/refund', {
        headers: adminHeaders(),
        body: { orderNo: order.orderNo },
      });
      assert.equal(res.status, 502);
      assert.equal(res.json.code, 'ALIPAY_RESPONSE_SIGN_INVALID');
    }
  );

  // 网络异常
  await withFetchStub(
    async () => {
      throw new Error('network broken');
    },
    async () => {
      const res = await call(env, 'POST', '/api/admin/orders/refund', {
        headers: adminHeaders(),
        body: { orderNo: order.orderNo },
      });
      assert.equal(res.status, 502);
      assert.equal(res.json.code, 'ALIPAY_GATEWAY_ERROR');
    }
  );

  const kvOrder = await getOrderFromKv(env, order.orderNo);
  assert.equal(kvOrder.status, 'PAID');
  assert.equal(kvOrder.refundedAmountCents, undefined);
  assert.equal(kvOrder.refunds, undefined);
});

await test('refund-query：fund_change=N 记录 PROCESSING，退款查询 REFUND_SUCCESS 后累计退款并置 REFUNDED', async () => {
  const env = makeEnv();
  const order = await setupPaidSandboxOrder(env, 'pro-annual', ['PA-1']);

  // 退款返回 fund_change=N → PROCESSING
  await withFetchStub(
    async () =>
      signedGatewayResponse('alipay_trade_refund_response', {
        code: '10000',
        msg: 'Success',
        out_trade_no: order.orderNo,
        trade_no: 'T-REFUND',
        refund_fee: '199.00',
        fund_change: 'N',
      }),
    async () => {
      const res = await call(env, 'POST', '/api/admin/orders/refund', {
        headers: adminHeaders(),
        body: { orderNo: order.orderNo, outRequestNo: 'RF-PENDING-1' },
      });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.refundStatus, 'PROCESSING');
      assert.equal(res.json.fundChange, 'N');
      assert.equal(res.json.status, 'PAID');
      assert.equal(res.json.refundedAmount, '0.00');
    }
  );

  // 参数校验
  const missingOut = await call(env, 'GET', `/api/admin/orders/refund-query?orderNo=${order.orderNo}`, {
    headers: adminHeaders(),
  });
  assert.equal(missingOut.status, 400);
  assert.equal(missingOut.json.code, 'MISSING_OUT_REQUEST_NO');
  const unknownOrder = await call(env, 'GET', '/api/admin/orders/refund-query?orderNo=EC00000000000000FFFFFFFF&outRequestNo=RF1', {
    headers: adminHeaders(),
  });
  assert.equal(unknownOrder.status, 404);
  assert.equal(unknownOrder.json.code, 'ORDER_NOT_FOUND');

  // 退款查询成功 → 更新记录并置 REFUNDED
  await withFetchStub(
    async (entry) => {
      assert.equal(entry.params.method, 'alipay.trade.fastpay.refund.query');
      assert.equal(await verifyRsa2(buildRequestSignContent(entry.params), entry.params.sign, appKeys.publicKey), true);
      assert.deepEqual(JSON.parse(entry.params.biz_content), {
        out_trade_no: order.orderNo,
        out_request_no: 'RF-PENDING-1',
      });
      return signedGatewayResponse('alipay_trade_fastpay_refund_query_response', {
        code: '10000',
        msg: 'Success',
        out_trade_no: order.orderNo,
        trade_no: 'T-REFUND',
        out_request_no: 'RF-PENDING-1',
        refund_amount: '199.00',
        refund_fee: '199.00',
        total_amount: '199.00',
        refund_status: 'REFUND_SUCCESS',
      });
    },
    async (calls) => {
      const res = await call(
        env,
        'GET',
        `/api/admin/orders/refund-query?orderNo=${order.orderNo}&outRequestNo=RF-PENDING-1`,
        { headers: adminHeaders() }
      );
      assert.equal(res.status, 200, res.text);
      assert.equal(calls.length, 1);
      assert.equal(res.json.ok, true);
      assert.equal(res.json.found, true);
      assert.equal(res.json.refundStatus, 'REFUND_SUCCESS');
      assert.equal(res.json.refundAmount, '199.00');
      assert.equal(res.json.refundFee, '199.00');
      assert.equal(res.json.totalAmount, '199.00');
      assert.equal(res.json.tradeNo, 'T-REFUND');
      assert.equal(res.json.orderStatus, 'REFUNDED');
    }
  );

  const kvOrder = await getOrderFromKv(env, order.orderNo);
  assert.equal(kvOrder.status, 'REFUNDED');
  assert.equal(kvOrder.refundedAmountCents, 19900);
  assert.equal(kvOrder.refunds[0].status, 'SUCCESS');

  // 响应验签失败
  await withFetchStub(
    async () =>
      signedGatewayResponse(
        'alipay_trade_fastpay_refund_query_response',
        { code: '10000', refund_status: 'REFUND_SUCCESS', refund_amount: '199.00' },
        otherKeys.privateKey
      ),
    async () => {
      const res = await call(
        env,
        'GET',
        `/api/admin/orders/refund-query?orderNo=${order.orderNo}&outRequestNo=RF-PENDING-1`,
        { headers: adminHeaders() }
      );
      assert.equal(res.status, 502);
      assert.equal(res.json.code, 'ALIPAY_RESPONSE_SIGN_INVALID');
    }
  );
});

await test('refund-query：支付宝 ACQ.TRADE_NOT_EXIST 返回 found=false；demo 模式本地模拟查询', async () => {
  const env = makeEnv();
  const order = await setupPaidSandboxOrder(env, 'pro-annual', ['PA-1']);
  await withFetchStub(
    async () =>
      new Response(
        JSON.stringify({
          alipay_trade_fastpay_refund_query_response: {
            code: '40004',
            msg: 'Business Failed',
            sub_code: 'ACQ.TRADE_NOT_EXIST',
            sub_msg: '交易不存在',
          },
        }),
        { status: 200 }
      ),
    async () => {
      const res = await call(
        env,
        'GET',
        `/api/admin/orders/refund-query?orderNo=${order.orderNo}&outRequestNo=RF-X`,
        { headers: adminHeaders() }
      );
      assert.equal(res.status, 200);
      assert.equal(res.json.found, false);
      assert.equal(res.json.refundStatus, 'NOT_FOUND');
    }
  );

  // demo 模式：模拟退款后可查询
  const demoEnv = makeDemoEnv();
  await importStock(demoEnv, 'pro-annual', ['PA-1']);
  const created = await createOrder(demoEnv, { skuId: 'pro-annual' });
  await call(demoEnv, 'POST', '/api/orders/demo-confirm', {
    body: { orderNo: created.json.orderNo, token: created.json.queryToken },
  });
  const refundDemo = await call(demoEnv, 'POST', '/api/admin/orders/refund', {
    headers: adminHeaders(),
    body: { orderNo: created.json.orderNo, reason: '演示退款' },
  });
  assert.equal(refundDemo.status, 200, refundDemo.text);
  assert.equal(refundDemo.json.refundStatus, 'SUCCESS');
  assert.equal(refundDemo.json.status, 'REFUNDED');

  const queryDemo = await call(
    demoEnv,
    'GET',
    `/api/admin/orders/refund-query?orderNo=${created.json.orderNo}&outRequestNo=${refundDemo.json.outRequestNo}`,
    { headers: adminHeaders() }
  );
  assert.equal(queryDemo.status, 200);
  assert.equal(queryDemo.json.found, true);
  assert.equal(queryDemo.json.refundStatus, 'REFUND_SUCCESS');
  assert.equal(queryDemo.json.refundAmount, '199.00');

  const queryUnknown = await call(
    demoEnv,
    'GET',
    `/api/admin/orders/refund-query?orderNo=${created.json.orderNo}&outRequestNo=RF-NOPE`,
    { headers: adminHeaders() }
  );
  assert.equal(queryUnknown.status, 200);
  assert.equal(queryUnknown.json.found, false);
  assert.equal(queryUnknown.json.refundStatus, 'NOT_FOUND');
});

await test('close：调用 alipay.trade.close 关单并置 CLOSED；幂等重放不再请求网关；已支付订单 409', async () => {
  const env = makeEnv();
  await importStock(env, 'pro-annual', ['PA-1', 'PA-2', 'PA-3']);
  const created = await createOrder(env, { skuId: 'pro-annual' });
  const { orderNo, queryToken } = created.json;

  await withFetchStub(
    async (entry) => {
      assert.equal(entry.params.method, 'alipay.trade.close');
      assert.equal(await verifyRsa2(buildRequestSignContent(entry.params), entry.params.sign, appKeys.publicKey), true);
      assert.deepEqual(JSON.parse(entry.params.biz_content), { out_trade_no: orderNo });
      return signedGatewayResponse('alipay_trade_close_response', {
        code: '10000',
        msg: 'Success',
        out_trade_no: orderNo,
        trade_no: 'T-CLOSE',
      });
    },
    async (calls) => {
      const res = await call(env, 'POST', '/api/admin/orders/close', {
        headers: adminHeaders(),
        body: { orderNo },
      });
      assert.equal(res.status, 200, res.text);
      assert.equal(calls.length, 1);
      assert.equal(res.json.status, 'CLOSED');
      assert.equal(res.json.alreadyClosed, false);
      assert.ok(res.json.closedAt);

      const replay = await call(env, 'POST', '/api/admin/orders/close', {
        headers: adminHeaders(),
        body: { orderNo },
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.json.alreadyClosed, true);
      assert.equal(calls.length, 1);
    }
  );

  const kvOrder = await getOrderFromKv(env, orderNo);
  assert.equal(kvOrder.status, 'CLOSED');
  assert.ok(kvOrder.closedAt);
  const statusRes = await call(env, 'GET', `/api/orders/status?orderNo=${orderNo}&token=${queryToken}`);
  assert.equal(statusRes.json.status, 'CLOSED');

  // 已支付订单不能关闭
  const paid = await setupPaidSandboxOrder(env, 'pro-annual', ['PA-3']);
  const paidClose = await call(env, 'POST', '/api/admin/orders/close', {
    headers: adminHeaders(),
    body: { orderNo: paid.orderNo },
  });
  assert.equal(paidClose.status, 409);
  assert.equal(paidClose.json.code, 'ORDER_PAID');

  // 已关闭订单拒绝异步通知
  const notifyClosed = await notifyPaid(env, { orderNo, amount: '199.00' });
  assert.equal(notifyClosed.status, 400);
  assert.equal(notifyClosed.text, 'failure');
  assert.equal((await getOrderFromKv(env, orderNo)).status, 'CLOSED');
  // 关单不消耗库存；已支付订单消耗一条，剩余 PA-2 / PA-3
  assert.deepEqual(await readStockCodes(env, 'pro-annual'), ['PA-2', 'PA-3']);
});

await test('close 异常分支：支付宝失败 502、响应验签失败 502、ACQ.TRADE_NOT_EXIST 视为已关单', async () => {
  const env = makeEnv();
  await importStock(env, 'pro-annual', ['PA-1', 'PA-2', 'PA-3']);
  const o1 = await createOrder(env, { skuId: 'pro-annual' });
  const o2 = await createOrder(env, { skuId: 'pro-annual' });
  const o3 = await createOrder(env, { skuId: 'pro-annual' });

  await withFetchStub(
    async () =>
      new Response(
        JSON.stringify({
          alipay_trade_close_response: { code: '40004', sub_code: 'ACQ.TRADE_STATUS_ERROR', sub_msg: '交易状态不合法' },
        }),
        { status: 200 }
      ),
    async () => {
      const res = await call(env, 'POST', '/api/admin/orders/close', {
        headers: adminHeaders(),
        body: { orderNo: o1.json.orderNo },
      });
      assert.equal(res.status, 502);
      assert.equal(res.json.code, 'ALIPAY_CLOSE_FAILED');
      assert.equal((await getOrderFromKv(env, o1.json.orderNo)).status, 'PENDING');
    }
  );

  await withFetchStub(
    async () =>
      signedGatewayResponse(
        'alipay_trade_close_response',
        { code: '10000', msg: 'Success', out_trade_no: o2.json.orderNo },
        otherKeys.privateKey
      ),
    async () => {
      const res = await call(env, 'POST', '/api/admin/orders/close', {
        headers: adminHeaders(),
        body: { orderNo: o2.json.orderNo },
      });
      assert.equal(res.status, 502);
      assert.equal(res.json.code, 'ALIPAY_RESPONSE_SIGN_INVALID');
      assert.equal((await getOrderFromKv(env, o2.json.orderNo)).status, 'PENDING');
    }
  );

  await withFetchStub(
    async () =>
      new Response(
        JSON.stringify({
          alipay_trade_close_response: { code: '40004', sub_code: 'ACQ.TRADE_NOT_EXIST', sub_msg: '交易不存在' },
        }),
        { status: 200 }
      ),
    async () => {
      const res = await call(env, 'POST', '/api/admin/orders/close', {
        headers: adminHeaders(),
        body: { orderNo: o3.json.orderNo },
      });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.status, 'CLOSED');
      assert.equal((await getOrderFromKv(env, o3.json.orderNo)).status, 'CLOSED');
    }
  );
});

await test('close 回归：出站关单签名含 sign_type；isv.invalid-signature 仍 502 fail-closed；ACQ.TRADE_NOT_EXIST 关闭本地待支付单', async () => {
  const env = makeEnv();
  await importStock(env, 'pro-annual', ['PA-1', 'PA-2']);
  const invalidOrder = await createOrder(env, { skuId: 'pro-annual' });
  const notExistOrder = await createOrder(env, { skuId: 'pro-annual' });

  // 真实验签失败：必须 502 fail-closed，本地保持 PENDING 不关单
  await withFetchStub(
    async (entry) => {
      assert.equal(entry.params.method, 'alipay.trade.close');
      assert.equal(entry.params.sign_type, 'RSA2');
      assert.ok(buildRequestSignContent(entry.params).includes('sign_type=RSA2'));
      assert.equal(await verifyRsa2(buildRequestSignContent(entry.params), entry.params.sign, appKeys.publicKey), true);
      // 旧错误规范串（剔除 sign_type）验签必须失败
      const legacyWrong = buildRequestSignContent(entry.params).replace('&sign_type=RSA2', '');
      assert.equal(await verifyRsa2(legacyWrong, entry.params.sign, appKeys.publicKey), false);
      return new Response(
        JSON.stringify({
          alipay_trade_close_response: {
            code: '40004',
            msg: 'Business Failed',
            sub_code: 'isv.invalid-signature',
            sub_msg: '验签出错，建议检查签名字符串或签名私钥与应用公钥是否匹配',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
    async (calls) => {
      const res = await call(env, 'POST', '/api/admin/orders/close', {
        headers: adminHeaders(),
        body: { orderNo: invalidOrder.json.orderNo },
      });
      assert.equal(res.status, 502);
      assert.equal(res.json.ok, false);
      assert.equal(res.json.code, 'ALIPAY_CLOSE_FAILED');
      assert.match(res.json.error, /验签出错/);
      assert.equal(calls.length, 1);
      assert.equal((await getOrderFromKv(env, invalidOrder.json.orderNo)).status, 'PENDING');
      assert.ok(!(await getOrderFromKv(env, invalidOrder.json.orderNo)).closedAt);
    }
  );

  // 支付宝侧尚无交易（买家未打开收银台）：网关验签通过并返回 ACQ.TRADE_NOT_EXIST → 允许关闭本地待支付单
  await withFetchStub(
    async (entry) => {
      assert.equal(entry.params.method, 'alipay.trade.close');
      assert.ok(buildRequestSignContent(entry.params).includes('sign_type=RSA2'));
      assert.equal(await verifyRsa2(buildRequestSignContent(entry.params), entry.params.sign, appKeys.publicKey), true);
      return new Response(
        JSON.stringify({
          alipay_trade_close_response: {
            code: '40004',
            msg: 'Business Failed',
            sub_code: 'ACQ.TRADE_NOT_EXIST',
            sub_msg: '交易不存在',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
    async (calls) => {
      const res = await call(env, 'POST', '/api/admin/orders/close', {
        headers: adminHeaders(),
        body: { orderNo: notExistOrder.json.orderNo },
      });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.ok, true);
      assert.equal(res.json.status, 'CLOSED');
      assert.equal(res.json.alreadyClosed, false);
      assert.equal(calls.length, 1);
      assert.equal((await getOrderFromKv(env, notExistOrder.json.orderNo)).status, 'CLOSED');
      assert.ok((await getOrderFromKv(env, notExistOrder.json.orderNo)).closedAt);
    }
  );
});

await test('demo 订单退款/关单均为本地模拟，不请求支付宝网关', async () => {
  const env = makeDemoEnv();
  await importStock(env, 'pro-annual', ['PA-1', 'PA-2', 'PA-3']);
  const paidOrder = await createOrder(env, { skuId: 'pro-annual' });
  await call(env, 'POST', '/api/orders/demo-confirm', {
    body: { orderNo: paidOrder.json.orderNo, token: paidOrder.json.queryToken },
  });
  const pendingOrder = await createOrder(env, { skuId: 'pro-annual' });

  await withFetchStub(
    async () => {
      throw new Error('demo 模式不应请求支付宝网关');
    },
    async (calls) => {
      const refundRes = await call(env, 'POST', '/api/admin/orders/refund', {
        headers: adminHeaders(),
        body: { orderNo: paidOrder.json.orderNo },
      });
      assert.equal(refundRes.status, 200, refundRes.text);
      assert.equal(refundRes.json.refundStatus, 'SUCCESS');
      assert.equal(refundRes.json.mode, 'demo');

      const closeRes = await call(env, 'POST', '/api/admin/orders/close', {
        headers: adminHeaders(),
        body: { orderNo: pendingOrder.json.orderNo },
      });
      assert.equal(closeRes.status, 200, closeRes.text);
      assert.equal(closeRes.json.status, 'CLOSED');
      assert.equal(closeRes.json.mode, 'demo');
      assert.equal(calls.length, 0);
    }
  );
});

/* -------------------------------------------------------------------------- */
/* 11. 旧版管理能力兼容：库存 / 目录同步 / 补发                                  */
/* -------------------------------------------------------------------------- */

section('11. 旧版管理接口兼容（库存 / 目录同步 / 补发）');

await test('stock import：单 SKU 去重、多 SKU 批量、非法参数校验', async () => {
  const env = makeEnv();
  const first = await importStock(env, 'pro-annual', ['PA-1', 'PA-2', 'PA-1']);
  assert.equal(first.added, 2);
  assert.equal(first.duplicates, 1);
  assert.equal(first.total, 2);

  const second = await importStock(env, 'pro-annual', 'PA-2\nPA-3\n\n');
  assert.equal(second.added, 1);
  assert.equal(second.duplicates, 1);
  assert.equal(second.total, 3);

  const batch = await call(env, 'POST', '/api/admin/stock/import', {
    headers: adminHeaders(),
    body: {
      items: [
        { skuId: 'store-pro', codes: ['SP-1'] },
        { skuId: 'chatgpt-plus', codes: ['GPT-1', 'GPT-2'] },
      ],
    },
  });
  assert.equal(batch.status, 200, batch.text);
  assert.equal(batch.json.added, 3);
  assert.equal(batch.json.results.length, 2);

  const missing = await call(env, 'POST', '/api/admin/stock/import', { headers: adminHeaders(), body: {} });
  assert.equal(missing.status, 400);
  assert.equal(missing.json.code, 'MISSING_FIELDS');
  const badSku = await call(env, 'POST', '/api/admin/stock/import', {
    headers: adminHeaders(),
    body: { skuId: 'bad sku', codes: ['x'] },
  });
  assert.equal(badSku.status, 400);
  assert.equal(badSku.json.code, 'INVALID_SKU');
  const badCodes = await call(env, 'POST', '/api/admin/stock/import', {
    headers: adminHeaders(),
    body: { skuId: 'pro-annual', codes: [123] },
  });
  assert.equal(badCodes.status, 400);
  assert.equal(badCodes.json.code, 'INVALID_CODES');
});

await test('stock summary：包含 10 个内置 SKU 的 bizType/剩余数量、低库存标记与待补发订单', async () => {
  const env = makeEnv({ RESTOCK_THRESHOLD: '1' });
  await importStock(env, 'pro-annual', ['PA-1']);
  const created = await createOrder(env, { skuId: 'pro-annual' });
  // 直接构造缺货：先支付再清空库存不现实，用仅 1 条库存但先不支付，再手动清库存并通知
  await env.STORE_KV.put('stock:pro-annual', JSON.stringify([]));
  const notify = await notifyPaid(env, created.json);
  assert.equal(notify.status, 200);

  const res = await call(env, 'GET', '/api/admin/stock/summary', { headers: adminHeaders() });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.totals.skuCount, 10);
  assert.equal(res.json.totals.waitRestockCount, 1);
  assert.equal(res.json.waitRestockOrders.length, 1);
  assert.equal(res.json.waitRestockOrders[0].orderNo, created.json.orderNo);
  const pa = res.json.stocks.find((s) => s.skuId === 'pro-annual');
  assert.equal(pa.bizType, 'membership');
  assert.equal(pa.remaining, 0);
  assert.equal(pa.lowStock, true);
  const gpt = res.json.stocks.find((s) => s.skuId === 'chatgpt-plus');
  assert.equal(gpt.bizType, 'store');
});

await test('catalog sync：写入 catalog:default、白名单丢弃成本字段、保留 bizType，并即时影响下单价格', async () => {
  const env = makeDemoEnv();
  await importStock(env, 'chatgpt-plus', ['GPT-1', 'GPT-2']);

  const syncRes = await call(env, 'POST', '/api/admin/catalog/sync', {
    headers: adminHeaders(),
    body: {
      source: 'supplier-monitor',
      items: [
        {
          skuId: 'chatgpt-plus',
          name: 'ChatGPT Plus 官方月度代充',
          memberPrice: 139,
          referencePrice: 170,
          cost: 90,
          margin: 0.35,
          profit: 49,
          internalNote: 'secret-note',
        },
      ],
    },
  });
  assert.equal(syncRes.status, 200, syncRes.text);
  assert.equal(syncRes.json.total, 10);
  assert.equal(syncRes.json.synced, 1);
  assert.equal(syncRes.json.skus.includes('cloud-api'), true);

  const stored = await env.STORE_KV.get(CATALOG_KEY);
  assert.ok(stored);
  assert.ok(!stored.includes('"cost"'));
  assert.ok(!stored.includes('"margin"'));
  assert.ok(!stored.includes('"profit"'));
  assert.ok(!stored.includes('secret-note'));
  const storedItems = JSON.parse(stored).items;
  const updatedGpt = storedItems.find((item) => item.skuId === 'chatgpt-plus');
  assert.equal(updatedGpt.bizType, 'store');
  assert.equal(updatedGpt.memberPrice, 139);
  assert.equal(updatedGpt.referencePrice, 170);

  const created = await createOrder(env, { skuId: 'chatgpt-plus', quantity: 2 });
  assert.equal(created.status, 200, created.text);
  assert.equal(created.json.unitPrice, '170.00');
  assert.equal(created.json.amount, '340.00');

  const invalid = await call(env, 'POST', '/api/admin/catalog/sync', {
    headers: adminHeaders(),
    body: { items: [{ skuId: 'x', name: 'x', memberPrice: 0, referencePrice: 1 }] },
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.code, 'INVALID_CATALOG');

  // 新增自定义 SKU 也可售
  const addRes = await call(env, 'POST', '/api/admin/catalog/sync', {
    headers: adminHeaders(),
    body: {
      items: [{ skuId: 'custom-gift', name: '自定义礼品', bizType: 'store', memberPrice: 10, referencePrice: 20 }],
    },
  });
  assert.equal(addRes.status, 200, addRes.text);
  assert.equal(addRes.json.total, 11);
  await importStock(env, 'custom-gift', ['CG-1']);
  const customOrder = await createOrder(env, { skuId: 'custom-gift' });
  assert.equal(customOrder.status, 200, customOrder.text);
  assert.equal(customOrder.json.amount, '20.00');
  assert.equal(customOrder.json.bizType, 'store');
});

await test('admin fulfill：未支付 409，已支付幂等返回原卡密', async () => {
  const env = makeEnv();
  await importStock(env, 'pro-annual', ['PA-1', 'PA-2']);
  const created = await createOrder(env, { skuId: 'pro-annual' });
  const pending = await call(env, 'POST', '/api/admin/orders/fulfill', {
    headers: adminHeaders(),
    body: { orderNo: created.json.orderNo },
  });
  assert.equal(pending.status, 409);
  assert.equal(pending.json.code, 'ORDER_NOT_PAID');

  const notify = await notifyPaid(env, created.json);
  assert.equal(notify.status, 200);
  const paid = await call(env, 'POST', '/api/admin/orders/fulfill', {
    headers: adminHeaders(),
    body: { orderNo: created.json.orderNo },
  });
  assert.equal(paid.status, 200);
  assert.equal(paid.json.status, 'PAID');
  assert.equal(paid.json.activationCode, 'PA-1');
  assert.deepEqual(await readStockCodes(env, 'pro-annual'), ['PA-2']);
});

/* -------------------------------------------------------------------------- */
/* 12. 路由边界                                                                 */
/* -------------------------------------------------------------------------- */

section('12. 路由与异常处理');

await test('未知路由 404、尾斜杠归一化、方法不匹配 404', async () => {
  const env = makeEnv();
  const unknown = await call(env, 'GET', '/api/does-not-exist');
  assert.equal(unknown.status, 404);
  assert.equal(unknown.json.code, 'NOT_FOUND');

  const trailing = await call(env, 'GET', '/api/health/');
  assert.equal(trailing.status, 200);
  assert.equal(trailing.json.ok, true);

  const wrongMethod = await call(env, 'GET', '/api/orders/create');
  assert.equal(wrongMethod.status, 404);
  assert.equal(wrongMethod.json.code, 'NOT_FOUND');

  const invalidJson = await call(env, 'POST', '/api/orders/create', {
    rawBody: '{bad json',
    headers: { 'Content-Type': 'application/json' },
  });
  assert.equal(invalidJson.status, 400);
  assert.equal(invalidJson.json.code, 'INVALID_JSON');
});

/* -------------------------------------------------------------------------- */
/* 13. 订单售后条款按核验权益与商品口径区分（普通 / 会员 / 旧单 / 未知 / Claude） */
/* -------------------------------------------------------------------------- */

section('13. 订单售后条款按下单核验权益与商品口径区分');

const LEGACY_CHATGPT_INSTRUCTIONS =
  '1. 复制专属激活凭证码，保留本笔订单号以便售后核验。\n' +
  '2. 打开官方订阅助手或添加店员微信发送凭证码与待充账号邮箱。\n' +
  '3. 15–30 分钟内核对官方账单邮件到账，自动生效下单延长质保。';

const LEGACY_CLAUDE_INSTRUCTIONS =
  '1. 复制专属激活凭证码，并在 Claude 账单页复制官方 Checkout 链接。\n' +
  '2. 核对官方到账，自动生效下单延长质保。';

const LEGACY_COPY_TERMS = [
  '下单延长质保',
  '商店 Pro',
  '延保',
  '示例面额',
  '官方订阅助手',
  '输入会员码开通',
  '店员微信',
];

function assertNoLegacyCopyTerms(text, label = '') {
  for (const term of LEGACY_COPY_TERMS) {
    assert.ok(!text.includes(term), `${label} 不应包含旧词「${term}」：${text}`);
  }
}

function assertLegacyChatgptDeliveryKept(instructions) {
  assert.ok(instructions.includes('复制专属激活凭证码'), '保留激活凭证步骤');
  assert.ok(instructions.includes('打开官方订阅助手或添加店员微信'), '保留旧单原有核验步骤');
  assert.ok(instructions.includes('15–30 分钟内核对官方账单邮件到账'), '保留到账时效说明');
}

function assertCurrentChatgptDeliveryKept(instructions) {
  assert.ok(instructions.includes('复制专属激活凭证码'), '保留激活凭证步骤');
  assert.ok(instructions.includes('添加客服微信发送凭证码与待充账号邮箱'), '使用客服微信交付步骤');
  assert.ok(instructions.includes('15–30 分钟内核对官方账单邮件到账'), '保留到账时效说明');
}

await test('默认商店目录清除旧禁词；普通 ¥168 新单写入常规售后口径并保留交付步骤', async () => {
  const storeDefaults = DEFAULT_CATALOG.filter((item) => item.bizType === 'store');
  assert.equal(storeDefaults.length, 7);
  for (const item of storeDefaults) {
    assert.ok(item.description && item.description.length > 0, `${item.skuId} description`);
    assertNoLegacyCopyTerms(JSON.stringify(item), item.skuId);
  }
  assert.equal(DEFAULT_CATALOG.find((item) => item.skuId === 'us-apple-gift').name, '美区 Apple ID 礼品卡');
  assert.deepEqual(
    DEFAULT_CATALOG.find((item) => item.skuId === 'claude-pro').badges,
    ['会员专享价', '官方渠道', '适用独立售后口径']
  );

  const defaultGpt = DEFAULT_CATALOG.find((item) => item.skuId === 'chatgpt-plus');
  assert.ok(defaultGpt.instructions.includes('添加客服微信发送凭证码与待充账号邮箱'));
  assert.ok(defaultGpt.instructions.includes('15–30 分钟内核对官方账单邮件到账'));
  assert.ok(defaultGpt.badges.includes('会员专享售后保障'));

  const env = makeDemoEnv();
  await importStock(env, 'chatgpt-plus', ['GPT-R1', 'GPT-R2', 'GPT-M1']);
  const regular = await createOrder(env, { skuId: 'chatgpt-plus', isStorePro: false });
  assert.equal(regular.status, 200, regular.text);
  assert.equal(regular.json.amount, '168.00');
  assert.equal(regular.json.unitPrice, '168.00');

  const regularKv = await getOrderFromKv(env, regular.json.orderNo);
  assert.equal(regularKv.isStorePro, false);
  assert.equal(regularKv.amountCents, 16800);
  assert.equal(regularKv.unitPriceCents, 16800);
  assertCurrentChatgptDeliveryKept(regularKv.instructions);
  assert.ok(regularKv.instructions.includes(REGULAR_WARRANTY_CLAUSE));
  assert.ok(!regularKv.instructions.includes(MEMBER_WARRANTY_CLAUSE));
  assert.ok(!regularKv.instructions.includes(CLAUDE_WARRANTY_CLAUSE));
  assertNoLegacyCopyTerms(regularKv.instructions, 'regular');

  const confirmed = await call(env, 'POST', '/api/orders/demo-confirm', {
    body: { orderNo: regular.json.orderNo, token: regular.json.queryToken },
  });
  assert.equal(confirmed.status, 200, confirmed.text);
  assert.equal(confirmed.json.status, 'PAID');
  assert.equal(confirmed.json.activationCode, 'GPT-R1');
  assert.equal(confirmed.json.instructions, regularKv.instructions);

  const statusRes = await call(
    env,
    'GET',
    `/api/orders/status?orderNo=${regular.json.orderNo}&token=${regular.json.queryToken}`
  );
  assert.equal(statusRes.status, 200, statusRes.text);
  assert.equal(statusRes.json.instructions, regularKv.instructions);
  assert.ok(statusRes.json.instructions.includes(REGULAR_WARRANTY_CLAUSE));
  assert.ok(!statusRes.json.instructions.includes(MEMBER_WARRANTY_CLAUSE));
});

await test('会员 ¥138 新单写入会员售后保障条款与专属价格；新旧说明重复归一化保持幂等', async () => {
  const env = makeDemoEnv();
  await importStock(env, 'chatgpt-plus', ['GPT-M1', 'GPT-M2']);
  const member = await createOrder(env, { skuId: 'chatgpt-plus', isStorePro: true });
  assert.equal(member.status, 200, member.text);
  assert.equal(member.json.amount, '138.00');
  assert.equal(member.json.unitPrice, '138.00');
  assert.equal(member.json.isStorePro, true);

  const memberKv = await getOrderFromKv(env, member.json.orderNo);
  assert.equal(memberKv.isStorePro, true);
  assert.equal(memberKv.amountCents, 13800);
  assert.equal(memberKv.unitPriceCents, 13800);
  assertCurrentChatgptDeliveryKept(memberKv.instructions);
  assert.ok(memberKv.instructions.includes(MEMBER_WARRANTY_CLAUSE));
  assert.ok(!memberKv.instructions.includes(REGULAR_WARRANTY_CLAUSE));
  assertNoLegacyCopyTerms(memberKv.instructions, 'member');

  const confirmed = await call(env, 'POST', '/api/orders/demo-confirm', {
    body: { orderNo: member.json.orderNo, token: member.json.queryToken },
  });
  assert.equal(confirmed.status, 200, confirmed.text);
  assert.equal(confirmed.json.activationCode, 'GPT-M1');
  assert.equal(confirmed.json.instructions, memberKv.instructions);

  // 说明文本重复归一化幂等（普通 / 会员 / 未知兜底均不重复追加）
  const defaultGptInstructions = DEFAULT_CATALOG.find((item) => item.skuId === 'chatgpt-plus').instructions;
  for (const isStorePro of [false, true, undefined]) {
    for (const [sourceLabel, source] of [
      ['legacy', LEGACY_CHATGPT_INSTRUCTIONS],
      ['default', defaultGptInstructions],
    ]) {
      const once = resolveOrderInstructions({
        skuId: 'chatgpt-plus',
        bizType: 'store',
        isStorePro,
        instructions: source,
      });
      const twice = resolveOrderInstructions({
        skuId: 'chatgpt-plus',
        bizType: 'store',
        isStorePro,
        instructions: once,
      });
      assert.equal(twice, once, `${sourceLabel} isStorePro=${String(isStorePro)}`);
    }
  }
});

await test('商店会员权益 / 主站会员订单说明不受售后条款归一化影响，store-pro 引导查单密码恢复会员价', async () => {
  const env = makeDemoEnv();
  await importStock(env, 'store-pro', ['SP-1']);
  await importStock(env, 'pro-annual', ['PA-1']);

  const storePro = await createOrder(env, { skuId: 'store-pro', isStorePro: false });
  assert.equal(storePro.status, 200, storePro.text);
  assert.equal(storePro.json.amount, '99.00');
  const storeProKv = await getOrderFromKv(env, storePro.json.orderNo);
  assert.ok(storeProKv.instructions.includes('/store/#lookup'));
  assert.ok(storeProKv.instructions.includes('查单密码'));
  assert.ok(storeProKv.instructions.includes('恢复会员专享价'));
  assert.ok(storeProKv.instructions.includes('解锁全场会员专享价与专属售后保障'));
  assert.ok(!storeProKv.instructions.includes(REGULAR_WARRANTY_CLAUSE));
  assertNoLegacyCopyTerms(storeProKv.instructions, 'store-pro');

  const membership = await createOrder(env, { skuId: 'pro-annual', isStorePro: true });
  assert.equal(membership.status, 200, membership.text);
  assert.equal(membership.json.amount, '199.00');
  const membershipKv = await getOrderFromKv(env, membership.json.orderNo);
  assert.equal(membershipKv.instructions, DEFAULT_CATALOG.find((item) => item.skuId === 'pro-annual').instructions);
  assert.ok(membershipKv.instructions.includes('解锁会员'));
  assert.ok(!membershipKv.instructions.includes(REGULAR_WARRANTY_CLAUSE));
});

await test('存量旧单回显：旧说明按订单保存的权益纠正，普通单写入常规条款并保留旧单交付内容', async () => {
  const env = makeDemoEnv();
  await importStock(env, 'chatgpt-plus', ['GPT-OLD-R1', 'GPT-OLD-R2', 'GPT-OLD-M1']);

  const regular = await createOrder(env, { skuId: 'chatgpt-plus', isStorePro: false });
  const confirmedRegular = await call(env, 'POST', '/api/orders/demo-confirm', {
    body: { orderNo: regular.json.orderNo, token: regular.json.queryToken },
  });
  assert.equal(confirmedRegular.status, 200, confirmedRegular.text);
  const oldRegular = await getOrderFromKv(env, regular.json.orderNo);
  oldRegular.instructions = LEGACY_CHATGPT_INSTRUCTIONS;
  await env.STORE_KV.put(`order:${regular.json.orderNo}`, JSON.stringify(oldRegular));

  const regularStatus = await call(
    env,
    'GET',
    `/api/orders/status?orderNo=${regular.json.orderNo}&token=${regular.json.queryToken}`
  );
  assert.equal(regularStatus.status, 200, regularStatus.text);
  assert.ok(regularStatus.json.activationCode);
  assert.equal(regularStatus.json.activationCode, confirmedRegular.json.activationCode);
  assert.equal(regularStatus.json.isStorePro, false);
  assertLegacyChatgptDeliveryKept(regularStatus.json.instructions);
  assert.ok(regularStatus.json.instructions.includes(REGULAR_WARRANTY_CLAUSE));
  assert.ok(!regularStatus.json.instructions.includes(MEMBER_WARRANTY_CLAUSE));
  assert.ok(!regularStatus.json.instructions.includes('自动生效下单延长质保'));
  assert.ok(!regularStatus.json.instructions.includes('延长质保'));

  // 旧目录 KV 覆盖项仍带旧说明时，新普通单同样按权益纠正
  const legacyCatalogEnv = makeDemoEnv();
  await legacyCatalogEnv.STORE_KV.put(
    CATALOG_KEY,
    JSON.stringify({
      items: [
        {
          skuId: 'chatgpt-plus',
          name: 'ChatGPT Plus 官方月度代充',
          memberPrice: 138,
          referencePrice: 168,
          instructions: LEGACY_CHATGPT_INSTRUCTIONS,
        },
      ],
    })
  );
  await importStock(legacyCatalogEnv, 'chatgpt-plus', ['GPT-KV-R1']);
  const regularFromLegacyCatalog = await createOrder(legacyCatalogEnv, { skuId: 'chatgpt-plus' });
  assert.equal(regularFromLegacyCatalog.json.amount, '168.00');
  const kvOrderRegular = await getOrderFromKv(legacyCatalogEnv, regularFromLegacyCatalog.json.orderNo);
  assertLegacyChatgptDeliveryKept(kvOrderRegular.instructions);
  assert.ok(kvOrderRegular.instructions.includes(REGULAR_WARRANTY_CLAUSE));
  assert.ok(!kvOrderRegular.instructions.includes(MEMBER_WARRANTY_CLAUSE));
  assert.ok(!kvOrderRegular.instructions.includes('自动生效下单延长质保'));

  // 旧会员单写入会员售后保障条款并保留旧交付内容
  const member = await createOrder(env, { skuId: 'chatgpt-plus', isStorePro: true });
  const confirmedMember = await call(env, 'POST', '/api/orders/demo-confirm', {
    body: { orderNo: member.json.orderNo, token: member.json.queryToken },
  });
  assert.equal(confirmedMember.status, 200, confirmedMember.text);
  const oldMember = await getOrderFromKv(env, member.json.orderNo);
  oldMember.instructions = LEGACY_CHATGPT_INSTRUCTIONS;
  await env.STORE_KV.put(`order:${member.json.orderNo}`, JSON.stringify(oldMember));

  const memberStatus = await call(
    env,
    'GET',
    `/api/orders/status?orderNo=${member.json.orderNo}&token=${member.json.queryToken}`
  );
  assert.equal(memberStatus.status, 200, memberStatus.text);
  assert.ok(memberStatus.json.activationCode);
  assert.equal(memberStatus.json.activationCode, confirmedMember.json.activationCode);
  assert.equal(memberStatus.json.isStorePro, true);
  assertLegacyChatgptDeliveryKept(memberStatus.json.instructions);
  assert.ok(memberStatus.json.instructions.includes(MEMBER_WARRANTY_CLAUSE));
  assert.ok(!memberStatus.json.instructions.includes(REGULAR_WARRANTY_CLAUSE));
  assert.ok(!memberStatus.json.instructions.includes('自动生效下单延长质保'));
  assert.ok(!memberStatus.json.instructions.includes('延长质保'));
});

await test('旧单资格未知（缺少/非布尔 isStorePro）回显以客服核验为准，仍保留卡密与交付步骤', async () => {
  const env = makeDemoEnv();
  await importStock(env, 'chatgpt-plus', ['GPT-U1', 'GPT-U2', 'GPT-U3', 'GPT-U4', 'GPT-U5', 'GPT-U6', 'GPT-U7', 'GPT-U8', 'GPT-U9', 'GPT-U10']);

  const variants = [
    ['missing', (order) => { delete order.isStorePro; }],
    ['undefined', (order) => { order.isStorePro = undefined; }],
    ['null', (order) => { order.isStorePro = null; }],
    ['string-true', (order) => { order.isStorePro = 'true'; }],
    ['string-false', (order) => { order.isStorePro = 'false'; }],
    ['number-one', (order) => { order.isStorePro = 1; }],
    ['number-zero', (order) => { order.isStorePro = 0; }],
    ['object', (order) => { order.isStorePro = { value: true }; }],
  ];
  for (const [label, mutate] of variants) {
    const created = await createOrder(env, { skuId: 'chatgpt-plus', isStorePro: false });
    assert.equal(created.status, 200, `${label}: ${created.text}`);
    const confirmed = await call(env, 'POST', '/api/orders/demo-confirm', {
      body: { orderNo: created.json.orderNo, token: created.json.queryToken },
    });
    assert.equal(confirmed.status, 200, `${label}: ${confirmed.text}`);
    const stored = await getOrderFromKv(env, created.json.orderNo);
    stored.instructions = LEGACY_CHATGPT_INSTRUCTIONS;
    mutate(stored);
    await env.STORE_KV.put(`order:${created.json.orderNo}`, JSON.stringify(stored));

    const statusRes = await call(
      env,
      'GET',
      `/api/orders/status?orderNo=${created.json.orderNo}&token=${created.json.queryToken}`
    );
    assert.equal(statusRes.status, 200, `${label}: ${statusRes.text}`);
    assert.equal(statusRes.json.activationCode, confirmed.json.activationCode, label);
    assert.equal(statusRes.json.isStorePro, false, `${label}: 非严格布尔不得回显为已确认会员`);
    assert.equal(typeof statusRes.json.isStorePro, 'boolean', label);
    assertLegacyChatgptDeliveryKept(statusRes.json.instructions);
    assert.ok(!statusRes.json.instructions.includes(MEMBER_WARRANTY_CLAUSE), label);
    assert.ok(!statusRes.json.instructions.includes(REGULAR_WARRANTY_CLAUSE), label);
    assert.ok(!statusRes.json.instructions.includes('自动生效下单延长质保'), label);
    assert.ok(!statusRes.json.instructions.includes('常规单不含'), label);
    assert.ok(statusRes.json.instructions.includes(UNKNOWN_WARRANTY_CLAUSE), label);
    assert.ok(statusRes.json.instructions.includes('客服核验'), label);
  }
});

await test('Claude 商品订单无论是否会员或旧单，一律使用独立售后口径并保持幂等', async () => {
  const claudeDefault = DEFAULT_CATALOG.find((item) => item.skuId === 'claude-pro').instructions;
  for (const isStorePro of [false, true, undefined, 'true', null]) {
    const out = resolveOrderInstructions({
      skuId: 'claude-pro',
      bizType: 'store',
      isStorePro,
      instructions: claudeDefault,
    });
    assert.ok(out.includes(CLAUDE_WARRANTY_CLAUSE), `isStorePro=${String(isStorePro)}`);
    assert.ok(!out.includes(MEMBER_WARRANTY_CLAUSE), `isStorePro=${String(isStorePro)}`);
    assert.ok(!out.includes(REGULAR_WARRANTY_CLAUSE), `isStorePro=${String(isStorePro)}`);
    assert.ok(!out.includes(UNKNOWN_WARRANTY_CLAUSE), `isStorePro=${String(isStorePro)}`);
    assertNoLegacyCopyTerms(out, `claude/${String(isStorePro)}`);
    const twice = resolveOrderInstructions({
      skuId: 'claude-pro',
      bizType: 'store',
      isStorePro,
      instructions: out,
    });
    assert.equal(twice, out, `Claude 幂等 isStorePro=${String(isStorePro)}`);
  }

  const legacyClaude = resolveOrderInstructions({
    skuId: 'claude-pro',
    bizType: 'store',
    isStorePro: true,
    instructions: LEGACY_CLAUDE_INSTRUCTIONS,
  });
  assert.ok(legacyClaude.includes(CLAUDE_WARRANTY_CLAUSE));
  assert.ok(!legacyClaude.includes('自动生效下单延长质保'));
  assertNoLegacyCopyTerms(legacyClaude, 'legacy-claude');

  const env = makeDemoEnv();
  await importStock(env, 'claude-pro', ['CL-R1', 'CL-M1']);
  const regular = await createOrder(env, { skuId: 'claude-pro', isStorePro: false });
  assert.equal(regular.status, 200, regular.text);
  assert.equal(regular.json.amount, '180.00');
  const regularKv = await getOrderFromKv(env, regular.json.orderNo);
  assert.ok(regularKv.instructions.includes(CLAUDE_WARRANTY_CLAUSE));
  assert.ok(!regularKv.instructions.includes(MEMBER_WARRANTY_CLAUSE));
  assertNoLegacyCopyTerms(regularKv.instructions, 'claude-regular');

  const member = await createOrder(env, { skuId: 'claude-pro', isStorePro: true });
  assert.equal(member.status, 200, member.text);
  assert.equal(member.json.amount, '148.00');
  const memberKv = await getOrderFromKv(env, member.json.orderNo);
  assert.ok(memberKv.instructions.includes(CLAUDE_WARRANTY_CLAUSE));
  assert.ok(!memberKv.instructions.includes(MEMBER_WARRANTY_CLAUSE));
  assertNoLegacyCopyTerms(memberKv.instructions, 'claude-member');
});

await test('7 个默认商店商品订单 instructions 零旧禁词，在线新单售后口径正确', async () => {
  const storeSkus = [
    'store-pro',
    'chatgpt-plus',
    'claude-pro',
    'cursor-pro',
    'us-apple-gift',
    'hk-apple-gift',
    'cloud-api',
  ];
  const defaultById = Object.fromEntries(DEFAULT_CATALOG.map((item) => [item.skuId, item]));
  for (const skuId of storeSkus) {
    for (const isStorePro of [false, true, undefined]) {
      const resolved = resolveOrderInstructions({
        skuId,
        bizType: 'store',
        isStorePro,
        instructions: defaultById[skuId].instructions,
      });
      const label = `${skuId}/${String(isStorePro)}`;
      assertNoLegacyCopyTerms(resolved, label);
      if (skuId === 'store-pro') {
        assert.equal(resolved, defaultById[skuId].instructions, label);
        assert.ok(resolved.includes('/store/#lookup'), label);
        assert.ok(resolved.includes('查单密码'), label);
      } else if (skuId === 'claude-pro') {
        assert.ok(resolved.includes(CLAUDE_WARRANTY_CLAUSE), label);
        assert.ok(!resolved.includes(MEMBER_WARRANTY_CLAUSE), label);
        assert.ok(!resolved.includes(REGULAR_WARRANTY_CLAUSE), label);
      } else if (isStorePro === true) {
        assert.ok(resolved.includes(MEMBER_WARRANTY_CLAUSE), label);
        assert.ok(!resolved.includes(REGULAR_WARRANTY_CLAUSE), label);
      } else if (isStorePro === false) {
        assert.ok(resolved.includes(REGULAR_WARRANTY_CLAUSE), label);
        assert.ok(!resolved.includes(MEMBER_WARRANTY_CLAUSE), label);
      } else {
        assert.ok(resolved.includes(UNKNOWN_WARRANTY_CLAUSE), label);
      }
    }
  }

  // 两张礼品卡仅支持询价，不走在线下单；其余 5 个 SKU 实际走 /api/orders/create 验证落库说明
  const env = makeDemoEnv();
  const onlineOrderSkus = ['store-pro', 'chatgpt-plus', 'claude-pro', 'cursor-pro', 'cloud-api'];
  for (const skuId of onlineOrderSkus) {
    await importStock(env, skuId, [`${skuId}-R1`, `${skuId}-R2`]);
  }
  for (const skuId of onlineOrderSkus) {
    for (const isStorePro of [false, true]) {
      const created = await createOrder(env, { skuId, isStorePro });
      assert.equal(created.status, 200, `${skuId}/${isStorePro}: ${created.text}`);
      const kv = await getOrderFromKv(env, created.json.orderNo);
      const label = `${skuId}/${isStorePro}`;
      assertNoLegacyCopyTerms(kv.instructions, label);
      if (skuId === 'store-pro') {
        assert.ok(kv.instructions.includes('/store/#lookup'), label);
        assert.ok(kv.instructions.includes('查单密码'), label);
        assert.ok(!kv.instructions.includes(REGULAR_WARRANTY_CLAUSE), label);
        assert.ok(!kv.instructions.includes(MEMBER_WARRANTY_CLAUSE), label);
        assert.ok(!kv.instructions.includes(CLAUDE_WARRANTY_CLAUSE), label);
      } else if (skuId === 'claude-pro') {
        assert.ok(kv.instructions.includes(CLAUDE_WARRANTY_CLAUSE), label);
        assert.ok(!kv.instructions.includes(MEMBER_WARRANTY_CLAUSE), label);
        assert.ok(!kv.instructions.includes(REGULAR_WARRANTY_CLAUSE), label);
      } else if (isStorePro) {
        assert.ok(kv.instructions.includes(MEMBER_WARRANTY_CLAUSE), label);
        assert.ok(!kv.instructions.includes(REGULAR_WARRANTY_CLAUSE), label);
        assert.ok(!kv.instructions.includes(CLAUDE_WARRANTY_CLAUSE), label);
      } else {
        assert.ok(kv.instructions.includes(REGULAR_WARRANTY_CLAUSE), label);
        assert.ok(!kv.instructions.includes(MEMBER_WARRANTY_CLAUSE), label);
        assert.ok(!kv.instructions.includes(CLAUDE_WARRANTY_CLAUSE), label);
      }
      const normalized = resolveOrderInstructions({
        skuId,
        bizType: 'store',
        isStorePro,
        instructions: kv.instructions,
      });
      assert.equal(normalized, kv.instructions, `${label} 应已幂等`);
    }
  }
});

/* -------------------------------------------------------------------------- */
/* 汇总                                                                        */
/* -------------------------------------------------------------------------- */

console.log(`\n通过 ${passed} 项，失败 ${failed} 项`);
if (failed > 0) {
  console.error('失败列表：');
  for (const item of failures) {
    console.error(` - ${item.name}: ${item.error && item.error.message}`);
  }
  process.exit(1);
}
console.log('全部通过（PASS）');
