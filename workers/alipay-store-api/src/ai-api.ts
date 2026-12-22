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
  postHeartbeat,
  rollbackExtended,
  updateConfig,
  updateTerms,
  upsertCoupon,
} from './ai-manage.ts';

interface Services {
  refund: (body: Body) => Promise<Body>;
  stock: (body: Body, dryRun: boolean) => Promise<Body>;
}
const tokenKey = 'ai_ops_token';
async function digest(value: string) {
  const buffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(buffer), (v) => v.toString(16).padStart(2, '0')).join('');
}
async function tokenRecord(db: D1Database) {
  const value = await stmt(db, 'SELECT value_json FROM store_settings WHERE key=?', tokenKey).first<string>(
    'value_json',
  );
  return value ? object(JSON.parse(value)) : null;
}
async function authenticate(request: Request, env: Env, admin: boolean) {
  const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1].trim();
  if (admin || (bearer && env.ADMIN_TOKEN && timingSafeEqual(bearer, env.ADMIN_TOKEN.trim()))) {
    await requireAdminWithRateLimit(request, env);
    return 'owner';
  }
  if (bearer && env.STORE_DB) {
    const record = await tokenRecord(env.STORE_DB);
    const valid = record
      ? record.enabled === true &&
        timingSafeEqual(await digest(`${record.salt}:${bearer}`), String(record.hash))
      : !!env.AI_OPS_TOKEN?.trim() && timingSafeEqual(bearer, env.AI_OPS_TOKEN.trim());
    if (valid) {
      const actor = request.headers.get('X-AI-Actor') ?? 'ai:store-ops';
      if (!/^ai:[a-zA-Z0-9._-]{1,64}$/.test(actor)) invalid('X-AI-Actor 需为 ai:调用方');
      return actor;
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
  if (op.actor !== 'owner') {
    filters.push('actor=?');
    params.push(op.actor);
  }
  const status = search.get('status') || 'all';
  if (approvals && status !== 'all') {
    filters.push('status=?');
    params.push(status);
  }
  const tail = `${filters.length ? 'WHERE ' + filters.join(' AND ') : ''} ORDER BY rowid DESC LIMIT 100`;
  if (approvals) {
    const entries = await rows(
      op.db,
      `SELECT id,actor,action,target_id targetId,summary,reason,status,reviewed_by reviewedBy,
      reviewed_at reviewedAt,review_note reviewNote,created_at createdAt,updated_at updatedAt,payload_json payload,result_json result
      FROM store_ai_approvals ${tail}`,
      ...params,
    );
    return {
      approvals: entries.map((e) => ({
        ...e,
        payload: JSON.parse(String(e.payload)),
        result: JSON.parse(String(e.result)),
      })),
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
  if (body.action === 'refund_order') {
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
  if (body.action === 'change_checkout_mode') {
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
  if (body.action === 'change_inventory_mode') {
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
  if (body.action === 'config_update') return updateConfig(op, input);
  if (body.action === 'deep_price_drop' || body.action === 'bulk_reprice')
    return reprice(op, { ...input, skuId: input.skuId ?? body.targetId }, undefined, true);
  return invalid('不支持该审批动作');
}
async function review(
  op: Operation,
  id: string,
  approve: boolean,
  body: Body,
  services: Services,
): Promise<Body> {
  const db = op.db,
    time = now(),
    note = text(body.reviewNote ?? body.note ?? '', 300);
  const row = await stmt(db, "SELECT * FROM store_ai_approvals WHERE id=? AND status='pending'", id).first();
  if (!row) throw new ApiError(409, 'NOT_PENDING', '提案不存在或已处理');
  const payload = object(JSON.parse(String(row.payload_json)));
  const status = approve ? 'executed' : 'rejected';
  if (op.dryRun) return { approvalId: id, status, preview: payload };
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
  try {
    let result: Body = {};
    if (approve) {
      if (row.action === 'refund_order') {
        result = await services.refund({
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
      } else if (row.action === 'config_update') {
        const patch = object(payload.configPatch);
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
        result = await updateConfig(op, { ...patch, skipApproval: true });
      } else if (row.action === 'change_inventory_mode' && !payload.product) {
        const items = Array.isArray(payload.items) ? (payload.items as Body[]) : [];
        if (!items.length) invalid('提案缺少库存模式变更项');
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
        result = await adjustInventory(op, { items });
      } else if (payload.product || row.action === 'change_checkout_mode') {
        op.statements.push(
          guard(
            db,
            '(SELECT updated_at FROM store_products WHERE sku_id=?) IS ?',
            row.target_id,
            payload.expectedRevision,
          ),
        );
        result = await planProduct(
          op,
          object(payload.product ?? payload),
          payload.spuId as string | undefined,
        );
      } else if (row.action === 'deep_price_drop' || row.action === 'bulk_reprice') {
        result = await reprice(op, payload);
        if (JSON.stringify(result.items) !== JSON.stringify(payload.changes)) {
          throw new ApiError(409, 'STALE_STATE', '提案中的原价已发生变化，请重新提交');
        }
      } else invalid('未知提案');
    }
    op.statements.push(
      stmt(
        db,
        'UPDATE store_ai_approvals SET status=?,result_json=?,updated_at=? WHERE id=?',
        status,
        JSON.stringify(result),
        now(),
        id,
      ),
      audit(
        db,
        op,
        approve ? 'approval_approve' : 'approval_reject',
        'approval',
        id,
        { status: 'pending' },
        { status, reviewNote: note },
      ),
    );
    // Finish local mutations and the final approval state atomically before responding.
    op.afterCommit = undefined;
    await commit(op, {});
    op.statements.length = 0;
    return { approvalId: id, status, result };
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
  const reviewMatch = /^\/approvals\/([\w-]+)\/(approve|reject)$/.exec(path);
  if (reviewMatch) return review(op, reviewMatch[1], reviewMatch[2] === 'approve', body, services);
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
  const actor = await authenticate(request, env, admin);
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
    if (path === '/approvals' || path === '/audit-logs')
      return reply(await history(operation(env, actor, {}), search, path === '/approvals'));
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
  const ownerOnly = /^\/(?:token\/|approvals\/|audit-logs\/)/.test(path);
  if (ownerOnly !== admin) throw new ApiError(403, 'FORBIDDEN', '请使用管理员接口');
  const raw = await request.text();
  if (raw.length > 1024 * 1024) throw new ApiError(413, 'TOO_LARGE', '请求过大');
  let body: Body;
  try {
    body = object(JSON.parse(raw.trim() || '{}'));
  } catch {
    return invalid('无效 JSON 对象');
  }
  const op = operation(env, actor, body);
  op.ctx = ctx;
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
    const result = await write(op, deleting ? `DELETE ${path}` : path, body, ctx, services);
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
