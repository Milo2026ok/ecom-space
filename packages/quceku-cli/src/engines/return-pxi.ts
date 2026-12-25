import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { saveSnapshot } from '../archive.js';
import { getSampleReturnPxiTable } from '../fixtures.js';
import { renderOfflineHtml } from '../html-template.js';
import { matchColumn, parseNumber, readTabularFile } from '../tabular.js';
import { buildTriTimestamps, formatBeijingIso } from '../time.js';
import type { ParsedTable, TriTimestamps } from '../types.js';

export type ReturnBucket = '仓库物流' | '图文色差/美工' | '尺码规格' | '异常凑单/无理由退';

export interface ReturnPxiOptions {
  inputPath?: string;
  outPath?: string;
  cardsOutPath?: string;
  sample?: boolean;
  qucekuHome?: string;
}

export interface ReturnPxiBucketSummary {
  bucket: ReturnBucket;
  owner: '仓库' | '美工' | '客服';
  count: number;
  refund_amount: number;
  matched_rules: string[];
}

export interface ReturnPxiActionCard {
  owner: '仓库' | '美工' | '客服';
  hit_count: number;
  summary: string;
  actions: string[];
}

export interface ReturnPxiResult {
  htmlPath: string;
  cardsPath: string;
  snapshotId: string;
  timestamps: TriTimestamps;
  totalCount: number;
  totalRefund: number;
  counts: Record<ReturnBucket, number>;
  bucketSummaries: ReturnPxiBucketSummary[];
  actionCards: ReturnPxiActionCard[];
  fixCardsMarkdown: string;
}

const RULE_TAG_MATCHERS: Array<{ bucket: ReturnBucket; tag: string; re: RegExp }> = [
  { bucket: '仓库物流', tag: '破损/压扁', re: /(破损|压扁|脏污|外箱|包装)/ },
  { bucket: '仓库物流', tag: '漏发/错发', re: /(漏发|错发|少发|发错)/ },
  { bucket: '仓库物流', tag: '快递履约异常', re: /(快递|物流|发慢)/ },
  { bucket: '图文色差/美工', tag: '实物色差', re: /(色差|颜色|偏暗|偏亮)/ },
  { bucket: '图文色差/美工', tag: '图文描述不符', re: /(主图|图片不符|图文|质感差|与描述不符|实物)/ },
  { bucket: '尺码规格', tag: '尺寸/码数偏差', re: /(尺码|尺寸|偏大|偏小|比图小|套不进|大小|码数|不合身)/ },
  { bucket: '尺码规格', tag: '错拍规格', re: /(拍错规格|换大号|换小号|规格)/ },
  { bucket: '异常凑单/无理由退', tag: '凑单/满减退回', re: /(凑单|满减|退差)/ },
  { bucket: '异常凑单/无理由退', tag: '无理由/个人原因退回', re: /(不需要|七天无理由|拍多了|白嫖|试穿后退|买错了|不想要)/ },
];

export function maskPhone(raw: string): string {
  return raw.replace(
    /(?:\+?86[\s\u3000\-－—–·.]*)?1[3-9](?:[\s\u3000\-－—–·.]*\d){9}(?!\d)/g,
    (match) => {
      const digits = match.replace(/\D/g, '');
      const local = digits.length === 13 && digits.startsWith('86') ? digits.slice(2) : digits;
      if (local.length !== 11) return '***';
      return `${local.slice(0, 3)}****${local.slice(-4)}`;
    },
  );
}

export function maskAddress(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const regionMatch = trimmed.match(/^(?:[\u4e00-\u9fa5]{2,5}(?:省|自治区|特别行政区))?(?:[\u4e00-\u9fa5]{2,6}市)?/);
  const prefix = regionMatch && regionMatch[0] ? regionMatch[0] : '';
  return prefix ? `${prefix}***（地址已脱敏）` : '***（地址已脱敏）';
}

export function maskPrivacyText(raw: string): string {
  let text = maskPhone(raw);
  // 1. Mask explicit forwarding/address directives (e.g. 改寄 测试村28号)
  text = text.replace(
    /(?:改寄|寄到|寄至|发往|收货地址|收件地址|地址)[：:\s\u3000]*[^\n，。；,.;]{2,40}/g,
    '[地址已脱敏]',
  );
  // 2. Mask administrative region chains with optional street/village/building/room tail
  text = text.replace(
    /(?:[\u4e00-\u9fa5]{1,5}(?:省|自治区|特别行政区|市|区|县|镇|乡|街道))+(?:[\u4e00-\u9fa5A-Za-z0-9\-－—–·#\s\u3000]{0,36}(?:路|大道|大街|街|道|巷|弄|村|屯|组|庄|小区|花园|公寓|大厦|广场|中心|园区|工业园|科技园|产业园|新村|雅苑|家园|号楼|号|栋|幢|座|楼|单元|层|室|房|户))*/g,
    '[地址已脱敏]',
  );
  // 3. Mask standalone road/village/street/community/estate + building/number/room details
  text = text.replace(
    /[\u4e00-\u9fa5A-Za-z0-9]{1,12}(?:村|屯|组|庄|巷|弄|路|大道|大街|街|小区|花园|公寓|大厦|广场|工业园|科技园|产业园|新村|雅苑|家园)(?:[\u4e00-\u9fa5A-Za-z0-9\-－—–·#\s\u3000]{0,24}(?:号楼|号|栋|幢|座|楼|单元|层|室|房|户))?/g,
    '[地址已脱敏]',
  );
  // 4. Mask standalone building / unit / room / house number identifiers
  text = text.replace(
    /(?:\d+|[A-Za-z]|一|二|三|四|五|六|七|八|九|十)+(?:号楼|栋|幢|座|单元|层|室|房)(?:[\u4e00-\u9fa5A-Za-z0-9\-－—–·#]{0,16}(?:号楼|栋|幢|座|楼|单元|层|室|房))*/g,
    '[地址已脱敏]',
  );
  return text;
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
    return '异常凑单/无理由退';
  }
  return '异常凑单/无理由退';
}

function extractRuleTags(bucket: ReturnBucket, reason: string): string[] {
  const tags: string[] = [];
  for (const rule of RULE_TAG_MATCHERS) {
    if (rule.bucket === bucket && rule.re.test(reason)) {
      tags.push(rule.tag);
    }
  }
  if (tags.length === 0) {
    tags.push(bucket === '异常凑单/无理由退' ? '其他无理由退回' : `${bucket}常规命中`);
  }
  return tags;
}

export function runReturnPxi(options: ReturnPxiOptions): ReturnPxiResult {
  const isSample = Boolean(options.sample || !options.inputPath);
  const table: ParsedTable = isSample ? getSampleReturnPxiTable() : readTabularFile(options.inputPath!);

  const cols = {
    date: matchColumn(table.headers, ['日期', '退款日期', 'date']),
    reason: matchColumn(table.headers, ['退货备注', '退款原因', '买家留言', '差评内容', 'reason']),
    amount: matchColumn(table.headers, ['退款金额', '退货金额', 'amount']),
  };

  if (!cols.reason) {
    throw new Error(`退货明细表缺少原因/备注列，当前表头：${table.headers.join('、')}`);
  }

  const counts: Record<ReturnBucket, number> = {
    仓库物流: 0,
    '图文色差/美工': 0,
    尺码规格: 0,
    '异常凑单/无理由退': 0,
  };
  const refundByBucket: Record<ReturnBucket, number> = {
    仓库物流: 0,
    '图文色差/美工': 0,
    尺码规格: 0,
    '异常凑单/无理由退': 0,
  };
  const ruleTagsByBucket: Record<ReturnBucket, Set<string>> = {
    仓库物流: new Set<string>(),
    '图文色差/美工': new Set<string>(),
    尺码规格: new Set<string>(),
    '异常凑单/无理由退': new Set<string>(),
  };

  const dates: string[] = [];
  let totalCount = 0;
  let totalRefund = 0;

  for (const r of table.rows) {
    const rawReason = r[cols.reason] || '';
    if (!rawReason.trim()) continue;
    // Always run redaction first before classification/tag matching; never store or emit raw remarks/phones/addresses.
    const sanitizedForClassify = maskPrivacyText(rawReason);
    const bucket = classifyReturnReason(sanitizedForClassify);
    counts[bucket] += 1;
    totalCount += 1;

    const amount = cols.amount ? parseNumber(r[cols.amount]) : 0;
    refundByBucket[bucket] += amount;
    totalRefund += amount;

    for (const tag of extractRuleTags(bucket, sanitizedForClassify)) {
      ruleTagsByBucket[bucket].add(tag);
    }

    if (cols.date) {
      const dateVal = (r[cols.date] || '').slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateVal)) dates.push(dateVal);
    }
  }

  const bucketOwners: Record<ReturnBucket, '仓库' | '美工' | '客服'> = {
    仓库物流: '仓库',
    '图文色差/美工': '美工',
    尺码规格: '美工',
    '异常凑单/无理由退': '客服',
  };

  const bucketOrder: ReturnBucket[] = ['仓库物流', '图文色差/美工', '尺码规格', '异常凑单/无理由退'];
  const bucketSummaries: ReturnPxiBucketSummary[] = bucketOrder.map((bucket) => ({
    bucket,
    owner: bucketOwners[bucket],
    count: counts[bucket],
    refund_amount: Number(refundByBucket[bucket].toFixed(2)),
    matched_rules: Array.from(ruleTagsByBucket[bucket]),
  }));

  const warehouseCount = counts['仓库物流'];
  const designCount = counts['图文色差/美工'] + counts['尺码规格'];
  const csCount = counts['异常凑单/无理由退'] + counts['尺码规格'];

  const actionCards: ReturnPxiActionCard[] = [
    {
      owner: '仓库',
      hit_count: warehouseCount,
      summary: '物流破损 / 漏发错发 / 压扁',
      actions: [
        '对高频破损链接升级加厚瓦楞箱或气泡柱护角',
        '出库双扫复核漏发/错发 SKU',
        '每日抽检 5 单留存发货实拍图',
      ],
    },
    {
      owner: '美工',
      hit_count: designCount,
      summary: '图文色差 / 尺码预期偏差',
      actions: [
        '对色差反馈链接补自然光实拍图与室内/暖光对比',
        '首屏 3 张图放大真实尺寸对比与适配规格表',
        '避免过度滤镜导致收货心理落差',
      ],
    },
    {
      owner: '客服',
      hit_count: csCount,
      summary: '拍错规格 / 凑单满减 / 退货挽留',
      actions: [
        '付款后 2 小时内对高频错拍款发送规格确认卡片',
        '区分真实质量问题与凑单退货，先补发/换规格再议仅退款',
        '所有外传沟通记录务必隐藏买家手机号与详细收货地址',
      ],
    },
  ];

  const fixCardsMarkdown = [
    '# 退货与体验分（PXI）三端一页改错单',
    '',
    '## 一、给仓库的一页改错单',
    `- 命中问题：${warehouseCount} 单（物流破损 / 漏发错发 / 压扁）`,
    '- 动作清单：',
    '  1. 对高频破损链接升级加厚瓦楞箱或气泡柱护角；',
    '  2. 出库双扫复核漏发/错发 SKU；',
    '  3. 每日抽检 5 单留存发货实拍图。',
    '',
    '## 二、给美工的一页改错单',
    `- 命中问题：${designCount} 单（图文色差 / 尺码预期偏差）`,
    '- 动作清单：',
    '  1. 对色差反馈链接补自然光实拍图与室内/暖光对比；',
    '  2. 首屏 3 张图放大真实尺寸对比与适配规格表；',
    '  3. 避免过度滤镜导致收货心理落差。',
    '',
    '## 三、给客服的一页改错单',
    `- 命中问题：${csCount} 单（拍错规格 / 凑单满减 / 退货挽留）`,
    '- 动作清单：',
    '  1. 付款后 2 小时内对高频错拍款发送规格确认卡片；',
    '  2. 区分真实质量问题与凑单退货，先补发/换规格再议仅退款；',
    '  3. 所有外传沟通记录务必隐藏买家手机号与详细收货地址。',
    '',
  ].join('\n');

  const sortedDates = dates.sort();
  const timestamps: TriTimestamps = buildTriTimestamps({
    latestDate: sortedDates[sortedDates.length - 1],
  });

  const highlights = [
    `共聚类 ${totalCount} 条退货记录（退款总额 ¥${totalRefund.toFixed(2)}），报告仅输出脱敏汇总分类与改错动作，不含任何客户原文/电话/地址。`,
    `四类分布：仓库物流 ${counts['仓库物流']} / 图文色差与美工 ${counts['图文色差/美工']} / 尺码规格 ${counts['尺码规格']} / 异常凑单/无理由退 ${counts['异常凑单/无理由退']}。`,
  ];

  const bodyHtml = `
  <section class="kpis">
    <div class="kpi"><div class="kpi-label">仓库物流</div><div class="kpi-val">${counts['仓库物流']}</div><div class="kpi-note">破损/漏发/压扁</div></div>
    <div class="kpi"><div class="kpi-label">图文色差/美工</div><div class="kpi-val">${counts['图文色差/美工']}</div><div class="kpi-note">色差/主图不符</div></div>
    <div class="kpi"><div class="kpi-label">尺码规格</div><div class="kpi-val">${counts['尺码规格']}</div><div class="kpi-note">偏小/拍错规格</div></div>
    <div class="kpi"><div class="kpi-label">异常凑单/无理由退</div><div class="kpi-val">${counts['异常凑单/无理由退']}</div><div class="kpi-note">凑单/无理由退回</div></div>
  </section>
  <section class="section">
    <h2>三端一页改错单（可直接发出）</h2>
    <div class="grid-3">
      <div class="card">
        <h3>给仓库（${warehouseCount} 单）</h3>
        <ul class="summary-list">
          <li>高频破损款加固外箱与内衬护角</li>
          <li>出库双扫核对配件与数量</li>
          <li>每日抽检 5 单留底发货图</li>
        </ul>
      </div>
      <div class="card">
        <h3>给美工（${designCount} 单）</h3>
        <ul class="summary-list">
          <li>补充自然光与室内实拍色差对比</li>
          <li>主图第 2–3 屏放大尺寸参照物</li>
          <li>核对规格选项文字与实物一致</li>
        </ul>
      </div>
      <div class="card">
        <h3>给客服（${csCount} 单）</h3>
        <ul class="summary-list">
          <li>高频错拍款发货前发规格确认</li>
          <li>质量问题优先补发/换新保体验分</li>
          <li>外发截图必须保留手机号与地址脱敏</li>
        </ul>
      </div>
    </div>
  </section>
  <section class="section">
    <h2>白名单汇总归因与命中规则标签（零客户原文输出）</h2>
    <div class="toolbar no-print">
      <select id="bucketFilter">
        <option value="ALL">全部四类</option>
        <option value="仓库物流">仓库物流</option>
        <option value="图文色差/美工">图文色差/美工</option>
        <option value="尺码规格">尺码规格</option>
        <option value="异常凑单/无理由退">异常凑单/无理由退</option>
      </select>
    </div>
    <table>
      <thead><tr><th>归因分类</th><th>责任部门</th><th>命中单数</th><th>退款小计</th><th>命中规则标签</th></tr></thead>
      <tbody id="retBody"></tbody>
    </table>
  </section>`;

  const clientScript = `
  const summaries = PAYLOAD.bucketSummaries || [];
  const filter = document.getElementById('bucketFilter');
  const tbody = document.getElementById('retBody');
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function(c) {
      return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c];
    });
  }
  function render() {
    const b = filter.value;
    const list = b === 'ALL' ? summaries : summaries.filter(function(i) { return i.bucket === b; });
    tbody.innerHTML = list.map(function(i) {
      const rules = Array.isArray(i.matched_rules) && i.matched_rules.length ? i.matched_rules.join('、') : '—';
      return '<tr>'
        + '<td><strong>' + esc(i.bucket) + '</strong></td>'
        + '<td>' + esc(i.owner) + '</td>'
        + '<td>' + Number(i.count || 0) + '</td>'
        + '<td>¥' + Number(i.refund_amount || 0).toFixed(2) + '</td>'
        + '<td>' + esc(rules) + '</td>'
        + '</tr>';
    }).join('');
  }
  filter.addEventListener('change', render);
  render();`;

  // Whitelist-only aggregate payload: zero customer remarks, zero phone/address fields, zero raw items array
  const html = renderOfflineHtml({
    title: '退货差评与体验分 (PXI) 止血归因板',
    subtitle: '确定性四类汇总聚类 + 零客户隐私原文输出 + 仓库/美工/客服三端改错单。',
    badge: '暗号 110 · 体验分止血归因',
    timestamps,
    isSample,
    payload: {
      totalCount,
      totalRefund: Number(totalRefund.toFixed(2)),
      counts,
      bucketSummaries,
      actionCards,
      timestamps,
    },
    bodyHtml,
    clientScript,
  });

  const archived = saveSnapshot(
    {
      engine: 'return-pxi',
      title: '退货差评与体验分 (PXI) 止血归因板',
      created_at: formatBeijingIso(),
      source_updated_at: timestamps.source_updated_at,
      executed_at: timestamps.executed_at,
      data_cutoff_at: timestamps.data_cutoff_at,
      metrics: {
        total_count: totalCount,
        total_refund: Number(totalRefund.toFixed(2)),
        warehouse: counts['仓库物流'],
        design: counts['图文色差/美工'],
        sizing: counts['尺码规格'],
        abuse_or_promo: counts['异常凑单/无理由退'],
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
    timestamps,
    totalCount,
    totalRefund: Number(totalRefund.toFixed(2)),
    counts,
    bucketSummaries,
    actionCards,
    fixCardsMarkdown,
  };
}
