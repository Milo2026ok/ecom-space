import { requestStoreApi } from './api';
import { fetchCatalog, findProductBySku } from './catalog';
import { getSession } from './session';
import type { CartData, CartItemView, GuestCartEntry } from './types';

/**
 * Only whitelisted localStorage key for guest cart.
 * Strictly stores ONLY [{ skuId, quantity }] — never prices, contacts, codes, or orders.
 */
export const GUEST_CART_STORAGE_KEY = 'store_cart_v2';
const MAX_CART_SKUS = 20;
const MAX_QTY_PER_SKU = 20;

let latestCartCount = 0;

function emitCartChange(count: number, cart?: CartData): void {
  latestCartCount = count;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('store:cart-changed', { detail: { count, cart } }));
  }
}

export function readGuestCartEntries(): GuestCartEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(GUEST_CART_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const map = new Map<string, number>();
    for (const row of parsed) {
      if (!row || typeof row !== 'object') continue;
      const skuId = typeof (row as Record<string, unknown>).skuId === 'string'
        ? ((row as Record<string, unknown>).skuId as string).trim()
        : '';
      const qty = Math.floor(Number((row as Record<string, unknown>).quantity) || 0);
      if (!skuId || !/^[A-Za-z0-9_-]{1,64}$/.test(skuId) || qty < 1) continue;
      const prev = map.get(skuId) || 0;
      map.set(skuId, Math.min(MAX_QTY_PER_SKU, prev + qty));
      if (map.size >= MAX_CART_SKUS) break;
    }
    return Array.from(map.entries()).map(([skuId, quantity]) => ({ skuId, quantity }));
  } catch {
    return [];
  }
}

export function writeGuestCartEntries(entries: GuestCartEntry[]): void {
  if (typeof window === 'undefined') return;
  try {
    const sanitized = entries
      .filter((e) => e && /^[A-Za-z0-9_-]{1,64}$/.test(e.skuId) && e.quantity >= 1)
      .slice(0, MAX_CART_SKUS)
      .map((e) => ({
        skuId: e.skuId,
        quantity: Math.max(1, Math.min(MAX_QTY_PER_SKU, Math.floor(e.quantity))),
      }));
    if (sanitized.length === 0) {
      localStorage.removeItem(GUEST_CART_STORAGE_KEY);
    } else {
      localStorage.setItem(GUEST_CART_STORAGE_KEY, JSON.stringify(sanitized));
    }
    const count = sanitized.reduce((acc, i) => acc + i.quantity, 0);
    emitCartChange(count);
  } catch {
    /* ignore */
  }
}

export function clearGuestCartEntries(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(GUEST_CART_STORAGE_KEY);
  } catch {
    /* ignore */
  }
  emitCartChange(0);
}

function normalizeServerCart(raw: Record<string, unknown>): CartData {
  const rawItems = Array.isArray(raw.items) ? (raw.items as Record<string, unknown>[]) : [];
  const items: CartItemView[] = rawItems.map((row) => {
    const qty = Math.max(1, Math.min(MAX_QTY_PER_SKU, Math.floor(Number(row.quantity) || 1)));
    const unitPriceCents = Math.round(Number(row.unitPriceCents) || 0);
    const memberPriceCents = Math.round(Number(row.memberPriceCents) || unitPriceCents);
    const appliedUnitPriceCents = Math.round(Number(row.appliedUnitPriceCents) || unitPriceCents);
    const originalUnitPriceCents = Math.round(Number(row.originalUnitPriceCents) || unitPriceCents);
    const lineAmountCents = Math.round(Number(row.lineAmountCents) || appliedUnitPriceCents * qty);
    const stockStatus =
      row.stockStatus === 'out_of_stock' || row.stockStatus === 'low_stock' ? row.stockStatus : 'in_stock';
    return {
      skuId: String(row.skuId || ''),
      spuId: String(row.spuId || row.skuId || ''),
      name: String(row.name || row.skuId || ''),
      specLabel: String(row.specLabel || ''),
      imageUrl: String(row.imageUrl || ''),
      category: String(row.category || 'ai'),
      quantity: qty,
      unitPriceCents,
      memberPriceCents,
      appliedUnitPriceCents,
      originalUnitPriceCents,
      purchaseMode: row.purchaseMode === 'member_only' ? 'member_only' : 'guest',
      stockStatus,
      stockRemaining: typeof row.stockRemaining === 'number' ? row.stockRemaining : 99,
      deliveryLabel: String(row.deliveryLabel || ''),
      lineAmountCents,
      available: row.available !== false,
      reason: typeof row.reason === 'string' ? row.reason : null,
    };
  });

  const summaryRaw =
    raw.summary && typeof raw.summary === 'object' ? (raw.summary as Record<string, unknown>) : {};
  const availableItems = items.filter((i) => i.available);
  const totalQuantity =
    typeof summaryRaw.totalQuantity === 'number'
      ? summaryRaw.totalQuantity
      : availableItems.reduce((a, b) => a + b.quantity, 0);
  const subtotalCents =
    typeof summaryRaw.subtotalCents === 'number'
      ? summaryRaw.subtotalCents
      : availableItems.reduce((a, b) => a + b.lineAmountCents, 0);
  const memberSubtotalCents =
    typeof summaryRaw.memberSubtotalCents === 'number'
      ? summaryRaw.memberSubtotalCents
      : availableItems.reduce((a, b) => a + b.memberPriceCents * b.quantity, 0);
  const guestSubtotalCents =
    typeof summaryRaw.guestSubtotalCents === 'number'
      ? summaryRaw.guestSubtotalCents
      : availableItems.reduce((a, b) => a + b.unitPriceCents * b.quantity, 0);

  const data: CartData = {
    items,
    summary: {
      itemCount: items.length,
      totalQuantity,
      subtotalCents,
      memberSubtotalCents,
      guestSubtotalCents,
      unavailableCount: items.length - availableItems.length,
    },
    source: 'server',
  };
  emitCartChange(
    items.reduce((acc, i) => acc + i.quantity, 0),
    data,
  );
  return data;
}

export async function loadCart(): Promise<CartData> {
  const session = await getSession();
  if (session.authenticated) {
    try {
      const raw = await requestStoreApi<Record<string, unknown>>('/api/store/cart');
      return normalizeServerCart(raw);
    } catch {
      /* fallback to empty server cart on transient error */
      const empty: CartData = {
        items: [],
        summary: {
          itemCount: 0,
          totalQuantity: 0,
          subtotalCents: 0,
          memberSubtotalCents: 0,
          guestSubtotalCents: 0,
          unavailableCount: 0,
        },
        source: 'server',
      };
      emitCartChange(0, empty);
      return empty;
    }
  }

  const entries = readGuestCartEntries();
  const catalog = await fetchCatalog();
  const items: CartItemView[] = entries.map((entry) => {
    const sku = findProductBySku(catalog, entry.skuId);
    if (!sku || !sku.active) {
      return {
        skuId: entry.skuId,
        spuId: entry.skuId,
        name: '商品已下架',
        specLabel: '',
        imageUrl: '',
        category: 'ai',
        quantity: entry.quantity,
        unitPriceCents: 0,
        memberPriceCents: 0,
        appliedUnitPriceCents: 0,
        originalUnitPriceCents: 0,
        purchaseMode: 'guest',
        stockStatus: 'out_of_stock',
        stockRemaining: 0,
        deliveryLabel: '',
        lineAmountCents: 0,
        available: false,
        reason: 'SKU_UNAVAILABLE',
      };
    }

    let available = true;
    let reason: string | null = null;
    if (sku.stockStatus === 'out_of_stock' || sku.stockRemaining <= 0) {
      available = false;
      reason = 'OUT_OF_STOCK';
    } else if (sku.purchaseMode === 'member_only') {
      available = false;
      reason = 'MEMBER_ONLY';
    }

    const lineAmountCents = sku.priceCents * entry.quantity;
    return {
      skuId: sku.skuId,
      spuId: sku.spuId,
      name: sku.name,
      specLabel: sku.specLabel,
      imageUrl: sku.imageUrl,
      category: sku.category,
      quantity: entry.quantity,
      unitPriceCents: sku.priceCents,
      memberPriceCents: sku.memberPriceCents || sku.priceCents,
      appliedUnitPriceCents: sku.priceCents,
      originalUnitPriceCents: sku.originalPriceCents || sku.priceCents,
      purchaseMode: sku.purchaseMode,
      stockStatus: sku.stockStatus,
      stockRemaining: sku.stockRemaining,
      deliveryLabel: sku.deliveryLabel,
      lineAmountCents,
      available,
      reason,
    };
  });

  const avail = items.filter((i) => i.available);
  const data: CartData = {
    items,
    summary: {
      itemCount: items.length,
      totalQuantity: avail.reduce((a, b) => a + b.quantity, 0),
      subtotalCents: avail.reduce((a, b) => a + b.lineAmountCents, 0),
      memberSubtotalCents: avail.reduce((a, b) => a + b.memberPriceCents * b.quantity, 0),
      guestSubtotalCents: avail.reduce((a, b) => a + b.unitPriceCents * b.quantity, 0),
      unavailableCount: items.length - avail.length,
    },
    source: 'guest',
  };
  emitCartChange(
    items.reduce((acc, i) => acc + i.quantity, 0),
    data,
  );
  return data;
}

export async function addToCart(skuId: string, quantity = 1): Promise<CartData> {
  const qty = Math.max(1, Math.min(MAX_QTY_PER_SKU, Math.floor(quantity)));
  const session = await getSession();
  if (session.authenticated) {
    const raw = await requestStoreApi<Record<string, unknown>>('/api/store/cart/items', {
      method: 'POST',
      body: { skuId, quantity: qty },
    });
    return normalizeServerCart(raw);
  }

  const entries = readGuestCartEntries();
  const existing = entries.find((e) => e.skuId === skuId);
  if (existing) existing.quantity = Math.min(MAX_QTY_PER_SKU, existing.quantity + qty);
  else entries.push({ skuId, quantity: qty });
  writeGuestCartEntries(entries);
  return loadCart();
}

export async function updateCartQuantity(skuId: string, quantity: number): Promise<CartData> {
  const qty = Math.max(0, Math.min(MAX_QTY_PER_SKU, Math.floor(quantity)));
  const session = await getSession();
  if (session.authenticated) {
    if (qty === 0) {
      const raw = await requestStoreApi<Record<string, unknown>>(
        `/api/store/cart/items/${encodeURIComponent(skuId)}`,
        { method: 'DELETE' },
      );
      return normalizeServerCart(raw);
    }
    const raw = await requestStoreApi<Record<string, unknown>>(
      `/api/store/cart/items/${encodeURIComponent(skuId)}`,
      { method: 'PATCH', body: { quantity: qty } },
    );
    return normalizeServerCart(raw);
  }

  const entries = readGuestCartEntries();
  if (qty === 0) {
    writeGuestCartEntries(entries.filter((e) => e.skuId !== skuId));
  } else {
    const existing = entries.find((e) => e.skuId === skuId);
    if (existing) existing.quantity = qty;
    else entries.push({ skuId, quantity: qty });
    writeGuestCartEntries(entries);
  }
  return loadCart();
}

export async function removeCartItem(skuId: string): Promise<CartData> {
  return updateCartQuantity(skuId, 0);
}

export async function clearCart(): Promise<CartData> {
  const session = await getSession();
  if (session.authenticated) {
    const raw = await requestStoreApi<Record<string, unknown>>('/api/store/cart', { method: 'DELETE' });
    return normalizeServerCart(raw);
  }
  clearGuestCartEntries();
  return loadCart();
}

export async function mergeGuestCartIntoServer(): Promise<CartData | null> {
  const entries = readGuestCartEntries();
  if (entries.length === 0) return null;
  try {
    const raw = await requestStoreApi<Record<string, unknown>>('/api/store/cart/merge', {
      method: 'POST',
      body: { items: entries },
    });
    clearGuestCartEntries();
    return normalizeServerCart(raw);
  } catch {
    return null;
  }
}

export async function refreshCartBadge(): Promise<number> {
  const session = await getSession();
  if (!session.authenticated) {
    const count = readGuestCartEntries().reduce((acc, e) => acc + e.quantity, 0);
    emitCartChange(count);
    return count;
  }
  try {
    const cart = await loadCart();
    return cart.items.reduce((acc, i) => acc + i.quantity, 0);
  } catch {
    return latestCartCount;
  }
}

export function describeCartReason(reason: string | null): string {
  if (!reason) return '';
  if (reason === 'MEMBER_ONLY') return '会员专享商品，登录有效会员后可购';
  if (reason === 'OUT_OF_STOCK') return '当前规格已售罄，暂不可结算';
  if (reason === 'SKU_UNAVAILABLE' || reason === 'SKU_NOT_FOUND') return '该商品已下架或暂不可售';
  if (reason === 'MANUAL_ONLY' || reason === 'INQUIRY_ONLY') return '该商品需联系客服确认报价后下单';
  return '暂不可结算，请移除或更换规格';
}
