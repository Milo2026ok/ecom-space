#!/usr/bin/env node
/**
 * 批量生成电商策库（ecom-space）卡密与 Cloudflare KV Bulk JSON 导入文件
 * ------------------------------------------------------------------------
 * 用法示例：
 *   node scripts/generate-codes.mjs --count 20 --plan early-bird --max-redeems 15
 *   node scripts/generate-codes.mjs --count 50 --plan yearly --days 365 --out ./generated
 *
 * 生成文件：
 *   1. codes-plain-<timestamp>.txt  -> 发放给买家的明文卡密列表（请妥善保管，切勿提交到公开 Git 仓库）
 *   2. kv-bulk-<timestamp>.json     -> 直接用于 `npx wrangler kv bulk put kv-bulk-xxx.json --binding REDEEM_CODES`
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 剔除易混淆的 0/O/1/I

function parseArgs(argv) {
  const args = {
    count: 10,
    plan: 'early-bird',
    prefix: 'ECOM',
    maxRedeems: 15,
    days: 0, // 0 表示永久有效
    out: './generated',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const val = argv[i + 1];
    if (key === '--count' && val) {
      args.count = Math.max(1, Math.min(500, Number(val) || 10));
      i += 1;
    } else if (key === '--plan' && val) {
      args.plan = val;
      i += 1;
    } else if (key === '--prefix' && val) {
      args.prefix = val.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'ECOM';
      i += 1;
    } else if (key === '--max-redeems' && val) {
      args.maxRedeems = Math.max(1, Number(val) || 15);
      i += 1;
    } else if (key === '--days' && val) {
      args.days = Math.max(0, Number(val) || 0);
      i += 1;
    } else if (key === '--out' && val) {
      args.out = val;
      i += 1;
    }
  }
  return args;
}

function randomBlock(length = 4) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return out;
}

function generateCode(prefix) {
  return `${prefix}-${randomBlock(4)}-${randomBlock(4)}-${randomBlock(4)}`;
}

/**
 * 默认绑定的 R2 私有文件清单（部署前请确保与上传到 R2 的 objectKey 一致）
 */
const DEFAULT_FILES = [
  {
    id: 'job-hunter-ops-pkg',
    title: 'job-hunter-ops · 三平台求职巡检旗舰工程包',
    version: 'v1.0.0',
    roleLabel: '全 5 岗通用',
    filename: 'job-hunter-ops-v1.0.0.zip',
    objectKey: 'releases/job-hunter-ops-v1.0.0.zip',
    sizeLabel: 'R2 私有受控包',
    note: '含 11 脚本、8 份 SOP、onboarding.mjs --demo 与 self-test.mjs',
  },
  {
    id: 'ops-real-workbooks',
    title: '电商运营实盘带公式 Excel / 飞书原件合集',
    version: 'v2026.12',
    roleLabel: '01 电商运营',
    filename: 'ecom-ops-real-sheets-v2026.12.zip',
    objectKey: 'releases/ecom-ops-real-sheets-v2026.12.zip',
    sizeLabel: 'R2 私有受控包',
    note: '经实盘校验的带公式测算原件，后续新增同卡密同步获取',
  },
];

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);

  const planLabel =
    opts.plan === 'yearly'
      ? '年度会员 · 全 5 岗年度同步'
      : '早鸟永久买断 · 全 5 岗真货同步';

  const expiresAt =
    opts.days > 0
      ? new Date(now.getTime() + opts.days * 86400 * 1000).toISOString()
      : null;

  const generatedSet = new Set();
  while (generatedSet.size < opts.count) {
    generatedSet.add(generateCode(opts.prefix));
  }
  const codes = Array.from(generatedSet);

  const kvEntries = codes.map((code) => ({
    key: `code:${code}`,
    value: JSON.stringify({
      plan: opts.plan,
      planLabel,
      maxRedeems: opts.maxRedeems,
      redeemCount: 0,
      expiresAt,
      revoked: false,
      files: DEFAULT_FILES,
      createdAt: now.toISOString(),
    }),
  }));

  const outDir = path.resolve(process.cwd(), opts.out);
  fs.mkdirSync(outDir, { recursive: true });

  const plainPath = path.join(outDir, `codes-plain-${stamp}.txt`);
  const kvPath = path.join(outDir, `kv-bulk-${stamp}.json`);

  fs.writeFileSync(plainPath, codes.join('\n') + '\n', 'utf8');
  fs.writeFileSync(kvPath, JSON.stringify(kvEntries, null, 2) + '\n', 'utf8');

  console.log(`Generated ${codes.length} codes (${planLabel})`);
  console.log(`  Plain list : ${plainPath}`);
  console.log(`  KV bulk    : ${kvPath}`);
  console.log('');
  console.log('Next step (import into Cloudflare KV):');
  console.log(`  npx wrangler kv bulk put "${kvPath}" --binding REDEEM_CODES`);
}

main();
