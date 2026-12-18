-- 0007_spu_multi_sku.sql
-- 商店 SPU + 多规格 SKU 架构升级（item 40）：
--   - 不改动 store_products / store_orders 既有列，仅新增 SPU 分组与 SKU 映射两张附属表，
--     对存量 7 个商品与 11 笔历史订单完全无损、向后兼容；
--   - 全部表/索引使用 IF NOT EXISTS，无 ALTER TABLE、无任何破坏性语句，可重复执行（幂等）；
--   - store_spu_groups：SPU 公共展示信息（标题/副标题/说明/分类/图片/标签/促销角标/排序），
--     某字段为空字符串时由接口回退取默认 SKU 的同名字段；
--   - store_sku_spu_map：SKU 归属的 SPU、规格名、规格排序、是否默认规格；
--     未在映射表中的存量商品自动视为独立单规格 SPU（spuId = skuId、specLabel = ''、
--     specSortOrder = sortOrder、isDefaultSpec = true），无需回填数据。

CREATE TABLE IF NOT EXISTS store_spu_groups (
  spu_id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  subtitle TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL DEFAULT '',
  badge TEXT NOT NULL DEFAULT '',
  promo_tag TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS store_sku_spu_map (
  sku_id TEXT PRIMARY KEY NOT NULL,
  spu_id TEXT NOT NULL,
  spec_label TEXT NOT NULL DEFAULT '',
  spec_sort_order INTEGER NOT NULL DEFAULT 100,
  is_default_spec INTEGER NOT NULL DEFAULT 0 CHECK (is_default_spec IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_store_sku_spu_map_spu
  ON store_sku_spu_map(spu_id, spec_sort_order, sku_id);
