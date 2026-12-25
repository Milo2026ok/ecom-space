import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { readThresholds, saveSnapshot } from '../archive.js';
import { getSampleSkuMarginTable } from '../fixtures.js';
import { escapeHtml, renderOfflineHtml } from '../html-template.js';
import { matchColumn, parseNumber, readTabularFile } from '../tabular.js';
import type { ParsedTable, TriTimestamps } from '../types.js';

export interface SkuMarginOptions {
  inputPath?: string;
  outPath?: string;
  sample?: boolean;
  qucekuHome?: string;
}

export interface SkuMarginRow {
  sku: string;
  name: string;
  paid_price: number;
  platform_fee: number;
  commission_fee: number;
  shipping_insurance: number;
  return_loss: number;
  product_cost: number;
  packaging_cost: number;
  net_margin: number;
  margin_rate: number;
  min_price_line: number | null;
  price_break: boolean;
  loss_making: boolean;
  below_margin_line: boolean;
  alert: boolean;
  reasons: string[];
}

export interface SkuMarginResult {
  htmlPath: string;
  snapshotId: string;
  totalCount: number;
  alertCount: number;
  priceBreakCount: number;
  lossCount: number;
  minMarginLine: number;
  rows: SkuMarginRow[];
}

function nowCompact(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function parseRate(raw: string | undefined): number {
  if (!raw) return 0;
  const trimmed = raw.trim();
  const num = parseNumber(trimmed, 0);
  if (!trimmed.endsWith('%') && num > 1) {
    return num / 100;
  }
  return num;
}

/**
 * Deterministic stacked promo margin formula:
 * 毛利 = 实付 - 平台扣点 - 达人佣金 - 运费险 - 退货损耗 - 商品成本 - 包材成本
 */
export function runSkuMargin(options: SkuMarginOptions): SkuMarginResult {
  const isSample = Boolean(options.sample || !options.inputPath);
  const table: ParsedTable = isSample ? getSampleSkuMarginTable() : readTabularFile(options.inputPath!);
  const thresholds = readThresholds(options.qucekuHome);

  const cols = {
    sku: matchColumn(table.headers, ['SKU编码', 'SKU', '商品ID', 'sku']),
    name: matchColumn(table.headers, ['商品名称', 'SKU名称', '名称', 'name']),
    paid: matchColumn(table.headers, ['实付价', '实付', '到手价', 'paid_price']),
    platformRate: matchColumn(table.headers, ['平台扣点率', '扣点率', '平台扣点']),
    commissionRate: matchColumn(table.headers, ['达人佣金率', '佣金率', '达人佣金']),
    insurance: matchColumn(table.headers, ['运费险', 'shipping_insurance']),
    returnLoss: matchColumn(table.headers, ['退货损耗', 'return_loss']),
    cost: matchColumn(table.headers, ['商品成本', '成本价', '拿货价', 'cost']),
    packaging: matchColumn(table.headers, ['包材成本', '包材', '打包费', 'packaging']),
    minPrice: matchColumn(table.headers, ['控价底线', '保底价', '破价线', 'min_price']),
  };

  if (!cols.sku || !cols.paid || !cols.cost) {
    throw new Error(`核价表缺少必要列（需要 SKU编码 / 实付价 / 商品成本），当前表头：${table.headers.join('、')}`);
  }

  const rows: SkuMarginRow[] = [];
  for (const r of table.rows) {
    const sku = r[cols.sku] || '';
    if (!sku) continue;
    const name = cols.name ? r[cols.name] || sku : sku;
    const paid = parseNumber(r[cols.paid]);

    const rawPlat = cols.platformRate ? r[cols.platformRate] : '';
    const platformFee = cols.platformRate && (cols.platformRate.includes('率') || rawPlat.includes('%'))
      ? paid * parseRate(rawPlat)
      : parseNumber(rawPlat);

    const rawComm = cols.commissionRate ? r[cols.commissionRate] : '';
    const commissionFee = cols.commissionRate && (cols.commissionRate.includes('率') || rawComm.includes('%'))
      ? paid * parseRate(rawComm)
      : parseNumber(rawComm);

    const insurance = cols.insurance ? parseNumber(r[cols.insurance]) : 0;
    const returnLoss = cols.returnLoss ? parseNumber(r[cols.returnLoss]) : 0;
    const productCost = parseNumber(r[cols.cost]);
    const packagingCost = cols.packaging ? parseNumber(r[cols.packaging]) : 0;

    const netMargin = Number(
      (paid - platformFee - commissionFee - insurance - returnLoss - productCost - packagingCost).toFixed(2),
    );
    const marginRate = paid > 0 ? netMargin / paid : 0;

    const sheetMinPrice = cols.minPrice ? parseNumber(r[cols.minPrice], NaN) : NaN;
    const profileMinPrice = thresholds.sku_min_price[sku];
    const minPriceLine = Number.isFinite(profileMinPrice)
      ? profileMinPrice
      : Number.isFinite(sheetMinPrice)
        ? sheetMinPrice
        : null;

    const priceBreak = minPriceLine !== null && paid < minPriceLine;
    const lossMaking = netMargin < 0;
    const belowMarginLine = marginRate < thresholds.min_margin_rate;

    const reasons: string[] = [];
    if (lossMaking) reasons.push(`倒贴 ¥${Math.abs(netMargin).toFixed(2)}`);
    if (priceBreak && minPriceLine !== null) reasons.push(`破价（低于底线 ¥${minPriceLine.toFixed(2)}）`);
    if (!lossMaking && belowMarginLine) {
      reasons.push(`低于毛利红线 ${(thresholds.min_margin_rate * 100).toFixed(1)}%`);
    }

    rows.push({
      sku,
      name,
      paid_price: Number(paid.toFixed(2)),
      platform_fee: Number(platformFee.toFixed(2)),
      commission_fee: Number(commissionFee.toFixed(2)),
      shipping_insurance: Number(insurance.toFixed(2)),
      return_loss: Number(returnLoss.toFixed(2)),
      product_cost: Number(productCost.toFixed(2)),
      packaging_cost: Number(packagingCost.toFixed(2)),
      net_margin: netMargin,
      margin_rate: Number(marginRate.toFixed(4)),
      min_price_line: minPriceLine,
      price_break: priceBreak,
      loss_making: lossMaking,
      below_margin_line: belowMarginLine,
      alert: priceBreak || lossMaking || belowMarginLine,
      reasons,
    });
  }

  const alertRows = rows.filter((r) => r.alert);
  const priceBreakCount = rows.filter((r) => r.price_break).length;
  const lossCount = rows.filter((r) => r.loss_making).length;

  const timestamps: TriTimestamps = {
    source_updated_at: nowCompact(),
    executed_at: nowCompact(),
    data_cutoff_at: nowCompact(),
  };

  const highlights = [
    `共体检 ${rows.length} 个 SKU，触发红灯预警 ${alertRows.length} 个（破价 ${priceBreakCount} 个 / 倒贴 ${lossCount} 个）。`,
    `当前本机毛利底线：${(thresholds.min_margin_rate * 100).toFixed(1)}%（读取自 ~/.quceku/profile/thresholds.json）。`,
    ...alertRows.slice(0, 3).map((r) => `${r.sku} ${r.name}：实付 ¥${r.paid_price.toFixed(2)}，毛利 ¥${r.net_margin.toFixed(2)}（${r.reasons.join('、')}）`),
  ];

  const bodyHtml = `
  <section class="kpis">
    <div class="kpi"><div class="kpi-label">体检 SKU 数</div><div class="kpi-val">${rows.length}</div><div class="kpi-note">本机确定性叠算</div></div>
    <div class="kpi"><div class="kpi-label">红灯预警</div><div class="kpi-val" style="color:var(--warn)">${alertRows.length}</div><div class="kpi-note">毛利底线 ${(thresholds.min_margin_rate * 100).toFixed(1)}%</div></div>
    <div class="kpi"><div class="kpi-label">越价/破价</div><div class="kpi-val">${priceBreakCount}</div><div class="kpi-note">实付低于控价底线</div></div>
    <div class="kpi"><div class="kpi-label">破价倒贴</div><div class="kpi-val">${lossCount}</div><div class="kpi-note">单件净毛利 &lt; 0</div></div>
  </section>
  <section class="section">
    <h2>核心结论</h2>
    <ul class="summary-list">
      ${highlights.map((h) => `<li>${escapeHtml(h)}</li>`).join('\n      ')}
    </ul>
  </section>
  <section class="section">
    <h2>多活动叠算毛利明细</h2>
    <div class="toolbar no-print">
      <label><input id="onlyAlert" type="checkbox"> 仅看红灯预警 SKU</label>
    </div>
    <table>
      <thead>
        <tr><th>SKU</th><th>商品名称</th><th>实付</th><th>扣点+佣金</th><th>运费险+损耗</th><th>成本+包材</th><th>净毛利</th><th>毛利率</th><th>状态</th></tr>
      </thead>
      <tbody id="skuBody"></tbody>
    </table>
  </section>`;

  const clientScript = `
  const rows = PAYLOAD.rows || [];
  const onlyAlert = document.getElementById('onlyAlert');
  const tbody = document.getElementById('skuBody');
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function(c) {
      return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c];
    });
  }
  function render() {
    const list = onlyAlert.checked ? rows.filter(function(r) { return r.alert; }) : rows;
    tbody.innerHTML = list.map(function(r) {
      const cls = r.alert ? 'row-alert' : '';
      const status = r.alert
        ? '<span class="tag-red">红灯：' + esc(r.reasons.join('、')) + '</span>'
        : '<span class="tag-ok">正常</span>';
      return '<tr class="' + cls + '">'
        + '<td>' + esc(r.sku) + '</td>'
        + '<td>' + esc(r.name) + '</td>'
        + '<td>¥' + r.paid_price.toFixed(2) + '</td>'
        + '<td>¥' + (r.platform_fee + r.commission_fee).toFixed(2) + '</td>'
        + '<td>¥' + (r.shipping_insurance + r.return_loss).toFixed(2) + '</td>'
        + '<td>¥' + (r.product_cost + r.packaging_cost).toFixed(2) + '</td>'
        + '<td>¥' + r.net_margin.toFixed(2) + '</td>'
        + '<td>' + (r.margin_rate * 100).toFixed(1) + '%</td>'
        + '<td>' + status + '</td>'
        + '</tr>';
    }).join('');
  }
  onlyAlert.addEventListener('change', render);
  render();`;

  const html = renderOfflineHtml({
    title: 'SKU 真实毛利与破价体检板',
    subtitle: '公式：实付 − 平台扣点 − 达人佣金 − 运费险 − 退货损耗 − 商品成本 − 包材成本。',
    badge: '暗号 109 · 核价止血测算',
    timestamps,
    isSample,
    payload: { rows, thresholds, timestamps },
    bodyHtml,
    clientScript,
  });

  const archived = saveSnapshot(
    {
      engine: 'sku-margin',
      title: 'SKU 真实毛利与破价体检板',
      created_at: new Date().toISOString(),
      source_updated_at: timestamps.source_updated_at,
      executed_at: timestamps.executed_at,
      data_cutoff_at: timestamps.data_cutoff_at,
      metrics: {
        total_sku: rows.length,
        alert_count: alertRows.length,
        price_break_count: priceBreakCount,
        loss_count: lossCount,
      },
      highlights,
    },
    html,
    options.qucekuHome,
  );

  let htmlPath = archived.htmlPath;
  if (options.outPath) {
    const absOut = resolve(options.outPath);
    mkdirSync(dirname(absOut), { recursive: true });
    writeFileSync(absOut, html, 'utf8');
    htmlPath = absOut;
  }

  return {
    htmlPath,
    snapshotId: archived.summary.id,
    totalCount: rows.length,
    alertCount: alertRows.length,
    priceBreakCount,
    lossCount,
    minMarginLine: thresholds.min_margin_rate,
    rows,
  };
}
