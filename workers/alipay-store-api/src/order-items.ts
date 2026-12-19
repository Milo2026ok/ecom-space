/**
 * 多商品订单行（0010 store_order_items）读取 / 写入 / 状态汇总辅助
 * ---------------------------------------------------------------------------
 * 旧库（未迁移 0010）无此表时所有读取函数安全返回空数组，写入由调用方按
 * isOrderItemsSchemaReady(env) 门禁。
 */

import type { D1PreparedStatement, Env } from './types.ts';
import {
  dbAll,
  dbStmt,
  isOrderItemsSchemaReady,
} from './store-v2-schema.ts';

export interface OrderItemRow {
  order_id: string;
  line_no: number;
  sku_id: string;
  spu_id: string | null;
  sku_name: string;
  spec_label: string | null;
  quantity: number;
  unit_price_cents: number;
  original_unit_price_cents: number | null;
  member_priced: number;
  line_subtotal_cents: number;
  line_discount_cents: number;
  line_amount_cents: number;
  fulfillment_kind: string | null;
  fulfillment_status: string;
  delivery_code: string | null;
  voucher_code: string | null;
  delivered_at: string | null;
  note: string | null;
  created_at: string;
}

export interface OrderItemInput {
  skuId: string;
  spuId?: string;
  skuName: string;
  specLabel?: string;
  quantity: number;
  unitPriceCents: number;
  originalUnitPriceCents?: number;
  memberPriced?: boolean;
  lineSubtotalCents: number;
  lineDiscountCents?: number;
  lineAmountCents: number;
  fulfillmentKind: string;
}

export const ORDER_ITEM_FULFILLMENT_STATUSES = [
  'UNFULFILLED',
  'WAIT_RESTOCK',
  'PENDING_FULFILLMENT',
  'IN_PROGRESS',
  'COMPLETED',
  'AFTER_SALE',
  'REVOKED',
] as const;

export async function loadOrderItemsSafe(env: Env, orderId: string): Promise<OrderItemRow[]> {
  if (!(await isOrderItemsSchemaReady(env))) return [];
  try {
    return await dbAll<OrderItemRow>(
      env,
      'SELECT * FROM store_order_items WHERE order_id = ? ORDER BY line_no ASC',
      orderId
    );
  } catch {
    return [];
  }
}

export async function loadOrderItemsMapSafe(
  env: Env,
  orderIds: string[]
): Promise<Map<string, OrderItemRow[]>> {
  const map = new Map<string, OrderItemRow[]>();
  if (orderIds.length === 0) return map;
  if (!(await isOrderItemsSchemaReady(env))) return map;
  try {
    const placeholders = orderIds.map(() => '?').join(',');
    const rows = await dbAll<OrderItemRow>(
      env,
      `SELECT * FROM store_order_items WHERE order_id IN (${placeholders}) ORDER BY order_id ASC, line_no ASC`,
      ...orderIds
    );
    for (const row of rows) {
      const list = map.get(row.order_id);
      if (list) list.push(row);
      else map.set(row.order_id, [row]);
    }
  } catch {
    // 忽略读取异常，调用方降级为订单头单行信息
  }
  return map;
}

export function buildOrderItemInsertStmt(
  env: Env,
  orderId: string,
  lineNo: number,
  item: OrderItemInput,
  createdAt: string
): D1PreparedStatement {
  return dbStmt(
    env,
    `INSERT INTO store_order_items
      (order_id, line_no, sku_id, spu_id, sku_name, spec_label, quantity, unit_price_cents,
       original_unit_price_cents, member_priced, line_subtotal_cents, line_discount_cents,
       line_amount_cents, fulfillment_kind, fulfillment_status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'UNFULFILLED', ?)`,
    orderId,
    lineNo,
    item.skuId,
    item.spuId || item.skuId,
    item.skuName,
    item.specLabel || '',
    item.quantity,
    item.unitPriceCents,
    item.originalUnitPriceCents ?? item.unitPriceCents,
    item.memberPriced ? 1 : 0,
    item.lineSubtotalCents,
    item.lineDiscountCents ?? 0,
    item.lineAmountCents,
    item.fulfillmentKind,
    createdAt
  );
}

/** 订单头履约状态取所有行最差状态 */
export function rollupOrderFulfillmentStatus(statuses: string[]): string {
  if (statuses.length === 0) return 'UNFULFILLED';
  const set = new Set(statuses);
  if (statuses.every((s) => s === 'REVOKED')) return 'REVOKED';
  if (set.has('AFTER_SALE')) return 'AFTER_SALE';
  if (set.has('WAIT_RESTOCK')) return 'WAIT_RESTOCK';
  if (set.has('UNFULFILLED')) return 'UNFULFILLED';
  if (set.has('IN_PROGRESS')) return 'IN_PROGRESS';
  if (set.has('PENDING_FULFILLMENT')) return 'PENDING_FULFILLMENT';
  if (statuses.every((s) => s === 'COMPLETED')) return 'COMPLETED';
  return 'UNFULFILLED';
}

/** 行级状态映射为对外订单状态（用于 /api/orders/status 的兼容字段） */
export function orderFulfillmentToPublicStatus(
  status: string
): 'PAID' | 'PAID_WAIT_RESTOCK' {
  return status === 'WAIT_RESTOCK' ? 'PAID_WAIT_RESTOCK' : 'PAID';
}

/** 是否允许向买家展示卡密/凭证（仅已支付且未撤销） */
export function canRevealOrderCodes(orderStatus: string, fulfillmentStatus: string): boolean {
  return orderStatus === 'PAID' && fulfillmentStatus !== 'REVOKED';
}

export interface PublicOrderItemView {
  lineNo: number;
  skuId: string;
  spuId: string;
  name: string;
  skuName: string;
  specLabel: string;
  quantity: number;
  unitPriceCents: number;
  originalUnitPriceCents: number;
  memberPriced: boolean;
  lineSubtotalCents: number;
  lineDiscountCents: number;
  lineAmountCents: number;
  fulfillmentKind: string;
  fulfillmentStatus: string;
  deliveryCode?: string;
  voucherCode?: string;
  deliveredAt?: string;
}

export function toPublicOrderItemView(
  row: OrderItemRow,
  options: { includeCodes?: boolean } = {}
): PublicOrderItemView {
  const view: PublicOrderItemView = {
    lineNo: Number(row.line_no),
    skuId: String(row.sku_id),
    spuId: String(row.spu_id || row.sku_id),
    name: String(row.sku_name),
    skuName: String(row.sku_name),
    specLabel: String(row.spec_label || ''),
    quantity: Number(row.quantity),
    unitPriceCents: Number(row.unit_price_cents),
    originalUnitPriceCents: Number(row.original_unit_price_cents ?? row.unit_price_cents),
    memberPriced: Number(row.member_priced) === 1,
    lineSubtotalCents: Number(row.line_subtotal_cents),
    lineDiscountCents: Number(row.line_discount_cents),
    lineAmountCents: Number(row.line_amount_cents),
    fulfillmentKind: String(row.fulfillment_kind || ''),
    fulfillmentStatus: String(row.fulfillment_status),
  };
  if (row.delivered_at) view.deliveredAt = String(row.delivered_at);
  if (options.includeCodes) {
    view.deliveryCode = row.delivery_code || '';
    view.voucherCode = row.voucher_code || '';
  }
  return view;
}

/** 由订单头合成单行 items（旧订单 / 无 store_order_items 时兼容） */
export function synthesizeOrderItemFromRow(
  row: {
    sku_id: string;
    sku_name: string;
    quantity: number;
    unit_price_cents: number;
    amount_cents: number;
    fulfillment_status: string;
    fulfillment_kind?: string | null;
    delivery_code?: string | null;
    voucher_code?: string | null;
    delivered_at?: string | null;
  },
  options: { includeCodes?: boolean } = {}
): PublicOrderItemView {
  const quantity = Number(row.quantity) || 1;
  const unitPrice = Number(row.unit_price_cents) || 0;
  const amount = Number(row.amount_cents) || 0;
  const view: PublicOrderItemView = {
    lineNo: 1,
    skuId: String(row.sku_id),
    spuId: String(row.sku_id),
    name: String(row.sku_name || row.sku_id),
    skuName: String(row.sku_name || row.sku_id),
    specLabel: '',
    quantity,
    unitPriceCents: unitPrice,
    originalUnitPriceCents: unitPrice,
    memberPriced: false,
    lineSubtotalCents: unitPrice * quantity || amount,
    lineDiscountCents: Math.max(0, (unitPrice * quantity || amount) - amount),
    lineAmountCents: amount,
    fulfillmentKind: String(row.fulfillment_kind || ''),
    fulfillmentStatus: String(row.fulfillment_status || 'UNFULFILLED'),
  };
  if (row.delivered_at) view.deliveredAt = String(row.delivered_at);
  if (options.includeCodes) {
    view.deliveryCode = row.delivery_code || '';
    view.voucherCode = row.voucher_code || '';
  }
  return view;
}
