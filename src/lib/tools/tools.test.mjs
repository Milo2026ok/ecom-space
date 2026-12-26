import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ROI_DEFAULTS,
  ROI_PRESETS,
  calculatePriorityMoves,
  calculateRefundSensitivity,
  calculateRoi,
} from './roi.ts';
import {
  DEFAULT_SKU_PROMO_PARAMS,
  SAMPLE_SKU_ROWS,
  evaluateSkuBatch,
  evaluateSkuRow,
  exportSkuResultsCsv,
  parseSkuTableText,
} from './sku-margin.ts';
import { CLEARANCE_PRESETS, evaluateClearance } from './clearance.ts';
import {
  deduplicateRows,
  diffTables,
  maskChinaAddress,
  maskChinaPhones,
  maskTableData,
  parseTableInput,
  serializeTable,
} from './table-cleaner.ts';
import { generateDeterministicCoverSvg, htmlToCleanMarkdown } from './web-to-md.ts';
import {
  analyzeTextStats,
  applyTextReplacements,
  diffTextLines,
  inspectTextRules,
  parseReplacementRules,
  parseTermList,
} from './text-inspector.ts';

test('roi: calculates breakeven ROI and real profit accurately', () => {
  const res = calculateRoi(ROI_DEFAULTS);
  // price=199, cost=65, refund=30%, logistics=5, fee=5%, commission=0%, returnLoss=6, roi=2.8
  assert.ok(Math.abs(res.kept - 139.3) < 0.01);
  assert.ok(Math.abs(res.ad - 199 / 2.8) < 0.01);
  assert.ok(res.realBe > res.bookBe);
  assert.ok(Math.abs(res.profit - 8.96) < 0.05);

  const sens = calculateRefundSensitivity(ROI_DEFAULTS);
  assert.equal(sens.length, 5);
  assert.equal(sens[2].isCurrent, true);
  assert.ok(sens[0].profit > sens[4].profit);

  const moves = calculatePriorityMoves(ROI_PRESETS.womenswear.values);
  assert.ok(['refund', 'price', 'cost'].includes(moves.winner));
  assert.ok(moves.deltas[moves.winner] > 0);
});

test('sku-margin: computes 109 formula, flags loss & floor breach, parses CSV/TSV and exports safe CSV', () => {
  const lossRow = evaluateSkuRow(
    { id: 'S-1', name: '引流款', price: 29, cost: 13.5, packaging: 2, floorPrice: 19, platformRate: 0.05 },
    DEFAULT_SKU_PROMO_PARAMS
  );
  // netPrice = 29 - 10 - 5 = 14 (< floorPrice 19)
  assert.equal(lossRow.netPrice, 14);
  assert.equal(lossRow.isFloorBreach, true);
  assert.equal(lossRow.isLoss, true);

  const batch = evaluateSkuBatch(SAMPLE_SKU_ROWS, DEFAULT_SKU_PROMO_PARAMS);
  assert.equal(batch.totalCount, SAMPLE_SKU_ROWS.length);
  assert.ok(batch.lossCount >= 1);
  assert.ok(batch.stopLossPer1k > 0);

  const pasted = '款号\t商品名\t标价\t成本\t底线\t包材\nA01\t卫衣\t129\t52\t99\t2\nA02\t帽子\t39\t18\t30\t2';
  const parsed = parseSkuTableText(pasted);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].id, 'A01');
  assert.equal(parsed[0].price, 129);

  const csv = exportSkuResultsCsv(
    evaluateSkuBatch(
      [{ id: '=SUM(A1)', name: '测试款', price: 100, cost: 40, packaging: 2, floorPrice: 80 }],
      DEFAULT_SKU_PROMO_PARAMS
    ).items
  );
  assert.ok(csv.includes("'=SUM(A1)"));
});

test('clearance: compares direct, gift and addon tactics and flags floor breach', () => {
  const res = evaluateClearance(CLEARANCE_PRESETS[0].input);
  // directPrice=16 < channelFloor=22 => breachesFloor = true
  assert.equal(res.direct.breachesFloor, true);
  assert.equal(res.direct.safe, false);
  assert.notEqual(res.recommended.id, 'direct');
  assert.equal(res.gift.safe, true);
  assert.equal(res.addon.safe, true);
  assert.ok(res.totalCost === 800 * 18);

  const urgentRes = evaluateClearance(CLEARANCE_PRESETS[1].input);
  assert.equal(urgentRes.isUrgent, true);
});

test('table-cleaner: parses CSV/TSV/JSON/Markdown, dedupes, masks phones/addresses, diffs', () => {
  const tsv = '订单号\t姓名\t手机号\t收货地址\n001\t林女士\t138-0013-8000\t浙江省杭州市余杭区文一西路969号3栋201室\n001\t林女士\t１３８　００１３　８０００\t浙江省杭州市余杭区文一西路969号3栋201室\n002\t陈先生\t139 0013 9000\t广东省深圳市南山区科技园路88号A座12楼';
  const parsed = parseTableInput(tsv);
  assert.equal(parsed.format, 'tsv');
  assert.equal(parsed.rows.length, 3);

  const deduped = deduplicateRows(parsed.rows, [0]);
  assert.equal(deduped.removedCount, 1);
  assert.equal(deduped.rows.length, 2);

  const phone1 = maskChinaPhones('联系 138-0013-8000 或 １３９－００１３－９０００，订单 2026122600001234');
  assert.equal(phone1.count, 2);
  assert.ok(phone1.text.includes('138****8000'));
  assert.ok(phone1.text.includes('139****9000'));
  assert.ok(phone1.text.includes('2026122600001234'));

  // P0-6: phones separated inside first 3 or last 4 digits, and tight country codes
  const phoneEdge = maskChinaPhones('A: 13 81234 5678 / B: 1381234 56 78 / C: +8613812345678 / D: 0086 139-1234-56-78 / 订单 2026122600001234');
  assert.equal(phoneEdge.count, 4);
  assert.ok(!phoneEdge.text.includes('81234'));
  assert.ok(!phoneEdge.text.includes('1381234'));
  assert.ok(!phoneEdge.text.includes('139-1234'));
  assert.ok(phoneEdge.text.includes('138****5678'));
  assert.ok(phoneEdge.text.includes('+86 138****5678'));
  assert.ok(phoneEdge.text.includes('+86 139****5678'));
  assert.ok(phoneEdge.text.includes('2026122600001234'));

  const addr = maskChinaAddress('浙江省杭州市余杭区文一西路969号3栋201室');
  assert.equal(addr.masked, true);
  assert.equal(addr.text, '浙江省杭州市余杭区***');

  // P0-6: recognized address column without explicit province/city/road/number keywords still gets conservatively masked
  const addrNoKeywords = maskTableData(
    ['订单号', '收货地址', '备注'],
    [
      ['001', '星河湾二期B2-1402', '加急发货'],
      ['002', '万科南门代收点', '无'],
    ],
    { maskPhones: true, maskAddresses: true },
  );
  assert.equal(addrNoKeywords.addressesMasked, 2);
  assert.ok(addrNoKeywords.rows[0][1].endsWith('***'));
  assert.ok(!addrNoKeywords.rows[0][1].includes('1402'));
  assert.ok(addrNoKeywords.rows[1][1].endsWith('***'));
  assert.equal(addrNoKeywords.rows[0][2], '加急发货');

  const masked = maskTableData(parsed.headers, deduped.rows, { maskPhones: true, maskAddresses: true });
  assert.equal(masked.phonesMasked, 2);
  assert.equal(masked.addressesMasked, 2);
  assert.equal(masked.rows[0][2], '138****8000');
  assert.equal(masked.rows[0][3], '浙江省杭州市余杭区***');

  const md = serializeTable(parsed.headers, masked.rows, 'markdown');
  const reparsedMd = parseTableInput(md);
  assert.equal(reparsedMd.format, 'markdown');
  assert.equal(reparsedMd.rows.length, 2);

  const jsonStr = serializeTable(parsed.headers, masked.rows, 'json');
  const reparsedJson = parseTableInput(jsonStr);
  assert.equal(reparsedJson.format, 'json');
  assert.equal(reparsedJson.rows.length, 2);

  const diff = diffTables(
    ['款号', '价格'],
    [
      ['A1', '99'],
      ['A2', '129'],
    ],
    ['款号', '价格'],
    [
      ['A1', '89'],
      ['A3', '59'],
    ],
    0
  );
  assert.equal(diff.changed.length, 1);
  assert.equal(diff.removed.length, 1);
  assert.equal(diff.added.length, 1);
});

test('web-to-md: strips scripts/styles/ads, converts HTML to clean Markdown and deterministic SVG cover', () => {
  const html = `
    <html>
      <head><title>复盘笔记标题</title><style>body{color:red}</style></head>
      <body>
        <nav>顶部导航噪音</nav>
        <div class="ad-banner">广告噪音文案</div>
        <article>
          <h1>高退货类目止血复盘</h1>
          <p>先算清<strong>逆向成本</strong>，再决定是否放量。</p>
          <a href="javascript:alert(1)">危险链接</a>
          <a href="https://quceku.app/">正常链接</a>
          <ul><li>核对款号毛利</li><li>筛查尺码退货率</li></ul>
        </article>
        <script>console.log("noise")</script>
      </body>
    </html>
  `;
  const res = htmlToCleanMarkdown(html);
  assert.equal(res.title, '高退货类目止血复盘');
  assert.ok(!res.markdown.includes('console.log'));
  assert.ok(!res.markdown.includes('广告噪音'));
  assert.ok(!res.markdown.includes('javascript:'));
  assert.ok(res.markdown.includes('**逆向成本**'));
  assert.ok(res.markdown.includes('[正常链接](https://quceku.app/)'));
  assert.ok(res.markdown.includes('- 核对款号毛利'));

  const svg1 = generateDeterministicCoverSvg({ title: res.title, source: 'quceku.app', date: '2026-12-26' });
  const svg2 = generateDeterministicCoverSvg({ title: res.title, source: 'quceku.app', date: '2026-12-26' });
  assert.equal(svg1, svg2);
  assert.ok(svg1.startsWith('<svg'));
  assert.ok(svg1.includes('高退货类目止血复盘'));
});

test('text-inspector: counts stats, flags banned/cliche/replace rules, and diffs lines', () => {
  const sample = '这是全网最低的赋能方案。\n\n第二段包含绝对收益与抓手。';
  const stats = analyzeTextStats(sample);
  assert.ok(stats.cjkChars >= 20);
  assert.equal(stats.paragraphs, 2);
  assert.equal(stats.readingMinutes, 1);

  const customBanned = parseTermList('全网最低, 绝对');
  const replacements = parseReplacementRules('赋能 => 帮助\n抓手 => 切入点');
  const report = inspectTextRules(sample, {
    bannedTerms: customBanned,
    clicheTerms: ['底层逻辑'],
    replacements,
  });
  assert.equal(report.bannedHits, 2);
  assert.equal(report.replaceHits, 2);

  const replaced = applyTextReplacements(sample, replacements);
  assert.ok(replaced.includes('帮助'));
  assert.ok(replaced.includes('切入点'));

  const diff = diffTextLines('第一行\n第二行旧版\n第三行', '第一行\n第二行新版\n第三行\n第四行新增');
  assert.equal(diff.unchangedCount, 2);
  assert.equal(diff.removedCount, 1);
  assert.equal(diff.addedCount, 2);
});
