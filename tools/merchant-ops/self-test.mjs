#!/usr/bin/env node
/**
 * tools/merchant-ops 模拟端到端自测
 * 运行：node tools/merchant-ops/self-test.mjs
 * 说明：仅在 127.0.0.1 启动本地假服务端，不连接真实支付、上游或任何外网。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { startMockStoreServer } from './lib/mock-server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const CLI = path.join(__dirname, 'cli.mjs');
const SAMPLE_QUOTE = path.join(REPO_ROOT, 'tools', 'supplier-monitor', 'samples', 'upstream-sample.csv');

let passed = 0;
let failed = 0;
const failures = [];

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    failed += 1;
    failures.push({ name, error });
    console.error(`  FAIL  ${name}\n        ${error.message}`);
    if (process.env.DEBUG_SELF_TEST) console.error(error.stack);
  }
}

function runCli(args, env) {
  const baseEnv = { ...process.env };
  for (const key of ['PUBLIC_PAYMENT_API_BASE', 'PUBLIC_STORE_API_BASE', 'STORE_ADMIN_TOKEN', 'ALIPAY_ADMIN_TOKEN', 'STORE_OPS_STATE']) {
    delete baseEnv[key];
  }
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: REPO_ROOT,
      env: { ...baseEnv, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 30000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ status: timedOut ? -1 : code, stdout, stderr: timedOut ? stderr + '\n[超时]' : stderr });
    });
  });
}

function failTail(res) {
  return `exit=${res.status}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`;
}

async function run() {
  const mock = await startMockStoreServer({ adminToken: 'test-admin-token', pageSize: 2 });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'merchant-ops-selftest-'));
  const statePath = path.join(tmpDir, 'state.json');
  const baseEnv = {
    PUBLIC_STORE_API_BASE: mock.baseUrl,
    STORE_ADMIN_TOKEN: 'test-admin-token',
    STORE_OPS_STATE: statePath,
    STORE_OPS_OPERATOR: 'tester',
  };

  const cli = (args, envOverrides = {}) => runCli(args, { ...baseEnv, ...envOverrides });
  const fulfillCalls = () => mock.requestLog.filter((r) => r.path === '/api/admin/fulfill');
  const readState = () => JSON.parse(fs.readFileSync(statePath, 'utf8'));

  let orderA;
  let orderB;
  let orderC;
  let purchaseId;
  let receipt1;
  let receipt2;
  let receipt3;

  try {
    /* ------------------------------ 1. 模拟建单 ------------------------------ */
    await check('模拟端到端环境：/api/store/manual 建单并幂等返回 {orderId,queryToken,amount,status}', async () => {
      const r1 = await fetch(`${mock.baseUrl}/api/store/manual`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skuId: 'chatgpt-plus', quantity: 2, requestId: 'cust-req-1' }),
      });
      assert.equal(r1.status, 200);
      const b1 = await r1.json();
      assert.ok(b1.orderId);
      assert.ok(b1.queryToken);
      assert.equal(typeof b1.amount, 'number', '金额字段必须是元数字');
      assert.equal(b1.amount, 278);
      assert.equal(b1.status, 'PENDING');
      assert.deepEqual(Object.keys(b1).sort(), ['amount', 'orderId', 'queryToken', 'status']);

      const r2 = await fetch(`${mock.baseUrl}/api/store/manual`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skuId: 'chatgpt-plus', quantity: 2, requestId: 'cust-req-1' }),
      });
      const b2 = await r2.json();
      assert.equal(b2.orderId, b1.orderId, '相同 requestId 必须幂等');

      const bB = mock.createManualOrder({ skuId: 'cursor-pro', quantity: 1, requestId: 'cust-req-2' });
      const bC = mock.createManualOrder({ skuId: 'claude-pro', quantity: 1, requestId: 'cust-req-3' });
      orderA = { ...b1, skuId: 'chatgpt-plus', quantity: 2 };
      orderB = { ...bB, skuId: 'cursor-pro', quantity: 1 };
      orderC = { ...bC, skuId: 'claude-pro', quantity: 1 };

      // 错误响应：非 2xx 且带 error；未知 SKU
      const bad = await fetch(`${mock.baseUrl}/api/store/manual`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skuId: 'no-such-sku', quantity: 1, requestId: 'cust-req-x' }),
      });
      assert.equal(bad.status, 400);
      const badBody = await bad.json();
      assert.ok(badBody.error);
    });

    /* ------------------------------ 2. 环境隔离 ------------------------------ */
    await check('环境隔离：未设置 PUBLIC_STORE_API_BASE 时拒绝，且绝不读取主站 PUBLIC_PAYMENT_API_BASE', async () => {
      const before = mock.requestLog.length;
      const res = await runCli(['orders', 'list', '--state', statePath], {
        PUBLIC_PAYMENT_API_BASE: mock.baseUrl,
        STORE_ADMIN_TOKEN: 'test-admin-token',
      });
      assert.equal(res.status, 1, failTail(res));
      assert.ok(res.stdout.includes('PUBLIC_STORE_API_BASE') || res.stderr.includes('PUBLIC_STORE_API_BASE'));
      assert.ok(res.stderr.includes('PUBLIC_PAYMENT_API_BASE'));
      assert.equal(mock.requestLog.length, before, '不应向主站/任何接口发出请求');
      assert.equal(fs.existsSync(statePath), false, '只读失败也不应创建状态文件');
      assert.equal(mock.requestLog.some((r) => r.path.startsWith('/api/admin/') && r.status === 0), false);
    });

    /* ------------------------------ 3. 订单只读 ------------------------------ */
    await check('orders list 只读检索：分页游标、--all、--json，且不写状态文件', async () => {
      const page1 = await cli(['orders', 'list', '--state', statePath]);
      assert.equal(page1.status, 0, failTail(page1));
      assert.ok(page1.stdout.includes(orderA.orderId));
      assert.ok(page1.stdout.includes(orderB.orderId));
      assert.ok(!page1.stdout.includes(orderC.orderId), '第一页仅 2 条（模拟服务端 pageSize=2）');
      assert.ok(page1.stdout.includes('--cursor'));

      const cursor = page1.stdout.match(/--cursor (\S+)/)?.[1];
      assert.ok(cursor, '应输出 nextCursor');
      const page2 = await cli(['orders', 'list', '--state', statePath, '--cursor', cursor]);
      assert.equal(page2.status, 0, failTail(page2));
      assert.ok(page2.stdout.includes(orderC.orderId));

      const all = await cli(['orders', 'list', '--state', statePath, '--all', '--json']);
      assert.equal(all.status, 0, failTail(all));
      const parsed = JSON.parse(all.stdout);
      assert.equal(parsed.orders.length, 3);
      assert.equal(parsed.nextCursor, null);
      assert.equal(fs.existsSync(statePath), false, '只读命令不得创建状态文件');
    });

    await check('orders get 只读查看订单详情，不写状态文件', async () => {
      const res = await cli(['orders', 'get', orderA.orderId, '--state', statePath]);
      assert.equal(res.status, 0, failTail(res));
      assert.ok(res.stdout.includes(orderA.orderId));
      assert.ok(res.stdout.includes('¥278'));
      assert.ok(res.stdout.includes('PENDING'));
      assert.ok(res.stdout.includes('本地记录：暂无'));
      assert.equal(fs.existsSync(statePath), false);
    });

    await check('store lookup 只读查验：正确凭证成功、错误凭证 403 且不保存 queryToken', async () => {
      const ok = await cli(['store', 'lookup', orderA.orderId, '--query-token', orderA.queryToken, '--state', statePath]);
      assert.equal(ok.status, 0, failTail(ok));
      assert.ok(ok.stdout.includes('PENDING'));
      assert.ok(ok.stdout.includes('¥278'));
      assert.equal(fs.existsSync(statePath), false);

      const bad = await cli(['store', 'lookup', orderA.orderId, '--query-token', 'wrong-token', '--state', statePath]);
      assert.equal(bad.status, 1, failTail(bad));
      assert.ok(bad.stderr.includes('403'));
      assert.ok(bad.stderr.includes('INVALID_QUERY_TOKEN'));
    });

    /* ------------------------------ 4. 到账核对 ------------------------------ */
    await check('未核款禁止分派：order start 在无到账核对记录时拒绝（预览/确认均拒绝）', async () => {
      const callsBefore = fulfillCalls().length;
      const preview = await cli(['order', 'start', orderA.orderId, '--assignee', '小代', '--state', statePath]);
      assert.equal(preview.status, 1, failTail(preview));
      assert.ok(preview.stderr.includes('未完成人工到账核对登记'));
      const forced = await cli(['order', 'start', orderA.orderId, '--assignee', '小代', '--confirm', '--state', statePath]);
      assert.equal(forced.status, 1, failTail(forced));
      assert.ok(forced.stderr.includes('未完成人工到账核对登记'));
      assert.equal(fulfillCalls().length, callsBefore, '不得调用任何履约写接口');
      assert.equal(fs.existsSync(statePath), false);
    });

    await check('confirm-paid 默认只读：无 --confirm 仅预览，不写状态、不调用 /api/admin/fulfill', async () => {
      const callsBefore = fulfillCalls().length;
      const res = await cli([
        'order',
        'confirm-paid',
        orderA.orderId,
        '--received-amount',
        '278',
        '--method',
        'alipay',
        '--reference',
        'TX-2026-0001',
        '--note',
        '支付宝账单核对一致',
        '--state',
        statePath,
      ]);
      assert.equal(res.status, 2, failTail(res));
      assert.ok(res.stdout.includes('预览'));
      assert.ok(res.stdout.includes('confirm_paid'));
      assert.ok(res.stdout.includes('--confirm'));
      assert.equal(fs.existsSync(statePath), false, '预览不得写状态文件');
      assert.equal(fulfillCalls().length, callsBefore, '预览不得调用写接口');
      assert.equal(mock.orders.get(orderA.orderId).status, 'PENDING');
    });

    await check('confirm-paid 金额不符：拒绝登记并保留订单未支付状态', async () => {
      const callsBefore = fulfillCalls().length;
      const res = await cli([
        'order',
        'confirm-paid',
        orderA.orderId,
        '--received-amount',
        '277',
        '--method',
        'alipay',
        '--reference',
        'TX-BAD',
        '--confirm',
        '--state',
        statePath,
      ]);
      assert.equal(res.status, 1, failTail(res));
      assert.ok(res.stderr.includes('到账金额不一致'));
      assert.equal(fulfillCalls().length, callsBefore);
      assert.equal(mock.orders.get(orderA.orderId).status, 'PENDING');
      assert.equal(fs.existsSync(statePath), false);
    });

    await check('confirm-paid 核对到账后登记成功：保留人工核对字段且重复执行幂等', async () => {
      const res = await cli([
        'order',
        'confirm-paid',
        orderA.orderId,
        '--received-amount',
        '278',
        '--method',
        'alipay',
        '--reference',
        'TX-2026-0001',
        '--note',
        '支付宝账单核对一致',
        '--confirm',
        '--state',
        statePath,
      ]);
      assert.equal(res.status, 0, failTail(res));
      assert.ok(res.stdout.includes('已登记到账'));
      assert.equal(fs.existsSync(statePath), true);
      const state = readState();
      const rec = state.orders[orderA.orderId];
      assert.equal(rec.paymentCheck.verified, true);
      assert.equal(rec.paymentCheck.receivedAmount, 278);
      assert.equal(rec.paymentCheck.method, 'alipay');
      assert.equal(rec.paymentCheck.reference, 'TX-2026-0001');
      assert.equal(rec.fulfillment.status, 'confirmed_paid');
      assert.equal(rec.requests.confirm_paid.status, 'succeeded');
      assert.equal(mock.orders.get(orderA.orderId).status, 'PAID');
      assert.equal(mock.orders.get(orderA.orderId).fulfillmentStatus, 'CONFIRMED_PAID');
      const firstCall = fulfillCalls().find((r) => r.body?.action === 'confirm_paid');
      assert.ok(firstCall);
      assert.ok(firstCall.body.requestId);
      assert.ok(firstCall.body.note.includes('TX-2026-0001'));
      assert.ok(firstCall.body.note.includes('278'));
      assert.equal(firstCall.body.receivedAmount, 278, 'confirm_paid 须发送结构化实收金额');
      assert.equal(firstCall.body.channel, 'alipay', 'confirm_paid 须发送结构化收款渠道');
      assert.equal(firstCall.body.reference, 'TX-2026-0001', 'confirm_paid 须发送结构化流水号');
      assert.equal(mock.orders.get(orderA.orderId).paidAmount, 278);
      assert.equal(mock.orders.get(orderA.orderId).tradeNo, 'TX-2026-0001');
      assert.equal(mock.orders.get(orderA.orderId).paidChannel, 'alipay');
      assert.equal(mock.orders.get(orderA.orderId).paidReference, 'TX-2026-0001');
      const countBefore = fulfillCalls().length;

      const again = await cli([
        'order',
        'confirm-paid',
        orderA.orderId,
        '--received-amount',
        '278',
        '--method',
        'alipay',
        '--reference',
        'TX-2026-0001',
        '--confirm',
        '--state',
        statePath,
      ]);
      assert.equal(again.status, 0, failTail(again));
      assert.ok(again.stdout.includes('无需重复'));
      assert.equal(fulfillCalls().length, countBefore, '重复确认不应再次调用写接口');

      const rawState = fs.readFileSync(statePath, 'utf8');
      assert.ok(!rawState.includes('test-admin-token'), '状态文件不得保存管理员令牌');
      assert.ok(!rawState.includes(orderA.queryToken), '状态文件不得保存客户 queryToken');
    });

    await check('模拟服务端契约同步：询价礼卡/年卡份数/expectedAmount/核款凭据/补卡流程与售后不撤权', async () => {
      const post = async (path, body, admin = false) => {
        const res = await fetch(`${mock.baseUrl}${path}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(admin ? { Authorization: 'Bearer test-admin-token' } : {}),
          },
          body: JSON.stringify(body),
        });
        return { status: res.status, json: await res.json() };
      };
      const codeOf = (res) => res.json?.error?.code;

      const quote = await post('/api/store/manual', { skuId: 'us-apple-gift', quantity: 1, requestId: 'mock-quote-1' });
      assert.equal(quote.status, 400);
      assert.equal(codeOf(quote), 'SKU_QUOTE_ONLY');
      const hkQuote = await post('/api/store/manual', { skuId: 'hk-apple-gift', quantity: 1, requestId: 'mock-quote-2' });
      assert.equal(hkQuote.status, 400);
      assert.equal(codeOf(hkQuote), 'SKU_QUOTE_ONLY');
      const annualTwo = await post('/api/store/manual', { skuId: 'store-pro', quantity: 2, requestId: 'mock-annual-2' });
      assert.equal(annualTwo.status, 400);
      assert.equal(codeOf(annualTwo), 'INVALID_QUANTITY');

      const orderCountBefore = mock.orders.size;
      const badExpected = await post('/api/store/manual', {
        skuId: 'chatgpt-plus',
        quantity: 1,
        expectedAmount: 140,
        requestId: 'mock-exp-bad',
      });
      assert.equal(badExpected.status, 409);
      assert.equal(codeOf(badExpected), 'EXPECTED_AMOUNT_MISMATCH');
      const invalidExpected = await post('/api/store/manual', {
        skuId: 'chatgpt-plus',
        quantity: 1,
        expectedAmount: 'abc',
        requestId: 'mock-exp-invalid',
      });
      assert.equal(invalidExpected.status, 400);
      assert.equal(codeOf(invalidExpected), 'INVALID_EXPECTED_AMOUNT');
      assert.equal(mock.orders.size, orderCountBefore, '金额不符/非法不得落单');

      const created = await post('/api/store/manual', {
        skuId: 'chatgpt-plus',
        quantity: 1,
        expectedAmount: 139,
        requestId: 'mock-exp-ok',
      });
      assert.equal(created.status, 200);
      assert.equal(created.json.amount, 139);
      const orderD = created.json;
      assert.equal(mock.orders.size, orderCountBefore + 1);

      const fulfill = (payload) => post('/api/admin/fulfill', payload, true);
      const base = {
        orderId: orderD.orderId,
        action: 'confirm_paid',
        note: '模拟人工核款',
        receivedAmount: 139,
        channel: 'wechat',
        reference: 'MOCK-FLOW-001',
      };
      const noNote = await fulfill({ ...base, note: '   ', requestId: 'mock-c-note' });
      assert.equal(noNote.status, 400);
      assert.equal(codeOf(noNote), 'MISSING_PAYMENT_NOTE');
      const badAmount = await fulfill({ ...base, receivedAmount: 138, requestId: 'mock-c-amount' });
      assert.equal(badAmount.status, 409);
      assert.equal(codeOf(badAmount), 'RECEIVED_AMOUNT_MISMATCH');
      const noChannel = await fulfill({ ...base, channel: '', requestId: 'mock-c-channel' });
      assert.equal(noChannel.status, 400);
      assert.equal(codeOf(noChannel), 'MISSING_PAYMENT_CHANNEL');
      const noRef = await fulfill({ ...base, reference: '', requestId: 'mock-c-ref' });
      assert.equal(noRef.status, 400);
      assert.equal(codeOf(noRef), 'MISSING_PAYMENT_REFERENCE');
      const dupRef = await fulfill({ ...base, reference: 'TX-2026-0001', requestId: 'mock-c-dup' });
      assert.equal(dupRef.status, 409);
      assert.equal(codeOf(dupRef), 'PAYMENT_REFERENCE_DUPLICATE');
      assert.equal(mock.orders.get(orderD.orderId).status, 'PENDING');

      const earlyComplete = await fulfill({
        orderId: orderD.orderId,
        action: 'complete',
        note: '未分派直接完工',
        requestId: 'mock-complete-early',
      });
      assert.equal(earlyComplete.status, 409);
      assert.equal(codeOf(earlyComplete), 'NOT_STARTED');

      const confirmed = await fulfill({ ...base, requestId: 'mock-c-ok' });
      assert.equal(confirmed.status, 200);
      assert.equal(confirmed.json.paidAmount, 139);
      assert.equal(confirmed.json.tradeNo, 'MOCK-FLOW-001');
      assert.equal(confirmed.json.paymentChannel, 'wechat');
      assert.equal(mock.orders.get(orderD.orderId).status, 'PAID');

      // 同 requestId 重放：即使载荷不完整也返回原回执
      const replay = await fulfill({
        orderId: orderD.orderId,
        action: 'confirm_paid',
        note: '重复点击',
        requestId: 'mock-c-ok',
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.json.tradeNo, 'MOCK-FLOW-001');

      const started = await fulfill({
        orderId: orderD.orderId,
        action: 'start',
        note: '开始代充',
        requestId: 'mock-start-1',
      });
      assert.equal(started.status, 200);
      assert.equal(started.json.fulfillmentStatus, 'IN_PROGRESS');
      const completed = await fulfill({
        orderId: orderD.orderId,
        action: 'complete',
        note: '代充完成',
        requestId: 'mock-complete-1',
      });
      assert.equal(completed.status, 200);
      assert.equal(completed.json.fulfillmentStatus, 'COMPLETED');
      const completeAgain = await fulfill({
        orderId: orderD.orderId,
        action: 'complete',
        note: '重复完工',
        requestId: 'mock-complete-2',
      });
      assert.equal(completeAgain.status, 409);
      const afterSale = await fulfill({
        orderId: orderD.orderId,
        action: 'after_sale',
        note: '登记售后咨询',
        requestId: 'mock-after-1',
      });
      assert.equal(afterSale.status, 200);
      assert.equal(afterSale.json.fulfillmentStatus, 'AFTER_SALE');
      // 售后登记不撤权：模拟服务端会员仍有效（以服务端为准）
      const member = await post('/api/store/member', { orderId: orderD.orderId, queryToken: orderD.queryToken });
      assert.equal(member.status, 200);
      assert.equal(member.json.active, true);
      // 清理本次临时订单，避免影响后续列表筛选/分页用例的既有订单集合
      mock.orders.delete(orderD.orderId);
    });

    /* ------------------------------ 5. 分派与完工 ------------------------------ */
    await check('未分派禁止回执：order complete 在未 start 时拒绝', async () => {
      const callsBefore = fulfillCalls().length;
      const res = await cli(['order', 'complete', orderA.orderId, '--receipt', 'REC-X', '--confirm', '--state', statePath]);
      assert.equal(res.status, 1, failTail(res));
      assert.ok(res.stderr.includes('尚未分派代充'));
      assert.equal(fulfillCalls().length, callsBefore);
    });

    await check('order start 预览需确认，确认后分派代充并记录执行人', async () => {
      const preview = await cli(['order', 'start', orderA.orderId, '--assignee', '小代', '--channel', 'manual', '--state', statePath]);
      assert.equal(preview.status, 2, failTail(preview));
      assert.ok(preview.stdout.includes('预览'));
      const callsBefore = fulfillCalls().length;

      const res = await cli([
        'order',
        'start',
        orderA.orderId,
        '--assignee',
        '小代',
        '--channel',
        'manual',
        '--note',
        '人工代充派单',
        '--confirm',
        '--state',
        statePath,
      ]);
      assert.equal(res.status, 0, failTail(res));
      assert.ok(res.stdout.includes('已分派代充'));
      assert.ok(res.stdout.includes('小代'));
      assert.equal(fulfillCalls().length, callsBefore + 1);
      const call = fulfillCalls().at(-1);
      assert.equal(call.body.action, 'start');
      assert.ok(call.body.note.includes('小代'));
      assert.equal(mock.orders.get(orderA.orderId).fulfillmentStatus, 'IN_PROGRESS');
      const rec = readState().orders[orderA.orderId];
      assert.equal(rec.fulfillment.status, 'started');
      assert.equal(rec.fulfillment.assignee, '小代');
      assert.equal(rec.fulfillment.channel, 'manual');
    });

    await check('order complete 完工回执成功、保存回执号且重复执行幂等', async () => {
      const preview = await cli(['order', 'complete', orderA.orderId, '--receipt', 'REC-2026-001', '--state', statePath]);
      assert.equal(preview.status, 2, failTail(preview));
      const callsBefore = fulfillCalls().length;
      const res = await cli([
        'order',
        'complete',
        orderA.orderId,
        '--receipt',
        'REC-2026-001',
        '--note',
        '官方续费成功截图已存档',
        '--confirm',
        '--state',
        statePath,
      ]);
      assert.equal(res.status, 0, failTail(res));
      assert.ok(res.stdout.includes('已登记完工回执'));
      assert.equal(fulfillCalls().length, callsBefore + 1);
      const call = fulfillCalls().at(-1);
      assert.equal(call.body.action, 'complete');
      assert.ok(call.body.note.includes('REC-2026-001'));
      assert.equal(mock.orders.get(orderA.orderId).fulfillmentStatus, 'COMPLETED');
      const rec = readState().orders[orderA.orderId];
      assert.equal(rec.fulfillment.status, 'completed');
      assert.equal(rec.fulfillment.receiptRef, 'REC-2026-001');

      const again = await cli(['order', 'complete', orderA.orderId, '--receipt', 'REC-2026-001', '--confirm', '--state', statePath]);
      assert.equal(again.status, 0, failTail(again));
      assert.ok(again.stdout.includes('无需重复'));
      assert.equal(fulfillCalls().length, callsBefore + 1);
    });

    await check('store member 只读查验会员资格：会员购用 memberProof，年卡用 queryToken', async () => {
      const byProof = await cli(['store', 'member', orderA.orderId, '--member-proof', `proof-${orderA.queryToken}`, '--state', statePath]);
      assert.equal(byProof.status, 0, failTail(byProof));
      assert.ok(byProof.stdout.includes('有效'));
      const byToken = await cli(['store', 'member', orderA.orderId, '--query-token', orderA.queryToken, '--state', statePath]);
      assert.equal(byToken.status, 0, failTail(byToken));
      assert.ok(byToken.stdout.includes('有效'));
      const bad = await cli(['store', 'member', orderA.orderId, '--member-proof', 'bad-proof', '--state', statePath]);
      assert.equal(bad.status, 1, failTail(bad));
      assert.ok(bad.stderr.includes('403'));
      const rawState = fs.readFileSync(statePath, 'utf8');
      assert.ok(!rawState.includes(orderA.queryToken));
      assert.ok(!rawState.includes(`proof-${orderA.queryToken}`));
    });

    /* ------------------------------ 6. 售后与退款查验 ------------------------------ */
    await check('order after-sale 售后记录：默认只读；--confirm 后生成工单并调用 action=after_sale', async () => {
      const preview = await cli([
        'order',
        'after-sale',
        orderA.orderId,
        '--type',
        'refund',
        '--reason',
        '用户申请退款',
        '--amount',
        '278',
        '--refund-request-no',
        'RF-001',
        '--state',
        statePath,
      ]);
      assert.equal(preview.status, 2, failTail(preview));
      assert.ok(preview.stdout.includes('预览'));
      const callsBefore = fulfillCalls().length;

      const res = await cli([
        'order',
        'after-sale',
        orderA.orderId,
        '--type',
        'refund',
        '--reason',
        '用户申请退款',
        '--amount',
        '278',
        '--refund-request-no',
        'RF-001',
        '--confirm',
        '--state',
        statePath,
      ]);
      assert.equal(res.status, 0, failTail(res));
      assert.ok(res.stdout.includes('已登记售后'));
      assert.equal(fulfillCalls().length, callsBefore + 1);
      const call = fulfillCalls().at(-1);
      assert.equal(call.body.action, 'after_sale');
      assert.ok(call.body.note.includes('refund'));
      assert.ok(call.body.note.includes('RF-001'));
      const rec = readState().orders[orderA.orderId];
      assert.equal(rec.afterSales.length, 1);
      const ticket = rec.afterSales[0];
      assert.equal(ticket.status, 'recorded');
      assert.equal(ticket.type, 'refund');
      assert.equal(ticket.refundAmount, 278);
      assert.equal(ticket.outRequestNo, 'RF-001');
      assert.equal(mock.orders.get(orderA.orderId).afterSales.length, 1);

      const badType = await cli(['order', 'after-sale', orderA.orderId, '--type', 'bogus', '--reason', 'x', '--confirm', '--state', statePath]);
      assert.equal(badType.status, 1, failTail(badType));
    });

    await check('refund verify 退款查验：成功/未找到/金额不符均正确判定，默认不写本地', async () => {
      mock.setRefund(orderA.orderId, 'RF-001', 278, 'REFUND_SUCCESS');
      const before = fs.readFileSync(statePath, 'utf8');
      const ok = await cli(['refund', 'verify', orderA.orderId, '--out-request-no', 'RF-001', '--amount', '278', '--json', '--state', statePath]);
      assert.equal(ok.status, 0, failTail(ok));
      const parsed = JSON.parse(ok.stdout);
      assert.equal(parsed.found, true);
      assert.equal(parsed.succeeded, true);
      assert.equal(parsed.refundAmount, 278);
      assert.equal(parsed.amountMatches, true);
      assert.equal(fs.readFileSync(statePath, 'utf8'), before, '只读退款查验不得改写状态');

      const mismatch = await cli(['refund', 'verify', orderA.orderId, '--out-request-no', 'RF-001', '--amount', '100', '--json', '--state', statePath]);
      assert.equal(mismatch.status, 0, failTail(mismatch));
      const m = JSON.parse(mismatch.stdout);
      assert.equal(m.amountMatches, false);
      assert.ok(m.checks.some((c) => c.level === 'FAIL' && c.id === 'amount'));

      const notFound = await cli(['refund', 'verify', orderA.orderId, '--out-request-no', 'RF-404', '--json', '--state', statePath]);
      assert.equal(notFound.status, 0, failTail(notFound));
      const nf = JSON.parse(notFound.stdout);
      assert.equal(nf.found, false);
      assert.equal(nf.refundStatus, 'NOT_FOUND');
    });

    await check('refund verify --record 需 --confirm，记录查验结果并关联售后工单', async () => {
      const before = fs.readFileSync(statePath, 'utf8');
      const blocked = await cli([
        'refund',
        'verify',
        orderA.orderId,
        '--out-request-no',
        'RF-001',
        '--amount',
        '278',
        '--record',
        '--state',
        statePath,
      ]);
      assert.equal(blocked.status, 2, failTail(blocked));
      assert.equal(fs.readFileSync(statePath, 'utf8'), before, '未确认不得写入查验记录');

      const res = await cli([
        'refund',
        'verify',
        orderA.orderId,
        '--out-request-no',
        'RF-001',
        '--amount',
        '278',
        '--record',
        '--confirm',
        '--state',
        statePath,
      ]);
      assert.equal(res.status, 0, failTail(res));
      assert.ok(res.stdout.includes('已记录退款查验'));
      const rec = readState().orders[orderA.orderId];
      const ticket = rec.afterSales[0];
      assert.equal(ticket.refundVerify.verdict, 'REFUND_CONFIRMED');
      assert.equal(ticket.refundVerify.refundAmount, 278);
      assert.equal(ticket.status, 'refund_verified');
      assert.equal(rec.refundChecks.length, 1);

      const wrongToken = await cli(['orders', 'list', '--state', statePath], { STORE_ADMIN_TOKEN: 'wrong-token' });
      assert.equal(wrongToken.status, 1, failTail(wrongToken));
      assert.ok(wrongToken.stderr.includes('401'));
      assert.ok(wrongToken.stderr.includes('UNAUTHORIZED'));
      assert.ok(!wrongToken.stderr.includes('wrong-token'), '错误输出不得泄漏令牌');
    });

    await check('管理订单状态筛选与错误响应：--status 生效，订单不存在返回明确错误', async () => {
      const paid = await cli(['orders', 'list', '--status', 'PAID', '--all', '--json', '--state', statePath]);
      assert.equal(paid.status, 0, failTail(paid));
      assert.equal(JSON.parse(paid.stdout).orders.length, 1);
      assert.equal(JSON.parse(paid.stdout).orders[0].orderId, orderA.orderId);

      const pending = await cli(['orders', 'list', '--status', 'PENDING', '--all', '--json', '--state', statePath]);
      assert.equal(pending.status, 0, failTail(pending));
      assert.equal(JSON.parse(pending.stdout).orders.length, 2);

      const missing = await cli(['orders', 'get', 'NO-SUCH-ORDER', '--state', statePath]);
      assert.equal(missing.status, 1, failTail(missing));
      assert.ok(missing.stderr.includes('未找到订单'));
    });

    /* ------------------------------ 7. 报价与补货 ------------------------------ */
    await check('quote import 默认只读预览，--confirm 后才落盘（复用 supplier-monitor 解析/定价）', async () => {
      const preview = await cli(['quote', 'import', SAMPLE_QUOTE, '--state', statePath]);
      assert.equal(preview.status, 2, failTail(preview));
      assert.ok(preview.stdout.includes('解析到 6 个 SKU'));
      assert.ok(preview.stdout.includes('cursor-pro'));
      assert.ok(!readState().quote, '未确认不得写入报价');

      const res = await cli(['quote', 'import', SAMPLE_QUOTE, '--target-margin', '22', '--restock-threshold', '5', '--confirm', '--state', statePath]);
      assert.equal(res.status, 0, failTail(res));
      assert.ok(res.stdout.includes('已保存供应报价'));
      const state = readState();
      assert.equal(state.quote.items.length, 6);
      assert.equal(state.quote.settings.targetMarginPct, 22);
      assert.equal(state.quote.settings.restockThreshold, 5);
      const cursor = state.quote.items.find((i) => i.skuId === 'cursor-pro');
      assert.equal(cursor.cost, 86);
      assert.equal(cursor.upstreamStock, 4);
      assert.ok(state.audit.some((a) => a.action === 'quote.import'));
    });

    await check('quote show 只读计算：15% 红线/补货提醒沿用现有定价引擎', async () => {
      const res = await cli(['quote', 'show', '--json', '--state', statePath]);
      assert.equal(res.status, 0, failTail(res));
      const data = JSON.parse(res.stdout);
      assert.equal(data.items.length, 6);
      const cursor = data.items.find((i) => i.skuId === 'cursor-pro');
      assert.equal(cursor.needRestock, true);
      assert.equal(cursor.suggestedRestockQty, 2);
      const hk = data.items.find((i) => i.skuId === 'hk-apple-gift');
      assert.equal(hk.outOfStock, true);
      assert.equal(hk.suggestedRestockQty, 6);
      assert.equal(data.items.find((i) => i.skuId === 'chatgpt-plus').needRestock, false);
      assert.equal(data.settings.minMarginPct, 15);
    });

    await check('restock plan 生成补货清单（markdown/csv/json），写文件需 --confirm', async () => {
      const md = await cli(['restock', 'plan', '--state', statePath]);
      assert.equal(md.status, 0, failTail(md));
      assert.ok(md.stdout.includes('待补货采购单'));
      assert.ok(md.stdout.includes('cursor-pro'));
      assert.ok(md.stdout.includes('hk-apple-gift'));
      assert.ok(!md.stdout.includes('| chatgpt-plus |'));

      const csv = await cli(['restock', 'plan', '--format', 'csv', '--state', statePath]);
      assert.equal(csv.status, 0, failTail(csv));
      assert.ok(csv.stdout.includes('SKU,商品名称,进货价'));
      assert.ok(csv.stdout.includes('cursor-pro'));

      const json = await cli(['restock', 'plan', '--format', 'json', '--state', statePath]);
      assert.equal(json.status, 0, failTail(json));
      const plan = JSON.parse(json.stdout);
      assert.deepEqual(plan.items.map((i) => i.skuId).sort(), ['cursor-pro', 'hk-apple-gift']);

      const outFile = path.join(tmpDir, 'restock.md');
      const blocked = await cli(['restock', 'plan', '--output', outFile, '--state', statePath]);
      assert.equal(blocked.status, 2, failTail(blocked));
      assert.equal(fs.existsSync(outFile), false);
      const saved = await cli(['restock', 'plan', '--output', outFile, '--confirm', '--state', statePath]);
      assert.equal(saved.status, 0, failTail(saved));
      assert.ok(fs.readFileSync(outFile, 'utf8').includes('cursor-pro'));
    });

    /* ------------------------------ 8. 人工采购与验收 ------------------------------ */
    await check('purchase create 人工采购登记：默认只读、校验未知 SKU、确认后生成采购单', async () => {
      const preview = await cli([
        'purchase',
        'create',
        '--supplier',
        '上游人工渠道A',
        '--ref',
        'WX-ORDER-001',
        '--item',
        'cursor-pro:5:84',
        '--item',
        'cloud-api:2:40',
        '--note',
        '人工聊天下单',
        '--state',
        statePath,
      ]);
      assert.equal(preview.status, 2, failTail(preview));
      assert.ok(preview.stdout.includes('预计采购成本：¥500'));
      assert.equal(Object.keys(readState().purchases).length, 0);

      const bad = await cli(['purchase', 'create', '--supplier', 'A', '--ref', 'R', '--item', 'unknown-sku:1:10', '--confirm', '--state', statePath]);
      assert.equal(bad.status, 1, failTail(bad));
      assert.ok(bad.stderr.includes('不在当前供应报价中'));

      const res = await cli([
        'purchase',
        'create',
        '--supplier',
        '上游人工渠道A',
        '--ref',
        'WX-ORDER-001',
        '--item',
        'cursor-pro:5:84',
        '--item',
        'cloud-api:2:40',
        '--note',
        '人工聊天下单',
        '--confirm',
        '--state',
        statePath,
      ]);
      assert.equal(res.status, 0, failTail(res));
      assert.ok(res.stdout.includes('已登记人工采购单'));
      const state = readState();
      const purchases = Object.values(state.purchases);
      assert.equal(purchases.length, 1);
      purchaseId = purchases[0].purchaseId;
      assert.equal(purchases[0].expectedTotal, 500);
      assert.equal(purchases[0].supplierOrderRef, 'WX-ORDER-001');
      assert.equal(purchases[0].status, 'ordered');
    });

    await check('receipt add 验收去重：剔除批内重复与跨回执重复，不把重复码写入库存', async () => {
      const codes1 = path.join(tmpDir, 'codes-cursor-1.txt');
      fs.writeFileSync(codes1, 'CURSOR-CODE-A1\nCURSOR-CODE-A2\nCURSOR-CODE-A2\n\nCURSOR-CODE-B1\n', 'utf8');
      const preview = await cli([
        'receipt',
        'add',
        purchaseId,
        '--ref',
        'DELIV-001',
        '--sku',
        'cursor-pro',
        '--codes-file',
        codes1,
        '--state',
        statePath,
      ]);
      assert.equal(preview.status, 2, failTail(preview));
      assert.ok(preview.stdout.includes('来货 4'));
      assert.ok(preview.stdout.includes('验收通过 3'));
      assert.ok(preview.stdout.includes('剔除重复 1'));
      assert.ok(!preview.stdout.includes('CURSOR-CODE-A1'), '预览不得明文输出完整卡密');
      assert.equal(Object.keys(readState().receipts).length, 0);

      const res = await cli([
        'receipt',
        'add',
        purchaseId,
        '--ref',
        'DELIV-001',
        '--sku',
        'cursor-pro',
        '--codes-file',
        codes1,
        '--confirm',
        '--state',
        statePath,
      ]);
      assert.equal(res.status, 0, failTail(res));
      assert.ok(res.stdout.includes('验收通过 3'));
      assert.ok(res.stdout.includes('剔除重复 1'));
      assert.ok(!res.stdout.includes('CURSOR-CODE-A1'), '输出不得明文打印卡密');
      let state = readState();
      receipt1 = Object.values(state.receipts)[0].receiptId;
      assert.equal(state.receipts[receipt1].acceptedQty, 3);
      assert.equal(state.receipts[receipt1].duplicateCount, 1);
      assert.equal(state.receipts[receipt1].expectedQty, 5);
      assert.equal(state.receipts[receipt1].status, 'pending_stock_in');
      assert.equal(Object.keys(state.inventory.codes).length, 3);
      assert.equal(state.inventory.codes[state.receipts[receipt1].codeHashes[0]].raw.startsWith('CURSOR-CODE-'), true);
      assert.equal(Object.values(state.inventory.codes).filter((c) => c.raw === 'CURSOR-CODE-A2').length, 1);

      // 第二批：A1 与首批跨回执重复，C1/C2 新增
      const codes2 = path.join(tmpDir, 'codes-cursor-2.txt');
      fs.writeFileSync(codes2, 'CURSOR-CODE-A1\nCURSOR-CODE-C1\nCURSOR-CODE-C2\n', 'utf8');
      const res2 = await cli([
        'receipt',
        'add',
        purchaseId,
        '--ref',
        'DELIV-002',
        '--sku',
        'cursor-pro',
        '--codes-file',
        codes2,
        '--confirm',
        '--state',
        statePath,
      ]);
      assert.equal(res2.status, 0, failTail(res2));
      assert.ok(res2.stdout.includes('验收通过 2'));
      assert.ok(res2.stdout.includes('剔除重复 1'));
      state = readState();
      receipt2 = Object.values(state.receipts).find((r) => r.receiptId !== receipt1).receiptId;
      assert.equal(state.receipts[receipt2].acceptedQty, 2);
      assert.equal(state.receipts[receipt2].duplicateCount, 1);
      assert.equal(state.receipts[receipt2].expectedQty, 2);
      assert.equal(Object.keys(state.inventory.codes).length, 5);
    });

    await check('receipt add 非卡密数量验收（--qty），记录实际单价差异', async () => {
      const res = await cli([
        'receipt',
        'add',
        purchaseId,
        '--ref',
        'DELIV-003',
        '--sku',
        'cloud-api',
        '--qty',
        '2',
        '--unit-cost',
        '38',
        '--confirm',
        '--state',
        statePath,
      ]);
      assert.equal(res.status, 0, failTail(res));
      assert.ok(res.stdout.includes('验收通过 2'));
      const state = readState();
      receipt3 = Object.values(state.receipts).find((r) => r.skuId === 'cloud-api').receiptId;
      assert.equal(state.receipts[receipt3].mode, 'quantity');
      assert.equal(state.receipts[receipt3].actualUnitCost, 38);
      assert.equal(state.receipts[receipt3].actualTotal, 76);
      assert.equal(state.inventory.lots.length, 1);
      assert.equal(state.inventory.lots[0].qty, 2);
      assert.equal(state.inventory.lots[0].stockedInAt, null);
    });

    /* ------------------------------ 9. 入库核对 ------------------------------ */
    await check('stock-in check 只读入库核对：提示重复剔除与数量差异，不改变状态', async () => {
      const before = fs.readFileSync(statePath, 'utf8');
      const res = await cli(['stock-in', 'check', receipt1, '--state', statePath]);
      assert.equal(res.status, 0, failTail(res));
      assert.ok(res.stdout.includes('通过'));
      assert.ok(res.stdout.includes('剔除重复码 1 条'));
      assert.ok(res.stdout.includes('短少 2 件'));
      assert.ok(res.stdout.includes('与采购单单价一致'));
      const cloudCheck = await cli(['stock-in', 'check', receipt3, '--state', statePath]);
      assert.equal(cloudCheck.status, 0, failTail(cloudCheck));
      assert.ok(cloudCheck.stdout.includes('与采购单单价不一致'));
      assert.equal(fs.readFileSync(statePath, 'utf8'), before);
    });

    await check('stock-in post 需 --confirm，确认后入库并拒绝重复入库', async () => {
      const blocked = await cli(['stock-in', 'post', receipt1, '--state', statePath]);
      assert.equal(blocked.status, 2, failTail(blocked));
      assert.equal(readState().receipts[receipt1].status, 'pending_stock_in');
      assert.equal(Object.values(readState().inventory.codes).filter((c) => c.stockedInAt).length, 0);

      const res = await cli(['stock-in', 'post', receipt1, '--confirm', '--state', statePath]);
      assert.equal(res.status, 0, failTail(res));
      assert.ok(res.stdout.includes('已入库'));
      let state = readState();
      assert.equal(state.receipts[receipt1].status, 'stocked_in');
      assert.equal(Object.values(state.inventory.codes).filter((c) => c.stockedInAt).length, 3);
      assert.equal(state.purchases[purchaseId].status, 'received');

      const dup = await cli(['stock-in', 'post', receipt1, '--confirm', '--state', statePath]);
      assert.equal(dup.status, 1, failTail(dup));
      assert.ok(dup.stderr.includes('已入库'));

      const res2 = await cli(['stock-in', 'post', receipt2, '--confirm', '--state', statePath]);
      assert.equal(res2.status, 0, failTail(res2));
      const res3 = await cli(['stock-in', 'post', receipt3, '--confirm', '--state', statePath]);
      assert.equal(res3.status, 0, failTail(res3));
      state = readState();
      assert.equal(state.receipts[receipt2].status, 'stocked_in');
      assert.equal(state.receipts[receipt3].status, 'stocked_in');
      assert.equal(state.purchases[purchaseId].status, 'stocked_in');
      assert.equal(Object.values(state.inventory.codes).filter((c) => c.stockedInAt).length, 5);
      assert.equal(state.inventory.lots[0].stockedInAt !== null, true);
    });

    /* ------------------------------ 10. 成本对账 ------------------------------ */
    await check('reconcile cost 成本对账：采购预计 vs 验收实际、数量/价格差异与库存估值', async () => {
      const before = fs.readFileSync(statePath, 'utf8');
      const res = await cli(['reconcile', 'cost', '--json', '--state', statePath]);
      assert.equal(res.status, 0, failTail(res));
      const report = JSON.parse(res.stdout);
      assert.equal(report.purchases.length, 1);
      const p = report.purchases[0];
      assert.equal(p.expectedTotal, 500);
      assert.equal(p.actualCost, 496);
      assert.equal(p.costVariance, -4);
      assert.equal(p.orderedQty, 7);
      assert.equal(p.acceptedQty, 7);
      assert.equal(p.duplicateCount, 2);
      assert.equal(p.pendingStockInQty, 0);
      const cursor = p.items.find((i) => i.skuId === 'cursor-pro');
      assert.equal(cursor.orderedQty, 5);
      assert.equal(cursor.acceptedQty, 5);
      assert.equal(cursor.actualCost, 420);
      assert.equal(cursor.costVariance, 0);
      assert.equal(cursor.duplicateCount, 2);
      const cloud = p.items.find((i) => i.skuId === 'cloud-api');
      assert.equal(cloud.expectedTotal, 80);
      assert.equal(cloud.actualCost, 76);
      assert.equal(cloud.costVariance, -4);
      assert.equal(report.totals.inventoryCost, 496);
      assert.ok(report.totals.inventoryRetail > 496);
      assert.ok(report.totals.estimatedGrossMargin > 15);
      assert.ok(report.warnings.some((w) => w.includes('剔除重复码')));
      assert.equal(fs.readFileSync(statePath, 'utf8'), before, '对账只读不得改写状态');

      const human = await cli(['reconcile', 'cost', '--state', statePath]);
      assert.equal(human.status, 0, failTail(human));
      assert.ok(human.stdout.includes('成本差异 -¥4.00'));
      assert.ok(human.stdout.includes('已入库库存估值'));
    });

    /* ------------------------------ 11. 库存、导入与核对 ------------------------------ */
    await check('stock list 本地库存台账：区分已入库/待导入/非卡密余量', async () => {
      const res = await cli(['stock', 'list', '--json', '--state', statePath]);
      assert.equal(res.status, 0, failTail(res));
      const rows = JSON.parse(res.stdout);
      const cursor = rows.find((r) => r.skuId === 'cursor-pro');
      assert.equal(cursor.accepted, 5);
      assert.equal(cursor.stockedIn, 5);
      assert.equal(cursor.pendingImport, 5);
      assert.equal(cursor.imported, 0);
      const cloud = rows.find((r) => r.skuId === 'cloud-api');
      assert.equal(cloud.stockedIn, 2);
      assert.equal(cloud.lotsRemaining, 2);
    });

    await check('stock import 导入服务端库存：默认只读预览、确认后仅提交去重后的已入库卡密', async () => {
      const preview = await cli(['stock', 'import', 'cursor-pro', '--state', statePath]);
      assert.equal(preview.status, 2, failTail(preview));
      assert.ok(preview.stdout.includes('数量：5'));
      assert.ok(!preview.stdout.includes('CURSOR-CODE-A1'), '预览不得明文输出卡密');
      assert.equal(mock.stock.get('cursor-pro'), undefined, '未确认不得请求服务端导入');

      const before = mock.requestLog.length;
      const res = await cli(['stock', 'import', 'cursor-pro', '--confirm', '--state', statePath]);
      assert.equal(res.status, 0, failTail(res));
      assert.ok(res.stdout.includes('新增 5'));
      assert.ok(res.stdout.includes('服务端判重 0'));
      const call = mock.requestLog.slice(before).find((r) => r.path === '/api/admin/stock/import');
      assert.ok(call);
      assert.equal(call.body.skuId, 'cursor-pro');
      assert.equal(call.body.codes.length, 5);
      assert.equal(new Set(call.body.codes).size, 5, '提交卡密必须已去重');
      assert.deepEqual([...mock.stock.get('cursor-pro')].sort(), [
        'CURSOR-CODE-A1',
        'CURSOR-CODE-A2',
        'CURSOR-CODE-B1',
        'CURSOR-CODE-C1',
        'CURSOR-CODE-C2',
      ]);
      const state = readState();
      assert.equal(Object.values(state.inventory.codes).filter((c) => c.importedToServerAt).length, 5);
      assert.ok(state.audit.some((a) => a.action === 'stock.import'));

      const again = await cli(['stock', 'import', 'cursor-pro', '--confirm', '--state', statePath]);
      assert.equal(again.status, 1, failTail(again));
      assert.ok(again.stderr.includes('没有可导入'));
    });

    await check('stock server-summary / stock reconcile：读取服务端库存并核对差异，--save 需确认后缓存快照', async () => {
      const summary = await cli(['stock', 'server-summary', '--json', '--state', statePath]);
      assert.equal(summary.status, 0, failTail(summary));
      const s = JSON.parse(summary.stdout);
      const cursor = s.stocks.find((x) => x.skuId === 'cursor-pro');
      assert.equal(cursor.remaining, 5);

      const before = fs.readFileSync(statePath, 'utf8');
      const rec = await cli(['stock', 'reconcile', '--json', '--state', statePath]);
      assert.equal(rec.status, 0, failTail(rec));
      const report = JSON.parse(rec.stdout);
      const row = report.rows.find((r) => r.skuId === 'cursor-pro');
      assert.equal(row.serverRemaining, 5);
      assert.equal(row.localStockedIn, 5);
      assert.equal(row.localImported, 5);
      assert.equal(row.localPendingImport, 0);
      assert.equal(report.warnings.length, 0, JSON.stringify(report.warnings));
      assert.equal(fs.readFileSync(statePath, 'utf8'), before);

      const blocked = await cli(['stock', 'server-summary', '--save', '--state', statePath]);
      assert.equal(blocked.status, 2, failTail(blocked));
      assert.equal(readState().serverStock, null);
      const saved = await cli(['stock', 'server-summary', '--save', '--confirm', '--state', statePath]);
      assert.equal(saved.status, 0, failTail(saved));
      assert.equal(readState().serverStock.stocks.find((x) => x.skuId === 'cursor-pro').remaining, 5);

      // 服务端模拟一条消耗：剩余 4 < 本地已导入 5，核对必须给出提醒
      mock.stock.set('cursor-pro', mock.stock.get('cursor-pro').slice(0, 4));
      const warn = await cli(['stock', 'reconcile', '--json', '--state', statePath]);
      assert.equal(warn.status, 0, failTail(warn));
      const warnReport = JSON.parse(warn.stdout);
      assert.ok(warnReport.warnings.some((w) => w.includes('cursor-pro')));
    });

    await check('audit tail 审计记录可追溯，状态文件不保存令牌/查询凭证', async () => {
      const res = await cli(['audit', 'tail', '--limit', '50', '--state', statePath]);
      assert.equal(res.status, 0, failTail(res));
      assert.ok(res.stdout.includes('order.confirm_paid'));
      assert.ok(res.stdout.includes('stock.import'));
      const raw = fs.readFileSync(statePath, 'utf8');
      assert.ok(!raw.includes('test-admin-token'));
      assert.ok(!raw.includes(orderA.queryToken));
      assert.ok(!raw.includes(orderB.queryToken));
      assert.ok(!raw.includes(orderC.queryToken));
      assert.ok(!/"adminToken"|"queryToken"|"memberProof"/.test(raw));
      assert.equal(mock.requestLog.every((r) => !r.path.includes('PUBLIC_PAYMENT')), true);
    });

    await check('只读命令不修改状态文件（orders list / quote show / restock plan / reconcile / stock list / audit）', async () => {
      const before = fs.readFileSync(statePath, 'utf8');
      const commands = [
        ['orders', 'list', '--state', statePath],
        ['quote', 'show', '--state', statePath],
        ['restock', 'plan', '--state', statePath],
        ['reconcile', 'cost', '--state', statePath],
        ['stock', 'list', '--state', statePath],
        ['audit', 'tail', '--state', statePath],
      ];
      for (const args of commands) {
        const res = await cli(args);
        assert.equal(res.status, 0, `命令失败 ${args.join(' ')}\n${failTail(res)}`);
      }
      assert.equal(fs.readFileSync(statePath, 'utf8'), before);
    });
  } finally {
    await mock.close();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // 忽略清理失败
    }
  }

  console.log('\n=== 结果 ===');
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  if (failed > 0) {
    for (const f of failures) console.error(`- ${f.name}: ${f.error.message}`);
    process.exitCode = 1;
  } else {
    console.log('全部通过（PASS）');
  }
}

run().catch((error) => {
  console.error('自测运行异常：', error);
  process.exitCode = 1;
});
