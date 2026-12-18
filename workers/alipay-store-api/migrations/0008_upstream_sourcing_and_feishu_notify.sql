-- 0008_upstream_sourcing_and_feishu_notify.sql
-- 独立商店后台：上游采购链接与拿货成本（store_sku_sourcing）+ 飞书推送幂等日志（store_notify_logs）
-- ---------------------------------------------------------------------------
-- 设计约束：
--   1. 100% 幂等：仅 CREATE TABLE / CREATE INDEX IF NOT EXISTS，绝不 ALTER/DROP/DELETE 既有表；
--   2. 不改动 0001~0007 既有 15 张应用表的任何列与数据；
--   3. store_sku_sourcing 仅后台可见，绝不进入公开目录 / 查单 / 会员校验等公开接口；
--   4. store_notify_logs.dedup_key 唯一约束是飞书推送幂等去重的最后一道防线；
--   5. 推送配置存放于既有 store_settings 表（key = 'feishu_notify_config'），不新增配置表。

CREATE TABLE IF NOT EXISTS store_sku_sourcing (
  sku_id TEXT PRIMARY KEY,
  upstream_url TEXT NOT NULL DEFAULT '',
  upstream_name TEXT NOT NULL DEFAULT '',
  cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (cost_cents >= 0),
  sourcing_note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS store_notify_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dedup_key TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  order_id TEXT NOT NULL DEFAULT '',
  sku_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  http_status INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_store_notify_logs_created
  ON store_notify_logs(created_at DESC);
