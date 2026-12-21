-- 0011: inventory mode / service quota / quota reservations, AI store-manager heartbeats.
-- Stage 1 backend upgrade. Every statement is idempotent except ALTER TABLE ADD COLUMN
-- which SQLite runs only once per database (D1 applies each migration once).

-- 1) Product inventory model
ALTER TABLE store_products ADD COLUMN inventory_mode TEXT NOT NULL DEFAULT 'unlimited';
ALTER TABLE store_products ADD COLUMN service_quota INTEGER NOT NULL DEFAULT 0;

-- 2) Backfill existing products (repeatable, safe on 0001-0010 data):
--    - store-pro / membership / bundle membership -> unlimited (no card pool deduction)
--    - gift-card, instant_code and voucher/manual top-up products -> card_pool
--      (the pre-0011 allocation model explicitly deducted store_stock_codes for them,
--       so keeping card_pool preserves existing stock/fulfillment semantics)
UPDATE store_products
SET inventory_mode = 'unlimited'
WHERE sku_id = 'store-pro'
   OR COALESCE(fulfillment_kind, '') IN ('membership_annual', 'bundle_pro_plus_sku');

UPDATE store_products
SET inventory_mode = 'card_pool'
WHERE sku_id <> 'store-pro'
  AND COALESCE(fulfillment_kind, '') NOT IN ('membership_annual', 'bundle_pro_plus_sku');

-- 3) Quota reservation ledger (idempotent order lock / payment commit / cancel-refund release)
CREATE TABLE IF NOT EXISTS store_product_quota_reservations (
  order_id TEXT NOT NULL,
  sku_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity >= 1),
  status TEXT NOT NULL DEFAULT 'RESERVED'
    CHECK (status IN ('RESERVED', 'COMMITTED', 'RELEASED')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (order_id, sku_id)
);
CREATE INDEX IF NOT EXISTS idx_store_quota_reservations_sku
  ON store_product_quota_reservations(sku_id, status);
CREATE INDEX IF NOT EXISTS idx_store_quota_reservations_status
  ON store_product_quota_reservations(status, updated_at);

-- 4) Atomic guard table for conditional batch statements (CHECK id = 0 trips on oversell).
CREATE TABLE IF NOT EXISTS store_inventory_guards (
  id INTEGER PRIMARY KEY CHECK (id = 0),
  reason TEXT NOT NULL DEFAULT ''
);

-- 5) Cloud store-manager heartbeat registry
CREATE TABLE IF NOT EXISTS ai_agent_heartbeats (
  actor TEXT PRIMARY KEY,
  last_heartbeat_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'online',
  meta_json TEXT NOT NULL DEFAULT '{}',
  timeout_minutes INTEGER NOT NULL DEFAULT 90,
  alert_enabled INTEGER NOT NULL DEFAULT 1 CHECK (alert_enabled IN (0, 1)),
  alerted_at TEXT,
  alert_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_agent_heartbeats_last
  ON ai_agent_heartbeats(last_heartbeat_at);

-- 6) Default settings (idempotent)
INSERT OR IGNORE INTO store_settings (key, value_json, updated_at) VALUES
  ('low_stock_threshold', '5', datetime('now'));
