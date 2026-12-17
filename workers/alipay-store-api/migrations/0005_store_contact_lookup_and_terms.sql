-- 0005_store_contact_lookup_and_terms.sql
-- 商店订单查单凭据表：按邮箱/QQ + 自设查单密码找回订单与会员权益。
-- 说明：
--   - 不改动 store_orders 表结构，仅新增附属表与索引，支持存量库无损升级；
--   - 全部语句使用 IF NOT EXISTS，可重复执行（幂等）；
--   - 仅保存查单密码的随机盐与 PBKDF2-SHA256 哈希，绝不保存明文密码；
--   - buyer_contact_norm 为规范化联系人（email:<小写邮箱> / qq:<5-12位数字>）；
--   - buyer_contact_raw 为清洗后的原始联系人展示值（≤120 字符）。
CREATE TABLE IF NOT EXISTS store_order_access (
  order_id TEXT PRIMARY KEY NOT NULL,
  buyer_contact_norm TEXT NOT NULL,
  buyer_contact_raw TEXT NOT NULL,
  pin_salt TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_store_order_access_contact
  ON store_order_access(buyer_contact_norm, created_at DESC);
