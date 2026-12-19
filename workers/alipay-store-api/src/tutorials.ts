/**
 * 使用教程（0010_store_accounts_cart.sql: store_tutorials）
 * ---------------------------------------------------------------------------
 * 公开：GET /api/store/tutorials、GET /api/store/tutorials/:slug（仅 active=1）
 * 后台：POST /api/admin/tutorials/list|upsert|toggle|delete
 */

import type { Env, KVNamespace } from './types.ts';
import { ApiError } from './errors.ts';
import { sanitizeText } from './catalog.ts';
import { dbAll, dbFirst, dbRun, isTutorialsSchemaReady } from './store-v2-schema.ts';

export const TUTORIAL_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;
export const TUTORIAL_CONTENT_MAX_LENGTH = 50000;
export const TUTORIAL_TITLE_MAX_LENGTH = 120;
export const TUTORIAL_SUMMARY_MAX_LENGTH = 300;
export const TUTORIAL_COVER_MAX_LENGTH = 500;
export const TUTORIAL_MAX_RELATED_SKUS = 50;

export interface TutorialRow {
  slug: string;
  title: string;
  summary: string | null;
  content_md: string | null;
  cover_url: string | null;
  related_skus_json: string | null;
  sort_order: number;
  active: number;
  created_at: string;
  updated_at: string;
}

export interface TutorialSummary {
  slug: string;
  title: string;
  summary: string;
  coverUrl: string;
  relatedSkus: string[];
  sortOrder: number;
}

export interface TutorialDetail extends TutorialSummary {
  contentMd: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

function safeKv(env: Env): KVNamespace | null {
  const kv = env && env.STORE_KV;
  return kv && typeof kv.get === 'function' && typeof kv.put === 'function' ? kv : null;
}

export function parseRelatedSkus(raw: unknown): string[] {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return [];
    if (text.startsWith('[')) {
      try {
        list = JSON.parse(text);
      } catch {
        list = text.split(',');
      }
    } else {
      list = text.split(',');
    }
  }
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const sku = item.trim();
    if (!sku || sku.length > 64) continue;
    if (seen.has(sku)) continue;
    seen.add(sku);
    result.push(sku);
    if (result.length >= TUTORIAL_MAX_RELATED_SKUS) break;
  }
  return result;
}

function parseRelatedSkusJson(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function toTutorialSummary(row: TutorialRow): TutorialSummary {
  return {
    slug: String(row.slug),
    title: String(row.title),
    summary: String(row.summary || ''),
    coverUrl: String(row.cover_url || ''),
    relatedSkus: parseRelatedSkusJson(row.related_skus_json),
    sortOrder: Number(row.sort_order) || 0,
  };
}

export function toTutorialDetail(row: TutorialRow): TutorialDetail {
  return {
    ...toTutorialSummary(row),
    contentMd: String(row.content_md || ''),
    active: Number(row.active) === 1,
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

function validateCoverUrl(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string') throw new ApiError(400, 'INVALID_TUTORIAL', '封面地址必须为字符串');
  const url = raw.trim();
  if (!url) return '';
  if (url.length > TUTORIAL_COVER_MAX_LENGTH) {
    throw new ApiError(400, 'INVALID_TUTORIAL', `封面地址不能超过 ${TUTORIAL_COVER_MAX_LENGTH} 个字符`);
  }
  if (url.startsWith('/')) return url;
  if (!/^https?:\/\//i.test(url)) {
    throw new ApiError(400, 'INVALID_TUTORIAL', '封面地址仅支持 http(s) 链接或站内相对路径');
  }
  return url;
}

export function validateTutorialSlug(raw: unknown): string {
  if (typeof raw !== 'string') throw new ApiError(400, 'INVALID_TUTORIAL_SLUG', '教程 slug 不合法');
  const slug = raw.trim();
  if (!TUTORIAL_SLUG_PATTERN.test(slug)) {
    throw new ApiError(400, 'INVALID_TUTORIAL_SLUG', '教程 slug 需为 2–64 位小写字母、数字或连字符，且以字母或数字开头');
  }
  return slug;
}

/* -------------------------------------------------------------------------- */
/* 缓存与读取                                                                  */
/* -------------------------------------------------------------------------- */

const TUTORIAL_CACHE_TTL_MS = 30 * 1000;

async function loadActiveTutorials(env: Env): Promise<TutorialRow[]> {
  if (!(await isTutorialsSchemaReady(env))) return [];
  return dbAll<TutorialRow>(
    env,
    'SELECT * FROM store_tutorials WHERE active = 1 ORDER BY sort_order ASC, slug ASC'
  );
}

async function loadAllTutorials(env: Env): Promise<TutorialRow[]> {
  if (!(await isTutorialsSchemaReady(env))) return [];
  return dbAll<TutorialRow>(
    env,
    'SELECT * FROM store_tutorials ORDER BY sort_order ASC, slug ASC'
  );
}

export interface TutorialCatalogIndex {
  bySlug: Map<string, TutorialSummary>;
  bySku: Map<string, TutorialSummary[]>;
}

export async function loadTutorialCatalogIndex(env: Env): Promise<TutorialCatalogIndex> {
  const bySlug = new Map<string, TutorialSummary>();
  const bySku = new Map<string, TutorialSummary[]>();
  try {
    const kv = safeKv(env);
    const cacheKey = 'catalog:tutorials:v1';
    let rows: TutorialRow[] | null = null;
    if (kv) {
      const cached = await kv.get(cacheKey);
      if (typeof cached === 'string' && cached) {
        try {
          const parsed = JSON.parse(cached) as TutorialRow[];
          if (Array.isArray(parsed)) rows = parsed;
        } catch {
          rows = null;
        }
      }
    }
    if (!rows) {
      rows = await loadActiveTutorials(env);
      if (kv && rows.length > 0) {
        try {
          await kv.put(cacheKey, JSON.stringify(rows), { expirationTtl: Math.ceil(TUTORIAL_CACHE_TTL_MS / 1000) });
        } catch {
          // ignore
        }
      }
    }
    for (const row of rows) {
      const summary = toTutorialSummary(row);
      bySlug.set(summary.slug, summary);
      for (const sku of summary.relatedSkus) {
        const list = bySku.get(sku) || [];
        list.push(summary);
        bySku.set(sku, list);
      }
    }
  } catch {
    // 教程索引失败不影响目录
  }
  return { bySlug, bySku };
}

async function invalidateTutorialCache(env: Env): Promise<void> {
  const kv = safeKv(env);
  if (!kv || typeof kv.delete !== 'function') return;
  try {
    await kv.delete('catalog:tutorials:v1');
  } catch {
    // ignore
  }
}

async function recordTutorialAudit(env: Env, eventType: string, detail: Record<string, unknown>): Promise<void> {
  try {
    const id = `ae_tut_${Math.random().toString(16).slice(2, 14)}${Date.now().toString(16)}`;
    await dbRun(
      env,
      `INSERT INTO store_auth_events (id, event_type, user_id, email_norm_hash, ip_hash, detail_json, created_at)
       VALUES (?, ?, NULL, NULL, NULL, ?, ?)`,
      id,
      eventType,
      JSON.stringify(detail),
      new Date().toISOString()
    );
  } catch {
    // ignore
  }
}

/* -------------------------------------------------------------------------- */
/* 公开接口                                                                    */
/* -------------------------------------------------------------------------- */

export async function handlePublicTutorials(env: Env): Promise<Record<string, unknown>> {
  const rows = await loadActiveTutorials(env);
  return {
    ok: true,
    tutorials: rows.map(toTutorialSummary),
  };
}

export async function handlePublicTutorialDetail(
  env: Env,
  rawSlug: string
): Promise<Record<string, unknown>> {
  const slug = String(rawSlug || '').trim();
  if (!TUTORIAL_SLUG_PATTERN.test(slug)) {
    throw new ApiError(404, 'TUTORIAL_NOT_FOUND', '教程不存在');
  }
  if (!(await isTutorialsSchemaReady(env))) {
    throw new ApiError(404, 'TUTORIAL_NOT_FOUND', '教程不存在');
  }
  const row = await dbFirst<TutorialRow>(
    env,
    'SELECT * FROM store_tutorials WHERE slug = ? AND active = 1 LIMIT 1',
    slug
  );
  if (!row) throw new ApiError(404, 'TUTORIAL_NOT_FOUND', '教程不存在');
  const tutorial = toTutorialDetail(row);
  return {
    ok: true,
    tutorial,
    ...tutorial,
  };
}

/* -------------------------------------------------------------------------- */
/* 后台接口                                                                    */
/* -------------------------------------------------------------------------- */

async function requireTutorialsSchema(env: Env): Promise<void> {
  if (!(await isTutorialsSchemaReady(env))) {
    throw new ApiError(503, 'STORE_SCHEMA_NOT_READY', '教程数据表尚未迁移（请先应用 0010_store_accounts_cart.sql）');
  }
}

export async function handleAdminTutorialsList(
  env: Env,
  body: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  await requireTutorialsSchema(env);
  const rows = await loadAllTutorials(env);
  const keyword = typeof body.keyword === 'string' ? body.keyword.trim().toLowerCase() : '';
  const filtered = keyword
    ? rows.filter((row) =>
        `${row.slug} ${row.title} ${row.summary || ''}`.toLowerCase().includes(keyword)
      )
    : rows;
  return {
    ok: true,
    tutorials: filtered.map(toTutorialDetail),
  };
}

export async function handleAdminTutorialsUpsert(
  env: Env,
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  await requireTutorialsSchema(env);
  const slug = validateTutorialSlug(body.slug);
  const rawTitle = typeof body.title === 'string' ? body.title : '';
  const title = sanitizeText(rawTitle, TUTORIAL_TITLE_MAX_LENGTH);
  if (!title) throw new ApiError(400, 'INVALID_TUTORIAL', '教程标题不能为空');
  if (rawTitle.length > TUTORIAL_TITLE_MAX_LENGTH) {
    throw new ApiError(400, 'INVALID_TUTORIAL', `教程标题不能超过 ${TUTORIAL_TITLE_MAX_LENGTH} 个字符`);
  }
  const rawSummary = typeof body.summary === 'string' ? body.summary : '';
  if (rawSummary.length > TUTORIAL_SUMMARY_MAX_LENGTH) {
    throw new ApiError(400, 'INVALID_TUTORIAL', `教程摘要不能超过 ${TUTORIAL_SUMMARY_MAX_LENGTH} 个字符`);
  }
  const summary = sanitizeText(rawSummary, TUTORIAL_SUMMARY_MAX_LENGTH);
  const rawContent = typeof body.contentMd === 'string' ? body.contentMd : typeof body.content_md === 'string' ? body.content_md : '';
  if (rawContent.length > TUTORIAL_CONTENT_MAX_LENGTH) {
    throw new ApiError(400, 'INVALID_TUTORIAL', `教程正文不能超过 ${TUTORIAL_CONTENT_MAX_LENGTH} 个字符`);
  }
  const coverUrl = validateCoverUrl(body.coverUrl ?? body.cover_url);
  const relatedSkus = parseRelatedSkus(body.relatedSkus ?? body.related_skus ?? body.related_skus_json);
  const sortOrderRaw = body.sortOrder ?? body.sort_order;
  const sortOrder = Number.isFinite(Number(sortOrderRaw)) ? Math.trunc(Number(sortOrderRaw)) : 0;
  const activeRaw = body.active;
  const active = activeRaw === undefined || activeRaw === null ? 1 : activeRaw === true || activeRaw === 1 || activeRaw === '1' || activeRaw === 'true' ? 1 : 0;

  const nowIso = new Date().toISOString();
  const existing = await dbFirst<TutorialRow>(
    env,
    'SELECT * FROM store_tutorials WHERE slug = ? LIMIT 1',
    slug
  );
  if (existing) {
    await dbRun(
      env,
      `UPDATE store_tutorials
       SET title = ?, summary = ?, content_md = ?, cover_url = ?, related_skus_json = ?,
           sort_order = ?, active = ?, updated_at = ?
       WHERE slug = ?`,
      title,
      summary,
      rawContent,
      coverUrl,
      JSON.stringify(relatedSkus),
      sortOrder,
      active,
      nowIso,
      slug
    );
  } else {
    await dbRun(
      env,
      `INSERT INTO store_tutorials
        (slug, title, summary, content_md, cover_url, related_skus_json, sort_order, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      slug,
      title,
      summary,
      rawContent,
      coverUrl,
      JSON.stringify(relatedSkus),
      sortOrder,
      active,
      nowIso,
      nowIso
    );
  }
  await invalidateTutorialCache(env);
  await recordTutorialAudit(env, 'admin_tutorial_upsert', { slug, created: !existing, active });
  const saved = await dbFirst<TutorialRow>(env, 'SELECT * FROM store_tutorials WHERE slug = ? LIMIT 1', slug);
  return {
    ok: true,
    created: !existing,
    tutorial: saved ? toTutorialDetail(saved) : null,
  };
}

export async function handleAdminTutorialsToggle(
  env: Env,
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  await requireTutorialsSchema(env);
  const slug = validateTutorialSlug(body.slug);
  const existing = await dbFirst<TutorialRow>(
    env,
    'SELECT * FROM store_tutorials WHERE slug = ? LIMIT 1',
    slug
  );
  if (!existing) throw new ApiError(404, 'TUTORIAL_NOT_FOUND', '教程不存在');
  let nextActive: number;
  if (body.active === undefined || body.active === null) {
    nextActive = Number(existing.active) === 1 ? 0 : 1;
  } else {
    nextActive = body.active === true || body.active === 1 || body.active === '1' || body.active === 'true' ? 1 : 0;
  }
  const nowIso = new Date().toISOString();
  await dbRun(
    env,
    'UPDATE store_tutorials SET active = ?, updated_at = ? WHERE slug = ?',
    nextActive,
    nowIso,
    slug
  );
  await invalidateTutorialCache(env);
  await recordTutorialAudit(env, 'admin_tutorial_toggle', { slug, active: nextActive });
  return { ok: true, slug, active: nextActive === 1 };
}

export async function handleAdminTutorialsDelete(
  env: Env,
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  await requireTutorialsSchema(env);
  const slug = validateTutorialSlug(body.slug);
  const existing = await dbFirst<TutorialRow>(
    env,
    'SELECT * FROM store_tutorials WHERE slug = ? LIMIT 1',
    slug
  );
  if (!existing) throw new ApiError(404, 'TUTORIAL_NOT_FOUND', '教程不存在');
  await dbRun(env, 'DELETE FROM store_tutorials WHERE slug = ?', slug);
  await invalidateTutorialCache(env);
  await recordTutorialAudit(env, 'admin_tutorial_delete', { slug });
  return { ok: true, slug, deleted: true };
}
