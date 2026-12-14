#!/usr/bin/env node
/**
 * 电商策库 · 私有上游监控与调价台（本机私有 Web 服务）
 * ---------------------------------------------------------------------------
 * - 仅监听 127.0.0.1:4329（不对外网开放，不提供公网访问能力）；
 * - 纯 Node.js 18+ 原生 http 模块，零第三方依赖；
 * - 导出给前台的同步 JSON 严格脱敏，仅输出零售价、参考价与是否有货状态；
 * - 合规：不包含任何抓取上游网站、绕过 Cloudflare 验证的代码；数据来自老板
 *   在浏览器正常验证后复制 / 导出的价目文本。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseUpstream } from './parser.mjs';
import {
  evaluateProducts,
  buildSyncPayload,
  buildRestockList,
  buildWorkerCatalogItems,
  DEFAULT_TARGET_MARGIN_PCT,
  DEFAULT_RESTOCK_THRESHOLD,
  MIN_MARGIN_PCT,
  MAX_MARGIN_PCT,
} from './pricing.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 4329;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

/* ------------------------------ 内联单页 UI ------------------------------- */

const HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>私有上游监控与调价台 · 仅本机</title>
<style>
  :root {
    --bg: #f1f4f8;
    --card: #ffffff;
    --text: #17202a;
    --muted: #5b6675;
    --border: #d8dee8;
    --accent: #0f766e;
    --accent-soft: #e6f4f2;
    --red: #b91c1c;
    --red-soft: #fee2e2;
    --amber: #b45309;
    --amber-soft: #fef3c7;
    --green: #15803d;
    --green-soft: #dcfce7;
    --gray-soft: #e5e7eb;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    font-size: 14px;
    line-height: 1.5;
  }
  header.top {
    background: #0b2b2a;
    color: #f0fdfa;
    padding: 16px 24px;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
  }
  header.top h1 { font-size: 18px; margin: 0; font-weight: 650; letter-spacing: 0.02em; }
  header.top .sub { font-size: 12px; color: #99d5cf; }
  main.wrap { max-width: 1420px; margin: 0 auto; padding: 18px 20px 40px; display: grid; gap: 14px; }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 14px 16px;
  }
  .card h2 { font-size: 14px; margin: 0 0 10px; font-weight: 650; display: flex; align-items: center; gap: 8px; }
  .card h2 .hint { font-size: 12px; font-weight: 400; color: var(--muted); }
  textarea, input[type="text"], input[type="number"], input[type="password"], select {
    font: inherit;
    color: var(--text);
    background: #fff;
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 6px 8px;
    outline: none;
  }
  textarea:focus, input:focus, select:focus { border-color: var(--accent); box-shadow: 0 0 0 2px rgba(15,118,110,0.12); }
  textarea { width: 100%; resize: vertical; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; }
  button {
    font: inherit;
    border: 1px solid var(--border);
    background: #fff;
    color: var(--text);
    border-radius: 6px;
    padding: 6px 11px;
    cursor: pointer;
    white-space: nowrap;
  }
  button:hover { background: #f8fafc; }
  button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  button.primary:hover { background: #0b5f59; }
  button.danger { color: var(--red); border-color: #f1b5b5; }
  button.small { padding: 3px 7px; font-size: 12px; }
  button:disabled { opacity: 0.55; cursor: not-allowed; }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .row + .row { margin-top: 8px; }
  .grow { flex: 1 1 220px; }
  .muted { color: var(--muted); }
  .small { font-size: 12px; }
  .mono { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
  .import-grid { display: grid; grid-template-columns: 1fr auto; gap: 12px; align-items: start; }
  @media (max-width: 860px) { .import-grid { grid-template-columns: 1fr; } }
  .summary-bar { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 10px; }
  .metric {
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 6px 10px;
    min-width: 118px;
    background: #fbfcfe;
  }
  .metric .k { font-size: 11px; color: var(--muted); }
  .metric .v { font-size: 16px; font-weight: 650; }
  .metric.bad .v { color: var(--red); }
  .metric.warn .v { color: var(--amber); }
  .metric.ok .v { color: var(--green); }
  .table-wrap { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; min-width: 1180px; }
  th, td { border-bottom: 1px solid var(--border); padding: 8px 6px; vertical-align: top; text-align: left; }
  th { font-size: 12px; color: var(--muted); font-weight: 600; background: #f8fafc; white-space: nowrap; }
  td input[type="number"] { width: 82px; }
  td input.wide { width: 96px; }
  .prod-name { font-weight: 600; }
  .prod-meta { font-size: 11px; color: var(--muted); margin-top: 2px; }
  .badge {
    display: inline-block;
    font-size: 11px;
    padding: 2px 7px;
    border-radius: 999px;
    font-weight: 600;
    white-space: nowrap;
    margin: 0 4px 4px 0;
  }
  .badge.red { background: var(--red-soft); color: var(--red); }
  .badge.amber { background: var(--amber-soft); color: var(--amber); }
  .badge.green { background: var(--green-soft); color: var(--green); }
  .badge.gray { background: var(--gray-soft); color: #4b5563; }
  .badge.teal { background: var(--accent-soft); color: var(--accent); }
  .alert-text { color: var(--red); font-size: 11px; margin-top: 2px; max-width: 220px; }
  .warn-text { color: var(--amber); font-size: 11px; margin-top: 2px; }
  .margin-box { min-width: 96px; }
  .margin-box .big { font-weight: 650; }
  .margin-box.bad .big { color: var(--red); }
  .margin-slider { width: 74px; vertical-align: middle; }
  .cell-stack { display: flex; flex-direction: column; gap: 4px; }
  .cell-inline { display: flex; align-items: center; gap: 4px; }
  .log {
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 12px;
    background: #0f172a;
    color: #dbeafe;
    border-radius: 6px;
    padding: 8px 10px;
    min-height: 44px;
    max-height: 190px;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
  @media (max-width: 980px) { .grid-2 { grid-template-columns: 1fr; } }
  .divider { height: 1px; background: var(--border); margin: 12px 0; }
  footer.note { font-size: 12px; color: var(--muted); padding: 0 4px; }
  footer.note strong { color: var(--text); }
  .empty { padding: 26px 8px; text-align: center; color: var(--muted); }
  .field-label { font-size: 11px; color: var(--muted); }
  .inline-form { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
  .inline-form label { display: flex; flex-direction: column; gap: 3px; font-size: 12px; color: var(--muted); }
</style>
</head>
<body>
<header class="top">
  <h1>电商策库 · 私有上游监控与调价台</h1>
  <span class="sub">仅本机运行（127.0.0.1:4329）· 成本与利润率不离开本机 · 导出自动脱敏</span>
</header>
<main class="wrap">

  <section class="card">
    <h2>1. 导入上游价目 <span class="hint">在浏览器正常通过上游验证后，复制 / 导出价目文本粘贴到下方（支持 CSV / JSON / 多行纯文本）</span></h2>
    <div class="import-grid">
      <div>
        <textarea id="upstreamText" rows="6" placeholder="示例：&#10;商品编码,商品名称,进货价,库存&#10;chatgpt-plus,ChatGPT Plus 官方代充,102,18&#10;&#10;或纯文本：ChatGPT Plus 官方代充 进货价 102 库存 18"></textarea>
        <div class="row" style="margin-top:8px">
          <select id="formatSelect" title="解析格式">
            <option value="auto">自动识别格式</option>
            <option value="csv">CSV / TSV</option>
            <option value="json">JSON 数组</option>
            <option value="text">纯文本</option>
          </select>
          <input type="file" id="fileInput" accept=".csv,.tsv,.txt,.json,text/csv,application/json,text/plain" />
          <button class="primary" id="parseBtn">解析并导入</button>
          <button id="sampleBtn">载入示例 CSV</button>
          <button class="danger" id="clearBtn">清空商品</button>
        </div>
        <div class="small muted" id="parseMessage" style="margin-top:6px"></div>
      </div>
      <div class="small muted" style="max-width:300px">
        <div><strong>解析说明</strong></div>
        <div>CSV 表头会自动映射：商品编码 / 商品名称 / 进货价 / 库存 / 分类 / 规格 / 交付时效 / 使用说明。</div>
        <div style="margin-top:6px">纯文本支持「商品名 进货价：¥98 库存：12」「商品名 | 98 | 12」以及分行写法。</div>
        <div style="margin-top:6px">商品状态保存在当前浏览器本地存储，不会写入仓库或上传外网。</div>
      </div>
    </div>
  </section>

  <section class="card">
    <h2>2. 全局定价与库存规则 <span class="hint">目标毛利率强制锁定 15% ~ 30%，低于 15% 触发红警</span></h2>
    <div class="inline-form">
      <label>全局目标毛利率（%）
        <span class="cell-inline">
          <input type="range" id="globalMarginRange" min="15" max="30" step="1" value="22" />
          <input type="number" id="globalMargin" min="15" max="30" step="1" value="22" style="width:70px" />
        </span>
      </label>
      <label>缺货预警阈值（&lt;= 阈值标 NEED_RESTOCK）
        <input type="number" id="restockThreshold" min="0" step="1" value="5" style="width:90px" />
      </label>
      <span class="small muted">默认目标毛利率 22%；非会员参考价约按目标 +6% 并落在 25% ~ 30%。</span>
    </div>
    <div class="summary-bar" id="summaryBar"></div>
  </section>

  <section class="card">
    <h2>3. 商品监控与调价 <span class="hint">手动改价或折后价低于 15% 红线会立即标红并给出保底最低售价</span></h2>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>商品</th>
            <th>进货成本</th>
            <th>上游库存</th>
            <th>本地卡密库存</th>
            <th>目标毛利率</th>
            <th>商店 Pro 会员价</th>
            <th>折后价（可选）</th>
            <th>非会员参考价</th>
            <th>单单毛利 / 实际毛利率</th>
            <th>状态与预警</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody id="productBody"></tbody>
      </table>
      <div class="empty" id="emptyHint">暂无商品。请在上方粘贴上游价目后点击「解析并导入」，或点击「载入示例 CSV」。</div>
    </div>
  </section>

  <div class="grid-2">
    <section class="card">
      <h2>4. 导出 <span class="hint">前台同步 JSON 严格剔除成本、利润率与库存数量</span></h2>
      <div class="row">
        <button class="primary" id="exportSyncBtn">导出脱敏前台同步 JSON</button>
        <button id="exportMdBtn">导出补货采购单 Markdown</button>
        <button id="exportCsvBtn">导出补货采购单 CSV</button>
      </div>
      <div class="row">
        <span class="small muted">脱敏 JSON 实时预览（仅含 SKU、名称、会员价、参考价、是否有货状态）：</span>
      </div>
      <textarea id="syncPreview" rows="12" readonly style="margin-top:6px"></textarea>
      <div class="small muted" style="margin-top:6px">命令行同步预览：node tools/supplier-monitor/sync-to-site.mjs --input &lt;导出文件&gt; --dry-run</div>
    </section>

    <section class="card">
      <h2>5. Worker 实时卡密库存联动 <span class="hint">对接 workers/alipay-store-api</span></h2>
      <div class="inline-form">
        <label class="grow">Worker 地址
          <input type="text" id="workerBase" placeholder="https://ecom-space-store-api.xxx.workers.dev" />
        </label>
        <label class="grow">ADMIN_TOKEN
          <input type="password" id="workerToken" placeholder="仅本次会话内存使用，不保存" autocomplete="off" />
        </label>
      </div>
      <div class="row" style="margin-top:10px">
        <button class="primary" id="syncStockBtn">查询并同步实时卡密库存</button>
        <button id="pushCatalogBtn">推送脱敏价格表到 Worker KV</button>
      </div>
      <div class="small muted" style="margin-top:6px">推送内容仅包含 SKU、名称、规格、会员价、参考价、使用说明，不含成本与利润率。</div>
      <div class="divider"></div>
      <div class="log" id="workerLog">等待操作。</div>
      <div id="waitRestockWrap" style="margin-top:10px"></div>
    </section>
  </div>

  <footer class="note">
    <strong>合规与隐私红线：</strong>本工具仅在本机 127.0.0.1 运行，不提供任何抓取上游网站或绕过人机验证的功能；价目数据来自你在浏览器正常通过验证后手动复制 / 导出的内容。前台同步 JSON 绝不包含进货成本、利润率、库存数量或上游来源；请勿将本工具端口暴露到公网或提交含真实进货价的导出文件到公开仓库。
  </footer>
</main>

<script>
(function () {
  'use strict';

  var storageName = 'sm' + '_state_v1';
  var state = {
    products: [],
    settings: { targetMarginPct: 22, restockThreshold: 5 },
    workerBase: ''
  };
  var lastEval = null;
  var rowRefs = [];
  var evalSeq = 0;
  var recalcTimer = null;

  var upstreamText = document.getElementById('upstreamText');
  var formatSelect = document.getElementById('formatSelect');
  var fileInput = document.getElementById('fileInput');
  var parseMessage = document.getElementById('parseMessage');
  var productBody = document.getElementById('productBody');
  var emptyHint = document.getElementById('emptyHint');
  var summaryBar = document.getElementById('summaryBar');
  var syncPreview = document.getElementById('syncPreview');
  var workerBaseInput = document.getElementById('workerBase');
  var workerTokenInput = document.getElementById('workerToken');
  var workerLog = document.getElementById('workerLog');
  var waitRestockWrap = document.getElementById('waitRestockWrap');
  var globalMarginRange = document.getElementById('globalMarginRange');
  var globalMarginInput = document.getElementById('globalMargin');
  var restockThresholdInput = document.getElementById('restockThreshold');

  function $(id) { return document.getElementById(id); }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function money(n) {
    if (n === null || n === undefined || !isFinite(n)) return '--';
    var num = Number(n);
    return '¥' + (Math.round(num * 100) / 100).toString();
  }

  function pct(n) {
    if (n === null || n === undefined || !isFinite(n)) return '--';
    return Number(n).toFixed(1) + '%';
  }

  function numOrNull(value) {
    if (value === '' || value === null || value === undefined) return null;
    var n = Number(value);
    return isFinite(n) ? n : null;
  }

  function logLine(text) {
    var now = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    workerLog.textContent = '[' + now + '] ' + text + '\\n' + workerLog.textContent;
  }

  function saveState() {
    try {
      localStorage.setItem(storageName, JSON.stringify({
        products: state.products,
        settings: state.settings,
        workerBase: state.workerBase
      }));
    } catch (err) { /* ignore quota errors */ }
  }

  function loadState() {
    try {
      var raw = localStorage.getItem(storageName);
      if (!raw) return false;
      var data = JSON.parse(raw);
      if (data && Array.isArray(data.products)) state.products = data.products;
      if (data && data.settings) {
        state.settings.targetMarginPct = Number(data.settings.targetMarginPct) || 22;
        state.settings.restockThreshold = data.settings.restockThreshold !== undefined ? Number(data.settings.restockThreshold) : 5;
      }
      if (data && typeof data.workerBase === 'string') state.workerBase = data.workerBase;
      return true;
    } catch (err) { return false; }
  }

  function syncGlobalInputs() {
    var m = Number(state.settings.targetMarginPct) || 22;
    if (m < 15) m = 15;
    if (m > 30) m = 30;
    state.settings.targetMarginPct = m;
    globalMarginRange.value = String(m);
    globalMarginInput.value = String(m);
    restockThresholdInput.value = String(state.settings.restockThreshold);
    workerBaseInput.value = state.workerBase || '';
  }

  function postJson(url, body) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok || data.ok === false) {
          throw new Error(data.error || ('请求失败 HTTP ' + res.status));
        }
        return data;
      });
    });
  }

  function scheduleRecalc(delay) {
    if (recalcTimer) clearTimeout(recalcTimer);
    recalcTimer = setTimeout(function () { recalc(); }, delay === undefined ? 120 : delay);
  }

  function recalc() {
    var seq = ++evalSeq;
    postJson('/api/evaluate', { products: state.products, settings: state.settings })
      .then(function (data) {
        if (seq !== evalSeq) return;
        lastEval = data;
        updateComputed();
        renderSummary();
        syncPreview.value = JSON.stringify(data.syncPreview, null, 2);
      })
      .catch(function (err) {
        logLine('计算失败：' + err.message);
      });
  }

  function buildRows() {
    productBody.innerHTML = '';
    rowRefs = [];
    emptyHint.style.display = state.products.length === 0 ? 'block' : 'none';

    state.products.forEach(function (product, index) {
      var tr = document.createElement('tr');

      // 商品信息
      var tdProd = document.createElement('td');
      var nameDiv = el('div', 'prod-name', product.name || product.skuId || '未命名商品');
      var metaDiv = el('div', 'prod-meta', (product.skuId || '无 SKU') + (product.category ? ' · ' + product.category : ''));
      tdProd.appendChild(nameDiv);
      tdProd.appendChild(metaDiv);
      if (product.spec) tdProd.appendChild(el('div', 'prod-meta', product.spec));
      tr.appendChild(tdProd);

      // 进货成本
      var tdCost = document.createElement('td');
      var costInput = document.createElement('input');
      costInput.type = 'number';
      costInput.min = '0';
      costInput.step = '0.01';
      costInput.value = product.cost === null || product.cost === undefined ? '' : String(product.cost);
      costInput.addEventListener('input', function () {
        state.products[index].cost = numOrNull(costInput.value);
        saveState();
        scheduleRecalc();
      });
      tdCost.appendChild(costInput);
      tr.appendChild(tdCost);

      // 上游库存
      var tdUp = document.createElement('td');
      var upInput = document.createElement('input');
      upInput.type = 'number';
      upInput.min = '0';
      upInput.step = '1';
      upInput.value = product.upstreamStock === null || product.upstreamStock === undefined ? '' : String(product.upstreamStock);
      upInput.addEventListener('input', function () {
        state.products[index].upstreamStock = numOrNull(upInput.value);
        saveState();
        scheduleRecalc();
      });
      tdUp.appendChild(upInput);
      tr.appendChild(tdUp);

      // 本地卡密库存
      var tdLocal = document.createElement('td');
      var localInput = document.createElement('input');
      localInput.type = 'number';
      localInput.min = '0';
      localInput.step = '1';
      localInput.value = product.localStock === null || product.localStock === undefined ? '' : String(product.localStock);
      localInput.addEventListener('input', function () {
        state.products[index].localStock = numOrNull(localInput.value);
        saveState();
        scheduleRecalc();
      });
      tdLocal.appendChild(localInput);
      tr.appendChild(tdLocal);

      // 目标毛利率（行级覆盖）
      var tdMargin = document.createElement('td');
      var marginStack = el('div', 'cell-stack');
      var marginLine = el('div', 'cell-inline');
      var marginRange = document.createElement('input');
      marginRange.type = 'range';
      marginRange.className = 'margin-slider';
      marginRange.min = '15';
      marginRange.max = '30';
      marginRange.step = '1';
      var hasOverride = product.targetMarginPct !== null && product.targetMarginPct !== undefined && product.targetMarginPct !== '';
      var marginValue = hasOverride ? Number(product.targetMarginPct) : Number(state.settings.targetMarginPct);
      if (!isFinite(marginValue)) marginValue = 22;
      if (marginValue < 15) marginValue = 15;
      if (marginValue > 30) marginValue = 30;
      marginRange.value = String(marginValue);
      var marginNum = document.createElement('input');
      marginNum.type = 'number';
      marginNum.min = '15';
      marginNum.max = '30';
      marginNum.step = '1';
      marginNum.style.width = '58px';
      marginNum.value = String(marginValue);
      function applyRowMargin(raw) {
        var v = Number(raw);
        if (!isFinite(v)) v = 22;
        if (v < 15) v = 15;
        if (v > 30) v = 30;
        state.products[index].targetMarginPct = v;
        marginRange.value = String(v);
        marginNum.value = String(v);
        saveState();
        scheduleRecalc(40);
      }
      marginRange.addEventListener('input', function () { applyRowMargin(marginRange.value); });
      marginNum.addEventListener('input', function () { applyRowMargin(marginNum.value); });
      marginLine.appendChild(marginRange);
      marginLine.appendChild(marginNum);
      marginStack.appendChild(marginLine);
      var followBtn = el('button', 'small', hasOverride ? '已覆盖 · 跟随全局' : '跟随全局');
      followBtn.type = 'button';
      followBtn.title = '清除单品行覆盖，跟随全局目标毛利率';
      followBtn.addEventListener('click', function () {
        delete state.products[index].targetMarginPct;
        saveState();
        buildRows();
        recalc();
      });
      marginStack.appendChild(followBtn);
      tdMargin.appendChild(marginStack);
      tr.appendChild(tdMargin);

      // 会员价（手动覆盖）
      var tdMember = document.createElement('td');
      var memberStack = el('div', 'cell-stack');
      var memberLine = el('div', 'cell-inline');
      var memberInput = document.createElement('input');
      memberInput.type = 'number';
      memberInput.min = '0';
      memberInput.step = '0.01';
      memberInput.className = 'wide';
      memberInput.value = product.manualPrice === null || product.manualPrice === undefined ? '' : String(product.manualPrice);
      memberInput.addEventListener('input', function () {
        state.products[index].manualPrice = numOrNull(memberInput.value);
        saveState();
        scheduleRecalc();
      });
      memberLine.appendChild(memberInput);
      var resetMemberBtn = el('button', 'small', '自动');
      resetMemberBtn.type = 'button';
      resetMemberBtn.title = '清除手动价，按目标毛利率自动计算';
      resetMemberBtn.addEventListener('click', function () {
        state.products[index].manualPrice = null;
        memberInput.value = '';
        saveState();
        scheduleRecalc();
      });
      memberLine.appendChild(resetMemberBtn);
      memberStack.appendChild(memberLine);
      var memberNote = el('div', 'field-label', '');
      memberStack.appendChild(memberNote);
      tdMember.appendChild(memberStack);
      tr.appendChild(tdMember);

      // 折后价
      var tdDiscount = document.createElement('td');
      var discountInput = document.createElement('input');
      discountInput.type = 'number';
      discountInput.min = '0';
      discountInput.step = '0.01';
      discountInput.className = 'wide';
      discountInput.placeholder = '可选';
      discountInput.value = product.discountPrice === null || product.discountPrice === undefined ? '' : String(product.discountPrice);
      discountInput.addEventListener('input', function () {
        state.products[index].discountPrice = numOrNull(discountInput.value);
        saveState();
        scheduleRecalc();
      });
      tdDiscount.appendChild(discountInput);
      tr.appendChild(tdDiscount);

      // 非会员参考价
      var tdRef = document.createElement('td');
      var refPriceDiv = el('div', 'big', '--');
      var refProfitDiv = el('div', 'field-label', '');
      tdRef.appendChild(refPriceDiv);
      tdRef.appendChild(refProfitDiv);
      tr.appendChild(tdRef);

      // 单单毛利 / 实际毛利率
      var tdProfit = document.createElement('td');
      var profitBox = el('div', 'margin-box');
      var profitBig = el('div', 'big', '--');
      var profitMt = el('div', 'field-label', '');
      var profitDisc = el('div', 'field-label', '');
      profitBox.appendChild(profitBig);
      profitBox.appendChild(profitMt);
      profitBox.appendChild(profitDisc);
      tdProfit.appendChild(profitBox);
      tr.appendChild(tdProfit);

      // 状态与预警
      var tdStatus = document.createElement('td');
      var statusBox = el('div', '');
      tdStatus.appendChild(statusBox);
      tr.appendChild(tdStatus);

      // 操作
      var tdOps = document.createElement('td');
      var delBtn = el('button', 'small danger', '删除');
      delBtn.type = 'button';
      delBtn.addEventListener('click', function () {
        state.products.splice(index, 1);
        saveState();
        buildRows();
        recalc();
      });
      tdOps.appendChild(delBtn);
      tr.appendChild(tdOps);

      productBody.appendChild(tr);
      rowRefs.push({
        tr: tr,
        memberInput: memberInput,
        memberNote: memberNote,
        refPriceDiv: refPriceDiv,
        refProfitDiv: refProfitDiv,
        profitBox: profitBox,
        profitBig: profitBig,
        profitMt: profitMt,
        profitDisc: profitDisc,
        statusBox: statusBox
      });
    });
  }

  function updateComputed() {
    if (!lastEval || !Array.isArray(lastEval.items)) return;
    lastEval.items.forEach(function (item, index) {
      var ref = rowRefs[index];
      if (!ref) return;

      ref.memberInput.placeholder = '自动 ' + money(item.autoMemberPrice);
      ref.memberNote.textContent = item.memberPriceSource === 'manual'
        ? '手动价 ' + money(item.memberPrice) + '（保底 ' + money(item.minViablePrice) + '）'
        : '自动计算（目标 ' + item.targetMarginPct + '%）';
      ref.memberNote.style.color = item.memberBelowFloor ? '#b91c1c' : '#5b6675';

      ref.refPriceDiv.textContent = money(item.referencePrice);
      ref.refProfitDiv.textContent = '毛利 ' + money(item.referenceProfit) + ' / ' + pct(item.referenceMarginPctActual);
      ref.refProfitDiv.style.color = item.referenceBelowFloor ? '#b91c1c' : '#5b6675';

      ref.profitBox.className = 'margin-box' + (item.belowFloor ? ' bad' : '');
      ref.profitBig.textContent = money(item.memberProfit);
      ref.profitMt.textContent = '毛利率 ' + pct(item.memberMarginPct);
      ref.profitMt.style.color = item.memberBelowFloor ? '#b91c1c' : '#5b6675';
      if (item.discountPrice !== null && item.discountPrice !== undefined) {
        ref.profitDisc.textContent = '折后 ' + money(item.discountPrice) + ' 毛利 ' + money(item.discountProfit) + ' / ' + pct(item.discountMarginPct);
        ref.profitDisc.style.color = item.discountBelowFloor ? '#b91c1c' : '#5b6675';
      } else {
        ref.profitDisc.textContent = '';
      }

      var box = ref.statusBox;
      box.innerHTML = '';
      if (item.belowFloor) {
        var red = el('span', 'badge red', '利润红线 < 15%');
        box.appendChild(red);
        var redText = el('div', 'alert-text', '保底最低售价 ' + money(item.minViablePrice) + '（Math.ceil(cost / 0.85)）');
        box.appendChild(redText);
      }
      if (item.stockStatus === 'OUT_OF_STOCK') {
        box.appendChild(el('span', 'badge red', '缺货 OUT_OF_STOCK'));
      } else if (item.stockStatus === 'NEED_RESTOCK') {
        box.appendChild(el('span', 'badge amber', '需补货 NEED_RESTOCK'));
      } else if (item.stockStatus === 'OK') {
        box.appendChild(el('span', 'badge green', '库存正常'));
      } else {
        box.appendChild(el('span', 'badge gray', '库存未知'));
      }
      if (item.active === false) box.appendChild(el('span', 'badge gray', '已下架'));
      if (item.belowFloor && item.minViablePrice > (item.memberPrice || 0)) {
        box.appendChild(el('div', 'warn-text', '建议会员价 >= ' + money(item.minViablePrice)));
      }
      if (item.needRestock) {
        box.appendChild(el('div', 'warn-text', '建议补货 ' + item.suggestedRestockQty + ' 件，约 ' + money(item.estimatedRestockCost)));
      }
    });
  }

  function renderSummary() {
    if (!lastEval) return;
    var s = lastEval.summary;
    var st = lastEval.settings;
    summaryBar.innerHTML = '';
    function addMetric(label, value, cls) {
      var m = el('div', 'metric' + (cls ? ' ' + cls : ''));
      m.appendChild(el('div', 'k', label));
      m.appendChild(el('div', 'v', value));
      summaryBar.appendChild(m);
    }
    addMetric('商品总数', String(s.total), '');
    addMetric('利润红线预警', String(s.belowFloor), s.belowFloor > 0 ? 'bad' : 'ok');
    addMetric('需补货 SKU', String(s.needRestock), s.needRestock > 0 ? 'warn' : 'ok');
    addMetric('缺货 SKU', String(s.outOfStock), s.outOfStock > 0 ? 'bad' : 'ok');
    addMetric('预计补货成本', money(s.totalEstimatedRestockCost), '');
    addMetric('全局目标毛利率', st.targetMarginPct + '%', '');
    addMetric('当前生效参考毛利率', st.referenceMarginPct + '%', '');
    if (st.targetClamped) {
      addMetric('目标毛利率已锁定', '15% ~ 30%', 'warn');
    }
  }

  function mergeParsedItems(items) {
    var existingMap = {};
    state.products.forEach(function (p) { existingMap[p.skuId] = p; });
    var added = 0;
    var updated = 0;
    items.forEach(function (item) {
      var old = existingMap[item.skuId];
      if (old) {
        old.name = item.name || old.name;
        old.category = item.category || old.category || '';
        old.spec = item.spec || old.spec || '';
        old.delivery = item.delivery || old.delivery || '';
        old.instructions = item.instructions || old.instructions || '';
        old.cost = item.cost;
        old.upstreamStock = item.upstreamStock;
        if (item.manualPrice !== undefined) old.manualPrice = item.manualPrice;
        updated += 1;
      } else {
        var product = {
          skuId: item.skuId,
          name: item.name,
          category: item.category || '',
          spec: item.spec || '',
          delivery: item.delivery || '',
          instructions: item.instructions || '',
          cost: item.cost,
          upstreamStock: item.upstreamStock,
          localStock: null,
          targetMarginPct: null,
          manualPrice: item.manualPrice !== undefined ? item.manualPrice : null,
          discountPrice: null,
          active: true
        };
        state.products.push(product);
        existingMap[product.skuId] = product;
        added += 1;
      }
    });
    return { added: added, updated: updated };
  }

  function handleParsedResponse(data, context) {
    if (!data.items || data.items.length === 0) {
      parseMessage.textContent = '未解析到有效商品' + (data.warnings && data.warnings.length ? '：' + data.warnings.join('；') : '');
      parseMessage.style.color = '#b91c1c';
      return;
    }
    var result = mergeParsedItems(data.items);
    saveState();
    buildRows();
    recalc();
    var msg = context + '：识别 ' + data.items.length + ' 条（新增 ' + result.added + '，更新 ' + result.updated + '）';
    if (data.warnings && data.warnings.length) msg += '；提示：' + data.warnings.slice(0, 5).join('；');
    parseMessage.textContent = msg;
    parseMessage.style.color = '#15803d';
  }

  $('parseBtn').addEventListener('click', function () {
    var text = upstreamText.value;
    if (!text.trim()) {
      parseMessage.textContent = '请先粘贴上游价目文本，或选择文件导入。';
      parseMessage.style.color = '#b91c1c';
      return;
    }
    parseMessage.textContent = '解析中...';
    parseMessage.style.color = '#5b6675';
    postJson('/api/parse', { text: text, format: formatSelect.value })
      .then(function (data) { handleParsedResponse(data, '解析完成'); })
      .catch(function (err) {
        parseMessage.textContent = '解析失败：' + err.message;
        parseMessage.style.color = '#b91c1c';
      });
  });

  $('sampleBtn').addEventListener('click', function () {
    fetch('/api/sample')
      .then(function (res) { return res.text(); })
      .then(function (text) {
        upstreamText.value = text;
        formatSelect.value = 'csv';
        return postJson('/api/parse', { text: text, format: 'csv' });
      })
      .then(function (data) { handleParsedResponse(data, '示例数据'); })
      .catch(function (err) {
        parseMessage.textContent = '载入示例失败：' + err.message;
        parseMessage.style.color = '#b91c1c';
      });
  });

  fileInput.addEventListener('change', function () {
    var file = fileInput.files && fileInput.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      upstreamText.value = String(reader.result || '');
      parseMessage.textContent = '已读取文件 ' + file.name + '，点击「解析并导入」或等待自动解析。';
      parseMessage.style.color = '#5b6675';
      postJson('/api/parse', { text: upstreamText.value, format: formatSelect.value })
        .then(function (data) { handleParsedResponse(data, '文件 ' + file.name); })
        .catch(function (err) {
          parseMessage.textContent = '解析失败：' + err.message;
          parseMessage.style.color = '#b91c1c';
        });
    };
    reader.readAsText(file, 'utf-8');
    fileInput.value = '';
  });

  $('clearBtn').addEventListener('click', function () {
    if (state.products.length === 0) return;
    if (!window.confirm('确认清空当前所有商品？')) return;
    state.products = [];
    saveState();
    buildRows();
    recalc();
    syncPreview.value = '';
    parseMessage.textContent = '已清空商品列表。';
    parseMessage.style.color = '#5b6675';
  });

  function onGlobalMarginChange(raw) {
    var v = Number(raw);
    if (!isFinite(v)) v = 22;
    if (v < 15) v = 15;
    if (v > 30) v = 30;
    state.settings.targetMarginPct = v;
    globalMarginRange.value = String(v);
    globalMarginInput.value = String(v);
    saveState();
    scheduleRecalc(40);
  }
  globalMarginRange.addEventListener('input', function () { onGlobalMarginChange(globalMarginRange.value); });
  globalMarginInput.addEventListener('input', function () { onGlobalMarginChange(globalMarginInput.value); });
  restockThresholdInput.addEventListener('input', function () {
    var v = Number(restockThresholdInput.value);
    if (!isFinite(v) || v < 0) v = 0;
    state.settings.restockThreshold = Math.floor(v);
    saveState();
    scheduleRecalc(60);
  });
  workerBaseInput.addEventListener('input', function () {
    state.workerBase = workerBaseInput.value.trim();
    saveState();
  });

  function downloadText(filename, text, mime) {
    var blob = new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function stamp() {
    var d = new Date();
    function pad(n) { return n < 10 ? '0' + n : String(n); }
    return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes());
  }

  $('exportSyncBtn').addEventListener('click', function () {
    postJson('/api/export/sync', { products: state.products, settings: state.settings })
      .then(function (data) {
        var text = JSON.stringify(data.payload, null, 2);
        syncPreview.value = text;
        downloadText('store-catalog-sync-' + stamp() + '.json', text, 'application/json');
        logLine('已导出脱敏前台同步 JSON（' + data.payload.products.length + ' 个商品，不含成本与利润率）');
      })
      .catch(function (err) { logLine('导出同步 JSON 失败：' + err.message); });
  });

  $('exportMdBtn').addEventListener('click', function () {
    postJson('/api/export/restock', { products: state.products, settings: state.settings, format: 'markdown' })
      .then(function (data) {
        downloadText('restock-list-' + stamp() + '.md', data.content, 'text/markdown');
        logLine('已导出补货采购单 Markdown');
      })
      .catch(function (err) { logLine('导出补货单失败：' + err.message); });
  });

  $('exportCsvBtn').addEventListener('click', function () {
    postJson('/api/export/restock', { products: state.products, settings: state.settings, format: 'csv' })
      .then(function (data) {
        downloadText('restock-list-' + stamp() + '.csv', data.content, 'text/csv');
        logLine('已导出补货采购单 CSV');
      })
      .catch(function (err) { logLine('导出补货单失败：' + err.message); });
  });

  $('syncStockBtn').addEventListener('click', function () {
    var base = workerBaseInput.value.trim();
    var token = workerTokenInput.value.trim();
    if (!base) { logLine('请先填写 Worker 地址'); return; }
    if (!token) { logLine('请先填写 ADMIN_TOKEN'); return; }
    state.workerBase = base;
    saveState();
    logLine('正在查询 Worker 实时卡密库存...');
    postJson('/api/worker/summary', { apiBase: base, adminToken: token })
      .then(function (data) {
        var summary = data.summary || {};
        var stocks = Array.isArray(summary.stocks) ? summary.stocks : [];
        var bySku = {};
        stocks.forEach(function (row) { bySku[row.skuId] = row; });
        var updated = 0;
        state.products.forEach(function (p) {
          if (Object.prototype.hasOwnProperty.call(bySku, p.skuId)) {
            p.localStock = Number(bySku[p.skuId].remaining) || 0;
            updated += 1;
          }
        });
        saveState();
        buildRows();
        recalc();
        logLine('已同步卡密库存：更新 ' + updated + ' 个 SKU；Worker 商品数 ' + stocks.length + '。');
        renderWaitRestock(summary.waitRestockOrders || []);
      })
      .catch(function (err) { logLine('查询库存失败：' + err.message); });
  });

  function renderWaitRestock(orders) {
    waitRestockWrap.innerHTML = '';
    var title = el('div', 'small', '待补发订单（PAID_WAIT_RESTOCK）：' + orders.length + ' 笔');
    title.style.fontWeight = '600';
    waitRestockWrap.appendChild(title);
    if (!orders.length) return;
    var list = el('div', 'small mono');
    list.style.marginTop = '4px';
    list.style.whiteSpace = 'pre-wrap';
    list.textContent = orders.map(function (o) {
      return o.orderNo + ' | ' + o.skuId + ' x' + o.quantity + ' | ' + money(o.amount) + ' | ' + (o.paidAt || '');
    }).join('\\n');
    waitRestockWrap.appendChild(list);
  }

  $('pushCatalogBtn').addEventListener('click', function () {
    var base = workerBaseInput.value.trim();
    var token = workerTokenInput.value.trim();
    if (!base) { logLine('请先填写 Worker 地址'); return; }
    if (!token) { logLine('请先填写 ADMIN_TOKEN'); return; }
    state.workerBase = base;
    saveState();
    logLine('正在推送脱敏价格表到 Worker KV...');
    postJson('/api/worker/catalog-sync', {
      apiBase: base,
      adminToken: token,
      products: state.products,
      settings: state.settings
    })
      .then(function (data) {
        logLine('已推送 ' + data.pushed + ' 个脱敏商品到 Worker KV（不含成本与利润率）。');
      })
      .catch(function (err) { logLine('推送价格表失败：' + err.message); });
  });

  // 初始化
  var restored = loadState();
  syncGlobalInputs();
  buildRows();
  recalc();
  if (!restored) {
    parseMessage.textContent = '提示：首次使用可先点击「载入示例 CSV」体验完整流程。';
  } else if (state.products.length > 0) {
    parseMessage.textContent = '已从浏览器本地存储恢复 ' + state.products.length + ' 个商品。';
  }
})();
</script>
</body>
</html>`;

/* ------------------------------- 请求工具 -------------------------------- */

function send(res, status, body, headers = {}) {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(payload);
}

function sendJson(res, status, body, headers = {}) {
  send(res, status, body, {
    'Content-Type': 'application/json; charset=utf-8',
    ...headers,
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        const error = new Error('请求体超过 2MB 限制');
        error.statusCode = 413;
        reject(error);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', (error) => reject(error));
  });
}

async function readJsonBody(req) {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') throw new Error('请求体必须为 JSON 对象');
    return parsed;
  } catch (error) {
    const wrapped = new Error(`JSON 请求体解析失败：${error.message}`);
    wrapped.statusCode = 400;
    throw wrapped;
  }
}

function normalizeWorkerBase(raw) {
  const base = String(raw || '').trim().replace(/\/+$/, '');
  let url;
  try {
    url = new URL(base);
  } catch {
    const error = new Error('Worker 地址格式不正确');
    error.statusCode = 400;
    throw error;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    const error = new Error('Worker 地址仅支持 http/https');
    error.statusCode = 400;
    throw error;
  }
  return base;
}

async function callWorker(base, adminToken, pathname, options = {}) {
  const token = String(adminToken || '').trim();
  if (!token) {
    const error = new Error('缺少 ADMIN_TOKEN');
    error.statusCode = 400;
    throw error;
  }
  let response;
  try {
    response = await fetch(`${base}${pathname}`, {
      method: options.method || 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    const wrapped = new Error(
      `无法连接 Worker（${base}）：${error?.name === 'TimeoutError' ? '请求超时' : error.message}`
    );
    wrapped.statusCode = 502;
    throw wrapped;
  }
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!response.ok) {
    const message =
      data?.error?.message || data?.error || data?.message || `Worker 返回 HTTP ${response.status}`;
    const error = new Error(`Worker 请求失败（${response.status}）：${message}`);
    error.statusCode = 502;
    throw error;
  }
  return data;
}

function checkLocalHost(req) {
  const host = String(req.headers.host || '').toLowerCase();
  const hostname = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  return hostname === '127.0.0.1' || hostname === 'localhost';
}

/* --------------------------------- 路由 ---------------------------------- */

export function createServer() {
  return http.createServer(async (req, res) => {
    try {
      if (!checkLocalHost(req)) {
        sendJson(res, 403, { ok: false, error: '仅允许本机访问（Host 校验失败）' });
        return;
      }
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const { pathname } = url;
      const method = (req.method || 'GET').toUpperCase();

      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        send(res, 200, HTML, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:",
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          service: 'supplier-monitor',
          bind: `${DEFAULT_HOST}:${DEFAULT_PORT}`,
          now: new Date().toISOString(),
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/sample') {
        const sample = fs.readFileSync(path.join(__dirname, 'samples', 'upstream-sample.csv'), 'utf8');
        send(res, 200, sample, { 'Content-Type': 'text/csv; charset=utf-8' });
        return;
      }

      if (method === 'POST' && pathname === '/api/parse') {
        const body = await readJsonBody(req);
        const text = typeof body.text === 'string' ? body.text : '';
        const format = body.format || 'auto';
        try {
          const result = parseUpstream(text, { format });
          sendJson(res, 200, { ok: true, ...result });
        } catch (error) {
          sendJson(res, 400, { ok: false, error: error.message });
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/evaluate') {
        const body = await readJsonBody(req);
        const products = Array.isArray(body.products) ? body.products : [];
        const settings = body.settings && typeof body.settings === 'object' ? body.settings : {};
        const evaluated = evaluateProducts(products, settings);
        const syncPreview = buildSyncPayload(products, settings);
        sendJson(res, 200, { ok: true, ...evaluated, syncPreview });
        return;
      }

      if (method === 'POST' && pathname === '/api/export/sync') {
        const body = await readJsonBody(req);
        const products = Array.isArray(body.products) ? body.products : [];
        const settings = body.settings && typeof body.settings === 'object' ? body.settings : {};
        const meta = body.meta && typeof body.meta === 'object' ? body.meta : {};
        const payload = buildSyncPayload(products, settings, meta);
        sendJson(res, 200, { ok: true, payload });
        return;
      }

      if (method === 'POST' && pathname === '/api/export/restock') {
        const body = await readJsonBody(req);
        const products = Array.isArray(body.products) ? body.products : [];
        const settings = body.settings && typeof body.settings === 'object' ? body.settings : {};
        const format = String(body.format || url.searchParams.get('format') || 'markdown').toLowerCase();
        const content = buildRestockList(products, settings, format === 'csv' ? 'csv' : 'markdown');
        sendJson(res, 200, { ok: true, format: format === 'csv' ? 'csv' : 'markdown', content });
        return;
      }

      if (method === 'POST' && pathname === '/api/worker/summary') {
        const body = await readJsonBody(req);
        const base = normalizeWorkerBase(body.apiBase);
        const summary = await callWorker(base, body.adminToken, '/api/admin/stock/summary');
        sendJson(res, 200, { ok: true, summary });
        return;
      }

      if (method === 'POST' && pathname === '/api/worker/catalog-sync') {
        const body = await readJsonBody(req);
        const base = normalizeWorkerBase(body.apiBase);
        const products = Array.isArray(body.products) ? body.products : [];
        const settings = body.settings && typeof body.settings === 'object' ? body.settings : {};
        const items = buildWorkerCatalogItems(products, settings);
        const result = await callWorker(base, body.adminToken, '/api/admin/catalog/sync', {
          method: 'POST',
          body: { items, source: 'supplier-monitor', syncedAt: new Date().toISOString() },
        });
        sendJson(res, 200, { ok: true, pushed: items.length, result });
        return;
      }

      sendJson(res, 404, { ok: false, error: '接口不存在' });
    } catch (error) {
      const status = error?.statusCode || 500;
      if (status >= 500) {
        console.error('[supplier-monitor] 请求处理失败：', error?.message || error);
      }
      if (!res.headersSent) {
        sendJson(res, status, { ok: false, error: error?.message || '服务器内部错误' });
      } else {
        res.end();
      }
    }
  });
}

export function startServer({ port = Number(process.env.PORT) || DEFAULT_PORT, host = DEFAULT_HOST } = {}) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(port, host, () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      resolve({
        server,
        host,
        port: actualPort,
        url: `http://${host}:${actualPort}/`,
        close: () =>
          new Promise((closeResolve) => {
            server.close(() => closeResolve());
          }),
      });
    });
  });
}

const isDirectRun =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isDirectRun) {
  startServer()
    .then(({ url }) => {
      console.log('电商策库 · 私有上游监控与调价台已启动');
      console.log(`访问地址：${url}`);
      console.log('仅监听本机 127.0.0.1，不会暴露到公网。按 Ctrl+C 退出。');
      console.log(
        `默认规则：目标毛利率 ${DEFAULT_TARGET_MARGIN_PCT}%（锁定 ${MIN_MARGIN_PCT}% ~ ${MAX_MARGIN_PCT}%），补货阈值 ${DEFAULT_RESTOCK_THRESHOLD}`
      );
    })
    .catch((error) => {
      console.error(`启动失败：${error.message}`);
      process.exitCode = 1;
    });
}
