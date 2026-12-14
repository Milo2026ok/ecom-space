#!/usr/bin/env node
/**
 * workers/alipay-store-api 离线自测
 * ---------------------------------------------------------------------------
 * 零外部依赖、零网络请求：
 *   - 使用 Node 内置 crypto 现场生成临时 RSA-2048 密钥对（应用密钥 + 支付宝密钥）；
 *   - 使用内存版 MemoryKV 模拟 Cloudflare KV；
 *   - 通过全局 fetch 桩验证预下单请求参数、RSA2 签名与失败分支；
 *   - 覆盖：RSA2 签名/验签/篡改拒绝、服务端定价、异步通知幂等发卡、
 *     PAID_WAIT_RESTOCK 兜底、查询令牌校验、管理接口鉴权、CORS 白名单。
 *
 * 运行：node workers/alipay-store-api/tests/self-test.mjs
 */

import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { handleRequest } from '../src/index.ts';
import {
  buildPrecreateParams,
  buildSignContent,
  formatAlipayTimestamp,
  getAlipayGatewayUrl,
  normalizePem,
  parseNotifyForm,
  signRsa2,
  verifyAlipayNotify,
  verifyRsa2,
} from '../src/alipay.ts';
import {
  DEFAULT_CATALOG,
  formatCents,
  getEffectiveCatalog,
  parseAmountToCents,
  sanitizeCatalogItem,
  sanitizeCatalogItems,
} from '../src/catalog.ts';

/* ------------------------------ 测试基础设施 ------------------------------ */

let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (error) {
    failed += 1;
    failures.push({ name, error });
    console.log(`  [FAIL] ${name}`);
    console.log(`         ${error instanceof Error ? error.message : String(error)}`);
  }
}

function section(title) {
  console.log(`\n== ${title} ==`);
}

function makeKeyPair() {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

const appKeys = makeKeyPair();
const alipayKeys = makeKeyPair();
const otherKeys = makeKeyPair();

class MemoryKV {
  constructor() {
    this.store = new Map();
    this.expirations = new Map();
  }

  #purge(key) {
    const expiresAt = this.expirations.get(key);
    if (expiresAt !== undefined && Date.now() >= expiresAt) {
      this.store.delete(key);
      this.expirations.delete(key);
    }
  }

  async get(key) {
    this.#purge(key);
    if (!this.store.has(key)) return null;
    return this.store.get(key);
  }

  async put(key, value, options = {}) {
    this.store.set(key, String(value));
    if (options && typeof options.expirationTtl === 'number') {
      this.expirations.set(key, Date.now() + options.expirationTtl * 1000);
    } else if (options && typeof options.expiration === 'number') {
      this.expirations.set(key, options.expiration * 1000);
    } else {
      this.expirations.delete(key);
    }
  }

  async delete(key) {
    this.store.delete(key);
    this.expirations.delete(key);
  }

  async list(options = {}) {
    const prefix = options.prefix || '';
    const keys = [];
    for (const key of Array.from(this.store.keys())) {
      if (!key.startsWith(prefix)) continue;
      this.#purge(key);
      if (!this.store.has(key)) continue;
      keys.push({ name: key });
    }
    keys.sort((a, b) => a.name.localeCompare(b.name));
    return { keys, list_complete: true };
  }
}

const ADMIN_TOKEN = 'test-admin-token-7f3a9c2e5b1d4860';

function makeEnv(overrides = {}) {
  return {
    STORE_KV: new MemoryKV(),
    ALIPAY_APP_ID: '2021000000000001',
    ALIPAY_PRIVATE_KEY: appKeys.privateKey,
    ALIPAY_PUBLIC_KEY: alipayKeys.publicKey,
    ALIPAY_SELLER_ID: '',
    ADMIN_TOKEN,
    ALLOWED_ORIGINS: 'https://shop.example.com,http://localhost:4321',
    MOCK_MODE: 'true',
    ALIPAY_SANDBOX: 'false',
    ORDER_TTL_SECONDS: '900',
    RESTOCK_THRESHOLD: '5',
    ...overrides,
  };
}

const BASE_URL = 'https://store.example.com';

async function call(env, method, path, options = {}) {
  const headers = { ...(options.headers || {}) };
  const init = { method, headers };
  if (options.rawBody !== undefined) {
    init.body = options.rawBody;
  } else if (options.body !== undefined) {
    if (!headers['Content-Type'] && !headers['content-type']) {
      headers['Content-Type'] = 'application/json';
    }
    init.body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  }
  const request = new Request(`${BASE_URL}${path}`, init);
  const response = await handleRequest(request, env);
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { response, status: response.status, headers: response.headers, text, json };
}

function adminHeaders(extra = {}) {
  return { Authorization: `Bearer ${ADMIN_TOKEN}`, ...extra };
}

async function importStock(env, skuId, codes) {
  return call(env, 'POST', '/api/admin/stock/import', {
    headers: adminHeaders(),
    body: { skuId, codes },
  });
}

async function createOrder(env, body) {
  return call(env, 'POST', '/api/orders/create', { body });
}

async function withPrecreateStub(fn) {
  const original = globalThis.fetch;
  let counter = 0;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        alipay_trade_precreate_response: {
          code: '10000',
          msg: 'Success',
          qr_code: `https://qr.alipay.com/bax_stub_${++counter}`,
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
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

async function signNotify(fields, privateKey = alipayKeys.privateKey) {
  const params = { sign_type: 'RSA2', ...fields };
  const content = buildSignContent(params);
  const sign = await signRsa2(content, privateKey);
  return { ...params, sign };
}

async function postNotify(env, params) {
  const body = new URLSearchParams(params).toString();
  return call(env, 'POST', '/api/alipay/notify', {
    rawBody: body,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
}

/* --------------------------------- 1. 支付宝签名 --------------------------------- */

section('1. RSA2 签名与支付宝协议');

await test('buildSignContent 剔除 sign/sign_type/空值并按 ASCII 升序拼接', () => {
  const content = buildSignContent({
    b: '2',
    a: '1',
    sign: 'should-be-ignored',
    sign_type: 'RSA2',
    empty: '',
    nil: null,
    undef: undefined,
    'out_trade_no': 'EC001',
  });
  assert.equal(content, 'a=1&b=2&out_trade_no=EC001');
});

await test('normalizePem 支持完整 PEM、转义换行与纯 Base64', () => {
  const full = appKeys.publicKey.trim();
  assert.equal(normalizePem(full, 'public'), full);
  const singleLine = full.replace(/\n/g, '\\n');
  assert.equal(normalizePem(singleLine, 'public'), full);
  const rawBody = full
    .split('\n')
    .filter((line) => !line.startsWith('-----'))
    .join('');
  const rebuilt = normalizePem(rawBody, 'public');
  assert.match(rebuilt, /^-----BEGIN [A-Z ]+-----\n[\s\S]+\n-----END [A-Z ]+-----$/);
  assert.ok(rebuilt.replace(/\s+/g, '').includes(rawBody));
});

await test('signRsa2 / verifyRsa2 使用真实 RSA-2048 密钥签名并可验证', async () => {
  const content = 'app_id=2021000000000001&method=alipay.trade.precreate&out_trade_no=EC2026';
  const signature = await signRsa2(content, appKeys.privateKey);
  assert.ok(signature.length > 100);
  assert.equal(await verifyRsa2(content, signature, appKeys.publicKey), true);
  // 篡改内容
  assert.equal(await verifyRsa2(`${content}&x=1`, signature, appKeys.publicKey), false);
  // 篡改签名
  const tampered = signature.slice(0, -4) + (signature.endsWith('AAAA') ? 'BBBB' : 'AAAA');
  assert.equal(await verifyRsa2(content, tampered, appKeys.publicKey), false);
  // 错误公钥
  assert.equal(await verifyRsa2(content, signature, otherKeys.publicKey), false);
  // 非法签名
  assert.equal(await verifyRsa2(content, '!!!not-base64!!!', appKeys.publicKey), false);
  assert.equal(await verifyRsa2(content, '', appKeys.publicKey), false);
});

await test('buildPrecreateParams 生成可验签的 alipay.trade.precreate 参数', async () => {
  const params = await buildPrecreateParams({
    appId: '2021000000000001',
    privateKeyPem: appKeys.privateKey,
    outTradeNo: 'EC20261214120000ABCD',
    amount: '138.00',
    subject: '电商策库-ChatGPT Plus',
    notifyUrl: 'https://store.example.com/api/alipay/notify',
    timestamp: '2026-12-14 12:00:00',
  });
  assert.equal(params.method, 'alipay.trade.precreate');
  assert.equal(params.sign_type, 'RSA2');
  assert.equal(params.format, 'JSON');
  assert.equal(params.charset, 'utf-8');
  assert.equal(params.version, '1.0');
  assert.equal(params.app_id, '2021000000000001');
  assert.equal(params.timestamp, '2026-12-14 12:00:00');
  const biz = JSON.parse(params.biz_content);
  assert.deepEqual(biz, {
    out_trade_no: 'EC20261214120000ABCD',
    total_amount: '138.00',
    subject: '电商策库-ChatGPT Plus',
  });
  const content = buildSignContent(params);
  assert.equal(await verifyRsa2(content, params.sign, appKeys.publicKey), true);
  assert.equal(
    await verifyRsa2(`${content}&tamper=1`, params.sign, appKeys.publicKey),
    false
  );
});

await test('verifyAlipayNotify 校验 sign_type=RSA2 且拒绝篡改与缺失签名', async () => {
  const fields = {
    app_id: '2021000000000001',
    out_trade_no: 'EC20261214120000ABCD',
    total_amount: '138.00',
    trade_status: 'TRADE_SUCCESS',
  };
  const signed = await signNotify(fields);
  assert.equal(await verifyAlipayNotify(signed, alipayKeys.publicKey), true);
  // 篡改金额但沿用旧签名
  assert.equal(
    await verifyAlipayNotify({ ...signed, total_amount: '0.01' }, alipayKeys.publicKey),
    false
  );
  // 缺失 sign
  const { sign, ...noSign } = signed;
  assert.equal(await verifyAlipayNotify(noSign, alipayKeys.publicKey), false);
  // 非 RSA2
  const rsaSigned = await signNotify(fields);
  assert.equal(
    await verifyAlipayNotify({ ...rsaSigned, sign_type: 'RSA' }, alipayKeys.publicKey),
    false
  );
  assert.equal(await verifyAlipayNotify(signed, otherKeys.publicKey), false);
});

await test('formatAlipayTimestamp 按北京时间 UTC+8 输出', () => {
  assert.equal(formatAlipayTimestamp(new Date('2026-12-14T16:30:05Z')), '2026-12-15 00:30:05');
  assert.equal(formatAlipayTimestamp(new Date('2026-01-02T03:04:05Z')), '2026-01-02 11:04:05');
  assert.match(formatAlipayTimestamp(), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
});

await test('网关地址与通知表单解析', () => {
  assert.ok(getAlipayGatewayUrl(false).includes('openapi.alipay.com'));
  assert.ok(getAlipayGatewayUrl(true).includes('sandbox'));
  const form = parseNotifyForm(
    'app_id=2021&out_trade_no=EC%2B1&total_amount=138.00&subject=%E7%94%B5%E5%95%86+%E7%AD%96%E5%BA%93'
  );
  assert.equal(form.app_id, '2021');
  assert.equal(form.out_trade_no, 'EC+1');
  assert.equal(form.subject, '电商 策库');
});

/* --------------------------------- 2. 目录与金额 --------------------------------- */

section('2. 商品目录、金额精确换算与脱敏');

await test('parseAmountToCents 精确处理字符串/数字并拒绝超两位小数', () => {
  assert.equal(parseAmountToCents('138'), 13800);
  assert.equal(parseAmountToCents('138.5'), 13850);
  assert.equal(parseAmountToCents('138.50'), 13850);
  assert.equal(parseAmountToCents('¥1,299.50'), 129950);
  assert.equal(parseAmountToCents('0.01'), 1);
  assert.equal(parseAmountToCents(138), 13800);
  assert.equal(parseAmountToCents(12.34), 1234);
  assert.equal(parseAmountToCents(0.1 + 0.2), 30);
  assert.equal(parseAmountToCents('138.555'), null);
  assert.equal(parseAmountToCents('abc'), null);
  assert.equal(parseAmountToCents(''), null);
  assert.equal(parseAmountToCents(-1), null);
  assert.equal(parseAmountToCents(Number.NaN), null);
  assert.equal(parseAmountToCents(null), null);
});

await test('formatCents 输出支付宝 total_amount 两位小数格式', () => {
  assert.equal(formatCents(13800), '138.00');
  assert.equal(formatCents(27800), '278.00');
  assert.equal(formatCents(5), '0.05');
  assert.equal(formatCents(0), '0.00');
  assert.equal(formatCents(123456), '1234.56');
});

await test('DEFAULT_CATALOG 含 6 个与 /store/ 对齐的 SKU', () => {
  assert.equal(DEFAULT_CATALOG.length, 6);
  const byId = Object.fromEntries(DEFAULT_CATALOG.map((item) => [item.skuId, item]));
  assert.equal(byId['chatgpt-plus'].memberPrice, 138);
  assert.equal(byId['chatgpt-plus'].referencePrice, 168);
  assert.equal(byId['claude-pro'].memberPrice, 148);
  assert.equal(byId['cursor-pro'].memberPrice, 118);
  assert.equal(byId['cloud-api'].active, false);
  for (const item of DEFAULT_CATALOG) {
    assert.ok(item.referencePrice >= item.memberPrice);
  }
});

await test('sanitizeCatalogItem 严格白名单，丢弃 cost/margin/profit 等字段', () => {
  const item = sanitizeCatalogItem({
    skuId: 'chatgpt-plus',
    name: 'ChatGPT Plus',
    memberPrice: 139,
    referencePrice: 170,
    active: true,
    cost: 99,
    marginPct: 12,
    profit: 40,
    supplier: 'secret-supplier',
    purchasePrice: 88,
    extraNested: { cost: 1 },
  });
  assert.deepEqual(Object.keys(item).sort(), ['active', 'memberPrice', 'name', 'referencePrice', 'skuId']);
  assert.equal(item.memberPrice, 139);
  assert.throws(() => sanitizeCatalogItem({ skuId: 'x', name: 'X', memberPrice: 100, referencePrice: 90 }), /不应低于/);
  assert.throws(() => sanitizeCatalogItem({ skuId: 'x', name: 'X', memberPrice: 0, referencePrice: 90 }), /memberPrice/);
  assert.throws(() => sanitizeCatalogItem({ skuId: '../bad', name: 'X', memberPrice: 10, referencePrice: 12 }), /skuId/);
  assert.throws(() => sanitizeCatalogItem({ skuId: 'ok', name: 'X', memberPrice: 10.999, referencePrice: 12 }), /memberPrice/);
  assert.throws(() => sanitizeCatalogItems([]), /不能为空/);
  assert.throws(
    () => sanitizeCatalogItems([
      { skuId: 'dup', name: 'A', memberPrice: 10, referencePrice: 12 },
      { skuId: 'dup', name: 'B', memberPrice: 11, referencePrice: 13 },
    ]),
    /重复/
  );
});

/* --------------------------------- 3. 管理接口与库存 --------------------------------- */

section('3. 管理接口鉴权、卡密导入与目录同步');

const sharedEnv = makeEnv();

await test('管理接口拒绝缺失或错误令牌，未配置 ADMIN_TOKEN 时 fail closed', async () => {
  const noAuth = await call(sharedEnv, 'GET', '/api/admin/stock/summary');
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.json.code, 'UNAUTHORIZED');
  const wrongAuth = await call(sharedEnv, 'POST', '/api/admin/stock/import', {
    headers: { Authorization: 'Bearer wrong-token' },
    body: { skuId: 'chatgpt-plus', codes: ['X'] },
  });
  assert.equal(wrongAuth.status, 401);
  const noConfigEnv = makeEnv({ ADMIN_TOKEN: '' });
  const noConfig = await call(noConfigEnv, 'GET', '/api/admin/stock/summary', {
    headers: adminHeaders(),
  });
  assert.equal(noConfig.status, 503);
  assert.equal(noConfig.json.code, 'ADMIN_NOT_CONFIGURED');
  const wrongCatalog = await call(sharedEnv, 'POST', '/api/admin/catalog/sync', {
    headers: { Authorization: 'Bearer nope' },
    body: { items: [] },
  });
  assert.equal(wrongCatalog.status, 401);
});

await test('批量导入卡密：自动去重、按行文本/数组均支持', async () => {
  const first = await importStock(sharedEnv, 'chatgpt-plus', 'CODE-A1\nCODE-A2\nCODE-A1\n\nCODE-A3');
  assert.equal(first.status, 200);
  assert.equal(first.json.added, 3);
  assert.equal(first.json.duplicates, 1);
  assert.equal(first.json.total, 3);
  assert.deepEqual(await readStockCodes(sharedEnv, 'chatgpt-plus'), ['CODE-A1', 'CODE-A2', 'CODE-A3']);

  const again = await importStock(sharedEnv, 'chatgpt-plus', ['CODE-A3', 'CODE-A4']);
  assert.equal(again.json.added, 1);
  assert.equal(again.json.duplicates, 1);
  assert.equal(again.json.total, 4);

  const batch = await call(sharedEnv, 'POST', '/api/admin/stock/import', {
    headers: adminHeaders(),
    body: {
      items: [
        { skuId: 'claude-pro', codes: ['CL-1', 'CL-2'] },
        { skuId: 'cursor-pro', codes: 'CU-1' },
      ],
    },
  });
  assert.equal(batch.status, 200);
  assert.equal(batch.json.added, 3);
  assert.equal(batch.json.results.length, 2);
  assert.equal(batch.json.results[0].skuId, 'claude-pro');
  assert.equal(batch.json.results[1].skuId, 'cursor-pro');
});

await test('导入非法参数被拒绝（非法 skuId / 非字符串卡密 / 缺失 codes）', async () => {
  const badSku = await importStock(sharedEnv, '../evil', ['A']);
  assert.equal(badSku.status, 400);
  const badCodes = await importStock(sharedEnv, 'claude-pro', [123]);
  assert.equal(badCodes.status, 400);
  const missing = await call(sharedEnv, 'POST', '/api/admin/stock/import', {
    headers: adminHeaders(),
    body: { skuId: 'claude-pro' },
  });
  assert.equal(missing.status, 400);
  const badJson = await call(sharedEnv, 'POST', '/api/admin/stock/import', {
    rawBody: '{not-json',
    headers: { ...adminHeaders(), 'Content-Type': 'application/json' },
  });
  assert.equal(badJson.status, 400);
});

await test('目录同步：服务端覆盖 KV 并丢弃夹带的成本/利润字段', async () => {
  const sync = await call(sharedEnv, 'POST', '/api/admin/catalog/sync', {
    headers: adminHeaders(),
    body: {
      source: 'supplier-monitor',
      syncedAt: '2026-12-14T10:00:00.000Z',
      items: [
        {
          skuId: 'chatgpt-plus',
          name: 'ChatGPT Plus 官方月度代充（同步版）',
          category: 'AI 订阅',
          memberPrice: 139,
          referencePrice: 170,
          active: true,
          cost: 99,
          marginPct: 12.34,
          profit: 40,
          supplier: '上游甲',
          purchasePrice: 88,
        },
      ],
    },
  });
  assert.equal(sync.status, 200);
  assert.equal(sync.json.synced, 1);
  assert.equal(sync.json.total, 6);
  assert.ok(sync.json.skus.includes('chatgpt-plus'));
  assert.ok(sync.json.skus.includes('claude-pro'));

  const rawStored = await sharedEnv.STORE_KV.get('catalog:current');
  assert.equal(typeof rawStored, 'string');
  const parsedStored = JSON.parse(rawStored);
  for (const item of parsedStored.items) {
    for (const forbiddenKey of ['cost', 'marginPct', 'profit', 'supplier', 'purchasePrice', 'extraNested']) {
      assert.equal(
        Object.prototype.hasOwnProperty.call(item, forbiddenKey),
        false,
        `KV 目录商品项不应包含字段 ${forbiddenKey}`
      );
    }
  }
  for (const forbidden of ['"cost"', '"marginPct"', '"profit"', '"supplier"', '"purchasePrice"']) {
    assert.equal(rawStored.includes(forbidden), false, `KV 目录不应包含 ${forbidden}`);
  }
  const catalog = await getEffectiveCatalog(sharedEnv.STORE_KV);
  const chatgpt = catalog.find((item) => item.skuId === 'chatgpt-plus');
  assert.equal(chatgpt.memberPrice, 139);
  assert.equal(chatgpt.referencePrice, 170);
  assert.equal(chatgpt.name, 'ChatGPT Plus 官方月度代充（同步版）');
  const claude = catalog.find((item) => item.skuId === 'claude-pro');
  assert.equal(claude.memberPrice, 148);

  const bad = await call(sharedEnv, 'POST', '/api/admin/catalog/sync', {
    headers: adminHeaders(),
    body: { items: [{ skuId: 'bad', name: 'Bad', memberPrice: 100, referencePrice: 90 }] },
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.code, 'INVALID_CATALOG');
});

/* --------------------------------- 4. 创建订单与状态查询 --------------------------------- */

section('4. 创建订单（服务端定价）与状态查询');

let mockOrderNo = '';
let mockQueryToken = '';

await test('创建订单忽略前端传入价格，按服务端目录会员价计算', async () => {
  const created = await createOrder(sharedEnv, {
    skuId: 'chatgpt-plus',
    quantity: 2,
    contact: 'buyer@example.com',
    isStorePro: true,
    price: 0.01,
    amount: '0.01',
    unitPrice: 1,
    memberPrice: 0.01,
    total_amount: '0.01',
  });
  assert.equal(created.status, 200);
  assert.equal(created.json.ok, true);
  assert.equal(created.json.amount, '278.00');
  assert.equal(created.json.unitPrice, '139.00');
  assert.equal(created.json.mode, 'mock');
  assert.equal(created.json.skuId, 'chatgpt-plus');
  assert.equal(created.json.quantity, 2);
  assert.match(created.json.orderNo, /^EC\d{14}[0-9A-F]{8}$/);
  assert.match(created.json.queryToken, /^[0-9a-f]{48}$/);
  assert.ok(created.json.qrCode.startsWith('mockpay://'));
  assert.ok(Date.parse(created.json.expiresAt) > Date.now());
  assert.equal('cost' in created.json, false);
  assert.equal('profit' in created.json, false);

  const stored = await getOrderFromKv(sharedEnv, created.json.orderNo);
  assert.equal(stored.status, 'PENDING');
  assert.equal(stored.unitPriceCents, 13900);
  assert.equal(stored.amountCents, 27800);
  assert.equal(stored.amount, '278.00');
  assert.equal(stored.isStorePro, true);
  assert.equal(stored.queryToken, created.json.queryToken);
  assert.ok(stored.instructions.length > 0);

  // 创建订单不预扣库存
  assert.equal((await readStockCodes(sharedEnv, 'chatgpt-plus')).length, 4);

  mockOrderNo = created.json.orderNo;
  mockQueryToken = created.json.queryToken;
  assert.ok(stored.instructions.length > 0);
});

await test('非会员按参考价计算，同样忽略前端篡改金额', async () => {
  const created = await createOrder(sharedEnv, {
    skuId: 'claude-pro',
    quantity: 1,
    isStorePro: false,
    amount: '0.01',
    referencePrice: 0.01,
  });
  assert.equal(created.status, 200);
  assert.equal(created.json.amount, '180.00');
  assert.equal(created.json.unitPrice, '180.00');
  assert.equal(created.json.isStorePro, false);
});

await test('创建订单参数与库存校验：缺 SKU / 不存在 / 下架 / 非法数量 / 库存不足', async () => {
  const missing = await createOrder(sharedEnv, {});
  assert.equal(missing.status, 400);
  assert.equal(missing.json.code, 'MISSING_SKU');

  const unknown = await createOrder(sharedEnv, { skuId: 'not-exist' });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.json.code, 'SKU_NOT_FOUND');

  const inactive = await createOrder(sharedEnv, { skuId: 'cloud-api' });
  assert.equal(inactive.status, 409);
  assert.equal(inactive.json.code, 'SKU_INACTIVE');

  for (const quantity of [0, -1, 1.5, 21, '2']) {
    const badQty = await createOrder(sharedEnv, { skuId: 'chatgpt-plus', quantity });
    assert.equal(badQty.status, 400, `quantity=${String(quantity)}`);
    assert.equal(badQty.json.code, 'INVALID_QUANTITY');
  }

  const outOfStock = await createOrder(sharedEnv, { skuId: 'us-apple-gift', quantity: 1 });
  assert.equal(outOfStock.status, 409);
  assert.equal(outOfStock.json.code, 'OUT_OF_STOCK');

  // claude-pro 当前仅 2 条库存，买 3 条应拒绝
  const tooMany = await createOrder(sharedEnv, { skuId: 'claude-pro', quantity: 3 });
  assert.equal(tooMany.status, 409);
  assert.equal(tooMany.json.code, 'OUT_OF_STOCK');
});

await test('状态查询：缺失参数 400、订单不存在 404、令牌错误 403、正确返回 PENDING', async () => {
  const missing = await call(sharedEnv, 'GET', '/api/orders/status');
  assert.equal(missing.status, 400);
  assert.equal(missing.json.code, 'MISSING_PARAMS');

  const missingToken = await call(
    sharedEnv,
    'GET',
    `/api/orders/status?orderNo=${encodeURIComponent(mockOrderNo)}`
  );
  assert.equal(missingToken.status, 400);

  const notFound = await call(
    sharedEnv,
    'GET',
    '/api/orders/status?orderNo=EC20990101000000DEADBEEF&token=abc'
  );
  assert.equal(notFound.status, 404);
  assert.equal(notFound.json.code, 'ORDER_NOT_FOUND');

  const wrongToken = await call(
    sharedEnv,
    'GET',
    `/api/orders/status?orderNo=${encodeURIComponent(mockOrderNo)}&token=wrong-token`
  );
  assert.equal(wrongToken.status, 403);
  assert.equal(wrongToken.json.code, 'FORBIDDEN');

  const pending = await call(
    sharedEnv,
    'GET',
    `/api/orders/status?orderNo=${encodeURIComponent(mockOrderNo)}&token=${encodeURIComponent(mockQueryToken)}`
  );
  assert.equal(pending.status, 200);
  assert.equal(pending.json.status, 'PENDING');
  assert.equal(pending.json.amount, '278.00');
  assert.equal('activationCode' in pending.json, false);
  assert.equal('queryToken' in pending.json, false);
  assert.equal('contact' in pending.json, false);
});

await test('MOCK_MODE=false 时 mock-pay 被禁用', async () => {
  const liveEnv = makeEnv({ MOCK_MODE: 'false' });
  const res = await call(liveEnv, 'POST', '/api/orders/mock-pay', {
    body: { orderNo: mockOrderNo, token: mockQueryToken },
  });
  assert.equal(res.status, 404);
  assert.equal(res.json.code, 'MOCK_DISABLED');
});

await test('离线模拟支付：令牌校验、扣减库存并发放卡密，重复调用幂等', async () => {
  const wrongToken = await call(sharedEnv, 'POST', '/api/orders/mock-pay', {
    body: { orderNo: mockOrderNo, token: 'bad-token' },
  });
  assert.equal(wrongToken.status, 403);

  const paid = await call(sharedEnv, 'POST', '/api/orders/mock-pay', {
    body: { orderNo: mockOrderNo, token: mockQueryToken },
  });
  assert.equal(paid.status, 200);
  assert.equal(paid.json.status, 'PAID');
  assert.equal(paid.json.activationCode, 'CODE-A1\nCODE-A2');
  assert.ok(paid.json.paidAt);
  assert.ok(paid.json.instructions.length > 0);
  assert.deepEqual(await readStockCodes(sharedEnv, 'chatgpt-plus'), ['CODE-A3', 'CODE-A4']);

  const stored = await getOrderFromKv(sharedEnv, mockOrderNo);
  assert.equal(stored.status, 'PAID');
  assert.equal(stored.activationCode, 'CODE-A1\nCODE-A2');
  assert.equal(stored.tradeNo, `MOCK-${mockOrderNo}`);

  // 重复 mock-pay 不重复发卡
  const again = await call(sharedEnv, 'POST', '/api/orders/mock-pay', {
    body: { orderNo: mockOrderNo, token: mockQueryToken },
  });
  assert.equal(again.status, 200);
  assert.equal(again.json.status, 'PAID');
  assert.equal(again.json.activationCode, 'CODE-A1\nCODE-A2');
  assert.deepEqual(await readStockCodes(sharedEnv, 'chatgpt-plus'), ['CODE-A3', 'CODE-A4']);

  // 支付后状态查询返回卡密与使用说明
  const status = await call(
    sharedEnv,
    'GET',
    `/api/orders/status?orderNo=${encodeURIComponent(mockOrderNo)}&token=${encodeURIComponent(mockQueryToken)}`
  );
  assert.equal(status.status, 200);
  assert.equal(status.json.status, 'PAID');
  assert.equal(status.json.activationCode, 'CODE-A1\nCODE-A2');
  assert.ok(status.json.instructions.length > 0);
  assert.ok(status.json.paidAt);
});

await test('过期订单：状态查询返回 EXPIRED，mock-pay 拒绝', async () => {
  const env = makeEnv();
  await importStock(env, 'us-apple-gift', ['US-1']);
  const created = await createOrder(env, { skuId: 'us-apple-gift', isStorePro: true });
  assert.equal(created.status, 200);
  const orderNo = created.json.orderNo;
  const token = created.json.queryToken;
  const stored = await getOrderFromKv(env, orderNo);
  stored.expiresAt = new Date(Date.now() - 60 * 1000).toISOString();
  await env.STORE_KV.put(`order:${orderNo}`, JSON.stringify(stored));

  const status = await call(
    env,
    'GET',
    `/api/orders/status?orderNo=${encodeURIComponent(orderNo)}&token=${encodeURIComponent(token)}`
  );
  assert.equal(status.status, 200);
  assert.equal(status.json.status, 'EXPIRED');

  const pay = await call(env, 'POST', '/api/orders/mock-pay', {
    body: { orderNo, token },
  });
  assert.equal(pay.status, 409);
  assert.equal(pay.json.code, 'ORDER_EXPIRED');
  assert.deepEqual(await readStockCodes(env, 'us-apple-gift'), ['US-1']);
});

/* --------------------------------- 5. 真实预下单（fetch 桩） --------------------------------- */

section('5. alipay.trade.precreate 真实签名预下单（离线 fetch 桩）');

const liveEnv = makeEnv({ MOCK_MODE: 'false', ALIPAY_SANDBOX: 'true' });
await importStock(liveEnv, 'claude-pro', ['CL-1', 'CL-2']);
await importStock(liveEnv, 'cursor-pro', ['CU-1']);
await importStock(liveEnv, 'chatgpt-plus', ['CG-1', 'CG-2']);

const originalFetch = globalThis.fetch;
let liveOrder = null;

await test('预下单：向沙箱网关发送已签名请求并返回真实 qr_code，不信任前端价格', async () => {
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), init };
    return new Response(
      JSON.stringify({
        alipay_trade_precreate_response: {
          code: '10000',
          msg: 'Success',
          out_trade_no: 'ignored-echo',
          qr_code: 'https://qr.alipay.com/bax_test_123456',
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };
  try {
    const created = await createOrder(liveEnv, {
      skuId: 'claude-pro',
      quantity: 1,
      contact: 'live-buyer@example.com',
      isStorePro: false,
      amount: '0.01',
      price: 0.01,
    });
    assert.equal(created.status, 200);
    assert.equal(created.json.mode, 'sandbox');
    assert.equal(created.json.qrCode, 'https://qr.alipay.com/bax_test_123456');
    assert.equal(created.json.amount, '180.00');
    assert.match(created.json.orderNo, /^EC\d{14}[0-9A-F]{8}$/);

    assert.ok(captured, '应调用支付宝网关');
    assert.equal(captured.url, 'https://openapi-sandbox.dl.alipaydev.com/gateway.do');
    assert.equal(captured.init.method, 'POST');
    assert.match(captured.init.headers['Content-Type'], /application\/x-www-form-urlencoded/);

    const sent = Object.fromEntries(new URLSearchParams(captured.init.body).entries());
    assert.equal(sent.method, 'alipay.trade.precreate');
    assert.equal(sent.app_id, liveEnv.ALIPAY_APP_ID);
    assert.equal(sent.sign_type, 'RSA2');
    assert.equal(sent.version, '1.0');
    assert.equal(sent.charset, 'utf-8');
    assert.equal(sent.format, 'JSON');
    assert.equal(sent.notify_url, 'https://store.example.com/api/alipay/notify');
    assert.match(sent.timestamp, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    assert.ok(sent.sign && sent.sign.length > 100);

    const biz = JSON.parse(sent.biz_content);
    assert.equal(biz.out_trade_no, created.json.orderNo);
    assert.equal(biz.total_amount, '180.00');
    assert.ok(biz.subject.includes('电商策库'));
    assert.ok(biz.subject.includes('Claude Pro'));

    // 出站请求签名可被应用公钥验证，且篡改 biz_content 后验证失败
    const content = buildSignContent(sent);
    assert.equal(await verifyRsa2(content, sent.sign, appKeys.publicKey), true);
    assert.equal(
      await verifyRsa2(
        buildSignContent({ ...sent, biz_content: JSON.stringify({ ...biz, total_amount: '0.01' }) }),
        sent.sign,
        appKeys.publicKey
      ),
      false
    );

    const stored = await getOrderFromKv(liveEnv, created.json.orderNo);
    assert.equal(stored.status, 'PENDING');
    assert.equal(stored.mode, 'sandbox');
    assert.equal(stored.qrCode, 'https://qr.alipay.com/bax_test_123456');
    assert.equal(stored.amountCents, 18000);
    assert.equal(stored.unitPriceCents, 18000);
    liveOrder = created.json;
  } finally {
    globalThis.fetch = originalFetch;
  }
});

await test('预下单失败分支：支付宝返回错误码 / 网络异常 / 缺少支付配置 / 未启用 MOCK', async () => {
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        alipay_trade_precreate_response: { code: '40004', msg: 'Business Failed', sub_msg: '交易已被限制' },
      }),
      { status: 200 }
    );
  try {
    const failed = await createOrder(liveEnv, { skuId: 'chatgpt-plus', isStorePro: true });
    assert.equal(failed.status, 502);
    assert.equal(failed.json.code, 'ALIPAY_PRECREATE_FAILED');
    assert.ok(failed.json.error.includes('交易已被限制'));
  } finally {
    globalThis.fetch = originalFetch;
  }

  globalThis.fetch = async () => {
    throw new Error('network down');
  };
  try {
    const netErr = await createOrder(liveEnv, { skuId: 'chatgpt-plus', isStorePro: true });
    assert.equal(netErr.status, 502);
    assert.equal(netErr.json.code, 'ALIPAY_GATEWAY_ERROR');
  } finally {
    globalThis.fetch = originalFetch;
  }

  const unconfigured = makeEnv({ MOCK_MODE: 'false', ALIPAY_PRIVATE_KEY: '' });
  await importStock(unconfigured, 'chatgpt-plus', ['X-1']);
  const noConfig = await createOrder(unconfigured, { skuId: 'chatgpt-plus' });
  assert.equal(noConfig.status, 500);
  assert.equal(noConfig.json.code, 'PAYMENT_NOT_CONFIGURED');
});

/* --------------------------------- 6. 异步通知幂等发卡与兜底 -------------------------------- */

section('6. 支付宝异步通知验签、幂等发卡与 PAID_WAIT_RESTOCK 兜底');

await test('异步通知：篡改金额/签名/错误 app_id/非法状态/未知订单均返回 failure', async () => {
  const baseFields = {
    app_id: liveEnv.ALIPAY_APP_ID,
    out_trade_no: liveOrder.orderNo,
    trade_no: '20261214220014000001',
    trade_status: 'TRADE_SUCCESS',
    total_amount: '180.00',
    seller_id: '2088000000000001',
    notify_id: 'notify-1',
  };

  // 1) 篡改金额但沿用旧签名
  const validSigned = await signNotify(baseFields);
  const tamperedForm = await postNotify(liveEnv, { ...validSigned, total_amount: '0.01' });
  assert.equal(tamperedForm.status, 200);
  assert.equal(tamperedForm.text, 'failure');

  // 2) 签名正确但金额与订单不符（签名由支付宝私钥重签，模拟发错金额的通知）
  const wrongAmountSigned = await signNotify({ ...baseFields, total_amount: '0.01' });
  assert.equal((await postNotify(liveEnv, wrongAmountSigned)).text, 'failure');

  // 3) 篡改签名
  const badSign = {
    ...validSigned,
    sign: validSigned.sign.slice(0, -6) + (validSigned.sign.endsWith('AAAAAA') ? 'BBBBBB' : 'AAAAAA'),
  };
  assert.equal((await postNotify(liveEnv, badSign)).text, 'failure');

  // 4) 缺少签名 / 非 RSA2
  const { sign: _ignoredSign, ...noSign } = validSigned;
  assert.equal((await postNotify(liveEnv, noSign)).text, 'failure');
  const wrongSignType = await signNotify(baseFields);
  assert.equal((await postNotify(liveEnv, { ...wrongSignType, sign_type: 'RSA' })).text, 'failure');

  // 5) app_id 不一致（签名有效）
  const wrongApp = await signNotify({ ...baseFields, app_id: '2021999999999999' });
  assert.equal((await postNotify(liveEnv, wrongApp)).text, 'failure');

  // 6) 非成功交易状态
  const wrongStatus = await signNotify({ ...baseFields, trade_status: 'WAIT_BUYER_PAY' });
  assert.equal((await postNotify(liveEnv, wrongStatus)).text, 'failure');

  // 7) 未知订单
  const unknownOrder = await signNotify({ ...baseFields, out_trade_no: 'EC20990101000000NOTFOUND' });
  assert.equal((await postNotify(liveEnv, unknownOrder)).text, 'failure');

  // 以上失败均不得改变订单或库存
  const stored = await getOrderFromKv(liveEnv, liveOrder.orderNo);
  assert.equal(stored.status, 'PENDING');
  assert.deepEqual(await readStockCodes(liveEnv, 'claude-pro'), ['CL-1', 'CL-2']);
});

let livePaidAt = '';

await test('有效异步通知：验签通过并发放卡密，重复通知幂等不重复扣库存', async () => {
  const fields = {
    app_id: liveEnv.ALIPAY_APP_ID,
    out_trade_no: liveOrder.orderNo,
    trade_no: '20261214220014000001',
    trade_status: 'TRADE_SUCCESS',
    total_amount: '180.00',
    seller_id: '2088000000000001',
    notify_id: 'notify-ok-1',
    notify_time: '2026-12-14 12:00:00',
  };
  const signed = await signNotify(fields);
  const first = await postNotify(liveEnv, signed);
  assert.equal(first.status, 200);
  assert.equal(first.text, 'success');
  assert.match(first.headers.get('Content-Type'), /text\/plain/);

  const stored = await getOrderFromKv(liveEnv, liveOrder.orderNo);
  assert.equal(stored.status, 'PAID');
  assert.equal(stored.activationCode, 'CL-1');
  assert.equal(stored.tradeNo, '20261214220014000001');
  assert.equal(stored.paidAmountCents, 18000);
  assert.ok(stored.paidAt);
  livePaidAt = stored.paidAt;
  assert.deepEqual(await readStockCodes(liveEnv, 'claude-pro'), ['CL-2']);

  // 相同通知重放
  const replay = await postNotify(liveEnv, signed);
  assert.equal(replay.status, 200);
  assert.equal(replay.text, 'success');
  assert.deepEqual(await readStockCodes(liveEnv, 'claude-pro'), ['CL-2']);
  const afterReplay = await getOrderFromKv(liveEnv, liveOrder.orderNo);
  assert.equal(afterReplay.activationCode, 'CL-1');
  assert.equal(afterReplay.paidAt, livePaidAt);

  // TRADE_FINISHED 二次通知（不同 trade_no），仍应幂等
  const finished = await signNotify({
    ...fields,
    trade_status: 'TRADE_FINISHED',
    trade_no: '20261214220014000002',
    notify_id: 'notify-ok-2',
  });
  const second = await postNotify(liveEnv, finished);
  assert.equal(second.text, 'success');
  assert.deepEqual(await readStockCodes(liveEnv, 'claude-pro'), ['CL-2']);
  const afterSecond = await getOrderFromKv(liveEnv, liveOrder.orderNo);
  assert.equal(afterSecond.activationCode, 'CL-1');
  assert.equal(afterSecond.tradeNo, '20261214220014000001');

  // 用户凭令牌查询到卡密与说明
  const status = await call(
    liveEnv,
    'GET',
    `/api/orders/status?orderNo=${encodeURIComponent(liveOrder.orderNo)}&token=${encodeURIComponent(liveOrder.queryToken)}`
  );
  assert.equal(status.status, 200);
  assert.equal(status.json.status, 'PAID');
  assert.equal(status.json.activationCode, 'CL-1');
  assert.ok(status.json.instructions.length > 0);
  assert.equal(status.json.paidAt, livePaidAt);
});

let waitOrderA = null;
let waitOrderB = null;

await test('库存并发耗尽：第二笔已支付订单降级 PAID_WAIT_RESTOCK 且通知仍返回 success', async () => {
  // cursor-pro 仅 1 条库存 CU-1，但允许两笔订单同时创建（创建时不预扣库存）
  let createdA;
  let createdB;
  await withPrecreateStub(async () => {
    createdA = await createOrder(liveEnv, {
      skuId: 'cursor-pro',
      quantity: 1,
      contact: 'a@example.com',
      isStorePro: true,
    });
    createdB = await createOrder(liveEnv, {
      skuId: 'cursor-pro',
      quantity: 1,
      contact: 'b@example.com',
      isStorePro: true,
    });
  });
  assert.equal(createdA.status, 200);
  assert.equal(createdB.status, 200);
  assert.equal(createdA.json.amount, '118.00');
  assert.equal(createdB.json.amount, '118.00');
  waitOrderA = createdA.json;
  waitOrderB = createdB.json;

  const fieldsA = {
    app_id: liveEnv.ALIPAY_APP_ID,
    out_trade_no: waitOrderA.orderNo,
    trade_no: '20261214220014000010',
    trade_status: 'TRADE_SUCCESS',
    total_amount: '118.00',
  };
  const notifyA = await postNotify(liveEnv, await signNotify(fieldsA));
  assert.equal(notifyA.text, 'success');
  const storedA = await getOrderFromKv(liveEnv, waitOrderA.orderNo);
  assert.equal(storedA.status, 'PAID');
  assert.equal(storedA.activationCode, 'CU-1');
  assert.deepEqual(await readStockCodes(liveEnv, 'cursor-pro'), []);

  const fieldsB = {
    app_id: liveEnv.ALIPAY_APP_ID,
    out_trade_no: waitOrderB.orderNo,
    trade_no: '20261214220014000011',
    trade_status: 'TRADE_SUCCESS',
    total_amount: '118.00',
  };
  const signedB = await signNotify(fieldsB);
  const notifyB = await postNotify(liveEnv, signedB);
  assert.equal(notifyB.status, 200);
  assert.equal(notifyB.text, 'success');
  const storedB = await getOrderFromKv(liveEnv, waitOrderB.orderNo);
  assert.equal(storedB.status, 'PAID_WAIT_RESTOCK');
  assert.equal(storedB.activationCode, undefined);
  assert.ok(storedB.paidAt);
  assert.equal(storedB.tradeNo, '20261214220014000011');
  assert.deepEqual(await readStockCodes(liveEnv, 'cursor-pro'), []);

  // 重复通知仍返回 success，状态与库存不变
  const replayB = await postNotify(liveEnv, signedB);
  assert.equal(replayB.text, 'success');
  const afterReplay = await getOrderFromKv(liveEnv, waitOrderB.orderNo);
  assert.equal(afterReplay.status, 'PAID_WAIT_RESTOCK');
  assert.equal(afterReplay.paidAt, storedB.paidAt);

  // 用户查询能看到待补发状态且没有卡密
  const statusB = await call(
    liveEnv,
    'GET',
    `/api/orders/status?orderNo=${encodeURIComponent(waitOrderB.orderNo)}&token=${encodeURIComponent(waitOrderB.queryToken)}`
  );
  assert.equal(statusB.status, 200);
  assert.equal(statusB.json.status, 'PAID_WAIT_RESTOCK');
  assert.equal('activationCode' in statusB.json, false);
  assert.ok(statusB.json.message.includes('补发'));
});

await test('管理台库存汇总：各 SKU 剩余数量、低库存标记与待补发订单列表', async () => {
  const summary = await call(liveEnv, 'GET', '/api/admin/stock/summary', {
    headers: adminHeaders(),
  });
  assert.equal(summary.status, 200);
  const bySku = Object.fromEntries(summary.json.stocks.map((row) => [row.skuId, row]));
  assert.equal(bySku['claude-pro'].remaining, 1);
  assert.equal(bySku['cursor-pro'].remaining, 0);
  assert.equal(bySku['cursor-pro'].lowStock, true);
  assert.equal(bySku['chatgpt-plus'].remaining, 2);
  assert.equal(bySku['us-apple-gift'].remaining, 0);
  assert.equal(summary.json.restockThreshold, 5);
  assert.equal(summary.json.waitRestockOrders.length, 1);
  assert.equal(summary.json.waitRestockOrders[0].orderNo, waitOrderB.orderNo);
  assert.equal(summary.json.waitRestockOrders[0].skuId, 'cursor-pro');
  assert.equal(summary.json.waitRestockOrders[0].amount, '118.00');
  assert.equal(summary.json.waitRestockOrders[0].contact, 'b@example.com');
  assert.equal(summary.json.totals.waitRestockCount, 1);
  assert.equal(summary.json.totals.totalCodes, 3);
});

await test('补发流程：无库存补发被拒，导入卡密后补发成功且幂等', async () => {
  const auth = await call(liveEnv, 'POST', '/api/admin/orders/fulfill', {
    body: { orderNo: waitOrderB.orderNo },
  });
  assert.equal(auth.status, 401);

  const stillEmpty = await call(liveEnv, 'POST', '/api/admin/orders/fulfill', {
    headers: adminHeaders(),
    body: { orderNo: waitOrderB.orderNo },
  });
  assert.equal(stillEmpty.status, 409);
  assert.equal(stillEmpty.json.code, 'STILL_OUT_OF_STOCK');

  // 未支付订单不可补发
  const pendingCreated = await withPrecreateStub(() =>
    createOrder(liveEnv, {
      skuId: 'chatgpt-plus',
      quantity: 1,
      isStorePro: true,
    })
  );
  assert.equal(pendingCreated.status, 200);
  const notPaid = await call(liveEnv, 'POST', '/api/admin/orders/fulfill', {
    headers: adminHeaders(),
    body: { orderNo: pendingCreated.json.orderNo },
  });
  assert.equal(notPaid.status, 409);
  assert.equal(notPaid.json.code, 'ORDER_NOT_PAID');

  // 补货后补发
  const restock = await importStock(liveEnv, 'cursor-pro', ['CU-2', 'CU-3']);
  assert.equal(restock.json.added, 2);
  assert.equal(restock.json.total, 2);

  const before = await getOrderFromKv(liveEnv, waitOrderB.orderNo);
  const fulfilled = await call(liveEnv, 'POST', '/api/admin/orders/fulfill', {
    headers: adminHeaders(),
    body: { orderNo: waitOrderB.orderNo },
  });
  assert.equal(fulfilled.status, 200);
  assert.equal(fulfilled.json.status, 'PAID');
  assert.equal(fulfilled.json.activationCode, 'CU-2');
  assert.equal(fulfilled.json.paidAt, before.paidAt);
  assert.deepEqual(await readStockCodes(liveEnv, 'cursor-pro'), ['CU-3']);

  // 重复补发幂等，不再扣库存
  const fulfilledAgain = await call(liveEnv, 'POST', '/api/admin/orders/fulfill', {
    headers: adminHeaders(),
    body: { orderNo: waitOrderB.orderNo },
  });
  assert.equal(fulfilledAgain.status, 200);
  assert.equal(fulfilledAgain.json.activationCode, 'CU-2');
  assert.deepEqual(await readStockCodes(liveEnv, 'cursor-pro'), ['CU-3']);

  const summary = await call(liveEnv, 'GET', '/api/admin/stock/summary', {
    headers: adminHeaders(),
  });
  assert.equal(summary.json.waitRestockOrders.length, 0);
  const cursorRow = summary.json.stocks.find((row) => row.skuId === 'cursor-pro');
  assert.equal(cursorRow.remaining, 1);
});

await test('通知接口在缺少支付宝公钥配置时安全返回 failure', async () => {
  const env = makeEnv({ MOCK_MODE: 'false', ALIPAY_PUBLIC_KEY: '' });
  const signed = await signNotify({
    app_id: env.ALIPAY_APP_ID,
    out_trade_no: liveOrder.orderNo,
    total_amount: '180.00',
    trade_status: 'TRADE_SUCCESS',
  });
  const res = await postNotify(env, signed);
  assert.equal(res.status, 200);
  assert.equal(res.text, 'failure');
});

/* --------------------------------- 7. CORS 与路由 --------------------------------- */

section('7. CORS 白名单、健康检查与路由兜底');

await test('CORS：允许白名单 Origin 并正确处理预检，拒绝非白名单 Origin', async () => {
  const allowed = await call(sharedEnv, 'GET', '/api/health', {
    headers: { Origin: 'https://shop.example.com' },
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.json.ok, true);
  assert.equal(allowed.json.service, 'alipay-store-api');
  assert.equal(allowed.headers.get('Access-Control-Allow-Origin'), 'https://shop.example.com');
  assert.equal(allowed.headers.get('Vary'), 'Origin');

  const local = await call(sharedEnv, 'GET', '/api/health', {
    headers: { Origin: 'http://localhost:4321' },
  });
  assert.equal(local.headers.get('Access-Control-Allow-Origin'), 'http://localhost:4321');

  const denied = await call(sharedEnv, 'GET', '/api/health', {
    headers: { Origin: 'https://evil.example.com' },
  });
  assert.equal(denied.status, 200);
  assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null);
  assert.equal(denied.headers.get('Vary'), 'Origin');

  const preflightOk = await call(sharedEnv, 'OPTIONS', '/api/orders/create', {
    headers: { Origin: 'https://shop.example.com' },
  });
  assert.equal(preflightOk.status, 204);
  assert.equal(preflightOk.headers.get('Access-Control-Allow-Origin'), 'https://shop.example.com');
  assert.match(preflightOk.headers.get('Access-Control-Allow-Methods'), /POST/);
  assert.match(preflightOk.headers.get('Access-Control-Allow-Headers'), /Authorization/);
  assert.match(preflightOk.headers.get('Access-Control-Allow-Headers'), /Content-Type/);

  const preflightDenied = await call(sharedEnv, 'OPTIONS', '/api/orders/create', {
    headers: { Origin: 'https://evil.example.com' },
  });
  assert.equal(preflightDenied.status, 403);
  assert.equal(preflightDenied.headers.get('Access-Control-Allow-Origin'), null);

  // 错误响应也带 CORS 头，便于前端读取错误信息
  const unauthorized = await call(sharedEnv, 'GET', '/api/admin/stock/summary', {
    headers: { Origin: 'https://shop.example.com' },
  });
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get('Access-Control-Allow-Origin'), 'https://shop.example.com');
});

await test('默认 CORS 白名单包含本地 http://localhost:4321 与 GitHub Pages 站点', async () => {
  const env = makeEnv({ ALLOWED_ORIGINS: '' });
  const local = await call(env, 'GET', '/api/health', {
    headers: { Origin: 'http://localhost:4321' },
  });
  assert.equal(local.headers.get('Access-Control-Allow-Origin'), 'http://localhost:4321');
  const module = await import('../src/index.ts');
  assert.equal(module.DEFAULT_ALLOWED_ORIGINS.includes('http://localhost:4321'), true);
  assert.ok(module.DEFAULT_ALLOWED_ORIGINS.some((origin) => origin.endsWith('.github.io')));
  const pagesOrigin = module.DEFAULT_ALLOWED_ORIGINS.find((origin) => origin.endsWith('.github.io'));
  const pages = await call(env, 'GET', '/api/health', {
    headers: { Origin: pagesOrigin },
  });
  assert.equal(pages.headers.get('Access-Control-Allow-Origin'), pagesOrigin);
});

await test('未知接口、错误方法与末尾斜杠处理', async () => {
  const notFound = await call(sharedEnv, 'GET', '/api/unknown');
  assert.equal(notFound.status, 404);
  assert.equal(notFound.json.code, 'NOT_FOUND');

  const wrongMethod = await call(sharedEnv, 'GET', '/api/orders/create');
  assert.equal(wrongMethod.status, 404);

  const healthSlash = await call(sharedEnv, 'GET', '/api/health/');
  assert.equal(healthSlash.status, 200);
  assert.equal(healthSlash.json.ok, true);
});

/* --------------------------------- 汇总 --------------------------------- */

console.log(`\n通过 ${passed} 项，失败 ${failed} 项`);
if (failed > 0) {
  for (const item of failures) {
    console.error(`\n[失败] ${item.name}`);
    console.error(item.error instanceof Error ? item.error.stack : item.error);
  }
  process.exit(1);
}
console.log('全部通过（PASS）');
