import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { saveSnapshot } from '../archive.js';
import { getSampleReturnPxiTable } from '../fixtures.js';
import { escapeHtml, renderOfflineHtml } from '../html-template.js';
import { matchColumn, parseNumber, readTabularFile } from '../tabular.js';
import type { ParsedTable, TriTimestamps } from '../types.js';

export type ReturnBucket = '仓库物流' | '图文色差/美工' | '尺码规格' | '异常凑单白嫖';

export interface ReturnPxiOptions {
  inputPath?: string;
  outPath?: string;
  cardsOutPath?: string;
  sample?: boolean;
  qucekuHome?: string;
}

export interface ReturnPxiItem {
  date: string;
  item_id: string;
  bucket: ReturnBucket;
  reason_masked: string;
  refund_amount: number;
  phone_masked: string;
  address_masked: string;
}

export interface ReturnPxiResult {
  htmlPath: string;
  cardsPath: string;
  snapshotId: string;
  totalCount: number;
  totalRefund: number;
  counts: Record<ReturnBucket, number>;
  fixCardsMarkdown: string;
  items: ReturnPxiItem[];
}

function nowCompact(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

export function maskPhone(raw: string): string {
  return raw.replace(/1[3-9]\d{9}/g, (m) => `${m.slice(0, 3)}****${m.slice(-4)}`);
}

export function maskAddress(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 6) return '***';
  return `${trimmed.slice(0, 6)}***（地址已脱敏）`;
}

export function maskPrivacyText(raw: string): string {
  return maskPhone(raw).replace(
    /(?:省|市|区|县|镇|街道|路|号)[^\s，。；,.;]{2,20}/g,
    (seg) => `${seg.slice(0, 1)}***`,
  );
}

export function classifyReturnReason(reason: string): ReturnBucket {
  const text = reason.toLowerCase();
  if (/(破损|压扁|漏发|错发|少发|发错|快递|物流|包装|脏污|外箱|发慢)/.test(text)) {
    return '仓库物流';
  }
  if (/(色差|颜色|偏暗|偏亮|主图|图片不符|图文|质感差|与描述不符|实物)/.test(text)) {
    return '图文色差/美工';
  }
  if (/(尺码|尺寸|偏大|偏小|比图小|套不进|拍错规格|大小|码数|不合身)/.test(text)) {
    return '尺码规格';
  }
  if (/(凑单|满减|退差|不需要|七天无理由|拍多了|白嫖|试穿后退|买错了|不想要)/.test(text)) {
    return '异常凑单白嫖';
  }
  return '异常凑单白嫖';
}

export function runReturnPxi(options: ReturnPxiOptions): ReturnPxiResult {
  const isSample = Boolean(options.sample || !options.inputPath);
  const table: ParsedTable = isSample ? getSampleReturnPxiTable() : readTabularFile(options.inputPath!);

  const cols = {
    date: matchColumn(table.headers, ['日期', '退款日期', 'date']),
    itemId: matchColumn(table.headers, ['商品ID', 'SKU编码', '宝贝ID', 'item_id']),
    reason: matchColumn(table.headers, ['退货备注', '退款原因', '买家留言', '差评内容', 'reason']),
    amount: matchColumn(table.headers, ['退款金额', '退货金额', 'amount']),
    phone: matchColumn(table.headers, ['买家电话', '手机号', '联系电话', 'phone']),
    address: matchColumn(table.headers, ['收货地址', '地址', 'address']),
  };

  if (!cols.reason) {
    throw new Error(`退货明细表缺少原因/备注列，当前表头：${table.headers.join('、')}`);
  }

  const counts: Record<ReturnBucket, number> = {
    仓库物流: 0,
    '图文色差/美工': 0,
    尺码规格: 0,
    异常凑单白嫖: 0,
  };

  const items: ReturnPxiItem[] = [];
  let totalRefund = 0;

  for (const r of table.rows) {
    const rawReason = r[cols.reason] || '';
    if (!rawReason) continue;
    const bucket = classifyReturnReason(rawReason);
    counts[bucket] += 1;
    const amount = cols.amount ? parseNumber(r[cols.amount]) : 0;
    totalRefund += amount;

    items.push({
      date: cols.date ? (r[cols.date] || '').slice(0, 10) : '',
      item_id: cols.itemId ? r[cols.itemId] || '' : '',
      bucket,
      reason_masked: maskPrivacyText(rawReason),
      refund_amount: Number(amount.toFixed(2)),
      phone_masked: cols.phone ? maskPhone(r[cols.phone] || '') : '',
      address_masked: cols.address ? maskAddress(r[cols.address] || '') : '',
    });
  }

  const warehouseItems = items.filter((i) => i.bucket === '仓库物流');
  const designItems = items.filter((i) => i.bucket === '图文色差/美工' || i.bucket === '尺码规格');
  const csItems = items.filter((i) => i.bucket === '异常凑单白嫖' || i.bucket === '尺码规格');

  const fixCardsMarkdown = [
    '# 退货与体验分（PXI）三端一页改错单',
    '',
    '## 一、给仓库的一页改错单',
    `- 命中问题：${warehouseItems.length} 单（物流破损 / 漏发错发 / 压扁）`,
    '- 动作清单：',
    '  1. 对高频破损链接升级加厚瓦楞箱或气泡柱护角；',
    '  2. 出库双扫复核漏发/错发 SKU；',
    '  3. 每日抽检 5 单留存发货实拍图。',
    '',
    '## 二、给美工的一页改错单',
    `- 命中问题：${designItems.length} 单（图文色差 / 尺码预期偏差）`,
    '- 动作清单：',
    '  1. 对色差反馈链接补自然光实拍图与室内/暖光对比；',
    '  2. 首屏 3 张图放大真实尺寸对比与适配规格表；',
    '  3. 避免过度滤镜导致收货心理落差。',
    '',
    '## 三、给客服的一页改错单',
    `- 命中问题：${csItems.length} 单（拍错规格 / 凑单满减 / 退货挽留）`,
    '- 动作清单：',
    '  1. 付款后 2 小时内对高频错拍款发送规格确认卡片；',
    '  2. 区分真实质量问题与凑单退货，先补发/换规格再议仅退款；',
    '  3. 所有外传沟通记录务必隐藏买家手机号与详细收货地址。',
    '',
  ].join('\n');

  const timestamps: TriTimestamps = {
    source_updated_at: nowCompact(),
    executed_at: nowCompact(),
    data_cutoff_at: nowCompact(),
  };

  const highlights = [
    `共聚类 ${items.length} 条退货备注（退款总额 ¥${totalRefund.toFixed(2)}），已自动屏蔽手机号与收货地址。`,
    `四类分布：仓库物流 ${counts['仓库物流']} / 图文色差与美工 ${counts['图文色差/美工']} / 尺码规格 ${counts['尺码规格']} / 异常凑单白嫖 ${counts['异常凑单白嫖']}。`,
  ];

  const bodyHtml = `
  <section class="kpis">
    <div class="kpi"><div class="kpi-label">仓库物流</div><div class="kpi-val">${counts['仓库物流']}</div><div class="kpi-note">破损/漏发/压扁</div></div>
    <div class="kpi"><div class="kpi-label">图文色差/美工</div><div class="kpi-val">${counts['图文色差/美工']}</div><div class="kpi-note">色差/主图不符</div></div>
    <div class="kpi"><div class="kpi-label">尺码规格</div><div class="kpi-val">${counts['尺码规格']}</div><div class="kpi-note">偏小/拍错规格</div></div>
    <div class="kpi"><div class="kpi-label">异常凑单白嫖</div><div class="kpi-val">${counts['异常凑单白嫖']}</div><div class="kpi-note">凑单/无理由退回</div></div>
  </section>
  <section class="section">
    <h2>三端一页改错单（可直接发出）</h2>
    <div class="grid-3">
      <div class="card">
        <h3>给仓库（${warehouseItems.length} 单）</h3>
        <ul class="summary-list">
          <li>高频破损款加固外箱与内衬护角</li>
          <li>出库双扫核对配件与数量</li>
          <li>每日抽检 5 单留底发货图</li>
        </ul>
      </div>
      <div class="card">
        <h3>给美工（${designItems.length} 单）</h3>
        <ul class="summary-list">
          <li>补充自然光与室内实拍色差对比</li>
          <li>主图第 2–3 屏放大尺寸参照物</li>
          <li>核对规格选项文字与实物一致</li>
        </ul>
      </div>
      <div class="card">
        <h3>给客服（${csItems.length} 单）</h3>
        <ul class="summary-list">
          <li>高频错拍款发货前发规格确认</li>
          <li>质量问题优先补发/换新保体验分</li>
          <li>外发截图必须保留手机号与地址脱敏</li>
        </ul>
      </div>
    </div>
  </section>
  <section class="section">
    <h2>脱敏退货归因明细</h2>
    <div class="toolbar no-print">
      <select id="bucketFilter">
        <option value="ALL">全部四类</option>
        <option value="仓库物流">仓库物流</option>
        <option value="图文色差/美工">图文色差/美工</option>
        <option value="尺码规格">尺码规格</option>
        <option value="异常凑单白嫖">异常凑单白嫖</option>
      </select>
    </div>
    <table>
      <thead><tr><th>日期</th><th>商品ID</th><th>归因分类</th><th>脱敏备注</th><th>退款金额</th><th>脱敏电话</th></tr></thead>
      <tbody id="retBody"></tbody>
    </table>
  </section>`;

  const clientScript = `
  const items = PAYLOAD.items || [];
  const filter = document.getElementById('bucketFilter');
  const tbody = document.getElementById('retBody');
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function(c) {
      return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c];
    });
  }
  function render() {
    const b = filter.value;
    const list = b === 'ALL' ? items : items.filter(function(i) { return i.bucket === b; });
    tbody.innerHTML = list.map(function(i) {
      return '<tr>'
        + '<td>' + esc(i.date) + '</td>'
        + '<td>' + esc(i.item_id) + '</td>'
        + '<td><strong>' + esc(i.bucket) + '</strong></td>'
        + '<td>' + esc(i.reason_masked) + '</td>'
        + '<td>¥' + i.refund_amount.toFixed(2) + '</td>'
        + '<td>' + esc(i.phone_masked || '—') + '</td>'
        + '</tr>';
    }).join('');
  }
  filter.addEventListener('change', render);
  render();`;

  const html = renderOfflineHtml({
    title: '退货差评与体验分 (PXI) 止血归因板',
    subtitle: '确定性四类聚类 + 买家手机号/地址自动脱敏 + 仓库/美工/客服三端改错单。',
    badge: '暗号 110 · 体验分止血归因',
    timestamps,
    isSample,
    payload: { items, counts, timestamps },
    bodyHtml,
    clientScript,
  });

  const archived = saveSnapshot(
    {
      engine: 'return-pxi',
      title: '退货差评与体验分 (PXI) 止血归因板',
      created_at: new Date().toISOString(),
      source_updated_at: timestamps.source_updated_at,
      executed_at: timestamps.executed_at,
      data_cutoff_at: timestamps.data_cutoff_at,
      metrics: {
        total_count: items.length,
        total_refund: Number(totalRefund.toFixed(2)),
        warehouse: counts['仓库物流'],
        design: counts['图文色差/美工'],
        sizing: counts['尺码规格'],
        abuse_or_promo: counts['异常凑单白嫖'],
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

  const cardsPath = options.cardsOutPath
    ? resolve(options.cardsOutPath)
    : htmlPath.replace(/\.html$/i, '_三端改错单.md');
  mkdirSync(dirname(cardsPath), { recursive: true });
  writeFileSync(cardsPath, fixCardsMarkdown, 'utf8');

  return {
    htmlPath,
    cardsPath,
    snapshotId: archived.summary.id,
    totalCount: items.length,
    totalRefund: Number(totalRefund.toFixed(2)),
    counts,
    fixCardsMarkdown,
    items,
  };
}
