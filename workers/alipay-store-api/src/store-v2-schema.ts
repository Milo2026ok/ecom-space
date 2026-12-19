/**
 * 商店 V2（0010_store_accounts_cart.sql）结构就绪检测与轻量 D1 访问辅助
 * ---------------------------------------------------------------------------
 * 既有测试库只迁移到 0003/0005/0006/0007/0009，因此所有访问 0010 新表 / 新列的代码
 * 必须先调用这里的检测函数；未就绪时调用方降级为旧行为，不能破坏既有测试与旧库。
 */

import type { D1Database, D1PreparedStatement, D1Result, Env } from './types.ts';

/* -------------------------------------------------------------------------- */
/* D1 访问辅助                                                                 */
/* -------------------------------------------------------------------------- */

export function getStoreDb(env: Env): D1Database | null {
  const db = env && env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') return null;
  return db;
}

export function dbStmt(env: Env, sql: string, ...params: unknown[]): D1PreparedStatement {
  const db = env && env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') {
    throw new Error('STORE_DB not configured');
  }
  const stmt = db.prepare(sql);
  return params.length > 0 ? stmt.bind(...params) : stmt;
}

export async function dbFirst<T = Record<string, unknown>>(
  env: Env,
  sql: string,
  ...params: unknown[]
): Promise<T | null> {
  const stmt = dbStmt(env, sql, ...params);
  const row = await stmt.first<T>();
  return row ?? null;
}

export async function dbAll<T = Record<string, unknown>>(
  env: Env,
  sql: string,
  ...params: unknown[]
): Promise<T[]> {
  const stmt = dbStmt(env, sql, ...params);
  const result = await stmt.all<T>();
  return Array.isArray(result?.results) ? result.results : [];
}

export async function dbRun(env: Env, sql: string, ...params: unknown[]): Promise<D1Result> {
  const stmt = dbStmt(env, sql, ...params);
  return stmt.run();
}

export function changesOf(result: D1Result | null | undefined): number {
  const n = Number(result?.meta?.changes ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/* -------------------------------------------------------------------------- */
/* 结构就绪检测（WeakMap 按 db 实例缓存）                                        */
/* -------------------------------------------------------------------------- */

const schemaCache = new WeakMap<object, Map<string, Promise<boolean>>>();

function cached(db: object, key: string, loader: () => Promise<boolean>): Promise<boolean> {
  let map = schemaCache.get(db);
  if (!map) {
    map = new Map();
    schemaCache.set(db, map);
  }
  const existing = map.get(key);
  if (existing) return existing;
  const promise = loader().catch(() => false);
  map.set(key, promise);
  return promise;
}

async function tablesExist(env: Env, tables: string[]): Promise<boolean> {
  const db = getStoreDb(env);
  if (!db) return false;
  const key = `tables:${tables.join(',')}`;
  return cached(db as unknown as object, key, async () => {
    try {
      const placeholders = tables.map(() => '?').join(',');
      const row = await db
        .prepare(`SELECT COUNT(*) AS total FROM sqlite_master WHERE type = 'table' AND name IN (${placeholders})`)
        .bind(...tables)
        .first<{ total: number }>();
      return Number(row?.total ?? 0) >= tables.length;
    } catch {
      return false;
    }
  });
}

async function columnsExist(env: Env, table: string, columns: string[]): Promise<boolean> {
  const db = getStoreDb(env);
  if (!db) return false;
  const key = `cols:${table}:${columns.join(',')}`;
  return cached(db as unknown as object, key, async () => {
    try {
      const result = await db.prepare(`PRAGMA table_info(${table})`).all<{ name?: string }>();
      const rows = Array.isArray(result?.results) ? result.results : [];
      const names = new Set(rows.map((row) => String(row?.name ?? '')));
      return columns.every((col) => names.has(col));
    } catch {
      return false;
    }
  });
}

export async function isAccountsSchemaReady(env: Env): Promise<boolean> {
  return tablesExist(env, ['store_users', 'store_sessions', 'store_auth_events', 'store_email_codes']);
}

export async function isCartSchemaReady(env: Env): Promise<boolean> {
  return tablesExist(env, ['store_cart_items']);
}

export async function isOrderItemsSchemaReady(env: Env): Promise<boolean> {
  return tablesExist(env, ['store_order_items']);
}

export async function isProductContentSchemaReady(env: Env): Promise<boolean> {
  return tablesExist(env, ['store_product_content']);
}

export async function isTutorialsSchemaReady(env: Env): Promise<boolean> {
  return tablesExist(env, ['store_tutorials']);
}

export async function isProductV2ColumnsReady(env: Env): Promise<boolean> {
  return columnsExist(env, 'store_products', ['purchase_mode', 'delivery_label', 'tutorial_slug']);
}

export async function isOrderAccessV2ColumnsReady(env: Env): Promise<boolean> {
  return columnsExist(env, 'store_order_access', ['user_id', 'claim_source', 'claimed_at']);
}

export async function isOrderHeaderV2ColumnsReady(env: Env): Promise<boolean> {
  return columnsExist(env, 'store_orders', ['item_count', 'checkout_source']);
}

/** 0010 全部表与列均已就绪（全新迁移库） */
export async function isV2SchemaReady(env: Env): Promise<boolean> {
  const [accounts, cart, items, content, tutorials, productCols, accessCols, headerCols] = await Promise.all([
    isAccountsSchemaReady(env),
    isCartSchemaReady(env),
    isOrderItemsSchemaReady(env),
    isProductContentSchemaReady(env),
    isTutorialsSchemaReady(env),
    isProductV2ColumnsReady(env),
    isOrderAccessV2ColumnsReady(env),
    isOrderHeaderV2ColumnsReady(env),
  ]);
  return accounts && cart && items && content && tutorials && productCols && accessCols && headerCols;
}
