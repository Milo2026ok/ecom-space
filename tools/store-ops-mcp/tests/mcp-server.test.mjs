import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const names =
  'brief orders_list order_detail order_record_actual_sourcing order_fulfill order_request_refund products_list product_upsert spu_add_sku sources_list source_upsert sources_check sources_feed_quotes reprice_by_margin stock_import approvals_list audit_logs_list inventory_adjust coupons_list coupon_upsert coupon_delete config_get config_update terms_get terms_update product_delete heartbeat heartbeats_list'
    .split(' ')
    .map((n) => 'store_' + n);
test('MCP stdio initialization, schemas, scoped HTTP requests, approval and secret safety', async (t) => {
  const token = crypto.randomUUID(),
    admin = crypto.randomUUID();
  const received = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    received.push({ url: req.url, headers: req.headers, method: req.method, body });
    const approve = req.url.endsWith('/approvals') || body.dryRun === false;
    res.writeHead(req.url.endsWith('/products') ? 500 : approve ? 202 : 200, {
      'Content-Type': 'application/json',
    });
    res.end(
      JSON.stringify({
        approvalId: approve ? 'pending-1' : undefined,
        token,
        headers: { Authorization: token },
        echo: `${token} ${admin}`,
      }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const env = {
    ...process.env,
    STORE_API_BASE: `http://127.0.0.1:${server.address().port}`,
    STORE_AI_TOKEN: token,
    STORE_ADMIN_TOKEN: admin,
  };
  delete env.STORE_OPS_ENV_FILE;
  delete env.STORE_MCP_ACTOR;
  const child = spawn(process.execPath, [fileURLToPath(new URL('../index.mjs', import.meta.url))], { env });
  let out = '',
    err = '';
  child.stdout.on('data', (v) => (out += v));
  child.stderr.on('data', (v) => (err += v));
  const send = (id, method, params = {}) =>
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  const call = (id, name, args = {}) => send(id, 'tools/call', { name: 'store_' + name, arguments: args });
  send(1, 'initialize', { protocolVersion: '2025-03-26' });
  send(undefined, 'notifications/initialized');
  send(2, 'ping');
  send(3, 'tools/list');
  call(4, 'brief');
  call(5, 'sources_check', { skuId: 'demo-sku' });
  const pricing = { skuIds: ['demo-sku'], targetMarginPct: 20 };
  call(6, 'reprice_by_margin', pricing);
  call(7, 'reprice_by_margin', { ...pricing, dryRun: false });
  call(8, 'order_request_refund', { orderId: 'ord-1', amountCents: 200 });
  call(9, 'products_list');
  call(10, 'brief', { token });
  call(11, 'sources_feed_quotes', { quotes: [{ skuId: 'demo-sku', invalid: true }] });
  call(12, 'source_upsert', { skuId: 'demo-sku', isPrimary: 'false' });
  call(14, 'inventory_adjust', { skuId: 'demo-sku', inventoryMode: 'quota', setQuota: 10 });
  call(15, 'inventory_adjust', { skuId: 'demo-sku', bogus: true });
  call(16, 'coupons_list');
  call(17, 'coupon_upsert', { code: 'SAVE10', title: '立减', discountType: 'fixed_cents', discountValue: 500 });
  call(18, 'coupon_delete', { code: 'SAVE10' });
  call(19, 'config_get');
  call(20, 'config_update', { lowStockThreshold: 5, notifyOnAiHeartbeat: true });
  call(21, 'config_update', { webhookUrl: 'https://example.invalid' });
  call(22, 'terms_get');
  call(23, 'terms_update', { termsTitle: '会员条款' });
  call(24, 'product_delete', { skuId: 'demo-sku' });
  call(25, 'heartbeat', { status: 'online', summary: '正常', timeoutMinutes: 90 });
  call(26, 'heartbeats_list', { actor: 'ai:demo' });
  call(27, 'product_upsert', { skuId: 'demo-sku', inventoryMode: 'quota', serviceQuota: 10 });
  send(13, 'unknown');
  child.stdin.end();
  const [code] = await once(child, 'close');
  assert.equal(code, 0);
  assert.ok(![token, admin].some((s) => (out + err).includes(s)));
  const replies = out
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.equal(replies.length, 27);
  const get = (id) => replies.find((r) => r.id === id);
  const data = (id) => JSON.parse(get(id).result.content[0].text);
  assert.equal(get(1).result.protocolVersion, '2025-03-26');
  assert.deepEqual(get(2).result, {});
  assert.deepEqual(
    get(3).result.tools.map((t) => t.name),
    names,
  );
  assert.ok(get(3).result.tools.every((t) => t.inputSchema.additionalProperties === false));
  assert.equal(received.length, 18);
  assert.ok(
    received.every(
      (r) =>
        r.headers['x-store-require-review'] === '1' &&
        r.headers.authorization === `Bearer ${token}` &&
        r.headers['x-ai-actor'] === 'ai:store-manager-dsh',
    ),
  );
  assert.equal(received[0].method, 'GET');
  assert.equal(received[0].url, '/api/ai/brief');
  assert.equal(data(4).httpStatus, 200);
  assert.equal(received[1].url, '/api/ai/sources/check');
  assert.equal(received[1].body.skuId, 'demo-sku');
  assert.equal(received[2].url, '/api/ai/reprice');
  assert.equal(received[2].body.dryRun, true);
  assert.equal(received[3].body.dryRun, false);
  assert.equal(data(7).httpStatus, 202);
  assert.equal(data(7).approvalId, 'pending-1');
  assert.equal(get(7).result.isError, false);
  assert.equal(received[4].url, '/api/ai/approvals');
  assert.equal(received[4].body.action, 'refund_order');
  assert.equal(data(8).httpStatus, 202);
  assert.equal(get(9).result.isError, true);
  for (const id of [10, 11, 12, 15, 21]) assert.equal(get(id).error.code, -32602);
  assert.equal(get(13).error.code, -32601);
  assert.equal(received[6].url, '/api/ai/inventory/adjust');
  assert.equal(received[6].body.inventoryMode, 'quota');
  assert.equal(received[7].url, '/api/ai/coupons');
  assert.equal(received[7].method, 'GET');
  assert.equal(received[8].url, '/api/ai/coupons/upsert');
  assert.equal(received[8].body.code, 'SAVE10');
  assert.equal(received[9].url, '/api/ai/coupons/delete');
  assert.equal(received[10].url, '/api/ai/config');
  assert.equal(received[10].method, 'GET');
  assert.equal(received[11].url, '/api/ai/config');
  assert.equal(received[11].body.lowStockThreshold, 5);
  assert.equal(received[12].url, '/api/ai/terms');
  assert.equal(received[12].method, 'GET');
  assert.equal(received[13].url, '/api/ai/terms');
  assert.equal(received[14].url, '/api/ai/products/delete');
  assert.equal(received[14].body.skuId, 'demo-sku');
  assert.equal(received[15].url, '/api/ai/heartbeat');
  assert.equal(received[15].body.status, 'online');
  assert.equal(received[16].url, '/api/ai/heartbeat?actor=ai%3Ademo');
  assert.equal(received[16].method, 'GET');
  assert.equal(received[17].url, '/api/ai/products/upsert');
  assert.equal(received[17].body.inventoryMode, 'quota');
  assert.equal(received[17].body.serviceQuota, 10);
  for (const id of [14, 16, 17, 18, 19, 20, 22, 23, 24, 25, 26, 27]) {
    assert.equal(get(id).result.isError, false);
    assert.equal(data(id).httpStatus, 200);
  }
});
