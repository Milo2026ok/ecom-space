import { ApiError } from './errors.ts';
import type { D1Database, Env } from './types.ts';
import type { WaitUntilLike } from './feishu-notify.ts';
import {
  handleConsoleOrderDetail,
  handleConsoleOrders,
  requireAdminWithRateLimit,
  timingSafeEqual,
} from './console.ts';
import { ensureCatalogSeeded, handleAdminProductsList } from './catalog-promo.ts';
import { adminFulfillStoreOrder } from './store.ts';
import { formatCents, parseAmountToCents } from './catalog.ts';
import {
  actuals,
  audit,
  enrichOps,
  guard,
  hasOps,
  integer,
  invalid,
  loadSources,
  now,
  object,
  privateView,
  rows,
  stmt,
  text,
  uid,
  type Body,
  type Source,
} from './ai-data.ts';
import {
  brief,
  commit,
  operation,
  planProduct,
  product,
  propose,
  reprice,
  type Operation,
} from './ai-commerce.ts';
import { editSources, runSourcesMonitorCheck, stagePool } from './ai-ops.ts';
import {
  CARD_POOL_NUMERIC_ADJUST_ERROR,
  INVENTORY_MODES,
  MEMBERSHIP_MUST_BE_UNLIMITED_CODE,
  MEMBERSHIP_MUST_BE_UNLIMITED_MESSAGE,
  assertMembershipUnlimited,
  isInventoryMode,
  isMembershipProduct,
  normalizeInventoryMode,
  normalizeServiceQuota,
} from './inventory.ts';
import {
  adjustInventory,
  deleteCoupon,
  deleteProduct,
  getConfig,
  getHeartbeats,
  getTerms,
  listCoupons,
  parseConfigPatch,
  postHeartbeat,
  rollbackExtended,
  updateConfig,
  updateTerms,
  upsertCoupon,
} from './ai-manage.ts';
import { STORE_PRO_SKU_ID } from './catalog-promo.ts';
import { notifyAiWrite } from './ai-commerce.ts';

interface Services {
  refund: (body: Body) => Promise<Body>;
  stock: (body: Body, dryRun: boolean) => Promise<Body>;
}
export const SCOPED_TOKEN_SCOPES = ['patrol', 'proposer', 'executor'] as const;
export type ScopedTokenScope = (typeof SCOPED_TOKEN_SCOPES)[number];
export type TokenScope = 'admin' | ScopedTokenScope | 'legacy';
interface AuthInfo {
  actor: string;
  tokenScope: TokenScope;
}
function isScopedTokenScope(value: string): value is ScopedTokenScope {
  return (SCOPED_TOKEN_SCOPES as readonly string[]).includes(value);
}
function scopeForbidden(requiredScope: string, actualScope: TokenScope, message: string): never {
  throw new ApiError(403, 'AI_SCOPE_FORBIDDEN', message, undefined, { requiredScope, actualScope });
}
const tokenKey = 'ai_ops_token';
async function digest(value: string) {
  const buffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(buffer), (v) => v.toString(16).padStart(2, '0')).join('');
}
async function hasScopedTokenTable(db: D1Database): Promise<boolean> {
  return !!(await db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ai_scoped_tokens'")
    .first());
}
async function hasApprovalExecColumns(db: D1Database): Promise<boolean> {
  const cols = await rows<{ name: string }>(db, 'PRAGMA table_info(store_ai_approvals)');
  return cols.some((c) => c.name === 'executed_by') && cols.some((c) => c.name === 'executed_at');
}
async function tokenRecord(db: D1Database) {
  const value = await stmt(db, 'SELECT value_json FROM store_settings WHERE key=?', tokenKey).first<string>(
    'value_json',
  );
  return value ? object(JSON.parse(value)) : null;
}
async function authenticate(request: Request, env: Env, admin: boolean): Promise<AuthInfo> {
  const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1].trim();
  if (admin || (bearer && env.ADMIN_TOKEN && timingSafeEqual(bearer, env.ADMIN_TOKEN.trim()))) {
    await requireAdminWithRateLimit(request, env);
    return { actor: 'owner', tokenScope: 'admin' };
  }
  if (bearer && env.STORE_DB) {
    // 1) Check three independent scoped tokens (isolated from legacy AI_OPS_TOKEN revocation)
    if (await hasScopedTokenTable(env.STORE_DB)) {
      const scopedRows = await rows<{
        scope: string;
        salt: string;
        token_hash: string;
        enabled: number;
      }>(env.STORE_DB, 'SELECT scope, salt, token_hash, enabled FROM ai_scoped_tokens WHERE enabled=1');
      for (const rec of scopedRows) {
        if (!isScopedTokenScope(rec.scope) || Number(rec.enabled) !== 1) continue;
        const expected = await digest(`${rec.salt}:${bearer}`);
        if (timingSafeEqual(expected, String(rec.token_hash))) {
          const actor = request.headers.get('X-AI-Actor') ?? `ai:${rec.scope}`;
          if (!/^ai:[a-zA-Z0-9._-]{1,64}$/.test(actor)) invalid('X-AI-Actor 需为 ai:调用方');
          return { actor, tokenScope: rec.scope };
        }
      }
    }
    // 2) Fallback to legacy AI_OPS_TOKEN (only when not revoked in store_settings)
    const record = await tokenRecord(env.STORE_DB);
    const valid = record
      ? record.enabled === true &&
        timingSafeEqual(await digest(`${record.salt}:${bearer}`), String(record.hash))
      : !!env.AI_OPS_TOKEN?.trim() && timingSafeEqual(bearer, env.AI_OPS_TOKEN.trim());
    if (valid) {
      const actor = request.headers.get('X-AI-Actor') ?? 'ai:store-ops';
      if (!/^ai:[a-zA-Z0-9._-]{1,64}$/.test(actor)) invalid('X-AI-Actor 需为 ai:调用方');
      return { actor, tokenScope: 'legacy' };
    }
  }
  throw new ApiError(401, 'UNAUTHORIZED', '无效的运营令牌');
}
async function tokenStatus(env: Env) {
  const record = await tokenRecord(env.STORE_DB!);
  const initial = env.AI_OPS_TOKEN?.trim() ?? '';
  return record
    ? { source: 'settings', enabled: record.enabled, prefix: record.prefix, updatedAt: record.updatedAt }
    : {
        source: initial ? 'env' : 'none',
        enabled: !!initial,
        prefix: initial.length > 8 ? initial.slice(0, 5) : '',
        updatedAt: null,
      };
}
async function scopedTokenStatus(env: Env): Promise<Body> {
  const db = env.STORE_DB!;
  const legacy = await tokenStatus(env);
  const byScope = new Map<string, Body>();
  if (await hasScopedTokenTable(db)) {
    const entries = await rows<{
      scope: string;
      token_prefix: string;
      enabled: number;
      updated_at: string;
      revoked_at: string | null;
    }>(db, 'SELECT scope, token_prefix, enabled, updated_at, revoked_at FROM ai_scoped_tokens');
    for (const row of entries) {
      byScope.set(row.scope, {
        scope: row.scope,
        enabled: Number(row.enabled) === 1,
        prefix: row.token_prefix,
        updatedAt: row.updated_at,
        revokedAt: row.revoked_at ?? null,
      });
    }
  }
  const tokens: Record<string, Body> = {};
  for (const scope of SCOPED_TOKEN_SCOPES) {
    tokens[scope] = byScope.get(scope) ?? {
      scope,
      enabled: false,
      prefix: '',
      updatedAt: null,
      revokedAt: null,
    };
  }
  return { tokens, legacy };
}
async function changeScopedToken(op: Operation, scopeRaw: string, rotate: boolean): Promise<Body> {
  if (!isScopedTokenScope(scopeRaw)) invalid('scope 仅支持 patrol / proposer / executor');
  if (!(await hasScopedTokenTable(op.db))) {
    throw new ApiError(503, 'OPS_SCHEMA_NOT_READY', '请先执行 0013 迁移');
  }
  const scope: ScopedTokenScope = scopeRaw;
  const existing = await stmt(
    op.db,
    'SELECT scope, token_prefix, enabled, created_at, updated_at, revoked_at FROM ai_scoped_tokens WHERE scope=?',
    scope,
  ).first<{
    scope: string;
    token_prefix: string;
    enabled: number;
    created_at: string;
    updated_at: string;
    revoked_at: string | null;
  }>();
  const time = now();
  const previous = existing
    ? {
        scope,
        enabled: Number(existing.enabled) === 1,
        prefix: existing.token_prefix,
        updatedAt: existing.updated_at,
        revokedAt: existing.revoked_at ?? null,
      }
    : { scope, enabled: false, prefix: '', updatedAt: null, revokedAt: null };
  if (rotate) {
    const token = `scai_${scope}_${uid().replaceAll('-', '')}${uid().replaceAll('-', '')}`;
    const salt = uid();
    const tokenHash = await digest(`${salt}:${token}`);
    const prefix = token.slice(0, `scai_${scope}_`.length + 6);
    const status = { scope, enabled: true, prefix, updatedAt: time, revokedAt: null };
    op.statements.push(
      stmt(
        op.db,
        `INSERT INTO ai_scoped_tokens (scope, token_prefix, salt, token_hash, enabled, created_at, updated_at, revoked_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, NULL)
         ON CONFLICT(scope) DO UPDATE SET
           token_prefix=excluded.token_prefix,
           salt=excluded.salt,
           token_hash=excluded.token_hash,
           enabled=1,
           updated_at=excluded.updated_at,
           revoked_at=NULL`,
        scope,
        prefix,
        salt,
        tokenHash,
        time,
        time,
      ),
      audit(op.db, op, 'scoped_token_rotate', 'ai_scoped_tokens', scope, previous, status),
    );
    return { ...status, ...(op.dryRun ? {} : { token }) };
  }
  const prefix = existing?.token_prefix ?? '';
  const status = { scope, enabled: false, prefix, updatedAt: time, revokedAt: time };
  if (existing) {
    op.statements.push(
      stmt(
        op.db,
        'UPDATE ai_scoped_tokens SET enabled=0, revoked_at=?, updated_at=? WHERE scope=?',
        time,
        time,
        scope,
      ),
    );
  } else {
    op.statements.push(
      stmt(
        op.db,
        `INSERT INTO ai_scoped_tokens (scope, token_prefix, salt, token_hash, enabled, created_at, updated_at, revoked_at)
         VALUES (?, '', '', '', 0, ?, ?, ?)`,
        scope,
        time,
        time,
        time,
      ),
    );
  }
  op.statements.push(audit(op.db, op, 'scoped_token_revoke', 'ai_scoped_tokens', scope, previous, status));
  return status;
}
function sanitizeApprovalPayload(action: string, payload: Body): Body {
  if (action === 'stock_import' && Array.isArray(payload.codes)) {
    const { codes, ...rest } = payload;
    return { ...rest, codeCount: codes.length, codesRedacted: true };
  }
  return payload;
}
function sanitizeApprovalResult(action: string, result: Body): Body {
  if (action === 'stock_import' && Array.isArray(result.codes)) {
    const { codes, ...rest } = result;
    return { ...rest, codeCount: codes.length, codesRedacted: true };
  }
  return result;
}
async function changeToken(op: Operation, rotate: boolean) {
  const previous = await tokenStatus(op.env),
    updatedAt = now();
  const token = rotate ? `ops_${uid().replaceAll('-', '')}${uid().replaceAll('-', '')}` : '';
  const salt = uid();
  const status = { enabled: rotate, prefix: token.slice(0, 10), updatedAt };
  const record = rotate ? { ...status, salt, hash: await digest(`${salt}:${token}`) } : status;
  op.statements.push(
    stmt(
      op.db,
      `INSERT INTO store_settings(key,value_json,updated_at) VALUES (?,?,?)
    ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`,
      tokenKey,
      JSON.stringify(record),
      updatedAt,
    ),
    audit(op.db, op, rotate ? 'token_rotate' : 'token_revoke', 'settings', tokenKey, previous, status),
  );
  return { ...status, ...(rotate && !op.dryRun ? { token } : {}) };
}
async function history(op: Operation, search: URLSearchParams, approvals: boolean) {
  const filters: string[] = [],
    params: string[] = [];
  const scopedReader =
    op.tokenScope === 'patrol' || op.tokenScope === 'proposer' || op.tokenScope === 'executor';
  const mineOnly = search.get('mine') === '1';
  if (op.actor !== 'owner') {
    if (approvals && scopedReader) {
      if (mineOnly) {
        filters.push('actor=?');
        params.push(op.actor);
      }
    } else {
      filters.push('actor=?');
      params.push(op.actor);
    }
  }
  const status = search.get('status') || 'all';
  if (approvals && status !== 'all') {
    filters.push('status=?');
    params.push(status);
  }
  const tail = `${filters.length ? 'WHERE ' + filters.join(' AND ') : ''} ORDER BY rowid DESC LIMIT 100`;
  if (approvals) {
    const execCols = await hasApprovalExecColumns(op.db);
    const selectExec = execCols ? ',executed_by executedBy,executed_at executedAt' : '';
    const entries = await rows(
      op.db,
      `SELECT id,actor,action,target_id targetId,summary,reason,status,reviewed_by reviewedBy,
      reviewed_at reviewedAt,review_note reviewNote${selectExec},created_at createdAt,updated_at updatedAt,payload_json payload,result_json result
      FROM store_ai_approvals ${tail}`,
      ...params,
    );
    return {
      approvals: entries.map((e) => {
        const action = String(e.action ?? '');
        return {
          ...e,
          executedBy: execCols ? (e.executedBy ?? null) : null,
          executedAt: execCols ? (e.executedAt ?? null) : null,
          payload: sanitizeApprovalPayload(action, object(JSON.parse(String(e.payload)))),
          result: sanitizeApprovalResult(action, object(JSON.parse(String(e.result)))),
        };
      }),
    };
  }
  const entries = await rows(
    op.db,
    `SELECT id,actor,action,target_type targetType,target_id targetId,reason,
    before_json prior,after_json next,created_at createdAt FROM store_ai_audit_logs ${tail}`,
    ...params,
  );
  return {
    logs: entries.map(({ prior, next, ...e }) => ({
      ...e,
      before: JSON.parse(String(prior)),
      after: JSON.parse(String(next)),
    })),
  };
}
async function submitApproval(op: Operation, body: Body): Promise<Body> {
  const input = object(body.payload ?? body);
  const action = String(body.action ?? '');
  if (action === 'refund_order') {
    const orderId = text(body.targetId ?? input.orderId ?? input.orderNo, 64, true);
    if (!/^[\w-]+$/.test(orderId)) invalid('无效订单号');
    const raw = input.refundAmount ?? input.amount;
    const cents = input.amountCents ?? input.refundAmountCents;
    const refundAmount =
      cents !== undefined
        ? formatCents(integer(cents, 1))
        : raw === undefined
          ? undefined
          : formatCents(integer(parseAmountToCents(raw), 1));
    return propose(
      op,
      'refund_order',
      orderId,
      { orderNo: orderId, refundAmount },
      `退款 ${orderId}，${refundAmount ? refundAmount + ' 元' : '全部剩余可退金额'}`,
    );
  }
  if (action === 'change_checkout_mode') {
    const sku = text(body.targetId ?? input.skuId, 48, true),
      mode = text(input.checkoutMode, 16, true);
    if (!['manual', 'online', 'inquiry'].includes(mode)) invalid('无效的收款模式');
    const p = await product(op.db, sku);
    return propose(
      op,
      'change_checkout_mode',
      sku,
      { skuId: sku, checkoutMode: mode, expectedRevision: p.updated_at },
      `${sku} 收款 ${p.checkout_mode} → ${mode}`,
    );
  }
  if (action === 'change_inventory_mode') {
    const rawItems =
      input.items ??
      (body.targetId || input.skuId
        ? [
            {
              skuId: body.targetId ?? input.skuId,
              inventoryMode: input.inventoryMode ?? input.inventory_mode,
              ...(input.setQuota !== undefined ? { setQuota: input.setQuota } : {}),
              ...(input.delta !== undefined ? { delta: input.delta } : {}),
            },
          ]
        : []);
    if (!Array.isArray(rawItems) || !rawItems.length || rawItems.length > 100) {
      invalid('需要 1–100 项库存模式变更数据');
    }
    const items: Body[] = [];
    const changes: Body[] = [];
    const expectedRevisions: Body[] = [];
    const summaries: string[] = [];
    const seen = new Set<string>();
    for (const entry of rawItems) {
      const item = object(entry);
      const skuId = text(item.skuId ?? item.sku_id ?? body.targetId, 48, true);
      if (seen.has(skuId)) invalid('库存模式变更 SKU 重复');
      seen.add(skuId);
      const row = await product(op.db, skuId);
      const currentMode = normalizeInventoryMode(row.inventory_mode, row);
      const currentQuota = normalizeServiceQuota(row.service_quota);
      const rawMode = item.inventoryMode ?? item.inventory_mode;
      if (!isInventoryMode(rawMode)) invalid(`inventoryMode 仅支持 ${INVENTORY_MODES.join(' / ')}`);
      if (isMembershipProduct(row)) assertMembershipUnlimited(row, rawMode);
      if (rawMode === 'card_pool' && (item.setQuota !== undefined || item.delta !== undefined)) {
        throw new ApiError(400, 'CARD_POOL_REQUIRES_STOCK_IMPORT', CARD_POOL_NUMERIC_ADJUST_ERROR);
      }
      let nextQuota = currentQuota;
      if (item.setQuota !== undefined && item.setQuota !== null) {
        nextQuota = integer(item.setQuota, 0);
        if (nextQuota > 1_000_000_000) invalid('setQuota 超出允许范围');
      } else if (item.delta !== undefined && item.delta !== null) {
        const deltaValue =
          typeof item.delta === 'string' ? Number(String(item.delta).trim()) : Number(item.delta);
        if (!Number.isSafeInteger(deltaValue)) invalid('delta 需为整数或 +10 / -2 形式');
        nextQuota = currentQuota + deltaValue;
        if (nextQuota < 0) invalid('调整后 serviceQuota 不能小于 0');
        if (nextQuota > 1_000_000_000) invalid('调整后 serviceQuota 超出允许范围');
      }
      items.push({
        skuId,
        inventoryMode: rawMode,
        ...(nextQuota !== currentQuota ? { setQuota: nextQuota } : {}),
      });
      changes.push({
        skuId,
        before: { inventoryMode: currentMode, serviceQuota: currentQuota, updatedAt: row.updated_at },
        after: { inventoryMode: rawMode, serviceQuota: nextQuota },
      });
      expectedRevisions.push({ skuId, updatedAt: row.updated_at });
      summaries.push(`${skuId} 库存/发货模式 ${currentMode} → ${rawMode}`);
    }
    return propose(
      op,
      'change_inventory_mode',
      String(changes[0].skuId),
      { items, changes, expectedRevisions },
      summaries.join('；'),
    );
  }
  if (action === 'config_update') {
    const patch = parseConfigPatch(input);
    const keys = Object.keys(patch);
    if (!keys.length) invalid('未提供可更新配置字段');
    return propose(
      op,
      'config_update',
      'store',
      { configPatch: input },
      `更新商店配置（${keys.join('、')}）`,
    );
  }
  if (action === 'deep_price_drop' || action === 'bulk_reprice' || action === 'reprice')
    return reprice(op, { ...input, skuId: input.skuId ?? body.targetId }, undefined, true);
  if (action === 'product_upsert' || action === 'spu_add_sku') {
    const skuId = text(input.skuId ?? body.targetId, 48, true);
    const spuId =
      action === 'spu_add_sku'
        ? text(input.spuId ?? body.targetId, 64, true)
        : input.spuId !== undefined
          ? text(input.spuId, 64, true)
          : undefined;
    const old = await stmt(op.db, 'SELECT * FROM store_products WHERE sku_id=?', skuId).first<{
      updated_at?: string;
      fulfillment_kind?: string;
    }>();
    const rawMode = input.inventoryMode ?? input.inventory_mode;
    const isMember =
      skuId === STORE_PRO_SKU_ID ||
      String(old?.fulfillment_kind ?? input.fulfillmentKind ?? input.fulfillment_kind ?? '') ===
        'membership_annual';
    if (isMember && rawMode !== undefined && rawMode !== null) {
      assertMembershipUnlimited(
        { sku_id: skuId, fulfillment_kind: old?.fulfillment_kind ?? input.fulfillmentKind },
        rawMode,
      );
    }
    return propose(
      op,
      action,
      skuId,
      {
        product: { ...input, skuId, ...(spuId ? { spuId } : {}) },
        ...(spuId ? { spuId } : {}),
        expectedRevision: old?.updated_at ?? null,
      },
      action === 'spu_add_sku' ? `SPU ${spuId} 新增规格 ${skuId}` : `更新/新建商品 ${skuId}`,
    );
  }
  if (action === 'product_delete') {
    const skuId = text(input.skuId ?? input.sku_id ?? body.targetId, 48, true);
    if (skuId === STORE_PRO_SKU_ID) {
      throw new ApiError(
        409,
        'STORE_PRO_PROTECTED',
        '核心会员商品 store-pro 受保护，不允许删除；如需停售请仅下架',
      );
    }
    await product(op.db, skuId);
    return propose(op, 'product_delete', skuId, { skuId }, `安全删除/停售商品 ${skuId}`);
  }
  if (action === 'inventory_adjust') {
    const rawItems =
      input.items ??
      (body.targetId || input.skuId || input.sku_id
        ? [
            {
              skuId: input.skuId ?? input.sku_id ?? body.targetId,
              ...(input.inventoryMode !== undefined ? { inventoryMode: input.inventoryMode } : {}),
              ...(input.inventory_mode !== undefined ? { inventory_mode: input.inventory_mode } : {}),
              ...(input.setQuota !== undefined ? { setQuota: input.setQuota } : {}),
              ...(input.delta !== undefined ? { delta: input.delta } : {}),
            },
          ]
        : []);
    if (!Array.isArray(rawItems) || !rawItems.length || rawItems.length > 100) {
      invalid('需要 1–100 项库存调整数据');
    }
    const items: Body[] = [];
    const expectedRevisions: Body[] = [];
    for (const entry of rawItems) {
      const item = object(entry);
      const skuId = text(item.skuId ?? item.sku_id, 48, true);
      const row = await product(op.db, skuId);
      const currentMode = normalizeInventoryMode(row.inventory_mode, row);
      const rawMode = item.inventoryMode ?? item.inventory_mode;
      if (rawMode !== undefined && rawMode !== null && !isInventoryMode(rawMode)) {
        invalid(`inventoryMode 仅支持 ${INVENTORY_MODES.join(' / ')}`);
      }
      const nextMode = isInventoryMode(rawMode) ? rawMode : currentMode;
      const hasSetQuota = item.setQuota !== undefined && item.setQuota !== null;
      const hasDelta = item.delta !== undefined && item.delta !== null;
      if (isMembershipProduct(row)) {
        assertMembershipUnlimited(row, nextMode);
        if (hasSetQuota || hasDelta) {
          throw new ApiError(400, MEMBERSHIP_MUST_BE_UNLIMITED_CODE, MEMBERSHIP_MUST_BE_UNLIMITED_MESSAGE);
        }
      }
      if (nextMode === 'card_pool' && (hasSetQuota || hasDelta)) {
        throw new ApiError(400, 'CARD_POOL_REQUIRES_STOCK_IMPORT', CARD_POOL_NUMERIC_ADJUST_ERROR);
      }
      items.push({ ...item, skuId });
      expectedRevisions.push({ skuId, updatedAt: row.updated_at });
    }
    return propose(
      op,
      'inventory_adjust',
      String(items[0].skuId),
      { items, expectedRevisions },
      `调整 ${items.length} 个 SKU 库存/名额（${items.map((i) => i.skuId).join('、')}）`,
    );
  }
  if (action === 'coupon_upsert') {
    const code = text(input.code ?? body.targetId, 32, true).toUpperCase();
    return propose(op, 'coupon_upsert', code, { ...input, code }, `新增/更新优惠券 ${code}`);
  }
  if (action === 'coupon_delete') {
    const code = text(input.code ?? body.targetId, 32, true).toUpperCase();
    return propose(op, 'coupon_delete', code, { code }, `删除优惠券 ${code}`);
  }
  if (action === 'terms_update') {
    return propose(op, 'terms_update', 'terms', input, '更新商店服务条款 /terms/');
  }
  if (action === 'source_upsert') {
    const skuId = text(input.skuId ?? body.targetId, 48, true);
    return propose(op, 'source_upsert', skuId, { ...input, skuId }, `更新/新建货源（${skuId}）`);
  }
  if (action === 'sources_feed_quotes') {
    if (!Array.isArray(input.quotes) || !input.quotes.length) invalid('需要 quotes 数组');
    const targetId = text(String(body.targetId ?? 'quotes'), 64, true);
    return propose(
      op,
      'sources_feed_quotes',
      targetId,
      input,
      `录入 ${input.quotes.length} 条货源报价`,
    );
  }
  if (action === 'stock_import') {
    const skuId = text(input.skuId ?? body.targetId, 48, true);
    const codes = input.codes;
    if (!Array.isArray(codes) || !codes.length) invalid('需要非空 codes 数组');
    if (codes.some((c) => typeof c !== 'string' || !c.trim())) invalid('卡密格式无效');
    return propose(
      op,
      'stock_import',
      skuId,
      { skuId, codes },
      `导入卡密库存：${skuId} 共 ${codes.length} 条`,
    );
  }
  if (action === 'order_fulfill') {
    const orderId = text(input.orderId ?? body.targetId, 64, true);
    const fulfillAction = text(input.action, 24, true);
    if (!['start', 'complete', 'after_sale'].includes(fulfillAction)) invalid('仅允许履约和售后动作');
    return propose(
      op,
      'order_fulfill',
      orderId,
      { ...input, orderId, action: fulfillAction },
      `订单 ${orderId} 履约动作：${fulfillAction}`,
    );
  }
  if (action === 'order_record_actual_sourcing') {
    const orderId = text(input.orderId ?? body.targetId, 64, true);
    return propose(
      op,
      'order_record_actual_sourcing',
      orderId,
      { ...input, orderId },
      `登记订单 ${orderId} 实际采购成本`,
    );
  }
  return invalid('不支持该审批动作');
}
async function runApprovalAction(
  op: Operation,
  row: Body,
  payload: Body,
  ctx: WaitUntilLike | undefined,
  services: Services,
): Promise<Body> {
  const db = op.db;
  const action = String(row.action ?? '');
  const id = String(row.id ?? '');
  op.approvedExecution = true;
  op.requireReview = false;
  if (action === 'refund_order') {
    const result = await services.refund({
      ...payload,
      reason: row.reason,
      outRequestNo: `AI${id.replaceAll('-', '')}`,
    });
    op.statements.push(
      audit(
        db,
        op,
        'refund_order',
        'order',
        String(row.target_id),
        {},
        { approvalId: id, refundStatus: result.refundStatus },
      ),
    );
    return result;
  }
  if (action === 'config_update') {
    const patch = object(payload.configPatch ?? payload);
    const changes = Array.isArray(payload.changes) ? (payload.changes as Body[]) : [];
    const change = changes[0];
    if (change) {
      const proRow = await stmt(
        db,
        "SELECT price_cents, member_price_cents FROM store_products WHERE sku_id='store-pro'",
      ).first<{ price_cents?: number; member_price_cents?: number }>();
      const currentPrice = Number(proRow?.member_price_cents || proRow?.price_cents || 0);
      if (Number(change.before) !== currentPrice) {
        throw new ApiError(409, 'STALE_STATE', '提案中的会员价格已发生变化，请重新提交');
      }
    }
    return updateConfig(op, { ...patch, skipApproval: true });
  }
  if ((action === 'change_inventory_mode' || action === 'inventory_adjust') && !payload.product) {
    const items = Array.isArray(payload.items) ? (payload.items as Body[]) : [];
    if (!items.length) invalid('提案缺少库存变更项');
    const expected = Array.isArray(payload.expectedRevisions)
      ? (payload.expectedRevisions as Body[])
      : [];
    for (const rev of expected) {
      const skuId = String(rev.skuId ?? '');
      op.statements.push(
        guard(
          db,
          '(SELECT updated_at FROM store_products WHERE sku_id=?) IS ?',
          skuId,
          rev.updatedAt ?? null,
        ),
      );
    }
    return adjustInventory(op, { items });
  }
  if (
    payload.product ||
    action === 'change_checkout_mode' ||
    action === 'product_upsert' ||
    action === 'spu_add_sku'
  ) {
    if ('expectedRevision' in payload) {
      op.statements.push(
        guard(
          db,
          '(SELECT updated_at FROM store_products WHERE sku_id=?) IS ?',
          row.target_id,
          payload.expectedRevision,
        ),
      );
    }
    return planProduct(
      op,
      object(payload.product ?? payload),
      payload.spuId as string | undefined,
    );
  }
  if (action === 'product_delete') {
    return deleteProduct(op, payload.skuId ?? payload.sku_id ?? row.target_id);
  }
  if (action === 'deep_price_drop' || action === 'bulk_reprice' || action === 'reprice') {
    const result = await reprice(op, payload);
    if (
      Array.isArray(payload.changes) &&
      JSON.stringify(result.items) !== JSON.stringify(payload.changes)
    ) {
      throw new ApiError(409, 'STALE_STATE', '提案中的原价已发生变化，请重新提交');
    }
    return result;
  }
  if (action === 'coupon_upsert') return upsertCoupon(op, payload);
  if (action === 'coupon_delete') return deleteCoupon(op, payload);
  if (action === 'terms_update') return updateTerms(op, payload);
  if (action === 'source_upsert' || action === 'sources_feed_quotes') {
    await ensureCatalogSeeded(op.env);
    return editSources(op, ctx, payload);
  }
  if (action === 'stock_import') {
    const skuId = text(payload.skuId ?? row.target_id, 64, true);
    const rawResult = await services.stock(payload, op.dryRun);
    const safeResult = sanitizeApprovalResult('stock_import', rawResult);
    op.statements.push(audit(db, op, 'stock_import', 'sku', skuId, {}, safeResult));
    return safeResult;
  }
  if (action === 'order_fulfill') {
    const orderId = text(payload.orderId ?? row.target_id, 64, true);
    const fulfillAction = String(payload.action);
    const result = op.dryRun
      ? { orderId, action: fulfillAction }
      : await adminFulfillStoreOrder(op.env, { ...payload, orderId, requestId: payload.requestId ?? uid() }, ctx);
    op.statements.push(audit(db, op, 'fulfill', 'order', orderId, {}, { action: fulfillAction, approvalId: id }));
    return result;
  }
  if (action === 'order_record_actual_sourcing') {
    const orderId = text(payload.orderId ?? row.target_id, 64, true);
    return recordActual(op, orderId, payload);
  }
  return invalid('未知提案');
}
async function review(
  op: Operation,
  id: string,
  approve: boolean,
  body: Body,
  ctx: WaitUntilLike | undefined,
  services: Services,
): Promise<Body> {
  const db = op.db,
    time = now(),
    note = text(body.reviewNote ?? body.note ?? '', 300);
  const executionModeRaw = String(body.executionMode ?? body.mode ?? 'execute_now');
  if (approve && !['execute_now', 'defer_to_executor'].includes(executionModeRaw)) {
    invalid('executionMode 仅支持 execute_now / defer_to_executor');
  }
  const defer = approve && executionModeRaw === 'defer_to_executor';
  const row = await stmt(db, "SELECT * FROM store_ai_approvals WHERE id=? AND status='pending'", id).first();
  if (!row) throw new ApiError(409, 'NOT_PENDING', '提案不存在或已处理');
  const payload = object(JSON.parse(String(row.payload_json)));
  const status = !approve ? 'rejected' : defer ? 'approved' : 'executed';
  if (op.dryRun) {
    return {
      approvalId: id,
      status,
      ...(approve ? { executionMode: executionModeRaw } : {}),
      preview: sanitizeApprovalPayload(String(row.action), payload),
    };
  }
  const execCols = await hasApprovalExecColumns(db);
  const claim = stmt(
    db,
    `UPDATE store_ai_approvals SET status=?,reviewed_by='owner',reviewed_at=?,review_note=?,updated_at=?
    WHERE id=? AND status='pending'`,
    approve ? 'approved' : 'rejected',
    time,
    note,
    time,
    id,
  );
  if ((await claim.run()).meta?.changes !== 1) throw new ApiError(409, 'NOT_PENDING', '已处理');
  if (defer) {
    op.statements.push(
      audit(
        db,
        op,
        'approval_approve',
        'approval',
        id,
        { status: 'pending' },
        { status: 'approved', executionMode: 'defer_to_executor', reviewNote: note },
      ),
    );
    op.afterCommit = undefined;
    await commit(op, {});
    op.statements.length = 0;
    return { approvalId: id, status: 'approved', executionMode: 'defer_to_executor' };
  }
  try {
    let result: Body = {};
    if (approve) {
      result = await runApprovalAction(op, row, payload, ctx, services);
    }
    const execTime = now();
    if (approve && execCols) {
      op.statements.push(
        stmt(
          db,
          'UPDATE store_ai_approvals SET status=?,result_json=?,executed_by=?,executed_at=?,updated_at=? WHERE id=?',
          status,
          JSON.stringify(sanitizeApprovalResult(String(row.action), result)),
          'owner',
          execTime,
          execTime,
          id,
        ),
      );
    } else {
      op.statements.push(
        stmt(
          db,
          'UPDATE store_ai_approvals SET status=?,result_json=?,updated_at=? WHERE id=?',
          status,
          JSON.stringify(sanitizeApprovalResult(String(row.action), result)),
          execTime,
          id,
        ),
      );
    }
    op.statements.push(
      audit(
        db,
        op,
        approve ? 'approval_approve' : 'approval_reject',
        'approval',
        id,
        { status: 'pending' },
        { status, reviewNote: note, ...(approve ? { executionMode: 'execute_now' } : {}) },
      ),
    );
    // Finish local mutations and the final approval state atomically before responding.
    op.afterCommit = undefined;
    await commit(op, {});
    op.statements.length = 0;
    return { approvalId: id, status, result: sanitizeApprovalResult(String(row.action), result) };
  } catch (e) {
    const error = { code: e instanceof ApiError ? e.code : 'EXECUTION_FAILED' };
    await db.batch([
      stmt(
        db,
        "UPDATE store_ai_approvals SET status='failed',result_json=?,updated_at=? WHERE id=?",
        JSON.stringify(error),
        now(),
        id,
      ),
      audit(db, op, 'approval_failed', 'approval', id, {}, error),
    ]);
    throw e;
  }
}
async function executeApprovedApproval(
  op: Operation,
  id: string,
  body: Body,
  ctx: WaitUntilLike | undefined,
  services: Services,
): Promise<Body> {
  const db = op.db;
  const row = await stmt(db, 'SELECT * FROM store_ai_approvals WHERE id=?', id).first();
  if (!row) throw new ApiError(404, 'APPROVAL_NOT_FOUND', '审批提案不存在');
  const currentStatus = String(row.status ?? '');
  if (currentStatus === 'executed') {
    throw new ApiError(409, 'APPROVAL_ALREADY_EXECUTED', '该审批提案已执行，不能重复执行');
  }
  if (currentStatus !== 'approved') {
    throw new ApiError(409, 'APPROVAL_NOT_APPROVED', '该提案尚未通过老板审批，无法执行', undefined, {
      status: currentStatus,
    });
  }
  const execCols = await hasApprovalExecColumns(db);
  const time = now();
  const note = text(body.note ?? '', 300);
  const payload = object(JSON.parse(String(row.payload_json)));
  const action = String(row.action ?? '');
  if (op.dryRun) {
    return {
      approvalId: id,
      status: 'approved',
      action,
      preview: sanitizeApprovalPayload(action, payload),
    };
  }
  if (execCols) {
    const claim = await stmt(
      db,
      `UPDATE store_ai_approvals
       SET executed_by=?, executed_at=?, updated_at=?
       WHERE id=? AND status='approved' AND (executed_by IS NULL OR executed_by='')`,
      op.actor,
      time,
      time,
      id,
    ).run();
    if (claim.meta?.changes !== 1) {
      const latest = await stmt(db, 'SELECT status FROM store_ai_approvals WHERE id=?', id).first<{
        status?: string;
      }>();
      if (latest?.status === 'executed') {
        throw new ApiError(409, 'APPROVAL_ALREADY_EXECUTED', '该审批提案已执行，不能重复执行');
      }
      throw new ApiError(409, 'APPROVAL_IN_PROGRESS', '该审批提案正在执行或状态已变更');
    }
  }
  try {
    const rawResult = await runApprovalAction(op, row, payload, ctx, services);
    const safeResult = sanitizeApprovalResult(action, rawResult);
    const doneTime = now();
    if (execCols) {
      op.statements.push(
        stmt(
          db,
          "UPDATE store_ai_approvals SET status='executed', result_json=?, executed_by=?, executed_at=?, updated_at=? WHERE id=?",
          JSON.stringify(safeResult),
          op.actor,
          doneTime,
          doneTime,
          id,
        ),
      );
    } else {
      op.statements.push(
        stmt(
          db,
          "UPDATE store_ai_approvals SET status='executed', result_json=?, updated_at=? WHERE id=?",
          JSON.stringify(safeResult),
          doneTime,
          id,
        ),
      );
    }
    op.statements.push(
      audit(
        db,
        op,
        'approval_execute',
        'approval',
        id,
        { status: 'approved', action },
        {
          status: 'executed',
          action,
          executedBy: op.actor,
          executedAt: doneTime,
          ...(note ? { note } : {}),
        },
      ),
    );
    op.afterCommit = undefined;
    await commit(op, {});
    op.statements.length = 0;
    notifyAiWrite(
      { ...op, approvedExecution: false, requireReview: true },
      {
        action,
        target: String(row.target_id ?? id),
        summary: `执行已审批提案：${String(row.summary ?? action)}`,
        details: [
          `审批单号：${id}`,
          `执行者：${op.actor}`,
          ...(note ? [`执行备注：${note}`] : []),
        ],
      },
    );
    return {
      approvalId: id,
      status: 'executed',
      action,
      executedBy: op.actor,
      executedAt: doneTime,
      result: safeResult,
    };
  } catch (e) {
    const error = {
      code: e instanceof ApiError ? e.code : 'EXECUTION_FAILED',
      error: e instanceof ApiError ? e.message : '执行失败',
    };
    await db.batch([
      stmt(
        db,
        "UPDATE store_ai_approvals SET status='failed', result_json=?, updated_at=? WHERE id=?",
        JSON.stringify(error),
        now(),
        id,
      ),
      audit(db, op, 'approval_failed', 'approval', id, { status: 'approved', action }, error),
    ]);
    throw e;
  }
}

async function rollback(op: Operation, id: string): Promise<Body> {
  const db = op.db,
    row = await stmt(db, 'SELECT * FROM store_ai_audit_logs WHERE id=?', id).first();
  if (!row) throw new ApiError(404, 'LOG_NOT_FOUND', '未找到操作日志');
  const sku = String(row.target_id),
    before = object(JSON.parse(String(row.before_json))),
    after = object(JSON.parse(String(row.after_json)));
  const conflict = () => {
    throw new ApiError(409, 'STALE_STATE', '已有后续变更，不能覆盖');
  };
  if (await stmt(db, "SELECT 1 FROM store_ai_audit_logs WHERE action='rollback' AND target_id=?", id).first())
    conflict();
  const extended = await rollbackExtended(op, row, before, after);
  if (extended) {
    op.statements.push(audit(db, op, 'rollback', 'audit', id, after, before));
    return {
      rolledBack: id,
      skuId: extended.skuId,
      restored: extended.restored,
      ...(extended.extra ?? {}),
    };
  }
  const current = await product(db, sku);
  op.statements.push(
    guard(
      db,
      'EXISTS(SELECT 1 FROM store_products WHERE sku_id=? AND updated_at=?)',
      sku,
      current.updated_at,
    ),
  );
  if (row.action === 'auto_offline' || row.action === 'reprice') {
    if (current.updated_at !== after.updatedAt) conflict();
    if (!before.override)
      op.statements.push(
        stmt(db, 'DELETE FROM store_product_overrides WHERE sku_id=? AND updated_at=?', sku, after.updatedAt),
      );
  }
  if (row.action === 'auto_offline' || row.action === 'source_switch') {
    const pool = await loadSources(db, sku);
    const versions = (list: Source[]) =>
      list
        .map((s) => `${s.id}/${s.updatedAt}`)
        .sort()
        .join('|');
    if (versions(pool) !== versions(after.sources as Source[]) || !!current.active !== after.active)
      conflict();
    await stagePool(op, sku, pool, before.sources as Source[]);
    if (row.action === 'auto_offline')
      op.statements.push(
        stmt(
          db,
          'UPDATE store_products SET active=?,updated_at=? WHERE sku_id=?',
          Number(before.active),
          now(),
          sku,
        ),
      );
  } else if (row.action === 'reprice') {
    if (current.price_cents !== after.priceCents || current.member_price_cents !== after.memberPriceCents)
      conflict();
    op.statements.push(
      stmt(
        db,
        'UPDATE store_products SET price_cents=?,member_price_cents=?,updated_at=? WHERE sku_id=?',
        before.priceCents,
        before.memberPriceCents,
        now(),
        sku,
      ),
    );
  } else if (row.action === 'product_upsert') {
    if (current.updated_at !== after.updatedAt) conflict();
    // Only snapshots produced from SELECT * on fixed tables supply column names.
    const restore = (table: string, data: unknown) => {
      if (!data) return;
      const record = object(data),
        fields = Object.keys(record);
      if (!fields.every((k) => /^[a-z_]+$/.test(k))) invalid('无效快照');
      op.statements.push(
        stmt(
          db,
          `INSERT OR REPLACE INTO ${table} (${fields.join(',')}) VALUES (${fields.map(() => '?')})`,
          ...Object.values(record),
        ),
      );
    };
    if (!before.product) {
      op.statements.push(
        guard(
          db,
          'NOT EXISTS(SELECT 1 FROM store_orders WHERE sku_id=?) AND NOT EXISTS(SELECT 1 FROM store_sku_sources WHERE sku_id=?)',
          sku,
          sku,
        ),
        stmt(db, 'DELETE FROM store_products WHERE sku_id=?', sku),
      );
    } else restore('store_products', before.product);
    for (const table of ['store_product_overrides', 'store_sku_spu_map'])
      op.statements.push(stmt(db, `DELETE FROM ${table} WHERE sku_id=?`, sku));
    restore('store_product_overrides', before.override);
    restore('store_sku_spu_map', before.map);
    if ('content' in before) {
      op.statements.push(stmt(db, 'DELETE FROM store_product_content WHERE sku_id=?', sku));
      restore('store_product_content', before.content);
    }
    if (!before.anchor && before.group !== sku)
      op.statements.push(
        stmt(
          db,
          'DELETE FROM store_sku_spu_map WHERE sku_id=? AND updated_at=?',
          before.group,
          after.updatedAt,
        ),
      );
    for (const item of before.defaults as Body[]) if (item.sku_id !== sku) restore('store_sku_spu_map', item);
    if ('sourcing' in before) {
      op.statements.push(
        guard(db, '(SELECT updated_at FROM store_sku_sourcing WHERE sku_id=?) IS ?', sku, after.updatedAt),
        stmt(db, 'DELETE FROM store_sku_sourcing WHERE sku_id=?', sku),
      );
      restore('store_sku_sourcing', before.sourcing);
      if (before.sourcing) {
        const s = object(before.sourcing);
        op.statements.push(
          stmt(
            db,
            'UPDATE store_sku_sources SET name=?,url=?,cost_cents=?,note=?,updated_at=? WHERE sku_id=? AND is_primary=1',
            s.upstream_name || '默认货源',
            s.upstream_url,
            s.cost_cents,
            s.sourcing_note,
            s.updated_at,
            sku,
          ),
        );
      }
    }
  } else invalid('此操作不支持回滚');
  op.statements.push(audit(db, op, 'rollback', 'audit', id, after, before));
  return { rolledBack: id, skuId: sku, restored: before };
}
async function recordActual(op: Operation, id: string, body: Body) {
  const order = await stmt(op.db, 'SELECT sku_id FROM store_orders WHERE order_id=?', id).first();
  if (!order) throw new ApiError(404, 'ORDER_NOT_FOUND', '订单不存在');
  const sourceId = text(body.sourceId ?? '', 100);
  const source = sourceId && (await loadSources(op.db, String(order.sku_id))).find((s) => s.id === sourceId);
  if (sourceId && !source) invalid('货源与订单商品不匹配');
  const sourceName = text(body.sourceName ?? (source && source.name), 64, true);
  const cost = integer(
    body.actualCostCents ?? body.costCents ?? parseAmountToCents(body.actualCostYuan ?? body.costYuan),
  );
  const actualSourcing = {
    orderId: id,
    sourceId,
    sourceName,
    actualCostCents: cost,
    note: text(body.note ?? '', 300),
    updatedAt: now(),
  };
  op.statements.push(
    stmt(
      op.db,
      `INSERT OR REPLACE INTO store_order_sourcing_actual
    (order_id,source_id,source_name,actual_cost_cents,note,updated_at) VALUES (?,?,?,?,?,?)`,
      id,
      sourceId,
      sourceName,
      cost,
      actualSourcing.note,
      actualSourcing.updatedAt,
    ),
    audit(
      op.db,
      op,
      'sourcing_actual',
      'order',
      id,
      (await actuals(op.db, [id])).get(id) ?? {},
      actualSourcing,
    ),
  );
  op.afterCommit = async () => ({ actualSourcing: (await actuals(op.db, [id])).get(id) });
  return { actualSourcing };
}
async function write(
  op: Operation,
  path: string,
  body: Body,
  ctx: WaitUntilLike | undefined,
  services: Services,
): Promise<Body> {
  const { db, env } = op;
  if (path === '/token/rotate' || path === '/token/revoke') return changeToken(op, path.endsWith('rotate'));
  const scopedMatch = /^\/scoped-tokens\/([a-z]+)\/(rotate|revoke)$/.exec(path);
  if (scopedMatch) return changeScopedToken(op, scopedMatch[1], scopedMatch[2] === 'rotate');
  const reviewMatch = /^\/approvals\/([\w-]+)\/(approve|reject)$/.exec(path);
  if (reviewMatch) return review(op, reviewMatch[1], reviewMatch[2] === 'approve', body, ctx, services);
  const execMatch = /^\/approvals\/([\w-]+)\/execute$/.exec(path);
  if (execMatch) return executeApprovedApproval(op, execMatch[1], body, ctx, services);
  const undo = /^\/audit-logs\/([\w-]+)\/rollback$/.exec(path);
  if (undo) return rollback(op, undo[1]);
  if (path === '/approvals') return submitApproval(op, body);
  if (path === '/orders/refund') return submitApproval(op, { ...body, action: 'refund_order' });
  if (path === '/checkout-mode') return submitApproval(op, { ...body, action: 'change_checkout_mode' });
  if (path === '/orders') return enrichOps(env, await handleConsoleOrders(env, { ...body, source: 'store' }));
  if (path === '/orders/detail') {
    const data = await handleConsoleOrderDetail(env, body);
    if (data.source !== 'store') throw new ApiError(404, 'ORDER_NOT_FOUND', '商店订单不存在');
    return enrichOps(env, data);
  }
  if (path === '/orders/fulfill') {
    if (!['start', 'complete', 'after_sale'].includes(String(body.action))) invalid('仅允许履约和售后动作');
    const orderId = text(body.orderId, 64, true);
    const result = op.dryRun
      ? { orderId, action: body.action }
      : await adminFulfillStoreOrder(env, { ...body, requestId: body.requestId ?? uid() }, ctx);
    op.statements.push(audit(db, op, 'fulfill', 'order', orderId, {}, { action: body.action }));
    return result;
  }
  if (path === '/stock/import') {
    const result = await services.stock(body, op.dryRun);
    op.statements.push(audit(db, op, 'stock_import', 'sku', text(body.skuId, 64, true), {}, result));
    return result;
  }
  const actual = /^\/orders\/([\w-]+)\/sourcing-actual$/.exec(path);
  if (actual) return recordActual(op, actual[1], body);
  if (path === '/inventory/adjust') return adjustInventory(op, body);
  if (path === '/coupons/upsert') return upsertCoupon(op, body);
  if (path === '/coupons/delete') return deleteCoupon(op, body);
  if (path.startsWith('DELETE /coupons/'))
    return deleteCoupon(op, { code: decodeURIComponent(path.slice(15)) });
  if (path === '/config') return updateConfig(op, body);
  if (path === '/terms') return updateTerms(op, body);
  if (path === '/products/delete') return deleteProduct(op, body.skuId ?? body.sku_id);
  if (path.startsWith('DELETE /products/'))
    return deleteProduct(op, decodeURIComponent(path.slice(16)));
  if (path === '/heartbeat') return postHeartbeat(op, body, ctx);
  if (path === '/products/upsert') return planProduct(op, body);
  const add = /^\/spus\/([\w.-]+)\/skus$/.exec(path);
  if (add) return planProduct(op, body, add[1]);
  if (path === '/reprice') return reprice(op, body);
  if (path === '/sources/check') return runSourcesMonitorCheck(env, body, ctx, op);
  if (path === '/sources/feed-quotes' && !Array.isArray(body.quotes)) invalid('需要 quotes 数组');
  if (path === '/sources/upsert' || path === '/sources/feed-quotes') return editSources(op, ctx, body);
  if (path.startsWith('DELETE /sources/'))
    return editSources(op, ctx, body, decodeURIComponent(path.slice(16)));
  throw new ApiError(404, 'NOT_FOUND', '接口不存在');
}

export async function aiApi(
  request: Request,
  env: Env,
  pathname: string,
  ctx: WaitUntilLike | undefined,
  services: Services,
) {
  const admin = pathname.startsWith('/api/admin/ai/'),
    path = pathname.slice(admin ? 13 : 7);
  const { actor, tokenScope } = await authenticate(request, env, admin);
  if (!(await hasOps(env))) throw new ApiError(503, 'OPS_SCHEMA_NOT_READY', '请先执行 0009 迁移');
  const db = env.STORE_DB!,
    search = new URL(request.url).searchParams;
  const reply = (data: Body, status = 200) =>
    Response.json(privateView({ ok: true, ...data }), {
      status,
      headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
    });
  if (request.method === 'GET') {
    if (admin && path === '/token/status') return reply(await tokenStatus(env));
    if (admin && path === '/scoped-tokens') return reply(await scopedTokenStatus(env));
    if (path === '/approvals' || path === '/audit-logs') {
      const histOp = operation(env, actor, {});
      histOp.tokenScope = tokenScope;
      return reply(await history(histOp, search, path === '/approvals'));
    }
    if (!admin && path === '/brief') return reply(await brief(env));
    if (!admin && path === '/coupons') return reply(await listCoupons(env));
    if (!admin && path === '/config') return reply(await getConfig(env));
    if (!admin && path === '/terms') return reply(await getTerms(env));
    if (!admin && (path === '/heartbeat' || path === '/heartbeats'))
      return reply(await getHeartbeats(env, search.get('actor') ?? undefined));
    if (admin && path === '/heartbeats')
      return reply(await getHeartbeats(env, search.get('actor') ?? undefined));
    if (!admin && path === '/sources')
      return reply({ sources: await loadSources(db, search.get('skuId') ?? '') });
    if (!admin && path === '/products')
      return reply(await enrichOps(env, await handleAdminProductsList(env, {})));
    throw new ApiError(404, 'NOT_FOUND', '接口不存在');
  }
  const deleting =
    request.method === 'DELETE' && /^\/(?:sources\/[\w%:-]+|products\/[\w%.-]+|coupons\/[\w%.-]+)$/.test(path);
  if (request.method !== 'POST' && !deleting) throw new ApiError(405, 'METHOD_NOT_ALLOWED', '请求方法不允许');
  const isExecuteRoute = !admin && request.method === 'POST' && /^\/approvals\/[\w-]+\/execute$/.test(path);
  const ownerOnly =
    /^\/(?:token\/|scoped-tokens\/|approvals\/|audit-logs\/)/.test(path) && !isExecuteRoute;
  if (ownerOnly !== admin) throw new ApiError(403, 'FORBIDDEN', '请使用管理员接口');
  const raw = await request.text();
  if (raw.length > 1024 * 1024) throw new ApiError(413, 'TOO_LARGE', '请求过大');
  let body: Body;
  try {
    body = object(JSON.parse(raw.trim() || '{}'));
  } catch {
    return invalid('无效 JSON 对象');
  }
  // Enforce scoped token permission matrix strictly before any side effects or idempotency reservations
  const routeKey = deleting ? `DELETE ${path}` : path;
  const isReadOnlyPost = routeKey === '/orders' || routeKey === '/orders/detail';
  const isHeartbeatPost = routeKey === '/heartbeat';
  const isProposalPost =
    routeKey === '/approvals' || routeKey === '/orders/refund' || routeKey === '/checkout-mode';
  const isSourcesCheck = routeKey === '/sources/check';
  let forcePatrolReadOnly = false;
  if (!admin) {
    if (isExecuteRoute) {
      if (tokenScope !== 'executor' && tokenScope !== 'admin') {
        scopeForbidden(
          'executor',
          tokenScope,
          '仅执行员令牌（executor）或管理员可调用 POST /api/ai/approvals/:id/execute',
        );
      }
    } else if (tokenScope === 'patrol') {
      if (isSourcesCheck) {
        if (body.dryRun === false) {
          scopeForbidden(
            'legacy',
            tokenScope,
            '巡检令牌（patrol）仅允许只读巡检，不能触发自动切源或下架写库',
          );
        }
        forcePatrolReadOnly = true;
      } else if (!isReadOnlyPost && !isHeartbeatPost) {
        scopeForbidden(
          'proposer',
          tokenScope,
          '巡检令牌（patrol）仅允许只读查询与心跳上报，禁止任何写操作或提交提案',
        );
      }
    } else if (tokenScope === 'proposer') {
      if (!isReadOnlyPost && !isHeartbeatPost && !isProposalPost) {
        if (body.dryRun !== true) {
          scopeForbidden(
            'executor',
            tokenScope,
            '当前令牌仅允许提交提案，请通过 POST /api/ai/approvals 或 store_approval_create 提交待老板审批提案',
          );
        }
      }
    } else if (tokenScope === 'executor') {
      if (!isReadOnlyPost && !isHeartbeatPost) {
        scopeForbidden(
          'proposer',
          tokenScope,
          '执行员令牌（executor）仅允许只读查询、心跳上报与执行已审批提案（POST /api/ai/approvals/:id/execute）',
        );
      }
    }
  }
  const op = operation(env, actor, forcePatrolReadOnly ? { ...body, dryRun: true } : body);
  op.ctx = ctx;
  op.tokenScope = tokenScope;
  // MCP opts into the same safeguards even when configured with a fallback owner token.
  op.requireReview = !admin && request.headers.get('X-Store-Require-Review') === '1';
  const key = body.idempotencyKey === undefined ? null : text(body.idempotencyKey, 128, true);
  // Reserve before any non-D1 effects. Never persist tokens, imported codes or full order responses.
  const reservation = uid(),
    signature = await digest(`${request.method}:${pathname}:${raw}`);
  if (key && !op.dryRun) {
    const claim = await stmt(
      db,
      `INSERT OR IGNORE INTO store_ai_audit_logs
      (id,actor,action,target_type,target_id,idempotency_key,before_json,created_at) VALUES (?,?,'request','route',?,?,?,?)`,
      reservation,
      actor,
      pathname,
      key,
      JSON.stringify({ signature }),
      now(),
    ).run();
    if (!claim.meta?.changes) {
      const previous = await stmt(
        db,
        'SELECT * FROM store_ai_audit_logs WHERE idempotency_key=?',
        key,
      ).first();
      if (previous?.actor !== actor || JSON.parse(String(previous.before_json)).signature !== signature)
        throw new ApiError(409, 'KEY_CONFLICT', '幂等键已用于不同请求');
      const receipt = JSON.parse(String(previous.after_json));
      if (!receipt.httpStatus) throw new ApiError(409, 'IN_PROGRESS', '请求正在处理或需核实结果');
      return reply({ ...receipt, idempotent: true }, receipt.httpStatus);
    }
  }
  try {
    if (!op.dryRun && !admin && (path.startsWith('/sources') || path === '/reprice'))
      await ensureCatalogSeeded(env);
    const result = await write(op, routeKey, forcePatrolReadOnly ? { ...body, dryRun: true } : body, ctx, services);
    if (forcePatrolReadOnly) {
      result.readOnly = true;
      result.dryRun = true;
    }
    const httpStatus = op.accepted && !op.dryRun ? 202 : 200;
    if (key && !op.dryRun)
      op.statements.push(
        stmt(
          db,
          'UPDATE store_ai_audit_logs SET after_json=? WHERE id=?',
          JSON.stringify({
            httpStatus,
            approvalId: result.approvalId,
            status: result.status,
            sourceId: (result.source as Source)?.id,
          }),
          reservation,
        ),
      );
    return reply(await commit(op, result), httpStatus);
  } catch (e) {
    if (key && !op.dryRun && e instanceof ApiError && e.status < 500)
      await stmt(db, 'DELETE FROM store_ai_audit_logs WHERE id=?', reservation).run();
    throw e;
  }
}
