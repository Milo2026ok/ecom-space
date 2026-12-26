export interface SkuMarginRow {
  id: string;
  name: string;
  price: number;
  cost: number;
  packaging: number;
  floorPrice: number;
  platformRate?: number;
}

export interface SkuPromoParams {
  fullReduction: number;
  categoryCoupon: number;
  commissionPct: number;
  shippingInsurance: number;
  returnRatePct: number;
  defaultPlatformRatePct?: number;
}

export interface SkuMarginResult {
  sku: SkuMarginRow;
  netPrice: number;
  platformRate: number;
  profit: number;
  marginPct: number;
  isLoss: boolean;
  isFloorBreach: boolean;
  isThin: boolean;
  statusLabel: string;
}

export interface SkuBatchSummary {
  items: SkuMarginResult[];
  totalCount: number;
  lossCount: number;
  floorBreachCount: number;
  thinCount: number;
  avgMarginPct: number;
  stopLossPer1k: number;
  worstLossPer1k: number;
}

export const DEFAULT_SKU_PROMO_PARAMS: SkuPromoParams = {
  fullReduction: 10,
  categoryCoupon: 5,
  commissionPct: 5,
  shippingInsurance: 1.0,
  returnRatePct: 8,
  defaultPlatformRatePct: 5,
};

export const SAMPLE_SKU_ROWS: SkuMarginRow[] = [
  { id: 'SKU-01', name: '基础纯棉短袖（白/M）', price: 69, cost: 28, packaging: 2, floorPrice: 52, platformRate: 0.05 },
  { id: 'SKU-02', name: '加厚针织开衫（燕麦色）', price: 139, cost: 58, packaging: 2.5, floorPrice: 118, platformRate: 0.05 },
  { id: 'SKU-03', name: '引流防晒冰袖（2 双装）', price: 29, cost: 13.5, packaging: 2, floorPrice: 19, platformRate: 0.05 },
  { id: 'SKU-04', name: '垂感直筒西装裤（黑）', price: 159, cost: 64, packaging: 2.5, floorPrice: 135, platformRate: 0.05 },
  { id: 'SKU-05', name: '轻运动无缝内衣（肤色）', price: 89, cost: 34, packaging: 2, floorPrice: 75, platformRate: 0.05 },
  { id: 'SKU-06', name: '大容量通勤托特包', price: 119, cost: 49, packaging: 3, floorPrice: 99, platformRate: 0.05 },
];

export function evaluateSkuRow(sku: SkuMarginRow, params: SkuPromoParams): SkuMarginResult {
  const full = Math.max(0, Number(params.fullReduction) || 0);
  const coupon = Math.max(0, Number(params.categoryCoupon) || 0);
  const commRate = Math.max(0, Number(params.commissionPct) || 0) / 100;
  const ins = Math.max(0, Number(params.shippingInsurance) || 0);
  const retRate = Math.min(99, Math.max(0, Number(params.returnRatePct) || 0)) / 100;
  const defaultPlat = Math.max(0, Number(params.defaultPlatformRatePct ?? 5)) / 100;
  const platformRate =
    typeof sku.platformRate === 'number' && Number.isFinite(sku.platformRate)
      ? Math.max(0, sku.platformRate)
      : defaultPlat;

  const price = Math.max(0, Number(sku.price) || 0);
  const cost = Math.max(0, Number(sku.cost) || 0);
  const packaging = Math.max(0, Number(sku.packaging) || 0);
  const floorPrice = Math.max(0, Number(sku.floorPrice) || 0);

  const netPrice = Math.max(0, price - full - coupon);
  const netRevAfterFee = netPrice * (1 - platformRate - commRate);
  const profit = (1 - retRate) * (netRevAfterFee - cost) - packaging - ins;
  const marginPct = netPrice > 0 ? (profit / netPrice) * 100 : -100;
  const isLoss = profit < 0;
  const isFloorBreach = floorPrice > 0 && netPrice < floorPrice;
  const isThin = !isLoss && marginPct < 10;

  let statusLabel = '安全可报';
  if (isLoss && isFloorBreach) statusLabel = '红灯 · 倒贴且破价';
  else if (isLoss) statusLabel = '红灯 · 倒贴';
  else if (isFloorBreach) statusLabel = '红灯 · 破价';
  else if (isThin) statusLabel = '黄灯 · 薄利';

  return {
    sku: {
      ...sku,
      price,
      cost,
      packaging,
      floorPrice,
      platformRate,
    },
    netPrice,
    platformRate,
    profit,
    marginPct,
    isLoss,
    isFloorBreach,
    isThin,
    statusLabel,
  };
}

export function evaluateSkuBatch(rows: SkuMarginRow[], params: SkuPromoParams): SkuBatchSummary {
  const items = rows.map((row) => evaluateSkuRow(row, params));
  const lossItems = items.filter((item) => item.isLoss);
  const floorItems = items.filter((item) => item.isFloorBreach);
  const thinItems = items.filter((item) => item.isThin);
  const avgMarginPct =
    items.reduce((acc, item) => acc + item.marginPct, 0) / Math.max(1, items.length);

  const stopLossPer1k = items.length
    ? Math.round(
        lossItems.reduce((acc, item) => acc + Math.abs(item.profit) * (1000 / items.length), 0)
      )
    : 0;
  const worstLossPer1k = lossItems.length
    ? Math.round(Math.max(...lossItems.map((item) => Math.abs(item.profit))) * 1000)
    : 0;

  return {
    items,
    totalCount: items.length,
    lossCount: lossItems.length,
    floorBreachCount: floorItems.length,
    thinCount: thinItems.length,
    avgMarginPct,
    stopLossPer1k,
    worstLossPer1k,
  };
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  if (delimiter === '\t') {
    return line.split('\t').map((cell) => cell.trim());
  }
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseNumberCell(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const cleaned = value.replace(/[¥￥,%\s]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Parses pasted CSV or TSV lines into SkuMarginRow[].
 * Supported column order (with optional header row):
 * [款号/ID, 商品名, 标价, 货品成本, 控价底线, 包材, 平台扣点%]
 * or 5-column shorthand: [商品名, 标价, 成本, 控价底线, 包材]
 */
export function parseSkuTableText(raw: string): SkuMarginRow[] {
  const lines = String(raw || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return [];

  const delimiter = lines[0].includes('\t') ? '\t' : ',';
  const rows: SkuMarginRow[] = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const cells = splitDelimitedLine(lines[idx], delimiter);
    if (cells.length < 3) continue;

    // Skip header row if numeric columns are non-numeric labels
    if (
      idx === 0 &&
      /(?:款号|sku|商品|名称|标价|售价|成本)/i.test(cells.join(' ')) &&
      !Number.isFinite(Number(cells[2]?.replace(/[¥￥,\s]/g, '')))
    ) {
      continue;
    }

    const secondIsNum = Number.isFinite(Number(cells[1]?.replace(/[¥￥,\s]/g, '')));
    if (secondIsNum) {
      // Shorthand: name, price, cost, floorPrice?, packaging?, platformRatePct?
      const price = parseNumberCell(cells[1], 0);
      const cost = parseNumberCell(cells[2], 0);
      const floorPrice = parseNumberCell(cells[3], Math.round(price * 0.8));
      const packaging = parseNumberCell(cells[4], 2);
      const platRaw = cells[5] ? parseNumberCell(cells[5], 5) : 5;
      rows.push({
        id: `SKU-${String(rows.length + 1).padStart(2, '0')}`,
        name: cells[0] || `商品 ${rows.length + 1}`,
        price,
        cost,
        floorPrice,
        packaging,
        platformRate: platRaw > 1 ? platRaw / 100 : platRaw,
      });
    } else {
      // Standard: id, name, price, cost, floorPrice?, packaging?, platformRatePct?
      const price = parseNumberCell(cells[2], 0);
      const cost = parseNumberCell(cells[3], 0);
      const floorPrice = parseNumberCell(cells[4], Math.round(price * 0.8));
      const packaging = parseNumberCell(cells[5], 2);
      const platRaw = cells[6] ? parseNumberCell(cells[6], 5) : 5;
      rows.push({
        id: cells[0] || `SKU-${String(rows.length + 1).padStart(2, '0')}`,
        name: cells[1] || cells[0] || `商品 ${rows.length + 1}`,
        price,
        cost,
        floorPrice,
        packaging,
        platformRate: platRaw > 1 ? platRaw / 100 : platRaw,
      });
    }
  }

  return rows;
}

function escapeCsvCell(value: string, protectFormula = false): string {
  let text = String(value ?? '');
  if (protectFormula && /^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function exportSkuResultsCsv(results: SkuMarginResult[]): string {
  const header = [
    '款号',
    '商品名称',
    '标价(元)',
    '控价底线(元)',
    '券后到手价(元)',
    '货品成本(元)',
    '包材(元)',
    '平台扣点(%)',
    '单件真实净毛利(元)',
    '真实毛利率(%)',
    '体检结论',
  ];
  const lines = [header.map((c) => escapeCsvCell(c)).join(',')];
  for (const r of results) {
    lines.push(
      [
        escapeCsvCell(r.sku.id, true),
        escapeCsvCell(r.sku.name, true),
        r.sku.price.toFixed(2),
        r.sku.floorPrice.toFixed(2),
        r.netPrice.toFixed(2),
        r.sku.cost.toFixed(2),
        r.sku.packaging.toFixed(2),
        (r.platformRate * 100).toFixed(1),
        r.profit.toFixed(2),
        r.marginPct.toFixed(1),
        escapeCsvCell(r.statusLabel, true),
      ].join(',')
    );
  }
  return lines.join('\n');
}
