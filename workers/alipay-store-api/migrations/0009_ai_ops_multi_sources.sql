-- Private operations data. No backfill: legacy sources materialize on first edit.
CREATE TABLE IF NOT EXISTS store_sku_sources (
  id TEXT PRIMARY KEY,
  sku_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 64),
  url TEXT NOT NULL DEFAULT '' CHECK(length(url) <= 500),
  cost_cents INTEGER NOT NULL DEFAULT 0 CHECK(cost_cents >= 0),
  priority INTEGER NOT NULL DEFAULT 100,
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK(is_primary IN (0,1)),
  stock_status TEXT NOT NULL DEFAULT 'in_stock' CHECK(stock_status IN ('in_stock','out_of_stock','disabled')),
  monitor_mode TEXT NOT NULL DEFAULT 'manual_feed' CHECK(monitor_mode IN ('api_poll','public_http','manual_feed')),
  monitor_config_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(monitor_config_json)),
  note TEXT NOT NULL DEFAULT '' CHECK(length(note) <= 300),
  last_checked_at TEXT,
  last_check_status TEXT NOT NULL DEFAULT '',
  last_check_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_store_sku_sources_sku
  ON store_sku_sources(sku_id, is_primary DESC, priority ASC, cost_cents ASC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_store_sku_sources_primary
  ON store_sku_sources(sku_id) WHERE is_primary = 1;

CREATE TABLE IF NOT EXISTS store_ai_audit_logs (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT UNIQUE,
  before_json TEXT NOT NULL DEFAULT '{}',
  after_json TEXT NOT NULL DEFAULT '{}',
  dry_run INTEGER NOT NULL DEFAULT 0 CHECK(dry_run IN (0,1)),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_store_ai_audit_created ON store_ai_audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS store_ai_approvals (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  summary TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','executed','failed')),
  reviewed_by TEXT NOT NULL DEFAULT '',
  reviewed_at TEXT,
  review_note TEXT NOT NULL DEFAULT '',
  result_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_store_ai_approvals_status ON store_ai_approvals(status, created_at DESC);

CREATE TABLE IF NOT EXISTS store_order_sourcing_actual (
  order_id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL DEFAULT '',
  source_name TEXT NOT NULL DEFAULT '',
  actual_cost_cents INTEGER NOT NULL DEFAULT 0 CHECK(actual_cost_cents >= 0),
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
