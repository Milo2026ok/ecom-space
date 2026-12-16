-- Migration number: 0001 	 2026-12-17
-- 商店核心：持久订单、人工核账/履约/售后审计、年卡权益、独立库存池
-- 适用于 Cloudflare D1（SQLite）。本地测试用 node:sqlite 执行同一份 SQL。

CREATE TABLE IF NOT EXISTS store_orders (
  order_id TEXT PRIMARY KEY,
  query_token TEXT NOT NULL,
  sku_id TEXT NOT NULL,
  sku_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents > 0),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL DEFAULT 'CNY',
  kind TEXT NOT NULL CHECK (kind IN ('manual', 'online')),
  mode TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'PAID', 'CLOSED', 'REFUNDED')),
  fulfillment_status TEXT NOT NULL CHECK (
    fulfillment_status IN (
      'UNFULFILLED',
      'WAIT_RESTOCK',
      'PENDING_FULFILLMENT',
      'IN_PROGRESS',
      'COMPLETED',
      'AFTER_SALE',
      'REVOKED'
    )
  ),
  fulfillment_kind TEXT NOT NULL CHECK (fulfillment_kind IN ('membership_annual', 'voucher_topup', 'instant_code')),
  member_priced INTEGER NOT NULL DEFAULT 0,
  member_proof_order_id TEXT,
  contact TEXT NOT NULL DEFAULT '',
  request_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT,
  paid_at TEXT,
  paid_amount_cents INTEGER,
  trade_no TEXT,
  payment_confirmed_by TEXT,
  payment_confirmed_note TEXT,
  voucher_code TEXT,
  delivery_code TEXT,
  delivered_at TEXT,
  fulfillment_note TEXT,
  after_sale_at TEXT,
  refunded_amount_cents INTEGER NOT NULL DEFAULT 0,
  refunded_at TEXT,
  closed_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_store_orders_request_id
  ON store_orders(request_id) WHERE request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_store_orders_created
  ON store_orders(created_at DESC, order_id DESC);
CREATE INDEX IF NOT EXISTS ix_store_orders_status
  ON store_orders(status, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_store_orders_fulfillment
  ON store_orders(fulfillment_status, created_at DESC);

CREATE TABLE IF NOT EXISTS store_memberships (
  order_id TEXT PRIMARY KEY,
  sku_id TEXT NOT NULL DEFAULT 'store-pro',
  active INTEGER NOT NULL DEFAULT 1,
  starts_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  revoke_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_store_memberships_expires
  ON store_memberships(expires_at);

CREATE TABLE IF NOT EXISTS store_stock_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sku_id TEXT NOT NULL,
  code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'ALLOCATED')),
  order_id TEXT,
  allocation_id TEXT,
  purpose TEXT,
  allocated_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (sku_id, code)
);

CREATE INDEX IF NOT EXISTS ix_store_stock_available
  ON store_stock_codes(sku_id, status, id);
CREATE INDEX IF NOT EXISTS ix_store_stock_order
  ON store_stock_codes(order_id, status);

CREATE TABLE IF NOT EXISTS store_order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL,
  action TEXT NOT NULL,
  request_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL DEFAULT 'system',
  from_status TEXT,
  to_status TEXT,
  from_fulfillment TEXT,
  to_fulfillment TEXT,
  detail_json TEXT,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_store_events_request_id
  ON store_order_events(request_id) WHERE request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_store_events_order
  ON store_order_events(order_id, id);
