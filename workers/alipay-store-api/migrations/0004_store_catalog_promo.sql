-- 0004: 独立商店动态商品目录、优惠券、商店运营设置与订单扩展元数据
-- 全部使用 IF NOT EXISTS，保证全新库（0001+0002+0003+0004）与存量旧库（0001+0002+0003 -> 0004）无损、幂等升级。

CREATE TABLE IF NOT EXISTS store_products (
  sku_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'ai',
  badge TEXT NOT NULL DEFAULT '',
  promo_tag TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  features_json TEXT NOT NULL DEFAULT '[]',
  image_url TEXT NOT NULL DEFAULT '',
  price_cents INTEGER NOT NULL,
  member_price_cents INTEGER NOT NULL DEFAULT 0,
  original_price_cents INTEGER NOT NULL DEFAULT 0,
  checkout_mode TEXT NOT NULL DEFAULT 'manual' CHECK (checkout_mode IN ('online', 'manual', 'inquiry')),
  fulfillment_kind TEXT NOT NULL DEFAULT 'voucher_topup' CHECK (fulfillment_kind IN ('voucher_topup', 'membership_annual', 'manual_service', 'bundle_pro_plus_sku')),
  bundle_target_sku TEXT NOT NULL DEFAULT '',
  requires_account_input INTEGER NOT NULL DEFAULT 0,
  account_input_label TEXT NOT NULL DEFAULT '',
  stock_threshold INTEGER NOT NULL DEFAULT 5,
  sort_order INTEGER NOT NULL DEFAULT 100,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_store_products_active_sort ON store_products(active, sort_order, created_at);
CREATE INDEX IF NOT EXISTS idx_store_products_category ON store_products(category);

CREATE TABLE IF NOT EXISTS store_coupons (
  code TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  discount_type TEXT NOT NULL CHECK (discount_type IN ('fixed_cents', 'percent')),
  discount_value INTEGER NOT NULL,
  min_amount_cents INTEGER NOT NULL DEFAULT 0,
  applicable_skus_json TEXT,
  max_uses INTEGER NOT NULL DEFAULT 0,
  used_count INTEGER NOT NULL DEFAULT 0,
  starts_at TEXT,
  expires_at TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_store_coupons_active ON store_coupons(active);

CREATE TABLE IF NOT EXISTS store_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 订单扩展元数据：避免重建存量 store_orders（fulfillment_kind 旧 CHECK 仅允许旧三种）即可保存
-- 新履约类型、优惠券抵扣、小计与下单账号信息，老订单无记录时回退到 store_orders 原字段。
CREATE TABLE IF NOT EXISTS store_order_meta (
  order_id TEXT PRIMARY KEY,
  fulfillment_kind TEXT NOT NULL DEFAULT '',
  bundle_target_sku TEXT NOT NULL DEFAULT '',
  subtotal_cents INTEGER NOT NULL DEFAULT 0,
  discount_cents INTEGER NOT NULL DEFAULT 0,
  coupon_code TEXT NOT NULL DEFAULT '',
  account_info TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_store_order_meta_coupon ON store_order_meta(coupon_code);

-- 控制台显式保存/下架过的商品覆盖标记：显式保存后 checkout_mode 以 D1 为权威；
-- 自动种子行在旧白名单环境下继续遵循 STORE_ONLINE_CONFIRMED_SKUS 兼容行为。
CREATE TABLE IF NOT EXISTS store_product_overrides (
  sku_id TEXT PRIMARY KEY,
  updated_at TEXT NOT NULL
);
