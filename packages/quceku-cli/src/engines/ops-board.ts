import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { readColumnMaps, saveColumnMap, saveSnapshot } from '../archive.js';
import { getSampleOpsBoardTables } from '../fixtures.js';
import { escapeHtml, renderOfflineHtml } from '../html-template.js';
import { matchColumn, parseNumber, readTabularFile } from '../tabular.js';
import type { ParsedTable, TriTimestamps } from '../types.js';

export interface OpsBoardOptions {
  sycmPath?: string;
  wxtPath?: string;
  returnsPath?: string;
  outPath?: string;
  saveMap?: boolean;
  sample?: boolean;
  qucekuHome?: string;
  sourceUpdatedAt?: string;
}

export interface OpsBoardRow {
  date: string;
  item_id: string;
  item_name: string;
  uv: number;
  gmv: number;
  buyers: number;
  ctr: number;
  ad_spend: number;
  ad_gmv: number;
  refund_amount: number | null;
  refund_count: number | null;
  net_gmv: number | null;
  cvr: number;
  roi: number | null;
}

export interface OpsBoardResult {
  htmlPath: string;
  snapshotId: string;
  hasReturnsSource: boolean;
  timestamps: TriTimestamps;
  morningSummary: string[];
  totalGmv: number;
  totalAdSpend: number;
  totalNetGmv: number | null;
  rowCount: number;
  dayCount: number;
  usedColumnMap: Record<string, string>;
}

function fmtCurrency(val: number): string {
  return `¥${val.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

function fmtPct(val: number): string {
  return `${(val * 100).toFixed(1)}%`;
}

function nowCompact(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

export function runOpsBoard(options: OpsBoardOptions): OpsBoardResult {
  const isSample = Boolean(options.sample || (!options.sycmPath && !options.wxtPath));
  let sycmTable: ParsedTable;
  let wxtTable: ParsedTable;
  let returnsTable: ParsedTable | null = null;

  if (isSample) {
    const sample = getSampleOpsBoardTables();
    sycmTable = sample.sycm;
    wxtTable = sample.wxt;
    returnsTable = options.returnsPath ? readTabularFile(options.returnsPath) : sample.returns;
  } else {
    if (!options.sycmPath || !options.wxtPath) {
      throw new Error('请同时传入 --sycm（生意参谋商品日报）和 --wxt（万相台推广报表），或使用 --sample 体验脱敏样板。');
    }
    sycmTable = readTabularFile(options.sycmPath);
    wxtTable = readTabularFile(options.wxtPath);
    if (options.returnsPath) {
      returnsTable = readTabularFile(options.returnsPath);
    }
  }

  const savedMaps = readColumnMaps(options.qucekuHome).maps['ops-board'] || {};
  const sycmCols = {
    date: matchColumn(sycmTable.headers, ['日期', '统计日期', 'date'], savedMaps, 'sycm_date'),
    itemId: matchColumn(sycmTable.headers, ['商品ID', '宝贝ID', 'item_id', 'SKU编码', '链接ID'], savedMaps, 'sycm_item_id'),
    itemName: matchColumn(sycmTable.headers, ['商品名称', '商品标题', '宝贝标题', 'item_name'], savedMaps, 'sycm_item_name'),
    uv: matchColumn(sycmTable.headers, ['访客数', 'UV', '商品访客数', 'uv'], savedMaps, 'sycm_uv'),
    gmv: matchColumn(sycmTable.headers, ['支付金额', '成交金额', 'GMV', 'gmv'], savedMaps, 'sycm_gmv'),
    buyers: matchColumn(sycmTable.headers, ['支付买家数', '成交人数', '买家数', 'buyers'], savedMaps, 'sycm_buyers'),
    ctr: matchColumn(sycmTable.headers, ['点击率', 'CTR', 'ctr'], savedMaps, 'sycm_ctr'),
  };
  const wxtCols = {
    date: matchColumn(wxtTable.headers, ['日期', '统计日期', 'date'], savedMaps, 'wxt_date'),
    itemId: matchColumn(wxtTable.headers, ['商品ID', '宝贝ID', '主体ID', 'item_id'], savedMaps, 'wxt_item_id'),
    spend: matchColumn(wxtTable.headers, ['花费', '消耗', '推广花费', 'spend'], savedMaps, 'wxt_spend'),
    adGmv: matchColumn(wxtTable.headers, ['总成交金额', '成交金额', '引导成交金额', 'ad_gmv'], savedMaps, 'wxt_ad_gmv'),
  };

  if (!sycmCols.date || !sycmCols.itemId || !sycmCols.gmv) {
    throw new Error(`生意参谋表缺少必要列（需要 日期 / 商品ID / 成交金额），当前表头：${sycmTable.headers.join('、')}`);
  }
  if (!wxtCols.date || !wxtCols.itemId || !wxtCols.spend) {
    throw new Error(`万相台表缺少必要列（需要 日期 / 商品ID / 花费），当前表头：${wxtTable.headers.join('、')}`);
  }

  const usedColumnMap: Record<string, string> = {
    sycm_date: sycmCols.date,
    sycm_item_id: sycmCols.itemId,
    sycm_gmv: sycmCols.gmv,
    wxt_date: wxtCols.date,
    wxt_item_id: wxtCols.itemId,
    wxt_spend: wxtCols.spend,
  };
  if (sycmCols.itemName) usedColumnMap.sycm_item_name = sycmCols.itemName;
  if (sycmCols.uv) usedColumnMap.sycm_uv = sycmCols.uv;
  if (sycmCols.buyers) usedColumnMap.sycm_buyers = sycmCols.buyers;
  if (sycmCols.ctr) usedColumnMap.sycm_ctr = sycmCols.ctr;
  if (wxtCols.adGmv) usedColumnMap.wxt_ad_gmv = wxtCols.adGmv;

  // Aggregate ads by date|itemId
  const wxtMap = new Map<string, { spend: number; adGmv: number }>();
  for (const row of wxtTable.rows) {
    const d = (row[wxtCols.date] || '').slice(0, 10);
    const id = row[wxtCols.itemId] || '';
    if (!d || !id) continue;
    const key = `${d}|${id}`;
    const prev = wxtMap.get(key) || { spend: 0, adGmv: 0 };
    prev.spend += parseNumber(row[wxtCols.spend]);
    prev.adGmv += wxtCols.adGmv ? parseNumber(row[wxtCols.adGmv]) : 0;
    wxtMap.set(key, prev);
  }

  // Optional returns aggregation
  const hasReturnsSource = returnsTable !== null;
  const returnsMap = new Map<string, { amount: number; count: number }>();
  if (returnsTable) {
    const retDateCol = matchColumn(returnsTable.headers, ['日期', '退款日期', '统计日期', 'date'], savedMaps, 'ret_date');
    const retItemCol = matchColumn(returnsTable.headers, ['商品ID', '宝贝ID', 'item_id', 'SKU编码'], savedMaps, 'ret_item_id');
    const retAmtCol = matchColumn(returnsTable.headers, ['退款金额', '退货金额', 'refund_amount'], savedMaps, 'ret_amount');
    const retCntCol = matchColumn(returnsTable.headers, ['退款件数', '退货件数', '数量', 'refund_count'], savedMaps, 'ret_count');
    if (retDateCol) usedColumnMap.ret_date = retDateCol;
    if (retItemCol) usedColumnMap.ret_item_id = retItemCol;
    if (retAmtCol) usedColumnMap.ret_amount = retAmtCol;
    if (retCntCol) usedColumnMap.ret_count = retCntCol;

    if (!retDateCol || !retItemCol || !retAmtCol) {
      throw new Error(`退货明细表缺少必要列（需要 日期 / 商品ID / 退款金额），当前表头：${returnsTable.headers.join('、')}`);
    }
    for (const row of returnsTable.rows) {
      const d = (row[retDateCol] || '').slice(0, 10);
      const id = row[retItemCol] || '';
      if (!d || !id) continue;
      const key = `${d}|${id}`;
      const prev = returnsMap.get(key) || { amount: 0, count: 0 };
      prev.amount += parseNumber(row[retAmtCol]);
      prev.count += retCntCol ? parseNumber(row[retCntCol], 1) : 1;
      returnsMap.set(key, prev);
    }
  }

  if (options.saveMap) {
    saveColumnMap('ops-board', usedColumnMap, options.qucekuHome);
  }

  // Merge rows
  const rows: OpsBoardRow[] = [];
  const datesSet = new Set<string>();
  for (const row of sycmTable.rows) {
    const date = (row[sycmCols.date] || '').slice(0, 10);
    const itemId = row[sycmCols.itemId] || '';
    if (!date || !itemId) continue;
    datesSet.add(date);
    const key = `${date}|${itemId}`;
    const uv = sycmCols.uv ? parseNumber(row[sycmCols.uv]) : 0;
    const gmv = parseNumber(row[sycmCols.gmv]);
    const buyers = sycmCols.buyers ? parseNumber(row[sycmCols.buyers]) : 0;
    const ctr = sycmCols.ctr ? parseNumber(row[sycmCols.ctr]) : 0;
    const ad = wxtMap.get(key) || { spend: 0, adGmv: 0 };
    const ret = hasReturnsSource ? returnsMap.get(key) || { amount: 0, count: 0 } : null;
    const netGmv = ret ? Number((gmv - ret.amount).toFixed(2)) : null;

    rows.push({
      date,
      item_id: itemId,
      item_name: sycmCols.itemName ? row[sycmCols.itemName] || itemId : itemId,
      uv,
      gmv: Number(gmv.toFixed(2)),
      buyers,
      ctr,
      ad_spend: Number(ad.spend.toFixed(2)),
      ad_gmv: Number(ad.adGmv.toFixed(2)),
      refund_amount: ret ? Number(ret.amount.toFixed(2)) : null,
      refund_count: ret ? ret.count : null,
      net_gmv: netGmv,
      cvr: uv > 0 ? buyers / uv : 0,
      roi: ad.spend > 0 ? ad.adGmv / ad.spend : null,
    });
  }

  const dates = Array.from(datesSet).sort();
  const totalGmv = rows.reduce((s, r) => s + r.gmv, 0);
  const totalAdSpend = rows.reduce((s, r) => s + r.ad_spend, 0);
  const totalRefund = hasReturnsSource ? rows.reduce((s, r) => s + (r.refund_amount || 0), 0) : null;
  const totalNetGmv = hasReturnsSource && totalRefund !== null ? totalGmv - totalRefund : null;

  // Compare last day vs previous day for morning standup facts
  const dayTotals = dates.map((d) => {
    const dayRows = rows.filter((r) => r.date === d);
    return {
      date: d,
      gmv: dayRows.reduce((s, r) => s + r.gmv, 0),
      uv: dayRows.reduce((s, r) => s + r.uv, 0),
      spend: dayRows.reduce((s, r) => s + r.ad_spend, 0),
    };
  });

  const morningSummary: string[] = [];
  if (dayTotals.length >= 2) {
    const latest = dayTotals[dayTotals.length - 1];
    const prev = dayTotals[dayTotals.length - 2];
    const gmvDelta = prev.gmv > 0 ? (latest.gmv - prev.gmv) / prev.gmv : 0;
    const uvDelta = prev.uv > 0 ? (latest.uv - prev.uv) / prev.uv : 0;
    morningSummary.push(
      `最近一日（${latest.date}）总成交 ${fmtCurrency(latest.gmv)}，较前一日（${prev.date}）${gmvDelta >= 0 ? '上涨' : '下降'} ${Math.abs(gmvDelta * 100).toFixed(1)}%。`,
    );

    const latestByItem = new Map(rows.filter((r) => r.date === latest.date).map((r) => [r.item_id, r]));
    const prevByItem = new Map(rows.filter((r) => r.date === prev.date).map((r) => [r.item_id, r]));
    let worstItem = '';
    let worstDrop = 0;
    for (const [id, p] of prevByItem.entries()) {
      const l = latestByItem.get(id);
      const diff = (l ? l.gmv : 0) - p.gmv;
      if (diff < worstDrop) {
        worstDrop = diff;
        worstItem = p.item_name;
      }
    }
    if (worstItem) {
      morningSummary.push(
        `主要波动来自「${worstItem}」（单日成交变动 ${fmtCurrency(worstDrop)}），同日总访客变动 ${uvDelta >= 0 ? '+' : ''}${(uvDelta * 100).toFixed(1)}%，建议优先排查流量来源与转化承接。`,
      );
    } else {
      morningSummary.push(`各核心链接成交稳健，总推广花费 ${fmtCurrency(latest.spend)}。`);
    }
  } else {
    morningSummary.push(`本次共解析 ${rows.length} 条商品日记录，总成交 ${fmtCurrency(totalGmv)}，总推广花费 ${fmtCurrency(totalAdSpend)}。`);
    morningSummary.push('仅包含 1 天数据，如需环比诊断请导入至少 2 天日报。');
  }

  if (hasReturnsSource && totalNetGmv !== null && totalRefund !== null) {
    morningSummary.push(`已接入退货明细：累计退款 ${fmtCurrency(totalRefund)}，净成交 ${fmtCurrency(totalNetGmv)}。`);
  } else {
    morningSummary.push('本次未接入退货明细，净成交与毛利波动留空标灰「未接入源，暂不估算」。');
  }

  const cutoff = dates.length > 0 ? `${dates[dates.length - 1]} 23:59:59` : nowCompact();
  const timestamps: TriTimestamps = {
    source_updated_at: options.sourceUpdatedAt || (dates.length > 0 ? `${dates[dates.length - 1]}（导表数据）` : nowCompact()),
    executed_at: nowCompact(),
    data_cutoff_at: cutoff,
  };

  const missingLabel = '未接入源，暂不估算';
  const netKpiHtml = hasReturnsSource && totalNetGmv !== null
    ? `<div class="kpi"><div class="kpi-label">净成交金额</div><div class="kpi-val">${fmtCurrency(totalNetGmv)}</div><div class="kpi-note">已扣退款 ${fmtCurrency(totalRefund || 0)}</div></div>`
    : `<div class="kpi kpi-missing"><div class="kpi-label">净成交金额 / 毛利波动</div><div class="kpi-val">${missingLabel}</div><div class="kpi-note">未传入退货明细，绝不估算造数</div></div>`;

  const bodyHtml = `
  <section class="kpis">
    <div class="kpi"><div class="kpi-label">总成交金额 (GMV)</div><div class="kpi-val">${fmtCurrency(totalGmv)}</div><div class="kpi-note">覆盖 ${dates.length} 天 / ${rows.length} 条记录</div></div>
    <div class="kpi"><div class="kpi-label">万相台推广花费</div><div class="kpi-val">${fmtCurrency(totalAdSpend)}</div><div class="kpi-note">投产比 ${(totalAdSpend > 0 ? (rows.reduce((s, r) => s + r.ad_gmv, 0) / totalAdSpend).toFixed(2) : '—')}</div></div>
    ${netKpiHtml}
    <div class="kpi"><div class="kpi-label">整体转化率</div><div class="kpi-val">${fmtPct((() => { const uv = rows.reduce((s, r) => s + r.uv, 0); const b = rows.reduce((s, r) => s + r.buyers, 0); return uv > 0 ? b / uv : 0; })())}</div><div class="kpi-note">按访客与成交人数汇总</div></div>
  </section>
  <section class="section">
    <h2>早会 3 句事实摘要</h2>
    <ul class="summary-list">
      ${morningSummary.map((line) => `<li>${escapeHtml(line)}</li>`).join('\n      ')}
    </ul>
  </section>
  <section class="section">
    <h2>分日明细与链接下钻</h2>
    <div class="toolbar no-print">
      <label>按日期筛选：
        <select id="dateFilter">
          <option value="ALL">全部日期</option>
          ${dates.map((d) => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join('')}
        </select>
      </label>
      <input id="searchBox" type="search" placeholder="搜商品名称或 ID...">
    </div>
    <table>
      <thead>
        <tr>
          <th>日期</th><th>商品ID</th><th>商品名称</th><th>访客</th><th>成交金额</th><th>推广花费</th><th>点击率</th><th>净成交</th>
        </tr>
      </thead>
      <tbody id="rowsBody"></tbody>
    </table>
    <div id="drillBox" class="drill-box" hidden></div>
  </section>`;

  const clientScript = `
  const rows = PAYLOAD.rows || [];
  const hasReturns = Boolean(PAYLOAD.hasReturnsSource);
  const missingText = '未接入源，暂不估算';
  const dateFilter = document.getElementById('dateFilter');
  const searchBox = document.getElementById('searchBox');
  const tbody = document.getElementById('rowsBody');
  const drillBox = document.getElementById('drillBox');

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function(c) {
      return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c];
    });
  }
  function money(n) { return '¥' + Number(n || 0).toFixed(2); }

  function showDrill(r) {
    drillBox.hidden = false;
    const netText = hasReturns && r.net_gmv !== null ? money(r.net_gmv) + '（退款 ' + money(r.refund_amount) + '）' : missingText;
    drillBox.innerHTML = '<strong>链接下钻：' + esc(r.item_name) + '（' + esc(r.item_id) + ' · ' + esc(r.date) + '）</strong>'
      + '<div style="margin-top:6px;">访客 ' + r.uv + ' · 成交人数 ' + r.buyers + ' · 转化率 ' + (r.cvr * 100).toFixed(1) + '% · 推广引导成交 ' + money(r.ad_gmv) + ' · ROI ' + (r.roi === null ? '—' : r.roi.toFixed(2)) + ' · 净成交：' + esc(netText) + '</div>';
  }

  function render() {
    const d = dateFilter.value;
    const q = (searchBox.value || '').trim().toLowerCase();
    const list = rows.filter(function(r) {
      if (d !== 'ALL' && r.date !== d) return false;
      if (q && !(r.item_name.toLowerCase().includes(q) || r.item_id.toLowerCase().includes(q))) return false;
      return true;
    });
    tbody.innerHTML = '';
    list.forEach(function(r) {
      const tr = document.createElement('tr');
      tr.className = 'clickable';
      const netCell = hasReturns && r.net_gmv !== null ? money(r.net_gmv) : '<span class="tag-muted">' + missingText + '</span>';
      tr.innerHTML = '<td>' + esc(r.date) + '</td>'
        + '<td>' + esc(r.item_id) + '</td>'
        + '<td>' + esc(r.item_name) + '</td>'
        + '<td>' + r.uv + '</td>'
        + '<td>' + money(r.gmv) + '</td>'
        + '<td>' + money(r.ad_spend) + '</td>'
        + '<td>' + (r.ctr * 100).toFixed(1) + '%</td>'
        + '<td>' + netCell + '</td>';
      tr.addEventListener('click', function() { showDrill(r); });
      tbody.appendChild(tr);
    });
  }
  dateFilter.addEventListener('change', render);
  searchBox.addEventListener('input', render);
  render();`;

  const html = renderOfflineHtml({
    title: '日销 + 推广异常诊断离线看板',
    subtitle: '点击任意商品行下钻流量、转化与推广表现；双击文件断网可开。',
    badge: '暗号 108 · 确定性离线诊断',
    timestamps,
    isSample,
    payload: {
      hasReturnsSource,
      rows,
      dates,
      morningSummary,
      timestamps,
    },
    bodyHtml,
    clientScript,
  });

  const archived = saveSnapshot(
    {
      engine: 'ops-board',
      title: '日销 + 推广异常诊断离线看板',
      created_at: new Date().toISOString(),
      source_updated_at: timestamps.source_updated_at,
      executed_at: timestamps.executed_at,
      data_cutoff_at: timestamps.data_cutoff_at,
      has_returns_source: hasReturnsSource,
      metrics: {
        total_gmv: Number(totalGmv.toFixed(2)),
        total_ad_spend: Number(totalAdSpend.toFixed(2)),
        total_net_gmv: totalNetGmv === null ? null : Number(totalNetGmv.toFixed(2)),
        row_count: rows.length,
      },
      highlights: morningSummary,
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
    hasReturnsSource,
    timestamps,
    morningSummary,
    totalGmv: Number(totalGmv.toFixed(2)),
    totalAdSpend: Number(totalAdSpend.toFixed(2)),
    totalNetGmv: totalNetGmv === null ? null : Number(totalNetGmv.toFixed(2)),
    rowCount: rows.length,
    dayCount: dates.length,
    usedColumnMap,
  };
}
