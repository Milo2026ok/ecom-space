/**
 * 云端 AI 店长心跳（0011_inventory_mode_and_heartbeat.sql）
 * ---------------------------------------------------------------------------
 * - 记录每个 AI 店长 actor 的最后心跳、状态、摘要、超时阈值与告警状态；
 * - GET 查询统一输出 online / timedOut / offlineMinutes / alerted 等派生字段；
 * - Cron 巡检：超时且未告警（或冷却期已过）时复用飞书推送离线告警，并标记 alerted_at 防刷；
 * - 心跳恢复后由写入端清除告警状态并发送恢复上线通知。
 */

import type { D1PreparedStatement, Env } from './types.ts';
import type { WaitUntilLike } from './feishu-notify.ts';
import { notifyAiHeartbeatOffline } from './feishu-notify.ts';

export const DEFAULT_HEARTBEAT_TIMEOUT_MINUTES = 90;
export const HEARTBEAT_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
export const HEARTBEAT_STATUSES = ['online', 'degraded', 'error', 'maintenance'] as const;

export interface HeartbeatRow {
  actor: string;
  last_heartbeat_at: string;
  status: string;
  meta_json: string;
  timeout_minutes: number;
  alert_enabled: number;
  alerted_at: string | null;
  alert_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface HeartbeatView {
  actor: string;
  lastHeartbeatAt: string;
  status: string;
  summary: string;
  meta: Record<string, unknown>;
  timeoutMinutes: number;
  alertEnabled: boolean;
  alerted: boolean;
  alertedAt: string | null;
  alertReason: string | null;
  online: boolean;
  timedOut: boolean;
  offlineMinutes: number;
  updatedAt: string;
}

export async function hasHeartbeatTable(env: Env): Promise<boolean> {
  const db = env?.STORE_DB;
  if (!db || typeof db.prepare !== 'function') return false;
  try {
    const row = await db
      .prepare(
        "SELECT COUNT(*) AS total FROM sqlite_master WHERE type='table' AND name='ai_agent_heartbeats'",
      )
      .bind()
      .first<{ total?: number }>();
    return Number(row?.total ?? 0) >= 1;
  } catch {
    return false;
  }
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function heartbeatSummaryOf(meta: Record<string, unknown>): string {
  return typeof meta.summary === 'string' ? meta.summary : '';
}

export function buildHeartbeatView(row: HeartbeatRow, nowMs = Date.now()): HeartbeatView {
  const meta = parseJsonObject(row.meta_json);
  const timeoutMinutes =
    Number.isFinite(Number(row.timeout_minutes)) && Number(row.timeout_minutes) >= 1
      ? Math.trunc(Number(row.timeout_minutes))
      : DEFAULT_HEARTBEAT_TIMEOUT_MINUTES;
  const lastMs = Date.parse(String(row.last_heartbeat_at ?? ''));
  const elapsedMs = Number.isFinite(lastMs) ? Math.max(0, nowMs - lastMs) : 0;
  const timedOut = Number.isFinite(lastMs) && elapsedMs > timeoutMinutes * 60 * 1000;
  return {
    actor: String(row.actor),
    lastHeartbeatAt: String(row.last_heartbeat_at ?? ''),
    status: String(row.status ?? 'online'),
    summary: heartbeatSummaryOf(meta),
    meta,
    timeoutMinutes,
    alertEnabled: Number(row.alert_enabled) === 1,
    alerted: Boolean(row.alerted_at),
    alertedAt: row.alerted_at ? String(row.alerted_at) : null,
    alertReason: row.alert_reason ? String(row.alert_reason) : null,
    online: Number.isFinite(lastMs) && !timedOut,
    timedOut,
    offlineMinutes: Math.floor(elapsedMs / 60000),
    updatedAt: String(row.updated_at ?? row.last_heartbeat_at ?? ''),
  };
}

export async function loadHeartbeatRows(env: Env, actor?: string): Promise<HeartbeatRow[]> {
  if (!(await hasHeartbeatTable(env))) return [];
  const db = env.STORE_DB!;
  const sql = actor
    ? 'SELECT * FROM ai_agent_heartbeats WHERE actor=? ORDER BY last_heartbeat_at DESC'
    : 'SELECT * FROM ai_agent_heartbeats ORDER BY last_heartbeat_at DESC, actor ASC';
  try {
    const result = await (actor ? db.prepare(sql).bind(actor) : db.prepare(sql).bind()).all<HeartbeatRow>();
    return Array.isArray(result?.results) ? result.results : [];
  } catch {
    return [];
  }
}

export async function loadHeartbeat(env: Env, actor: string): Promise<HeartbeatRow | null> {
  const list = await loadHeartbeatRows(env, actor);
  return list[0] ?? null;
}

export async function heartbeatViews(env: Env, nowMs = Date.now()): Promise<HeartbeatView[]> {
  return (await loadHeartbeatRows(env)).map((row) => buildHeartbeatView(row, nowMs));
}

export async function heartbeatSummary(env: Env, nowMs = Date.now()) {
  const items = await heartbeatViews(env, nowMs);
  return {
    total: items.length,
    online: items.filter((item) => item.online).length,
    timedOut: items.filter((item) => item.timedOut).length,
    items,
  };
}

export interface HeartbeatMonitorResult {
  checked: number;
  alerted: Array<{ actor: string; offlineMinutes: number; status: string; reason?: string }>;
  skipped: Array<{ actor: string; reason: string }>;
}

/**
 * Cron 离线巡检：仅对 alert_enabled=1 且已超时的记录触发飞书告警；
 * 同一段离线只告警一次，冷却期（默认 6 小时）过后才允许再次提醒。
 */
export async function runHeartbeatMonitorCheck(
  env: Env,
  _ctx?: WaitUntilLike,
): Promise<HeartbeatMonitorResult> {
  const result: HeartbeatMonitorResult = { checked: 0, alerted: [], skipped: [] };
  if (!(await hasHeartbeatTable(env))) return result;
  const db = env.STORE_DB!;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const rows = await loadHeartbeatRows(env);
  for (const row of rows) {
    const view = buildHeartbeatView(row, nowMs);
    if (!view.alertEnabled || !view.timedOut) continue;
    result.checked += 1;
    if (view.alertedAt) {
      const alertedMs = Date.parse(view.alertedAt);
      if (Number.isFinite(alertedMs) && nowMs - alertedMs < HEARTBEAT_ALERT_COOLDOWN_MS) {
        result.skipped.push({ actor: view.actor, reason: 'cooldown' });
        continue;
      }
    }
    const outcome = await notifyAiHeartbeatOffline(env, {
      actor: view.actor,
      lastHeartbeatAt: view.lastHeartbeatAt,
      offlineMinutes: Math.max(1, view.offlineMinutes),
      timeoutMinutes: view.timeoutMinutes,
      status: view.status,
      summary: view.summary,
    });
    if (outcome.status === 'sent') {
      const reason = `offline:${Math.max(1, view.offlineMinutes)}min`;
      await db
        .prepare(
          `UPDATE ai_agent_heartbeats
           SET alerted_at=?, alert_reason=?, updated_at=?
           WHERE actor=? AND last_heartbeat_at=?`,
        )
        .bind(nowIso, reason, nowIso, view.actor, view.lastHeartbeatAt)
        .run();
      result.alerted.push({
        actor: view.actor,
        offlineMinutes: Math.max(1, view.offlineMinutes),
        status: outcome.status,
      });
    } else {
      result.skipped.push({
        actor: view.actor,
        reason: outcome.reason || outcome.error || outcome.status,
      });
    }
  }
  return result;
}

export function heartbeatUpsertStatement(
  env: Env,
  input: {
    actor: string;
    lastHeartbeatAt: string;
    status: string;
    metaJson: string;
    timeoutMinutes: number;
    nowIso: string;
  },
): D1PreparedStatement {
  const db = env.STORE_DB!;
  return db
    .prepare(
      `INSERT INTO ai_agent_heartbeats
        (actor, last_heartbeat_at, status, meta_json, timeout_minutes, alert_enabled,
         alerted_at, alert_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, NULL, NULL, ?, ?)
       ON CONFLICT(actor) DO UPDATE SET
         last_heartbeat_at = excluded.last_heartbeat_at,
         status = excluded.status,
         meta_json = excluded.meta_json,
         timeout_minutes = excluded.timeout_minutes,
         alerted_at = NULL,
         alert_reason = NULL,
         updated_at = excluded.updated_at`,
    )
    .bind(
      input.actor,
      input.lastHeartbeatAt,
      input.status,
      input.metaJson,
      input.timeoutMinutes,
      input.nowIso,
      input.nowIso,
    );
}
