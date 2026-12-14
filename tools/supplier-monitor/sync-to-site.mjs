#!/usr/bin/env node
/**
 * 电商策库 · 零售价安全同步 CLI
 * ---------------------------------------------------------------------------
 * 用法：
 *   node tools/supplier-monitor/sync-to-site.mjs --input <sync.json> --dry-run
 *   node tools/supplier-monitor/sync-to-site.mjs --input <sync.json> --target <path>
 *   node tools/supplier-monitor/sync-to-site.mjs --input <sync.json> --worker-url <url> --admin-token <token>
 *
 * 安全保证：
 *   - 只接受由监控台导出的「脱敏前台同步 JSON」，若输入中出现 cost / margin /
 *     profit / supplier 等敏感字段直接拒绝（退出码 2）；
 *   - --dry-run 仅打印差异预览，不写任何文件、不发任何网络请求。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertNoSensitiveFields, formatCurrency, toNumber } from './pricing.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DEFAULT_TARGET_PATH = path.join(__dirname, 'runtime', 'store-catalog.json');

export function parseArgs(argv) {
  const args = {
    input: null,
    target: null,
    workerUrl: null,
    adminToken: null,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--dry-run') args.dryRun = true;
    else if (token === '--help' || token === '-h') args.help = true;
    else if (token === '--input' || token === '-i') args.input = argv[++i] || null;
    else if (token === '--target' || token === '-t') args.target = argv[++i] || null;
    else if (token === '--worker-url') args.workerUrl = argv[++i] || null;
    else if (token === '--admin-token' || token === '--token') args.adminToken = argv[++i] || null;
    else if (token.startsWith('--input=')) args.input = token.slice('--input='.length);
    else if (token.startsWith('--target=')) args.target = token.slice('--target='.length);
    else if (token.startsWith('--worker-url=')) args.workerUrl = token.slice('--worker-url='.length);
    else if (token.startsWith('--admin-token=')) args.adminToken = token.slice('--admin-token='.length);
    else throw new Error(`未知参数：${token}（使用 --help 查看用法）`);
  }
  return args;
}

function sanitizeText(value, maxLength = 300) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, maxLength);
}

/** 读取并严格校验脱敏同步 JSON */
export function loadAndValidateSync(inputPath) {
  if (!inputPath) throw new Error('缺少 --input <sync.json> 参数');
  const raw = fs.readFileSync(inputPath, 'utf8');
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new Error(`同步 JSON 解析失败：${error.message}`);
  }

  // 输入本身必须先通过脱敏校验，防止误把含成本价的内部文件推送到前台
  assertNoSensitiveFields(data);

  const products = Array.isArray(data)
    ? data
    : Array.isArray(data?.products)
      ? data.products
      : Array.isArray(data?.items)
        ? data.items
        : null;
  if (!products) {
    throw new Error('同步 JSON 缺少 products 数组');
  }

  const seen = new Set();
  const items = products.map((p, index) => {
    if (!p || typeof p !== 'object') throw new Error(`products[${index}] 不是对象`);
    const skuId = sanitizeText(p.skuId ?? p.id, 64);
    if (!skuId) throw new Error(`products[${index}] 缺少 skuId`);
    if (seen.has(skuId)) throw new Error(`products 中存在重复 skuId：${skuId}`);
    seen.add(skuId);

    const memberPrice = toNumber(p.memberPrice ?? p.price);
    const referencePrice = toNumber(p.referencePrice ?? p.referencePriceLabel);
    if (memberPrice === null || memberPrice <= 0) {
      throw new Error(`商品 ${skuId} 的 memberPrice 必须是大于 0 的数字`);
    }
    if (referencePrice === null || referencePrice <= 0) {
      throw new Error(`商品 ${skuId} 的 referencePrice 必须是大于 0 的数字`);
    }
    if (referencePrice < memberPrice) {
      throw new Error(`商品 ${skuId} 的 referencePrice 不应低于 memberPrice`);
    }

    const item = {
      skuId,
      name: sanitizeText(p.name, 120) || skuId,
      memberPrice: Math.round(memberPrice * 100) / 100,
      referencePrice: Math.round(referencePrice * 100) / 100,
      active: p.active !== false,
    };
    if (p.category) item.category = sanitizeText(p.category, 60);
    if (p.spec) item.spec = sanitizeText(p.spec, 160);
    if (p.delivery) item.delivery = sanitizeText(p.delivery, 80);
    if (p.instructions) item.instructions = sanitizeText(p.instructions, 300);
    if (Array.isArray(p.badges)) {
      const badges = p.badges.map((b) => sanitizeText(b, 40)).filter(Boolean).slice(0, 6);
      if (badges.length) item.badges = badges;
    }
    return item;
  });

  const payload = {
    schemaVersion: Number(data?.schemaVersion) || 1,
    source: sanitizeText(data?.source, 60) || 'supplier-monitor',
    generatedAt: sanitizeText(data?.generatedAt, 40) || new Date().toISOString(),
    currency: 'CNY',
    items,
  };
  assertNoSensitiveFields(payload);
  return payload;
}

/** 读取目标配置文件（不存在或为空时返回空列表） */
export function readTargetCatalog(targetPath) {
  if (!targetPath || !fs.existsSync(targetPath)) {
    return { exists: false, items: [] };
  }
  try {
    const data = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
    const items = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : Array.isArray(data?.products) ? data.products : [];
    return { exists: true, raw: data, items };
  } catch (error) {
    throw new Error(`目标配置 ${targetPath} 解析失败：${error.message}`);
  }
}

/** 生成人类可读的 diff 行与统计 */
export function diffCatalogs(oldItems, newItems) {
  const oldMap = new Map((oldItems || []).map((item) => [String(item.skuId ?? item.id ?? ''), item]));
  const newMap = new Map((newItems || []).map((item) => [item.skuId, item]));
  const lines = [];
  const stats = { added: 0, removed: 0, changed: 0, unchanged: 0 };

  for (const item of newItems || []) {
    const prev = oldMap.get(item.skuId);
    if (!prev) {
      stats.added += 1;
      lines.push(
        `+ 新增 ${item.skuId}（${item.name}）：会员价 ${formatCurrency(item.memberPrice)} / 参考价 ${formatCurrency(item.referencePrice)}`
      );
      continue;
    }
    const prevMember = toNumber(prev.memberPrice ?? prev.price);
    const prevRef = toNumber(prev.referencePrice);
    const prevName = sanitizeText(prev.name, 120);
    const changes = [];
    if (prevName && prevName !== item.name) changes.push(`名称「${prevName}」->「${item.name}」`);
    if (prevMember !== null && prevMember !== item.memberPrice) {
      changes.push(`会员价 ${formatCurrency(prevMember)} -> ${formatCurrency(item.memberPrice)}`);
    }
    if (prevRef !== null && prevRef !== item.referencePrice) {
      changes.push(`参考价 ${formatCurrency(prevRef)} -> ${formatCurrency(item.referencePrice)}`);
    }
    if (prev.active !== undefined && Boolean(prev.active) !== Boolean(item.active)) {
      changes.push(`上下架 ${prev.active ? '上架' : '下架'} -> ${item.active ? '上架' : '下架'}`);
    }
    if (changes.length > 0) {
      stats.changed += 1;
      lines.push(`~ 变更 ${item.skuId}：${changes.join('；')}`);
    } else {
      stats.unchanged += 1;
      lines.push(`= 不变 ${item.skuId}：${formatCurrency(item.memberPrice)} / ${formatCurrency(item.referencePrice)}`);
    }
  }
  for (const prev of oldItems || []) {
    const skuId = String(prev.skuId ?? prev.id ?? '');
    if (skuId && !newMap.has(skuId)) {
      stats.removed += 1;
      lines.push(`- 移除 ${skuId}（${sanitizeText(prev.name, 120)}）`);
    }
  }
  return { lines, stats };
}

export function writeTargetCatalog(targetPath, payload) {
  const output = {
    schemaVersion: payload.schemaVersion,
    source: payload.source,
    generatedAt: payload.generatedAt,
    syncedAt: new Date().toISOString(),
    currency: 'CNY',
    items: payload.items,
  };
  assertNoSensitiveFields(output);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
  return output;
}

function trimBaseUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

export async function pushToWorker(workerUrl, adminToken, payload) {
  if (!adminToken) {
    throw new Error('推送到 Worker 需要 --admin-token 或环境变量 ALIPAY_ADMIN_TOKEN');
  }
  const base = trimBaseUrl(workerUrl);
  let parsed;
  try {
    parsed = new URL(base);
  } catch {
    throw new Error(`无效的 --worker-url：${workerUrl}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('--worker-url 仅支持 http/https');
  }
  const response = await fetch(`${base}/api/admin/catalog/sync`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({
      items: payload.items,
      source: payload.source,
      syncedAt: new Date().toISOString(),
    }),
  });
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }
  if (!response.ok) {
    throw new Error(`Worker 返回 ${response.status}：${body?.error?.message || body?.error || text}`);
  }
  return body;
}

function printHelp() {
  const lines = [
    '电商策库 · 零售价安全同步 CLI',
    '',
    '用法：',
    '  node tools/supplier-monitor/sync-to-site.mjs --input <sync.json> --dry-run',
    '  node tools/supplier-monitor/sync-to-site.mjs --input <sync.json> --target <目标配置.json>',
    '  node tools/supplier-monitor/sync-to-site.mjs --input <sync.json> --worker-url <Worker地址> --admin-token <令牌>',
    '',
    '参数：',
    '  --input, -i <path>       监控台导出的脱敏前台同步 JSON（必填）',
    '  --dry-run                只预览差异，不写文件、不推送',
    '  --target, -t <path>      目标配置 JSON 路径（默认 tools/supplier-monitor/runtime/store-catalog.json）',
    '  --worker-url <url>       推送到 workers/alipay-store-api 的 /api/admin/catalog/sync',
    '  --admin-token <token>    管理员令牌（也可用环境变量 ALIPAY_ADMIN_TOKEN）',
    '  --help, -h               显示帮助',
  ];
  console.log(lines.join('\n'));
}

export async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(`[错误] ${error.message}`);
    return 1;
  }
  if (args.help) {
    printHelp();
    return 0;
  }
  if (!args.input) {
    console.error('[错误] 缺少 --input <sync.json> 参数');
    printHelp();
    return 1;
  }

  let payload;
  try {
    payload = loadAndValidateSync(args.input);
  } catch (error) {
    console.error(`[拒绝] ${error.message}`);
    return 2;
  }

  const targetPath = path.resolve(args.target || DEFAULT_TARGET_PATH);
  let oldCatalog;
  try {
    oldCatalog = readTargetCatalog(targetPath);
  } catch (error) {
    console.error(`[错误] ${error.message}`);
    return 1;
  }

  const diff = diffCatalogs(oldCatalog.items, payload.items);
  console.log(`输入文件：${path.resolve(args.input)}`);
  console.log(`脱敏校验：通过（未发现 cost / margin / profit / supplier 等敏感字段）`);
  console.log(`目标配置：${targetPath}${oldCatalog.exists ? '' : '（尚不存在，将新建）'}`);
  console.log(`商品数量：${payload.items.length}`);
  console.log('');
  console.log('差异预览：');
  if (diff.lines.length === 0) console.log('  （无商品）');
  else diff.lines.forEach((line) => console.log(`  ${line}`));
  console.log('');
  console.log(
    `统计：新增 ${diff.stats.added} / 变更 ${diff.stats.changed} / 移除 ${diff.stats.removed} / 不变 ${diff.stats.unchanged}`
  );

  if (args.dryRun) {
    console.log('');
    console.log('[dry-run] 仅预览，未写入任何文件，也未发起网络请求。');
    return 0;
  }

  try {
    if (args.workerUrl) {
      const token = args.adminToken || process.env.ALIPAY_ADMIN_TOKEN || '';
      const result = await pushToWorker(args.workerUrl, token, payload);
      console.log('');
      console.log(`[完成] 已推送 ${payload.items.length} 个商品到 Worker：${trimBaseUrl(args.workerUrl)}`);
      if (result?.synced !== undefined) console.log(`Worker 确认同步数量：${result.synced}`);
    } else {
      const written = writeTargetCatalog(targetPath, payload);
      console.log('');
      console.log(`[完成] 已写入 ${targetPath}（${written.items.length} 个脱敏商品）`);
    }
  } catch (error) {
    console.error(`[失败] ${error.message}`);
    return 1;
  }
  return 0;
}

const isDirectRun =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isDirectRun) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(`[失败] ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    });
}
