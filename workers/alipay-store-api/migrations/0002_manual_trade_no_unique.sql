-- 人工核款流水号（trade_no）全局唯一，防止同一支付流水跨订单重复核账。
-- 仅约束人工订单：在线订单的 trade_no 由支付渠道异步写入，沿用各自回调幂等逻辑。
CREATE UNIQUE INDEX IF NOT EXISTS idx_store_orders_manual_trade_no
  ON store_orders(trade_no)
  WHERE kind = 'manual' AND trade_no IS NOT NULL AND trade_no <> '';
