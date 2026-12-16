/**
 * tools/merchant-ops 通用小工具（零第三方依赖）
 */

import crypto from 'node:crypto';

export function nowIso() {
  return new Date().toISOString();
}

export function round2(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function toCents(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).replace(/[¥￥,\s]/g, ''));
  if (!Number.isFinite(n)) return null;
  return Math.round((n + Number.EPSILON) * 100);
}

export function parseMoneyArg(raw, label) {
  if (raw === undefined || raw === null || raw === '') {
    throw new Error(`缺少 ${label}`);
  }
  const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/[¥￥,\s]/g, ''));
  if (!Number.isFinite(n)) throw new Error(`${label} 必须是有效数字：${raw}`);
  return round2(n);
}

export function parsePositiveInt(raw, label) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${label} 必须是正整数：${raw}`);
  return n;
}

export function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function randomToken(bytes = 4) {
  return crypto.randomBytes(bytes).toString('hex').toUpperCase();
}

export function maskCode(code) {
  const s = String(code ?? '');
  if (!s) return '****';
  if (s.length <= 4) return '****';
  return `${'*'.repeat(Math.min(8, s.length - 4))}${s.slice(-4)}`;
}

export function sanitizeText(value, maxLength = 300) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, maxLength);
}

export function formatYuan(value) {
  const c = toCents(value);
  if (c === null) return '--';
  return `${c < 0 ? '-' : ''}¥${(Math.abs(c) / 100).toFixed(2)}`;
}

export function pad(value, width) {
  const s = String(value ?? '');
  let w = 0;
  for (const ch of s) w += ch.charCodeAt(0) > 0xff ? 2 : 1;
  return s + ' '.repeat(Math.max(0, width - w));
}

export function printTable(headers, rows) {
  const widths = headers.map((h, i) => {
    let w = displayWidth(h);
    for (const row of rows) w = Math.max(w, displayWidth(row[i]));
    return w;
  });
  const line = (cells) => cells.map((c, i) => pad(c, widths[i])).join('  ').trimEnd();
  const out = [line(headers), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)];
  return out.join('\n');
}

function displayWidth(value) {
  let w = 0;
  for (const ch of String(value ?? '')) w += ch.charCodeAt(0) > 0xff ? 2 : 1;
  return w;
}

export function hasFlagText(text, pattern) {
  return pattern.test(String(text ?? ''));
}
