import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.ts';
import { flushFeishuNotifications } from '../src/feishu-notify.ts';

const folder = new URL('../migrations/', import.meta.url);
const sql = readdirSync(folder)
  .filter((f) => /^000[1-9]_/.test(f))
  .sort()
  .map((f) => readFileSync(new URL(f, folder), 'utf8'));
const owner = crypto.randomUUID(),
  ai = crypto.randomUUID();
const skuId = 'claude-pro';
const realFetch = globalThis.fetch;
let supplier, cards;
globalThis.fetch = async (url, options) => {
  if (new URL(url).hostname === 'open.feishu.cn') {
    cards.push(JSON.parse(options.body).card);
    return Response.json({ code: 0 });
  }
  return supplier(url, options);
};
after(() => {
  globalThis.fetch = realFetch;
});
function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec(sql.join('\n'));
  const kv = new Map();
  const env = {
    ADMIN_TOKEN: owner,
    AI_OPS_TOKEN: ai,
    PAYMENT_MODE: 'demo',
    STORE_ONLINE_ENABLED: 'true',
    STORE_ONLINE_SKUS: '*',
    FEISHU_BOT_WEBHOOK_URL: 'https://open.feishu.cn/open-apis/bot/v2/hook/fixture',
    STORE_KV: {
      get: async (k) => kv.get(k) ?? null,
      put: async (k, v) => kv.set(k, v),
      delete: async (k) => kv.delete(k),
      list: async () => ({ keys: [], list_complete: true }),
    },
    STORE_DB: {
      prepare(query, args = []) {
        const exec = () => db.prepare(query);
        return {
          bind: (...values) => this.prepare(query, values),
          first: async (col) => {
            const row = exec().get(...args);
            return (col ? row?.[col] : row) ?? null;
          },
          run: async () => ({ success: true, meta: exec().run(...args) }),
          all: async () => ({ success: true, results: exec().all(...args) }),
        };
      },
      async batch(items) {
        db.exec('BEGIN');
        try {
          const result = [];
          for (const item of items) result.push(await item.run());
          db.exec('COMMIT');
          return result;
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
      },
    },
  };
  cards = [];
  const one = (query, ...args) => db.prepare(query).get(...args);
  async function call(
    path,
    body,
    token = ai,
    status = 200,
    method = body === undefined ? 'GET' : 'POST',
    actor = 'ai:fixture',
  ) {
    const response = await worker.fetch(
      new Request('https://shop.example.org/api/' + path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'X-AI-Actor': actor,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
      env,
    );
    await flushFeishuNotifications();
    const data = await response.json();
    assert.equal(response.status, status, `${path} ${JSON.stringify(data)}`);
    return data;
  }
  const upsert = (patch) => call('ai/sources/upsert', { skuId, ...patch });
  const state = () => one('SELECT * FROM store_products WHERE sku_id=?', skuId);
  return { env, db, one, call, upsert, state };
}

test('0009 twice preserves the 17 existing tables including sqlite_sequence', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(sql.slice(0, 8).join('\n'));
  db.exec("INSERT INTO store_sku_sourcing(sku_id,updated_at,cost_cents) VALUES ('old','yesterday',135)");
  // 0001–0008 create 16 application tables and sqlite_sequence.
  const schema = () =>
    db.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' ORDER BY name").all();
  const before = schema();
  assert.equal(before.length, 17);
  db.exec(sql[8]);
  db.exec(sql[8]);
  assert.equal(schema().length, 21);
  assert.deepEqual(
    schema().filter((s) => before.some((b) => b.name === s.name)),
    before,
  );
  assert.equal(db.prepare('SELECT cost_cents FROM store_sku_sourcing').get().cost_cents, 135);
});

test('legacy materialization, priority and cost, switch, zero stock, recovery and rollback', async () => {
  const { call, one, state, upsert } = setup();
  await call('admin/products', { skuId, upstreamName: 'legacy', costYuan: 10 }, owner);
  const main = (await call('ai/sources?skuId=' + skuId)).sources[0];
  assert.equal(main.isPrimary, true);
  const a = (await upsert({ name: 'A', priority: 2, costCents: 100 })).source;
  const b = (await upsert({ name: 'B', priority: 1, costCents: 300 })).source;
  const c = (await upsert({ name: 'C', priority: 1, costCents: 200 })).source;
  assert.deepEqual(
    (await call('ai/sources')).sources.map((s) => s.name),
    ['legacy', 'C', 'B', 'A'],
  );
  const switched = await upsert({ id: main.id, stockStatus: 'out_of_stock' });
  assert.equal(switched.primarySourceId, c.id);
  assert.equal(one('SELECT cost_cents FROM store_sku_sourcing').cost_cents, 200);
  assert.ok(one("SELECT id FROM store_ai_audit_logs WHERE action='source_switch'"));
  assert.equal(one("SELECT status FROM store_notify_logs WHERE event_type='source_switched'").status, 'sent');
  await call('admin/products', { skuId, costCents: 350 }, owner);
  assert.equal((await call('ai/sources')).sources[0].costCents, 350);
  await call('ai/sources/' + a.id, {}, ai, 200, 'DELETE');
  await upsert({ id: b.id, stockStatus: 'disabled' });
  const result = await upsert({ id: c.id, stockStatus: 'out_of_stock' });
  assert.ok(result.autoOffline);
  assert.equal(state().active, 0);
  assert.equal(JSON.stringify(await call('store/catalog')).includes(skuId), false);
  assert.equal(cards.at(-1).header.template, 'red');
  assert.ok(one("SELECT 1 FROM store_notify_logs WHERE event_type='sku_auto_offline'"));
  const log = one("SELECT * FROM store_ai_audit_logs WHERE action='auto_offline'");
  await call(`admin/ai/audit-logs/${log.id}/rollback`, {}, owner);
  assert.equal(state().active, 1);
  assert.ok(JSON.stringify(await call('store/catalog')).includes(skuId));
  await upsert({ id: c.id, stockStatus: 'out_of_stock' });
  assert.equal((await upsert({ id: b.id, stockStatus: 'in_stock' })).readyToRelist, true);
  assert.equal(state().active, 0);
  assert.ok(one("SELECT 1 FROM store_ai_audit_logs WHERE action='source_recovered'"));
  await call('ai/sources/upsert', { skuId: 'store-pro', name: 'annual', stockStatus: 'disabled' });
  assert.equal(one("SELECT active FROM store_products WHERE sku_id='store-pro'").active, 1);
});

test('last deletion cannot resurrect legacy mirror and switching can be undone', async () => {
  const { upsert, call, one, state } = setup();
  const first = (await upsert({ name: 'one' })).source;
  const second = (await upsert({ name: 'two', isPrimary: true })).source;
  const log = one("SELECT * FROM store_ai_audit_logs WHERE action='source_switch'");
  await call(`admin/ai/audit-logs/${log.id}/rollback`, {}, owner);
  const pool = (await call('ai/sources')).sources;
  assert.equal(pool[0].id, first.id);
  assert.ok(!pool.some((s) => s.id === second.id));
  await call('ai/sources/' + first.id, {}, ai, 200, 'DELETE');
  assert.equal(state().active, 0);
  assert.deepEqual((await call('ai/sources')).sources, []);
});

test('HTTP and JSON checks, challenge stop, price and margin warnings, cron and SSRF guards', async () => {
  const { env, call, upsert, state, one } = setup();
  for (const url of [
    'http://localhost',
    'http://user:pass@shop.example.org',
    'file:///etc',
    'http://10.0.1.1',
    'http://172.17.1.1',
    'http://192.168.0.1',
    'http://169.254.169.254',
    'http://127.1',
    'http://2130706433',
    'http://[::1]',
    'http://[fc00::1]',
    'http://[::ffff:127.0.0.1]',
  ]) {
    await call(
      'ai/sources/upsert',
      { skuId, name: 'bad', monitorMode: 'api_poll', monitorConfig: { checkUrl: url } },
      ai,
      400,
    );
  }
  const json = (
    await upsert({
      name: 'json',
      monitorMode: 'api_poll',
      url: 'https://supplier.example.org/feed',
      monitorConfig: {
        priceJsonPath: '$.data.cost',
        inStockJsonPath: 'data.available',
        headers: { 'X-Api-Key': 'private-header' },
      },
    })
  ).source;
  assert.ok(!JSON.stringify(json).includes('private-header'));
  const html = (
    await upsert({
      name: 'page',
      url: 'https://supplier.example.org/page',
      monitorMode: 'public_http',
      monitorConfig: { priceRegex: '¥([0-9.]+)', outOfStockText: '售罄' },
    })
  ).source;
  let hits = 0;
  supplier = (url, options) => {
    hits++;
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal);
    return url.endsWith('feed')
      ? Response.json({ data: { cost: '500.20', available: true } })
      : new Response('¥25.00 售罄');
  };
  await call('ai/sources/check', { dryRun: true });
  assert.equal(one('SELECT cost_cents FROM store_sku_sources WHERE id=?', json.id).cost_cents, 0);
  await worker.scheduled({}, env, { waitUntil() {} });
  await flushFeishuNotifications();
  assert.equal(hits, 4);
  assert.equal(one('SELECT cost_cents FROM store_sku_sources WHERE id=?', json.id).cost_cents, 50020);
  assert.equal(
    one('SELECT stock_status FROM store_sku_sources WHERE id=?', html.id).stock_status,
    'out_of_stock',
  );
  assert.ok(one("SELECT 1 FROM store_notify_logs WHERE event_type='low_margin'"));
  for (const response of [
    new Response('Just a moment captcha', { status: 503 }),
    new Response('', { status: 403, headers: { 'cf-mitigated': 'challenge' } }),
  ]) {
    supplier = () => {
      hits++;
      return response;
    };
    const start = hits;
    await upsert({ id: json.id, monitorConfig: { priceJsonPath: 'price' } });
    const result = await call('ai/sources/check', { sourceId: json.id });
    assert.equal(result.checks[0].lastCheckStatus, 'challenge_blocked');
    assert.equal((await call('ai/sources/check', { sourceId: json.id })).checked, 0);
    assert.equal(hits, start + 1);
    assert.equal(state().active, 1);
  }
  assert.equal(
    one("SELECT status FROM store_notify_logs WHERE event_type='challenge_blocked'").status,
    'sent',
  );
  supplier = () => new Response('not json');
  await upsert({ id: json.id, monitorConfig: { inStockJsonPath: 'available' } });
  assert.equal((await call('ai/sources/check', { sourceId: json.id })).checks[0].lastCheckStatus, 'error');
  assert.equal(state().active, 1);
});

test('scoped tokens rotate once, revoke supersedes env, owner actions isolated', async () => {
  const { call, one } = setup();
  await call('ai/brief');
  for (const path of ['token/rotate', 'approvals/x/approve', 'audit-logs/x/rollback'])
    await call('admin/ai/' + path, {}, ai, 401);
  await call('ai/token/rotate', {}, ai, 403);
  const token = (await call('admin/ai/token/rotate', { idempotencyKey: 'rotate' }, owner)).token;
  assert.ok(token);
  assert.equal((await call('admin/ai/token/rotate', { idempotencyKey: 'rotate' }, owner)).token, undefined);
  assert.ok(
    !one("SELECT value_json FROM store_settings WHERE key='ai_ops_token'").value_json.includes(token),
  );
  await call('ai/brief', undefined, ai, 401);
  await call('ai/brief', undefined, token);
  const next = (await call('admin/ai/token/rotate', {}, owner)).token;
  await call('ai/brief', undefined, token, 401);
  await call('ai/brief', undefined, next);
  await call('admin/ai/token/revoke', {}, owner);
  await call('ai/brief', undefined, next, 401);
  await call('ai/brief', undefined, ai, 401);
  for (const path of ['admin/ai/token/status', 'admin/ai/audit-logs'])
    assert.ok(!JSON.stringify(await call(path, undefined, owner)).includes(next));
});

test('atomic quotes, dry-run and idempotency, guarded bulk/product/mode and price rollback', async () => {
  const { call, state, one } = setup();
  await call('admin/products', undefined, owner);
  const before = one('SELECT total_changes() n').n;
  const quotes = [{ skuId, sourceName: 'cheap', costYuan: 1, stockStatus: 'in_stock' }];
  const input = { quotes, autoRepriceTargetMarginPct: 20, idempotencyKey: 'quote' };
  const preview = await call('ai/sources/feed-quotes', { ...input, dryRun: true });
  assert.equal(preview.pricing.items[0].after.priceCents, 125);
  await call('ai/products/upsert', { skuId, priceCents: 1, dryRun: true });
  assert.equal(one('SELECT total_changes() n').n, before);
  const price = state().price_cents;
  const pending = await call('ai/sources/feed-quotes', input, ai, 202);
  assert.equal(state().price_cents, price);
  assert.equal((await call('ai/sources/feed-quotes', input, ai, 202)).approvalId, pending.approvalId);
  assert.equal(one('SELECT count(*) n FROM store_ai_approvals').n, 1);
  assert.equal((await call('ai/approvals', undefined, ai, 200, 'GET', 'ai:other')).approvals.length, 0);
  assert.equal((await call('ai/audit-logs', undefined, ai, 200, 'GET', 'ai:other')).logs.length, 0);
  const approve = `admin/ai/approvals/${pending.approvalId}/approve`;
  await call(approve, {}, owner);
  assert.equal(state().price_cents, 125);
  await call(approve, {}, owner, 409);
  const log = one("SELECT id FROM store_ai_audit_logs WHERE action='reprice'");
  await call(`admin/ai/audit-logs/${log.id}/rollback`, {}, owner);
  assert.equal(state().price_cents, price);
  await call('ai/reprice', { items: [{ skuId, newPriceCents: 1 }] }, ai, 202);
  await call('ai/products/upsert', { skuId, memberPriceCents: 1 }, ai, 202);
  const mode = await call('ai/products/upsert', { skuId, checkoutMode: 'inquiry' }, ai, 202);
  assert.equal(state().checkout_mode, 'manual');
  await call(`admin/ai/approvals/${mode.approvalId}/approve`, {}, owner);
  assert.equal(state().checkout_mode, 'inquiry');
  const edit = one("SELECT id FROM store_ai_audit_logs WHERE action='product_upsert' ORDER BY rowid DESC");
  await call(`admin/ai/audit-logs/${edit.id}/rollback`, {}, owner);
  assert.equal(state().checkout_mode, 'manual');
  const proposal = (await call('admin/ai/approvals?status=pending', undefined, owner)).approvals[0];
  await call(`admin/ai/approvals/${proposal.id}/reject`, { reviewNote: 'no' }, owner);
  assert.equal((await call('ai/brief')).pendingApprovalsCount, 1);
});

test('seeded SKUs respect explicit checkout, offline and pricing, 25% boundary and scoped tools', async () => {
  const { call, upsert, one } = setup();
  const first = (await upsert({ name: 'only' })).source;
  await upsert({ id: first.id, stockStatus: 'out_of_stock' });
  const order = {
    skuId,
    quantity: 1,
    contact: 'customer@example.org',
    queryPassword: '5678',
    requestId: 'test-seeded-manual',
  };
  assert.equal((await call('store/manual', order, ai, 400)).code, 'SKU_INACTIVE');
  await upsert({ id: first.id, stockStatus: 'in_stock' });
  await call('ai/products/upsert', { skuId, active: true, priceCents: 10000, memberPriceCents: 8000 }, owner);
  await call('ai/reprice', { items: [{ skuId, priceCents: 7500, memberPriceCents: 6000 }] });
  const manual = await call('store/manual', order);
  assert.equal(Number(manual.amount), 75);
  const orders = await call('ai/orders', {});
  assert.equal(orders.orders[0].orderId, manual.orderId);
  assert.equal((await call('ai/orders/detail', { orderId: manual.orderId })).order.sources[0].id, first.id);
  await call('ai/orders/fulfill', { orderId: manual.orderId, action: 'confirm_paid' }, ai, 400);
  await call('ai/stock/import', { skuId, codes: ['test-code-private'], idempotencyKey: 'import' });
  assert.ok(!JSON.stringify(await call('ai/audit-logs')).includes('test-code-private'));
  const spec = { skuId: 'demo-variant', specLabel: 'standard', priceCents: 1000 };
  await call(`ai/spus/${skuId}/skus`, { ...spec, dryRun: true });
  assert.equal(one('SELECT sku_id FROM store_products WHERE sku_id=?', spec.skuId), undefined);
  await call(`ai/spus/${skuId}/skus`, spec);
  assert.equal(one('SELECT spu_id FROM store_sku_spu_map WHERE sku_id=?', spec.skuId).spu_id, skuId);
});

test('a stale monitor result cannot overwrite a fresh quote, and errors never unlist a SKU', async () => {
  const { call, upsert, state, one } = setup();
  const source = (
    await upsert({
      name: 'api',
      url: 'https://supplier.example.org/feed',
      monitorMode: 'api_poll',
      monitorConfig: { inStockJsonPath: 'stock' },
    })
  ).source;
  supplier = async () => {
    await upsert({ id: source.id, costCents: 12345 });
    return Response.json({ stock: false });
  };
  await call('ai/sources/check', {}, ai, 409);
  assert.equal(state().active, 1);
  assert.equal(one('SELECT cost_cents FROM store_sku_sources').cost_cents, 12345);
  supplier = () => new Response('redirect', { status: 302, headers: { Location: 'https://example.org' } });
  const result = await call('ai/sources/check', {});
  assert.equal(result.checks[0].lastCheckStatus, 'error');
  assert.equal(state().active, 1);
});

test('MCP owner fallback requests review, stale proposals fail, monitor timeout aborts body processing', async (t) => {
  const { call, upsert, env, state, one } = setup();
  const source = (
    await upsert({
      name: 'api',
      url: 'https://supplier.example.org/item',
      monitorMode: 'api_poll',
      monitorConfig: { inStockJsonPath: 'stock' },
    })
  ).source;
  const original = state().price_cents;
  const response = await worker.fetch(
    new Request('https://shop.example.org/api/ai/reprice', {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner}`, 'X-Store-Require-Review': '1' },
      body: JSON.stringify({ skuId, priceCents: 1 }),
    }),
    env,
  );
  assert.equal(response.status, 202);
  assert.equal(state().price_cents, original);
  const { approvalId } = await response.json();
  await call('ai/reprice', { skuId, priceCents: original + 100 });
  await call(`admin/ai/approvals/${approvalId}/approve`, {}, owner, 409);
  assert.equal(one('SELECT status FROM store_ai_approvals WHERE id=?', approvalId).status, 'failed');
  assert.equal(state().price_cents, original + 100);
  let aborted = false,
    timeout;
  supplier = (_url, { signal }) =>
    new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () => {
        aborted = true;
        reject(Error());
      }),
    );
  const originalTimer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    if (ms === 8000) timeout = ms;
    return originalTimer(fn, ms === 8000 ? 1 : ms, ...args);
  });
  const result = await call('ai/sources/check', { sourceId: source.id });
  assert.ok(aborted);
  assert.equal(timeout, 8000);
  assert.equal(result.checks[0].lastCheckStatus, 'error');
  assert.equal(state().active, 1);
});

test('real manual refund, actual profit and dashboard, public contracts never serialize operations', async () => {
  const { upsert, call, one } = setup();
  const source = (await upsert({ name: 'secret-channel', costCents: 1245 })).source;
  const credentials = { contact: 'fixture@example.org', queryPassword: '5678' };
  const order = await call('store/manual', {
    skuId,
    quantity: 1,
    requestId: 'manual-order-fixture',
    ...credentials,
    accountInfo: 'fixture@example.org',
  });
  const { orderId } = order;
  await call(
    'admin/fulfill',
    {
      orderId,
      action: 'confirm_paid',
      requestId: 'test-confirm-fixture',
      note: '核款凭证已核实',
      receivedAmount: order.amount,
      channel: 'wechat',
      reference: 'ORDER123456',
    },
    owner,
  );
  const actual = await call(`ai/orders/${orderId}/sourcing-actual`, {
    sourceId: source.id,
    actualCostCents: 1100,
  });
  const profit = Math.round(order.amount * 100) - 1100;
  assert.equal(actual.actualSourcing.actualProfitCents, profit);
  const brief = await call('ai/brief');
  assert.equal(brief.today.actualProfitCents, profit);
  assert.equal(brief.last7Days.estimatedProfitCents, profit - 145);
  assert.equal(
    (await call('admin/products', undefined, owner)).products.find((p) => p.skuId === skuId).sources.length,
    1,
  );
  for (const item of [
    (await call('admin/console/orders', {}, owner)).orders[0],
    (await call('admin/console/order-detail', { orderId }, owner)).order,
  ]) {
    assert.equal(item.actualSourcing.actualCostCents, 1100);
    assert.equal(item.sources[0].id, source.id);
  }
  const pending = await call(
    'ai/approvals',
    { action: 'refund_order', targetId: orderId, reason: 'refund-fixture' },
    ai,
    202,
  );
  assert.equal(one('SELECT status FROM store_orders').status, 'PAID');
  const publicData = [
    order,
    await call('store/catalog'),
    await call('store/terms'),
    await call('health'),
    await call('store/checkout/member-check', { skuId: 'chatgpt-plus', quantity: 1, ...credentials }),
    await call('store/account/lookup', credentials),
    await call('store/lookup', { orderId, queryToken: order.queryToken }),
  ];
  for (const data of publicData) {
    const raw = JSON.stringify(data);
    assert.doesNotMatch(
      raw,
      /sources|sourcing|costCents|profit|margin|upstream|ai_ops|audit|approval|secret-channel|refund-fixture/i,
    );
    for (const secret of [ai, owner, pending.approvalId, source.id]) assert.ok(!raw.includes(secret));
  }
  await call(`admin/ai/approvals/${pending.approvalId}/approve`, {}, owner);
  assert.equal(one('SELECT status FROM store_orders').status, 'REFUNDED');
});
