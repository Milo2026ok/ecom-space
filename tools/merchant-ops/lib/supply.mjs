/**
 * 供应报价导入、补货采购清单、人工采购、验收去重、入库核对、成本对账、库存与补货
 * 复用 tools/supplier-monitor 的解析与定价引擎；不抓取上游、不绕过验证、不自动下单。
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseUpstream } from '../../supplier-monitor/parser.mjs';
import {
  evaluateProducts,
  buildRestockList,
  normalizeSettings,
  formatCurrency,
} from '../../supplier-monitor/pricing.mjs';
import { appendAudit, nextId, saveState } from './state.mjs';
import {
  formatYuan,
  maskCode,
  nowIso,
  parseMoneyArg,
  parsePositiveInt,
  round2,
  sanitizeText,
  sha256,
  toCents,
} from './util.mjs';

/* ------------------------------- 报价导入 ------------------------------- */

export function readQuoteInput(file, format = 'auto') {
  if (!file) throw new Error('缺少报价文件路径');
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved)) throw new Error(`报价文件不存在：${resolved}`);
  const text = fs.readFileSync(resolved, 'utf8');
  const parsed = parseUpstream(text, { format });
  if (!parsed.items || parsed.items.length === 0) {
    throw new Error(`报价文件未解析出任何商品${parsed.warnings?.length ? `：${parsed.warnings.join('；')}` : ''}`);
  }
  return { resolved, parsed };
}

export function quoteSettings(state, args = {}) {
  const base = state.quote?.settings || {};
  return normalizeSettings({
    targetMarginPct: args['target-margin'] !== undefined ? args['target-margin'] : base.targetMarginPct,
    restockThreshold: args['restock-threshold'] !== undefined ? args['restock-threshold'] : base.restockThreshold,
  });
}

export function evaluateQuote(state, args = {}) {
  if (!state.quote || !Array.isArray(state.quote.items) || state.quote.items.length === 0) {
    throw new Error('本地尚未导入供应报价，请先执行 quote import <报价文件> --confirm');
  }
  const settings = quoteSettings(state, args);
  const products = state.quote.items.map((item) => ({ ...item }));
  return evaluateProducts(products, settings);
}

export function saveQuote({ state, statePath, actor, parsed, resolved, settings: settingsInput }) {
  const settings = normalizeSettings(settingsInput || {});
  const now = nowIso();
  state.quote = {
    importedAt: now,
    sourceFile: path.basename(resolved),
    format: parsed.format,
    settings,
    warnings: parsed.warnings || [],
    skipped: parsed.skipped || 0,
    items: parsed.items.map((item) => ({
      skuId: item.skuId,
      name: item.name,
      category: item.category || '',
      spec: item.spec || '',
      cost: round2(item.cost),
      upstreamStock: item.upstreamStock === undefined ? null : item.upstreamStock,
      delivery: item.delivery || '',
      instructions: item.instructions || '',
      ...(item.manualPrice !== undefined ? { manualPrice: round2(item.manualPrice) } : {}),
    })),
    actor,
  };
  appendAudit(state, {
    actor,
    action: 'quote.import',
    target: state.quote.sourceFile,
    detail: { items: state.quote.items.length, format: parsed.format, warnings: state.quote.warnings.length },
  });
  saveState(statePath, state);
  return state.quote;
}

export function applyQuoteSettingsFromArgs({ state, statePath, actor, args }) {
  const settings = normalizeSettings({
    targetMarginPct: args['target-margin'] !== undefined ? args['target-margin'] : state.quote?.settings?.targetMarginPct,
    restockThreshold:
      args['restock-threshold'] !== undefined ? args['restock-threshold'] : state.quote?.settings?.restockThreshold,
  });
  if (!state.quote) throw new Error('本地尚未导入供应报价');
  state.quote.settings = settings;
  appendAudit(state, {
    actor,
    action: 'quote.settings',
    target: 'quote',
    detail: { targetMarginPct: settings.targetMarginPct, restockThreshold: settings.restockThreshold },
  });
  saveState(statePath, state);
  return settings;
}

/* ---------------------------- 本地库存与补货基础 ---------------------------- */

export function localInventoryStats(state) {
  const bySku = new Map();
  const ensure = (skuId) => {
    if (!bySku.has(skuId)) {
      bySku.set(skuId, {
        skuId,
        accepted: 0,
        stockedIn: 0,
        imported: 0,
        pendingImport: 0,
        pendingStockIn: 0,
        lotsRemaining: 0,
        acceptedCost: 0,
        stockedCost: 0,
      });
    }
    return bySku.get(skuId);
  };
  const receiptCost = (receiptId) => state.receipts?.[receiptId]?.actualUnitCost ?? 0;

  for (const code of Object.values(state.inventory.codes || {})) {
    const row = ensure(code.skuId);
    const cost = Number(receiptCost(code.sourceReceiptId)) || 0;
    row.accepted += 1;
    row.acceptedCost = round2(row.acceptedCost + cost);
    if (code.stockedInAt) {
      row.stockedIn += 1;
      row.stockedCost = round2(row.stockedCost + cost);
      if (code.importedToServerAt) row.imported += 1;
      else row.pendingImport += 1;
    } else {
      row.pendingStockIn += 1;
    }
  }
  for (const lot of state.inventory.lots || []) {
    if (!lot || !lot.skuId) continue;
    const row = ensure(lot.skuId);
    row.accepted += lot.qty || 0;
    row.acceptedCost = round2(row.acceptedCost + (lot.qty || 0) * (lot.unitCost || 0));
    if (lot.stockedInAt) {
      row.stockedIn += lot.qty || 0;
      row.stockedCost = round2(row.stockedCost + (lot.qty || 0) * (lot.unitCost || 0));
      row.lotsRemaining += lot.remainingQty ?? lot.qty ?? 0;
    } else {
      row.pendingStockIn += lot.qty || 0;
    }
  }
  return bySku;
}

export function localStockBySku(state) {
  const stats = localInventoryStats(state);
  const snapshot = state.serverStock;
  const serverMap = new Map();
  if (snapshot && Array.isArray(snapshot.stocks)) {
    for (const row of snapshot.stocks) {
      if (row && row.skuId) serverMap.set(String(row.skuId), Math.max(0, Math.floor(Number(row.remaining) || 0)));
    }
  }
  const map = new Map();
  for (const [skuId, row] of stats) {
    // 已入库未导入 + 非卡密剩余；若已抓取服务端库存快照，则加上服务端剩余，已导入的不重复计数
    const unimported = row.stockedIn - row.imported;
    const base = unimported + row.lotsRemaining;
    if (serverMap.has(skuId)) {
      map.set(skuId, base + serverMap.get(skuId));
    } else {
      map.set(skuId, base + row.imported);
    }
  }
  for (const [skuId, remaining] of serverMap) {
    if (!map.has(skuId)) map.set(skuId, remaining);
  }
  return map;
}

export function quoteProductsWithStock(state, args = {}) {
  if (!state.quote || !Array.isArray(state.quote.items)) {
    throw new Error('本地尚未导入供应报价，请先执行 quote import <报价文件> --confirm');
  }
  const stockMap = localStockBySku(state);
  return state.quote.items.map((item) => ({
    ...item,
    ...(stockMap.has(item.skuId) ? { localStock: stockMap.get(item.skuId) } : {}),
  }));
}

export function buildRestockPlan(state, args = {}) {
  const settings = quoteSettings(state, args);
  const products = quoteProductsWithStock(state, args);
  const evaluated = evaluateProducts(products, settings);
  const needRestock = evaluated.items.filter((item) => item.needRestock);
  return {
    settings: evaluated.settings,
    summary: evaluated.summary,
    items: evaluated.items,
    needRestock,
    markdown: buildRestockList(products, settings, 'markdown'),
    csv: buildRestockList(products, settings, 'csv'),
    generatedAt: nowIso(),
  };
}

/* ------------------------------- 人工采购单 ------------------------------- */

export function parsePurchaseItemSpec(raw) {
  const parts = String(raw ?? '').split(':');
  if (parts.length !== 3) {
    throw new Error(`--item 格式应为 skuId:qty:unitCost，收到：${raw}`);
  }
  const skuId = sanitizeText(parts[0], 64);
  if (!skuId) throw new Error(`--item 缺少 skuId：${raw}`);
  const qty = parsePositiveInt(parts[1], `--item ${skuId} 数量`);
  const unitCost = parseMoneyArg(parts[2], `--item ${skuId} 进货单价`);
  if (unitCost < 0) throw new Error(`--item ${skuId} 进货单价不能为负`);
  return { skuId, qty, unitCost };
}

export function planPurchaseCreate({ state, args }) {
  const supplier = sanitizeText(args.supplier, 80);
  if (!supplier) throw new Error('必须提供 --supplier（人工采购供应商/渠道）');
  const supplierOrderRef = sanitizeText(args.ref || args['supplier-order-ref'], 120);
  if (!supplierOrderRef) throw new Error('必须提供 --ref（人工采购单号/聊天记录凭证号）');
  const note = sanitizeText(args.note, 240);
  const rawItems = Array.isArray(args.item) ? args.item : args.item ? [args.item] : [];
  let specs;
  if (rawItems.length === 0 && args['from-restock']) {
    const plan = buildRestockPlan(state, args);
    if (plan.needRestock.length === 0) throw new Error('当前没有需要补货的 SKU，无法按补货清单生成采购单');
    specs = plan.needRestock.map((item) => ({
      skuId: item.skuId,
      qty: item.suggestedRestockQty,
      unitCost: item.cost,
    }));
  } else {
    if (rawItems.length === 0) throw new Error('必须提供至少一个 --item skuId:qty:unitCost，或使用 --from-restock');
    specs = rawItems.map(parsePurchaseItemSpec);
  }
  if (!state.quote) throw new Error('本地尚未导入供应报价，请先执行 quote import');
  const quoteMap = new Map(state.quote.items.map((i) => [i.skuId, i]));
  const seen = new Set();
  const items = [];
  for (const spec of specs) {
    if (seen.has(spec.skuId)) throw new Error(`采购单中存在重复 SKU：${spec.skuId}`);
    seen.add(spec.skuId);
    const quoted = quoteMap.get(spec.skuId);
    if (!quoted) throw new Error(`SKU 不在当前供应报价中：${spec.skuId}`);
    items.push({
      skuId: spec.skuId,
      name: quoted.name,
      qty: spec.qty,
      unitCost: spec.unitCost,
      quotedCost: quoted.cost,
      expectedTotal: round2(spec.qty * spec.unitCost),
    });
  }
  const expectedTotal = round2(items.reduce((sum, it) => sum + it.expectedTotal, 0));
  return {
    supplier,
    supplierOrderRef,
    note,
    items,
    expectedTotal,
    source: rawItems.length === 0 && args['from-restock'] ? 'restock' : 'manual',
  };
}

export function executePurchaseCreate({ state, statePath, actor, args }) {
  const plan = planPurchaseCreate({ state, args });
  const at = nowIso();
  const purchaseId = nextId(state, 'purchase', 'PO');
  const purchase = {
    purchaseId,
    supplier: plan.supplier,
    supplierOrderRef: plan.supplierOrderRef,
    note: plan.note,
    source: plan.source,
    createdAt: at,
    actor,
    items: plan.items,
    expectedTotal: plan.expectedTotal,
    status: 'ordered',
    receipts: [],
  };
  state.purchases[purchaseId] = purchase;
  appendAudit(state, {
    actor,
    action: 'purchase.create',
    target: purchaseId,
    detail: { supplier: plan.supplier, ref: plan.supplierOrderRef, expectedTotal: plan.expectedTotal, items: plan.items.length },
  });
  saveState(statePath, state);
  return purchase;
}

/* --------------------------- 验收：人工回执与去重 --------------------------- */

export function readCodesFile(file) {
  if (!file) throw new Error('缺少 --codes-file');
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved)) throw new Error(`卡密回执文件不存在：${resolved}`);
  const text = fs.readFileSync(resolved, 'utf8').replace(/^﻿/, '');
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function alreadyAcceptedQty(state, purchaseId, skuId) {
  let total = 0;
  for (const receipt of Object.values(state.receipts || {})) {
    if (receipt.purchaseId !== purchaseId || receipt.skuId !== skuId) continue;
    total += Number(receipt.acceptedQty) || 0;
  }
  return total;
}

export function planReceiptAdd({ state, args, purchaseId }) {
  const purchase = state.purchases?.[purchaseId];
  if (!purchase) throw new Error(`本地没有采购单：${purchaseId}`);
  const skuId = sanitizeText(args.sku, 64);
  if (!skuId) throw new Error('必须提供 --sku');
  const item = purchase.items.find((it) => it.skuId === skuId);
  if (!item) throw new Error(`SKU ${skuId} 不在采购单 ${purchaseId} 中`);
  const ref = sanitizeText(args.ref, 120);
  if (!ref) throw new Error('必须提供 --ref（供应商交付回执号/聊天凭证号，人工回执须保留）');
  const note = sanitizeText(args.note, 240);
  const codesFile = args['codes-file'];
  const qtyArg = args.qty;
  if (codesFile && qtyArg !== undefined) throw new Error('--codes-file 与 --qty 只能二选一');
  if (!codesFile && qtyArg === undefined) throw new Error('必须提供 --codes-file（卡密类）或 --qty（非卡密数量）');

  const actualUnitCost = parseMoneyArg(
    args['unit-cost'] !== undefined ? args['unit-cost'] : item.unitCost,
    '实际进货单价'
  );
  if (actualUnitCost < 0) throw new Error('实际进货单价不能为负');

  const already = alreadyAcceptedQty(state, purchaseId, skuId);
  const expectedQty = Math.max(0, item.qty - already);

  let mode;
  let receivedQty;
  let duplicateCount = 0;
  const duplicateMasks = [];
  const acceptedCodes = [];

  if (codesFile) {
    mode = 'codes';
    const codes = readCodesFile(codesFile);
    if (codes.length === 0) throw new Error('卡密回执文件为空');
    receivedQty = codes.length;
    const batchSeen = new Set();
    for (const raw of codes) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const hash = sha256(trimmed);
      const duplicateInBatch = batchSeen.has(hash);
      const duplicateInStock = Boolean(state.inventory.codes?.[hash]);
      batchSeen.add(hash);
      if (duplicateInBatch || duplicateInStock) {
        duplicateCount += 1;
        if (duplicateMasks.length < 20) duplicateMasks.push(maskCode(trimmed));
        continue;
      }
      acceptedCodes.push({ hash, code: trimmed, masked: maskCode(trimmed) });
    }
  } else {
    mode = 'quantity';
    receivedQty = parsePositiveInt(qtyArg, '--qty');
  }

  const acceptedQty = mode === 'codes' ? acceptedCodes.length : receivedQty;
  const qtyVariance = acceptedQty - expectedQty;
  return {
    purchase,
    item,
    skuId,
    ref,
    note,
    mode,
    expectedQty,
    receivedQty,
    acceptedQty,
    duplicateCount,
    duplicateMasks,
    qtyVariance,
    actualUnitCost,
    poUnitCost: item.unitCost,
    unitCostDiff: round2(actualUnitCost - item.unitCost),
    actualTotal: round2(acceptedQty * actualUnitCost),
    receiptTotal: round2(receivedQty * actualUnitCost),
    acceptedCodes,
  };
}

export function publicReceiptView(receipt) {
  if (!receipt) return receipt;
  return {
    receiptId: receipt.receiptId,
    purchaseId: receipt.purchaseId,
    skuId: receipt.skuId,
    mode: receipt.mode,
    ref: receipt.ref,
    note: receipt.note,
    createdAt: receipt.createdAt,
    expectedQty: receipt.expectedQty,
    receivedQty: receipt.receivedQty,
    acceptedQty: receipt.acceptedQty,
    duplicateCount: receipt.duplicateCount,
    duplicateMasks: receipt.duplicateMasks || [],
    actualUnitCost: receipt.actualUnitCost,
    actualTotal: receipt.actualTotal,
    status: receipt.status,
    stockedInAt: receipt.stockedInAt || null,
    maskedSample: (receipt.codeMasks || []).slice(0, 3),
  };
}

export function executeReceiptAdd({ state, statePath, actor, args, purchaseId }) {
  const plan = planReceiptAdd({ state, args, purchaseId });
  const at = nowIso();
  const receiptId = nextId(state, 'receipt', 'RC');
  const receipt = {
    receiptId,
    purchaseId,
    skuId: plan.skuId,
    mode: plan.mode,
    ref: plan.ref,
    note: plan.note,
    createdAt: at,
    actor,
    expectedQty: plan.expectedQty,
    receivedQty: plan.receivedQty,
    acceptedQty: plan.acceptedQty,
    duplicateCount: plan.duplicateCount,
    duplicateMasks: plan.duplicateMasks,
    actualUnitCost: plan.actualUnitCost,
    actualTotal: plan.actualTotal,
    receiptTotal: plan.receiptTotal,
    qtyVariance: plan.qtyVariance,
    unitCostDiff: plan.unitCostDiff,
    status: 'pending_stock_in',
    stockedInAt: null,
  };
  if (plan.mode === 'codes') {
    receipt.codeHashes = [];
    receipt.codeMasks = [];
    for (const entry of plan.acceptedCodes) {
      state.inventory.codes[entry.hash] = {
        hash: entry.hash,
        skuId: plan.skuId,
        masked: entry.masked,
        raw: entry.code,
        sourceReceiptId: receiptId,
        acceptedAt: at,
        stockedInAt: null,
        importedToServerAt: null,
      };
      receipt.codeHashes.push(entry.hash);
      receipt.codeMasks.push(entry.masked);
    }
  } else {
    const lotId = `${receiptId}-L1`;
    state.inventory.lots.push({
      lotId,
      receiptId,
      skuId: plan.skuId,
      qty: plan.acceptedQty,
      remainingQty: plan.acceptedQty,
      unitCost: plan.actualUnitCost,
      acceptedAt: at,
      stockedInAt: null,
    });
    receipt.lotId = lotId;
  }
  state.receipts[receiptId] = receipt;
  plan.purchase.receipts.push(receiptId);
  recomputePurchaseStatus(state, plan.purchase);
  appendAudit(state, {
    actor,
    action: 'receipt.accept',
    target: receiptId,
    detail: {
      purchaseId,
      skuId: plan.skuId,
      acceptedQty: plan.acceptedQty,
      duplicateCount: plan.duplicateCount,
      actualUnitCost: plan.actualUnitCost,
    },
  });
  saveState(statePath, state);
  return receipt;
}

export function recomputePurchaseStatus(state, purchase) {
  const receipts = (purchase.receipts || []).map((id) => state.receipts[id]).filter(Boolean);
  if (receipts.length === 0) {
    purchase.status = 'ordered';
    return purchase.status;
  }
  const allStocked = receipts.every((r) => r.status === 'stocked_in');
  const allReceived = purchase.items.every((it) => {
    const accepted = receipts.filter((r) => r.skuId === it.skuId).reduce((s, r) => s + (r.acceptedQty || 0), 0);
    return accepted >= it.qty;
  });
  if (allStocked && allReceived) purchase.status = 'stocked_in';
  else if (allReceived) purchase.status = 'received';
  else purchase.status = 'partially_received';
  return purchase.status;
}

/* ------------------------------ 入库核对与入库 ------------------------------ */

export function checkStockIn(state, receiptId) {
  const receipt = state.receipts?.[receiptId];
  if (!receipt) throw new Error(`本地没有验收回执：${receiptId}`);
  const checks = [];
  const add = (id, level, message) => checks.push({ id, level, message });

  if (receipt.status === 'stocked_in') add('not_stocked', 'FAIL', '该回执已入库，禁止重复入库');
  else add('not_stocked', 'PASS', '回执尚未入库');

  const purchase = state.purchases?.[receipt.purchaseId];
  const poItem = purchase?.items?.find((it) => it.skuId === receipt.skuId);
  if (purchase && poItem) add('po_match', 'PASS', `采购单 ${purchase.purchaseId} 与 SKU ${receipt.skuId} 匹配`);
  else add('po_match', 'FAIL', '找不到对应采购单或 SKU 明细');

  if (receipt.duplicateCount > 0) {
    add('dedupe', 'WARN', `验收已剔除重复码 ${receipt.duplicateCount} 条（不会入库）`);
  } else {
    add('dedupe', 'PASS', '未发现重复卡密');
  }

  if (receipt.acceptedQty > 0) add('accepted_qty', 'PASS', `验收通过数量 ${receipt.acceptedQty}`);
  else add('accepted_qty', 'FAIL', '验收通过数量为 0，无可入库内容');

  if (receipt.acceptedQty === receipt.expectedQty) {
    add('qty_match', 'PASS', `数量与待收一致（${receipt.acceptedQty}/${receipt.expectedQty}）`);
  } else if (receipt.acceptedQty < receipt.expectedQty) {
    add('qty_match', 'WARN', `短少 ${receipt.expectedQty - receipt.acceptedQty} 件（验收 ${receipt.acceptedQty} / 待收 ${receipt.expectedQty}）`);
  } else {
    add('qty_match', 'WARN', `超收 ${receipt.acceptedQty - receipt.expectedQty} 件（验收 ${receipt.acceptedQty} / 待收 ${receipt.expectedQty}）`);
  }

  if (receipt.actualUnitCost > 0) add('unit_cost', 'PASS', `实际单价 ${formatYuan(receipt.actualUnitCost)}`);
  else add('unit_cost', 'WARN', '实际单价为 0，请核对采购成本');

  const recomputedTotal = round2(receipt.acceptedQty * receipt.actualUnitCost);
  if (toCents(recomputedTotal) === toCents(receipt.actualTotal)) {
    add('cost_math', 'PASS', `实际成本小计 ${formatYuan(recomputedTotal)} = 验收数量 × 实际单价`);
  } else {
    add('cost_math', 'FAIL', `成本小计不一致：记录 ${formatYuan(receipt.actualTotal)}，重算 ${formatYuan(recomputedTotal)}`);
  }

  if (poItem) {
    const diff = round2(receipt.actualUnitCost - poItem.unitCost);
    if (toCents(diff) === 0) add('unit_cost_vs_po', 'PASS', `与采购单单价一致（${formatYuan(poItem.unitCost)}）`);
    else add('unit_cost_vs_po', 'WARN', `与采购单单价不一致：采购 ${formatYuan(poItem.unitCost)}，实际 ${formatYuan(receipt.actualUnitCost)}，差异 ${diff > 0 ? '+' : ''}${formatYuan(diff)}`);
  }

  if (receipt.mode === 'codes') {
    const hashes = receipt.codeHashes || [];
    let missing = 0;
    let wrongSku = 0;
    let wrongReceipt = 0;
    let already = 0;
    for (const hash of hashes) {
      const rec = state.inventory.codes?.[hash];
      if (!rec) missing += 1;
      else if (rec.skuId !== receipt.skuId) wrongSku += 1;
      else if (rec.sourceReceiptId !== receipt.receiptId) wrongReceipt += 1;
      else if (rec.stockedInAt) already += 1;
    }
    if (hashes.length !== receipt.acceptedQty) {
      add('code_count', 'FAIL', `验收码数量不一致：记录 ${hashes.length}，通过数量 ${receipt.acceptedQty}`);
    } else add('code_count', 'PASS', `验收通过卡密 ${hashes.length} 条，待入库台账齐全`);

    if (missing === 0 && wrongSku === 0 && wrongReceipt === 0 && already === 0) {
      add('code_inventory', 'PASS', '卡密台账校验通过：无缺失、无重复入库');
    } else {
      add(
        'code_inventory',
        'FAIL',
        `卡密台账异常：缺失 ${missing}，SKU 不符 ${wrongSku}，来源不符 ${wrongReceipt}，已入库 ${already}`
      );
    }
  } else {
    const lot = (state.inventory.lots || []).find((l) => l.lotId === receipt.lotId);
    if (!lot) add('lot_inventory', 'FAIL', '找不到对应非卡密库存批次');
    else if (lot.stockedInAt) add('lot_inventory', 'FAIL', '该批次已入库');
    else if (lot.qty !== receipt.acceptedQty) add('lot_inventory', 'FAIL', `批次数量不一致：${lot.qty} != ${receipt.acceptedQty}`);
    else add('lot_inventory', 'PASS', `非卡密批次 ${lot.lotId} 数量 ${lot.qty} 待入库`);
  }

  const ok = !checks.some((c) => c.level === 'FAIL');
  return { ok, receipt, checks };
}

export function executeStockInPost({ state, statePath, actor, args, receiptId }) {
  void args;
  const check = checkStockIn(state, receiptId);
  if (!check.ok) {
    const fails = check.checks.filter((c) => c.level === 'FAIL').map((c) => c.message);
    throw new Error(`入库核对未通过：${fails.join('；')}`);
  }
  const receipt = check.receipt;
  const at = nowIso();
  if (receipt.mode === 'codes') {
    for (const hash of receipt.codeHashes || []) {
      const rec = state.inventory.codes[hash];
      rec.stockedInAt = at;
      rec.stockedBy = actor;
    }
  } else {
    const lot = (state.inventory.lots || []).find((l) => l.lotId === receipt.lotId);
    lot.stockedInAt = at;
    lot.stockedBy = actor;
  }
  receipt.status = 'stocked_in';
  receipt.stockedInAt = at;
  receipt.stockedInQty = receipt.acceptedQty;
  const purchase = state.purchases[receipt.purchaseId];
  if (purchase) recomputePurchaseStatus(state, purchase);
  appendAudit(state, {
    actor,
    action: 'stockin.post',
    target: receiptId,
    detail: {
      purchaseId: receipt.purchaseId,
      skuId: receipt.skuId,
      qty: receipt.acceptedQty,
      actualCost: receipt.actualTotal,
    },
  });
  saveState(statePath, state);
  return { receipt, purchaseStatus: purchase?.status || null, checks: check.checks };
}

/* -------------------------------- 成本对账 -------------------------------- */

export function reconcileCost(state, { purchaseId } = {}) {
  if (!state.quote) throw new Error('本地尚未导入供应报价，成本对账需要报价基准（quote import）');
  const purchaseIds = purchaseId ? [purchaseId] : Object.keys(state.purchases || {});
  if (purchaseId && !state.purchases?.[purchaseId]) throw new Error(`本地没有采购单：${purchaseId}`);
  const quoteMap = new Map(state.quote.items.map((i) => [i.skuId, i]));
  const evaluated = evaluateQuote(state);
  const evalMap = new Map(evaluated.items.map((i) => [i.skuId, i]));
  const receipts = Object.values(state.receipts || {});
  const warnings = [];
  const purchases = [];

  for (const pid of purchaseIds) {
    const purchase = state.purchases[pid];
    const linkedReceipts = receipts.filter((r) => r.purchaseId === pid);
    const itemRows = [];
    for (const item of purchase.items) {
      const itemReceipts = linkedReceipts.filter((r) => r.skuId === item.skuId);
      const acceptedQty = itemReceipts.reduce((s, r) => s + (r.acceptedQty || 0), 0);
      const receivedQty = itemReceipts.reduce((s, r) => s + (r.receivedQty || 0), 0);
      const duplicates = itemReceipts.reduce((s, r) => s + (r.duplicateCount || 0), 0);
      const actualCost = round2(
        itemReceipts.reduce((s, r) => s + (r.acceptedQty || 0) * (r.actualUnitCost || 0), 0)
      );
      const expectedTotal = round2(item.qty * item.unitCost);
      const qtyVariance = acceptedQty - item.qty;
      const costVariance = round2(actualCost - expectedTotal);
      const priceVariance = round2(actualCost - acceptedQty * item.unitCost);
      const pendingStockInQty = itemReceipts
        .filter((r) => r.status !== 'stocked_in')
        .reduce((s, r) => s + (r.acceptedQty || 0), 0);
      const quotedCost = item.quotedCost !== undefined ? item.quotedCost : quoteMap.get(item.skuId)?.cost ?? null;
      const quotedCostDiff = quotedCost === null ? null : round2(item.unitCost - quotedCost);
      if (qtyVariance !== 0) {
        warnings.push(`${pid}/${item.skuId}：验收数量 ${acceptedQty} 与采购数量 ${item.qty} 不一致（${qtyVariance > 0 ? '+' : ''}${qtyVariance}）`);
      }
      if (toCents(costVariance) !== 0) {
        warnings.push(`${pid}/${item.skuId}：实际成本 ${formatYuan(actualCost)} 与采购预计 ${formatYuan(expectedTotal)} 差异 ${costVariance > 0 ? '+' : ''}${formatYuan(costVariance)}`);
      }
      if (pendingStockInQty > 0) {
        warnings.push(`${pid}/${item.skuId}：仍有 ${pendingStockInQty} 件已验收未入库`);
      }
      if (duplicates > 0) {
        warnings.push(`${pid}/${item.skuId}：验收剔除重复码 ${duplicates} 条`);
      }
      itemRows.push({
        skuId: item.skuId,
        name: item.name,
        orderedQty: item.qty,
        acceptedQty,
        receivedQty,
        duplicateCount: duplicates,
        orderedUnitCost: item.unitCost,
        quotedCost,
        quotedCostDiff,
        expectedTotal,
        actualCost,
        qtyVariance,
        costVariance,
        priceVariance,
        pendingStockInQty,
        receiptCount: itemReceipts.length,
      });
    }
    const expectedTotal = round2(itemRows.reduce((s, r) => s + r.expectedTotal, 0));
    const actualCost = round2(itemRows.reduce((s, r) => s + r.actualCost, 0));
    purchases.push({
      purchaseId: pid,
      supplier: purchase.supplier,
      supplierOrderRef: purchase.supplierOrderRef,
      status: purchase.status,
      expectedTotal,
      actualCost,
      costVariance: round2(actualCost - expectedTotal),
      orderedQty: itemRows.reduce((s, r) => s + r.orderedQty, 0),
      acceptedQty: itemRows.reduce((s, r) => s + r.acceptedQty, 0),
      duplicateCount: itemRows.reduce((s, r) => s + r.duplicateCount, 0),
      pendingStockInQty: itemRows.reduce((s, r) => s + r.pendingStockInQty, 0),
      items: itemRows,
    });
  }

  // 库存估值（仅统计已入库）
  const stats = localInventoryStats(state);
  let inventoryCost = 0;
  let inventoryRetail = 0;
  let missingCostSku = 0;
  const valuationRows = [];
  for (const [skuId, row] of stats) {
    if (row.stockedIn <= 0) continue;
    const qtyForValuation = row.stockedIn; // 已入库数量（导入服务端仍属在库，直至人工核销）
    const cost = row.stockedCost;
    const info = evalMap.get(skuId);
    const retail = info ? round2(info.memberPrice * qtyForValuation) : null;
    inventoryCost = round2(inventoryCost + cost);
    if (retail !== null) inventoryRetail = round2(inventoryRetail + retail);
    else missingCostSku += 1;
    valuationRows.push({
      skuId,
      stockedInQty: qtyForValuation,
      importedQty: row.imported,
      pendingImportQty: row.pendingImport,
      inventoryCost: cost,
      memberPrice: info ? info.memberPrice : null,
      estimatedRetail: retail,
    });
  }

  const totals = {
    purchaseCount: purchases.length,
    expectedTotal: round2(purchases.reduce((s, p) => s + p.expectedTotal, 0)),
    actualCost: round2(purchases.reduce((s, p) => s + p.actualCost, 0)),
    costVariance: round2(purchases.reduce((s, p) => s + p.costVariance, 0)),
    orderedQty: purchases.reduce((s, p) => s + p.orderedQty, 0),
    acceptedQty: purchases.reduce((s, p) => s + p.acceptedQty, 0),
    duplicateCount: purchases.reduce((s, p) => s + p.duplicateCount, 0),
    pendingStockInQty: purchases.reduce((s, p) => s + p.pendingStockInQty, 0),
    inventoryCost,
    inventoryRetail,
    estimatedGrossMargin:
      inventoryRetail > 0 ? round2(((inventoryRetail - inventoryCost) / inventoryRetail) * 100) : null,
  };
  return { generatedAt: nowIso(), purchases, totals, valuationRows, warnings, quoteEvaluated: evaluated };
}

/* ------------------------------ 服务端库存接口 ------------------------------ */

export function normalizeStockSummary(summary) {
  if (!summary || typeof summary !== 'object' || !Array.isArray(summary.stocks)) {
    throw new Error('管理接口 /api/admin/stock/summary 响应格式异常：缺少 stocks 数组');
  }
  return {
    fetchedAt: nowIso(),
    restockThreshold: Number(summary.restockThreshold) || 0,
    stocks: summary.stocks.map((s) => ({
      skuId: String(s.skuId || ''),
      name: String(s.name || s.skuId || ''),
      bizType: s.bizType ? String(s.bizType) : '',
      active: s.active !== false,
      remaining: Math.max(0, Math.floor(Number(s.remaining) || 0)),
      lowStock: Boolean(s.lowStock),
    })),
    waitRestockOrders: Array.isArray(summary.waitRestockOrders) ? summary.waitRestockOrders : [],
    totals: summary.totals || null,
  };
}

export async function fetchServerSummary(client) {
  const res = await client.adminGet('/api/admin/stock/summary');
  return normalizeStockSummary(res);
}

export function saveServerStock({ state, statePath, actor, summary }) {
  state.serverStock = summary;
  appendAudit(state, {
    actor,
    action: 'stock.server_summary.save',
    target: 'serverStock',
    detail: { skuCount: summary.stocks.length, fetchedAt: summary.fetchedAt },
  });
  saveState(statePath, state);
  return summary;
}

export function planStockImport({ state, args, skuId }) {
  let targetSku = sanitizeText(skuId, 64);
  const receiptId = args.receipt ? sanitizeText(args.receipt, 80) : null;
  if (receiptId) {
    const receipt = state.receipts?.[receiptId];
    if (!receipt) throw new Error(`本地没有验收回执：${receiptId}`);
    if (targetSku && targetSku !== receipt.skuId) throw new Error(`--receipt ${receiptId} 属于 SKU ${receipt.skuId}，与 ${targetSku} 不一致`);
    targetSku = receipt.skuId;
  }
  if (!targetSku) throw new Error('必须提供 skuId 或 --receipt');
  const eligible = Object.values(state.inventory.codes || {}).filter((code) => {
    if (code.skuId !== targetSku) return false;
    if (!code.stockedInAt) return false;
    if (code.importedToServerAt) return false;
    if (receiptId && code.sourceReceiptId !== receiptId) return false;
    return true;
  });
  if (eligible.length === 0) throw new Error(`SKU ${targetSku} 没有可导入服务端的已入库卡密（需先完成 stock-in post）`);
  return {
    skuId: targetSku,
    receiptId,
    codes: eligible.map((c) => c.raw),
    hashes: eligible.map((c) => c.hash),
    count: eligible.length,
    maskedSample: eligible.slice(0, 3).map((c) => c.masked),
  };
}

export async function executeStockImport({ client, state, statePath, actor, args, skuId }) {
  const plan = planStockImport({ state, args, skuId });
  const res = await client.adminPost('/api/admin/stock/import', { skuId: plan.skuId, codes: plan.codes });
  if (!res || res.ok === false || typeof res.added !== 'number' || typeof res.duplicates !== 'number') {
    throw new Error('管理接口 /api/admin/stock/import 响应异常：缺少 added / duplicates');
  }
  const at = nowIso();
  for (const hash of plan.hashes) {
    const rec = state.inventory.codes[hash];
    rec.importedToServerAt = at;
    rec.importedBy = actor;
    rec.importResult = { added: null, duplicates: null };
  }
  // 记录批次结果到审计；逐条 added/duplicates 归属服务端无法回传，保留汇总
  appendAudit(state, {
    actor,
    action: 'stock.import',
    target: plan.skuId,
    detail: {
      submitted: plan.count,
      added: res.added,
      duplicates: res.duplicates,
      serverTotal: res.total,
      receiptId: plan.receiptId || undefined,
    },
  });
  saveState(statePath, state);
  const remaining = Object.values(state.inventory.codes).filter(
    (c) => c.skuId === plan.skuId && c.stockedInAt && !c.importedToServerAt
  ).length;
  return {
    skuId: plan.skuId,
    submitted: plan.count,
    added: res.added,
    duplicates: res.duplicates,
    serverTotal: res.total,
    remainingPending: remaining,
    receiptId: plan.receiptId,
  };
}

export function reconcileServerStock(state, summary) {
  const stats = localInventoryStats(state);
  const serverMap = new Map(summary.stocks.map((s) => [s.skuId, s]));
  const skuSet = new Set([...serverMap.keys(), ...stats.keys()]);
  const rows = [];
  const warnings = [];
  for (const skuId of [...skuSet].sort()) {
    const s = serverMap.get(skuId) || null;
    const local = stats.get(skuId) || {
      skuId,
      accepted: 0,
      stockedIn: 0,
      imported: 0,
      pendingImport: 0,
      pendingStockIn: 0,
      lotsRemaining: 0,
    };
    const serverRemaining = s ? s.remaining : null;
    const status = [];
    if (local.pendingImport > 0) status.push(`待导入 ${local.pendingImport}`);
    if (serverRemaining !== null && local.imported > serverRemaining) {
      status.push(`已导入 ${local.imported} 多于服务端剩余 ${serverRemaining}`);
      warnings.push(`${skuId}：本地已导入 ${local.imported} 条，但服务端剩余 ${serverRemaining} 条（可能已售出消耗或库存不一致）`);
    }
    if (serverRemaining !== null && s && s.lowStock) status.push('服务端低库存');
    if (serverRemaining === null && local.stockedIn > 0) status.push('服务端无该 SKU');
    rows.push({
      skuId,
      name: s?.name || skuId,
      serverRemaining,
      lowStock: s?.lowStock ?? null,
      localAccepted: local.accepted,
      localStockedIn: local.stockedIn,
      localImported: local.imported,
      localPendingImport: local.pendingImport,
      localPendingStockIn: local.pendingStockIn,
      localLotsRemaining: local.lotsRemaining,
      note: status.join('；') || '一致',
    });
  }
  return { generatedAt: nowIso(), rows, warnings };
}

export function stockInventoryRows(state) {
  const stats = localInventoryStats(state);
  return [...stats.values()].sort((a, b) => a.skuId.localeCompare(b.skuId));
}

export { formatCurrency };
