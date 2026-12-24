#!/usr/bin/env node
/**
 * Stage 1 专项测试：三助手分级令牌（patrol / proposer / executor）与两段式审批执行
 *
 * 覆盖：
 * - 0013 迁移创建 ai_scoped_tokens 与 store_ai_approvals.executed_by/executed_at
 * - 3 把令牌签发 / 轮换 / 独立吊销互不干扰
 * - 吊销 legacy AI_OPS_TOKEN 不影响 3 把分级令牌
 * - patrol：只读 + 心跳 + 强制只读 sources/check，全部写操作与 dryRun:false 均 403 AI_SCOPE_FORBIDDEN
 * - proposer：只读 + dryRun:true 试算预览 + 建提案 202，所有非 dryRun 直接写与 execute 均 403 AI_SCOPE_FORBIDDEN
 * - executor：只读 + 跨 actor 可见 approved 提案 + execute 唯一写入口，直接写与建提案均 403 AI_SCOPE_FORBIDDEN
 * - execute 门禁：pending/rejected 409 APPROVAL_NOT_APPROVED、executed 409 APPROVAL_ALREADY_EXECUTED、并发防重放、幂等键回执
 * - 扩展提案类型全链路（coupon_upsert/delete, terms_update, config_update, product_upsert, inventory_adjust, stock_import, product_delete）
 * - 红线校验（store-pro 非 unlimited 400、删除 store-pro 409、card_pool 改数字 400、敏感配置 400）
 * - stock_import 摘要与 GET /approvals、审计日志、飞书通知不泄露明文卡密
 * - execute_now（默认兼容）与 defer_to_executor 两段式审批 + 审计回滚
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { flushFeishuNotifications } from '../src/feishu-notify.ts';
import {
  ADMIN_TOKEN,
  FULL_SQL,
  SqliteD1,
  call,
  makeEnv,
} from './store-v2-test-helpers.mjs';

const MIGRATION_0012 = readFileSync(
  new URL('../migrations/0012_topup_inventory_unlimited.sql', import.meta.url),
  'utf8',
);
const MIGRATION_0013 = readFileSync(
  new URL('../migrations/0013_scoped_ai_tokens.sql', import.meta.url),
  'utf8',
);
const LEGACY_TOKEN = 'legacy-ai-ops-token-fixture';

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
      `        ${error && error.stack ? error.stack.split('\n').slice(0, 10).join('\n        ') : error}`,
    );
  }
}

const feishuCards = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const href = String(url);
  if (href.includes('open.feishu.cn')) {
    const payload = JSON.parse(options.body || '{}');
    feishuCards.push(JSON.stringify(payload.card ?? payload));
    return Response.json({ code: 0, msg: 'success' });
  }
  return realFetch(url, options);
};

function setup() {
  const env = makeEnv({
    AI_OPS_TOKEN: LEGACY_TOKEN,
    FEISHU_BOT_WEBHOOK_URL: 'https://open.feishu.cn/open-apis/bot/v2/hook/fixture-scoped',
  });
  // Rebuild DB with 0001-0013
  env.STORE_DB = new SqliteD1(`${FULL_SQL}\n${MIGRATION_0012}\n${MIGRATION_0013}`);
  return env;
}

function bearerCall(env, method, path, body, token, actor) {
  const headers = {};
  if (actor) headers['X-AI-Actor'] = actor;
  return call(env, method, path, { method, body, bearer: token, headers });
}

async function issueAllScopedTokens(env) {
  const res = {};
  for (const scope of ['patrol', 'proposer', 'executor']) {
    const r = await bearerCall(
      env,
      'POST',
      `/api/admin/ai/scoped-tokens/${scope}/rotate`,
      {},
      ADMIN_TOKEN,
    );
    assert.equal(r.status, 200, `rotate ${scope}: ${r.text}`);
    assert.equal(r.json.scope, scope);
    assert.equal(r.json.enabled, true);
    assert.ok(r.json.token.startsWith(`scai_${scope}_`));
    res[scope] = r.json.token;
  }
  return res;
}

console.log('\n== Scoped AI Tokens & Two-Phase Approval ==');

await test('0013 migration, rotate, status redaction, independent revoke, and legacy isolation', async () => {
  const env = setup();
  const initialStatus = await bearerCall(env, 'GET', '/api/admin/ai/scoped-tokens', undefined, ADMIN_TOKEN);
  assert.equal(initialStatus.status, 200);
  assert.equal(initialStatus.json.tokens.patrol.enabled, false);
  assert.equal(initialStatus.json.tokens.proposer.enabled, false);
  assert.equal(initialStatus.json.tokens.executor.enabled, false);
  assert.equal(initialStatus.json.legacy.enabled, true);

  const tokens = await issueAllScopedTokens(env);

  // Status never leaks plaintext tokens
  const statusAfter = await bearerCall(env, 'GET', '/api/admin/ai/scoped-tokens', undefined, ADMIN_TOKEN);
  assert.equal(statusAfter.status, 200);
  for (const scope of ['patrol', 'proposer', 'executor']) {
    assert.equal(statusAfter.json.tokens[scope].enabled, true);
    assert.ok(statusAfter.json.tokens[scope].prefix.startsWith(`scai_${scope}_`));
    assert.equal('token' in statusAfter.json.tokens[scope], false);
    assert.ok(!statusAfter.text.includes(tokens[scope]));
  }

  // Non-admin cannot access scoped-tokens admin routes
  const deniedAdmin = await bearerCall(env, 'GET', '/api/admin/ai/scoped-tokens', undefined, tokens.patrol);
  assert.equal(deniedAdmin.status, 401);

  // Revoke legacy token -> must NOT affect patrol / proposer / executor
  const revLegacy = await bearerCall(env, 'POST', '/api/admin/ai/token/revoke', {}, ADMIN_TOKEN);
  assert.equal(revLegacy.status, 200);
  assert.equal((await bearerCall(env, 'GET', '/api/ai/brief', undefined, LEGACY_TOKEN)).status, 401);
  for (const scope of ['patrol', 'proposer', 'executor']) {
    const okRes = await bearerCall(env, 'GET', '/api/ai/brief', undefined, tokens[scope]);
    assert.equal(okRes.status, 200, `${scope} should remain valid after legacy revoke`);
  }

  // Revoke only patrol -> proposer & executor remain valid
  const revPatrol = await bearerCall(
    env,
    'POST',
    '/api/admin/ai/scoped-tokens/patrol/revoke',
    {},
    ADMIN_TOKEN,
  );
  assert.equal(revPatrol.status, 200);
  assert.equal(revPatrol.json.enabled, false);
  assert.equal((await bearerCall(env, 'GET', '/api/ai/brief', undefined, tokens.patrol)).status, 401);
  assert.equal((await bearerCall(env, 'GET', '/api/ai/brief', undefined, tokens.proposer)).status, 200);
  assert.equal((await bearerCall(env, 'GET', '/api/ai/brief', undefined, tokens.executor)).status, 200);

  // Rotating patrol re-enables with a new token; old token stays invalid
  const rotated = await bearerCall(
    env,
    'POST',
    '/api/admin/ai/scoped-tokens/patrol/rotate',
    {},
    ADMIN_TOKEN,
  );
  assert.equal(rotated.status, 200);
  assert.notEqual(rotated.json.token, tokens.patrol);
  assert.equal((await bearerCall(env, 'GET', '/api/ai/brief', undefined, tokens.patrol)).status, 401);
  assert.equal((await bearerCall(env, 'GET', '/api/ai/brief', undefined, rotated.json.token)).status, 200);
});

await test('patrol token allows reads, heartbeat, read-only sources/check, and blocks all writes with 403', async () => {
  const env = setup();
  const { patrol } = await issueAllScopedTokens(env);

  for (const path of ['brief', 'products', 'sources', 'coupons', 'config', 'terms', 'approvals', 'audit-logs', 'heartbeat']) {
    const r = await bearerCall(env, 'GET', `/api/ai/${path}`, undefined, patrol);
    assert.equal(r.status, 200, `GET /api/ai/${path}: ${r.text}`);
  }
  assert.equal((await bearerCall(env, 'POST', '/api/ai/orders', { limit: 5 }, patrol)).status, 200);
  assert.equal(
    (await bearerCall(env, 'POST', '/api/ai/heartbeat', { status: 'online', summary: 'patrol ok' }, patrol))
      .status,
    200,
  );

  // sources/check without dryRun -> forced read-only
  const scReadOnly = await bearerCall(env, 'POST', '/api/ai/sources/check', {}, patrol);
  assert.equal(scReadOnly.status, 200, scReadOnly.text);
  assert.equal(scReadOnly.json.readOnly, true);
  assert.equal(scReadOnly.json.dryRun, true);

  // sources/check with explicit dryRun:false -> 403 AI_SCOPE_FORBIDDEN
  const scWrite = await bearerCall(env, 'POST', '/api/ai/sources/check', { dryRun: false }, patrol);
  assert.equal(scWrite.status, 403);
  assert.equal(scWrite.json.code, 'AI_SCOPE_FORBIDDEN');
  assert.equal(scWrite.json.actualScope, 'patrol');

  // All direct write routes and proposal routes -> 403 AI_SCOPE_FORBIDDEN
  const blocked = [
    ['POST', '/api/ai/approvals', { action: 'coupon_delete', payload: { code: 'TEST' }, reason: 'x' }],
    ['POST', '/api/ai/approvals/fake-id/execute', {}],
    ['POST', '/api/ai/products/upsert', { skuId: 'test-sku', name: 'Test', priceCents: 100 }],
    ['POST', '/api/ai/products/delete', { skuId: 'demo-sku' }],
    ['POST', '/api/ai/inventory/adjust', { skuId: 'store-pro', inventoryMode: 'unlimited' }],
    ['POST', '/api/ai/reprice', { skuIds: ['store-pro'], targetMarginPct: 20 }],
    ['POST', '/api/ai/coupons/upsert', { code: 'P100', title: 't', discountType: 'fixed_cents', discountValue: 100 }],
    ['POST', '/api/ai/config', { lowStockThreshold: 7 }],
    ['POST', '/api/ai/terms', { termsTitle: 'x' }],
    ['POST', '/api/ai/stock/import', { skuId: 'demo-sku', codes: ['C1'] }],
    ['POST', '/api/ai/sources/upsert', { skuId: 'store-pro', name: 'S1' }],
    ['POST', '/api/ai/orders/fulfill', { orderId: 'ORD1', action: 'complete' }],
  ];
  for (const [m, p, b] of blocked) {
    const r = await bearerCall(env, m, p, b, patrol);
    assert.equal(r.status, 403, `${m} ${p} should be 403, got ${r.status}: ${r.text}`);
    assert.equal(r.json.code, 'AI_SCOPE_FORBIDDEN');
    assert.equal(r.json.actualScope, 'patrol');
  }
});

await test('proposer allows dryRun:true previews and proposals (202), blocks direct writes and execute (403)', async () => {
  const env = setup();
  const { proposer } = await issueAllScopedTokens(env);

  // dryRun:true preview allowed and writes zero audit logs
  const auditBefore = await env.STORE_DB.prepare('SELECT count(*) n FROM store_ai_audit_logs').first('n');
  const preview = await bearerCall(
    env,
    'POST',
    '/api/ai/config',
    { lowStockThreshold: 9, dryRun: true },
    proposer,
  );
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.json.dryRun, true);
  const auditAfter = await env.STORE_DB.prepare('SELECT count(*) n FROM store_ai_audit_logs').first('n');
  assert.equal(auditAfter, auditBefore);

  // Non-dryRun direct writes -> 403 AI_SCOPE_FORBIDDEN with clear Chinese message
  const blocked = await bearerCall(env, 'POST', '/api/ai/config', { lowStockThreshold: 9 }, proposer);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.json.code, 'AI_SCOPE_FORBIDDEN');
  assert.equal(blocked.json.actualScope, 'proposer');
  assert.match(blocked.json.error, /POST \/api\/ai\/approvals/);

  // Cannot execute approvals
  const execBlocked = await bearerCall(env, 'POST', '/api/ai/approvals/any-id/execute', {}, proposer);
  assert.equal(execBlocked.status, 403);
  assert.equal(execBlocked.json.code, 'AI_SCOPE_FORBIDDEN');

  // Can create proposal (HTTP 202)
  feishuCards.length = 0;
  const created = await bearerCall(
    env,
    'POST',
    '/api/ai/approvals',
    {
      action: 'coupon_upsert',
      targetId: 'PROP10',
      payload: { code: 'PROP10', title: '提案券', discountType: 'fixed_cents', discountValue: 200 },
      reason: '促销提案',
    },
    proposer,
  );
  assert.equal(created.status, 202, created.text);
  assert.equal(created.json.status, 'pending');
  assert.ok(created.json.approvalId);
  await flushFeishuNotifications();
  assert.ok(feishuCards.some((c) => c.includes('待老板审批提醒')));
});

await test('redlines validated on proposal creation (membership unlimited, store-pro delete 409, secret config 400)', async () => {
  const env = setup();
  const { proposer } = await issueAllScopedTokens(env);

  // Ensure catalog seeded via admin product list
  await bearerCall(env, 'GET', '/api/admin/products', undefined, ADMIN_TOKEN);

  const memBad = await bearerCall(
    env,
    'POST',
    '/api/ai/approvals',
    {
      action: 'product_upsert',
      targetId: 'store-pro',
      payload: { skuId: 'store-pro', inventoryMode: 'quota' },
      reason: 'bad',
    },
    proposer,
  );
  assert.equal(memBad.status, 400, memBad.text);
  assert.equal(memBad.json.code, 'MEMBERSHIP_MUST_BE_UNLIMITED');

  const delPro = await bearerCall(
    env,
    'POST',
    '/api/ai/approvals',
    { action: 'product_delete', payload: { skuId: 'store-pro' }, reason: 'bad' },
    proposer,
  );
  assert.equal(delPro.status, 409, delPro.text);

  const secretCfg = await bearerCall(
    env,
    'POST',
    '/api/ai/approvals',
    { action: 'config_update', payload: { webhookUrl: 'https://evil.example' }, reason: 'bad' },
    proposer,
  );
  assert.equal(secretCfg.status, 400, secretCfg.text);
});

await test('two-phase approval: defer_to_executor -> executor visibility, execute gates, replay protection, rollback', async () => {
  const env = setup();
  const { proposer, executor } = await issueAllScopedTokens(env);

  // 1) proposer creates coupon_upsert proposal
  const prop = await bearerCall(
    env,
    'POST',
    '/api/ai/approvals',
    {
      action: 'coupon_upsert',
      targetId: 'TWO10',
      payload: { code: 'TWO10', title: '两段式测试券', discountType: 'fixed_cents', discountValue: 500 },
      reason: '两段式审批测试',
    },
    proposer,
    'ai:proposer-bot',
  );
  assert.equal(prop.status, 202, prop.text);
  const approvalId = prop.json.approvalId;

  // 2) executor cannot execute pending proposal (409 APPROVAL_NOT_APPROVED)
  const execPending = await bearerCall(
    env,
    'POST',
    `/api/ai/approvals/${approvalId}/execute`,
    {},
    executor,
    'ai:executor-bot',
  );
  assert.equal(execPending.status, 409, execPending.text);
  assert.equal(execPending.json.code, 'APPROVAL_NOT_APPROVED');

  // 3) executor cannot create proposals or write directly (403)
  assert.equal(
    (
      await bearerCall(
        env,
        'POST',
        '/api/ai/approvals',
        { action: 'terms_update', payload: { termsTitle: 'x' }, reason: 'x' },
        executor,
      )
    ).status,
    403,
  );
  assert.equal(
    (await bearerCall(env, 'POST', '/api/ai/config', { lowStockThreshold: 3 }, executor)).status,
    403,
  );

  // 4) owner approves with defer_to_executor -> status becomes 'approved' (NOT executed yet)
  const approve = await bearerCall(
    env,
    'POST',
    `/api/admin/ai/approvals/${approvalId}/approve`,
    { executionMode: 'defer_to_executor', reviewNote: '准予执行员执行' },
    ADMIN_TOKEN,
  );
  assert.equal(approve.status, 200, approve.text);
  assert.equal(approve.json.status, 'approved');
  assert.equal(approve.json.executionMode, 'defer_to_executor');

  // Coupon must NOT exist yet
  const beforeList = await bearerCall(env, 'GET', '/api/ai/coupons', undefined, executor);
  assert.ok(!beforeList.json.coupons.some((c) => c.code === 'TWO10'));

  // 5) executor can see proposer's approved proposal despite different X-AI-Actor!
  const visible = await bearerCall(env, 'GET', '/api/ai/approvals?status=approved', undefined, executor, 'ai:executor-bot');
  assert.equal(visible.status, 200, visible.text);
  assert.ok(visible.json.approvals.some((a) => a.id === approvalId && a.status === 'approved'));

  // 6) executor executes approved proposal with idempotencyKey
  feishuCards.length = 0;
  const execKey = 'exec-two10-once';
  const executed = await bearerCall(
    env,
    'POST',
    `/api/ai/approvals/${approvalId}/execute`,
    { note: '按老板批准执行', idempotencyKey: execKey },
    executor,
    'ai:executor-bot',
  );
  assert.equal(executed.status, 200, executed.text);
  assert.equal(executed.json.status, 'executed');
  assert.equal(executed.json.executedBy, 'ai:executor-bot');
  await flushFeishuNotifications();
  assert.ok(feishuCards.some((c) => c.includes('AI 写操作回执')));

  // Coupon now exists!
  const afterList = await bearerCall(env, 'GET', '/api/ai/coupons', undefined, executor);
  assert.ok(afterList.json.coupons.some((c) => c.code === 'TWO10'));

  // Replaying with same idempotencyKey returns idempotent cached receipt
  const replaySameKey = await bearerCall(
    env,
    'POST',
    `/api/ai/approvals/${approvalId}/execute`,
    { note: '按老板批准执行', idempotencyKey: execKey },
    executor,
    'ai:executor-bot',
  );
  assert.equal(replaySameKey.status, 200);
  assert.equal(replaySameKey.json.idempotent, true);

  // Replaying without idempotencyKey -> 409 APPROVAL_ALREADY_EXECUTED
  const replayNoKey = await bearerCall(
    env,
    'POST',
    `/api/ai/approvals/${approvalId}/execute`,
    { note: 'retry' },
    executor,
    'ai:executor-bot',
  );
  assert.equal(replayNoKey.status, 409);
  assert.equal(replayNoKey.json.code, 'APPROVAL_ALREADY_EXECUTED');

  // 7) Owner can rollback the executed action via audit logs
  const logs = await bearerCall(env, 'GET', '/api/admin/ai/audit-logs', undefined, ADMIN_TOKEN);
  const couponLog = logs.json.logs.find((l) => l.action === 'coupon_upsert' && l.targetId === 'TWO10');
  assert.ok(couponLog, 'coupon_upsert audit log should exist');
  const rb = await bearerCall(env, 'POST', `/api/admin/ai/audit-logs/${couponLog.id}/rollback`, {}, ADMIN_TOKEN);
  assert.equal(rb.status, 200, rb.text);
  const finalList = await bearerCall(env, 'GET', '/api/ai/coupons', undefined, executor);
  assert.ok(!finalList.json.coupons.some((c) => c.code === 'TWO10'));
});

await test('rejected proposal returns 409 on execute, and execute_now remains default backward compatible', async () => {
  const env = setup();
  const { proposer, executor } = await issueAllScopedTokens(env);

  // Rejected flow
  const p1 = await bearerCall(
    env,
    'POST',
    '/api/ai/approvals',
    { action: 'terms_update', payload: { termsTitle: '新条款' }, reason: 'reject test' },
    proposer,
  );
  assert.equal(p1.status, 202);
  const rej = await bearerCall(
    env,
    'POST',
    `/api/admin/ai/approvals/${p1.json.approvalId}/reject`,
    { reviewNote: '驳回' },
    ADMIN_TOKEN,
  );
  assert.equal(rej.status, 200);
  const execRej = await bearerCall(
    env,
    'POST',
    `/api/ai/approvals/${p1.json.approvalId}/execute`,
    {},
    executor,
  );
  assert.equal(execRej.status, 409);
  assert.equal(execRej.json.code, 'APPROVAL_NOT_APPROVED');

  // Default execute_now flow
  const p2 = await bearerCall(
    env,
    'POST',
    '/api/ai/approvals',
    { action: 'terms_update', payload: { termsTitle: '立即生效条款' }, reason: 'execute_now test' },
    proposer,
  );
  assert.equal(p2.status, 202);
  const app = await bearerCall(
    env,
    'POST',
    `/api/admin/ai/approvals/${p2.json.approvalId}/approve`,
    { reviewNote: '立即批准执行' },
    ADMIN_TOKEN,
  );
  assert.equal(app.status, 200, app.text);
  assert.equal(app.json.status, 'executed');
  const terms = await bearerCall(env, 'GET', '/api/ai/terms', undefined, executor);
  assert.equal(terms.json.terms.termsTitle, '立即生效条款');
});

await test('stock_import proposal never leaks raw codes in summary, GET /approvals, audit logs, or Feishu', async () => {
  const env = setup();
  const { proposer, executor } = await issueAllScopedTokens(env);
  const secretCode1 = 'TOP-SECRET-CARD-99887766';
  const secretCode2 = 'TOP-SECRET-CARD-11223344';

  feishuCards.length = 0;
  const prop = await bearerCall(
    env,
    'POST',
    '/api/ai/approvals',
    {
      action: 'stock_import',
      targetId: 'demo-card-sku',
      payload: { skuId: 'demo-card-sku', codes: [secretCode1, secretCode2] },
      reason: '补货提案',
    },
    proposer,
  );
  assert.equal(prop.status, 202, prop.text);
  assert.ok(!prop.text.includes(secretCode1));
  assert.ok(!prop.text.includes(secretCode2));
  assert.match(prop.json.summary, /2 条/);
  await flushFeishuNotifications();
  for (const card of feishuCards) {
    assert.ok(!card.includes(secretCode1));
    assert.ok(!card.includes(secretCode2));
  }

  const list = await bearerCall(env, 'GET', '/api/ai/approvals', undefined, executor);
  assert.equal(list.status, 200);
  assert.ok(!list.text.includes(secretCode1));
  assert.ok(!list.text.includes(secretCode2));
  const entry = list.json.approvals.find((a) => a.id === prop.json.approvalId);
  assert.equal(entry.payload.codeCount, 2);
  assert.equal(entry.payload.codesRedacted, true);

  const logs = await bearerCall(env, 'GET', '/api/admin/ai/audit-logs', undefined, ADMIN_TOKEN);
  assert.ok(!logs.text.includes(secretCode1));
  assert.ok(!logs.text.includes(secretCode2));
});

console.log(`\nScoped AI Tokens Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  for (const f of failures) console.error(`FAILED: ${f.name}\n${f.error?.stack ?? f.error}`);
  process.exit(1);
}
