export type TableFormat = 'csv' | 'tsv' | 'json' | 'markdown';

export interface ParsedTable {
  format: TableFormat;
  headers: string[];
  rows: string[][];
}

export interface DedupeResult {
  rows: string[][];
  removedCount: number;
}

export interface MaskOptions {
  maskPhones?: boolean;
  maskAddresses?: boolean;
  addressColumnIndices?: number[];
}

export interface MaskResult {
  rows: string[][];
  phonesMasked: number;
  addressesMasked: number;
}

export interface TableDiffRow {
  kind: 'added' | 'removed' | 'changed';
  key: string;
  before?: string[];
  after?: string[];
  changedColumns: string[];
}

export interface TableDiffResult {
  added: TableDiffRow[];
  removed: TableDiffRow[];
  changed: TableDiffRow[];
  unchangedCount: number;
}

function normalizeFullWidthDigits(text: string): string {
  return text.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

/**
 * Masks Chinese mobile numbers (1[3-9]xxxxxxxxx), supporting half/full-width digits,
 * internal separators anywhere inside the 11 digits (including first 3 or last 4 digits),
 * and tight or spaced country codes (+86, 0086, 86-).
 */
export function maskChinaPhones(input: string): { text: string; count: number } {
  const source = String(input ?? '');
  let count = 0;

  // Match optional +86 / 0086 / 86 prefix + 11-digit China mobile number with arbitrary internal separators
  const phonePattern =
    /(?<![0-9０-９])((?:(?:\+|＋|00)[\s\u3000\-－—–·.]*[8８][6６]|(?:[8８][6６])[\s\u3000\-－—–·.]*)[\s\u3000\-－—–·.]*)?([1１](?:[\s\u3000\-－—–·.]*[3-9３-９])(?:[\s\u3000\-－—–·.]*[0-9０-９]){9})(?![0-9０-９])/g;

  const text = source.replace(phonePattern, (fullMatch, ccPrefix: string | undefined, rawMobile: string) => {
    const digits = normalizeFullWidthDigits(rawMobile).replace(/[^0-9]/g, '');
    if (digits.length !== 11 || !/^1[3-9]\d{9}$/.test(digits)) {
      return fullMatch;
    }
    count += 1;
    const maskedMobile = `${digits.slice(0, 3)}****${digits.slice(7)}`;
    if (ccPrefix && ccPrefix.trim().length > 0) {
      return `+86 ${maskedMobile}`;
    }
    return maskedMobile;
  });

  return { text, count };
}

const ADDRESS_HEADER_RE = /(?:地址|收货|寄送|收件|address|addr)/i;
const ADDRESS_REGION_RE =
  /((?:[\u4e00-\u9fa5]{2,7}(?:省|自治区|特别行政区))?(?:[\u4e00-\u9fa5]{2,7}(?:市|自治州|地区|盟))?(?:[\u4e00-\u9fa5]{2,7}(?:区|县|市|旗)))([\u4e00-\u9fa5A-Za-z0-9\-－#＃\s]{2,})/;
const ADDRESS_DETAIL_HINT_RE =
  /(?:街道|镇|乡|路|街|道|巷|弄|号|栋|幢|座|楼|单元|室|小区|花园|大厦|广场|园区|村|组|公寓)/;

export function maskChinaAddress(
  input: string,
  options?: { isAddressColumn?: boolean },
): { text: string; masked: boolean } {
  const source = String(input ?? '').trim();
  const isAddressColumn = Boolean(options?.isAddressColumn);
  if (!source) {
    return { text: String(input ?? ''), masked: false };
  }

  const hasDetailHint = ADDRESS_DETAIL_HINT_RE.test(source);
  if (!hasDetailHint && !isAddressColumn) {
    return { text: String(input ?? ''), masked: false };
  }

  const regionMatch = source.match(ADDRESS_REGION_RE);
  if (regionMatch && regionMatch[1]) {
    const prefix = regionMatch[1];
    const startIdx = source.indexOf(prefix);
    const before = source.slice(0, startIdx);
    return { text: `${before}${prefix}***`, masked: true };
  }

  // Conservative fallback for address columns or detail-hint strings without explicit province/city/district
  if (source.length <= 2) {
    return { text: '***', masked: true };
  }
  const keepLen = source.length <= 4 ? 1 : Math.min(3, Math.floor(source.length / 2));
  const keep = source.slice(0, keepLen);
  return { text: `${keep}***`, masked: true };
}

function parseDelimitedText(raw: string, delimiter: ',' | '\t'): string[][] {
  const text = String(raw || '').replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c !== '')) rows.push(row);

  return rows;
}

function parseMarkdownTable(raw: string): { headers: string[]; rows: string[][] } {
  const lines = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.includes('|'));

  const splitMdRow = (line: string): string[] => {
    const trimmed = line.replace(/^\|/, '').replace(/\|$/, '');
    return trimmed.split('|').map((c) => c.trim());
  };

  if (lines.length === 0) return { headers: [], rows: [] };
  const headers = splitMdRow(lines[0]);
  const rows: string[][] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cells = splitMdRow(lines[i]);
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    rows.push(cells);
  }
  return { headers, rows };
}

function normalizeRowLengths(headers: string[], rows: string[][]): { headers: string[]; rows: string[][] } {
  const width = Math.max(headers.length, ...rows.map((r) => r.length), 0);
  const normHeaders = Array.from({ length: width }, (_, i) => headers[i]?.trim() || `列${i + 1}`);
  const normRows = rows.map((r) => Array.from({ length: width }, (_, i) => String(r[i] ?? '')));
  return { headers: normHeaders, rows: normRows };
}

export function detectTableFormat(raw: string): TableFormat {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return 'csv';
  if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
    try {
      JSON.parse(trimmed);
      return 'json';
    } catch {
      // fall through
    }
  }
  const lines = trimmed.replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim());
  if (
    lines.length >= 2 &&
    lines[0].includes('|') &&
    /^\|?[\s:|-]+\|?$/.test(lines[1].trim()) &&
    lines[1].includes('-')
  ) {
    return 'markdown';
  }
  const tabCount = (lines[0]?.match(/\t/g) || []).length;
  const commaCount = (lines[0]?.match(/,/g) || []).length;
  if (tabCount > 0 && tabCount >= commaCount) return 'tsv';
  return 'csv';
}

export function parseTableInput(
  raw: string,
  formatHint: 'auto' | TableFormat = 'auto'
): ParsedTable {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return { format: formatHint === 'auto' ? 'csv' : formatHint, headers: [], rows: [] };
  }

  const format = formatHint === 'auto' ? detectTableFormat(trimmed) : formatHint;

  if (format === 'json') {
    const parsed = JSON.parse(trimmed) as unknown;
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    if (!arr.length) return { format: 'json', headers: [], rows: [] };
    if (Array.isArray(arr[0])) {
      const matrix = (arr as unknown[][]).map((r) => r.map((v) => String(v ?? '')));
      const norm = normalizeRowLengths(matrix[0] || [], matrix.slice(1));
      return { format: 'json', ...norm };
    }
    const keyOrder: string[] = [];
    const seen = new Set<string>();
    for (const item of arr) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        for (const k of Object.keys(item as Record<string, unknown>)) {
          if (!seen.has(k)) {
            seen.add(k);
            keyOrder.push(k);
          }
        }
      }
    }
    const rows = arr.map((item) => {
      const rec = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      return keyOrder.map((k) => {
        const val = rec[k];
        if (val == null) return '';
        return typeof val === 'object' ? JSON.stringify(val) : String(val);
      });
    });
    return { format: 'json', headers: keyOrder, rows };
  }

  if (format === 'markdown') {
    const parsed = parseMarkdownTable(trimmed);
    return { format: 'markdown', ...normalizeRowLengths(parsed.headers, parsed.rows) };
  }

  const matrix = parseDelimitedText(trimmed, format === 'tsv' ? '\t' : ',');
  if (!matrix.length) return { format, headers: [], rows: [] };
  const norm = normalizeRowLengths(matrix[0], matrix.slice(1));
  return { format, ...norm };
}

export function deduplicateRows(
  rows: string[][],
  columnIndices: number[] | 'all' = 'all'
): DedupeResult {
  const seen = new Set<string>();
  const kept: string[][] = [];
  let removedCount = 0;

  for (const row of rows) {
    const keyParts =
      columnIndices === 'all' || columnIndices.length === 0
        ? row
        : columnIndices.map((idx) => row[idx] ?? '');
    const key = keyParts.map((cell) => cell.trim().toLowerCase()).join('\u0001');
    if (seen.has(key)) {
      removedCount += 1;
    } else {
      seen.add(key);
      kept.push(row);
    }
  }

  return { rows: kept, removedCount };
}

export function maskTableData(
  headers: string[],
  rows: string[][],
  options: MaskOptions
): MaskResult {
  const maskPhones = Boolean(options.maskPhones);
  const maskAddresses = Boolean(options.maskAddresses);
  const explicitAddrCols = new Set(options.addressColumnIndices ?? []);
  const inferredAddrCols = new Set<number>();

  headers.forEach((h, idx) => {
    if (ADDRESS_HEADER_RE.test(h)) inferredAddrCols.add(idx);
  });

  let phonesMasked = 0;
  let addressesMasked = 0;

  const nextRows = rows.map((row) =>
    row.map((cell, colIdx) => {
      let val = cell;
      if (maskPhones) {
        const phoneRes = maskChinaPhones(val);
        val = phoneRes.text;
        phonesMasked += phoneRes.count;
      }
      if (maskAddresses) {
        const isKnownAddressCol =
          explicitAddrCols.size > 0
            ? explicitAddrCols.has(colIdx)
            : inferredAddrCols.has(colIdx);
        const shouldCheckAddress =
          explicitAddrCols.size > 0
            ? explicitAddrCols.has(colIdx)
            : inferredAddrCols.size > 0
              ? inferredAddrCols.has(colIdx)
              : true;
        if (shouldCheckAddress) {
          const addrRes = maskChinaAddress(val, { isAddressColumn: isKnownAddressCol });
          if (addrRes.masked) {
            val = addrRes.text;
            addressesMasked += 1;
          }
        }
      }
      return val;
    })
  );

  return { rows: nextRows, phonesMasked, addressesMasked };
}

export function diffTables(
  headersA: string[],
  rowsA: string[][],
  headersB: string[],
  rowsB: string[][],
  keyColIndex = 0
): TableDiffResult {
  const headers = headersB.length >= headersA.length ? headersB : headersA;
  const mapA = new Map<string, string[]>();
  const mapB = new Map<string, string[]>();

  rowsA.forEach((r, idx) => {
    const key = (r[keyColIndex] ?? '').trim() || `#row-${idx + 1}`;
    if (!mapA.has(key)) mapA.set(key, r);
  });
  rowsB.forEach((r, idx) => {
    const key = (r[keyColIndex] ?? '').trim() || `#row-${idx + 1}`;
    if (!mapB.has(key)) mapB.set(key, r);
  });

  const added: TableDiffRow[] = [];
  const removed: TableDiffRow[] = [];
  const changed: TableDiffRow[] = [];
  let unchangedCount = 0;

  for (const [key, rowA] of mapA.entries()) {
    const rowB = mapB.get(key);
    if (!rowB) {
      removed.push({ kind: 'removed', key, before: rowA, changedColumns: [] });
      continue;
    }
    const cols: string[] = [];
    const width = Math.max(rowA.length, rowB.length, headers.length);
    for (let i = 0; i < width; i += 1) {
      if ((rowA[i] ?? '').trim() !== (rowB[i] ?? '').trim()) {
        cols.push(headers[i] || `列${i + 1}`);
      }
    }
    if (cols.length > 0) {
      changed.push({ kind: 'changed', key, before: rowA, after: rowB, changedColumns: cols });
    } else {
      unchangedCount += 1;
    }
  }

  for (const [key, rowB] of mapB.entries()) {
    if (!mapA.has(key)) {
      added.push({ kind: 'added', key, after: rowB, changedColumns: [] });
    }
  }

  return { added, removed, changed, unchangedCount };
}

function escapeCsvField(value: string): string {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(?:\.\d+)?$/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function serializeTable(headers: string[], rows: string[][], format: TableFormat): string {
  if (!headers.length && !rows.length) return '';

  if (format === 'csv') {
    const lines = [headers.map(escapeCsvField).join(',')];
    for (const r of rows) {
      lines.push(headers.map((_, i) => escapeCsvField(r[i] ?? '')).join(','));
    }
    return lines.join('\n');
  }

  if (format === 'tsv') {
    const clean = (v: string) => String(v ?? '').replace(/[\t\r\n]+/g, ' ');
    const lines = [headers.map(clean).join('\t')];
    for (const r of rows) {
      lines.push(headers.map((_, i) => clean(r[i] ?? '')).join('\t'));
    }
    return lines.join('\n');
  }

  if (format === 'markdown') {
    const clean = (v: string) => String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    const headerLine = `| ${headers.map(clean).join(' | ')} |`;
    const sepLine = `| ${headers.map(() => '---').join(' | ')} |`;
    const bodyLines = rows.map((r) => `| ${headers.map((_, i) => clean(r[i] ?? '')).join(' | ')} |`);
    return [headerLine, sepLine, ...bodyLines].join('\n');
  }

  const objects = rows.map((r) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => {
      obj[h] = r[i] ?? '';
    });
    return obj;
  });
  return JSON.stringify(objects, null, 2);
}
