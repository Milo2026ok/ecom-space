import { existsSync, readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import type { ParsedRow, ParsedTable } from './types.js';

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function parseCsvText(raw: string): { headers: string[]; rows: ParsedRow[] } {
  const text = stripBom(raw).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const matrix: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        matrix.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) {
    matrix.push(row);
  }

  if (matrix.length === 0) {
    return { headers: [], rows: [] };
  }
  const headers = matrix[0].map((h, idx) => h || `col_${idx + 1}`);
  const rows: ParsedRow[] = [];
  for (let r = 1; r < matrix.length; r += 1) {
    const obj: ParsedRow = {};
    for (let c = 0; c < headers.length; c += 1) {
      obj[headers[c]] = (matrix[r][c] ?? '').trim();
    }
    rows.push(obj);
  }
  return { headers, rows };
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

function readZipEntries(buffer: Buffer): Map<string, Buffer> {
  // Locate End of Central Directory (EOCD) signature 0x06054b50
  const maxComment = Math.min(buffer.length, 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= buffer.length - maxComment; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('无效的 .xlsx 文件：未找到 ZIP 目录尾。');
  }
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  const entries = new Map<string, Buffer>();

  let ptr = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (buffer.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error('无效的 .xlsx 文件：ZIP 中央目录损坏。');
    }
    const method = buffer.readUInt16LE(ptr + 10);
    const compressedSize = buffer.readUInt32LE(ptr + 20);
    const fileNameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = buffer.readUInt32LE(ptr + 42);
    const name = buffer.subarray(ptr + 46, ptr + 46 + fileNameLen).toString('utf8');
    ptr += 46 + fileNameLen + extraLen + commentLen;

    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = buffer.subarray(dataStart, dataStart + compressedSize);

    if (method === 0) {
      entries.set(name, Buffer.from(rawSlice));
    } else if (method === 8) {
      entries.set(name, inflateRawSync(rawSlice));
    } else {
      throw new Error(`暂不支持的 .xlsx 压缩算法：${method}`);
    }
  }
  return entries;
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/\d+/g, '').toUpperCase();
  let index = 0;
  for (let i = 0; i < letters.length; i += 1) {
    index = index * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, index - 1);
}

function parseSharedStrings(xml: string): string[] {
  const results: string[] = [];
  const siMatches = xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g);
  for (const m of siMatches) {
    const inner = m[1];
    const tMatches = inner.matchAll(/<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g);
    let combined = '';
    for (const t of tMatches) {
      combined += decodeXmlEntities(t[1]);
    }
    results.push(combined);
  }
  return results;
}

function findFirstSheetPath(entries: Map<string, Buffer>): string {
  const wbXml = entries.get('xl/workbook.xml')?.toString('utf8');
  const relsXml = entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8');
  if (wbXml && relsXml) {
    const sheetMatch = wbXml.match(/<sheet\b[^>]*r:id="([^"]+)"/);
    if (sheetMatch) {
      const rId = sheetMatch[1];
      const relRegex = new RegExp(`<Relationship\\b[^>]*Id="${rId}"[^>]*Target="([^"]+)"`);
      const relMatch = relsXml.match(relRegex);
      if (relMatch) {
        const target = relMatch[1].replace(/^\/+/, '');
        const normalized = target.startsWith('xl/') ? target : `xl/${target}`;
        if (entries.has(normalized)) return normalized;
      }
    }
  }
  if (entries.has('xl/worksheets/sheet1.xml')) {
    return 'xl/worksheets/sheet1.xml';
  }
  for (const key of entries.keys()) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(key)) {
      return key;
    }
  }
  throw new Error('无效的 .xlsx 文件：未找到工作表 XML。');
}

export function parseXlsxBuffer(buffer: Buffer): { headers: string[]; rows: ParsedRow[] } {
  const entries = readZipEntries(buffer);
  const sharedStringsXml = entries.get('xl/sharedStrings.xml')?.toString('utf8');
  const sharedStrings = sharedStringsXml ? parseSharedStrings(sharedStringsXml) : [];
  const sheetPath = findFirstSheetPath(entries);
  const sheetXml = entries.get(sheetPath)?.toString('utf8') || '';

  const matrix: string[][] = [];
  const rowMatches = sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g);
  for (const rowMatch of rowMatches) {
    const rowContent = rowMatch[1];
    const rowCells: string[] = [];
    const cellMatches = rowContent.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g);
    let fallbackCol = 0;
    for (const c of cellMatches) {
      const attrs = c[1];
      const body = c[2];
      const refMatch = attrs.match(/\br="([A-Z]+\d+)"/i);
      const colIdx = refMatch ? colRefToIndex(refMatch[1]) : fallbackCol;
      fallbackCol = colIdx + 1;
      const typeMatch = attrs.match(/\bt="([^"]+)"/);
      const cellType = typeMatch ? typeMatch[1] : '';

      let value = '';
      if (cellType === 'inlineStr') {
        const tMatches = body.matchAll(/<t(?:\s+[^>]*)?>([\s\S]*?)<\/t>/g);
        for (const t of tMatches) value += decodeXmlEntities(t[1]);
      } else {
        const vMatch = body.match(/<v(?:\s+[^>]*)?>([\s\S]*?)<\/v>/);
        const rawVal = vMatch ? decodeXmlEntities(vMatch[1]) : '';
        if (cellType === 's') {
          const idx = Number.parseInt(rawVal, 10);
          value = Number.isFinite(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx] : '';
        } else if (cellType === 'b') {
          value = rawVal === '1' ? 'TRUE' : 'FALSE';
        } else {
          value = rawVal;
        }
      }
      rowCells[colIdx] = value.trim();
    }
    if (rowCells.some((cell) => (cell || '').length > 0)) {
      matrix.push(rowCells);
    }
  }

  if (matrix.length === 0) {
    return { headers: [], rows: [] };
  }
  const width = matrix.reduce((max, r) => Math.max(max, r.length), 0);
  const headers: string[] = [];
  for (let i = 0; i < width; i += 1) {
    headers.push((matrix[0][i] || '').trim() || `col_${i + 1}`);
  }
  const rows: ParsedRow[] = [];
  for (let r = 1; r < matrix.length; r += 1) {
    const obj: ParsedRow = {};
    for (let c = 0; c < headers.length; c += 1) {
      obj[headers[c]] = (matrix[r][c] ?? '').trim();
    }
    rows.push(obj);
  }
  return { headers, rows };
}

export function readTabularFile(filePath: string): ParsedTable {
  const abs = resolve(filePath);
  if (!existsSync(abs)) {
    throw new Error(`找不到数据文件：${abs}`);
  }
  const ext = extname(abs).toLowerCase();
  if (ext === '.xlsx') {
    const buf = readFileSync(abs);
    const parsed = parseXlsxBuffer(buf);
    return { ...parsed, file_path: abs, format: 'xlsx' };
  }
  if (ext === '.csv' || ext === '.txt') {
    const raw = readFileSync(abs, 'utf8');
    const parsed = parseCsvText(raw);
    return { ...parsed, file_path: abs, format: 'csv' };
  }
  throw new Error(`暂不支持的文件格式：${ext || '无扩展名'}（请传入 .csv 或 .xlsx）`);
}

export function parseNumber(raw: string | undefined, fallback = 0): number {
  if (!raw) return fallback;
  const cleaned = raw.replace(/[¥￥,，\s]/g, '');
  if (cleaned.endsWith('%')) {
    const num = Number.parseFloat(cleaned.slice(0, -1));
    return Number.isFinite(num) ? num / 100 : fallback;
  }
  const num = Number.parseFloat(cleaned);
  return Number.isFinite(num) ? num : fallback;
}

export function matchColumn(
  headers: string[],
  candidates: string[],
  savedMap?: Record<string, string>,
  canonicalKey?: string,
): string | null {
  if (savedMap && canonicalKey && savedMap[canonicalKey]) {
    if (headers.includes(savedMap[canonicalKey])) {
      return savedMap[canonicalKey];
    }
  }
  const lowerMap = new Map(headers.map((h) => [h.trim().toLowerCase(), h]));
  for (const cand of candidates) {
    const exact = lowerMap.get(cand.toLowerCase());
    if (exact) return exact;
  }
  for (const cand of candidates) {
    const lc = cand.toLowerCase();
    for (const h of headers) {
      if (h.toLowerCase().includes(lc)) return h;
    }
  }
  return null;
}
