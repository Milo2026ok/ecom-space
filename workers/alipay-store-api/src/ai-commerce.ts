import type { D1Database, D1PreparedStatement, Env } from './types.ts';
import { ApiError } from './errors.ts';
import { parseAmountToCents } from './catalog.ts';
import {
  ensureCatalogSeeded,
  handleAdminProductsUpsert,
  handleAdminSpuCreateSku,
  loadSingleAdminProduct,
  type StoreProductRow,
} from './catalog-promo.ts';
import { computeProductMargin, parseSourcingPatch } from './sourcing.ts';
import {
  assertMembershipUnlimited,
  computeInventoryView,
  isInventorySchemaReady,
  isMembershipProduct,
  normalizeInventoryMode,
  normalizeServiceQuota,
} from './inventory.ts';
import {
  scheduleAiApprovalPendingNotify,
  scheduleAiWriteReceiptNotify,
  type WaitUntilLike,
} from './feishu-notify.ts';
import { heartbeatSummary } from './heartbeat.ts';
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
  type Actor,
  type Body,
} from './ai-data.ts';

export interface Operation extends Actor {
  env: Env;
  db: D1Database;
  statements: D1PreparedStatement[];
  notify: Array<() => void>;
  requireReview?: boolean;
  approvedExecution?: boolean;
  tokenScope?: 'admin' | 'patrol' | 'proposer' | 'executor' | 'legacy';
  accepted?: boolean;
  afterCommit?: () => Promise<Body>;
  ctx?: WaitUntilLike;
}

export function isAiRestricted(op: Operation): boolean {
  if (op.approvedExecution) return false;
  return op.actor !== 'owner' || !!op.requireReview;
}

export function shouldNotifyAiWrite(op: Operation): boolean {
  return !op.dryRun && isAiRestricted(op);
}

export interface AiWriteNotifyInput {
  action: string;
  targetIds?: string[];
  target?: string;
  summary: string;
  details: string[];
}

export function notifyAiWrite(op: Operation, input: AiWriteNotifyInput): void {
  if (!shouldNotifyAiWrite(op)) return;
  const payload = {
    actor: op.actor,
    action: input.action,
    targetIds: input.targetIds,
    target: input.target,
    summary: input.summary,
    details: input.details,
    ...(op.reason ? { reason: op.reason } : {}),
  };
  op.notify.push(() => scheduleAiWriteReceiptNotify(op.env, op.ctx, payload));
}
export function operation(env: Env, actor: string, body: Body): Operation {
  if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') invalid('dryRun 仅支持布尔值');
  return {
    env,
    db: env.STORE_DB!,
    actor,
    dryRun: body.dryRun === true,
    reason: text(body.reason ?? '', 300),
    statements: [],
    notify: [],
  };
}
export async function commit(op: Operation, result: Body) {
  if (op.dryRun) return { ...result, dryRun: true };
  try {
    if (op.statements.length) await op.db.batch(op.statements);
  } catch (error) {
    if (/NOT NULL constraint failed: store_ai_audit_logs.actor/.test(String(error))) {
      throw new ApiError(409, 'STALE_STATE', '数据已变化，请重新读取');
    }
    throw error;
  }
  for (const send of op.notify) send();
  return op.afterCommit ? { ...result, ...(await op.afterCommit()) } : result;
}
export async function product(db: D1Database, skuId: string) {
  const row = await stmt(db, 'SELECT * FROM store_products WHERE sku_id=?', skuId).first<StoreProductRow>();
  if (!row) throw new ApiError(404, 'SKU_NOT_FOUND', '商品不存在');
  return row;
}
export function propose(op: Operation, action: string, targetId: string, payload: Body, summary: string) {
  const id = uid(),
    time = now();
  op.accepted = true;
  op.statements.push(
    stmt(
      op.db,
      `INSERT INTO store_ai_approvals
    (id,actor,action,target_id,payload_json,summary,reason,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
      id,
      op.actor,
      action,
      targetId,
      JSON.stringify(payload),
      summary,
      op.reason,
      time,
      time,
    ),
    audit(op.db, op, 'approval_submit', 'approval', id, {}, { action, targetId, summary }),
  );
  if (!op.dryRun) {
    const targetIds: string[] = [];
    if (Array.isArray(payload.items)) {
      for (const entry of payload.items) {
        if (entry && typeof entry === 'object' && typeof (entry as Body).skuId === 'string') {
          targetIds.push((entry as Body).skuId as string);
        }
      }
    }
    if (!targetIds.length && targetId) targetIds.push(targetId);
    const notifyInput = {
      approvalId: id,
      actor: op.actor,
      action,
      targetIds,
      summary,
      ...(op.reason ? { reason: op.reason } : {}),
    };
    op.notify.push(() => scheduleAiApprovalPendingNotify(op.env, op.ctx, notifyInput));
  }
  return {
    approvalRequired: true,
    action,
    summary,
    ...(op.dryRun ? {} : { approvalId: id, status: 'pending' }),
  };
}
interface Price {
  priceCents: number;
  memberPriceCents: number;
}
const prices = (p: StoreProductRow): Price => ({
  priceCents: p.price_cents,
  memberPriceCents: p.member_price_cents,
});
function deep(before: Price, after: Price) {
  return (
    after.priceCents < before.priceCents * 0.75 ||
    (after.memberPriceCents || after.priceCents) < (before.memberPriceCents || before.priceCents) * 0.75
  );
}
function amount(cents: unknown, yuan: unknown, fallback: number) {
  if (cents !== undefined) return integer(cents);
  return yuan === undefined ? fallback : integer(parseAmountToCents(yuan));
}
export async function reprice(
  op: Operation,
  body: Body,
  costs?: Map<string, number>,
  forceProposal = false,
): Promise<Body> {
  const input = body.items ?? (Array.isArray(body.skuIds) ? body.skuIds.map((skuId) => ({ skuId })) : [body]);
  if (!Array.isArray(input) || !input.length || input.length > 100) invalid('需要 1–100 项调价数据');
  const changes = [],
    seen = new Set<string>();
  for (const entry of input) {
    const item = object(entry),
      skuId = text(item.skuId, 48, true);
    if (seen.has(skuId)) invalid('调价 SKU 重复');
    seen.add(skuId);
    const p = await product(op.db, skuId),
      before = prices(p);
    const margin = item.targetMarginPct ?? body.targetMarginPct;
    let after: Price;
    if (margin !== undefined) {
      if (typeof margin !== 'number' || !Number.isFinite(margin) || margin < 0 || margin >= 100)
        invalid('目标毛利率应在 [0,100) 范围内');
      const cost = costs?.get(skuId) ?? (await loadSources(op.db, skuId)).find((s) => s.isPrimary)?.costCents;
      if (!cost) invalid('缺少有效主货源进价');
      const target = integer(Math.ceil((cost * 100) / (100 - margin)), 1);
      after = { priceCents: target, memberPriceCents: target };
    } else {
      if (
        ![
          'priceCents',
          'newPriceCents',
          'priceYuan',
          'memberPriceCents',
          'newMemberPriceCents',
          'memberPriceYuan',
        ].some((k) => k in item)
      )
        invalid('缺少新价格或目标毛利率');
      after = {
        priceCents: amount(item.priceCents ?? item.newPriceCents, item.priceYuan, before.priceCents),
        memberPriceCents: amount(
          item.memberPriceCents ?? item.newMemberPriceCents,
          item.memberPriceYuan,
          before.memberPriceCents,
        ),
      };
    }
    integer(after.priceCents, 1);
    changes.push({ skuId, before, after, deepPriceDrop: deep(before, after) });
  }
  const risky = changes.some((c) => c.deepPriceDrop);
  if (forceProposal || (!op.approvedExecution && (op.actor !== 'owner' || op.requireReview) && risky)) {
    const items = changes.map((c) => ({ skuId: c.skuId, ...c.after }));
    return {
      items: changes,
      ...propose(
        op,
        risky ? 'deep_price_drop' : 'bulk_reprice',
        items[0].skuId,
        { items, changes },
        `${items.length} 个 SKU 调价${risky ? '，含超过 25% 的降价' : ''}`,
      ),
    };
  }
  for (const { skuId, before, after } of changes) {
    const override = await stmt(
      op.db,
      'SELECT updated_at FROM store_product_overrides WHERE sku_id=?',
      skuId,
    ).first();
    const updatedAt = now();
    op.statements.push(
      stmt(
        op.db,
        'INSERT OR IGNORE INTO store_product_overrides(sku_id,updated_at) VALUES (?,?)',
        skuId,
        updatedAt,
      ),
      guard(
        op.db,
        'EXISTS(SELECT 1 FROM store_products WHERE sku_id=? AND price_cents=? AND member_price_cents=?)',
        skuId,
        before.priceCents,
        before.memberPriceCents,
      ),
      stmt(
        op.db,
        `UPDATE store_products SET price_cents=?,member_price_cents=?,updated_at=? WHERE sku_id=?`,
        after.priceCents,
        after.memberPriceCents,
        updatedAt,
        skuId,
      ),
      audit(op.db, op, 'reprice', 'sku', skuId, { ...before, override }, { ...after, updatedAt }),
    );
  }
  const changed = changes.filter(
    (c) =>
      c.before.priceCents !== c.after.priceCents ||
      c.before.memberPriceCents !== c.after.memberPriceCents,
  );
  if (changed.length) {
    notifyAiWrite(op, {
      action: 'reprice',
      targetIds: changed.map((c) => c.skuId),
      summary: `${changed.length} 个 SKU 调价`,
      details: changed.map(
        (c) =>
          `${c.skuId} 常规价 ${c.before.priceCents} → ${c.after.priceCents} 分，会员价 ${c.before.memberPriceCents} → ${c.after.memberPriceCents} 分`,
      ),
    });
  }
  return { items: changes, approvalRequired: false };
}

export async function planProduct(op: Operation, body: Body, spuId?: string): Promise<Body> {
  const { env, db } = op;
  if (!op.dryRun) await ensureCatalogSeeded(env);
  const skuId = text(body.skuId, 48, true);
  const old = await stmt(db, 'SELECT * FROM store_products WHERE sku_id=?', skuId).first<StoreProductRow>();
  const plan = { dryRun: true, statements: [] as D1PreparedStatement[] };
  const preview =
    spuId === undefined
      ? await handleAdminProductsUpsert(env, body, plan)
      : await handleAdminSpuCreateSku(env, spuId, body, plan);
  const requestedModeRaw = body.inventoryMode ?? body.inventory_mode;
  const previewModeRaw = preview.inventoryMode;
  const previewMode = normalizeInventoryMode(
    previewModeRaw,
    (old ?? {
      sku_id: skuId,
      fulfillment_kind: body.fulfillmentKind ?? body.fulfillment_kind,
    }) as unknown as { sku_id?: unknown; category?: unknown; fulfillment_kind?: unknown },
  );
  const oldMode = old
    ? normalizeInventoryMode(
        old.inventory_mode,
        old as unknown as { sku_id?: unknown; category?: unknown; fulfillment_kind?: unknown },
      )
    : null;
  const membershipTarget =
    (old ? isMembershipProduct(old) : false) ||
    skuId === 'store-pro' ||
    String(body.fulfillmentKind ?? body.fulfillment_kind ?? '') === 'membership_annual';
  if (membershipTarget && isAiRestricted(op)) {
    if (requestedModeRaw !== undefined && requestedModeRaw !== null) {
      assertMembershipUnlimited({ sku_id: skuId, fulfillment_kind: old?.fulfillment_kind ?? body.fulfillmentKind ?? body.fulfillment_kind }, requestedModeRaw);
    } else if (previewMode !== 'unlimited') {
      assertMembershipUnlimited({ sku_id: skuId, fulfillment_kind: old?.fulfillment_kind ?? body.fulfillmentKind ?? body.fulfillment_kind }, previewMode);
    }
  }
  const inventoryModeChange = !!old && previewMode !== oldMode;
  const modeChange = preview.checkoutMode !== (old?.checkout_mode ?? 'manual');
  if (
    isAiRestricted(op) &&
    (inventoryModeChange || modeChange || (old && deep(prices(old), preview as unknown as Price)))
  ) {
    const action = inventoryModeChange
      ? 'change_inventory_mode'
      : modeChange
        ? 'change_checkout_mode'
        : 'deep_price_drop';
    const summary = inventoryModeChange
      ? `${skuId} 库存/发货模式 ${oldMode} → ${previewMode}（收款 ${preview.checkoutMode}，常规价 ${preview.priceCents} 分，会员价 ${preview.memberPriceCents} 分）`
      : `${skuId} 商品变更，收款 ${preview.checkoutMode}，常规价 ${preview.priceCents} 分，会员价 ${preview.memberPriceCents} 分`;
    return {
      preview,
      ...propose(
        op,
        action,
        skuId,
        { product: body, spuId, preview, expectedRevision: old?.updated_at ?? null },
        summary,
      ),
      reason: summary,
    };
  }
  const patch = parseSourcingPatch(body);
  const oldMap = await stmt(db, 'SELECT * FROM store_sku_spu_map WHERE sku_id=?', skuId).first();
  const group = String(spuId ?? body.spuId ?? oldMap?.spu_id ?? skuId).trim();
  let contentSnapshot: unknown = undefined;
  try {
    contentSnapshot = await stmt(db, 'SELECT * FROM store_product_content WHERE sku_id=?', skuId).first();
  } catch {
    contentSnapshot = undefined;
  }
  const before = {
    product: old,
    map: oldMap,
    ...(contentSnapshot !== undefined ? { content: contentSnapshot } : {}),
    defaults: await rows(db, 'SELECT * FROM store_sku_spu_map WHERE spu_id=? AND is_default_spec=1', group),
    anchor: await stmt(db, 'SELECT * FROM store_sku_spu_map WHERE sku_id=?', group).first(),
    group,
    override: await stmt(db, 'SELECT * FROM store_product_overrides WHERE sku_id=?', skuId).first(),
    sourcing: patch.provided
      ? await stmt(db, 'SELECT * FROM store_sku_sourcing WHERE sku_id=?', skuId).first()
      : undefined,
  };
  op.statements.push(
    guard(db, '(SELECT updated_at FROM store_products WHERE sku_id=?) IS ?', skuId, old?.updated_at ?? null),
    ...plan.statements,
  );
  if (patch.provided) {
    // Legacy product forms edit the active supplier. Never create a phantom supplier for a depleted pool.
    const pool = await rows(
      db,
      'SELECT is_primary,url,monitor_config_json FROM store_sku_sources WHERE sku_id=?',
      skuId,
    );
    const main = pool.find((s) => s.is_primary);
    if (pool.length && !main) invalid('请先恢复有货渠道');
    if (
      main &&
      patch.patch.upstreamUrl !== undefined &&
      main.url !== patch.patch.upstreamUrl &&
      JSON.parse(String(main.monitor_config_json)).headers
    )
      invalid('更换链接时需在货源设置中重新设置巡检请求头');
    op.statements.push(
      stmt(
        db,
        `UPDATE store_sku_sources SET
      (name,url,cost_cents,note,updated_at)=(SELECT coalesce(nullif(upstream_name,''),'默认货源'),upstream_url,cost_cents,sourcing_note,updated_at
      FROM store_sku_sourcing WHERE sku_id=?) WHERE sku_id=? AND is_primary=1`,
        skuId,
        skuId,
      ),
    );
  }
  op.statements.push(audit(db, op, 'product_upsert', 'sku', skuId, before, preview));
  op.afterCommit = async () => ({ product: await loadSingleAdminProduct(env, skuId) });
  if (shouldNotifyAiWrite(op)) {
    const details: string[] = [];
    if (!old) {
      details.push(
        `新建商品：${String(preview.name ?? skuId)}，常规价 ${String(preview.priceCents)} 分，会员价 ${String(preview.memberPriceCents)} 分，库存模式 ${previewMode}`,
      );
    } else {
      if (old.name !== preview.name) details.push(`名称：${String(old.name)} → ${String(preview.name)}`);
      if (old.price_cents !== preview.priceCents)
        details.push(`常规价：${old.price_cents} → ${String(preview.priceCents)} 分`);
      if (old.member_price_cents !== preview.memberPriceCents)
        details.push(`会员价：${old.member_price_cents} → ${String(preview.memberPriceCents)} 分`);
      if (old.checkout_mode !== preview.checkoutMode)
        details.push(`收款模式：${String(old.checkout_mode)} → ${String(preview.checkoutMode)}`);
      if (oldMode !== previewMode) details.push(`库存/发货模式：${oldMode} → ${previewMode}`);
      const oldQuota = normalizeServiceQuota(old.service_quota);
      const newQuota = normalizeServiceQuota(preview.serviceQuota);
      if (oldQuota !== newQuota) details.push(`名额：${oldQuota} → ${newQuota}`);
      if (Number(old.active) !== (preview.active ? 1 : 0))
        details.push(`上下架：${Number(old.active) ? '上架' : '下架'} → ${preview.active ? '上架' : '下架'}`);
      if (!details.length) details.push('商品信息已更新');
    }
    notifyAiWrite(op, {
      action: spuId === undefined ? 'product_upsert' : 'spu_add_sku',
      targetIds: [skuId],
      summary: old ? `更新商品 ${skuId}` : `新建商品 ${skuId}`,
      details,
    });
  }
  return { created: !old, spuId, preview };
}
export async function adminProduct(env: Env, body: Body, spuId?: string) {
  if (!(await hasOps(env)))
    return spuId === undefined
      ? handleAdminProductsUpsert(env, body)
      : handleAdminSpuCreateSku(env, spuId, body);
  const op = operation(env, 'owner', body);
  return { ok: true, ...(await commit(op, await planProduct(op, body, spuId))) };
}

export async function brief(env: Env) {
  const db = env.STORE_DB!;
  const orders = await rows(
    db,
    `WITH paid AS (
    SELECT o.*,coalesce(o.paid_amount_cents,o.amount_cents)-o.refunded_amount_cents net,
      CASE WHEN p.bundle_membership_included=1 OR m.fulfillment_kind='bundle_pro_plus_sku'
        THEN max(0,min(coalesce(o.paid_amount_cents,o.amount_cents)-o.refunded_amount_cents,o.unit_price_cents*o.quantity-coalesce(m.discount_cents,0)))
        ELSE coalesce(o.paid_amount_cents,o.amount_cents)-o.refunded_amount_cents END goods,
      s.cost_cents cost,a.actual_cost_cents actual
    FROM store_orders o LEFT JOIN store_order_member_pricing p USING(order_id)
      LEFT JOIN store_order_meta m USING(order_id) LEFT JOIN store_sku_sourcing s ON s.sku_id=o.sku_id
      LEFT JOIN store_order_sourcing_actual a ON a.order_id=o.order_id)
    SELECT days,count(CASE WHEN created_at>=cut THEN 1 END) orderCount,
      coalesce(sum(CASE WHEN status='PAID' AND paid_at>=cut THEN net END),0) revenueCents,
      sum(CASE WHEN status='PAID' AND paid_at>=cut AND cost>0 THEN goods-cost*quantity END) estimatedProfitCents,
      sum(CASE WHEN status='PAID' AND paid_at>=cut THEN goods-actual END) actualProfitCents
    FROM (SELECT 1 days,strftime('%Y-%m-%dT%H:%M:%SZ','now','+8 hours','start of day','-8 hours') cut
      UNION ALL SELECT 7,strftime('%Y-%m-%dT%H:%M:%SZ','now','+8 hours','start of day','-6 days','-8 hours'))
    LEFT JOIN paid ON 1 GROUP BY days ORDER BY days`,
  );
  const inventoryReady = await isInventorySchemaReady(env);
  const products = await rows<
    StoreProductRow & { cost: number; stock: number; depleted: number; offline: number }
  >(
    db,
    `SELECT p.*,s.cost_cents cost,
    (SELECT count(*) FROM store_stock_codes WHERE sku_id=p.sku_id AND status='AVAILABLE') stock,
    EXISTS(SELECT 1 FROM store_sku_sources WHERE sku_id=p.sku_id) AND NOT EXISTS(
      SELECT 1 FROM store_sku_sources WHERE sku_id=p.sku_id AND stock_status='in_stock') depleted,
    p.active=0 AND EXISTS(SELECT 1 FROM store_ai_audit_logs WHERE target_id=p.sku_id AND action='auto_offline') offline
    FROM store_products p LEFT JOIN store_sku_sourcing s USING(sku_id)`,
  );
  const skus = products.map((p) => {
    const inventoryMode = normalizeInventoryMode(
      inventoryReady ? p.inventory_mode : undefined,
      p as unknown as { sku_id?: unknown; category?: unknown; fulfillment_kind?: unknown },
    );
    const serviceQuota = normalizeServiceQuota(inventoryReady ? p.service_quota : 0);
    const view = computeInventoryView(
      {
        ...(p as unknown as Record<string, unknown>),
        inventory_mode: inventoryMode,
        service_quota: serviceQuota,
      },
      p.stock,
    );
    return {
      skuId: p.sku_id,
      name: p.name,
      active: !!p.active,
      stock: p.stock,
      threshold: p.stock_threshold,
      depleted: !!p.depleted,
      autoOffline: !!p.offline,
      inventoryMode: view.inventoryMode,
      serviceQuota: view.serviceQuota,
      stockRemaining: view.stockRemaining,
      stockStatus: view.stockStatus,
      lowStock: view.lowStock,
      memberMarginPct: computeProductMargin(p.price_cents, p.member_price_cents, p.cost).memberMarginPct,
    };
  });
  // 仅统计 card_pool / quota，unlimited 永不参与低库存与售罄告警
  const stocked = skus.filter((s) => s.inventoryMode !== 'unlimited');
  return {
    today: orders[0],
    last7Days: orders[1],
    lowStockSkus: stocked.filter((s) => s.active && s.stockRemaining <= s.threshold),
    outOfStockSkus: stocked.filter((s) => s.active && s.stockRemaining <= 0),
    autoOfflineSkus: skus.filter((s) => s.autoOffline),
    lowMarginSkus: skus.filter((s) => s.memberMarginPct !== null && s.memberMarginPct < 15),
    heartbeats: await heartbeatSummary(env),
    pendingFulfillmentCount: await db
      .prepare(
        "SELECT count(*) n FROM store_orders WHERE status='PAID' AND fulfillment_status IN ('UNFULFILLED','PENDING_FULFILLMENT','IN_PROGRESS','WAIT_RESTOCK')",
      )
      .first('n'),
    pendingApprovalsCount: await db
      .prepare("SELECT count(*) n FROM store_ai_approvals WHERE status='pending'")
      .first('n'),
    recentEvents: await rows(
      db,
      "SELECT action,target_id skuId,reason,created_at createdAt FROM store_ai_audit_logs WHERE action IN ('source_switch','auto_offline','source_recovered') ORDER BY rowid DESC LIMIT 20",
    ),
  };
}
