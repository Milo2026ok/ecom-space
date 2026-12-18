-- 0006_member_quota_and_checkout.sql
-- 商店会员下单额度与合并开通会员（商品会员价 + 年卡）支持：
--   - 不改动 store_orders / store_memberships 既有列，仅新增附属表、索引与默认设置，
--     对存量库（线上已有订单/会员/设置）完全无损、向后兼容；
--   - 全部表/索引使用 IF NOT EXISTS，设置使用 INSERT OR IGNORE，可重复执行（幂等）；
--   - store_order_member_pricing 逐单记录：
--       member_pricing_applied    本单是否实际按会员价成交（0/1）
--       membership_id             计入额度的会员周期 ID（store_memberships.order_id；
--                                 合并开通会员的订单在支付成功后即为本单 order_id）
--       bundle_membership_included 本单是否包含“顺手开通年度会员”加购（0/1）
--       quota_fallback_reason     有效会员超限回退非会员价时的原因（monthly_limit/annual_limit）
--   - 额度统计仅认 store_order_member_pricing.member_pricing_applied = 1 且订单状态为
--     PENDING / PAID 的商品订单（store-pro 会员开通单本身始终排除）；
--   - 索引覆盖按 membership_id 统计月度/年度额度、按 contact + created_at 查单与会员状态筛选。

CREATE TABLE IF NOT EXISTS store_order_member_pricing (
  order_id TEXT PRIMARY KEY NOT NULL,
  member_pricing_applied INTEGER NOT NULL DEFAULT 0 CHECK (member_pricing_applied IN (0, 1)),
  membership_id TEXT,
  bundle_membership_included INTEGER NOT NULL DEFAULT 0 CHECK (bundle_membership_included IN (0, 1)),
  quota_fallback_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_store_order_member_pricing_membership
  ON store_order_member_pricing(membership_id, member_pricing_applied, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_store_order_member_pricing_applied
  ON store_order_member_pricing(member_pricing_applied, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_store_orders_contact_created
  ON store_orders(contact, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_store_memberships_status_expires
  ON store_memberships(active, revoked_at, expires_at);

INSERT OR IGNORE INTO store_settings (key, value_json, updated_at)
VALUES ('member_monthly_order_limit', '3', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

INSERT OR IGNORE INTO store_settings (key, value_json, updated_at)
VALUES ('member_annual_order_limit', '18', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
