#!/usr/bin/env node
/**
 * tools/supplier-monitor 自动化自测
 * 运行：node tools/supplier-monitor/self-test.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseUpstream } from './parser.mjs';
import {
  MIN_MARGIN_PCT,
  MAX_MARGIN_PCT,
  DEFAULT_TARGET_MARGIN_PCT,
  normalizeTargetMarginPct,
  getMinViablePrice,
  calcMarginPct,
  evaluateProducts,
  evaluateProduct,
  normalizeSettings,
  buildSyncPayload,
  buildWorkerCatalogItems,
  buildRestockList,
  assertNoSensitiveFields,
  applyWorkerStockSummary,
  SENSITIVE_KEY_PATTERN,
} from './pricing.mjs';
import { loadAndValidateSync, diffCatalogs } from './sync-to-site.mjs';
import { startServer } from './server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let passed = 0;
let failed = 0;
const failures = [];

function check(name, fn) {
  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      return result.then(
        () => {
          passed += 1;
          console.log(`  PASS  ${name}`);
        },
        (error) => {
          failed += 1;
          failures.push({ name, error });
          console.error(`  FAIL  ${name}\n        ${error.message}`);
        }
      );
    }
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    failed += 1;
    failures.push({ name, error });
    console.error(`  FAIL  ${name}\n        ${error.message}`);
  }
  return Promise.resolve();
}

function collectKeys(value, keys = []) {
  if (Array.isArray(value)) {
    value.forEach((item) => collectKeys(item, keys));
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      keys.push(key);
      collectKeys(child, keys);
    }
  }
  return keys;
}

async function run() {
  console.log('=== 模块 A：supplier-monitor 自测 ===');

  /* ------------------------------ 解析器测试 ------------------------------ */
  console.log('\n[1] 上游价目解析器');

  await check('解析 samples/upstream-sample.csv：6 条商品、表头中文映射正确', () => {
    const csv = fs.readFileSync(path.join(__dirname, 'samples', 'upstream-sample.csv'), 'utf8');
    const result = parseUpstream(csv);
    assert.equal(result.format, 'csv');
    assert.equal(result.items.length, 6);
    assert.equal(result.warnings.length, 0);
    const first = result.items[0];
    assert.equal(first.skuId, 'chatgpt-plus');
    assert.equal(first.name, 'ChatGPT Plus 官方月度代充');
    assert.equal(first.cost, 102);
    assert.equal(first.upstreamStock, 18);
    assert.equal(first.category, 'AI 订阅');
    const hk = result.items.find((i) => i.skuId === 'hk-apple-gift');
    assert.equal(hk.upstreamStock, 0);
    assert.equal(result.items.find((i) => i.skuId === 'cursor-pro').upstreamStock, 4);
  });

  await check('CSV 解析支持 BOM、引号内逗号、货币符号与英文表头', () => {
    const csv = [
      '﻿SKU,Product Name,Purchase Price,Stock',
      'demo-1,"Pro, Monthly Plan","¥1,299.50",12',
      'demo-2,Basic Plan,$58,充足',
      'demo-3,No Price Plan,--,3',
    ].join('\r\n');
    const result = parseUpstream(csv, { format: 'csv' });
    assert.equal(result.items.length, 2);
    assert.equal(result.items[0].skuId, 'demo-1');
    assert.equal(result.items[0].name, 'Pro, Monthly Plan');
    assert.equal(result.items[0].cost, 1299.5);
    assert.equal(result.items[0].upstreamStock, 12);
    assert.equal(result.items[1].cost, 58);
    assert.equal(result.items[1].upstreamStock, 999);
    assert.equal(result.skipped, 1);
    assert.ok(result.warnings.some((w) => w.includes('demo-3') || w.includes('No Price Plan')));
  });

  await check('CSV 无表头时按常见列顺序解析', () => {
    const csv = 'ChatGPT Plus,102,18\nClaude Pro,110,9';
    const result = parseUpstream(csv);
    assert.equal(result.format, 'csv');
    assert.equal(result.items.length, 2);
    assert.equal(result.items[0].name, 'ChatGPT Plus');
    assert.equal(result.items[0].cost, 102);
    assert.equal(result.items[0].upstreamStock, 18);
    assert.equal(result.items[1].cost, 110);
  });

  await check('JSON 数组解析：中英文字段、包装对象、数字与字符串库存', () => {
    const json = JSON.stringify({
      items: [
        { 商品编码: 'gpt', 商品名称: 'ChatGPT Plus', 进货价: '¥98.5', 库存: '7' },
        { sku: 'claude', name: 'Claude Pro', cost: 110, stock: 0 },
        { skuId: 'cursor', name: 'Cursor Pro', cost: '86元', upstreamStock: '充足' },
        { skuId: 'bad', name: 'Bad Row' },
      ],
    });
    const result = parseUpstream(json);
    assert.equal(result.format, 'json');
    assert.equal(result.items.length, 3);
    assert.equal(result.items[0].skuId, 'gpt');
    assert.equal(result.items[0].cost, 98.5);
    assert.equal(result.items[0].upstreamStock, 7);
    assert.equal(result.items[1].upstreamStock, 0);
    assert.equal(result.items[2].cost, 86);
    assert.equal(result.items[2].upstreamStock, 999);
    assert.equal(result.skipped, 1);
  });

  await check('纯文本解析：单行标签、分隔符、裸数字与分块写法', () => {
    const text = [
      '# 这是一条注释',
      'ChatGPT Plus 官方代充 进货价：¥102 库存：18',
      'Claude Pro | 110 | 9',
      'Cursor Pro 86元 库存 12',
      '美区 Apple ID 礼品卡 $10 / $25 / $50 ¥58 库存 25',
      '',
      '港区 Apple 礼品卡',
      '进货价 60',
      '库存：2',
    ].join('\n');
    const result = parseUpstream(text);
    assert.equal(result.format, 'text');
    assert.equal(result.items.length, 5);
    assert.equal(result.items[0].name, 'ChatGPT Plus 官方代充');
    assert.equal(result.items[0].cost, 102);
    assert.equal(result.items[0].upstreamStock, 18);
    assert.equal(result.items[1].name, 'Claude Pro');
    assert.equal(result.items[1].cost, 110);
    assert.equal(result.items[1].upstreamStock, 9);
    assert.equal(result.items[2].name, 'Cursor Pro');
    assert.equal(result.items[2].cost, 86);
    assert.equal(result.items[2].upstreamStock, 12);
    assert.equal(result.items[3].name, '美区 Apple ID 礼品卡 $10 / $25 / $50');
    assert.equal(result.items[3].cost, 58);
    assert.equal(result.items[3].upstreamStock, 25);
    assert.equal(result.items[4].name, '港区 Apple 礼品卡');
    assert.equal(result.items[4].cost, 60);
    assert.equal(result.items[4].upstreamStock, 2);
  });

  await check('纯文本解析：裸数字行“商品名 98 12”与缺价行告警', () => {
    const text = 'ChatGPT Plus 98 12\n无价商品\nClaude Pro 110 9';
    const result = parseUpstream(text, { format: 'text' });
    assert.equal(result.items.length, 2);
    assert.equal(result.items[0].cost, 98);
    assert.equal(result.items[0].upstreamStock, 12);
    assert.equal(result.items[1].cost, 110);
    assert.ok(result.warnings.some((w) => w.includes('无价商品')));
  });

  /* ------------------------------ 定价规则测试 ----------------------------- */
  console.log('\n[2] 定价与利润率红线');

  await check('默认目标毛利率 22%，强制锁定在 15% ~ 30%', () => {
    assert.equal(DEFAULT_TARGET_MARGIN_PCT, 22);
    assert.equal(MIN_MARGIN_PCT, 15);
    assert.equal(MAX_MARGIN_PCT, 30);
    assert.equal(normalizeTargetMarginPct(undefined).pct, 22);
    const low = normalizeTargetMarginPct(5);
    assert.equal(low.pct, 15);
    assert.equal(low.clamped, true);
    const high = normalizeTargetMarginPct(60);
    assert.equal(high.pct, 30);
    assert.equal(high.clamped, true);
    const inRange = normalizeTargetMarginPct(26);
    assert.equal(inRange.pct, 26);
    assert.equal(inRange.clamped, false);
    const invalid = normalizeTargetMarginPct('abc');
    assert.equal(invalid.pct, 22);
    assert.equal(invalid.valid, false);
  });

  await check('保底最低售价公式 = Math.ceil(cost / (1 - 0.15))', () => {
    for (const cost of [50, 86, 100, 102, 110, 129.99]) {
      assert.equal(getMinViablePrice(cost), Math.ceil(cost / (1 - 0.15)));
    }
    assert.equal(getMinViablePrice(100), 118);
    assert.equal(getMinViablePrice(0), 0);
  });

  await check('自动会员价保底 >= 目标毛利率，参考价落在 25% ~ 30%', () => {
    const settings = normalizeSettings({ targetMarginPct: 22 });
    for (const cost of [50, 86, 100, 102, 110, 299]) {
      const item = evaluateProduct({ skuId: 'x', name: 'X', cost, upstreamStock: 100 }, settings);
      assert.equal(item.memberPriceSource, 'target');
      assert.equal(item.memberPrice, Math.ceil(cost / (1 - 0.22)));
      assert.ok(item.memberMarginPct >= 22 - 1e-9, `member margin ${item.memberMarginPct} < 22`);
      assert.ok(item.referenceMarginPctActual >= 25 - 1e-9, `ref margin ${item.referenceMarginPctActual} < 25`);
      assert.ok(item.referenceMarginPctActual <= 30 + 1e-9, `ref margin ${item.referenceMarginPctActual} > 30`);
      assert.equal(item.memberProfit, item.memberPrice - cost);
      assert.ok(item.referencePrice >= item.memberPrice);
      assert.equal(item.belowFloor, false);
    }
  });

  await check('手动会员价低于 15% 触发红警并给出保底最低售价', () => {
    const item = evaluateProduct(
      { skuId: 'low', name: 'Low Price', cost: 100, manualPrice: 110, upstreamStock: 20 },
      { targetMarginPct: 22 }
    );
    assert.equal(item.memberPrice, 110);
    assert.equal(item.memberPriceSource, 'manual');
    assert.ok(item.memberMarginPct < 15);
    assert.equal(item.belowFloor, true);
    assert.equal(item.memberBelowFloor, true);
    assert.equal(item.status, 'ALERT_BELOW_FLOOR');
    assert.equal(item.minViablePrice, 118);
    assert.equal(item.minViablePrice, Math.ceil(100 / (1 - 0.15)));
    const alert = item.alerts.find((a) => a.code === 'MEMBER_BELOW_FLOOR');
    assert.ok(alert && alert.level === 'error');
    assert.ok(alert.message.includes('118'));
  });

  await check('手动价恰好为保底价 118 时毛利率 >= 15% 不触发红警', () => {
    const item = evaluateProduct(
      { skuId: 'edge', name: 'Edge', cost: 100, manualPrice: 118, upstreamStock: 20 },
      {}
    );
    assert.ok(Math.abs(item.memberMarginPct - 15.25) < 0.01);
    assert.equal(item.belowFloor, false);
    assert.equal(item.memberBelowFloor, false);
  });

  await check('折后价导致利润率 < 15% 同样触发红警', () => {
    const item = evaluateProduct(
      { skuId: 'disc', name: 'Discount', cost: 100, manualPrice: 139, discountPrice: 112, upstreamStock: 20 },
      {}
    );
    assert.equal(item.memberBelowFloor, false);
    assert.equal(item.discountBelowFloor, true);
    assert.equal(item.belowFloor, true);
    assert.equal(item.discountProfit, 12);
    assert.ok(item.discountMarginPct < 15);
    assert.ok(item.alerts.some((a) => a.code === 'DISCOUNT_BELOW_FLOOR'));
    assert.equal(item.minViablePrice, 118);
  });

  await check('按 SKU 覆盖目标毛利率，并遵守 15% ~ 30% 锁定区间', () => {
    const result = evaluateProducts(
      [
        { skuId: 'a', name: 'A', cost: 100, targetMarginPct: 30, upstreamStock: 20 },
        { skuId: 'b', name: 'B', cost: 100, targetMarginPct: 50, upstreamStock: 20 },
        { skuId: 'c', name: 'C', cost: 100, targetMarginPct: 5, upstreamStock: 20 },
        { skuId: 'd', name: 'D', cost: 100, upstreamStock: 20 },
      ],
      { targetMarginPct: 22 }
    );
    assert.equal(result.items[0].targetMarginPct, 30);
    assert.equal(result.items[0].memberPrice, Math.ceil(100 / 0.7));
    assert.ok(result.items[0].memberMarginPct >= 30);
    assert.equal(result.items[1].targetMarginPct, 30);
    assert.equal(result.items[1].targetMarginClamped, true);
    assert.ok(result.items[1].alerts.some((a) => a.code === 'TARGET_MARGIN_CLAMPED'));
    assert.equal(result.items[2].targetMarginPct, 15);
    assert.equal(result.items[2].memberPrice, Math.ceil(100 / 0.85));
    assert.equal(result.items[3].targetMarginPct, 22);
  });

  await check('成本为 0 的边界情况不产生 NaN / Infinity', () => {
    const item = evaluateProduct({ skuId: 'free', name: 'Free', cost: 0, upstreamStock: 10 }, {});
    assert.equal(item.minViablePrice, 0);
    assert.equal(item.memberPrice, 0);
    assert.equal(item.belowFloor, false);
    assert.ok(Number.isFinite(item.memberMarginPct));
    assert.equal(calcMarginPct(0, 0), 0);
  });

  /* ------------------------------ 库存预警测试 ----------------------------- */
  console.log('\n[3] 库存监控与补货清单');

  await check('库存 <= 阈值 5 标 NEED_RESTOCK，0 标 OUT_OF_STOCK，> 5 标 OK', () => {
    const products = [
      { skuId: 's6', name: 'S6', cost: 100, upstreamStock: 6 },
      { skuId: 's5', name: 'S5', cost: 100, upstreamStock: 5 },
      { skuId: 's0', name: 'S0', cost: 100, upstreamStock: 0 },
      { skuId: 'local-low', name: 'Local Low', cost: 100, upstreamStock: 100, localStock: 5 },
      { skuId: 'local-zero', name: 'Local Zero', cost: 100, upstreamStock: 100, localStock: 0 },
      { skuId: 'no-stock', name: 'No Stock', cost: 100 },
    ];
    const result = evaluateProducts(products, { restockThreshold: 5 });
    const map = Object.fromEntries(result.items.map((i) => [i.skuId, i]));
    assert.equal(map.s6.stockStatus, 'OK');
    assert.equal(map.s6.needRestock, false);
    assert.equal(map.s5.stockStatus, 'NEED_RESTOCK');
    assert.equal(map.s5.needRestock, true);
    assert.equal(map.s0.stockStatus, 'OUT_OF_STOCK');
    assert.equal(map.s0.inStock, false);
    assert.equal(map['local-low'].stockStatus, 'NEED_RESTOCK');
    assert.equal(map['local-low'].localStock, 5);
    assert.equal(map['local-zero'].stockStatus, 'OUT_OF_STOCK');
    assert.equal(map['local-zero'].inStock, false);
    assert.equal(map['no-stock'].stockStatus, 'UNKNOWN');
    assert.equal(map['no-stock'].inStock, false);
    assert.equal(map['no-stock'].needRestock, true);
    assert.equal(result.summary.needRestock, 5);
    assert.equal(result.summary.outOfStock, 2);
  });

  await check('阈值可配置（restockThreshold=3）：库存 4 不再告警', () => {
    const result = evaluateProducts(
      [
        { skuId: 'a', name: 'A', cost: 100, upstreamStock: 4 },
        { skuId: 'b', name: 'B', cost: 100, upstreamStock: 3 },
      ],
      { restockThreshold: 3 }
    );
    assert.equal(result.items[0].needRestock, false);
    assert.equal(result.items[1].needRestock, true);
  });

  await check('生成补货采购单（Markdown / CSV），只包含需补货商品', () => {
    const products = [
      { skuId: 'ok', name: '库存正常商品', cost: 100, upstreamStock: 20 },
      { skuId: 'low', name: '低库存商品', cost: 86, upstreamStock: 4 },
      { skuId: 'zero', name: '缺货商品', cost: 60, upstreamStock: 0 },
    ];
    const md = buildRestockList(products, { restockThreshold: 5 }, 'markdown');
    assert.ok(md.includes('# 待补货采购单'));
    assert.ok(md.includes('低库存商品'));
    assert.ok(md.includes('缺货商品'));
    assert.ok(!md.includes('库存正常商品'));
    assert.ok(md.includes('NEED_RESTOCK'));
    const csv = buildRestockList(products, { restockThreshold: 5 }, 'csv');
    const lines = csv.trim().split(/\r?\n/);
    assert.equal(lines.length, 3);
    assert.ok(lines[0].startsWith('SKU,商品名称,进货价'));
    assert.ok(lines.some((l) => l.startsWith('low,')));
    assert.ok(lines.some((l) => l.startsWith('zero,')));
    assert.ok(!csv.includes('库存正常商品'));
    // 低库存建议补货量 = threshold + 1 - 4 = 2；缺货 = 6
    assert.ok(lines.find((l) => l.startsWith('low,')).includes(',2,172'));
    assert.ok(lines.find((l) => l.startsWith('zero,')).includes(',6,360'));
  });

  await check('applyWorkerStockSummary 将 Worker 剩余卡密数映射为 localStock', () => {
    const products = [
      { skuId: 'chatgpt-plus', name: 'A', cost: 100, upstreamStock: 20 },
      { skuId: 'claude-pro', name: 'B', cost: 100, upstreamStock: 20 },
    ];
    const mapped = applyWorkerStockSummary(products, {
      stocks: [
        { skuId: 'chatgpt-plus', remaining: 0 },
        { skuId: 'unknown', remaining: 9 },
      ],
    });
    assert.equal(mapped[0].localStock, 0);
    assert.equal(mapped[1].localStock, undefined);
    assert.equal(products[0].localStock, undefined);
  });

  /* ------------------------------ 脱敏导出测试 ----------------------------- */
  console.log('\n[4] 脱敏导出安全守卫');

  await check('脱敏前台同步 JSON 绝不含 cost / margin / profit 等字段与成本数值', () => {
    const products = [
      {
        skuId: 'chatgpt-plus',
        name: 'ChatGPT Plus 官方月度代充',
        category: 'AI 订阅',
        spec: '个人自有官方账号',
        cost: 102.37,
        upstreamStock: 18,
        localStock: 4,
        targetMarginPct: 22,
        restockThreshold: 5,
        manualPrice: 138,
        supplier: '上游甲',
        profit: 35.63,
        secretToken: 'should-never-leak',
        extraNested: { purchasePrice: 102.37, marginPct: 25.8, note: 'hidden' },
      },
      {
        skuId: 'hk-apple-gift',
        name: '港区 Apple 礼品卡',
        cost: 60,
        upstreamStock: 0,
        localStock: 0,
      },
      {
        skuId: 'inactive-sku',
        name: '已下架商品',
        cost: 50,
        upstreamStock: 20,
        active: false,
      },
    ];
    const payload = buildSyncPayload(products, { targetMarginPct: 22 }, { generatedAt: '2026-01-01T00:00:00.000Z' });
    assert.equal(payload.schemaVersion, 1);
    assert.equal(payload.generatedAt, '2026-01-01T00:00:00.000Z');
    assert.equal(payload.products.length, 2);
    assert.ok(!payload.products.some((p) => p.skuId === 'inactive-sku'));

    const allowedKeys = new Set([
      'skuId', 'name', 'memberPrice', 'referencePrice', 'memberPriceLabel',
      'referencePriceLabel', 'inStock', 'availability', 'active', 'category',
      'spec', 'delivery', 'instructions', 'badges',
    ]);
    for (const product of payload.products) {
      for (const key of Object.keys(product)) {
        assert.ok(allowedKeys.has(key), `非白名单字段：${key}`);
        assert.ok(!SENSITIVE_KEY_PATTERN.test(key), `敏感字段：${key}`);
      }
    }
    const allKeys = collectKeys(payload);
    for (const key of allKeys) {
      assert.ok(!SENSITIVE_KEY_PATTERN.test(key), `导出结果含敏感字段：${key}`);
    }
    const serialized = JSON.stringify(payload);
    assert.ok(!serialized.includes('102.37'), '导出结果泄漏了成本数值');
    assert.ok(!serialized.includes('should-never-leak'));
    assert.ok(!serialized.includes('上游甲'));
    assert.equal(payload.products[0].memberPrice, 138);
    assert.equal(payload.products[0].referencePrice, Math.ceil(102.37 / (1 - 0.28)));
    assert.equal(payload.products[0].inStock, true);
    assert.equal(payload.products[0].availability, 'LOW_STOCK');
    assert.equal(payload.products[1].inStock, false);
    assert.equal(payload.products[1].availability, 'OUT_OF_STOCK');
    assert.ok(!('upstreamStock' in payload.products[0]));
    assert.ok(!('localStock' in payload.products[0]));
  });

  await check('assertNoSensitiveFields 对敏感字段（含嵌套）直接抛错', () => {
    assert.throws(() => assertNoSensitiveFields({ skuId: 'a', cost: 10 }), /敏感字段/);
    assert.throws(() => assertNoSensitiveFields({ products: [{ marginPct: 20 }] }), /敏感字段/);
    assert.throws(() => assertNoSensitiveFields({ nested: { supplierName: 'x' } }), /敏感字段/);
    assert.doesNotThrow(() =>
      assertNoSensitiveFields({ skuId: 'a', memberPrice: 138, referencePrice: 168, inStock: true })
    );
  });

  await check('Worker 推送目录同样严格脱敏', () => {
    const items = buildWorkerCatalogItems(
      [
        {
          skuId: 'chatgpt-plus',
          name: 'ChatGPT Plus',
          cost: 102,
          upstreamStock: 10,
          localStock: 8,
          manualPrice: 138,
          profit: 36,
        },
      ],
      { targetMarginPct: 22 }
    );
    assert.equal(items.length, 1);
    assert.deepEqual(
      Object.keys(items[0]).sort(),
      ['active', 'memberPrice', 'name', 'referencePrice', 'skuId']
    );
    assert.doesNotThrow(() => assertNoSensitiveFields(items));
  });

  /* ------------------------------ CLI 同步测试 ----------------------------- */
  console.log('\n[5] sync-to-site CLI 校验与差异预览');

  await check('sync-to-site 拒绝含 cost 字段的内部文件，dry-run diff 正确', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supplier-monitor-test-'));
    try {
      const dirtyPath = path.join(tmpDir, 'dirty.json');
      fs.writeFileSync(dirtyPath, JSON.stringify({ products: [{ skuId: 'a', name: 'A', memberPrice: 100, referencePrice: 120, cost: 80 }] }));
      assert.throws(() => loadAndValidateSync(dirtyPath), /敏感字段/);

      const cleanPath = path.join(tmpDir, 'clean.json');
      fs.writeFileSync(
        cleanPath,
        JSON.stringify({
          schemaVersion: 1,
          source: 'supplier-monitor',
          generatedAt: '2026-01-01T00:00:00.000Z',
          products: [
            { skuId: 'chatgpt-plus', name: 'ChatGPT Plus', memberPrice: 139, referencePrice: 150, inStock: true, availability: 'IN_STOCK' },
            { skuId: 'new-sku', name: '新商品', memberPrice: 80, referencePrice: 90, inStock: true, availability: 'IN_STOCK' },
          ],
        })
      );
      const payload = loadAndValidateSync(cleanPath);
      assert.equal(payload.items.length, 2);
      const diff = diffCatalogs(
        [
          { skuId: 'chatgpt-plus', name: 'ChatGPT Plus', memberPrice: 138, referencePrice: 150, active: true },
          { skuId: 'old-sku', name: '旧商品', memberPrice: 50, referencePrice: 60, active: true },
        ],
        payload.items
      );
      assert.equal(diff.stats.added, 1);
      assert.equal(diff.stats.changed, 1);
      assert.equal(diff.stats.removed, 1);
      assert.ok(diff.lines.some((l) => l.startsWith('+ 新增 new-sku')));
      assert.ok(diff.lines.some((l) => l.includes('会员价 ¥138 -> ¥139')));
      assert.ok(diff.lines.some((l) => l.startsWith('- 移除 old-sku')));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  /* ------------------------------ 服务端冒烟测试 --------------------------- */
  console.log('\n[6] 本机监控台 HTTP 冒烟测试（127.0.0.1 临时端口）');

  let serverHandle;
  try {
    serverHandle = await startServer({ port: 0 });
    const base = serverHandle.url.replace(/\/$/, '');

    await check('首页返回单文件内联 HTML，零 Emoji，仅本机 Host 可访问', async () => {
      const res = await fetch(`${base}/`);
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.ok(html.includes('私有上游监控与调价台'));
      assert.ok(html.includes('<style>') && html.includes('<script>'));
      assert.ok(!/https?:\/\/(?!127\.0\.0\.1|localhost)[^"'\s]+\.(?:js|css)/i.test(html), '不应引用外部脚本或样式');
      const emojiMatches = html.match(/\p{Extended_Pictographic}/gu);
      assert.equal(emojiMatches, null, `发现 Emoji：${emojiMatches && emojiMatches.join(' ')}`);
      const badHostStatus = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: serverHandle.host,
            port: serverHandle.port,
            path: '/api/health',
            method: 'GET',
            headers: { Host: 'evil.example.com' },
          },
          (response) => {
            response.resume();
            resolve(response.statusCode);
          }
        );
        req.on('error', reject);
        req.end();
      });
      assert.equal(badHostStatus, 403);
    });

    await check('解析 + 计算 + 导出接口闭环，导出 JSON 不含敏感字段', async () => {
      const sampleRes = await fetch(`${base}/api/sample`);
      const sampleCsv = await sampleRes.text();
      const parseRes = await fetch(`${base}/api/parse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: sampleCsv, format: 'csv' }),
      });
      const parsed = await parseRes.json();
      assert.equal(parsed.ok, true);
      assert.equal(parsed.items.length, 6);

      const products = parsed.items.map((item, index) => ({
        ...item,
        localStock: index === 0 ? 2 : 20,
        manualPrice: index === 1 ? 120 : null,
      }));
      const evalRes = await fetch(`${base}/api/evaluate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ products, settings: { targetMarginPct: 22, restockThreshold: 5 } }),
      });
      const evaluated = await evalRes.json();
      assert.equal(evaluated.ok, true);
      assert.equal(evaluated.items.length, 6);
      assert.ok(evaluated.summary.belowFloor >= 1);

      const exportRes = await fetch(`${base}/api/export/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ products, settings: { targetMarginPct: 22, restockThreshold: 5 } }),
      });
      const exported = await exportRes.json();
      assert.equal(exported.ok, true);
      assert.doesNotThrow(() => assertNoSensitiveFields(exported.payload));
      const text = JSON.stringify(exported.payload);
      assert.ok(!/"cost"|"margin"|"profit"|"supplier"/i.test(text));
      assert.ok(!text.includes('"upstreamStock"'));
      assert.ok(!text.includes('"localStock"'));

      const restockRes = await fetch(`${base}/api/export/restock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ products, settings: { targetMarginPct: 22, restockThreshold: 5 }, format: 'csv' }),
      });
      const restock = await restockRes.json();
      assert.equal(restock.ok, true);
      assert.ok(restock.content.includes('SKU,商品名称,进货价'));
      assert.ok(restock.content.includes('cursor-pro'));
      assert.ok(restock.content.includes('hk-apple-gift'));
    });
  } finally {
    if (serverHandle) await serverHandle.close();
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
