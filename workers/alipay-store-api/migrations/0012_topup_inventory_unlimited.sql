-- 0012: reclassify top-up (代充) products from card_pool to unlimited.
-- 0011 conservatively backfilled every non-membership product to card_pool.
-- Top-up services (voucher_topup, non-gift category) are fulfilled manually from
-- upstream suppliers and do not consume store_stock_codes, so they must be
-- unlimited to avoid false low-stock / sold-out signals.
-- Gift cards (category = 'gift') stay card_pool; products already set to
-- quota/unlimited by the owner are never overwritten. Fully idempotent.
UPDATE store_products
SET inventory_mode = 'unlimited',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE sku_id <> 'store-pro'
  AND COALESCE(fulfillment_kind, '') = 'voucher_topup'
  AND COALESCE(category, '') <> 'gift'
  AND inventory_mode = 'card_pool';
