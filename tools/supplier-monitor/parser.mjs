/**
 * 电商策库 · 宽松上游价目解析器（纯 Node.js 18+，零第三方依赖）
 * ---------------------------------------------------------------------------
 * 合规说明：本解析器只处理老板在浏览器正常通过上游站点验证后，手动复制或
 * 导出的价目文本（CSV / JSON / 多行纯文本）。不包含任何网络抓取、验证码
 * 绕过或反反爬逻辑。
 *
 * 支持：
 *   1. CSV / TSV（自动识别表头字段：商品编码、商品名称、进货价、库存等）
 *   2. JSON 数组（或 { items / products / data: [...] } 包装对象）
 *   3. 从网页直接复制粘贴的多行纯文本（单行条目或分块条目均可）
 */

const FIELD_ALIASES = {
  skuId: [
    'skuid', 'sku', 'id', 'code', 'skucode', 'productid', 'itemid',
    '商品编码', '商品编号', '商品id', '产品id', '产品编码', '编码', '编号', '货号', '型号',
  ],
  name: [
    'name', 'title', 'product', 'productname', 'itemname', 'goodsname',
    '商品名称', '商品名', '产品名称', '产品', '名称', '品名', '标题', '项目', '商品',
  ],
  category: ['category', 'cat', 'type', '分类', '类目', '类别', '类型', '商品分类'],
  spec: ['spec', 'specification', 'version', '规格', '规格说明', '套餐', '版本', '描述', 'description'],
  cost: [
    'cost', 'costprice', 'purchaseprice', 'buyprice', 'wholesaleprice', 'upstreamprice', 'price',
    '进价', '进货价', '进货价格', '成本', '成本价', '成本价格', '采购价', '采购价格',
    '拿货价', '拿货价格', '上游价', '上游价格', '批发价', '批发价格', '底价', '单价', '价格',
  ],
  upstreamStock: [
    'upstreamstock', 'stock', 'stockqty', 'inventory', 'qty', 'quantity', 'remain', 'remaining',
    '库存', '库存量', '库存数', '余量', '数量', '可售', '可售数量', '现货', '剩余', '剩余库存',
  ],
  delivery: ['delivery', 'deliverytime', 'deliverytext', '交付', '交付时效', '交付说明', '发货', '发货时效', '到账时间', '时效'],
  instructions: ['instructions', 'instruction', 'usage', '使用说明', '兑换说明', '说明', '备注', 'note', 'remark'],
  manualPrice: ['manualprice', 'retailprice', 'saleprice', 'sellingprice', 'memberprice', 'retail', '售价', '零售价', '会员价', '定价', '建议售价', '前台价'],
};

export function normalizeKey(rawKey) {
  return String(rawKey ?? '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_\-/\\:：*¥￥$]/g, '');
}

const ALIAS_TO_FIELD = new Map();
for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
  for (const alias of aliases) {
    const key = normalizeKey(alias);
    if (key && !ALIAS_TO_FIELD.has(key)) ALIAS_TO_FIELD.set(key, field);
  }
}

export function resolveField(rawKey) {
  return ALIAS_TO_FIELD.get(normalizeKey(rawKey)) || null;
}

/** 解析金额（支持 ¥/￥/$、千分位逗号、元/块、RMB，拒绝负数） */
export function parseMoney(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? raw : null;
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text) return null;
  const cleaned = text.replace(/[¥￥$元块,RMB\s]/gi, '');
  const match = cleaned.match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const value = Number(match[0]);
  if (!Number.isFinite(value) || value < 0) return null;
  return value;
}

/** 解析库存（支持“充足/不限”视为 999，“无货/售罄”视为 0，以及带单位数字） */
export function parseStock(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : null;
  }
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text) return null;
  if (/充足|不限|无限|很多|unlimited|∞/i.test(text)) return 999;
  if (/无货|缺货|售罄|已售完|sold\s*out|out\s*of\s*stock/i.test(text)) return 0;
  const match = text.replace(/,/g, '').match(/-?\d+/);
  if (!match) return null;
  const value = Number(match[0]);
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.floor(value));
}

function sanitizeSkuId(raw) {
  const text = String(raw ?? '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9一-龥._-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return text.slice(0, 64);
}

function slugFromName(name) {
  const slug = String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug;
}

function cleanName(raw) {
  return String(raw ?? '')
    .replace(/^(?:商品名称|商品名|产品名称|品名|名称|标题|项目|name|title|product)\s*[:：=]\s*/i, '')
    .replace(/\s+/g, ' ')
    .replace(/^[|,;，；：:\-]+/, '')
    .replace(/[|,;，；：:\-]+$/, '')
    .trim();
}

function createItemCollector() {
  const items = [];
  const warnings = [];
  const seen = new Map();

  function uniqueSku(baseSku) {
    if (!seen.has(baseSku)) {
      seen.set(baseSku, 1);
      return baseSku;
    }
    let n = seen.get(baseSku) + 1;
    let candidate = `${baseSku}-${n}`;
    while (seen.has(candidate)) {
      n += 1;
      candidate = `${baseSku}-${n}`;
    }
    seen.set(baseSku, n);
    seen.set(candidate, 1);
    warnings.push(`检测到重复 SKU「${baseSku}」，第 ${n - 1} 条重复记录已重命名为「${candidate}」`);
    return candidate;
  }

  function add(mapped, context = '') {
    const name = cleanName(mapped.name);
    let sku = sanitizeSkuId(mapped.skuId);
    const cost = parseMoney(mapped.cost);

    if (cost === null) {
      const label = name || sku || context || '未知行';
      warnings.push(`跳过「${label}」${context ? `（${context}）` : ''}：缺少有效进货价`);
      return null;
    }
    if (!name && !sku) {
      warnings.push(`跳过一条${context ? `（${context}）` : ''}缺少商品名称与 SKU 的记录`);
      return null;
    }
    if (!sku) {
      const slug = slugFromName(name);
      sku = slug || `sku-${String(items.length + 1).padStart(3, '0')}`;
    }
    sku = uniqueSku(sku);

    const upstreamStockRaw = mapped.upstreamStock;
    const upstreamStock = parseStock(upstreamStockRaw);
    if (
      upstreamStockRaw !== undefined &&
      upstreamStockRaw !== null &&
      String(upstreamStockRaw).trim() !== '' &&
      upstreamStock === null
    ) {
      warnings.push(`「${name || sku}」库存值「${upstreamStockRaw}」无法识别，已按未知处理`);
    }

    const item = {
      skuId: sku,
      name: name || sku,
      category: String(mapped.category ?? '').trim(),
      spec: String(mapped.spec ?? '').trim(),
      cost,
      upstreamStock,
      delivery: String(mapped.delivery ?? '').trim(),
      instructions: String(mapped.instructions ?? '').trim(),
    };
    const manualPrice = parseMoney(mapped.manualPrice);
    if (manualPrice !== null && manualPrice > 0) item.manualPrice = manualPrice;
    items.push(item);
    return item;
  }

  return { items, warnings, add };
}

/* --------------------------------- CSV ----------------------------------- */

function detectDelimiter(line) {
  const counts = { ',': 0, '\t': 0, ';': 0 };
  let inQuotes = false;
  for (const ch of line) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch in counts) counts[ch] += 1;
  }
  let best = null;
  let max = 0;
  for (const [delimiter, count] of Object.entries(counts)) {
    if (count > max) {
      max = count;
      best = delimiter;
    }
  }
  return max > 0 ? best : null;
}

/** 支持引号、转义双引号、字段内换行、CRLF 与 BOM 的 CSV 解析器 */
export function parseCsvRows(text, delimiter = ',') {
  const source = String(text ?? '').replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows
    .map((r) => r.map((cell) => cell.trim()))
    .filter((r) => r.some((cell) => cell !== ''));
}

function rowToMapped(row, columns) {
  const mapped = {};
  columns.forEach((field, index) => {
    if (!field) return;
    if (mapped[field] === undefined) mapped[field] = row[index];
  });
  return mapped;
}

export function parseCsv(input) {
  const collector = createItemCollector();
  const text = String(input ?? '').replace(/^﻿/, '');
  const firstLine = text.split(/\r?\n/).find((l) => l.trim() !== '') || '';
  const delimiter = detectDelimiter(firstLine) || ',';
  const rows = parseCsvRows(text, delimiter);
  if (rows.length === 0) {
    return { format: 'csv', items: [], warnings: ['CSV 内容为空'], skipped: 0 };
  }

  const firstRow = rows[0];
  const mappedFields = firstRow.map((cell) => resolveField(cell));
  const recognizedCount = mappedFields.filter(Boolean).length;
  const headerFields = new Set(mappedFields.filter(Boolean));
  const looksLikeHeader =
    recognizedCount >= 2 ||
    headerFields.has('cost') ||
    (headerFields.has('name') && (headerFields.has('skuId') || headerFields.has('upstreamStock')));

  let dataRows = rows;
  let columns = mappedFields;
  if (looksLikeHeader) {
    dataRows = rows.slice(1);
  } else {
    // 无表头时按常见列顺序猜测
    const width = Math.max(...rows.map((r) => r.length));
    if (width >= 4 && parseMoney(firstRow[1]) === null) {
      columns = ['skuId', 'name', 'cost', 'upstreamStock'];
    } else if (width >= 3) {
      columns = ['name', 'cost', 'upstreamStock'];
    } else {
      columns = ['name', 'cost'];
    }
  }

  let skipped = 0;
  dataRows.forEach((row, index) => {
    const mapped = rowToMapped(row, columns);
    const before = collector.items.length;
    collector.add(mapped, `第 ${index + (looksLikeHeader ? 2 : 1)} 行`);
    if (collector.items.length === before) skipped += 1;
  });

  return { format: 'csv', items: collector.items, warnings: collector.warnings, skipped };
}

/* --------------------------------- JSON ---------------------------------- */

function mapObjectToFields(obj) {
  const mapped = {};
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return mapped;
  for (const [key, value] of Object.entries(obj)) {
    const field = resolveField(key);
    if (!field) continue;
    if (mapped[field] === undefined || mapped[field] === '') mapped[field] = value;
  }
  return mapped;
}

export function parseJson(input) {
  const collector = createItemCollector();
  let parsed;
  try {
    parsed = typeof input === 'string' ? JSON.parse(String(input).replace(/^﻿/, '')) : input;
  } catch (error) {
    throw new Error(`JSON 解析失败：${error instanceof Error ? error.message : String(error)}`);
  }

  let list = null;
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && typeof parsed === 'object') {
    for (const key of ['items', 'products', 'data', 'list', 'rows', 'records']) {
      if (Array.isArray(parsed[key])) {
        list = parsed[key];
        break;
      }
    }
    if (!list && resolveField('cost') && Object.keys(mapObjectToFields(parsed)).includes('cost')) {
      list = [parsed];
    }
  }
  if (!list) {
    return {
      format: 'json',
      items: [],
      warnings: ['JSON 顶层需为数组，或包含 items / products / data 数组字段'],
      skipped: 0,
    };
  }

  let skipped = 0;
  list.forEach((entry, index) => {
    const before = collector.items.length;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      collector.warnings.push(`跳过第 ${index + 1} 条：不是对象`);
      skipped += 1;
      return;
    }
    collector.add(mapObjectToFields(entry), `第 ${index + 1} 条`);
    if (collector.items.length === before) skipped += 1;
  });

  return { format: 'json', items: collector.items, warnings: collector.warnings, skipped };
}

/* ------------------------------- 纯文本解析 ------------------------------- */

const STOCK_LABEL_RE =
  /(?:上游库存|本地库存|本地卡密库存|库存量|库存数|库存|余量|可售数量|可售|剩余库存|剩余|数量|stock|qty|inventory)\s*[:：=]?\s*(\d+|充足|不限|无限|无货|缺货|售罄|sold\s*out|out\s*of\s*stock)/i;
const COST_LABEL_RE =
  /(?:进货价格|进货价|进价|成本价格|成本价|成本|采购价格|采购价|拿货价格|拿货价|上游价格|上游价|批发价格|批发价|底价|单价|价格|cost|price)\s*[:：=]?\s*[¥￥$]?\s*(\d+(?:\.\d+)?)\s*(?:元|块|rmb)?/i;
const CURRENCY_RE = /[¥￥$]\s*(\d+(?:\.\d+)?)/g;
const STANDALONE_NUMBER_RE = /(?:^|[\s|,;，；、])(\d+(?:\.\d+)?)\s*(?:元|块)?(?=$|[\s|,;，；、])/g;
const FIELD_ONLY_RE =
  /^(?:上游库存|本地库存|库存量|库存数|库存|余量|可售数量|可售|剩余库存|剩余|数量|stock|qty|inventory|进货价格|进货价|进价|成本价格|成本价|成本|采购价格|采购价|拿货价格|拿货价|上游价格|上游价|批发价格|批发价|底价|单价|价格|cost|price)\s*[:：=]?\s*[¥￥$]?\s*(?:\d+(?:\.\d+)?|充足|不限|无限|无货|缺货|售罄|sold\s*out|out\s*of\s*stock)\s*(?:元|块|件|张|个|条)?$/i;

function isHeaderLikeLine(line) {
  if (/\d/.test(line)) return false;
  const tokens = line.split(/[\s\t|,;，；]+/).filter(Boolean);
  if (tokens.length < 2) return false;
  let recognized = 0;
  for (const token of tokens) {
    if (resolveField(token)) recognized += 1;
  }
  return recognized >= 2;
}

function extractStandaloneNumbers(text) {
  const results = [];
  STANDALONE_NUMBER_RE.lastIndex = 0;
  let match;
  while ((match = STANDALONE_NUMBER_RE.exec(text)) !== null) {
    const start = match.index + match[0].indexOf(match[1]);
    let end = start + match[1].length;
    if (text[end] === '元' || text[end] === '块') end += 1;
    results.push({ value: match[1], start, end });
    if (match.index === STANDALONE_NUMBER_RE.lastIndex) STANDALONE_NUMBER_RE.lastIndex += 1;
  }
  return results;
}

function removeSpan(text, index, length) {
  return `${text.slice(0, index)} ${text.slice(index + length)}`;
}

function removeLastNumberOccurrence(text, numStr) {
  const re = new RegExp(
    `(^|[\\s|,;，；、])${numStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(?:元|块)?(?=$|[\\s|,;，；、])`
  );
  let match;
  let last = null;
  while ((match = re.exec(text)) !== null) {
    last = match;
    if (match.index === re.lastIndex) re.lastIndex += 1;
  }
  if (!last) return text;
  const start = last.index + last[1].length;
  return `${text.slice(0, start)} ${text.slice(start + numStr.length)}`;
}

function parseInlineLine(line) {
  let working = String(line).trim();
  let cost = null;
  let stock = null;
  let matchedLabeled = false;

  const stockMatch = working.match(STOCK_LABEL_RE);
  if (stockMatch) {
    stock = parseStock(stockMatch[1]);
    working = working.replace(stockMatch[0], ' ');
    matchedLabeled = true;
  }

  const costMatch = working.match(COST_LABEL_RE);
  if (costMatch) {
    cost = parseMoney(costMatch[1]);
    working = working.replace(costMatch[0], ' ');
    matchedLabeled = true;
  }

  // 分隔符表格：商品名 | 98 | 12 或 商品名 \t 98 \t 12
  if (cost === null && (working.includes('|') || working.includes('\t'))) {
    const cells = working
      .split(/[|\t]/)
      .map((c) => c.trim())
      .filter((c) => c !== '');
    if (cells.length >= 2) {
      const last = cells[cells.length - 1];
      const prev = cells[cells.length - 2];
      const lastNum = parseMoney(last);
      const prevNum = parseMoney(prev);
      if (cells.length >= 3 && lastNum !== null && prevNum !== null) {
        cost = prevNum;
        if (stock === null) stock = parseStock(last);
        cells.splice(cells.length - 2, 2);
        working = cells.join(' ');
      } else if (lastNum !== null) {
        cost = lastNum;
        cells.pop();
        working = cells.join(' ');
      }
    }
  }

  // 货币符号金额：取最后一个（避免商品名里的面额如 $10 / $25 误判）
  if (cost === null) {
    const matches = [...working.matchAll(CURRENCY_RE)];
    if (matches.length > 0) {
      const chosen = matches[matches.length - 1];
      cost = parseMoney(chosen[1]);
      const start = chosen.index + chosen[0].indexOf(chosen[1]);
      working = removeSpan(working, start, chosen[1].length);
      // 同时去掉紧邻的货币符号
      working = working.replace(chosen[0].replace(chosen[1], ''), ' ');
    }
  }

  // 剩余独立数字：按“倒数第二个 = 进货价，最后一个 = 库存”推断
  if (cost === null || stock === null) {
    const nums = extractStandaloneNumbers(working);
    const consumed = [];
    if (cost === null && stock === null) {
      if (nums.length >= 2) {
        const costEntry = nums[nums.length - 2];
        const stockEntry = nums[nums.length - 1];
        cost = parseMoney(costEntry.value);
        stock = parseStock(stockEntry.value);
        consumed.push(costEntry, stockEntry);
      } else if (nums.length === 1) {
        cost = parseMoney(nums[0].value);
        consumed.push(nums[0]);
      }
    } else if (cost === null && nums.length >= 1) {
      const entry = nums[nums.length - 1];
      cost = parseMoney(entry.value);
      consumed.push(entry);
    } else if (stock === null && nums.length >= 1) {
      const entry = nums[nums.length - 1];
      stock = parseStock(entry.value);
      consumed.push(entry);
    }
    // 从后往前删除已消费的数字片段，避免下标偏移
    consumed
      .sort((a, b) => b.start - a.start)
      .forEach((entry) => {
        working = removeSpan(working, entry.start, entry.end - entry.start);
      });
  }

  const name = cleanName(
    working
      .replace(
        /(?:进货价格?|进价|成本价格?|成本价?|采购价格?|拿货价格?|上游价格?|批发价格?|价格|单价|库存量?|库存数|库存|余量|可售数量|可售|剩余库存|剩余|数量|\b(?:stock|price|cost|qty|quantity)\b)\s*[:：=]?/gi,
        ' '
      )
      .replace(/[|：:=]+/g, ' ')
      .replace(/\s+/g, ' ')
  );

  return { name, cost, stock, matchedLabeled };
}

function extractLabelFields(line) {
  let working = String(line).trim();
  let cost = null;
  let stock = null;
  const stockMatch = working.match(STOCK_LABEL_RE);
  if (stockMatch) {
    stock = parseStock(stockMatch[1]);
    working = working.replace(stockMatch[0], ' ');
  }
  const costMatch = working.match(COST_LABEL_RE);
  if (costMatch) {
    cost = parseMoney(costMatch[1]);
    working = working.replace(costMatch[0], ' ');
  }
  return { name: cleanName(working), cost, stock };
}

export function parsePlainText(input) {
  const collector = createItemCollector();
  const lines = String(input ?? '')
    .replace(/^﻿/, '')
    .split(/\r?\n/);

  let pending = null;
  let blockCount = 0;

  const flushPending = () => {
    if (!pending) return;
    blockCount += 1;
    if (pending.cost !== null) {
      collector.add(
        {
          skuId: pending.skuId,
          name: pending.name,
          cost: pending.cost,
          upstreamStock: pending.stock,
          category: pending.category,
          delivery: pending.delivery,
        },
        `文本块 ${blockCount}`
      );
    } else if (pending.name) {
      collector.warnings.push(
        `跳过文本块 ${blockCount}「${pending.name}」：未找到进货价（需要形如“进货价：98”或“¥98”）`
      );
    }
    pending = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^(?:#|\/\/)/.test(line)) continue;
    if (/^[-=_*+|~\s]+$/.test(line)) continue;
    if (isHeaderLikeLine(line)) continue;

    if (FIELD_ONLY_RE.test(line)) {
      // 上一行若是“单行完整条目”，字段行属于下一条新记录；若是分块写法则继续附着
      if (pending && pending.cost !== null && !pending.block) flushPending();
      if (!pending) pending = { skuId: '', name: '', cost: null, stock: null, block: true };
      const fields = extractLabelFields(line);
      if (fields.cost !== null) pending.cost = fields.cost;
      if (fields.stock !== null) pending.stock = fields.stock;
      continue;
    }

    const inline = parseInlineLine(line);
    if (inline.cost !== null) {
      flushPending();
      pending = {
        skuId: '',
        name: inline.name,
        cost: inline.cost,
        stock: inline.stock,
        category: '',
        delivery: '',
        block: false,
      };
      continue;
    }

    // 没有进货价的行：可能是分块写法的商品名（也可能带“库存：12”）
    if (pending && pending.name && pending.cost === null) {
      pending.name = cleanName(`${pending.name} ${inline.name || line}`);
      if (inline.stock !== null && pending.stock === null) pending.stock = inline.stock;
      continue;
    }
    flushPending();
    pending = {
      skuId: '',
      name: inline.name || cleanName(line),
      cost: null,
      stock: inline.stock,
      category: '',
      delivery: '',
      block: true,
    };
  }
  flushPending();

  return {
    format: 'text',
    items: collector.items,
    warnings: collector.warnings,
    skipped: collector.warnings.length,
  };
}

/* ------------------------------- 统一入口 -------------------------------- */

export function detectFormat(input) {
  const text = String(input ?? '').replace(/^﻿/, '').trim();
  if (!text) return 'text';
  if (text.startsWith('[') || text.startsWith('{')) return 'json';
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length === 0) return 'text';
  const first = lines[0];
  const delimiter = detectDelimiter(first);
  if (
    delimiter &&
    delimiter !== '\t' &&
    (lines.length >= 2 || isHeaderLikeLine(first.replace(new RegExp(delimiter, 'g'), ' ')))
  ) {
    return 'csv';
  }
  if (delimiter === '\t' && lines.length >= 2) {
    const second = lines[1];
    if (detectDelimiter(second) === '\t') return 'csv';
  }
  return 'text';
}

/**
 * 统一解析入口。
 * @param {string} input 原始文本
 * @param {{ format?: 'auto'|'csv'|'json'|'text' }} [options]
 * @returns {{ format: string, items: Array, warnings: string[], skipped: number }}
 */
export function parseUpstream(input, options = {}) {
  const text = String(input ?? '').replace(/^﻿/, '');
  if (!text.trim()) {
    return { format: 'text', items: [], warnings: ['输入内容为空'], skipped: 0 };
  }
  const requested = String(options.format || 'auto').toLowerCase();
  const format = requested === 'auto' || !requested ? detectFormat(text) : requested;

  if (format === 'json') return parseJson(text);
  if (format === 'csv' || format === 'tsv') return parseCsv(text);
  if (format === 'text' || format === 'plain' || format === 'txt') return parsePlainText(text);
  throw new Error(`不支持的解析格式：${options.format}`);
}

export default {
  parseUpstream,
  parseCsv,
  parseJson,
  parsePlainText,
  parseCsvRows,
  parseMoney,
  parseStock,
  resolveField,
  detectFormat,
};
