-- 0010: store accounts, sessions, cart, multi-item orders, product content and tutorials.
-- Blueprint v2 Stage 1 (chapter 3.1). Every statement is idempotent except ALTER TABLE ADD COLUMN
-- which SQLite runs only once per database (D1 applies each migration once).

-- 1) Store user accounts
CREATE TABLE IF NOT EXISTS store_users (
  user_id TEXT PRIMARY KEY,
  email_norm TEXT NOT NULL UNIQUE,
  email_raw TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_iterations INTEGER NOT NULL DEFAULT 100000,
  password_algo TEXT NOT NULL DEFAULT 'pbkdf2-sha256',
  display_name TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  email_verified INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0,1)),
  failed_login_count INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_store_users_status ON store_users(status, created_at);

-- 2) Login sessions (token stored as sha256 hash)
CREATE TABLE IF NOT EXISTS store_sessions (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revoked_at TEXT,
  ip_hash TEXT,
  ua_hash TEXT,
  FOREIGN KEY (user_id) REFERENCES store_users(user_id)
);
CREATE INDEX IF NOT EXISTS idx_store_sessions_user ON store_sessions(user_id, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_store_sessions_expires ON store_sessions(expires_at);

-- 3) Auth audit events
CREATE TABLE IF NOT EXISTS store_auth_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  user_id TEXT,
  email_norm_hash TEXT,
  ip_hash TEXT,
  detail_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_store_auth_events_created ON store_auth_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_store_auth_events_email ON store_auth_events(email_norm_hash, created_at DESC);

-- 4) Email verification codes (register / reset_password / claim_orders)
CREATE TABLE IF NOT EXISTS store_email_codes (
  id TEXT PRIMARY KEY,
  email_norm TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('register','reset_password','claim_orders')),
  code_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_store_email_codes_lookup ON store_email_codes(email_norm, purpose, created_at DESC);

-- 5) Server-side shopping cart (logged-in users only)
CREATE TABLE IF NOT EXISTS store_cart_items (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  sku_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity >= 1 AND quantity <= 20),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, sku_id),
  FOREIGN KEY (user_id) REFERENCES store_users(user_id)
);
CREATE INDEX IF NOT EXISTS idx_store_cart_items_user ON store_cart_items(user_id, updated_at DESC);

-- 6) Multi-item order lines (single-item orders also write one row)
CREATE TABLE IF NOT EXISTS store_order_items (
  order_id TEXT NOT NULL,
  line_no INTEGER NOT NULL,
  sku_id TEXT NOT NULL,
  spu_id TEXT,
  sku_name TEXT NOT NULL,
  spec_label TEXT,
  quantity INTEGER NOT NULL CHECK (quantity >= 1 AND quantity <= 20),
  unit_price_cents INTEGER NOT NULL,
  original_unit_price_cents INTEGER,
  member_priced INTEGER NOT NULL DEFAULT 0 CHECK (member_priced IN (0,1)),
  line_subtotal_cents INTEGER NOT NULL,
  line_discount_cents INTEGER NOT NULL DEFAULT 0,
  line_amount_cents INTEGER NOT NULL,
  fulfillment_kind TEXT,
  fulfillment_status TEXT NOT NULL DEFAULT 'UNFULFILLED'
    CHECK (fulfillment_status IN ('UNFULFILLED','WAIT_RESTOCK','PENDING_FULFILLMENT','IN_PROGRESS','COMPLETED','AFTER_SALE','REVOKED')),
  delivery_code TEXT,
  voucher_code TEXT,
  delivered_at TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (order_id, line_no),
  FOREIGN KEY (order_id) REFERENCES store_orders(order_id)
);
CREATE INDEX IF NOT EXISTS idx_store_order_items_sku ON store_order_items(sku_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_store_order_items_order ON store_order_items(order_id);

-- 7) Product extensions
ALTER TABLE store_products ADD COLUMN purchase_mode TEXT NOT NULL DEFAULT 'guest';
ALTER TABLE store_products ADD COLUMN delivery_label TEXT NOT NULL DEFAULT '';
ALTER TABLE store_products ADD COLUMN tutorial_slug TEXT;

-- 8) Product detail / usage content (1:1 with store_products)
CREATE TABLE IF NOT EXISTS store_product_content (
  sku_id TEXT PRIMARY KEY,
  detail_md TEXT NOT NULL DEFAULT '',
  usage_steps_json TEXT NOT NULL DEFAULT '[]',
  delivery_note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  FOREIGN KEY (sku_id) REFERENCES store_products(sku_id)
);

-- 9) Tutorials
CREATE TABLE IF NOT EXISTS store_tutorials (
  slug TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  content_md TEXT NOT NULL DEFAULT '',
  cover_url TEXT,
  related_skus_json TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 100,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_store_tutorials_active ON store_tutorials(active, sort_order, created_at DESC);

-- 10) Secure historical order claiming
ALTER TABLE store_order_access ADD COLUMN user_id TEXT;
ALTER TABLE store_order_access ADD COLUMN claim_source TEXT;
ALTER TABLE store_order_access ADD COLUMN claimed_at TEXT;
CREATE INDEX IF NOT EXISTS idx_store_order_access_user ON store_order_access(user_id, created_at DESC);

-- 11) Order header extras
ALTER TABLE store_orders ADD COLUMN item_count INTEGER NOT NULL DEFAULT 1;
ALTER TABLE store_orders ADD COLUMN checkout_source TEXT NOT NULL DEFAULT 'single';

-- 12) Default settings (idempotent)
INSERT OR IGNORE INTO store_settings (key, value_json, updated_at) VALUES
  ('store_accounts_enabled', 'true', datetime('now')),
  ('guest_checkout_enabled', 'true', datetime('now')),
  ('cart_max_skus', '20', datetime('now')),
  ('cart_max_qty_per_sku', '20', datetime('now')),
  ('store_tutorials_enabled', 'true', datetime('now')),
  ('member_quota_count_mode', '"order"', datetime('now'));
