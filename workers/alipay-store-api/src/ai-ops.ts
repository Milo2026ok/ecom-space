import { ApiError } from './errors.ts';
import type { Env } from './types.ts';
import type { StoreProductRow } from './catalog-promo.ts';
import { buildSourcingUpsertStmt, computeProductMargin, parseSourcingPatch } from './sourcing.ts';
import { scheduleSourceNotify, type WaitUntilLike, type SourceEvent } from './feishu-notify.ts';
import {
  audit,
  guard,
  hasOps,
  integer,
  invalid,
  loadSources,
  now,
  object,
  rows,
  stmt,
  text,
  uid,
  type Body,
  type Source,
} from './ai-data.ts';
import { commit, operation, product, reprice, type Operation } from './ai-commerce.ts';
import { checkSource, monitorConfig, publicUrl } from './source-monitor.ts';

const sortPool = (a: Source, b: Source) =>
  Number(b.isPrimary) - Number(a.isPrimary) ||
  a.priority - b.priority ||
  a.costCents - b.costCents ||
  a.id.localeCompare(b.id);
function patchSource(skuId: string, pool: Source[], input: Body, quote: boolean) {
  const key = input.sourceId ?? input.id;
  const name = input.name ?? input.sourceName;
  const old =
    key !== undefined
      ? pool.find((s) => s.id === text(key, 100, true))
      : quote
        ? pool.find((s) => (name ? s.name === name : s.isPrimary))
        : undefined;
  if (key !== undefined && !old) throw new ApiError(404, 'SOURCE_NOT_FOUND', '该 SKU 下没有此货源');
  const cost = parseSourcingPatch(input).patch.costCents;
  if (quote && cost === undefined && input.stockStatus === undefined) invalid('报价缺少成本或库存');
  const url = text(input.url ?? old?.url ?? '', 500);
  if (url) publicUrl(url);
  const mode = text(input.monitorMode ?? old?.monitorMode ?? 'manual_feed', 24);
  const stockStatus = text(input.stockStatus ?? old?.stockStatus ?? 'in_stock', 24);
  if (
    !['api_poll', 'public_http', 'manual_feed'].includes(mode) ||
    !['in_stock', 'out_of_stock', 'disabled'].includes(stockStatus)
  )
    invalid('无效的巡检模式或库存状态');
  const raw = input.monitorConfig ?? input.monitorConfigJson;
  if (old?.monitorConfig.headers && old.url !== url && raw === undefined)
    invalid('更换链接时需重新设置巡检请求头');
  const config = monitorConfig(raw ?? old?.monitorConfig ?? {}, mode, url);
  if (input.isPrimary !== undefined && typeof input.isPrimary !== 'boolean')
    invalid('isPrimary 必须是布尔值');
  if (input.isPrimary && stockStatus !== 'in_stock') invalid('主货源必须有货');
  if (input.isPrimary) for (const s of pool) s.isPrimary = false;
  const time = now();
  const paused =
    old?.lastCheckStatus === 'challenge_blocked' && raw === undefined && mode === old.monitorMode;
  const next: Source = {
    skuId,
    id: old?.id ?? uid(),
    name: text(name ?? old?.name, 64, true),
    url,
    costCents: cost ?? old?.costCents ?? 0,
    priority: integer(input.priority ?? old?.priority ?? 100, -2147483648),
    isPrimary: input.isPrimary ?? old?.isPrimary ?? false,
    stockStatus,
    monitorMode: mode,
    monitorConfig: config,
    note: text(input.note ?? old?.note ?? '', 300),
    lastCheckedAt: time,
    lastCheckStatus: paused ? 'challenge_blocked' : 'manual',
    lastCheckMessage: paused ? old.lastCheckMessage : '',
    createdAt: old?.createdAt ?? time,
    updatedAt: time,
  };
  if (old) pool.splice(pool.indexOf(old), 1, next);
  else pool.push(next);
  return next;
}

// Compare pool membership and every revision inside D1, including before applying slow HTTP results.
export async function stagePool(op: Operation, sku: string, before: Source[], pool: Source[]) {
  const db = op.db;
  const versions = before.map((s) => ({ id: s.id, updated: s.updatedAt }));
  op.statements.push(
    guard(
      db,
      `(SELECT count(*) FROM store_sku_sources WHERE sku_id=?)=? AND NOT EXISTS(
    SELECT 1 FROM store_sku_sources s WHERE s.sku_id=? AND NOT EXISTS(
      SELECT 1 FROM json_each(?) j WHERE j.value->>'id'=s.id AND j.value->>'updated'=s.updated_at))
    AND (SELECT updated_at FROM store_sku_sourcing WHERE sku_id=?) IS ?`,
      sku,
      before.filter((s) => !s.virtual).length,
      sku,
      JSON.stringify(versions),
      sku,
      before.find((s) => s.isPrimary)?.updatedAt ?? null,
    ),
  );
  op.statements.push(stmt(db, 'DELETE FROM store_sku_sources WHERE sku_id=?', sku));
  for (const s of pool) {
    op.statements.push(
      stmt(
        db,
        `INSERT INTO store_sku_sources
      (id,sku_id,name,url,cost_cents,priority,is_primary,stock_status,monitor_mode,monitor_config_json,note,
       last_checked_at,last_check_status,last_check_message,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        s.id,
        sku,
        s.name,
        s.url,
        s.costCents,
        s.priority,
        +s.isPrimary,
        s.stockStatus,
        s.monitorMode,
        JSON.stringify(s.monitorConfig),
        s.note,
        s.lastCheckedAt,
        s.lastCheckStatus,
        s.lastCheckMessage,
        s.createdAt,
        s.updatedAt,
      ),
    );
  }
  const main = pool.find((s) => s.isPrimary);
  op.statements.push(
    main
      ? buildSourcingUpsertStmt(
          op.env,
          sku,
          null,
          {
            upstreamName: main.name,
            upstreamUrl: main.url,
            costCents: main.costCents,
            sourcingNote: main.note,
          },
          main.updatedAt,
        )
      : stmt(db, 'DELETE FROM store_sku_sourcing WHERE sku_id=?', sku),
  );
}

export async function reconcileSkuSourcingState(
  op: Operation,
  ctx: WaitUntilLike | undefined,
  p: StoreProductRow,
  before: Source[],
  pool: Source[],
  action: string,
  allowTransition = true,
) {
  const sku = p.sku_id,
    old = before.find((s) => s.isPrimary),
    time = now(),
    id = uid();
  const notify = (event: SourceEvent, message: string) =>
    op.notify.push(() => scheduleSourceNotify(op.env, ctx, event, id, sku, p.name, message));
  pool.sort(sortPool);
  const main = pool.find((s) => s.stockStatus === 'in_stock');
  for (const s of pool) {
    delete s.virtual;
    if (s.isPrimary !== (s === main)) {
      s.isPrimary = s === main;
      s.updatedAt = time;
    }
    // Two requests may share a millisecond. Advance every revision rewritten by stagePool.
    const previous = before.find((old) => old.id === s.id);
    if (previous && s.updatedAt <= previous.updatedAt) {
      const ms = Date.parse(previous.updatedAt);
      s.updatedAt = Number.isFinite(ms) ? new Date(ms + 1).toISOString() : time;
    }
  }
  pool.sort(sortPool);
  const switched = !!(allowTransition && main && old && old.id !== main.id);
  const offline = allowTransition && !main && !!p.active && sku !== 'store-pro';
  const restored = !!(
    allowTransition &&
    main &&
    !p.active &&
    !before.some((s) => s.stockStatus === 'in_stock') &&
    (await stmt(
      op.db,
      "SELECT 1 FROM store_ai_audit_logs WHERE target_id=? AND action='auto_offline' LIMIT 1",
      sku,
    ).first())
  );
  const margin = computeProductMargin(
    p.price_cents,
    p.member_price_cents,
    main?.costCents ?? 0,
  ).memberMarginPct;
  const lowMargin = margin !== null && margin < 15;
  const override = offline
    ? await stmt(op.db, 'SELECT updated_at FROM store_product_overrides WHERE sku_id=?', sku).first()
    : undefined;
  const prev = { sources: before, active: !!p.active, override };
  const next = {
    skuId: sku,
    sources: pool,
    primarySourceId: main?.id ?? null,
    active: !!p.active && !offline,
    switched,
    autoOffline: offline,
    readyToRelist: restored,
    memberMarginPct: margin,
    lowMargin,
  };
  op.statements.push(
    guard(op.db, 'EXISTS(SELECT 1 FROM store_products WHERE sku_id=? AND updated_at=?)', sku, p.updated_at),
  );
  await stagePool(op, sku, before, pool);
  op.statements.push(audit(op.db, op, action, 'sku', sku, prev, next, id));
  if (switched) {
    op.statements.push(audit(op.db, op, 'source_switch', 'sku', sku, prev, next));
    notify('source_switched', `${old!.name} → ${main!.name}，请按新渠道采购。`);
  }
  if (offline) {
    op.statements.push(
      stmt(op.db, 'UPDATE store_products SET active=0,updated_at=? WHERE sku_id=?', time, sku),
      stmt(op.db, 'INSERT OR IGNORE INTO store_product_overrides(sku_id,updated_at) VALUES (?,?)', sku, time),
      audit(op.db, op, 'auto_offline', 'sku', sku, prev, { ...next, updatedAt: time }),
    );
    notify(
      'sku_auto_offline',
      '全部渠道均缺货、停用或已删除，商品已自动下架。恢复有货渠道后，请核对进价和售价再手动上架。',
    );
  }
  if (restored) op.statements.push(audit(op.db, op, 'source_recovered', 'sku', sku, prev, next));
  if (lowMargin && main && (old?.costCents !== main.costCents || switched))
    notify('low_margin', `会员毛利率 ${margin}%，请核对价格。`);
  return next;
}

export async function editSources(
  op: Operation,
  ctx: WaitUntilLike | undefined,
  body: Body,
  deleteId?: string,
) {
  const feed = !deleteId && Array.isArray(body.quotes);
  const items = feed ? (body.quotes as unknown[]) : [body];
  if (!items.length || items.length > 100) invalid('需要 1–100 条报价');
  const groups = new Map<string, Body[]>();
  const deleted = deleteId ? (await loadSources(op.db)).find((s) => s.id === deleteId) : undefined;
  if (deleteId && !deleted) throw new ApiError(404, 'SOURCE_NOT_FOUND', '找不到货源');
  for (const entry of items) {
    const item = object(entry),
      sku = deleted?.skuId ?? text(item.skuId, 48, true);
    const group = groups.get(sku) ?? [];
    group.push(item);
    groups.set(sku, group);
  }
  const results = [],
    costs = new Map<string, number>();
  let source;
  for (const [sku, changes] of groups) {
    const p = await product(op.db, sku),
      before = await loadSources(op.db, sku);
    const pool = before.filter((s) => s.id !== deleteId).map((s) => ({ ...s }));
    if (!deleteId) for (const item of changes) source = patchSource(sku, pool, item, feed);
    const action = deleteId ? 'source_delete' : feed ? 'feed_quotes' : 'source_upsert';
    results.push(await reconcileSkuSourcingState(op, ctx, p, before, pool, action));
    const main = pool.find((s) => s.isPrimary);
    if (main?.costCents) costs.set(sku, main.costCents);
  }
  if (!feed) return { ...results[0], source };
  const pricing =
    body.autoRepriceTargetMarginPct !== undefined && costs.size
      ? await reprice(
          op,
          { skuIds: [...costs.keys()], targetMarginPct: body.autoRepriceTargetMarginPct },
          costs,
        )
      : undefined;
  return {
    results,
    pricing,
    ...(pricing?.approvalRequired ? { approvalId: pricing.approvalId, approvalRequired: true } : {}),
  };
}

export async function runSourcesMonitorCheck(
  env: Env,
  body: Body = {},
  ctx?: WaitUntilLike,
  operationContext?: Operation,
) {
  if (!(await hasOps(env))) return { checked: 0, results: [] };
  const op = operationContext ?? operation(env, 'cron:monitor', body);
  const sku = body.skuId === undefined ? '' : text(body.skuId, 48, true);
  const id = body.sourceId === undefined ? '' : text(body.sourceId, 100, true);
  const sources = await loadSources(op.db, sku);
  const targets = sources.filter(
    (s) =>
      (!id || id === s.id) &&
      s.stockStatus !== 'disabled' &&
      ['api_poll', 'public_http'].includes(s.monitorMode) &&
      s.lastCheckStatus !== 'challenge_blocked',
  );
  const checks = [],
    results = [];
  for (const key of new Set(targets.map((t) => t.skuId))) {
    const p = await product(op.db, key),
      before = sources.filter((s) => s.skuId === key);
    const pool = before.map((s) => ({ ...s }));
    let success = false;
    for (const target of targets.filter((t) => t.skuId === key)) {
      const s = pool.find((item) => item.id === target.id)!;
      const result = await checkSource(s);
      Object.assign(s, result, { lastCheckedAt: now(), updatedAt: now() });
      checks.push({ sourceId: s.id, skuId: key, ...result });
      if (s.lastCheckStatus === 'challenge_blocked') {
        const auditId = uid();
        op.statements.push(audit(op.db, op, 'challenge_blocked', 'source', s.id, {}, result, auditId));
        op.notify.push(() =>
          scheduleSourceNotify(env, ctx, 'challenge_blocked', auditId, key, p.name, s.lastCheckMessage),
        );
      } else if (s.lastCheckStatus !== 'error') success = true;
    }
    results.push(await reconcileSkuSourcingState(op, ctx, p, before, pool, 'source_check', success));
  }
  const result = { checked: checks.length, checks, results };
  if (!operationContext) await commit(op, result);
  return result;
}
