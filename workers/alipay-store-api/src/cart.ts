/**
 * 服务端购物车（0010_store_accounts_cart.sql: store_cart_items）
 * ---------------------------------------------------------------------------
 * 登录态（Cookie/Bearer）读写；价格实时按当前会员身份与额度计算（复用统一报价）。
 * 上限来自 store_settings：cart_max_skus（默认 20）、cart_max_qty_per_sku（默认 20）。
 */

import type { Env } from './types.ts';
import { ApiError } from './errors.ts';
import { sanitizeText } from './catalog.ts';
import { STORE_PRO_SKU_ID } from './catalog-promo.ts';
import {
  QUOTE_MAX_QTY_PER_SKU,
  QUOTE_MAX_SKUS,
  SKU_ID_PATTERN,
  quoteStoreCheckout,
  type QuoteIdentity,
  type StoreCheckoutQuote,
} from './checkout-quote.ts';
import { dbAll, dbFirst, dbRun, isCartSchemaReady } from './store-v2-schema.ts';
import {
  getOptionalStoreSession,
  resolveMembershipForUser,
  type StoreSessionUser,
} from './accounts.ts';

interface CartItemRow {
  id: string;
  user_id: string;
  sku_id: string;
  quantity: number;
  created_at: string;
  updated_at: string;
}

interface CartLimits {
  maxSkus: number;
  maxQty: number;
}

async function readSettingNumber(env: Env, key: string, fallback: number): Promise<number> {
  try {
    const row = await dbFirst<{ value_json: string }>(
      env,
      'SELECT value_json FROM store_settings WHERE key = ? LIMIT 1',
      key
    );
    if (!row) return fallback;
    const parsed = JSON.parse(row.value_json);
    const value = Number(parsed);
    if (Number.isFinite(value) && value >= 1 && value <= 100) return Math.trunc(value);
    return fallback;
  } catch {
    return fallback;
  }
}

async function getCartLimits(env: Env): Promise<CartLimits> {
  const maxSkus = await readSettingNumber(env, 'cart_max_skus', QUOTE_MAX_SKUS);
  const maxQty = await readSettingNumber(env, 'cart_max_qty_per_sku', QUOTE_MAX_QTY_PER_SKU);
  return { maxSkus, maxQty };
}

async function requireCartUser(
  request: Request,
  env: Env,
  nowMs: number = Date.now()
): Promise<{ session: StoreSessionUser; identity: QuoteIdentity }> {
  const session = await getOptionalStoreSession(request, env, nowMs);
  if (!session) {
    throw new ApiError(401, 'SESSION_EXPIRED', '请先登录后使用购物车');
  }
  if (!(await isCartSchemaReady(env))) {
    throw new ApiError(503, 'STORE_SCHEMA_NOT_READY', '购物车数据表尚未迁移（请先应用 0010_store_accounts_cart.sql）');
  }
  const membership = await resolveMembershipForUser(env, session.userId, nowMs);
  const identity: QuoteIdentity = {
    userId: session.userId,
    memberActive: membership.active,
    membershipId: membership.active ? membership.orderId : null,
    membershipExpiresAt: membership.expiresAt,
    source: 'session',
  };
  return { session, identity };
}

function jsonResp(payload: Record<string, unknown>, status: number = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function parseSkuIdParam(raw: string): string {
  let skuId = raw;
  try {
    skuId = decodeURIComponent(raw);
  } catch {
    skuId = raw;
  }
  const clean = sanitizeText(skuId, 64);
  if (!clean || !SKU_ID_PATTERN.test(clean)) {
    throw new ApiError(400, 'INVALID_SKU', 'skuId 格式不合法');
  }
  return clean;
}

/* -------------------------------------------------------------------------- */
/* 构建购物车视图                                                              */
/* -------------------------------------------------------------------------- */

async function loadStockMap(env: Env, skus: string[]): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (skus.length === 0) return map;
  try {
    const placeholders = skus.map(() => '?').join(',');
    const rows = await dbAll<{ sku_id: string; total: number }>(
      env,
      `SELECT sku_id, COUNT(*) AS total FROM store_stock_codes
       WHERE status = 'AVAILABLE' AND sku_id IN (${placeholders}) GROUP BY sku_id`,
      ...skus
    );
    for (const row of rows) map.set(String(row.sku_id), Number(row.total) || 0);
  } catch {
    // 库存读取失败时按未知处理
  }
  return map;
}

export async function buildCartView(
  env: Env,
  userId: string,
  identity: QuoteIdentity,
  nowMs: number = Date.now()
): Promise<Record<string, unknown>> {
  const rows = await dbAll<CartItemRow>(
    env,
    'SELECT * FROM store_cart_items WHERE user_id = ? ORDER BY created_at ASC, sku_id ASC',
    userId
  );
  if (rows.length === 0) {
    return {
      ok: true,
      items: [],
      summary: { itemCount: 0, totalQuantity: 0, subtotalCents: 0, memberSubtotalCents: 0, guestSubtotalCents: 0 },
    };
  }

  let quote: StoreCheckoutQuote | null = null;
  const quoteMap = new Map<string, StoreCheckoutQuote['items'][number]>();
  const invalidSkus: string[] = [];
  const quoteInputs: { skuId: string; quantity: number }[] = [];
  for (const row of rows) {
    const skuId = String(row.sku_id);
    if (!SKU_ID_PATTERN.test(skuId)) {
      invalidSkus.push(skuId);
      continue;
    }
    const qty = Math.min(QUOTE_MAX_QTY_PER_SKU, Math.max(1, Number(row.quantity) || 1));
    quoteInputs.push({ skuId, quantity: qty });
  }
  if (quoteInputs.length > 0) {
    try {
      quote = await quoteStoreCheckout(
        env,
        { items: quoteInputs, nowMs },
        identity
      );
      for (const line of quote.items) quoteMap.set(line.skuId, line);
    } catch {
      // 某个 SKU 在目录中已不存在：逐个尝试容错
      for (const input of quoteInputs) {
        try {
          const single = await quoteStoreCheckout(env, { items: [input], nowMs }, identity);
          const line = single.items[0];
          if (line) quoteMap.set(input.skuId, line);
        } catch {
          invalidSkus.push(input.skuId);
        }
      }
    }
  }

  const stockMap = await loadStockMap(
    env,
    rows.map((row) => String(row.sku_id))
  );

  const items: Record<string, unknown>[] = [];
  let totalQuantity = 0;
  let subtotalCents = 0;
  let memberSubtotalCents = 0;
  let guestSubtotalCents = 0;

  for (const row of rows) {
    const skuId = String(row.sku_id);
    const quantity = Number(row.quantity) || 1;
    const line = quoteMap.get(skuId);
    if (!line) {
      items.push({
        skuId,
        spuId: skuId,
        name: skuId,
        specLabel: '',
        imageUrl: '',
        quantity,
        unitPriceCents: 0,
        memberPriceCents: 0,
        appliedUnitPriceCents: 0,
        originalUnitPriceCents: 0,
        purchaseMode: 'guest',
        stockStatus: 'unavailable',
        deliveryLabel: '',
        lineAmountCents: 0,
        available: false,
        reason: 'SKU_UNAVAILABLE',
      });
      continue;
    }
    const stock = stockMap.get(skuId) ?? 0;
    let available = line.available;
    let reason = line.reason;
    let stockStatus = 'unlimited';
    if (line.inventoryMode === 'quota') {
      const quota = Math.max(0, Math.trunc(Number(line.serviceQuota) || 0));
      if (quota <= 0 || quota < quantity) {
        stockStatus = 'out_of_stock';
        if (available) {
          available = false;
          reason = 'OUT_OF_STOCK';
        }
      } else if (quota <= 5) {
        stockStatus = 'low_stock';
      } else {
        stockStatus = 'in_stock';
      }
    } else if (line.inventoryMode === 'card_pool') {
      if (stock <= 0) {
        stockStatus = 'out_of_stock';
        if (available) {
          available = false;
          reason = 'OUT_OF_STOCK';
        }
      } else if (stock <= 5) {
        stockStatus = 'low_stock';
      } else {
        stockStatus = 'in_stock';
      }
    }
    if (available) {
      totalQuantity += quantity;
      subtotalCents += line.lineAmountCents;
      const memberUnit = line.memberPriceCents > 0 && line.memberPriceCents < line.originalUnitPriceCents
        ? line.memberPriceCents
        : line.originalUnitPriceCents;
      memberSubtotalCents += memberUnit * quantity;
      guestSubtotalCents += line.originalUnitPriceCents * quantity;
    }
    items.push({
      skuId,
      spuId: line.spuId,
      name: line.name,
      specLabel: line.specLabel,
      imageUrl: line.imageUrl,
      quantity,
      unitPriceCents: line.unitPriceCents,
      memberPriceCents: line.memberPriceCents,
      appliedUnitPriceCents: line.unitPriceCents,
      originalUnitPriceCents: line.originalUnitPriceCents,
      purchaseMode: line.purchaseMode,
      stockStatus,
      deliveryLabel: line.deliveryLabel,
      lineAmountCents: line.lineAmountCents,
      memberPriced: line.memberPriced,
      available,
      reason,
    });
  }

  return {
    ok: true,
    items,
    summary: {
      itemCount: items.length,
      totalQuantity,
      subtotalCents,
      memberSubtotalCents,
      guestSubtotalCents,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 处理器                                                                      */
/* -------------------------------------------------------------------------- */

export async function handleCartGet(
  request: Request,
  env: Env,
  nowMs: number = Date.now()
): Promise<Response> {
  const { session, identity } = await requireCartUser(request, env, nowMs);
  return jsonResp(await buildCartView(env, session.userId, identity, nowMs));
}

export async function handleCartAdd(
  request: Request,
  env: Env,
  body: Record<string, unknown>,
  nowMs: number = Date.now()
): Promise<Response> {
  const { session, identity } = await requireCartUser(request, env, nowMs);
  if (typeof body.skuId !== 'string') {
    throw new ApiError(400, 'INVALID_SKU', 'skuId 必须为字符串');
  }
  const skuId = sanitizeText(body.skuId, 64);
  if (!skuId || !SKU_ID_PATTERN.test(skuId)) {
    throw new ApiError(400, 'INVALID_SKU', 'skuId 格式不合法');
  }
  const limits = await getCartLimits(env);
  let quantity = 1;
  if (body.quantity !== undefined && body.quantity !== null) {
    if (
      typeof body.quantity !== 'number' ||
      !Number.isInteger(body.quantity) ||
      body.quantity < 1 ||
      body.quantity > limits.maxQty
    ) {
      throw new ApiError(400, 'INVALID_QUANTITY', `quantity 必须为 1–${limits.maxQty} 的整数`);
    }
    quantity = body.quantity;
  }

  // 校验商品存在且可售
  let quoteLine: StoreCheckoutQuote['items'][number] | null = null;
  try {
    const quote = await quoteStoreCheckout(env, { items: [{ skuId, quantity }], nowMs }, identity);
    quoteLine = quote.items[0] ?? null;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      throw new ApiError(400, 'SKU_NOT_FOUND', '商品不存在或已下架');
    }
    throw error;
  }
  if (!quoteLine) throw new ApiError(400, 'SKU_NOT_FOUND', '商品不存在或已下架');
  if (!quoteLine.available) {
    if (quoteLine.reason === 'SKU_UNAVAILABLE' || quoteLine.reason === 'CHECKOUT_MODE_INQUIRY' || quoteLine.reason === 'CHECKOUT_MODE_MANUAL') {
      throw new ApiError(400, 'SKU_UNAVAILABLE', '该商品当前不可加入购物车');
    }
    if (quoteLine.reason === 'MEMBER_ONLY') {
      throw new ApiError(403, 'MEMBER_ONLY_SKU', '该商品为会员专享，请先开通商店会员');
    }
  }

  const rows = await dbAll<CartItemRow>(
    env,
    'SELECT * FROM store_cart_items WHERE user_id = ?',
    session.userId
  );
  const existing = rows.find((row) => String(row.sku_id) === skuId);
  const nowIso = new Date(nowMs).toISOString();
  if (existing) {
    const nextQty = Number(existing.quantity) + quantity;
    if (nextQty > limits.maxQty) {
      throw new ApiError(409, 'CART_LIMIT_EXCEEDED', `单个商品数量不能超过 ${limits.maxQty} 件`, undefined, {
        maxQty: limits.maxQty,
        currentQuantity: Number(existing.quantity),
      });
    }
    await dbRun(
      env,
      'UPDATE store_cart_items SET quantity = ?, updated_at = ? WHERE id = ?',
      nextQty,
      nowIso,
      existing.id
    );
  } else {
    if (rows.length >= limits.maxSkus) {
      throw new ApiError(409, 'CART_LIMIT_EXCEEDED', `购物车最多容纳 ${limits.maxSkus} 种商品`, undefined, {
        maxSkus: limits.maxSkus,
      });
    }
    const id = `cart_${Math.random().toString(16).slice(2, 14)}${Date.now().toString(16)}`;
    await dbRun(
      env,
      `INSERT INTO store_cart_items (id, user_id, sku_id, quantity, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      session.userId,
      skuId,
      quantity,
      nowIso,
      nowIso
    );
  }
  return jsonResp(await buildCartView(env, session.userId, identity, nowMs));
}

export async function handleCartUpdate(
  request: Request,
  env: Env,
  rawSkuId: string,
  body: Record<string, unknown>,
  nowMs: number = Date.now()
): Promise<Response> {
  const { session, identity } = await requireCartUser(request, env, nowMs);
  const skuId = parseSkuIdParam(rawSkuId);
  const limits = await getCartLimits(env);
  const rawQty = body.quantity;
  if (typeof rawQty !== 'number' || !Number.isInteger(rawQty) || rawQty < 0 || rawQty > limits.maxQty) {
    throw new ApiError(400, 'INVALID_QUANTITY', `quantity 必须为 0–${limits.maxQty} 的整数`);
  }
  const existing = await dbFirst<CartItemRow>(
    env,
    'SELECT * FROM store_cart_items WHERE user_id = ? AND sku_id = ? LIMIT 1',
    session.userId,
    skuId
  );
  if (!existing) {
    throw new ApiError(404, 'CART_ITEM_NOT_FOUND', '购物车中不存在该商品');
  }
  if (rawQty === 0) {
    await dbRun(env, 'DELETE FROM store_cart_items WHERE id = ?', existing.id);
  } else {
    await dbRun(
      env,
      'UPDATE store_cart_items SET quantity = ?, updated_at = ? WHERE id = ?',
      rawQty,
      new Date(nowMs).toISOString(),
      existing.id
    );
  }
  return jsonResp(await buildCartView(env, session.userId, identity, nowMs));
}

export async function handleCartDeleteItem(
  request: Request,
  env: Env,
  rawSkuId: string,
  nowMs: number = Date.now()
): Promise<Response> {
  const { session, identity } = await requireCartUser(request, env, nowMs);
  const skuId = parseSkuIdParam(rawSkuId);
  await dbRun(
    env,
    'DELETE FROM store_cart_items WHERE user_id = ? AND sku_id = ?',
    session.userId,
    skuId
  );
  return jsonResp(await buildCartView(env, session.userId, identity, nowMs));
}

export async function handleCartClear(
  request: Request,
  env: Env,
  nowMs: number = Date.now()
): Promise<Response> {
  const { session, identity } = await requireCartUser(request, env, nowMs);
  await dbRun(env, 'DELETE FROM store_cart_items WHERE user_id = ?', session.userId);
  return jsonResp(await buildCartView(env, session.userId, identity, nowMs));
}

export async function handleCartMerge(
  request: Request,
  env: Env,
  body: Record<string, unknown>,
  nowMs: number = Date.now()
): Promise<Response> {
  const { session, identity } = await requireCartUser(request, env, nowMs);
  const limits = await getCartLimits(env);
  const rawItems = Array.isArray(body.items) ? body.items : [];
  const existingRows = await dbAll<CartItemRow>(
    env,
    'SELECT * FROM store_cart_items WHERE user_id = ?',
    session.userId
  );
  const current = new Map<string, { id: string; quantity: number }>();
  for (const row of existingRows) {
    current.set(String(row.sku_id), { id: String(row.id), quantity: Number(row.quantity) || 1 });
  }
  const nowIso = new Date(nowMs).toISOString();
  let added = 0;
  let skipped = 0;

  for (const entry of rawItems.slice(0, 200)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      skipped += 1;
      continue;
    }
    const record = entry as Record<string, unknown>;
    if (typeof record.skuId !== 'string') {
      skipped += 1;
      continue;
    }
    const skuId = sanitizeText(record.skuId, 64);
    if (!skuId || !SKU_ID_PATTERN.test(skuId)) {
      skipped += 1;
      continue;
    }
    let quantity = 1;
    if (typeof record.quantity === 'number' && Number.isInteger(record.quantity) && record.quantity >= 1) {
      quantity = Math.min(limits.maxQty, record.quantity);
    } else if (record.quantity !== undefined && record.quantity !== null) {
      skipped += 1;
      continue;
    }
    // 校验商品可售（失效 SKU 跳过）
    try {
      const quote = await quoteStoreCheckout(env, { items: [{ skuId, quantity: 1 }], nowMs }, identity);
      const line = quote.items[0];
      if (!line || !line.available) {
        skipped += 1;
        continue;
      }
    } catch {
      skipped += 1;
      continue;
    }
    const found = current.get(skuId);
    if (found) {
      const nextQty = Math.min(limits.maxQty, found.quantity + quantity);
      if (nextQty !== found.quantity) {
        await dbRun(
          env,
          'UPDATE store_cart_items SET quantity = ?, updated_at = ? WHERE id = ?',
          nextQty,
          nowIso,
          found.id
        );
        found.quantity = nextQty;
        added += 1;
      }
    } else {
      if (current.size >= limits.maxSkus) {
        skipped += 1;
        continue;
      }
      const id = `cart_${Math.random().toString(16).slice(2, 14)}${Date.now().toString(16)}`;
      await dbRun(
        env,
        `INSERT INTO store_cart_items (id, user_id, sku_id, quantity, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        id,
        session.userId,
        skuId,
        quantity,
        nowIso,
        nowIso
      );
      current.set(skuId, { id, quantity });
      added += 1;
    }
  }

  const view = await buildCartView(env, session.userId, identity, nowMs);
  return jsonResp({ ...view, merged: { added, skipped } });
}

export { STORE_PRO_SKU_ID };
