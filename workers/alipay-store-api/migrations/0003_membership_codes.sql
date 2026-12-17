-- 主站会员激活卡密（自动签发 + /api/redeem 线上兑换 + 全额退款自动撤销）
-- 适用于 Cloudflare D1（SQLite）。本地测试用 node:sqlite 执行同一份 SQL。
-- 幂等设计：仅新增表与索引（IF NOT EXISTS），不修改既有 store_* 表，可安全用于
-- 全新建库（0001+0002+0003）与存量库升级（0001+0002 有数据 → 追加 0003，零数据丢失）。

CREATE TABLE IF NOT EXISTS membership_codes (
  -- 规范化后的激活卡密（trim + 大写），全局唯一主键
  code TEXT PRIMARY KEY,
  -- 签发该卡密的订单号；一单一码，重复通知 / 并发查单只返回同一张卡密
  order_id TEXT NOT NULL,
  sku_id TEXT NOT NULL,
  -- 权益档位：annual 年度会员 / lifetime 永久买断
  tier TEXT NOT NULL DEFAULT 'lifetime' CHECK (tier IN ('annual', 'lifetime')),
  -- 生命周期状态：ACTIVE 有效 / REVOKED 已撤销（全额退款）/ EXPIRED 已过期
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVOKED', 'EXPIRED')),
  -- 来源：auto CSPRNG 自动签发 / kv_stock 兼容消费人工预导入 KV 库存
  source TEXT NOT NULL DEFAULT 'auto' CHECK (source IN ('auto', 'kv_stock')),
  issued_at TEXT NOT NULL,
  -- 年度会员到期时间（ISO8601 UTC）；永久买断为 NULL
  expires_at TEXT,
  -- 首次成功兑换时间；跨设备/刷新重复兑换保持幂等回显，不覆盖首次时间
  redeemed_at TEXT,
  last_redeemed_at TEXT,
  redeem_count INTEGER NOT NULL DEFAULT 0 CHECK (redeem_count >= 0),
  revoked_at TEXT,
  revoke_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 一单一码：同一订单的重复通知 / 并发履约绝不签发第二张不同卡密
CREATE UNIQUE INDEX IF NOT EXISTS ux_membership_codes_order
  ON membership_codes(order_id);

-- 按状态 + 签发时间检索（运营核对 / 过期清理）
CREATE INDEX IF NOT EXISTS ix_membership_codes_status
  ON membership_codes(status, issued_at DESC);
