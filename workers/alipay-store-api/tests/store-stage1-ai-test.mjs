#!/usr/bin/env node
/**
 * Stage 1 后端与 AI 店长扩权专项测试：
 * - 0011 库存模型（card_pool / quota / unlimited）展示、扣减、取消/退款返还、防超卖
 * - store_brief 低库存/售罄统计排除 unlimited，零误报
 * - AI 工具：库存调整、优惠券 CRUD、配置白名单、条款、商品安全删除、心跳
 * - dryRun / 幂等键 / 审计日志 / 回滚 / 资金安全审批锁回归
 * - 心跳超时 Cron 飞书告警（去重防刷）与恢复通知
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import worker from '../src/index.ts';
import { flushFeishuNotifications } from '../src/feishu-notify.ts';
import {
  ADMIN_TOKEN,
  FULL_SQL,
  PRE_0011_SQL,
  SqliteD1,
  adminCall,
  call,
  makeEnv,
} from './store-v2-test-helpers.mjs';

const MIGRATION_0011 = readFileSync(
  new URL('../migrations/0011_inventory_mode_and_heartbeat.sql', import.meta.url),
  'utf8',
);
const MIGRATION_0012 = readFileSync(
  new URL('../migrations/0012_topup_inventory_unlimited.sql', import.meta.url),
  'utf8',
);
const AI_TOKEN = 'ai-token-stage1-fixture';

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
    console.error(
      `        ${error && error.stack ? error.stack.split('\n').slice(0, 12).join('\n        ') : error}`,
    );
  }
}
function section(title) {
  console.log(`\n== ${title} ==`);
}

/* ---------------------------- 网络与飞书模拟 ---------------------------- */

const feishuCards = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const href = String(url);
  if (href.includes('open.feishu.cn')) {
    const payload = JSON.parse(options.body || '{}');
    feishuCards.push(payload.card ?? payload);
    return Response.json({ code: 0, msg: 'success' });
  }
  return realFetch(url, options);
};

function setup(overrides = {}) {
  const env = makeEnv({
    AI_OPS_TOKEN: AI_TOKEN,
    FEISHU_BOT_WEBHOOK_URL: 'https://open.feishu.cn/open-apis/bot/v2/hook/fixture-stage1',
    ...overrides,
  });
  return env;
}

function aiCall(env, method, path, body, options = {}) {
  const admin = options.admin === true;
  const actor = options.actor ?? 'ai:stage1-manager';
  return call(env, method, `/api/${admin ? 'admin/ai/' : 'ai/'}${path}`, {
    method,
    body,
    bearer: admin ? ADMIN_TOKEN : AI_TOKEN,
    headers: {
      'X-AI-Actor': actor,
      ...(options.headers ?? {}),
    },
  });
}

async function aiOk(env, method, path, body, options = {}) {
  const res = await aiCall(env, method, path, body, options);
  assert.equal(res.status, options.status ?? 200, `${method} ${path}: ${res.text}`);
  return res.json;
}

async function lastAudit(env, action, targetId) {
  const logs = await aiOk(env, 'GET', 'audit-logs', undefined, { admin: true });
  return logs.logs.find((l) => l.action === action && (!targetId || l.targetId === targetId));
}

async function rollbackAudit(env, auditId) {
  return aiOk(env, 'POST', `audit-logs/${auditId}/rollback`, {}, { admin: true });
}

async function seedProduct(env, skuId, extra = {}) {
  const res = await adminCall(env, '/api/admin/products/upsert', {
    skuId,
    name: `测试 ${skuId}`,
    priceCents: 1000,
    memberPriceCents: 900,
    checkoutMode: 'online',
    fulfillmentKind: 'voucher_topup',
    active: true,
    ...extra,
  });
  assert.equal(res.status, 200, res.text);
  return res.json;
}

async function createOrder(env, body) {
  return call(env, 'POST', '/api/orders/create', { body });
}

/* ------------------------------- 测试用例 ------------------------------- */

section('1. 迁移 0011 幂等与库存模式回填');

await test('0011 在 0001–0010 存量库升级：列/表/默认设置齐全，回填规则正确', async () => {
  const d1 = new SqliteD1(PRE_0011_SQL);
  const nowIso = new Date().toISOString();
  d1.db
    .prepare(
      `INSERT INTO store_products
       (sku_id,name,price_cents,fulfillment_kind,created_at,updated_at)
       VALUES ('store-pro','会员',9900,'membership_annual',?,?)`,
    )
    .run(nowIso, nowIso);
  d1.db
    .prepare(
      `INSERT INTO store_products
       (sku_id,name,price_cents,fulfillment_kind,created_at,updated_at)
       VALUES ('topup-x','代充',1000,'voucher_topup',?,?)`,
    )
    .run(nowIso, nowIso);
  d1.db
    .prepare(
      `INSERT INTO store_products
       (sku_id,name,price_cents,fulfillment_kind,created_at,updated_at)
       VALUES ('manual-x','人工',2000,'manual_service',?,?)`,
    )
    .run(nowIso, nowIso);
  d1.db.exec(MIGRATION_0011);
  const pro = d1.row("SELECT inventory_mode, service_quota FROM store_products WHERE sku_id='store-pro'");
  assert.equal(pro.inventory_mode, 'unlimited');
  assert.equal(pro.service_quota, 0);
  const topup = d1.row("SELECT inventory_mode FROM store_products WHERE sku_id='topup-x'");
  assert.equal(topup.inventory_mode, 'card_pool');
  const manual = d1.row("SELECT inventory_mode FROM store_products WHERE sku_id='manual-x'");
  assert.equal(manual.inventory_mode, 'card_pool');
  assert.ok(d1.row("SELECT name FROM sqlite_master WHERE type='table' AND name='store_product_quota_reservations'"));
  assert.ok(d1.row("SELECT name FROM sqlite_master WHERE type='table' AND name='store_product_quota_reservations'"));
  assert.ok(d1.row("SELECT name FROM sqlite_master WHERE type='table' AND name='ai_agent_heartbeats'"));
  assert.equal(d1.row("SELECT value_json FROM store_settings WHERE key='low_stock_threshold'").value_json, '5');
  // 非 ALTER 部分重复执行仍幂等
  const idempotentTail = MIGRATION_0011.split('\n')
    .filter((line) => !line.trim().startsWith('ALTER TABLE'))
    .join('\n');
  d1.db.exec(idempotentTail);
  assert.equal(d1.row("SELECT COUNT(*) AS c FROM store_settings WHERE key='low_stock_threshold'").c, 1);
});

await test('0012 将非礼品代充归类 unlimited，礼品卡/人工服务与手动 quota 保持且幂等', async () => {
  const d1 = new SqliteD1(PRE_0011_SQL);
  const nowIso = new Date().toISOString();
  const ins = d1.db.prepare(
    `INSERT INTO store_products (sku_id,name,price_cents,category,fulfillment_kind,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?)`,
  );
  ins.run('store-pro', '会员', 9900, 'membership', 'membership_annual', nowIso, nowIso);
  ins.run('topup-x', '代充', 1000, 'ai', 'voucher_topup', nowIso, nowIso);
  ins.run('topup-other', '协助', 1000, 'other', 'voucher_topup', nowIso, nowIso);
  ins.run('gift-x', '礼品卡', 5000, 'gift', 'voucher_topup', nowIso, nowIso);
  ins.run('quota-x', '名额', 2000, 'ai', 'voucher_topup', nowIso, nowIso);
  ins.run('manual-x', '人工', 2000, 'other', 'manual_service', nowIso, nowIso);
  d1.db.exec(MIGRATION_0011);
  d1.db.prepare("UPDATE store_products SET inventory_mode='quota', service_quota=7 WHERE sku_id='quota-x'").run();
  d1.db.exec(MIGRATION_0012);
  assert.equal(d1.row("SELECT inventory_mode FROM store_products WHERE sku_id='topup-x'").inventory_mode, 'unlimited');
  assert.equal(d1.row("SELECT inventory_mode FROM store_products WHERE sku_id='topup-other'").inventory_mode, 'unlimited');
  assert.equal(d1.row("SELECT inventory_mode FROM store_products WHERE sku_id='gift-x'").inventory_mode, 'card_pool');
  const quota = d1.row("SELECT inventory_mode, service_quota FROM store_products WHERE sku_id='quota-x'");
  assert.equal(quota.inventory_mode, 'quota');
  assert.equal(quota.service_quota, 7);
  assert.equal(d1.row("SELECT inventory_mode FROM store_products WHERE sku_id='manual-x'").inventory_mode, 'card_pool');
  assert.equal(d1.row("SELECT inventory_mode FROM store_products WHERE sku_id='store-pro'").inventory_mode, 'unlimited');
  d1.db.exec(MIGRATION_0012);
  assert.equal(d1.row("SELECT COUNT(*) AS c FROM store_products WHERE inventory_mode='unlimited'").c, 3);
});

section('2. 库存模式展示、store_brief 零误报与 card_pool 拒绝数字调整');

await test('catalog/admin/AI 商品接口暴露 inventoryMode/serviceQuota；store_brief 排除 unlimited', async () => {
  const env = setup();
  await seedProduct(env, 'card-demo', { inventoryMode: 'card_pool', priceCents: 1000 });
  await seedProduct(env, 'quota-demo', { inventoryMode: 'quota', serviceQuota: 2, priceCents: 1000 });
  await seedProduct(env, 'unlimited-demo', {
    inventoryMode: 'unlimited',
    fulfillmentKind: 'manual_service',
    priceCents: 1000,
  });

  const catalog = await call(env, 'GET', '/api/store/catalog');
  assert.equal(catalog.status, 200, catalog.text);
  const bySku = new Map(catalog.json.products.map((p) => [p.skuId, p]));
  const unlimited = bySku.get('unlimited-demo');
  assert.equal(unlimited.inventoryMode, 'unlimited');
  assert.equal(unlimited.serviceQuota, 0);
  assert.equal(unlimited.stockStatus, 'unlimited');
  assert.equal(unlimited.stockRemaining, 999);
  assert.equal(unlimited.lowStock, false);
  const quota = bySku.get('quota-demo');
  assert.equal(quota.inventoryMode, 'quota');
  assert.equal(quota.serviceQuota, 2);
  assert.equal(quota.stockRemaining, 2);
  assert.equal(quota.stockStatus, 'low_stock');
  const card = bySku.get('card-demo');
  assert.equal(card.inventoryMode, 'card_pool');
  assert.equal(card.stockRemaining, 0);
  assert.equal(card.stockStatus, 'out_of_stock');
  const storePro = bySku.get('store-pro');
  assert.equal(storePro.inventoryMode, 'unlimited');

  const adminList = await adminCall(env, '/api/admin/products/list', {});
  assert.equal(adminList.status, 200, adminList.text);
  const adminQuota = adminList.json.products.find((p) => p.skuId === 'quota-demo');
  assert.equal(adminQuota.inventoryMode, 'quota');
  assert.equal(adminQuota.serviceQuota, 2);
  const adminUnlimited = adminList.json.products.find((p) => p.skuId === 'unlimited-demo');
  assert.equal(adminUnlimited.inventoryMode, 'unlimited');

  const aiList = await aiOk(env, 'GET', 'products');
  const aiUnlimited = aiList.products.find((p) => p.skuId === 'unlimited-demo');
  assert.equal(aiUnlimited.inventoryMode, 'unlimited');
  assert.equal(aiUnlimited.serviceQuota, 0);

  const brief = await aiOk(env, 'GET', 'brief');
  const lowIds = brief.lowStockSkus.map((s) => s.skuId);
  const outIds = brief.outOfStockSkus.map((s) => s.skuId);
  assert.ok(!lowIds.includes('unlimited-demo'), 'unlimited 不应进入 lowStockSkus');
  assert.ok(!outIds.includes('unlimited-demo'), 'unlimited 不应进入 outOfStockSkus');
  assert.ok(!outIds.includes('store-pro'), 'store-pro 不应进入 outOfStockSkus');
  assert.ok(outIds.includes('card-demo'), 'card_pool 无可用卡密应售罄');
  assert.ok(!outIds.includes('quota-demo'), 'quota 名额 2 不应售罄');
  assert.ok(lowIds.includes('quota-demo'), 'quota 名额 2 低于阈值 5 应低库存');
  assert.ok(Array.isArray(brief.heartbeats.items));

  // 卡密导入后 card_pool 低库存但不再售罄
  const imp = await adminCall(env, '/api/admin/stock/import', {
    skuId: 'card-demo',
    codes: ['CARD-A', 'CARD-B', 'CARD-C'],
  });
  assert.equal(imp.status, 200, imp.text);
  const brief2 = await aiOk(env, 'GET', 'brief');
  assert.ok(!brief2.outOfStockSkus.some((s) => s.skuId === 'card-demo'));
  assert.ok(brief2.lowStockSkus.some((s) => s.skuId === 'card-demo'));
});

await test('card_pool 数字调整返回指定中文错误；模式切换转 202 审批、审批后生效并可回滚；quota delta 直接生效', async () => {
  const env = setup();
  await seedProduct(env, 'card-demo', { inventoryMode: 'card_pool' });

  const rejected = await aiCall(env, 'POST', 'inventory/adjust', {
    skuId: 'card-demo',
    setQuota: 10,
  });
  assert.equal(rejected.status, 400, rejected.text);
  assert.equal(rejected.json.code, 'CARD_POOL_REQUIRES_STOCK_IMPORT');
  assert.equal(
    rejected.json.error,
    '卡密商品请使用 store_stock_import 导入真实卡密，或先切换为 quota/unlimited 模式',
  );
  const rejectedDelta = await aiCall(env, 'POST', 'inventory/adjust', {
    skuId: 'card-demo',
    delta: '+5',
  });
  assert.equal(rejectedDelta.status, 400);
  assert.equal(rejectedDelta.json.error, rejected.json.error);

  // dryRun 预览：card_pool → quota 必须明确标记需要老板审批，且不落库
  const preview = await aiOk(env, 'POST', 'inventory/adjust', {
    skuId: 'card-demo',
    inventoryMode: 'quota',
    setQuota: 5,
    dryRun: true,
  });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.approvalRequired, true);
  assert.equal(preview.action, 'change_inventory_mode');
  assert.ok(String(preview.reason).includes('card_pool → quota'));
  assert.equal(preview.approvalId, undefined);
  assert.equal(preview.items[0].after.inventoryMode, 'quota');
  assert.equal(preview.items[0].after.serviceQuota, 5);
  assert.equal(env.STORE_DB.row("SELECT inventory_mode FROM store_products WHERE sku_id='card-demo'").inventory_mode, 'card_pool');

  // 正式执行模式切换 → 202 待审批，不直接改库
  const key = 'stage1-inventory-key-1';
  const proposed = await aiCall(env, 'POST', 'inventory/adjust', {
    items: [{ skuId: 'card-demo', inventoryMode: 'quota', setQuota: 5 }],
    idempotencyKey: key,
    reason: '切换名额模式',
  });
  assert.equal(proposed.status, 202, proposed.text);
  assert.equal(proposed.json.approvalRequired, true);
  assert.equal(proposed.json.action, 'change_inventory_mode');
  assert.equal(proposed.json.status, 'pending');
  assert.ok(proposed.json.approvalId);
  assert.equal(
    env.STORE_DB.row("SELECT inventory_mode, service_quota FROM store_products WHERE sku_id='card-demo'").inventory_mode,
    'card_pool',
    '未审批前库存模式不得变更',
  );
  const replay = await aiCall(env, 'POST', 'inventory/adjust', {
    items: [{ skuId: 'card-demo', inventoryMode: 'quota', setQuota: 5 }],
    idempotencyKey: key,
    reason: '切换名额模式',
  });
  assert.equal(replay.status, 202, replay.text);
  assert.equal(replay.json.idempotent, true);
  const conflict = await aiCall(env, 'POST', 'inventory/adjust', {
    items: [{ skuId: 'card-demo', inventoryMode: 'quota', setQuota: 6 }],
    idempotencyKey: key,
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.code, 'KEY_CONFLICT');

  // 老板在隐藏后台审批通过后才真正生效，并写审计日志
  const approved = await aiOk(env, 'POST', `approvals/${proposed.json.approvalId}/approve`, {}, { admin: true });
  assert.equal(approved.status, 'executed');
  assert.equal(env.STORE_DB.row("SELECT inventory_mode, service_quota FROM store_products WHERE sku_id='card-demo'").inventory_mode, 'quota');
  assert.equal(env.STORE_DB.row("SELECT service_quota FROM store_products WHERE sku_id='card-demo'").service_quota, 5);
  const modeLog = await lastAudit(env, 'inventory_adjust', 'card-demo');
  assert.ok(modeLog, '审批执行应写入 inventory_adjust 审计日志');
  // 一键回滚恢复 card_pool
  await rollbackAudit(env, modeLog.id);
  const rolled = env.STORE_DB.row("SELECT inventory_mode, service_quota FROM store_products WHERE sku_id='card-demo'");
  assert.equal(rolled.inventory_mode, 'card_pool');
  assert.equal(rolled.service_quota, 0);

  // 已是 quota 模式时，纯 delta / setQuota 不改变模式 → 直接 200
  await seedProduct(env, 'quota-demo', { inventoryMode: 'quota', serviceQuota: 5 });
  const delta = await aiOk(env, 'POST', 'inventory/adjust', {
    skuId: 'quota-demo',
    delta: '-2',
  });
  assert.equal(delta.updated, 1);
  assert.equal(delta.approvalRequired, undefined);
  assert.equal(delta.items[0].after.serviceQuota, 3);
  const deltaPlus = await aiOk(env, 'POST', 'inventory/adjust', {
    skuId: 'quota-demo',
    delta: '+10',
  });
  assert.equal(deltaPlus.items[0].after.serviceQuota, 13);
  const tooLow = await aiCall(env, 'POST', 'inventory/adjust', {
    skuId: 'quota-demo',
    delta: -100,
  });
  assert.equal(tooLow.status, 400);

  // 回滚最近一次 +10 → 3
  const log = await lastAudit(env, 'inventory_adjust', 'quota-demo');
  assert.ok(log, '应写入 inventory_adjust 审计日志');
  assert.equal(log.actor, 'ai:stage1-manager');
  const undone = await rollbackAudit(env, log.id);
  assert.equal(undone.rolledBack, log.id);
  assert.equal(env.STORE_DB.row("SELECT service_quota FROM store_products WHERE sku_id='quota-demo'").service_quota, 3);
});

section('3. quota 下单锁定扣减、取消/退款幂等返还、防超卖');

await test('quota 名额：创建锁定、支付提交、关单返还、退款返还、售罄阻断且不超卖', async () => {
  const env = setup();
  await seedProduct(env, 'quota-order', {
    inventoryMode: 'quota',
    serviceQuota: 2,
    priceCents: 1000,
    memberPriceCents: 1000,
    checkoutMode: 'online',
  });
  const quota = () => env.STORE_DB.row("SELECT service_quota FROM store_products WHERE sku_id='quota-order'").service_quota;

  const o1 = await createOrder(env, { skuId: 'quota-order', quantity: 1, contact: 'q1@example.com' });
  assert.equal(o1.status, 200, o1.text);
  assert.equal(quota(), 1, '创建待付订单应锁定扣减 1');
  const reserved = env.STORE_DB.row(
    "SELECT status, quantity FROM store_product_quota_reservations WHERE order_id=?",
    o1.json.orderNo,
  );
  assert.equal(reserved.status, 'RESERVED');
  assert.equal(reserved.quantity, 1);

  // 关单返还
  const closed = await adminCall(env, '/api/admin/orders/close', { orderNo: o1.json.orderNo });
  assert.equal(closed.status, 200, closed.text);
  assert.equal(quota(), 2, '取消/关单应返还名额');
  const closedRes = env.STORE_DB.row(
    'SELECT status FROM store_product_quota_reservations WHERE order_id=?',
    o1.json.orderNo,
  );
  assert.equal(closedRes.status, 'RELEASED');
  // 重复关单幂等，不会重复返还
  const closedAgain = await adminCall(env, '/api/admin/orders/close', { orderNo: o1.json.orderNo });
  assert.ok([200, 409].includes(closedAgain.status));
  assert.equal(quota(), 2, '重复关单不得重复返还');

  // 支付提交
  const o2 = await createOrder(env, { skuId: 'quota-order', quantity: 1, contact: 'q2@example.com' });
  assert.equal(o2.status, 200, o2.text);
  assert.equal(quota(), 1);
  const paid = await call(env, 'POST', '/api/orders/demo-confirm', {
    body: { orderNo: o2.json.orderNo, token: o2.json.queryToken },
  });
  assert.equal(paid.status, 200, paid.text);
  const committed = env.STORE_DB.row(
    'SELECT status FROM store_product_quota_reservations WHERE order_id=?',
    o2.json.orderNo,
  );
  assert.equal(committed.status, 'COMMITTED');
  assert.equal(quota(), 1);

  // 退款返还且幂等
  const refund = await adminCall(env, '/api/admin/orders/refund', {
    orderNo: o2.json.orderNo,
    reason: '测试退款返还名额',
  });
  assert.equal(refund.status, 200, refund.text);
  assert.equal(quota(), 2, '退款应返还名额');
  const refundAgain = await adminCall(env, '/api/admin/orders/refund', {
    orderNo: o2.json.orderNo,
    reason: '重复退款',
  });
  assert.ok([200, 409].includes(refundAgain.status));
  assert.equal(quota(), 2, '重复退款不得重复返还');

  // 售罄阻断：占满 2 个名额后再下单
  const a = await createOrder(env, { skuId: 'quota-order', quantity: 1, contact: 'a@example.com' });
  const b = await createOrder(env, { skuId: 'quota-order', quantity: 1, contact: 'b@example.com' });
  assert.equal(a.status, 200, a.text);
  assert.equal(b.status, 200, b.text);
  assert.equal(quota(), 0);
  const soldOut = await createOrder(env, { skuId: 'quota-order', quantity: 1, contact: 'c@example.com' });
  assert.equal(soldOut.status, 409, soldOut.text);
  assert.equal(soldOut.json.code, 'OUT_OF_STOCK');
  assert.equal(quota(), 0, '不得超卖为负数');
  const brief = await aiOk(env, 'GET', 'brief');
  assert.ok(brief.outOfStockSkus.some((s) => s.skuId === 'quota-order' && s.stockRemaining === 0));

  // 数量超过剩余名额也阻断
  const env2 = setup();
  await seedProduct(env2, 'quota-order', {
    inventoryMode: 'quota',
    serviceQuota: 1,
    priceCents: 1000,
    memberPriceCents: 1000,
  });
  const tooMany = await createOrder(env2, { skuId: 'quota-order', quantity: 2, contact: 'm@example.com' });
  assert.equal(tooMany.status, 409, tooMany.text);
  assert.equal(tooMany.json.code, 'OUT_OF_STOCK');
});

section('4. 优惠券 CRUD、配置白名单、条款与商品安全删除');

await test('优惠券列表/创建/更新/删除：dryRun、幂等、审计与回滚', async () => {
  const env = setup();
  const initial = await aiOk(env, 'GET', 'coupons');
  assert.ok(Array.isArray(initial.coupons));

  const preview = await aiOk(env, 'POST', 'coupons/upsert', {
    code: 'STAGE10',
    title: '阶段一优惠',
    discountType: 'fixed_cents',
    discountValue: 500,
    minAmountCents: 1000,
    maxUses: 10,
    dryRun: true,
  });
  assert.equal(preview.dryRun, true);
  assert.equal(env.STORE_DB.row("SELECT code FROM store_coupons WHERE code='STAGE10'"), null);

  const created = await aiOk(env, 'POST', 'coupons/upsert', {
    code: 'STAGE10',
    title: '阶段一优惠',
    discountType: 'fixed_cents',
    discountValue: 500,
    minAmountCents: 1000,
    maxUses: 10,
    idempotencyKey: 'coupon-create-1',
    reason: '创建优惠券',
  });
  assert.equal(created.created, true);
  assert.equal(created.coupon.code, 'STAGE10');
  const list = await aiOk(env, 'GET', 'coupons');
  assert.ok(list.coupons.some((c) => c.code === 'STAGE10' && c.active === true));
  const replay = await aiOk(env, 'POST', 'coupons/upsert', {
    code: 'STAGE10',
    title: '阶段一优惠',
    discountType: 'fixed_cents',
    discountValue: 500,
    minAmountCents: 1000,
    maxUses: 10,
    idempotencyKey: 'coupon-create-1',
    reason: '创建优惠券',
  });
  assert.equal(replay.idempotent, true);

  const updated = await aiOk(env, 'POST', 'coupons/upsert', {
    code: 'STAGE10',
    title: '阶段一优惠(改)',
    active: false,
    reason: '暂停活动',
  });
  assert.equal(updated.created, false);
  assert.equal(updated.coupon.title, '阶段一优惠(改)');
  assert.equal(updated.coupon.active, false);
  const upsertLogs = (await aiOk(env, 'GET', 'audit-logs', undefined, { admin: true })).logs.filter(
    (l) => l.action === 'coupon_upsert' && l.targetId === 'STAGE10',
  );
  assert.equal(upsertLogs.length, 2);
  // 回滚最近一次更新 → 恢复 title 与 active
  await rollbackAudit(env, upsertLogs[0].id);
  const restored = env.STORE_DB.row("SELECT title, active FROM store_coupons WHERE code='STAGE10'");
  assert.equal(restored.title, '阶段一优惠');
  assert.equal(restored.active, 1);

  const deleted = await aiOk(env, 'POST', 'coupons/delete', {
    code: 'STAGE10',
    reason: '删除测试券',
  });
  assert.equal(deleted.deleted, true);
  assert.equal(env.STORE_DB.row("SELECT code FROM store_coupons WHERE code='STAGE10'"), null);
  const delLog = await lastAudit(env, 'coupon_delete', 'STAGE10');
  assert.ok(delLog);
  await rollbackAudit(env, delLog.id);
  assert.ok(env.STORE_DB.row("SELECT code FROM store_coupons WHERE code='STAGE10'"));

  const missing = await aiCall(env, 'POST', 'coupons/delete', { code: 'NO_SUCH' });
  assert.equal(missing.status, 404);
  assert.equal(missing.json.code, 'COUPON_NOT_FOUND');
});

await test('配置读写严格白名单：敏感字段拒绝、不泄露密钥、更新生效、深降价转审批并可回滚', async () => {
  const env = setup();
  const got = await aiOk(env, 'GET', 'config');
  const cfg = got.config;
  assert.ok(cfg.membershipAnnualPriceCents > 0);
  assert.equal(typeof cfg.lowStockThreshold, 'number');
  assert.equal(cfg.notifyOnAiHeartbeat, true);
  assert.ok(!JSON.stringify(got).includes('fixture-stage1'), '不得返回完整 webhook 路径');
  assert.ok(!/signingSecret"\s*:\s*"/.test(JSON.stringify(got)), '不得返回签名密钥');
  assert.equal(cfg.feishu.webhookConfigured, true);

  const secret = await aiCall(env, 'POST', 'config', { webhookUrl: 'https://evil.example/hook' });
  assert.equal(secret.status, 400, secret.text);
  assert.equal(secret.json.code, 'FORBIDDEN_CONFIG_FIELD');
  const tokenField = await aiCall(env, 'POST', 'config', { aiOpsToken: 'x' });
  assert.equal(tokenField.status, 400);
  assert.equal(tokenField.json.code, 'FORBIDDEN_CONFIG_FIELD');
  const unknown = await aiCall(env, 'POST', 'config', { fooBar: 1 });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.json.code, 'INVALID_CONFIG_FIELD');
  const empty = await aiCall(env, 'POST', 'config', {});
  assert.equal(empty.status, 400);

  const updated = await aiOk(env, 'POST', 'config', {
    lowStockThreshold: 8,
    memberMonthlyOrderLimit: 4,
    memberAnnualOrderLimit: 20,
    notifyOnAiHeartbeat: false,
    reason: '调整运营阈值',
  });
  assert.equal(updated.config.lowStockThreshold, 8);
  assert.equal(updated.config.memberMonthlyOrderLimit, 4);
  assert.equal(updated.config.notifyOnAiHeartbeat, false);
  assert.equal(
    env.STORE_DB.row("SELECT value_json FROM store_settings WHERE key='low_stock_threshold'").value_json,
    '8',
  );
  const termsAfter = await call(env, 'GET', '/api/store/terms');
  assert.equal(termsAfter.json.memberQuotaPolicy.monthlyLimit, 4);
  assert.equal(termsAfter.json.memberQuotaPolicy.annualLimit, 20);
  const cfgLog = await lastAudit(env, 'config_update', 'store');
  assert.ok(cfgLog);
  await rollbackAudit(env, cfgLog.id);
  const cfgRestored = await aiOk(env, 'GET', 'config');
  assert.equal(cfgRestored.config.lowStockThreshold, 5);
  assert.equal(cfgRestored.config.memberMonthlyOrderLimit, 3);
  assert.equal(cfgRestored.config.memberAnnualOrderLimit, 18);
  assert.equal(cfgRestored.config.notifyOnAiHeartbeat, true);

  // 会员年卡价降幅 >25% → AI 调用返回 202 审批，未审批前不生效
  const beforePrice = (await aiOk(env, 'GET', 'config')).config.membershipAnnualPriceCents;
  const newPrice = Math.floor(beforePrice * 0.5);
  const proposed = await aiCall(env, 'POST', 'config', {
    membershipAnnualPriceCents: newPrice,
    reason: '大促半价',
  });
  assert.equal(proposed.status, 202, proposed.text);
  assert.equal(proposed.json.approvalRequired, true);
  assert.equal(proposed.json.action, 'config_update');
  assert.ok(proposed.json.approvalId);
  assert.equal(
    env.STORE_DB.row("SELECT member_price_cents FROM store_products WHERE sku_id='store-pro'").member_price_cents,
    beforePrice,
    '未审批前价格不得变更',
  );
  const approved = await aiOk(env, 'POST', `approvals/${proposed.json.approvalId}/approve`, {}, { admin: true });
  assert.equal(approved.status, 'executed');
  assert.equal(
    env.STORE_DB.row("SELECT member_price_cents FROM store_products WHERE sku_id='store-pro'").member_price_cents,
    newPrice,
  );
  const priceLog = await lastAudit(env, 'config_update', 'store');
  await rollbackAudit(env, priceLog.id);
  assert.equal(
    env.STORE_DB.row("SELECT member_price_cents FROM store_products WHERE sku_id='store-pro'").member_price_cents,
    beforePrice,
  );

  // 小幅涨价无需审批
  const raised = await aiCall(env, 'POST', 'config', {
    membershipAnnualPriceYuan: beforePrice / 100 + 10,
  });
  assert.equal(raised.status, 200, raised.text);
});

await test('/terms/ 条款读取与更新、审计与回滚', async () => {
  const env = setup();
  const got = await aiOk(env, 'GET', 'terms');
  assert.equal(typeof got.terms.termsTitle, 'string');
  assert.ok(got.terms.termsContent.length > 0);

  const bad = await aiCall(env, 'POST', 'terms', { termsTitle: 'x', secretToken: 'y' });
  assert.equal(bad.status, 400);

  const updated = await aiOk(env, 'POST', 'terms', {
    termsTitle: '测试条款标题',
    termsContent: '这是更新后的条款内容，用于 Stage 1 验证。',
    afterSaleNotice: '售后 24 小时内处理',
    contactWechat: 'store-help',
    reason: '更新条款',
  });
  assert.equal(updated.terms.termsTitle, '测试条款标题');
  const pub = await call(env, 'GET', '/api/store/terms');
  assert.equal(pub.status, 200, pub.text);
  assert.equal(pub.json.termsTitle, '测试条款标题');
  assert.equal(pub.json.afterSaleNotice, '售后 24 小时内处理');
  assert.equal(pub.json.contactWechat, 'store-help');

  const log = await lastAudit(env, 'terms_update', 'terms');
  assert.ok(log);
  await rollbackAudit(env, log.id);
  const pubRestored = await call(env, 'GET', '/api/store/terms');
  assert.equal(pubRestored.json.termsTitle, got.terms.termsTitle);
  assert.equal(pubRestored.json.termsContent, got.terms.termsContent);
});

await test('商品安全删除：保护 store-pro、历史订单降级停售、无订单物理删除并可回滚', async () => {
  const env = setup();
  const protectedRes = await aiCall(env, 'POST', 'products/delete', { skuId: 'store-pro' });
  assert.equal(protectedRes.status, 409, protectedRes.text);
  assert.equal(protectedRes.json.code, 'STORE_PRO_PROTECTED');

  // 有历史订单 → 安全降级停售
  await seedProduct(env, 'ordered-sku', { inventoryMode: 'quota', serviceQuota: 5 });
  const order = await createOrder(env, { skuId: 'ordered-sku', quantity: 1, contact: 'o@example.com' });
  assert.equal(order.status, 200, order.text);
  const degraded = await aiOk(env, 'POST', 'products/delete', {
    skuId: 'ordered-sku',
    reason: '下架旧商品',
  });
  assert.equal(degraded.deleted, false);
  assert.equal(degraded.degraded, true);
  assert.equal(degraded.action, 'offline');
  assert.equal(env.STORE_DB.row("SELECT active FROM store_products WHERE sku_id='ordered-sku'").active, 0);
  assert.ok(env.STORE_DB.row("SELECT order_id FROM store_orders WHERE order_id=?", order.json.orderNo), '历史订单必须保留');
  const degradeLog = await lastAudit(env, 'product_delete', 'ordered-sku');
  assert.ok(degradeLog);
  await rollbackAudit(env, degradeLog.id);
  assert.equal(env.STORE_DB.row("SELECT active FROM store_products WHERE sku_id='ordered-sku'").active, 1);

  // 无订单 → 物理删除 + 回滚恢复
  await seedProduct(env, 'clean-sku', { inventoryMode: 'unlimited', fulfillmentKind: 'manual_service' });
  const removed = await aiOk(env, 'POST', 'products/delete', { skuId: 'clean-sku' });
  assert.equal(removed.deleted, true);
  assert.equal(removed.degraded, false);
  assert.equal(env.STORE_DB.row("SELECT sku_id FROM store_products WHERE sku_id='clean-sku'"), null);
  const deleteLog = await lastAudit(env, 'product_delete', 'clean-sku');
  assert.ok(deleteLog);
  await rollbackAudit(env, deleteLog.id);
  const restored = env.STORE_DB.row("SELECT sku_id, inventory_mode FROM store_products WHERE sku_id='clean-sku'");
  assert.equal(restored.sku_id, 'clean-sku');
  assert.equal(restored.inventory_mode, 'unlimited');

  const missing = await aiCall(env, 'POST', 'products/delete', { skuId: 'no-such-sku' });
  assert.equal(missing.status, 404);
});

section('5. 资金安全锁回归与 product_upsert 新字段');

await test('product_upsert/spu_add_sku 接受 inventoryMode/serviceQuota；checkoutMode 变更与深降价仍返回 202 审批', async () => {
  const env = setup();
  const upsert = await aiOk(env, 'POST', 'products/upsert', {
    skuId: 'ai-new-sku',
    name: 'AI 新商品',
    priceCents: 5000,
    memberPriceCents: 4500,
    fulfillmentKind: 'voucher_topup',
    inventoryMode: 'quota',
    serviceQuota: 7,
    reason: '创建新商品',
  });
  assert.equal(upsert.product.inventoryMode, 'quota');
  assert.equal(upsert.product.serviceQuota, 7);
  assert.equal(env.STORE_DB.row("SELECT service_quota FROM store_products WHERE sku_id='ai-new-sku'").service_quota, 7);

  const spuSku = await aiOk(env, 'POST', 'spus/ai-new-sku/skus', {
    skuId: 'ai-new-sku-plus',
    specLabel: '标准版',
    priceCents: 6000,
    memberPriceCents: 5500,
    inventoryMode: 'quota',
    serviceQuota: 3,
    reason: '新增规格',
  });
  assert.equal(spuSku.preview.inventoryMode, 'quota');
  assert.equal(spuSku.preview.serviceQuota, 3);
  const spuRow = env.STORE_DB.row("SELECT inventory_mode, service_quota FROM store_products WHERE sku_id='ai-new-sku-plus'");
  assert.equal(spuRow.inventory_mode, 'quota');
  assert.equal(spuRow.service_quota, 3);

  // 修改 checkoutMode（开关在线收款）→ 202 审批
  const modeChange = await aiCall(env, 'POST', 'products/upsert', {
    skuId: 'ai-new-sku',
    checkoutMode: 'online',
    reason: '开启在线收款',
  });
  assert.equal(modeChange.status, 202, modeChange.text);
  assert.equal(modeChange.json.approvalRequired, true);
  assert.equal(modeChange.json.action, 'change_checkout_mode');
  assert.equal(env.STORE_DB.row("SELECT checkout_mode FROM store_products WHERE sku_id='ai-new-sku'").checkout_mode, 'manual');

  // 常规价降幅 >25% → 202 审批
  const deepDrop = await aiCall(env, 'POST', 'products/upsert', {
    skuId: 'ai-new-sku',
    priceCents: 3000,
    memberPriceCents: 3000,
    reason: '大幅降价',
  });
  assert.equal(deepDrop.status, 202, deepDrop.text);
  assert.equal(deepDrop.json.action, 'deep_price_drop');
  assert.equal(env.STORE_DB.row("SELECT price_cents FROM store_products WHERE sku_id='ai-new-sku'").price_cents, 5000);

  // 原路退款始终只提交审批 → 202
  await seedProduct(env, 'refund-sku', { inventoryMode: 'unlimited', fulfillmentKind: 'manual_service' });
  const refund = await aiCall(env, 'POST', 'orders/refund', {
    orderId: 'ord-not-exist',
    reason: '测试退款锁',
  });
  assert.equal(refund.status, 202, refund.text);
  assert.equal(refund.json.action, 'refund_order');
  assert.equal(refund.json.approvalRequired, true);
});

section('6. 云端店长心跳、超时飞书告警去重与恢复通知');

await test('心跳上报/查询/admin 查询/brief 汇总，超时 Cron 告警一次并写 alerted_at，恢复后清告警并推送恢复通知', async () => {
  const env = setup();
  await flushFeishuNotifications();
  feishuCards.length = 0;
  const actor = 'ai:stage1-heartbeat';
  const reported = await aiOk(env, 'POST', 'heartbeat', {
    status: 'online',
    summary: '巡检正常',
    timeoutMinutes: 90,
  }, { actor });
  assert.equal(reported.heartbeat.actor, actor);
  assert.equal(reported.heartbeat.status, 'online');
  assert.equal(reported.heartbeat.summary, '巡检正常');
  assert.equal(reported.heartbeat.timedOut, false);
  assert.equal(reported.heartbeat.online, true);
  assert.equal(reported.recovered, false);

  const single = await aiOk(env, 'GET', `heartbeat?actor=${encodeURIComponent(actor)}`);
  assert.equal(single.total, 1);
  assert.equal(single.heartbeats[0].actor, actor);
  const list = await aiOk(env, 'GET', 'heartbeat');
  assert.ok(list.total >= 1);
  const adminList = await aiOk(env, 'GET', 'heartbeats', undefined, { admin: true });
  assert.ok(adminList.heartbeats.some((h) => h.actor === actor));
  const brief = await aiOk(env, 'GET', 'brief');
  assert.equal(brief.heartbeats.total, list.total);
  assert.ok(brief.heartbeats.items.some((h) => h.actor === actor));

  // 模拟超时 2 小时
  const oldIso = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  env.STORE_DB.db
    .prepare('UPDATE ai_agent_heartbeats SET last_heartbeat_at=?, alerted_at=NULL, alert_reason=NULL WHERE actor=?')
    .run(oldIso, actor);
  const timedOut = await aiOk(env, 'GET', `heartbeat?actor=${encodeURIComponent(actor)}`);
  assert.equal(timedOut.heartbeats[0].timedOut, true);
  assert.ok(timedOut.heartbeats[0].offlineMinutes >= 119);

  const scheduled1 = await worker.scheduled({}, env, { waitUntil() {} });
  await flushFeishuNotifications();
  assert.equal(scheduled1.heartbeats.alerted.length, 1);
  assert.equal(scheduled1.heartbeats.alerted[0].actor, actor);
  const rowAfterAlert = env.STORE_DB.row(
    'SELECT alerted_at, alert_reason FROM ai_agent_heartbeats WHERE actor=?',
    actor,
  );
  assert.ok(rowAfterAlert.alerted_at, '告警后应写入 alerted_at 防刷');
  assert.ok(rowAfterAlert.alert_reason.startsWith('offline:'));
  assert.equal(feishuCards.length, 1, '应发送 1 条离线告警卡片');
  const offlineCard = JSON.stringify(feishuCards[0]);
  assert.ok(offlineCard.includes('离线告警') || offlineCard.includes('离线'));
  assert.ok(offlineCard.includes(actor));
  const logRow = env.STORE_DB.row(
    "SELECT status FROM store_notify_logs WHERE event_type='ai_heartbeat_offline' AND sku_id=?",
    actor,
  );
  assert.equal(logRow.status, 'sent');

  // 再次 Cron：冷却期内不重复告警、不重复发卡
  const scheduled2 = await worker.scheduled({}, env, { waitUntil() {} });
  await flushFeishuNotifications();
  assert.equal(scheduled2.heartbeats.alerted.length, 0);
  assert.ok(scheduled2.heartbeats.skipped.some((s) => s.actor === actor && s.reason === 'cooldown'));
  assert.equal(feishuCards.length, 1, '防刷：冷却期内不得重复发送');

  // 恢复心跳：清除告警状态并发送恢复通知
  const recovered = await aiOk(env, 'POST', 'heartbeat', {
    status: 'online',
    summary: '已恢复巡检',
  }, { actor });
  await flushFeishuNotifications();
  assert.equal(recovered.recovered, true);
  const rowAfterRecover = env.STORE_DB.row(
    'SELECT alerted_at, alert_reason, last_heartbeat_at FROM ai_agent_heartbeats WHERE actor=?',
    actor,
  );
  assert.equal(rowAfterRecover.alerted_at, null);
  assert.equal(rowAfterRecover.alert_reason, null);
  assert.ok(rowAfterRecover.last_heartbeat_at > oldIso);
  assert.equal(feishuCards.length, 2, '应发送 1 条恢复上线卡片');
  const recoveredCard = JSON.stringify(feishuCards[1]);
  assert.ok(recoveredCard.includes('恢复上线'));
  assert.ok(recoveredCard.includes(actor));
  const recLog = env.STORE_DB.row(
    "SELECT status FROM store_notify_logs WHERE event_type='ai_heartbeat_recovered' AND sku_id=?",
    actor,
  );
  assert.equal(recLog.status, 'sent');

  // 恢复后再次 Cron 不再告警
  const scheduled3 = await worker.scheduled({}, env, { waitUntil() {} });
  await flushFeishuNotifications();
  assert.equal(scheduled3.heartbeats.alerted.length, 0);
  assert.equal(feishuCards.length, 2);
});

await test('心跳参数校验与 0011 未迁移时优雅降级', async () => {
  const env = setup();
  const badStatus = await aiCall(env, 'POST', 'heartbeat', { status: 'weird' });
  assert.equal(badStatus.status, 400);
  const badTimeout = await aiCall(env, 'POST', 'heartbeat', { timeoutMinutes: 0 });
  assert.equal(badTimeout.status, 400);
  const badMeta = await aiCall(env, 'POST', 'heartbeat', { meta: 'oops' });
  assert.equal(badMeta.status, 400);

  // 0011 缺失（仅 0001–0010）：心跳接口 503，brief 仍可返回 heartbeats 空汇总
  const envNoHb = makeEnv({ AI_OPS_TOKEN: AI_TOKEN, STORE_DB: new SqliteD1(PRE_0011_SQL) });
  const noHb = await aiCall(envNoHb, 'POST', 'heartbeat', { status: 'online' });
  assert.equal(noHb.status, 503, noHb.text);
  assert.equal(noHb.json.code, 'STORE_SCHEMA_NOT_READY');
  const brief = await aiCall(envNoHb, 'GET', 'brief');
  assert.equal(brief.status, 200, brief.text);
  assert.equal(brief.json.heartbeats.total, 0);
});

section('7. 硬锁专项：会员锁死、模式切换审批、主动提案白名单与飞书回执');

function lastFeishuCard() {
  return JSON.stringify(feishuCards[feishuCards.length - 1] ?? {});
}

await test('会员权益类商品（store-pro / membership_annual）强制 unlimited，AI 改写一律 400', async () => {
  const env = setup();
  await aiOk(env, 'GET', 'config');
  assert.equal(
    env.STORE_DB.row("SELECT inventory_mode FROM store_products WHERE sku_id='store-pro'").inventory_mode,
    'unlimited',
  );
  for (const payload of [
    { skuId: 'store-pro', inventoryMode: 'quota', setQuota: 10 },
    { skuId: 'store-pro', inventoryMode: 'card_pool' },
    { skuId: 'store-pro', delta: '+10' },
    { skuId: 'store-pro', inventoryMode: 'quota', dryRun: true },
    { skuId: 'store-pro', inventoryMode: 'card_pool', reason: '误操作' },
  ]) {
    const res = await aiCall(env, 'POST', 'inventory/adjust', payload);
    assert.equal(res.status, 400, `${JSON.stringify(payload)}: ${res.text}`);
    assert.equal(res.json.code, 'MEMBERSHIP_MUST_BE_UNLIMITED');
    assert.ok(String(res.json.error).includes('会员权益类商品必须保持 unlimited 自动开通模式'));
  }
  assert.equal(
    env.STORE_DB.row("SELECT inventory_mode, service_quota FROM store_products WHERE sku_id='store-pro'").inventory_mode,
    'unlimited',
  );

  const upsert = await aiCall(env, 'POST', 'products/upsert', {
    skuId: 'store-pro',
    inventoryMode: 'quota',
    serviceQuota: 10,
  });
  assert.equal(upsert.status, 400, upsert.text);
  assert.equal(upsert.json.code, 'MEMBERSHIP_MUST_BE_UNLIMITED');

  const upsertCardPool = await aiCall(env, 'POST', 'products/upsert', {
    skuId: 'store-pro',
    inventoryMode: 'card_pool',
  });
  assert.equal(upsertCardPool.status, 400, upsertCardPool.text);
  assert.equal(upsertCardPool.json.code, 'MEMBERSHIP_MUST_BE_UNLIMITED');

  // 新建 membership_annual 商品也禁止非 unlimited
  const newMember = await aiCall(env, 'POST', 'products/upsert', {
    skuId: 'member-new',
    name: '新会员',
    priceCents: 9900,
    memberPriceCents: 9900,
    fulfillmentKind: 'membership_annual',
    inventoryMode: 'quota',
    serviceQuota: 10,
  });
  assert.equal(newMember.status, 400, newMember.text);
  assert.equal(newMember.json.code, 'MEMBERSHIP_MUST_BE_UNLIMITED');
  assert.equal(env.STORE_DB.row("SELECT sku_id FROM store_products WHERE sku_id='member-new'"), null);

  // SPU 新增规格同样拦截
  await seedProduct(env, 'bundle-parent', { inventoryMode: 'unlimited', fulfillmentKind: 'manual_service' });
  const spuMember = await aiCall(env, 'POST', 'spus/bundle-parent/skus', {
    skuId: 'member-sub',
    specLabel: '会员版',
    priceCents: 9900,
    memberPriceCents: 9900,
    fulfillmentKind: 'membership_annual',
    inventoryMode: 'quota',
    serviceQuota: 5,
  });
  assert.equal(spuMember.status, 400, spuMember.text);
  assert.equal(spuMember.json.code, 'MEMBERSHIP_MUST_BE_UNLIMITED');
  assert.equal(env.STORE_DB.row("SELECT sku_id FROM store_products WHERE sku_id='member-sub'"), null);

  // 管理员直连 /api/admin/products/upsert 不受 AI 锁限制（仍保留卡密/名额校验）
  const adminMember = await adminCall(env, '/api/admin/products/upsert', {
    skuId: 'member-admin',
    name: '管理端会员',
    priceCents: 9900,
    memberPriceCents: 9900,
    fulfillmentKind: 'membership_annual',
    inventoryMode: 'unlimited',
    serviceQuota: 0,
  });
  assert.equal(adminMember.status, 200, adminMember.text);
});

await test('products/upsert 切换库存模式：dryRun 标记审批、正式 202 不落库、审批通过后生效并可回滚', async () => {
  const env = setup();
  await seedProduct(env, 'us-apple-gift', {
    category: 'gift',
    inventoryMode: 'card_pool',
  });
  const modeOf = () =>
    env.STORE_DB.row("SELECT inventory_mode, service_quota FROM store_products WHERE sku_id='us-apple-gift'");

  const preview = await aiOk(env, 'POST', 'products/upsert', {
    skuId: 'us-apple-gift',
    inventoryMode: 'quota',
    serviceQuota: 10,
    dryRun: true,
    reason: '误把卡密改名额',
  });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.approvalRequired, true);
  assert.equal(preview.action, 'change_inventory_mode');
  assert.ok(String(preview.summary).includes('card_pool → quota'));
  assert.equal(preview.approvalId, undefined);
  assert.equal(modeOf().inventory_mode, 'card_pool');

  const proposed = await aiCall(env, 'POST', 'products/upsert', {
    skuId: 'us-apple-gift',
    inventoryMode: 'quota',
    serviceQuota: 10,
    reason: '误把卡密改名额',
  });
  assert.equal(proposed.status, 202, proposed.text);
  assert.equal(proposed.json.approvalRequired, true);
  assert.equal(proposed.json.action, 'change_inventory_mode');
  assert.equal(proposed.json.status, 'pending');
  assert.ok(proposed.json.approvalId);
  assert.equal(modeOf().inventory_mode, 'card_pool', '未审批前线上商品模式不得变化');
  assert.equal(modeOf().service_quota, 0);

  const approvals = await aiOk(env, 'GET', 'approvals', undefined, { admin: true });
  assert.ok(
    approvals.approvals.some(
      (a) => a.id === proposed.json.approvalId && a.action === 'change_inventory_mode' && a.status === 'pending',
    ),
  );

  const approved = await aiOk(env, 'POST', `approvals/${proposed.json.approvalId}/approve`, {}, { admin: true });
  assert.equal(approved.status, 'executed');
  assert.equal(modeOf().inventory_mode, 'quota');
  assert.equal(modeOf().service_quota, 10);
  const log = await lastAudit(env, 'product_upsert', 'us-apple-gift');
  assert.ok(log, '审批执行应写入 product_upsert 审计日志');
  await rollbackAudit(env, log.id);
  assert.equal(modeOf().inventory_mode, 'card_pool');
  assert.equal(modeOf().service_quota, 0);
});

await test('POST /api/ai/approvals 主动提案白名单接受 change_inventory_mode 并可审批执行', async () => {
  const env = setup();
  await seedProduct(env, 'hk-apple-gift', {
    category: 'gift',
    inventoryMode: 'card_pool',
  });
  const proposed = await aiCall(env, 'POST', 'approvals', {
    action: 'change_inventory_mode',
    targetId: 'hk-apple-gift',
    reason: '主动申请切换',
    payload: { items: [{ skuId: 'hk-apple-gift', inventoryMode: 'quota', setQuota: 8 }] },
  });
  assert.equal(proposed.status, 202, proposed.text);
  assert.equal(proposed.json.action, 'change_inventory_mode');
  assert.equal(proposed.json.status, 'pending');
  assert.ok(proposed.json.approvalId);
  assert.equal(
    env.STORE_DB.row("SELECT inventory_mode FROM store_products WHERE sku_id='hk-apple-gift'").inventory_mode,
    'card_pool',
  );
  const approved = await aiOk(env, 'POST', `approvals/${proposed.json.approvalId}/approve`, {}, { admin: true });
  assert.equal(approved.status, 'executed');
  assert.equal(
    env.STORE_DB.row("SELECT inventory_mode, service_quota FROM store_products WHERE sku_id='hk-apple-gift'").inventory_mode,
    'quota',
  );
  assert.equal(
    env.STORE_DB.row("SELECT service_quota FROM store_products WHERE sku_id='hk-apple-gift'").service_quota,
    8,
  );
});

await test('飞书回执：正式写操作推送变更回执，202 提案推送待审批提醒；dryRun/幂等重放/管理员审批执行不重复推送', async () => {
  const env = setup();
  await flushFeishuNotifications();
  feishuCards.length = 0;
  await seedProduct(env, 'quota-direct', { inventoryMode: 'quota', serviceQuota: 5 });
  await seedProduct(env, 'us-apple-gift', {
    category: 'gift',
    inventoryMode: 'card_pool',
  });
  await flushFeishuNotifications();
  feishuCards.length = 0;

  // dryRun 不推送
  await aiOk(env, 'POST', 'inventory/adjust', { skuId: 'quota-direct', delta: '+1', dryRun: true });
  await flushFeishuNotifications();
  assert.equal(feishuCards.length, 0, 'dryRun 不得推送飞书');

  // 正式库存调整 → 变更回执
  await aiOk(env, 'POST', 'inventory/adjust', { skuId: 'quota-direct', delta: '+10', reason: '老板要求加 10' });
  await flushFeishuNotifications();
  assert.equal(feishuCards.length, 1);
  let card = lastFeishuCard();
  assert.ok(card.includes('AI 写操作回执'));
  assert.ok(card.includes('调整库存/名额'));
  assert.ok(card.includes('ai:stage1-manager'));
  assert.ok(card.includes('quota-direct'));
  assert.ok(card.includes('quota(5) → quota(15)'));
  assert.ok(card.includes('AI 运营'));
  assert.ok(card.includes('一键回滚'));

  // 幂等重放不重复推送
  const key = 'receipt-idem-1';
  await aiOk(env, 'POST', 'inventory/adjust', {
    skuId: 'quota-direct',
    delta: '+2',
    idempotencyKey: key,
  });
  await flushFeishuNotifications();
  assert.equal(feishuCards.length, 2);
  const replay = await aiOk(env, 'POST', 'inventory/adjust', {
    skuId: 'quota-direct',
    delta: '+2',
    idempotencyKey: key,
  });
  assert.equal(replay.idempotent, true);
  await flushFeishuNotifications();
  assert.equal(feishuCards.length, 2, '幂等重放不得重复推送飞书');

  // 模式切换 202 → 待审批提醒（不是写回执）
  const proposed = await aiCall(env, 'POST', 'inventory/adjust', {
    skuId: 'us-apple-gift',
    inventoryMode: 'quota',
    setQuota: 10,
    reason: '切换模式',
  });
  assert.equal(proposed.status, 202, proposed.text);
  await flushFeishuNotifications();
  assert.equal(feishuCards.length, 3);
  card = lastFeishuCard();
  assert.ok(card.includes('待老板审批提醒'));
  assert.ok(card.includes(proposed.json.approvalId));
  assert.ok(card.includes('ai:stage1-manager'));
  assert.ok(card.includes('切换库存/发货模式'));
  assert.ok(card.includes('card_pool → quota'));
  assert.ok(!card.includes('AI 写操作回执'));
  assert.ok(card.includes('审批台'));

  // 老板审批执行不推送 AI 写回执
  await aiOk(env, 'POST', `approvals/${proposed.json.approvalId}/approve`, {}, { admin: true });
  await flushFeishuNotifications();
  assert.equal(feishuCards.length, 3, '管理员审批执行不应再推 AI 写回执');

  // 商品 upsert / SPU 规格 / 删除 / 调价 / 配置 / 条款 / 优惠券 均推送写回执
  const before = feishuCards.length;
  await aiOk(env, 'POST', 'products/upsert', {
    skuId: 'receipt-sku',
    name: '回执测试商品',
    priceCents: 5000,
    memberPriceCents: 4500,
    fulfillmentKind: 'voucher_topup',
    inventoryMode: 'unlimited',
  });
  await flushFeishuNotifications();
  assert.equal(feishuCards.length, before + 1);
  assert.ok(lastFeishuCard().includes('更新/新建商品'));

  await aiOk(env, 'POST', 'spus/receipt-sku/skus', {
    skuId: 'receipt-sku-plus',
    specLabel: '高配',
    priceCents: 6000,
    memberPriceCents: 5500,
    inventoryMode: 'unlimited',
  });
  await flushFeishuNotifications();
  assert.ok(lastFeishuCard().includes('新增 SPU 规格'));
  assert.ok(lastFeishuCard().includes('receipt-sku-plus'));

  await aiOk(env, 'POST', 'reprice', {
    skuId: 'receipt-sku',
    priceCents: 5200,
    memberPriceCents: 4700,
  });
  await flushFeishuNotifications();
  assert.ok(lastFeishuCard().includes('调价'));

  await aiOk(env, 'POST', 'config', { lowStockThreshold: 9, reason: '回执配置' });
  await flushFeishuNotifications();
  assert.ok(lastFeishuCard().includes('更新商店配置'));

  await aiOk(env, 'POST', 'terms', { termsTitle: '回执条款标题', reason: '回执条款' });
  await flushFeishuNotifications();
  assert.ok(lastFeishuCard().includes('更新条款'));

  await aiOk(env, 'POST', 'coupons/upsert', {
    code: 'RECEIPT10',
    title: '回执券',
    discountType: 'fixed_cents',
    discountValue: 500,
    minAmountCents: 1000,
    maxUses: 10,
  });
  await flushFeishuNotifications();
  assert.ok(lastFeishuCard().includes('新增/更新优惠券'));
  assert.ok(lastFeishuCard().includes('RECEIPT10'));

  await aiOk(env, 'POST', 'coupons/delete', { code: 'RECEIPT10' });
  await flushFeishuNotifications();
  assert.ok(lastFeishuCard().includes('删除优惠券'));

  await aiOk(env, 'POST', 'products/delete', { skuId: 'receipt-sku-plus' });
  await flushFeishuNotifications();
  assert.ok(lastFeishuCard().includes('删除商品'));

  // 深降价/退款/收款模式等其它 202 提案也推送待审批提醒
  const drop = await aiCall(env, 'POST', 'products/upsert', {
    skuId: 'receipt-sku',
    priceCents: 1000,
    memberPriceCents: 1000,
    reason: '大降价',
  });
  assert.equal(drop.status, 202, drop.text);
  await flushFeishuNotifications();
  assert.ok(lastFeishuCard().includes('待老板审批提醒'));
  assert.ok(lastFeishuCard().includes(drop.json.approvalId));
});

/* ------------------------------- 汇总退出 ------------------------------- */

console.log(`\n结果：${passed} 通过，${failed} 失败`);
if (failed > 0) {
  for (const { name, error } of failures) {
    console.error(`\n[FAILED] ${name}\n${error && error.stack ? error.stack : error}`);
  }
  process.exitCode = 1;
}
