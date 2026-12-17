#!/usr/bin/env node
/**
 * workers/alipay-store-api 真实 Wrangler 本地隔离联调测试
 * ---------------------------------------------------------------------------
 * 用真实 Cloudflare Workers 运行时（wrangler dev --local）和真实 D1/KV 本地持久化
 * 验证生产默认配置（无支付宝凭证、仅人工接单）下的完整链路：
 *   - 本地 D1 迁移 + KV 绑定 + 生产锁（禁用在线下单/演示支付/模拟支付）
 *   - 真实 HTTP 人工下单 → 查单 → 管理员核款 → 分派 → 完工 → 售后
 *   - 商家 CLI（tools/merchant-ops）真实接口联调、确认门禁与只读保护
 *   - 重复 requestId / 重放操作幂等、跨单复用冲突
 *   - 年卡（store-pro）核款后恢复会员凭证、会员价下单
 *   - 核款凭据强校验、重复支付流水拒绝、expectedAmount 校验、询价礼卡与年卡多份拒绝
 *   - 缺货补入后 start 重新分配、complete 禁止跳过 start、重复操作不多扣库存
 *   - 售后登记不撤权、部分/全额退款重放幂等且只撤权一次
 *   - 生产在线白名单逐项显式匹配（通配符无效、未确认 SKU 不依赖前端）
 *   - 旧 KV 待支付订单：旧管理接口不误到账、旧支付页不绕过生产锁
 *   - 重启 wrangler dev 后 D1/KV 数据与幂等结果保持
 *
 * 安全边界：
 *   - 只在临时沙箱目录复制 worker，替换占位绑定 ID；不写仓库、不写真实项目状态；
 *   - 只使用 `--local` 与 127.0.0.1，不登录 Cloudflare、不调用真实支付宝、不发起远程迁移；
 *   - 移除 Cloudflare 凭据环境变量；ADMIN_TOKEN 仅为本次运行随机生成的本地测试值。
 *
 * 运行：
 *   WRANGLER_BIN=/path/to/wrangler node workers/alipay-store-api/tests/wrangler-integration-test.mjs
 *   （也可用 workers/alipay-store-api 下 `npm run test:integration`，需已有可用 wrangler）
 * 可选环境变量：
 *   STORE_IT_TMP   沙箱父目录（默认系统临时目录）
 *   STORE_IT_KEEP  设为 1 时保留沙箱目录与 dev 日志便于排查
 * 未找到 wrangler 时打印跳过说明并以退出码 0 结束；测试失败退出码 1。
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const WORKER_DIR = path.resolve(TEST_DIR, '..');
const REPO_ROOT = path.resolve(WORKER_DIR, '..', '..');
const CLI_PATH = path.join(REPO_ROOT, 'tools', 'merchant-ops', 'cli.mjs');

const IS_WIN = process.platform === 'win32';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* -------------------------------------------------------------------------- */
/* 结果统计                                                                    */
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
    console.error(`        ${error && error.stack ? error.stack.split('\n').slice(0, 6).join('\n        ') : error}`);
  }
}

function section(title) {
  console.log(`\n== ${title} ==`);
}

/* -------------------------------------------------------------------------- */
/* 运行环境与进程工具                                                          */
/* -------------------------------------------------------------------------- */

const SENSITIVE_ENV_KEYS = [
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_API_KEY',
  'CLOUDFLARE_EMAIL',
  'CLOUDFLARE_API_USER_SERVICE_KEY',
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_ZONE_ID',
];

function baseEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const key of SENSITIVE_ENV_KEYS) delete env[key];
  return env;
}

function wranglerEnv(extra = {}) {
  return baseEnv({
    WRANGLER_SEND_METRICS: 'false',
    CI: '1',
    NO_COLOR: '1',
    ...extra,
  });
}

function commandFor(candidate, args) {
  if (typeof candidate !== 'string') {
    return { file: candidate.file, args: [...candidate.prefixArgs, ...args], shell: false };
  }
  if (candidate.endsWith('.js') || candidate.endsWith('.mjs') || candidate.endsWith('.cjs')) {
    return { file: process.execPath, args: [candidate, ...args], shell: false };
  }
  return { file: candidate, args, shell: IS_WIN };
}

function probe(command, env) {
  const res = spawnSync(command.file, ['--version'], {
    encoding: 'utf8',
    env,
    shell: command.shell,
  });
  return res.status === 0;
}

function resolveWrangler() {
  const env = wranglerEnv();
  const candidates = [];
  if (process.env.WRANGLER_BIN) candidates.push(process.env.WRANGLER_BIN);
  const binNames = IS_WIN ? ['wrangler.cmd', 'wrangler'] : ['wrangler'];
  for (const binName of binNames) {
    candidates.push(path.join(WORKER_DIR, 'node_modules', '.bin', binName));
    candidates.push(path.join(REPO_ROOT, 'node_modules', '.bin', binName));
  }

  for (const raw of candidates) {
    if (!raw || !fs.existsSync(raw)) continue;
    const base = path.basename(raw).toLowerCase();
    if (base === 'wrangler' || base === 'wrangler.cmd' || base === 'wrangler.ps1') {
      const jsEntry = path.join(path.dirname(raw), '..', 'wrangler', 'bin', 'wrangler.js');
      if (fs.existsSync(jsEntry)) {
        return { file: process.execPath, prefixArgs: [jsEntry], display: raw };
      }
    }
    if (/\.(m?js|cjs)$/i.test(raw)) {
      return { file: process.execPath, prefixArgs: [raw], display: raw };
    }
    const command = commandFor(raw, []);
    if (probe(command, env)) {
      return { file: raw, prefixArgs: [], display: raw };
    }
  }

  const bare = IS_WIN ? 'wrangler.cmd' : 'wrangler';
  if (probe(commandFor(bare, []), env)) {
    return { file: bare, prefixArgs: [], display: bare };
  }
  return null;
}

function runWranglerSync(wrangler, args, options = {}) {
  const command = commandFor(wrangler, args);
  const res = spawnSync(command.file, command.args, {
    cwd: options.cwd,
    env: wranglerEnv(options.env),
    encoding: 'utf8',
    shell: command.shell,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(
      `wrangler ${args.join(' ')} 失败（退出码 ${res.status}）\n--- stdout ---\n${res.stdout || ''}\n--- stderr ---\n${res.stderr || ''}`
    );
  }
  return res;
}

function readTail(filePath, maxLines = 60) {
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    return content.split('\n').slice(-maxLines).join('\n');
  } catch {
    return '（日志不可读）';
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function stopServer(ctx) {
  const child = ctx.server;
  ctx.server = null;
  if (!child || child.exitCode !== null) return;
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, 6000);
    child.once('exit', finish);
    if (IS_WIN) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        try {
          child.kill('SIGTERM');
        } catch {
          // 已退出
        }
      }
      setTimeout(() => {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // 已退出
        }
      }, 2500).unref();
    }
  });
}

async function startServer(ctx, wrangler, extraArgs = []) {
  const args = [
    'dev',
    '--local',
    '--ip',
    '127.0.0.1',
    '--port',
    String(ctx.port),
    '--persist-to',
    ctx.stateDir,
    '--show-interactive-dev-session=false',
    ...extraArgs,
  ];
  const command = commandFor(wrangler, args);
  const logPath = path.join(ctx.sandbox, 'dev.log');
  const out = fs.openSync(logPath, 'a');
  const child = spawn(command.file, command.args, {
    cwd: ctx.workerCopy,
    env: wranglerEnv(),
    stdio: ['ignore', out, out],
    shell: command.shell,
    detached: !IS_WIN,
  });
  child.once('error', () => {});
  fs.closeSync(out);
  ctx.server = child;
  ctx.devLog = logPath;
  await waitReady(ctx, child, logPath);
}

async function waitReady(ctx, child, logPath) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`wrangler dev 提前退出（退出码 ${child.exitCode}）\n${readTail(logPath)}`);
    }
    try {
      const res = await fetch(`${ctx.base}/api/health`, { signal: AbortSignal.timeout(1200) });
      if (res.ok) return;
    } catch {
      // 尚未就绪
    }
    await sleep(300);
  }
  throw new Error(`等待本地 Worker 就绪超时\n${readTail(logPath)}`);
}

/* -------------------------------------------------------------------------- */
/* HTTP 与 CLI 辅助                                                            */
/* -------------------------------------------------------------------------- */

async function httpRequest(ctx, method, route, { body, rawBody, headers = {}, admin = false } = {}) {
  const finalHeaders = { ...headers };
  if (body !== undefined) finalHeaders['Content-Type'] = 'application/json';
  if (admin) finalHeaders.Authorization = `Bearer ${ctx.adminToken}`;
  const res = await fetch(`${ctx.base}${route}`, {
    method,
    headers: finalHeaders,
    body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // 纯文本响应（如 notify 的 failure）
  }
  return { status: res.status, text, json, headers: res.headers };
}

function cliEnv(ctx, extra = {}) {
  const env = baseEnv({
    PUBLIC_STORE_API_BASE: ctx.base,
    STORE_ADMIN_TOKEN: ctx.adminToken,
    STORE_OPS_STATE: ctx.opsStatePath,
    STORE_OPS_OPERATOR: 'integration-test',
    ...extra,
  });
  delete env.ALIPAY_ADMIN_TOKEN;
  delete env.PUBLIC_PAYMENT_API_BASE;
  return env;
}

function runCli(ctx, args) {
  const res = spawnSync(process.execPath, [CLI_PATH, ...args], {
    encoding: 'utf8',
    env: cliEnv(ctx),
  });
  if (res.error) throw res.error;
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    // 非 JSON 输出（预览/人类可读）
  }
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '', json };
}

function assertNoSecrets(value, secrets, label) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of secrets) {
    assert.ok(secret && secret.length >= 8, `${label}: 测试秘密值无效`);
    assert.ok(!serialized.includes(secret), `${label}: 不应包含敏感值`);
  }
}

/* -------------------------------------------------------------------------- */
/* 沙箱与夹具                                                                  */
/* -------------------------------------------------------------------------- */

function legacyOrder(orderNo, mode, queryToken) {
  const now = new Date();
  const created = now.toISOString();
  const expires = new Date(now.getTime() + 15 * 60 * 1000).toISOString();
  return JSON.stringify({
    orderNo,
    queryToken,
    skuId: 'chatgpt-plus',
    skuName: 'ChatGPT Plus 官方月度代充',
    bizType: 'store',
    quantity: 1,
    unitPriceCents: 16800,
    amountCents: 16800,
    amount: '168.00',
    contact: '',
    isStorePro: false,
    status: 'PENDING',
    createdAt: created,
    expiresAt: expires,
    mode,
    payMethod: 'alipay_page_pay',
    returnUrl: `https://quceku.app/pay/result/?orderNo=${orderNo}`,
  });
}

function copyPath(source, destination) {
  const stat = fs.statSync(source);
  if (stat.isDirectory()) {
    fs.mkdirSync(destination, { recursive: true });
    for (const entry of fs.readdirSync(source)) {
      copyPath(path.join(source, entry), path.join(destination, entry));
    }
    return;
  }
  fs.copyFileSync(source, destination);
}

function prepareSandbox(baseTmp) {
  fs.mkdirSync(baseTmp, { recursive: true });
  const sandbox = fs.mkdtempSync(path.join(baseTmp, 'store-release-wrangler-it-'));
  const workerCopy = path.join(sandbox, 'worker');
  fs.mkdirSync(workerCopy, { recursive: true });
  for (const entry of ['src', 'migrations', 'wrangler.toml', 'package.json', 'tsconfig.json']) {
    const source = path.join(WORKER_DIR, entry);
    if (fs.existsSync(source)) {
      copyPath(source, path.join(workerCopy, entry));
    }
  }
  const tomlPath = path.join(workerCopy, 'wrangler.toml');
  let toml = fs.readFileSync(tomlPath, 'utf8');
  toml = toml
    .replaceAll('REPLACE_WITH_YOUR_KV_NAMESPACE_ID', '0123456789abcdef0123456789abcdef')
    .replaceAll('REPLACE_WITH_YOUR_D1_DATABASE_ID', '00000000-0000-0000-0000-000000000001');
  fs.writeFileSync(tomlPath, toml, 'utf8');

  const adminToken = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(path.join(workerCopy, '.dev.vars'), `ADMIN_TOKEN="${adminToken}"\n`, 'utf8');

  return {
    sandbox,
    workerCopy,
    stateDir: path.join(sandbox, 'state'),
    opsStatePath: path.join(sandbox, 'ops', 'state.json'),
    adminToken,
    base: '',
    port: 0,
    server: null,
    devLog: '',
    data: {},
  };
}

function kvPut(ctx, wrangler, key, value) {
  runWranglerSync(
    wrangler,
    ['kv', 'key', 'put', key, value, '--binding', 'STORE_KV', '--local', '--persist-to', ctx.stateDir],
    { cwd: ctx.workerCopy }
  );
}

/* -------------------------------------------------------------------------- */
/* 主流程                                                                      */
/* -------------------------------------------------------------------------- */

const wrangler = resolveWrangler();
if (!wrangler) {
  console.log(
    'SKIP: 未找到可用的 wrangler。请安装依赖或通过 WRANGLER_BIN=/path/to/wrangler 指定后重跑：\n' +
      '  WRANGLER_BIN=<wrangler> node workers/alipay-store-api/tests/wrangler-integration-test.mjs'
  );
  process.exit(0);
}

const keepSandbox = process.env.STORE_IT_KEEP === '1';
const baseTmp = process.env.STORE_IT_TMP || os.tmpdir();
const ctx = prepareSandbox(baseTmp);
const legacyProdToken = 'a'.repeat(48);
const legacyDemoToken = 'b'.repeat(48);
let exitCode = 0;

try {
  console.log(`Wrangler: ${wrangler.display}`);
  console.log(`沙箱目录: ${ctx.sandbox}`);

  // 1) 本地 D1 迁移
  runWranglerSync(
    wrangler,
    ['d1', 'migrations', 'apply', 'STORE_DB', '--local', '--persist-to', ctx.stateDir],
    { cwd: ctx.workerCopy }
  );

  // 2) 旧 KV 待支付夹具（仅本地隔离 KV）
  kvPut(ctx, wrangler, 'order:LEGACYIT001', legacyOrder('LEGACYIT001', 'production', legacyProdToken));
  kvPut(ctx, wrangler, 'order:LEGACYDEMO001', legacyOrder('LEGACYDEMO001', 'demo', legacyDemoToken));

  ctx.port = await freePort();
  ctx.base = `http://127.0.0.1:${ctx.port}`;
  await startServer(ctx, wrangler);
  console.log(`本地 Worker: ${ctx.base}`);

  const L = ctx.data;

  section('生产默认配置（无支付宝凭证、仅人工接单）');

  await test('健康检查显示生产锁、D1/KV 已绑定、在线收款关闭、模拟支付禁用', async () => {
    const res = await httpRequest(ctx, 'GET', '/api/health');
    assert.equal(res.status, 200);
    const health = res.json;
    assert.equal(health.ok, true);
    assert.equal(health.mode, 'production');
    assert.equal(health.paymentConfigured, false);
    assert.equal(health.store.dbConfigured, true);
    assert.equal(health.store.productionLock, true);
    assert.equal(health.store.simulationAllowed, false);
    assert.equal(health.store.memberDurationDays, 365);
    assert.deepEqual(health.store.online, {
      publicFlag: false,
      allowlistEnforced: true,
      confirmedSkus: [],
      enabled: false,
    });
    assertNoSecrets(health, [ctx.adminToken], '健康检查');
  });

  await test('人工模式拒绝在线下单、演示确认与旧模拟支付', async () => {
    const online = await httpRequest(ctx, 'POST', '/api/orders/create', {
      body: { skuId: 'chatgpt-plus', quantity: 1, isStorePro: false },
    });
    assert.equal(online.status, 403);
    assert.equal(online.json.code, 'ONLINE_SKU_NOT_CONFIRMED');

    const demo = await httpRequest(ctx, 'POST', '/api/orders/demo-confirm', {
      body: { orderNo: 'LEGACYIT001', token: legacyProdToken },
    });
    assert.equal(demo.status, 403);
    assert.equal(demo.json.code, 'DEMO_DISABLED');

    const mockPay = await httpRequest(ctx, 'POST', '/api/orders/mock-pay', {
      body: { orderNo: 'LEGACYIT001' },
    });
    assert.equal(mockPay.status, 404);
    assert.equal(mockPay.json.code, 'MOCK_DISABLED');

    const demoPayPage = await httpRequest(
      ctx,
      'GET',
      `/api/orders/pay?orderNo=LEGACYDEMO001&token=${legacyDemoToken}`
    );
    assert.equal(demoPayPage.status, 403);
    assert.equal(demoPayPage.json.code, 'DEMO_DISABLED');

    const prodPayPage = await httpRequest(
      ctx,
      'GET',
      `/api/orders/pay?orderNo=LEGACYIT001&token=${legacyProdToken}`
    );
    assert.equal(prodPayPage.status, 503);
    assert.equal(prodPayPage.json.code, 'PAYMENT_NOT_CONFIGURED');
  });

  await test('旧 KV 待支付单：废签名通知、补发、退款与查单均不误到账', async () => {
    const notify = await httpRequest(ctx, 'POST', '/api/alipay/notify', {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      rawBody: new URLSearchParams({
        out_trade_no: 'LEGACYIT001',
        trade_status: 'TRADE_SUCCESS',
        total_amount: '168.00',
        sign: 'invalid',
        sign_type: 'RSA2',
      }).toString(),
    });
    assert.equal(notify.status, 400);
    assert.equal(notify.text.trim(), 'failure');

    const fulfill = await httpRequest(ctx, 'POST', '/api/admin/orders/fulfill', {
      admin: true,
      body: { orderNo: 'LEGACYIT001' },
    });
    assert.equal(fulfill.status, 409);
    assert.equal(fulfill.json.code, 'ORDER_NOT_PAID');

    const refund = await httpRequest(ctx, 'POST', '/api/admin/orders/refund', {
      admin: true,
      body: { orderNo: 'LEGACYIT001', refundAmount: '168.00', outRequestNo: 'RF-IT-LEGACY-1' },
    });
    assert.equal(refund.status, 409);
    assert.equal(refund.json.code, 'ORDER_NOT_REFUNDABLE');

    const status = await httpRequest(
      ctx,
      'GET',
      `/api/orders/status?orderNo=LEGACYIT001&token=${legacyProdToken}`
    );
    assert.equal(status.status, 200);
    assert.equal(status.json.status, 'PENDING');
  });

  section('人工下单、查单与商家 CLI 操作');

  await test('人工下单返回待核款订单，requestId 幂等且冲突可识别', async () => {
    const first = await httpRequest(ctx, 'POST', '/api/store/manual', {
      body: { skuId: 'chatgpt-plus', quantity: 1, requestId: 'it-manual-001' },
    });
    assert.equal(first.status, 200);
    assert.match(first.json.orderId, /^SO\d{14}[A-F0-9]{8}$/);
    assert.match(first.json.queryToken, /^[0-9a-f]{48}$/);
    assert.equal(first.json.amount, 168);
    assert.equal(first.json.status, 'PENDING');
    L.orderId = first.json.orderId;
    L.queryToken = first.json.queryToken;

    const replay = await httpRequest(ctx, 'POST', '/api/store/manual', {
      body: { skuId: 'chatgpt-plus', quantity: 1, requestId: 'it-manual-001' },
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.orderId, L.orderId);
    assert.equal(replay.json.queryToken, L.queryToken);
    assert.equal(replay.json.amount, 168);

    const conflict = await httpRequest(ctx, 'POST', '/api/store/manual', {
      body: { skuId: 'chatgpt-plus', quantity: 2, requestId: 'it-manual-001' },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.code, 'REQUEST_ID_CONFLICT');

    const missing = await httpRequest(ctx, 'POST', '/api/store/manual', {
      body: { skuId: 'chatgpt-plus', quantity: 1 },
    });
    assert.equal(missing.status, 400);

    const lookup = await httpRequest(ctx, 'POST', '/api/store/lookup', {
      body: { orderId: L.orderId, queryToken: L.queryToken },
    });
    assert.equal(lookup.status, 200);
    assert.deepEqual(lookup.json, {
      orderId: L.orderId,
      skuId: 'chatgpt-plus',
      quantity: 1,
      amount: 168,
      status: 'PENDING',
      fulfillmentStatus: 'UNFULFILLED',
    });
    assertNoSecrets(lookup.json, [L.queryToken], '公开查单');

    const wrongToken = await httpRequest(ctx, 'POST', '/api/store/lookup', {
      body: { orderId: L.orderId, queryToken: '0'.repeat(48) },
    });
    assert.equal(wrongToken.status, 403);

    const notFound = await httpRequest(ctx, 'POST', '/api/store/lookup', {
      body: { orderId: 'SO20990101000000ABCDEF', queryToken: '0'.repeat(48) },
    });
    assert.equal(notFound.status, 404);
    assert.equal(notFound.json.code, 'ORDER_NOT_FOUND');
  });

  await test('商家 CLI 只读命令可用且不落本地状态，未核款禁止分派', async () => {
    const lookup = runCli(ctx, ['store', 'lookup', L.orderId, '--query-token', L.queryToken, '--json']);
    assert.equal(lookup.status, 0, lookup.stderr || lookup.stdout);
    assert.equal(lookup.json.orderId, L.orderId);
    assert.equal(lookup.json.status, 'PENDING');
    assert.equal(lookup.json.fulfillmentStatus, 'UNFULFILLED');
    assert.equal(lookup.json.queryToken, undefined);

    const list = runCli(ctx, ['orders', 'list', '--json']);
    assert.equal(list.status, 0, list.stderr || list.stdout);
    assert.ok(list.json.orders.some((order) => order.orderId === L.orderId));

    const detail = runCli(ctx, ['orders', 'get', L.orderId, '--json']);
    assert.equal(detail.status, 0, detail.stderr || detail.stdout);
    assert.equal(detail.json.order.orderId, L.orderId);

    assert.equal(fs.existsSync(ctx.opsStatePath), false, '只读命令不应创建本地状态文件');

    const startEarly = runCli(ctx, [
      'order',
      'start',
      L.orderId,
      '--assignee',
      '测试代充',
      '--channel',
      'manual',
      '--confirm',
      '--json',
    ]);
    assert.equal(startEarly.status, 1, '未核款不得分派');
    assert.equal(fs.existsSync(ctx.opsStatePath), false, '被拒绝的写操作不应落本地状态');

    const preview = runCli(ctx, [
      'order',
      'confirm-paid',
      L.orderId,
      '--received-amount',
      '168',
      '--method',
      'alipay',
      '--reference',
      'TX-IT-001',
      '--json',
    ]);
    assert.equal(preview.status, 2, '未带 --confirm 应仅预览');
    assert.equal(fs.existsSync(ctx.opsStatePath), false, '预览不应创建本地状态文件');

    const wrongAmount = runCli(ctx, [
      'order',
      'confirm-paid',
      L.orderId,
      '--received-amount',
      '100',
      '--method',
      'alipay',
      '--reference',
      'TX-IT-001',
      '--confirm',
      '--json',
    ]);
    assert.equal(wrongAmount.status, 1, '到账金额不一致必须拒绝');
    assert.equal(fs.existsSync(ctx.opsStatePath), false);
  });

  await test('管理员导入测试卡密后，CLI 核款→分派→完工→售后全链路成功', async () => {
    const stock = await httpRequest(ctx, 'POST', '/api/admin/stock/import', {
      admin: true,
      body: { skuId: 'chatgpt-plus', codes: ['IT-VOUCHER-CHATGPT-0001', 'IT-VOUCHER-CHATGPT-0002'] },
    });
    assert.equal(stock.status, 200);
    assert.equal(stock.json.added, 2);
    assert.equal(stock.json.duplicates, 0);
    assert.equal(stock.json.total, 2);

    const confirm = runCli(ctx, [
      'order',
      'confirm-paid',
      L.orderId,
      '--received-amount',
      '168',
      '--method',
      'alipay',
      '--reference',
      'TX-IT-001',
      '--note',
      '账单核对一致',
      '--confirm',
      '--json',
    ]);
    assert.equal(confirm.status, 0, confirm.stderr || confirm.stdout);
    assert.equal(confirm.json.server.status, 'PAID');
    assert.equal(confirm.json.server.fulfillmentStatus, 'PENDING_FULFILLMENT');
    assert.equal(confirm.json.server.voucherCode, 'IT-VOUCHER-CHATGPT-0001');
    assert.equal(confirm.json.server.idempotent, false);
    assert.equal(confirm.json.server.paidAmount, 168);
    assert.equal(confirm.json.server.tradeNo, 'TX-IT-001');
    assert.equal(confirm.json.server.paymentChannel, 'alipay');
    assert.equal(confirm.json.server.paymentReference, 'TX-IT-001');
    assert.equal(confirm.json.server.paymentConfirmedBy, 'admin');
    assert.ok(confirm.json.server.paymentConfirmedNote.includes('核对到账 ¥168.00'));
    assert.ok(confirm.json.server.paymentConfirmedNote.includes('账单核对一致'));
    assert.deepEqual(
      confirm.json.server.events.find((event) => event.action === 'confirm_paid').detail,
      {
        source: 'manual_reconciliation',
        channel: 'alipay',
        reference: 'TX-IT-001',
        tradeNo: 'TX-IT-001',
        receivedAmountCents: 16800,
        expectedAmountCents: 16800,
      }
    );
    L.confirmRequestId = confirm.json.requestId;

    assert.equal(fs.existsSync(ctx.opsStatePath), true, '写操作应保存本地状态');
    const state = JSON.parse(fs.readFileSync(ctx.opsStatePath, 'utf8'));
    const rec = state.orders[L.orderId];
    assert.equal(rec.paymentCheck.verified, true);
    assert.equal(rec.paymentCheck.receivedAmount, 168);
    assert.equal(rec.paymentCheck.method, 'alipay');
    assert.equal(rec.paymentCheck.reference, 'TX-IT-001');
    assertNoSecrets(state, [L.queryToken, ctx.adminToken], '商家本地状态');
    L.opsState = state;

    const lookup = await httpRequest(ctx, 'POST', '/api/store/lookup', {
      body: { orderId: L.orderId, queryToken: L.queryToken },
    });
    assert.equal(lookup.status, 200);
    assert.equal(lookup.json.status, 'PAID');
    assert.equal(lookup.json.fulfillmentStatus, 'PENDING_FULFILLMENT');
    assertNoSecrets(lookup.json, [L.queryToken, 'IT-VOUCHER-CHATGPT-0001'], '公开查单');

    const start = runCli(ctx, [
      'order',
      'start',
      L.orderId,
      '--assignee',
      '测试代充',
      '--channel',
      'manual',
      '--confirm',
      '--json',
    ]);
    assert.equal(start.status, 0, start.stderr || start.stdout);
    assert.equal(start.json.server.status, 'PAID');
    assert.equal(start.json.server.fulfillmentStatus, 'IN_PROGRESS');
    assert.equal(start.json.server.voucherCode, 'IT-VOUCHER-CHATGPT-0001');
    L.startRequestId = start.json.requestId;

    const complete = runCli(ctx, [
      'order',
      'complete',
      L.orderId,
      '--receipt',
      'REC-IT-001',
      '--note',
      '续费成功截图已存档',
      '--confirm',
      '--json',
    ]);
    assert.equal(complete.status, 0, complete.stderr || complete.stdout);
    assert.equal(complete.json.server.status, 'PAID');
    assert.equal(complete.json.server.fulfillmentStatus, 'COMPLETED');
    assert.equal(complete.json.server.voucherCode, 'IT-VOUCHER-CHATGPT-0001');
    L.completeRequestId = complete.json.requestId;

    const afterSale = runCli(ctx, [
      'order',
      'after-sale',
      L.orderId,
      '--type',
      'resend',
      '--reason',
      '用户反馈未到账',
      '--amount',
      '168',
      '--confirm',
      '--json',
    ]);
    assert.equal(afterSale.status, 0, afterSale.stderr || afterSale.stdout);
    assert.equal(afterSale.json.server.status, 'PAID');
    assert.equal(afterSale.json.server.fulfillmentStatus, 'AFTER_SALE');
    assert.match(afterSale.json.ticket.ticketId, /^AS-/);
    L.afterSaleTicketId = afterSale.json.ticket.ticketId;
    L.afterSaleRequestId = afterSale.json.requestId;

    const events = afterSale.json.server.events.map((event) => event.action);
    assert.deepEqual(events, [
      'create_manual',
      'confirm_paid',
      'voucher_issued',
      'start',
      'complete',
      'after_sale',
    ]);
    L.eventCount = events.length;

    const retry = runCli(ctx, [
      'order',
      'retry',
      L.orderId,
      L.afterSaleTicketId,
      '--confirm',
      '--json',
    ]);
    assert.equal(retry.status, 0, retry.stderr || retry.stdout);
    assert.equal(retry.json.alreadyDone, true);
  });

  await test('HTTP 重放操作幂等、跨单复用 requestId 冲突', async () => {
    const replayConfirm = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: {
        orderId: L.orderId,
        action: 'confirm_paid',
        note: '重放核款',
        requestId: L.confirmRequestId,
      },
    });
    assert.equal(replayConfirm.status, 200);
    assert.equal(replayConfirm.json.action, 'confirm_paid');
    assert.equal(replayConfirm.json.idempotent, true);
    assert.equal(replayConfirm.json.status, 'PAID');
    assert.equal(replayConfirm.json.fulfillmentStatus, 'AFTER_SALE');
    assert.equal(replayConfirm.json.events.length, L.eventCount);

    for (const [action, requestId] of [
      ['start', L.startRequestId],
      ['complete', L.completeRequestId],
      ['after_sale', L.afterSaleRequestId],
    ]) {
      const replay = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
        admin: true,
        body: { orderId: L.orderId, action, note: 'replay', requestId },
      });
      assert.equal(replay.status, 200, `${action} replay status`);
      assert.equal(replay.json.idempotent, true, `${action} replay idempotent`);
      assert.equal(replay.json.events.length, L.eventCount, `${action} replay 不应追加事件`);
    }

    const adminList = await httpRequest(ctx, 'POST', '/api/admin/orders', {
      admin: true,
      body: { orderId: L.orderId },
    });
    assert.equal(adminList.status, 200);
    assert.equal(adminList.json.orders.length, 1);
    assert.equal(adminList.json.orders[0].fulfillmentStatus, 'AFTER_SALE');
    assert.equal(adminList.json.orders[0].events.length, L.eventCount);

    const unauth = await httpRequest(ctx, 'POST', '/api/admin/orders', { body: {} });
    assert.equal(unauth.status, 401);
    assert.equal(unauth.json.code, 'UNAUTHORIZED');

    const badStatus = await httpRequest(ctx, 'POST', '/api/admin/orders', {
      admin: true,
      body: { status: 'NOPE' },
    });
    assert.equal(badStatus.status, 400);
    assert.equal(badStatus.json.code, 'INVALID_STATUS');
  });

  section('年卡恢复与会员价');

  await test('年卡人工单核款生效，订单凭据与 memberProof 均可恢复会员', async () => {
    const created = await httpRequest(ctx, 'POST', '/api/store/manual', {
      body: { skuId: 'store-pro', quantity: 1, requestId: 'it-pro-001' },
    });
    assert.equal(created.status, 200);
    assert.equal(created.json.amount, 99);
    assert.equal(created.json.status, 'PENDING');
    L.proOrderId = created.json.orderId;
    L.proToken = created.json.queryToken;

    const conflict = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: {
        orderId: L.proOrderId,
        action: 'confirm_paid',
        note: '跨单复用',
        requestId: L.confirmRequestId,
      },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.code, 'REQUEST_ID_CONFLICT');

    const confirm = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: {
        orderId: L.proOrderId,
        action: 'confirm_paid',
        note: '年卡核对到账',
        receivedAmount: 99,
        channel: 'wechat',
        reference: 'IT-PRO-PAY-001',
        requestId: 'it-confirm-pro-001',
      },
    });
    assert.equal(confirm.status, 200, JSON.stringify(confirm.json));
    assert.equal(confirm.json.status, 'PAID');
    assert.equal(confirm.json.fulfillmentStatus, 'COMPLETED');
    assert.equal(confirm.json.paidAmount, 99);
    assert.equal(confirm.json.tradeNo, 'IT-PRO-PAY-001');
    assert.equal(confirm.json.paymentChannel, 'wechat');
    assert.equal(confirm.json.paymentReference, 'IT-PRO-PAY-001');
    assert.equal(confirm.json.idempotent, false);
    assert.ok(confirm.json.events.some((event) => event.action === 'membership_granted'));

    const member = await httpRequest(ctx, 'POST', '/api/store/member', {
      body: { orderId: L.proOrderId, queryToken: L.proToken },
    });
    assert.equal(member.status, 200);
    assert.equal(member.json.active, true);
    assert.ok(member.json.expiresAt);
    const expectedMs = 365 * 24 * 60 * 60 * 1000;
    const actualMs = Date.parse(member.json.expiresAt) - Date.now();
    assert.ok(
      Math.abs(actualMs - expectedMs) < 10 * 60 * 1000,
      `年卡有效期应约为 365 天，实际差值 ${actualMs - expectedMs}ms`
    );
    L.proExpiresAt = member.json.expiresAt;

    const proof = `${L.proOrderId}.${L.proToken}`;
    const byProof = await httpRequest(ctx, 'POST', '/api/store/member', {
      body: { memberProof: proof },
    });
    assert.equal(byProof.status, 200);
    assert.equal(byProof.json.active, true);
    assert.equal(byProof.json.expiresAt, L.proExpiresAt);

    const cliMember = runCli(ctx, ['store', 'member', L.proOrderId, '--member-proof', proof, '--json']);
    assert.equal(cliMember.status, 0, cliMember.stderr || cliMember.stdout);
    assert.equal(cliMember.json.active, true);
    assert.equal(cliMember.json.expiresAt, L.proExpiresAt);

    const wrong = await httpRequest(ctx, 'POST', '/api/store/member', {
      body: { orderId: L.proOrderId, queryToken: '0'.repeat(48) },
    });
    assert.equal(wrong.status, 403);

    const nonMember = await httpRequest(ctx, 'POST', '/api/store/member', {
      body: { orderId: L.orderId, queryToken: L.queryToken },
    });
    assert.equal(nonMember.status, 400);
    assert.equal(nonMember.json.code, 'NOT_MEMBERSHIP_ORDER');

    const memberPriced = await httpRequest(ctx, 'POST', '/api/store/manual', {
      body: {
        skuId: 'chatgpt-plus',
        quantity: 1,
        requestId: 'it-member-price-001',
        memberProof: proof,
      },
    });
    assert.equal(memberPriced.status, 200);
    assert.equal(memberPriced.json.amount, 138, '有效会员凭证应按会员价 138 元计价');
    L.memberPricedOrderId = memberPriced.json.orderId;
    L.memberPricedToken = memberPriced.json.queryToken;

    const invalidProof = await httpRequest(ctx, 'POST', '/api/store/manual', {
      body: {
        skuId: 'chatgpt-plus',
        quantity: 1,
        requestId: 'it-member-price-002',
        memberProof: 'bad.proof',
      },
    });
    assert.equal(invalidProof.status, 403);
    assert.equal(invalidProof.json.code, 'INVALID_MEMBER_PROOF');
  });

  await test('未核款年卡订单不生效，非会员价下单不受影响', async () => {
    const pendingPro = await httpRequest(ctx, 'POST', '/api/store/manual', {
      body: { skuId: 'store-pro', quantity: 1, requestId: 'it-pro-unpaid-001' },
    });
    assert.equal(pendingPro.status, 200);
    L.pendingProOrderId = pendingPro.json.orderId;
    L.pendingProToken = pendingPro.json.queryToken;

    const member = await httpRequest(ctx, 'POST', '/api/store/member', {
      body: { orderId: L.pendingProOrderId, queryToken: L.pendingProToken },
    });
    assert.equal(member.status, 200);
    assert.equal(member.json.active, false);
    assert.equal(member.json.expiresAt, null);
  });

  section('核款凭据、expectedAmount、缺货分派与退款撤权');

  await test('人工下单 expectedAmount 校验、核款凭据强校验并防重复流水', async () => {
    const badExpected = await httpRequest(ctx, 'POST', '/api/store/manual', {
      body: { skuId: 'chatgpt-plus', quantity: 1, requestId: 'it-evidence-001', expectedAmount: '167.99' },
    });
    assert.equal(badExpected.status, 409);
    assert.equal(badExpected.json.code, 'EXPECTED_AMOUNT_MISMATCH');

    const invalidExpected = await httpRequest(ctx, 'POST', '/api/store/manual', {
      body: { skuId: 'chatgpt-plus', quantity: 1, requestId: 'it-evidence-bad', expectedAmount: 'abc' },
    });
    assert.equal(invalidExpected.status, 400);
    assert.equal(invalidExpected.json.code, 'INVALID_EXPECTED_AMOUNT');

    const created = await httpRequest(ctx, 'POST', '/api/store/manual', {
      body: { skuId: 'chatgpt-plus', quantity: 1, requestId: 'it-evidence-001', expectedAmount: '168.00' },
    });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    assert.equal(created.json.amount, 168);
    assert.equal(created.json.status, 'PENDING');
    const orderId = created.json.orderId;
    const queryToken = created.json.queryToken;

    const replayWrongExpected = await httpRequest(ctx, 'POST', '/api/store/manual', {
      body: { skuId: 'chatgpt-plus', quantity: 1, requestId: 'it-evidence-001', expectedAmount: 138 },
    });
    assert.equal(replayWrongExpected.status, 409);
    assert.equal(replayWrongExpected.json.code, 'EXPECTED_AMOUNT_MISMATCH');

    const baseConfirm = {
      orderId,
      action: 'confirm_paid',
      note: '人工对账',
      receivedAmount: 168,
      channel: 'wechat',
      reference: 'IT-EVIDENCE-001',
    };
    const invalidCases = [
      [{ ...baseConfirm, note: '', requestId: 'it-evidence-neg-note' }, 400, 'MISSING_PAYMENT_NOTE'],
      [
        { ...baseConfirm, receivedAmount: undefined, requestId: 'it-evidence-neg-amount' },
        400,
        'MISSING_RECEIVED_AMOUNT',
      ],
      [
        { ...baseConfirm, receivedAmount: 100, requestId: 'it-evidence-neg-mismatch' },
        409,
        'RECEIVED_AMOUNT_MISMATCH',
      ],
      [
        { ...baseConfirm, channel: undefined, requestId: 'it-evidence-neg-channel' },
        400,
        'MISSING_PAYMENT_CHANNEL',
      ],
      [
        { ...baseConfirm, reference: undefined, requestId: 'it-evidence-neg-reference' },
        400,
        'MISSING_PAYMENT_REFERENCE',
      ],
      [
        { ...baseConfirm, reference: 'TX-IT-001', requestId: 'it-evidence-neg-duplicate' },
        409,
        'PAYMENT_REFERENCE_DUPLICATE',
      ],
    ];
    for (const [body, status, code] of invalidCases) {
      const res = await httpRequest(ctx, 'POST', '/api/admin/fulfill', { admin: true, body });
      assert.equal(res.status, status, `${code}: ${JSON.stringify(res.json)}`);
      assert.equal(res.json.code, code);
    }

    const stillPending = await httpRequest(ctx, 'POST', '/api/store/lookup', {
      body: { orderId, queryToken },
    });
    assert.equal(stillPending.status, 200);
    assert.equal(stillPending.json.status, 'PENDING');
    assert.equal(stillPending.json.fulfillmentStatus, 'UNFULFILLED');

    const confirm = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: {
        ...baseConfirm,
        note: ' 人工对账一致 ',
        channel: ' wechat ',
        reference: ' IT-EVIDENCE-001 ',
        requestId: 'it-evidence-ok',
      },
    });
    assert.equal(confirm.status, 200, JSON.stringify(confirm.json));
    assert.equal(confirm.json.idempotent, false);
    assert.equal(confirm.json.status, 'PAID');
    assert.equal(confirm.json.fulfillmentStatus, 'PENDING_FULFILLMENT');
    assert.equal(confirm.json.voucherCode, 'IT-VOUCHER-CHATGPT-0002');
    assert.equal(confirm.json.paidAmount, 168);
    assert.equal(confirm.json.tradeNo, 'IT-EVIDENCE-001');
    assert.equal(confirm.json.paymentChannel, 'wechat');
    assert.equal(confirm.json.paymentReference, 'IT-EVIDENCE-001');
    assert.equal(confirm.json.paymentConfirmedBy, 'admin');
    assert.equal(confirm.json.paymentConfirmedNote, '人工对账一致');
    assert.deepEqual(
      confirm.json.events.find((event) => event.action === 'confirm_paid').detail,
      {
        source: 'manual_reconciliation',
        channel: 'wechat',
        reference: 'IT-EVIDENCE-001',
        tradeNo: 'IT-EVIDENCE-001',
        receivedAmountCents: 16800,
        expectedAmountCents: 16800,
      }
    );
    const eventCount = confirm.json.events.length;

    const replay = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: { orderId, action: 'confirm_paid', note: '重放无需凭据字段', requestId: 'it-evidence-ok' },
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.idempotent, true);
    assert.equal(replay.json.events.length, eventCount);
    assert.equal(replay.json.paymentChannel, 'wechat');
    assert.equal(replay.json.paymentReference, 'IT-EVIDENCE-001');

    const earlyComplete = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: { orderId, action: 'complete', note: '跳过 start', requestId: 'it-evidence-complete-early' },
    });
    assert.equal(earlyComplete.status, 409);
    assert.equal(earlyComplete.json.code, 'INVALID_STATE');

    const afterEarly = await httpRequest(ctx, 'POST', '/api/admin/orders', {
      admin: true,
      body: { orderId },
    });
    assert.equal(afterEarly.status, 200);
    assert.equal(afterEarly.json.orders[0].fulfillmentStatus, 'PENDING_FULFILLMENT');
    assert.equal(afterEarly.json.orders[0].voucherCode, 'IT-VOUCHER-CHATGPT-0002');
    assert.equal(afterEarly.json.orders[0].events.length, eventCount);

    const start = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: { orderId, action: 'start', note: '开始代充', requestId: 'it-evidence-start' },
    });
    assert.equal(start.status, 200, JSON.stringify(start.json));
    assert.equal(start.json.fulfillmentStatus, 'IN_PROGRESS');
    assert.equal(start.json.voucherCode, 'IT-VOUCHER-CHATGPT-0002');

    const duplicateStart = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: { orderId, action: 'start', note: '重复分派', requestId: 'it-evidence-start-dup' },
    });
    assert.equal(duplicateStart.status, 409);
    assert.equal(duplicateStart.json.code, 'INVALID_STATE');

    const complete = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: { orderId, action: 'complete', note: '代充完成', requestId: 'it-evidence-complete' },
    });
    assert.equal(complete.status, 200, JSON.stringify(complete.json));
    assert.equal(complete.json.fulfillmentStatus, 'COMPLETED');
    assert.equal(complete.json.voucherCode, 'IT-VOUCHER-CHATGPT-0002');

    const repeatComplete = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: { orderId, action: 'complete', note: '重复完工', requestId: 'it-evidence-complete-dup' },
    });
    assert.equal(repeatComplete.status, 409);
    assert.equal(repeatComplete.json.code, 'ALREADY_COMPLETED');

    const stockSummary = await httpRequest(ctx, 'GET', '/api/admin/stock/summary', { admin: true });
    assert.equal(stockSummary.status, 200);
    const chatgptStock = stockSummary.json.stocks.find((item) => item.skuId === 'chatgpt-plus');
    assert.equal(chatgptStock.remaining, 0, '重复 start/complete 不应多扣库存');
  });

  await test('询价礼卡与年卡多份拒绝，缺货核款转待补发且补入后 start 重新分配', async () => {
    const annualQty2 = await httpRequest(ctx, 'POST', '/api/store/manual', {
      body: { skuId: 'store-pro', quantity: 2, requestId: 'it-pro-qty2' },
    });
    assert.equal(annualQty2.status, 400);
    assert.equal(annualQty2.json.code, 'INVALID_QUANTITY');

    for (const [skuId, requestId] of [
      ['us-apple-gift', 'it-quote-us'],
      ['hk-apple-gift', 'it-quote-hk'],
    ]) {
      const quoted = await httpRequest(ctx, 'POST', '/api/store/manual', {
        body: { skuId, quantity: 1, requestId },
      });
      assert.equal(quoted.status, 400, `${skuId} 询价礼卡不得直接下单`);
      assert.equal(quoted.json.code, 'SKU_QUOTE_ONLY');
    }

    const created = await httpRequest(ctx, 'POST', '/api/store/manual', {
      body: { skuId: 'cursor-pro', quantity: 1, requestId: 'it-restock-001', expectedAmount: 140 },
    });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    assert.equal(created.json.amount, 140);
    const orderId = created.json.orderId;

    const confirm = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: {
        orderId,
        action: 'confirm_paid',
        note: '缺货先核款',
        receivedAmount: 140,
        channel: 'bank',
        reference: 'IT-RESTOCK-001',
        requestId: 'it-restock-confirm',
      },
    });
    assert.equal(confirm.status, 200, JSON.stringify(confirm.json));
    assert.equal(confirm.json.status, 'PAID');
    assert.equal(confirm.json.fulfillmentStatus, 'WAIT_RESTOCK');
    assert.equal(confirm.json.paidAmount, 140);
    assert.equal(confirm.json.paymentChannel, 'bank');
    assert.equal(confirm.json.paymentReference, 'IT-RESTOCK-001');

    const startEmpty = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: { orderId, action: 'start', note: '未补货尝试开始', requestId: 'it-restock-start-empty' },
    });
    assert.equal(startEmpty.status, 409);
    assert.equal(startEmpty.json.code, 'STOCK_NOT_READY');

    const completeEmpty = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: { orderId, action: 'complete', note: '未补货直接完工', requestId: 'it-restock-complete-empty' },
    });
    assert.equal(completeEmpty.status, 409);
    assert.equal(completeEmpty.json.code, 'INVALID_STATE');

    const imported = await httpRequest(ctx, 'POST', '/api/admin/stock/import', {
      admin: true,
      body: { skuId: 'cursor-pro', codes: ['IT-VOUCHER-CURSOR-0001'] },
    });
    assert.equal(imported.status, 200);
    assert.equal(imported.json.added, 1);

    const completeBeforeStart = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: {
        orderId,
        action: 'complete',
        note: '补货后仍不得跳过 start',
        requestId: 'it-restock-complete-skip',
      },
    });
    assert.equal(completeBeforeStart.status, 409);
    assert.equal(completeBeforeStart.json.code, 'INVALID_STATE');

    const beforeStart = await httpRequest(ctx, 'POST', '/api/admin/orders', {
      admin: true,
      body: { orderId },
    });
    assert.equal(beforeStart.status, 200);
    assert.equal(beforeStart.json.orders[0].fulfillmentStatus, 'WAIT_RESTOCK');
    assert.equal(beforeStart.json.orders[0].voucherCode, undefined);

    const start = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: { orderId, action: 'start', note: '补货后重新分配', requestId: 'it-restock-start-ok' },
    });
    assert.equal(start.status, 200, JSON.stringify(start.json));
    assert.equal(start.json.fulfillmentStatus, 'IN_PROGRESS');
    assert.equal(start.json.voucherCode, 'IT-VOUCHER-CURSOR-0001');
    assert.equal(
      start.json.events.find((event) => event.action === 'start').detail?.reallocatedFromRestock,
      true
    );

    const startAgain = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: { orderId, action: 'start', note: '重复 start', requestId: 'it-restock-start-dup' },
    });
    assert.equal(startAgain.status, 409);
    assert.equal(startAgain.json.code, 'INVALID_STATE');

    const complete = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: { orderId, action: 'complete', note: '补货后完成', requestId: 'it-restock-complete-ok' },
    });
    assert.equal(complete.status, 200, JSON.stringify(complete.json));
    assert.equal(complete.json.fulfillmentStatus, 'COMPLETED');
    assert.equal(complete.json.voucherCode, 'IT-VOUCHER-CURSOR-0001');

    const stockSummary = await httpRequest(ctx, 'GET', '/api/admin/stock/summary', { admin: true });
    assert.equal(stockSummary.status, 200);
    const cursorStock = stockSummary.json.stocks.find((item) => item.skuId === 'cursor-pro');
    assert.equal(cursorStock.remaining, 0, '重复操作不应额外分配或残留库存');
  });

  await test('售后登记不撤权，部分/全额退款重放幂等且只撤权一次', async () => {
    const created = await httpRequest(ctx, 'POST', '/api/store/manual', {
      body: { skuId: 'store-pro', quantity: 1, requestId: 'it-pro-refund-001', expectedAmount: 99 },
    });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    assert.equal(created.json.amount, 99);
    const orderId = created.json.orderId;
    const queryToken = created.json.queryToken;

    const confirm = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: {
        orderId,
        action: 'confirm_paid',
        note: '年卡退款测试核款',
        receivedAmount: 99,
        channel: 'alipay',
        reference: 'IT-PRO-REFUND-PAY-001',
        requestId: 'it-pro-refund-confirm',
      },
    });
    assert.equal(confirm.status, 200, JSON.stringify(confirm.json));
    assert.equal(confirm.json.status, 'PAID');
    assert.equal(confirm.json.fulfillmentStatus, 'COMPLETED');
    assert.equal(confirm.json.member.active, true);

    const afterSale = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: { orderId, action: 'after_sale', note: '登记售后，不撤权', requestId: 'it-pro-refund-after' },
    });
    assert.equal(afterSale.status, 200, JSON.stringify(afterSale.json));
    assert.equal(afterSale.json.status, 'PAID');
    assert.equal(afterSale.json.fulfillmentStatus, 'AFTER_SALE');
    assert.equal(afterSale.json.member.active, true, '售后登记不等于撤权');
    assert.ok(!afterSale.json.events.some((event) => event.action === 'revoke_membership'));

    const memberAfterSale = await httpRequest(ctx, 'POST', '/api/store/member', {
      body: { orderId, queryToken },
    });
    assert.equal(memberAfterSale.status, 200);
    assert.equal(memberAfterSale.json.active, true);

    const partial = await httpRequest(ctx, 'POST', '/api/admin/orders/refund', {
      admin: true,
      body: { orderNo: orderId, refundAmount: '10.00', outRequestNo: 'IT-PRO-RF-001', reason: '部分退款' },
    });
    assert.equal(partial.status, 200, JSON.stringify(partial.json));
    assert.equal(partial.json.status, 'PAID');
    assert.equal(partial.json.refundAmount, '10.00');
    assert.equal(partial.json.refundedAmount, '10.00');
    assert.equal(partial.json.idempotent, undefined);

    const partialAgain = await httpRequest(ctx, 'POST', '/api/admin/orders/refund', {
      admin: true,
      body: {
        orderNo: orderId,
        refundAmount: '10.00',
        outRequestNo: 'IT-PRO-RF-001',
        reason: '重复提交部分退款',
      },
    });
    assert.equal(partialAgain.status, 200, JSON.stringify(partialAgain.json));
    assert.equal(partialAgain.json.idempotent, true);
    assert.equal(partialAgain.json.refundAmount, '10.00');
    assert.equal(partialAgain.json.refundedAmount, '10.00');
    assert.equal(partialAgain.json.status, 'PAID');

    const memberAfterPartial = await httpRequest(ctx, 'POST', '/api/store/member', {
      body: { orderId, queryToken },
    });
    assert.equal(memberAfterPartial.status, 200);
    assert.equal(memberAfterPartial.json.active, true);

    const full = await httpRequest(ctx, 'POST', '/api/admin/orders/refund', {
      admin: true,
      body: { orderNo: orderId, refundAmount: '89.00', outRequestNo: 'IT-PRO-RF-002', reason: '剩余退款' },
    });
    assert.equal(full.status, 200, JSON.stringify(full.json));
    assert.equal(full.json.status, 'REFUNDED');
    assert.equal(full.json.refundAmount, '89.00');
    assert.equal(full.json.refundedAmount, '99.00');
    assert.equal(full.json.remainingRefundable, '0.00');

    const memberAfterFull = await httpRequest(ctx, 'POST', '/api/store/member', {
      body: { orderId, queryToken },
    });
    assert.equal(memberAfterFull.status, 200);
    assert.equal(memberAfterFull.json.active, false);

    const adminAfterFull = await httpRequest(ctx, 'POST', '/api/admin/orders', {
      admin: true,
      body: { orderId },
    });
    assert.equal(adminAfterFull.status, 200);
    const view = adminAfterFull.json.orders[0];
    assert.equal(view.status, 'REFUNDED');
    assert.equal(view.fulfillmentStatus, 'AFTER_SALE');
    assert.equal(view.refundedAmount, 99);
    assert.equal(view.member.active, false);
    assert.ok(view.member.revokedAt);
    assert.equal(view.events.filter((event) => event.action === 'refund_partial').length, 1);
    assert.equal(view.events.filter((event) => event.action === 'refund').length, 1);
    assert.equal(view.events.filter((event) => event.action === 'revoke_membership').length, 1);
    const eventCountAfterFull = view.events.length;

    const fullAgain = await httpRequest(ctx, 'POST', '/api/admin/orders/refund', {
      admin: true,
      body: {
        orderNo: orderId,
        refundAmount: '89.00',
        outRequestNo: 'IT-PRO-RF-002',
        reason: '重复提交全额退款',
      },
    });
    assert.equal(fullAgain.status, 200, JSON.stringify(fullAgain.json));
    assert.equal(fullAgain.json.idempotent, true);
    assert.equal(fullAgain.json.status, 'REFUNDED');
    assert.equal(fullAgain.json.refundAmount, '89.00');
    assert.equal(fullAgain.json.refundedAmount, '99.00');

    const partialAfterFull = await httpRequest(ctx, 'POST', '/api/admin/orders/refund', {
      admin: true,
      body: {
        orderNo: orderId,
        refundAmount: '10.00',
        outRequestNo: 'IT-PRO-RF-001',
        reason: '全额后重放部分退款',
      },
    });
    assert.equal(partialAfterFull.status, 200, JSON.stringify(partialAfterFull.json));
    assert.equal(partialAfterFull.json.idempotent, true);
    assert.equal(partialAfterFull.json.status, 'REFUNDED');
    assert.equal(partialAfterFull.json.refundAmount, '10.00');
    assert.equal(partialAfterFull.json.refundedAmount, '99.00');

    const crossOrder = await httpRequest(ctx, 'POST', '/api/admin/orders/refund', {
      admin: true,
      body: {
        orderNo: L.pendingProOrderId,
        refundAmount: '1.00',
        outRequestNo: 'IT-PRO-RF-001',
        reason: '跨单复用退款请求号',
      },
    });
    assert.equal(crossOrder.status, 409);
    assert.equal(crossOrder.json.code, 'REQUEST_ID_CONFLICT');

    const afterRefund = await httpRequest(ctx, 'POST', '/api/admin/orders/refund', {
      admin: true,
      body: { orderNo: orderId, refundAmount: '1.00', outRequestNo: 'IT-PRO-RF-003', reason: '已退款新申请' },
    });
    assert.equal(afterRefund.status, 409);
    assert.equal(afterRefund.json.code, 'ORDER_NOT_REFUNDABLE');

    const adminFinal = await httpRequest(ctx, 'POST', '/api/admin/orders', {
      admin: true,
      body: { orderId },
    });
    assert.equal(adminFinal.status, 200);
    assert.equal(adminFinal.json.orders[0].events.length, eventCountAfterFull);
    assert.equal(
      adminFinal.json.orders[0].events.filter((event) => event.action === 'revoke_membership').length,
      1
    );
  });

  section('重启持久化与生产锁强化');

  await test('重启 wrangler dev 后订单、年卡、事件与幂等结果保持', async () => {
    await stopServer(ctx);
    await startServer(ctx, wrangler);

    const lookup = await httpRequest(ctx, 'POST', '/api/store/lookup', {
      body: { orderId: L.orderId, queryToken: L.queryToken },
    });
    assert.equal(lookup.status, 200);
    assert.equal(lookup.json.status, 'PAID');
    assert.equal(lookup.json.fulfillmentStatus, 'AFTER_SALE');

    const pending = await httpRequest(ctx, 'POST', '/api/store/lookup', {
      body: { orderId: L.pendingProOrderId, queryToken: L.pendingProToken },
    });
    assert.equal(pending.status, 200);
    assert.equal(pending.json.status, 'PENDING');
    assert.equal(pending.json.fulfillmentStatus, 'UNFULFILLED');

    const member = await httpRequest(ctx, 'POST', '/api/store/member', {
      body: { orderId: L.proOrderId, queryToken: L.proToken },
    });
    assert.equal(member.status, 200);
    assert.equal(member.json.active, true);
    assert.equal(member.json.expiresAt, L.proExpiresAt);

    const memberPriced = await httpRequest(ctx, 'POST', '/api/store/lookup', {
      body: { orderId: L.memberPricedOrderId, queryToken: L.memberPricedToken },
    });
    assert.equal(memberPriced.status, 200);
    assert.equal(memberPriced.json.amount, 138);

    const adminList = await httpRequest(ctx, 'POST', '/api/admin/orders', {
      admin: true,
      body: { orderId: L.orderId },
    });
    assert.equal(adminList.status, 200);
    assert.equal(adminList.json.orders.length, 1);
    assert.equal(adminList.json.orders[0].events.length, L.eventCount);

    const replay = await httpRequest(ctx, 'POST', '/api/admin/fulfill', {
      admin: true,
      body: {
        orderId: L.orderId,
        action: 'confirm_paid',
        note: '重启后重放',
        requestId: L.confirmRequestId,
      },
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.idempotent, true);
    assert.equal(replay.json.events.length, L.eventCount);

    const legacyStatus = await httpRequest(
      ctx,
      'GET',
      `/api/orders/status?orderNo=LEGACYIT001&token=${legacyProdToken}`
    );
    assert.equal(legacyStatus.status, 200);
    assert.equal(legacyStatus.json.status, 'PENDING', '重启后旧 KV 待支付单仍不得变成已支付');
  });

  await test('强制注入 demo/mock 变量时生产锁仍生效（禁演示与在线）', async () => {
    await stopServer(ctx);
    await startServer(ctx, wrangler, ['--var', 'PAYMENT_MODE:demo', '--var', 'MOCK_MODE:true']);

    const health = await httpRequest(ctx, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.mode, 'production');
    assert.equal(health.json.store.productionLock, true);
    assert.equal(health.json.store.simulationAllowed, false);

    const demo = await httpRequest(ctx, 'POST', '/api/orders/demo-confirm', {
      body: { orderNo: 'LEGACYIT001', token: legacyProdToken },
    });
    assert.equal(demo.status, 403);
    assert.equal(demo.json.code, 'DEMO_DISABLED');

    const mockPay = await httpRequest(ctx, 'POST', '/api/orders/mock-pay', {
      body: { orderNo: 'LEGACYIT001' },
    });
    assert.equal(mockPay.status, 404);
    assert.equal(mockPay.json.code, 'MOCK_DISABLED');

    const online = await httpRequest(ctx, 'POST', '/api/orders/create', {
      body: { skuId: 'chatgpt-plus', quantity: 1 },
    });
    assert.equal(online.status, 403);
    assert.equal(online.json.code, 'ONLINE_SKU_NOT_CONFIRMED');

    const member = await httpRequest(ctx, 'POST', '/api/store/member', {
      body: { orderId: L.proOrderId, queryToken: L.proToken },
    });
    assert.equal(member.status, 200);
    assert.equal(member.json.active, true);
  });

  await test('生产白名单逐项显式匹配：通配符无效、未确认 SKU、询价礼卡与年卡多份被拒', async () => {
    await stopServer(ctx);
    await startServer(ctx, wrangler, [
      '--var',
      'STORE_ONLINE_CONFIRMED_SKUS:*,chatgpt-plus,us-apple-gift,store-pro,chatgpt-plus',
    ]);

    const health = await httpRequest(ctx, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.mode, 'production');
    assert.deepEqual(health.json.store.online.confirmedSkus, ['chatgpt-plus', 'us-apple-gift', 'store-pro']);
    assert.equal(health.json.store.online.allowlistEnforced, true);
    assert.equal(health.json.store.online.publicFlag, false);

    const unconfirmed = await httpRequest(ctx, 'POST', '/api/orders/create', {
      body: { skuId: 'claude-pro', quantity: 1 },
    });
    assert.equal(unconfirmed.status, 403);
    assert.equal(unconfirmed.json.code, 'ONLINE_SKU_NOT_CONFIRMED');

    const quoteOnly = await httpRequest(ctx, 'POST', '/api/orders/create', {
      body: { skuId: 'us-apple-gift', quantity: 1 },
    });
    assert.equal(quoteOnly.status, 400);
    assert.equal(quoteOnly.json.code, 'SKU_QUOTE_ONLY');

    const hkGift = await httpRequest(ctx, 'POST', '/api/orders/create', {
      body: { skuId: 'hk-apple-gift', quantity: 1 },
    });
    assert.equal(hkGift.status, 403);
    assert.equal(hkGift.json.code, 'ONLINE_SKU_NOT_CONFIRMED');

    const annualQty2 = await httpRequest(ctx, 'POST', '/api/orders/create', {
      body: { skuId: 'store-pro', quantity: 2 },
    });
    assert.equal(annualQty2.status, 400);
    assert.equal(annualQty2.json.code, 'INVALID_QUANTITY');

    const confirmedReachesPayment = await httpRequest(ctx, 'POST', '/api/orders/create', {
      body: { skuId: 'chatgpt-plus', quantity: 1 },
    });
    assert.equal(confirmedReachesPayment.status, 500);
    assert.equal(confirmedReachesPayment.json.code, 'PAYMENT_NOT_CONFIGURED');
    assert.equal(confirmedReachesPayment.json.ok, false);

    const confirmedAnnualReachesPayment = await httpRequest(ctx, 'POST', '/api/orders/create', {
      body: { skuId: 'store-pro', quantity: 1 },
    });
    assert.equal(confirmedAnnualReachesPayment.status, 500);
    assert.equal(confirmedAnnualReachesPayment.json.code, 'PAYMENT_NOT_CONFIGURED');
  });

  await test('生产模板回跳配置：仅 https://quceku.app，认可 /store/ 与 /pay/result/ 并拒绝其他来源', async () => {
    const health = await httpRequest(ctx, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.cors.configured, true);
    assert.deepEqual(health.json.cors.allowedOrigins, ['https://quceku.app']);
    assert.deepEqual(health.json.cors.returnUrlOrigins, ['https://quceku.app']);
    assert.equal(health.json.cors.returnUrlOriginsConfigured, true);
    assert.equal(health.json.cors.publicSiteUrl, 'https://quceku.app');

    // 生产模板已显式配置回跳白名单；通过 returnUrl 校验后因无支付宝凭证进入 PAYMENT_NOT_CONFIGURED
    for (const returnUrl of ['https://quceku.app/store/', 'https://quceku.app/pay/result/']) {
      const accepted = await httpRequest(ctx, 'POST', '/api/orders/create', {
        body: { skuId: 'chatgpt-plus', quantity: 1, returnUrl },
      });
      assert.equal(accepted.status, 500, `${returnUrl}: ${JSON.stringify(accepted.json)}`);
      assert.equal(accepted.json.code, 'PAYMENT_NOT_CONFIGURED');
    }

    const defaultReturn = await httpRequest(ctx, 'POST', '/api/orders/create', {
      body: { skuId: 'chatgpt-plus', quantity: 1 },
    });
    assert.equal(defaultReturn.status, 500, JSON.stringify(defaultReturn.json));
    assert.equal(defaultReturn.json.code, 'PAYMENT_NOT_CONFIGURED');

    const rejected = [
      'https://evil.example.com/pay/result/',
      'https://example.github.io/ecom-space/pay/result/',
      'http://localhost:4321/pay/result/',
      'http://quceku.app/store/',
      'https://quceku.app.evil.example.com/store/',
      'https://quceku.app@evil.example.com/store/',
    ];
    for (const returnUrl of rejected) {
      const res = await httpRequest(ctx, 'POST', '/api/orders/create', {
        body: { skuId: 'chatgpt-plus', quantity: 1, returnUrl },
      });
      assert.equal(res.status, 400, `${returnUrl}: ${JSON.stringify(res.json)}`);
      assert.equal(res.json.code, 'INVALID_RETURN_URL', returnUrl);
    }
  });

  await test('生产白名单仅配置通配符时等于空清单，全部在线 SKU 被拒', async () => {
    await stopServer(ctx);
    await startServer(ctx, wrangler, ['--var', 'STORE_ONLINE_CONFIRMED_SKUS:*']);

    const health = await httpRequest(ctx, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.mode, 'production');
    assert.deepEqual(health.json.store.online.confirmedSkus, []);
    assert.equal(health.json.store.online.allowlistEnforced, true);

    for (const skuId of ['chatgpt-plus', 'store-pro', 'us-apple-gift']) {
      const online = await httpRequest(ctx, 'POST', '/api/orders/create', {
        body: { skuId, quantity: 1 },
      });
      assert.equal(online.status, 403, `${skuId} 不得因 * 放行`);
      assert.equal(online.json.code, 'ONLINE_SKU_NOT_CONFIRMED');
    }
  });
} catch (error) {
  failed += 1;
  exitCode = 1;
  console.error('\n测试基础设施错误：');
  console.error(error && error.stack ? error.stack : error);
  if (ctx.devLog) console.error(`dev 日志尾部：\n${readTail(ctx.devLog)}`);
} finally {
  await stopServer(ctx);
  if (keepSandbox) {
    console.log(`已保留沙箱目录：${ctx.sandbox}`);
  } else {
    let lastError = null;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (!fs.existsSync(ctx.sandbox)) break;
      try {
        // 不用 force:true —— 它会把 Windows 上的 EBUSY/EPERM 一并吞掉，导致静默残留。
        fs.rmSync(ctx.sandbox, { recursive: true, maxRetries: 10, retryDelay: 300 });
      } catch (error) {
        lastError = error;
        // Windows 上 workerd 句柄释放略滞后，稍候重试整棵沙箱
        await sleep(400);
      }
    }
    if (IS_WIN && fs.existsSync(ctx.sandbox)) {
      // 个别 Windows/Node 组合下 fs.rmSync 会静默不删，交给 PowerShell 兜底一次。
      spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Remove-Item -LiteralPath $env:STORE_IT_CLEANUP_TARGET -Recurse -Force -ErrorAction SilentlyContinue',
        ],
        { env: { ...process.env, STORE_IT_CLEANUP_TARGET: ctx.sandbox }, stdio: 'ignore' }
      );
    }
    if (fs.existsSync(ctx.sandbox)) {
      const reason = lastError && lastError.code ? `${lastError.code}: ${lastError.message}` : '未知原因';
      console.error(`提示：沙箱目录暂未清理干净（${reason}），可稍后手动删除：${ctx.sandbox}`);
    }
  }
}

console.log(`\n通过 ${passed} 项，失败 ${failed} 项`);
if (failed > 0) {
  console.error('失败列表：');
  for (const failure of failures) console.error(`- ${failure.name}`);
  exitCode = 1;
}
process.exit(exitCode);
