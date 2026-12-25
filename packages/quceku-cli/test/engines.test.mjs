import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { generateArchiveSummary, readColumnMaps, saveThresholds } from '../dist/archive.js';
import { runOpsBoard } from '../dist/engines/ops-board.js';
import { runReturnPxi } from '../dist/engines/return-pxi.js';
import { runSkuMargin } from '../dist/engines/sku-margin.js';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildMinimalXlsx(rows) {
  const esc = (v) =>
    String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const colName = (idx) => String.fromCharCode(65 + idx);
  const sheetRows = rows
    .map((r, rIdx) => {
      const cells = r
        .map((val, cIdx) => `<c r="${colName(cIdx)}${rIdx + 1}" t="inlineStr"><is><t>${esc(val)}</t></is></c>`)
        .join('');
      return `<row r="${rIdx + 1}">${cells}</row>`;
    })
    .join('');

  const files = [
    {
      name: '[Content_Types].xml',
      data: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
      ),
    },
    {
      name: 'xl/workbook.xml',
      data: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`,
      ),
    },
  ];

  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const comp = deflateRawSync(f.data);
    const sum = crc32(f.data);
    const lh = Buffer.alloc(30 + nameBuf.length);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(sum, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(f.data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lh, 30);
    locals.push(lh, comp);

    const ch = Buffer.alloc(46 + nameBuf.length);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(sum, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(f.data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    nameBuf.copy(ch, 46);
    centrals.push(ch);
    offset += lh.length + comp.length;
  }

  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

function assertZeroExternalAssets(html) {
  assert.equal(/<(?:script|link|img)[^>]+(?:src|href)=["']https?:\/\//i.test(html), false, 'found external http(s) asset');
  assert.equal(/@import\s+url\(["']?https?:\/\//i.test(html), false, 'found external CSS @import');
}

test('ops-board handles missing returns strictly without estimation and enforces tri-timestamps + offline HTML', () => {
  const work = mkdtempSync(join(tmpdir(), 'quceku-ops-'));
  const qucekuHome = join(work, '.quceku');
  try {
    const sycmPath = join(work, 'sycm.csv');
    const wxtPath = join(work, 'wxt.xlsx');
    const retPath = join(work, 'returns.csv');
    writeFileSync(
      sycmPath,
      '日期,商品ID,商品名称,访客数,成交金额,成交人数,点击率\n2026-12-24,A1,测试款A,1000,10000,50,3.2%\n2026-12-25,A1,测试款A,800,8000,40,3.1%\n',
      'utf8',
    );
    writeFileSync(
      wxtPath,
      buildMinimalXlsx([
        ['日期', '商品ID', '花费', '总成交金额'],
        ['2026-12-24', 'A1', '1200', '5000'],
        ['2026-12-25', 'A1', '1100', '4200'],
      ]),
    );
    writeFileSync(
      retPath,
      '日期,商品ID,退款金额,退款件数\n2026-12-24,A1,1000,5\n2026-12-25,A1,1200,6\n',
      'utf8',
    );

    // Case 1: WITHOUT returns sheet
    const noRet = runOpsBoard({
      sycmPath,
      wxtPath,
      outPath: join(work, 'no-ret.html'),
      saveMap: true,
      qucekuHome,
    });
    assert.equal(noRet.hasReturnsSource, false);
    assert.equal(noRet.totalNetGmv, null);
    const noRetHtml = readFileSync(noRet.htmlPath, 'utf8');
    assert.equal(noRetHtml.includes('未接入源，暂不估算'), true);
    assert.equal(noRetHtml.includes('源数据更新'), true);
    assert.equal(noRetHtml.includes('任务执行时间'), true);
    assert.equal(noRetHtml.includes('内容截止时间'), true);
    assertZeroExternalAssets(noRetHtml);
    assert.equal(readColumnMaps(qucekuHome).maps['ops-board'].sycm_gmv, '成交金额');

    // Case 2: WITH returns sheet
    const withRet = runOpsBoard({
      sycmPath,
      wxtPath,
      returnsPath: retPath,
      outPath: join(work, 'with-ret.html'),
      qucekuHome,
    });
    assert.equal(withRet.hasReturnsSource, true);
    assert.equal(withRet.totalNetGmv, 15800);
    const withRetHtml = readFileSync(withRet.htmlPath, 'utf8');
    assertZeroExternalAssets(withRetHtml);
    assert.equal(withRetHtml.includes('15,800.00'), true);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('sku-margin computes stacked margin deterministically and respects thresholds.json', () => {
  const work = mkdtempSync(join(tmpdir(), 'quceku-margin-'));
  const qucekuHome = join(work, '.quceku');
  try {
    saveThresholds({ min_margin_rate: 0.25, sku_min_price: { 'SKU-1': 110 } }, qucekuHome);
    const inputPath = join(work, 'sku.csv');
    writeFileSync(
      inputPath,
      [
        'SKU编码,商品名称,实付价,平台扣点率,达人佣金率,运费险,退货损耗,商品成本,包材成本',
        'SKU-1,正常微薄款,100,5%,10%,3,5,45,2',
        'SKU-2,倒贴款,50,5%,15%,3,4,35,3',
      ].join('\n'),
      'utf8',
    );
    const res = runSkuMargin({ inputPath, outPath: join(work, 'margin.html'), qucekuHome });
    assert.equal(res.totalCount, 2);
    assert.equal(res.lossCount, 1);
    assert.equal(res.priceBreakCount, 1);
    // SKU-1: 100 - 5 - 10 - 3 - 5 - 45 - 2 = 30
    assert.equal(res.rows[0].net_margin, 30);
    assert.equal(res.rows[0].price_break, true);
    // SKU-2: 50 - 2.5 - 7.5 - 3 - 4 - 35 - 3 = -5
    assert.equal(res.rows[1].net_margin, -5);
    assert.equal(res.rows[1].loss_making, true);
    assertZeroExternalAssets(readFileSync(res.htmlPath, 'utf8'));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('return-pxi emits whitelist-only summary in HTML and JSON with zero raw remarks, phones, or addresses', () => {
  const work = mkdtempSync(join(tmpdir(), 'quceku-pxi-'));
  const qucekuHome = join(work, '.quceku');
  try {
    const inputPath = join(work, 'ret.csv');
    writeFileSync(
      inputPath,
      [
        '日期,商品ID,退货备注,退款金额,买家电话,收货地址,额外隐私列',
        '2026-12-24,HM-1,外箱破损漏发配件联系138－1234－5678 改寄 测试村28号,199,138－1234－5678,浙江省杭州市西湖区真实小区8栋,机密买家身份证330106199001011234',
        '2026-12-24,HM-2,实物色差明显联系139 1111 2222住上海市静安区演示路10号,89,139 1111 2222,上海市静安区演示路10号,秘密备注XYZ',
        '2026-12-24,HM-3,尺码偏小联系137　3333　4444在阳光花园5幢1单元302室,69,137　3333　4444,广州市天河区测试街2号,内部字段ABC',
        '2026-12-24,HM-4,凑单满减退回不想要了,59,13655556666,北京市朝阳区某路3号,不应透出列',
      ].join('\n'),
      'utf8',
    );
    const res = runReturnPxi({
      inputPath,
      outPath: join(work, 'pxi.html'),
      cardsOutPath: join(work, 'cards.md'),
      qucekuHome,
    });
    assert.equal(res.counts['仓库物流'], 1);
    assert.equal(res.counts['图文色差/美工'], 1);
    assert.equal(res.counts['尺码规格'], 1);
    assert.equal(res.counts['异常凑单/无理由退'], 1);
    assert.equal('items' in res, false, 'return-pxi result must not expose raw items array');
    assert.ok(res.timestamps.source_updated_at);
    assert.ok(res.timestamps.executed_at);
    assert.ok(res.timestamps.data_cutoff_at);
    assert.equal(res.bucketSummaries.length, 4);
    assert.equal(res.actionCards.length, 3);

    const html = readFileSync(res.htmlPath, 'utf8');
    const jsonText = JSON.stringify(res);
    const forbidden = [
      '138－1234－5678',
      '138****5678',
      '139 1111 2222',
      '137　3333　4444',
      '13655556666',
      '改寄',
      '测试村28号',
      '测试村',
      '外箱破损漏发配件',
      '实物色差明显',
      '真实小区8栋',
      '演示路10号',
      '阳光花园5幢1单元302室',
      '330106199001011234',
      '秘密备注XYZ',
      '不应透出列',
    ];
    for (const leaked of forbidden) {
      assert.equal(html.includes(leaked), false, `HTML leaked sensitive string: ${leaked}`);
      assert.equal(jsonText.includes(leaked), false, `JSON leaked sensitive string: ${leaked}`);
    }
    assertZeroExternalAssets(html);
    assert.equal(existsSync(res.cardsPath), true);
    const cards = readFileSync(res.cardsPath, 'utf8');
    assert.equal(cards.includes('给仓库的一页改错单'), true);
    assert.equal(cards.includes('给美工的一页改错单'), true);
    assert.equal(cards.includes('给客服的一页改错单'), true);

    const summary = generateArchiveSummary(qucekuHome);
    assert.equal(summary.total_snapshots, 1);
    assert.equal(summary.portable_markdown.includes('138'), false);
    assert.equal(/[¥￥]/.test(summary.portable_markdown), false);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('archive portable summary redacts negative currency amounts and deduplicates repeated snapshot highlights', () => {
  const work = mkdtempSync(join(tmpdir(), 'quceku-portable-'));
  const qucekuHome = join(work, '.quceku');
  try {
    const sycmPath = join(work, 'sycm.csv');
    const wxtPath = join(work, 'wxt.csv');
    writeFileSync(
      sycmPath,
      '日期,商品ID,商品名称,访客数,成交金额,成交人数,点击率\n2026-12-23,L1,主推款 A,2400,12000,120,3.4%\n2026-12-24,L1,主推款 A,1900,8000,80,2.8%\n',
      'utf8',
    );
    writeFileSync(
      wxtPath,
      '日期,商品ID,花费,总成交金额\n2026-12-23,L1,1800,6200\n2026-12-24,L1,1900,4100\n',
      'utf8',
    );
    // Run twice to create duplicate snapshot highlights containing negative amount (¥-4,000.00)
    runOpsBoard({ sycmPath, wxtPath, outPath: join(work, 'ops1.html'), qucekuHome });
    runOpsBoard({ sycmPath, wxtPath, outPath: join(work, 'ops2.html'), qucekuHome });

    const summary = generateArchiveSummary(qucekuHome);
    assert.equal(summary.total_snapshots, 2);
    assert.equal(/[¥￥]/.test(summary.portable_markdown), false, 'portable markdown must not leak currency symbols');
    assert.equal(
      summary.portable_markdown.includes('4,000'),
      false,
      'portable markdown must not leak negative amount digits',
    );
    const jsonHighlights = summary.portable_json.highlights;
    assert.equal(
      jsonHighlights.length,
      new Set(jsonHighlights).size,
      'portable highlights must be deduplicated',
    );
    assert.equal(jsonHighlights.some((h) => /[¥￥]/.test(h)), false);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
