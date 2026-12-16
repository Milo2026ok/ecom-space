/**
 * 本地状态读写（仅落本机，不保存管理员令牌 / 客户查询凭证）
 * - 读命令绝不创建或改写状态文件（默认只读）
 * - 写命令先完成校验，成功后通过临时文件 + rename 原子替换
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nowIso, sanitizeText } from './util.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const TOOL_DIR = path.resolve(__dirname, '..');
export const DEFAULT_STATE_PATH = path.join(TOOL_DIR, 'runtime', 'state.json');

export function resolveStatePath(explicit) {
  if (explicit) return path.resolve(explicit);
  if (process.env.STORE_OPS_STATE) return path.resolve(process.env.STORE_OPS_STATE);
  return DEFAULT_STATE_PATH;
}

export function createEmptyState() {
  const at = nowIso();
  return {
    schemaVersion: 1,
    createdAt: at,
    updatedAt: at,
    quote: null,
    orders: {},
    purchases: {},
    receipts: {},
    inventory: {
      codes: {},
      lots: [],
    },
    serverStock: null,
    counters: {
      receipt: 0,
      purchase: 0,
      ticket: 0,
    },
    audit: [],
  };
}

export function loadState(statePath) {
  if (!fs.existsSync(statePath)) return createEmptyState();
  const raw = fs.readFileSync(statePath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`状态文件不是合法 JSON：${statePath}（${error.message}）`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`状态文件结构无效：${statePath}`);
  }
  const base = createEmptyState();
  const state = {
    ...base,
    ...parsed,
    inventory: {
      codes: {},
      lots: [],
      ...(parsed.inventory && typeof parsed.inventory === 'object' ? parsed.inventory : {}),
    },
    counters: { ...base.counters, ...(parsed.counters && typeof parsed.counters === 'object' ? parsed.counters : {}) },
    orders: parsed.orders && typeof parsed.orders === 'object' ? parsed.orders : {},
    purchases: parsed.purchases && typeof parsed.purchases === 'object' ? parsed.purchases : {},
    receipts: parsed.receipts && typeof parsed.receipts === 'object' ? parsed.receipts : {},
    audit: Array.isArray(parsed.audit) ? parsed.audit : [],
  };
  if (!state.inventory.codes || typeof state.inventory.codes !== 'object') state.inventory.codes = {};
  if (!Array.isArray(state.inventory.lots)) state.inventory.lots = [];
  return state;
}

export function saveState(statePath, state) {
  state.updatedAt = nowIso();
  const dir = path.dirname(statePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${statePath}.${process.pid}.${Date.now()}.tmp`;
  const body = `${JSON.stringify(state, null, 2)}\n`;
  fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, statePath);
  try {
    fs.chmodSync(statePath, 0o600);
  } catch {
    // Windows 上忽略 chmod 失败
  }
}

export function appendAudit(state, entry) {
  state.audit.push({
    at: nowIso(),
    actor: sanitizeText(entry.actor ?? process.env.STORE_OPS_OPERATOR ?? 'local', 60),
    action: sanitizeText(entry.action, 80),
    target: sanitizeText(entry.target ?? '', 120),
    detail: entry.detail && typeof entry.detail === 'object' ? entry.detail : sanitizeText(entry.detail ?? '', 400),
    ...(entry.requestId ? { requestId: sanitizeText(entry.requestId, 120) } : {}),
  });
  if (state.audit.length > 5000) state.audit = state.audit.slice(state.audit.length - 5000);
}

export function ensureOrderRecord(state, orderId) {
  if (!state.orders[orderId]) {
    state.orders[orderId] = {
      orderId,
      firstSeenAt: nowIso(),
      lastSyncedAt: null,
      snapshot: null,
      paymentCheck: null,
      fulfillment: {
        status: 'none',
        assignee: null,
        channel: null,
        startedAt: null,
        receiptRef: null,
        completedAt: null,
        notes: [],
      },
      requests: {},
      afterSales: [],
      refundChecks: [],
      history: [],
    };
  }
  const rec = state.orders[orderId];
  if (!rec.fulfillment) {
    rec.fulfillment = {
      status: 'none',
      assignee: null,
      channel: null,
      startedAt: null,
      receiptRef: null,
      completedAt: null,
      notes: [],
    };
  }
  if (!rec.requests) rec.requests = {};
  if (!Array.isArray(rec.afterSales)) rec.afterSales = [];
  if (!Array.isArray(rec.refundChecks)) rec.refundChecks = [];
  if (!Array.isArray(rec.history)) rec.history = [];
  return rec;
}

export function nextId(state, counterKey, prefix) {
  state.counters[counterKey] = (state.counters[counterKey] || 0) + 1;
  const seq = String(state.counters[counterKey]).padStart(4, '0');
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${prefix}-${y}${m}${day}-${seq}`;
}
