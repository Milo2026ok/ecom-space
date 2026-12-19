import type { D1Database, Env } from './types.ts';
import { ApiError } from './errors.ts';

export type Body = Record<string, unknown>;
export interface Actor {
  actor: string;
  reason: string;
  dryRun: boolean;
}
export const now = () => new Date().toISOString();
export const uid = () => crypto.randomUUID();
export function invalid(message: string): never {
  throw new ApiError(400, 'INVALID_INPUT', message);
}
export function object(value: unknown): Body {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('需要 JSON 对象');
  return value as Body;
}
export function text(value: unknown, max: number, required = false): string {
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim()))
    invalid(`文本格式错误或超过 ${max} 字符`);
  return value.trim();
}
export function integer(value: unknown, min = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) invalid('金额或数量不合法');
  return value;
}
export const stmt = (db: D1Database, sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args);
export async function rows<T = Body>(db: D1Database, sql: string, ...args: unknown[]) {
  return (await stmt(db, sql, ...args).all<T>()).results ?? [];
}
export async function hasOps(env: Env) {
  return !!(await env.STORE_DB?.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='store_sku_sources'",
  ).first());
}
export function audit(
  db: D1Database,
  by: Actor,
  action: string,
  type: string,
  target: string,
  before: unknown,
  after: unknown,
  id: string = uid(),
  key: string | null = null,
) {
  return stmt(
    db,
    `INSERT INTO store_ai_audit_logs
    (id,actor,action,target_type,target_id,reason,before_json,after_json,created_at,idempotency_key)
    VALUES (?,?,?,?,?,?,?,?,?,?)`,
    id,
    by.actor,
    action,
    type,
    target,
    by.reason,
    JSON.stringify(before),
    JSON.stringify(after),
    now(),
    key,
  );
}

// Abort the whole D1 batch if the snapshot used to plan the operation has changed.
// D1 has no interactive transactions. This conditional insert deliberately trips NOT NULL.
export function guard(db: D1Database, condition: string, ...args: unknown[]) {
  return stmt(
    db,
    `INSERT INTO store_ai_audit_logs(id,actor,action,target_type,target_id,created_at)
    SELECT 'conflict',NULL,'conflict','','','' WHERE NOT (${condition})`,
    ...args,
  );
}
export interface Source {
  virtual?: number;
  id: string;
  skuId: string;
  name: string;
  url: string;
  costCents: number;
  priority: number;
  isPrimary: boolean;
  stockStatus: string;
  monitorMode: string;
  monitorConfig: Body;
  note: string;
  lastCheckedAt: string | null;
  lastCheckStatus: string;
  lastCheckMessage: string;
  createdAt: string;
  updatedAt: string;
}
export const legacyId = (sku: string) => `legacy:${sku}`;
export async function loadSources(db: D1Database, skuId = ''): Promise<Source[]> {
  const args = skuId ? [skuId] : [];
  const data = await rows<
    Omit<Source, 'monitorConfig' | 'isPrimary'> & { config: string; primaryFlag: number }
  >(
    db,
    `
    SELECT 0 AS virtual,id,sku_id skuId,name,url,cost_cents costCents,priority,is_primary primaryFlag,stock_status stockStatus,
      monitor_mode monitorMode,monitor_config_json config,note,last_checked_at lastCheckedAt,
      last_check_status lastCheckStatus,last_check_message lastCheckMessage,created_at createdAt,updated_at updatedAt
    FROM store_sku_sources ${skuId ? 'WHERE sku_id=?' : ''}
    UNION ALL SELECT 1,'legacy:'||sku_id,sku_id,coalesce(nullif(upstream_name,''),'默认货源'),upstream_url,
      cost_cents,100,1,'in_stock','manual_feed','{}',sourcing_note,NULL,'manual','',updated_at,updated_at
    FROM store_sku_sourcing l WHERE ${skuId ? 'sku_id=? AND' : ''}
      NOT EXISTS (SELECT 1 FROM store_sku_sources s WHERE s.sku_id=l.sku_id)
    ORDER BY skuId,primaryFlag DESC,priority,costCents,id`,
    ...args,
    ...args,
  );
  return data.map(({ config, primaryFlag, ...s }) => ({
    ...s,
    isPrimary: !!primaryFlag,
    monitorConfig: JSON.parse(config),
  }));
}

// Keep supplier authorization headers internal, including in audit responses.
export function privateView(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (key, v) => (key === 'headers' ? undefined : v)));
}
const actualSql = `SELECT a.order_id orderId,a.source_id sourceId,a.source_name sourceName,
  a.actual_cost_cents actualCostCents,a.note,a.updated_at updatedAt,
  (CASE WHEN p.bundle_membership_included=1 OR m.fulfillment_kind='bundle_pro_plus_sku'
    THEN max(0,min(coalesce(o.paid_amount_cents,o.amount_cents),o.unit_price_cents*o.quantity-coalesce(m.discount_cents,0)))
    ELSE coalesce(o.paid_amount_cents,o.amount_cents) END)-a.actual_cost_cents actualProfitCents
  FROM store_order_sourcing_actual a JOIN store_orders o ON a.order_id=o.order_id
  LEFT JOIN store_order_meta m ON m.order_id=o.order_id LEFT JOIN store_order_member_pricing p ON p.order_id=o.order_id`;
export async function actuals(db: D1Database, ids: string[]) {
  const result = new Map<string, Body>();
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    for (const row of await rows(
      db,
      `${actualSql} WHERE a.order_id IN (${chunk.map(() => '?')})`,
      ...chunk,
    )) {
      result.set(String(row.orderId), row);
    }
  }
  return result;
}
/** Only call from authenticated product and order handlers. */
export async function enrichOps(env: Env, data: Body): Promise<Body> {
  if (!env.STORE_DB || !(await hasOps(env))) return data;
  const products = (data.products ?? []) as Body[];
  const orders = (data.orders ?? (data.order ? [data.order] : [])) as Body[];
  const bySku = new Map<string, Source[]>();
  for (const source of await loadSources(env.STORE_DB)) {
    const pool = bySku.get(source.skuId) ?? [];
    pool.push(source);
    bySku.set(source.skuId, pool);
  }
  const actual = await actuals(
    env.STORE_DB,
    orders.map((o) => String(o.orderId)),
  );
  const specs = ((data.spuGroups ?? []) as Body[]).flatMap((group) => group.skus as Body[]);
  for (const item of [...products, ...specs, ...orders]) {
    item.sources = privateView(bySku.get(String(item.skuId)) ?? []);
    if (item.orderId) item.actualSourcing = actual.get(String(item.orderId)) ?? null;
  }
  return data;
}
