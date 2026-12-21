/**
 * 独立商店动态目录 / 优惠券 / 运营设置 / 媒体库模块（0004_store_catalog_promo.sql）
 * ---------------------------------------------------------------------------
 * 职责：
 *  - D1 动态商品 CRUD / 自动幂等种入 7 个商店默认商品 / 公开目录
 *  - 优惠券 CRUD、试算、下单核销（原子防超发）与失败回补
 *  - 运营设置（促销横幅 / 客服微信 / 售后说明 / 销量与低库存展示开关）
 *  - 图片上传（严格文件头魔数白名单，禁止 SVG/HTML，≤1.5MB）与公开安全读取
 *  - 订单扩展元数据（store_order_meta）读写与履约类型映射
 *  - 管理端全部接口处理函数（鉴权 / 同源校验 / 限流由 index.ts 路由层统一执行）
 *
 * 注意：本模块不 import store.ts，避免循环依赖；订单流程需要的动态商品、优惠券、
 * 元数据辅助函数由 store.ts 从这里引入。
 */

import type { D1PreparedStatement, Env, KVNamespace } from './types.ts';
import { DEFAULT_CATALOG, formatCents, parseAmountToCents, sanitizeText } from './catalog.ts';
import { ApiError } from './errors.ts';
import { hasOps } from './ai-data.ts';
import {
  buildSourcingUpsertStmt,
  computeProductMargin,
  getSourcingForSku,
  isSourcingSchemaReady,
  loadSourcingMap,
  parseSourcingPatch,
  requireSourcingSchema,
  sourcingView,
  type SkuSourcing,
} from './sourcing.ts';
import {
  hasMemberContactCredential,
  requireOrderAccessSchema,
  resolveMembershipByContactPin,
} from './store-access.ts';
import {
  computeMemberQuota,
  DEFAULT_MEMBER_ANNUAL_ORDER_LIMIT,
  DEFAULT_MEMBER_MONTHLY_ORDER_LIMIT,
  MAX_MEMBER_ORDER_LIMIT,
  quotaFallbackReasonFromQuota,
  SETTING_KEY_MEMBER_ANNUAL_LIMIT,
  SETTING_KEY_MEMBER_MONTHLY_LIMIT,
  type MemberQuotaSummary,
  type QuotaFallbackReason,
} from './member-quota.ts';
import { isProductContentSchemaReady, isProductV2ColumnsReady } from './store-v2-schema.ts';
import { loadTutorialCatalogIndex, TUTORIAL_SLUG_PATTERN, type TutorialCatalogIndex } from './tutorials.ts';
import { getStoreCookieMode, isAccountsEnabled } from './accounts.ts';
import {
  computeInventoryView,
  inferInventoryMode,
  INVENTORY_MODES,
  isInventoryMode,
  isInventorySchemaReady,
  normalizeInventoryMode,
  normalizeServiceQuota,
  type InventoryMode,
} from './inventory.ts';

/* -------------------------------------------------------------------------- */
/* 常量与类型                                                                  */
/* -------------------------------------------------------------------------- */

export type DynamicCheckoutMode = 'online' | 'manual' | 'inquiry';
export type DynamicFulfillmentKind =
  | 'voucher_topup'
  | 'membership_annual'
  | 'manual_service'
  | 'bundle_pro_plus_sku';

export type LegacyFulfillmentKind = 'membership_annual' | 'voucher_topup' | 'instant_code';
export type EffectiveFulfillmentKind = LegacyFulfillmentKind | DynamicFulfillmentKind;

export interface StoreProductRow {
  sku_id: string;
  name: string;
  subtitle: string;
  category: string;
  badge: string;
  promo_tag: string;
  description: string;
  features_json: string;
  image_url: string;
  price_cents: number;
  member_price_cents: number;
  original_price_cents: number;
  checkout_mode: DynamicCheckoutMode;
  fulfillment_kind: DynamicFulfillmentKind;
  bundle_target_sku: string;
  requires_account_input: number;
  account_input_label: string;
  stock_threshold: number;
  sort_order: number;
  active: number;
  created_at: string;
  updated_at: string;
  /** 0010 新增列（旧库可能不存在） */
  purchase_mode?: string | null;
  delivery_label?: string | null;
  tutorial_slug?: string | null;
  /** 0011 新增列（旧库可能不存在） */
  inventory_mode?: string | null;
  service_quota?: number | null;
}

export interface DynamicProduct extends StoreProductRow {
  /** 是否由管理端显式保存/创建过（显式保存后 D1 checkout_mode 为权威） */
  explicit: boolean;
}

/** 0007 store_spu_groups：SPU 公共展示信息（空字段由接口回退到默认 SKU） */
export interface StoreSpuGroupRow {
  spu_id: string;
  title: string;
  subtitle: string;
  description: string;
  category: string;
  image_url: string;
  badge: string;
  promo_tag: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

/** 0007 store_sku_spu_map：SKU 归属的 SPU / 规格名 / 规格排序 / 默认规格标记 */
export interface StoreSkuSpuMapRow {
  sku_id: string;
  spu_id: string;
  spec_label: string;
  spec_sort_order: number;
  is_default_spec: number;
  created_at: string;
  updated_at: string;
}

/** 单个 SKU 的有效 SPU 归属（无映射表的存量商品按独立单规格 SPU 处理） */
export interface EffectiveSpuInfo {
  spuId: string;
  specLabel: string;
  specSortOrder: number;
  isDefaultSpec: boolean;
}

export interface StoreCouponRow {
  code: string;
  title: string;
  discount_type: 'fixed_cents' | 'percent';
  discount_value: number;
  min_amount_cents: number;
  applicable_skus_json: string | null;
  max_uses: number;
  used_count: number;
  starts_at: string | null;
  expires_at: string | null;
  active: number;
  created_at: string;
  updated_at: string;
}

export interface StoreOrderMeta {
  orderId: string;
  fulfillmentKind: string;
  bundleTargetSku: string;
  subtotalCents: number;
  discountCents: number;
  couponCode: string;
  accountInfo: string;
}

export interface PromoBannerSettings {
  enabled: boolean;
  text: string;
  endsAt: string;
  ctaText: string;
  ctaSku: string;
}

export interface StoreSettings {
  promoBanner: PromoBannerSettings;
  contactWechat: string;
  afterSaleNotice: string;
  showSoldCount: boolean;
  showLowStockBadge: boolean;
  termsTitle: string;
  termsContent: string;
  memberMonthlyOrderLimit: number;
  memberAnnualOrderLimit: number;
}

export const PRODUCT_SKU_PATTERN = /^[a-z0-9][a-z0-9-]{1,47}$/;
export const SPU_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const COUPON_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{2,31}$/;
export const MEDIA_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
export const STORE_PRO_SKU_ID = 'store-pro';
export const MAX_SPEC_LABEL_LENGTH = 32;
export const MAX_SPEC_SORT_ORDER = 99999;
const DEFAULT_SPEC_SORT_ORDER = 100;
export const MAX_MEDIA_BYTES = 1.5 * 1024 * 1024;
const MAX_MEDIA_JSON_CHARS = 3 * 1024 * 1024;
const MAX_FEATURES_ITEMS = 20;
const MAX_FEATURES_LENGTH = 80;
const MAX_IMAGE_URL_LENGTH = 2048;
const MAX_ACCOUNT_INFO_LENGTH = 200;

const VALID_CHECKOUT_MODES: DynamicCheckoutMode[] = ['online', 'manual', 'inquiry'];
const VALID_FULFILLMENT_KINDS: DynamicFulfillmentKind[] = [
  'voucher_topup',
  'membership_annual',
  'manual_service',
  'bundle_pro_plus_sku',
];

const SETTINGS_KEYS = {
  promoBanner: 'promo_banner',
  contactWechat: 'contact_wechat',
  afterSaleNotice: 'after_sale_notice',
  showSoldCount: 'show_sold_count',
  showLowStockBadge: 'show_low_stock_badge',
  termsTitle: 'terms_title',
  termsContent: 'terms_content',
  memberMonthlyOrderLimit: SETTING_KEY_MEMBER_MONTHLY_LIMIT,
  memberAnnualOrderLimit: SETTING_KEY_MEMBER_ANNUAL_LIMIT,
} as const;

export const DEFAULT_TERMS_TITLE = '商店会员权益与售后保障说明';

export const DEFAULT_TERMS_CONTENT =
  '欢迎使用本商店。为保障您的会员权益与售后体验，请在购买前仔细阅读以下说明：\n' +
  '1. 商店会员权益（¥99/年）：自付款开通之日起 365 天内有效，享全店商品会员专享价、优先稳妥渠道与专属售后保障；到期前可按年续费。每个年度会员每月限享会员权益订单 3 单，全年上限 18 单，超限后仍可正常下单并自动按非会员价结算；商店会员权益仅限本人合理自用，禁止共享或用于商业代购，违规平台有权收回权益。\n' +
  '2. 会员专属售后保障（除 Claude 外）：仅限有效期内「商店会员权益」会员，在正常使用前提下，除 Claude 相关商品外：下单 7 天内（自下单付款起算 7×24 小时内）出现渠道异常，支持全额退款；超过 7 天出现渠道异常，根据订单下单时间按剩余未使用天数比例折算退款（单笔退款上限不超过该笔订单实付金额）。\n' +
  '3. Claude 商品特别说明：受上游平台风控策略限制，Claude 相关商品不适用上述 7 天全额退款及超过 7 天按剩余时间比例退款条款，具体售后口径以商品详情及客服人工核对为准。\n' +
  '4. 正常使用前提与不适用情形：上述保障仅适用于合规个人正常自用引发的渠道端异常；因多人共享账号、违反官方服务条款、滥用/违规脚本或高危节点触发封号，或拒绝配合提供异常截图/录屏核验的情形，不适用本保障。\n' +
  '5. 订单查询与售后申请方式：本商店不在用户浏览器本地保存订单与卡密，请务必在下单时填写本人常用邮箱或 QQ 号并牢记自设的 4–6 位查单密码；随时可在商店页凭「邮箱/QQ 号 + 查单密码」查询名下订单、卡密与会员到期日。申请售后请携带订单号联系页面公示客服微信处理。';

export const DEFAULT_SETTINGS: StoreSettings = {
  promoBanner: { enabled: false, text: '', endsAt: '', ctaText: '', ctaSku: '' },
  contactWechat: 'zhangfacai_ecom',
  afterSaleNotice:
    '商店会员权益（¥99/年）：除 Claude 外，正常使用下单 7 天内异常退全款，超过 7 天根据订单时间按剩余使用时间比例退款，具体以 /store/terms/ 说明为准。',
  showSoldCount: false,
  showLowStockBadge: true,
  termsTitle: DEFAULT_TERMS_TITLE,
  termsContent: DEFAULT_TERMS_CONTENT,
  memberMonthlyOrderLimit: DEFAULT_MEMBER_MONTHLY_ORDER_LIMIT,
  memberAnnualOrderLimit: DEFAULT_MEMBER_ANNUAL_ORDER_LIMIT,
};

interface SeedProductDef {
  skuId: string;
  category: string;
  checkoutMode: DynamicCheckoutMode;
  fulfillmentKind: DynamicFulfillmentKind;
  requiresAccountInput: number;
  accountInputLabel: string;
  priceCents: number;
  memberPriceCents: number;
  originalPriceCents: number;
  sortOrder: number;
  stockThreshold: number;
}

const SEED_PRODUCT_DEFS: SeedProductDef[] = [
  {
    skuId: 'store-pro',
    category: 'membership',
    checkoutMode: 'online',
    fulfillmentKind: 'membership_annual',
    requiresAccountInput: 0,
    accountInputLabel: '',
    priceCents: 9900,
    memberPriceCents: 9900,
    originalPriceCents: 19900,
    sortOrder: 10,
    stockThreshold: 5,
  },
  {
    skuId: 'chatgpt-plus',
    category: 'ai',
    checkoutMode: 'manual',
    fulfillmentKind: 'voucher_topup',
    requiresAccountInput: 1,
    accountInputLabel: '代充账号 / 官方链接',
    priceCents: 16800,
    memberPriceCents: 13800,
    originalPriceCents: 0,
    sortOrder: 20,
    stockThreshold: 5,
  },
  {
    skuId: 'claude-pro',
    category: 'ai',
    checkoutMode: 'manual',
    fulfillmentKind: 'voucher_topup',
    requiresAccountInput: 1,
    accountInputLabel: '代充账号 / 官方链接',
    priceCents: 18000,
    memberPriceCents: 14800,
    originalPriceCents: 0,
    sortOrder: 30,
    stockThreshold: 5,
  },
  {
    skuId: 'cursor-pro',
    category: 'ai',
    checkoutMode: 'manual',
    fulfillmentKind: 'voucher_topup',
    requiresAccountInput: 1,
    accountInputLabel: '代充账号 / 官方链接',
    priceCents: 14000,
    memberPriceCents: 11800,
    originalPriceCents: 0,
    sortOrder: 40,
    stockThreshold: 5,
  },
  {
    skuId: 'cloud-api',
    category: 'other',
    checkoutMode: 'manual',
    fulfillmentKind: 'voucher_topup',
    requiresAccountInput: 1,
    accountInputLabel: '代充账号 / 官方链接',
    priceCents: 12900,
    memberPriceCents: 9900,
    originalPriceCents: 0,
    sortOrder: 50,
    stockThreshold: 5,
  },
  {
    skuId: 'us-apple-gift',
    category: 'gift',
    checkoutMode: 'inquiry',
    fulfillmentKind: 'voucher_topup',
    requiresAccountInput: 0,
    accountInputLabel: '',
    priceCents: 8800,
    memberPriceCents: 7500,
    originalPriceCents: 0,
    sortOrder: 60,
    stockThreshold: 5,
  },
  {
    skuId: 'hk-apple-gift',
    category: 'gift',
    checkoutMode: 'inquiry',
    fulfillmentKind: 'voucher_topup',
    requiresAccountInput: 0,
    accountInputLabel: '',
    priceCents: 9200,
    memberPriceCents: 7800,
    originalPriceCents: 0,
    sortOrder: 70,
    stockThreshold: 5,
  },
];

/* -------------------------------------------------------------------------- */
/* 基础工具                                                                    */
/* -------------------------------------------------------------------------- */

function normalizeBind(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

function isStoreDbEnabledLocal(env: Env): boolean {
  return Boolean(env && env.STORE_DB && typeof env.STORE_DB.prepare === 'function');
}

function isPublicOnlineFlagOn(env: Env): boolean {
  return String(env?.PUBLIC_STORE_ONLINE_ENABLED ?? '').trim().toLowerCase() === 'true';
}

function centsToYuan(cents: number): number {
  return Math.round(Number(cents) || 0) / 100;
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function parseJsonSafe(text: unknown, fallback: unknown): unknown {
  if (typeof text !== 'string' || !text.trim()) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function changesOf(result: { meta?: { changes?: number } } | undefined): number {
  return Number(result?.meta?.changes ?? 0);
}

async function dbAllLocal<T>(env: Env, sql: string, ...params: unknown[]): Promise<T[]> {
  const db = env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') return [];
  const result = await db
    .prepare(sql)
    .bind(...params.map(normalizeBind))
    .all<T>();
  return Array.isArray(result?.results) ? result.results : [];
}

async function dbFirstLocal<T>(env: Env, sql: string, ...params: unknown[]): Promise<T | null> {
  const db = env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') return null;
  return (await db
    .prepare(sql)
    .bind(...params.map(normalizeBind))
    .first<T>()) ?? null;
}

async function dbRunLocal(env: Env, sql: string, ...params: unknown[]): Promise<{ meta?: { changes?: number } }> {
  const db = env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') {
    throw new ApiError(500, 'STORE_NOT_CONFIGURED', '服务端未绑定 D1 数据库 STORE_DB');
  }
  return db
    .prepare(sql)
    .bind(...params.map(normalizeBind))
    .run();
}

function prepareLocal(env: Env, sql: string, ...params: unknown[]): D1PreparedStatement {
  const db = env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') {
    throw new ApiError(500, 'STORE_NOT_CONFIGURED', '服务端未绑定 D1 数据库 STORE_DB');
  }
  return db.prepare(sql).bind(...params.map(normalizeBind));
}

/* -------------------------------------------------------------------------- */
/* 0004 表结构就绪检测（兼容只跑 0001–0003 的旧测试库）                          */
/* -------------------------------------------------------------------------- */

const schemaReadyCache = new WeakMap<object, boolean>();

export async function isCatalogSchemaReady(env: Env): Promise<boolean> {
  const db = env && env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') return false;
  if (schemaReadyCache.get(db as unknown as object)) return true;
  try {
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS total FROM sqlite_master
         WHERE type = 'table' AND name IN
           ('store_products','store_coupons','store_settings','store_order_meta','store_product_overrides')`
      )
      .bind()
      .first<{ total: number }>();
    const ok = Number(row?.total ?? 0) >= 5;
    if (ok) schemaReadyCache.set(db as unknown as object, true);
    return ok;
  } catch {
    return false;
  }
}

export async function requireCatalogSchema(env: Env): Promise<void> {
  if (!isStoreDbEnabledLocal(env)) {
    throw new ApiError(500, 'STORE_NOT_CONFIGURED', '服务端未绑定 D1 数据库 STORE_DB');
  }
  if (!(await isCatalogSchemaReady(env))) {
    throw new ApiError(
      503,
      'STORE_SCHEMA_NOT_READY',
      '商店目录数据库尚未迁移（请先应用 0004_store_catalog_promo.sql）'
    );
  }
}

/* -------------------------------------------------------------------------- */
/* 0007 SPU 多规格表结构就绪检测（兼容只跑 0001–0006 的旧库/测试库）              */
/* -------------------------------------------------------------------------- */

const spuSchemaReadyCache = new WeakMap<object, boolean>();

export async function isSpuSchemaReady(env: Env): Promise<boolean> {
  const db = env && env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') return false;
  if (spuSchemaReadyCache.get(db as unknown as object)) return true;
  try {
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS total FROM sqlite_master
         WHERE type = 'table' AND name IN ('store_spu_groups','store_sku_spu_map')`
      )
      .bind()
      .first<{ total: number }>();
    const ok = Number(row?.total ?? 0) >= 2;
    if (ok) spuSchemaReadyCache.set(db as unknown as object, true);
    return ok;
  } catch {
    return false;
  }
}

export async function requireSpuSchema(env: Env): Promise<void> {
  if (!isStoreDbEnabledLocal(env)) {
    throw new ApiError(500, 'STORE_NOT_CONFIGURED', '服务端未绑定 D1 数据库 STORE_DB');
  }
  if (!(await isSpuSchemaReady(env))) {
    throw new ApiError(
      503,
      'SPU_SCHEMA_NOT_READY',
      '商店多规格数据库尚未迁移（请先应用 0007_spu_multi_sku.sql）'
    );
  }
}

/* -------------------------------------------------------------------------- */
/* 幂等种子                                                                    */
/* -------------------------------------------------------------------------- */

async function insertSettingDefault(env: Env, key: string, value: unknown, nowIso: string): Promise<void> {
  await dbRunLocal(
    env,
    'INSERT OR IGNORE INTO store_settings (key, value_json, updated_at) VALUES (?, ?, ?)',
    key,
    JSON.stringify(value),
    nowIso
  );
}

/**
 * 首次读取 / 管理端查询时自动幂等种入：
 * - store_products 表为空时插入 7 个默认商店商品（INSERT OR IGNORE）
 * - store_settings 缺失的键插入默认值（INSERT OR IGNORE，不覆盖已保存设置）
 */
export async function ensureCatalogSeeded(env: Env): Promise<void> {
  if (!(await isCatalogSchemaReady(env))) return;
  const nowIso = new Date().toISOString();
  try {
    const countRow = await dbFirstLocal<{ total: number }>(
      env,
      'SELECT COUNT(*) AS total FROM store_products'
    );
    if (Number(countRow?.total ?? 0) === 0) {
      const baseById = new Map(DEFAULT_CATALOG.map((item) => [item.skuId, item]));
      const hasConfirmedEnv = env.STORE_ONLINE_CONFIRMED_SKUS !== undefined;
      const confirmedSkus = new Set<string>();
      if (hasConfirmedEnv) {
        const rawConfirmed = String(env.STORE_ONLINE_CONFIRMED_SKUS ?? '');
        for (const item of rawConfirmed.split(',')) {
          const value = item.trim();
          if (value && value !== '*') confirmedSkus.add(value);
        }
      }
      for (const def of SEED_PRODUCT_DEFS) {
        const base = baseById.get(def.skuId);
        const name = sanitizeText(base?.name ?? def.skuId, 120) || def.skuId;
        const subtitle = sanitizeText(base?.spec ?? '', 160);
        const description = sanitizeText(base?.description ?? '', 5000);
        const badges = Array.isArray(base?.badges)
          ? base!.badges!.filter((item): item is string => typeof item === 'string').map((item) => sanitizeText(item, 60)).filter(Boolean)
          : [];
        const badge = sanitizeText(badges[0] ?? '', 60);
        // 默认 seed 尊重显式 STORE_ONLINE_CONFIRMED_SKUS：仅确认清单内商品初始化 online，其余 manual；
        // 询价礼卡始终 inquiry；管理端显式保存商品后以 D1 记录为权威。
        let checkoutMode = def.checkoutMode;
        if (hasConfirmedEnv) {
          checkoutMode =
            def.checkoutMode === 'inquiry' ? 'inquiry' : confirmedSkus.has(def.skuId) ? 'online' : 'manual';
        }
        const inventoryReady = await isInventorySchemaReady(env);
        const seedMode = inferInventoryMode({
          sku_id: def.skuId,
          category: def.category,
          fulfillment_kind: def.fulfillmentKind,
        });
        await dbRunLocal(
          env,
          inventoryReady
            ? `INSERT OR IGNORE INTO store_products
                (sku_id, name, subtitle, category, badge, promo_tag, description, features_json, image_url,
                 price_cents, member_price_cents, original_price_cents, checkout_mode, fulfillment_kind,
                 bundle_target_sku, requires_account_input, account_input_label, stock_threshold,
                 sort_order, active, created_at, updated_at, inventory_mode, service_quota)
               VALUES (?, ?, ?, ?, ?, '', ?, ?, '', ?, ?, ?, ?, ?, '', ?, ?, ?, ?, 1, ?, ?, ?, 0)`
            : `INSERT OR IGNORE INTO store_products
                (sku_id, name, subtitle, category, badge, promo_tag, description, features_json, image_url,
                 price_cents, member_price_cents, original_price_cents, checkout_mode, fulfillment_kind,
                 bundle_target_sku, requires_account_input, account_input_label, stock_threshold,
                 sort_order, active, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, '', ?, ?, '', ?, ?, ?, ?, ?, '', ?, ?, ?, ?, 1, ?, ?)`,
          def.skuId,
          name,
          subtitle,
          def.category,
          badge,
          description,
          JSON.stringify(badges),
          def.priceCents,
          def.memberPriceCents,
          def.originalPriceCents,
          checkoutMode,
          def.fulfillmentKind,
          def.requiresAccountInput,
          def.accountInputLabel,
          def.stockThreshold,
          def.sortOrder,
          nowIso,
          nowIso,
          ...(inventoryReady ? [seedMode] : [])
        );
      }
    }
    await insertSettingDefault(env, SETTINGS_KEYS.promoBanner, DEFAULT_SETTINGS.promoBanner, nowIso);
    await insertSettingDefault(env, SETTINGS_KEYS.contactWechat, DEFAULT_SETTINGS.contactWechat, nowIso);
    await insertSettingDefault(env, SETTINGS_KEYS.afterSaleNotice, DEFAULT_SETTINGS.afterSaleNotice, nowIso);
    await insertSettingDefault(env, SETTINGS_KEYS.showSoldCount, DEFAULT_SETTINGS.showSoldCount, nowIso);
    await insertSettingDefault(env, SETTINGS_KEYS.showLowStockBadge, DEFAULT_SETTINGS.showLowStockBadge, nowIso);
    await insertSettingDefault(env, SETTINGS_KEYS.termsTitle, DEFAULT_SETTINGS.termsTitle, nowIso);
    await insertSettingDefault(env, SETTINGS_KEYS.termsContent, DEFAULT_SETTINGS.termsContent, nowIso);
    await insertSettingDefault(
      env,
      SETTINGS_KEYS.memberMonthlyOrderLimit,
      DEFAULT_SETTINGS.memberMonthlyOrderLimit,
      nowIso
    );
    await insertSettingDefault(
      env,
      SETTINGS_KEYS.memberAnnualOrderLimit,
      DEFAULT_SETTINGS.memberAnnualOrderLimit,
      nowIso
    );
  } catch (error) {
    console.error('商店目录种子写入失败:', error instanceof Error ? error.message : error);
  }
}

/* -------------------------------------------------------------------------- */
/* 动态商品辅助（供下单与履约流程使用）                                          */
/* -------------------------------------------------------------------------- */

function parseFeatures(featuresJson: string | null | undefined): string[] {
  const parsed = parseJsonSafe(featuresJson ?? '[]', []);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((item): item is string => typeof item === 'string')
    .map((item) => sanitizeText(item, MAX_FEATURES_LENGTH))
    .filter(Boolean);
}

function normalizeProductRow(raw: StoreProductRow, explicit: boolean): DynamicProduct {
  return {
    ...raw,
    sku_id: String(raw.sku_id),
    name: String(raw.name ?? ''),
    subtitle: String(raw.subtitle ?? ''),
    category: String(raw.category ?? ''),
    badge: String(raw.badge ?? ''),
    promo_tag: String(raw.promo_tag ?? ''),
    description: String(raw.description ?? ''),
    features_json: String(raw.features_json ?? '[]'),
    image_url: String(raw.image_url ?? ''),
    price_cents: Number(raw.price_cents ?? 0),
    member_price_cents: Number(raw.member_price_cents ?? 0),
    original_price_cents: Number(raw.original_price_cents ?? 0),
    checkout_mode: String(raw.checkout_mode ?? 'manual') as DynamicCheckoutMode,
    fulfillment_kind: String(raw.fulfillment_kind ?? 'voucher_topup') as DynamicFulfillmentKind,
    bundle_target_sku: String(raw.bundle_target_sku ?? ''),
    requires_account_input: Number(raw.requires_account_input ?? 0) === 1 ? 1 : 0,
    account_input_label: String(raw.account_input_label ?? ''),
    stock_threshold: Number(raw.stock_threshold ?? 5),
    sort_order: Number(raw.sort_order ?? 100),
    active: Number(raw.active ?? 0) === 1 ? 1 : 0,
    created_at: String(raw.created_at ?? ''),
    updated_at: String(raw.updated_at ?? ''),
    explicit,
  };
}

export async function isProductExplicit(env: Env, skuId: string): Promise<boolean> {
  if (!(await isCatalogSchemaReady(env))) return false;
  try {
    const row = await dbFirstLocal<{ sku_id: string }>(
      env,
      'SELECT sku_id FROM store_product_overrides WHERE sku_id = ?',
      skuId
    );
    return Boolean(row);
  } catch {
    return false;
  }
}

/**
 * 下单/履约动态商品查询：
 * - 非 D1 或旧库（无 0004）返回 null，调用方回退旧 KV 目录逻辑；
 * - 有 0004 时自动幂等种子后按 skuId 读取 D1 动态商品。
 */
export async function findDynamicProduct(env: Env, skuId: string): Promise<DynamicProduct | null> {
  if (!isStoreDbEnabledLocal(env)) return null;
  if (!(await isCatalogSchemaReady(env))) return null;
  try {
    await ensureCatalogSeeded(env);
    const row = await dbFirstLocal<StoreProductRow>(
      env,
      'SELECT * FROM store_products WHERE sku_id = ?',
      skuId
    );
    if (!row) return null;
    const explicit = await isProductExplicit(env, skuId);
    return normalizeProductRow(row, explicit);
  } catch (error) {
    console.error('读取动态商品失败:', error instanceof Error ? error.message : error);
    return null;
  }
}

export function resolveDynamicUnitPriceCents(product: {
  price_cents: number;
  member_price_cents: number;
}, memberPriced: boolean): number | null {
  const regular = Number(product.price_cents);
  const member = Number(product.member_price_cents);
  if (!Number.isSafeInteger(regular) || regular < 0) return null;
  const useMember = memberPriced && Number.isSafeInteger(member) && member > 0;
  const picked = useMember ? member : regular;
  if (!Number.isSafeInteger(picked) || picked <= 0) return null;
  return picked;
}

/**
 * 读取商店年度会员（store-pro）当前权威售价（单位：分），供「顺手加购年度会员」组合单与试算使用。
 * - 若 D1 已配置 store-pro 且被管理端显式下架（active=0），抛 409 MEMBERSHIP_UNAVAILABLE；
 * - 否则优先取 D1 store-pro 售价，未初始化时回退内置目录（¥99 = 9900 分）。
 */
export async function resolveStoreProMembershipPriceCents(env: Env): Promise<number> {
  const dynamicPro = await findDynamicProduct(env, 'store-pro');
  if (dynamicPro) {
    if (dynamicPro.active !== 1) {
      throw new ApiError(409, 'MEMBERSHIP_UNAVAILABLE', '商店年度会员暂未开放购买');
    }
    const price = resolveDynamicUnitPriceCents(dynamicPro, true);
    if (price !== null && price > 0) return price;
  }
  const fallback = DEFAULT_CATALOG.find((item) => item.skuId === 'store-pro');
  const fallbackCents = fallback ? parseAmountToCents(fallback.memberPrice) : 9900;
  if (fallbackCents === null || fallbackCents <= 0) {
    throw new ApiError(500, 'INVALID_CATALOG_PRICE', '商店年度会员价格配置异常');
  }
  return fallbackCents;
}

export function normalizeDynamicFulfillmentKind(raw: unknown): DynamicFulfillmentKind {
  const text = typeof raw === 'string' ? raw.trim() : '';
  return (VALID_FULFILLMENT_KINDS as string[]).includes(text)
    ? (text as DynamicFulfillmentKind)
    : 'voucher_topup';
}

/** 订单表 store_orders.fulfillment_kind 旧 CHECK 仅允许三种旧值，用于持久化列映射 */
export function legacyKindForStorage(kind: string, skuId: string): LegacyFulfillmentKind {
  if (kind === 'membership_annual' || kind === 'bundle_pro_plus_sku') return 'membership_annual';
  if (kind === 'manual_service' || kind === 'voucher_topup') return 'voucher_topup';
  if (kind === 'instant_code') return 'instant_code';
  // 兜底按旧 SKU 规则
  if (skuId === 'store-pro') return 'membership_annual';
  if (skuId === 'us-apple-gift' || skuId === 'hk-apple-gift') return 'instant_code';
  return 'voucher_topup';
}

export function isMembershipGrantingKind(kind: string): boolean {
  return kind === 'membership_annual' || kind === 'bundle_pro_plus_sku';
}

/* -------------------------------------------------------------------------- */
/* 订单扩展元数据 store_order_meta                                             */
/* -------------------------------------------------------------------------- */

export async function loadOrderMetaSafe(env: Env, orderId: string): Promise<StoreOrderMeta | null> {
  if (!isStoreDbEnabledLocal(env)) return null;
  if (!(await isCatalogSchemaReady(env))) return null;
  try {
    const row = await dbFirstLocal<{
      order_id: string;
      fulfillment_kind: string;
      bundle_target_sku: string;
      subtotal_cents: number;
      discount_cents: number;
      coupon_code: string;
      account_info: string;
    }>(env, 'SELECT * FROM store_order_meta WHERE order_id = ?', orderId);
    if (!row) return null;
    return {
      orderId: String(row.order_id),
      fulfillmentKind: String(row.fulfillment_kind ?? ''),
      bundleTargetSku: String(row.bundle_target_sku ?? ''),
      subtotalCents: Number(row.subtotal_cents ?? 0),
      discountCents: Number(row.discount_cents ?? 0),
      couponCode: String(row.coupon_code ?? ''),
      accountInfo: String(row.account_info ?? ''),
    };
  } catch {
    return null;
  }
}

export async function loadOrderMetasSafe(
  env: Env,
  orderIds: string[]
): Promise<Map<string, StoreOrderMeta>> {
  const map = new Map<string, StoreOrderMeta>();
  if (!orderIds.length) return map;
  if (!isStoreDbEnabledLocal(env)) return map;
  if (!(await isCatalogSchemaReady(env))) return map;
  try {
    const placeholders = orderIds.map(() => '?').join(',');
    const rows = await dbAllLocal<{
      order_id: string;
      fulfillment_kind: string;
      bundle_target_sku: string;
      subtotal_cents: number;
      discount_cents: number;
      coupon_code: string;
      account_info: string;
    }>(
      env,
      `SELECT * FROM store_order_meta WHERE order_id IN (${placeholders})`,
      ...orderIds
    );
    for (const row of rows) {
      map.set(String(row.order_id), {
        orderId: String(row.order_id),
        fulfillmentKind: String(row.fulfillment_kind ?? ''),
        bundleTargetSku: String(row.bundle_target_sku ?? ''),
        subtotalCents: Number(row.subtotal_cents ?? 0),
        discountCents: Number(row.discount_cents ?? 0),
        couponCode: String(row.coupon_code ?? ''),
        accountInfo: String(row.account_info ?? ''),
      });
    }
  } catch {
    return map;
  }
  return map;
}

export interface OrderMetaInput {
  orderId: string;
  fulfillmentKind: string;
  bundleTargetSku?: string;
  subtotalCents?: number;
  discountCents?: number;
  couponCode?: string;
  accountInfo?: string;
  timestamp?: string;
}

export async function buildOrderMetaStmt(
  env: Env,
  input: OrderMetaInput
): Promise<D1PreparedStatement | null> {
  if (!(await isCatalogSchemaReady(env))) return null;
  const nowIso = input.timestamp || new Date().toISOString();
  return prepareLocal(
    env,
    `INSERT INTO store_order_meta
      (order_id, fulfillment_kind, bundle_target_sku, subtotal_cents, discount_cents, coupon_code, account_info, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(order_id) DO UPDATE SET
       fulfillment_kind = excluded.fulfillment_kind,
       bundle_target_sku = excluded.bundle_target_sku,
       subtotal_cents = excluded.subtotal_cents,
       discount_cents = excluded.discount_cents,
       coupon_code = excluded.coupon_code,
       account_info = excluded.account_info,
       updated_at = excluded.updated_at`,
    input.orderId,
    input.fulfillmentKind || '',
    input.bundleTargetSku || '',
    Number.isSafeInteger(input.subtotalCents) ? Number(input.subtotalCents) : 0,
    Number.isSafeInteger(input.discountCents) ? Number(input.discountCents) : 0,
    input.couponCode || '',
    input.accountInfo || '',
    nowIso,
    nowIso
  );
}

/* -------------------------------------------------------------------------- */
/* 订单联系 / 账号信息校验                                                       */
/* -------------------------------------------------------------------------- */

export function parseAccountInfoField(body: Record<string, unknown>): string {
  if (body.accountInfo === undefined || body.accountInfo === null) return '';
  if (typeof body.accountInfo !== 'string') {
    throw new ApiError(400, 'INVALID_ACCOUNT_INFO', 'accountInfo 必须为字符串');
  }
  const value = sanitizeText(body.accountInfo, MAX_ACCOUNT_INFO_LENGTH);
  if (body.accountInfo.length > MAX_ACCOUNT_INFO_LENGTH * 4) {
    throw new ApiError(400, 'INVALID_ACCOUNT_INFO', `accountInfo 不能超过 ${MAX_ACCOUNT_INFO_LENGTH} 字符`);
  }
  return value.slice(0, MAX_ACCOUNT_INFO_LENGTH);
}

/* -------------------------------------------------------------------------- */
/* 优惠券计算与下单核销                                                         */
/* -------------------------------------------------------------------------- */

export function normalizeCouponCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase();
}

export function parseApplicableSkus(jsonText: string | null | undefined): string[] {
  if (!jsonText) return [];
  const parsed = parseJsonSafe(jsonText, []);
  if (!Array.isArray(parsed)) return [];
  const out: string[] = [];
  for (const item of parsed) {
    if (typeof item !== 'string') continue;
    const value = item.trim();
    if (value && !out.includes(value)) out.push(value);
  }
  return out;
}

export interface CouponEvaluation {
  valid: boolean;
  reason?: string;
  exhausted?: boolean;
  discountCents?: number;
  finalCents?: number;
}

export function evaluateCoupon(
  row: StoreCouponRow,
  subtotalCents: number,
  skuId: string,
  nowMs: number
): CouponEvaluation {
  if (Number(row.active) !== 1) {
    return { valid: false, reason: '优惠券已停用' };
  }
  if (row.starts_at) {
    const startMs = Date.parse(row.starts_at);
    if (!Number.isFinite(startMs)) return { valid: false, reason: '优惠券生效时间配置无效' };
    if (nowMs < startMs) return { valid: false, reason: '优惠券尚未生效' };
  }
  if (row.expires_at) {
    const expiresMs = Date.parse(row.expires_at);
    if (!Number.isFinite(expiresMs)) return { valid: false, reason: '优惠券有效期配置无效' };
    if (nowMs >= expiresMs) return { valid: false, reason: '优惠券已过期' };
  }
  const maxUses = Number(row.max_uses) || 0;
  const usedCount = Number(row.used_count) || 0;
  if (maxUses > 0 && usedCount >= maxUses) {
    return { valid: false, exhausted: true, reason: '优惠券使用次数已达上限' };
  }
  const applicable = parseApplicableSkus(row.applicable_skus_json);
  if (applicable.length > 0 && !applicable.includes(skuId)) {
    return { valid: false, reason: '该优惠券不适用于当前商品' };
  }
  const minAmount = Number(row.min_amount_cents) || 0;
  if (!Number.isSafeInteger(subtotalCents) || subtotalCents <= 0) {
    return { valid: false, reason: '订单金额异常' };
  }
  if (subtotalCents < minAmount) {
    return { valid: false, reason: `订单金额未满 ¥${formatCents(minAmount)} 使用门槛` };
  }
  const value = Number(row.discount_value);
  let rawDiscount = 0;
  if (row.discount_type === 'fixed_cents') {
    if (!Number.isSafeInteger(value) || value <= 0) return { valid: false, reason: '优惠券配置无效' };
    rawDiscount = value;
  } else if (row.discount_type === 'percent') {
    if (!Number.isSafeInteger(value) || value < 1 || value > 95) {
      return { valid: false, reason: '优惠券配置无效' };
    }
    rawDiscount = Math.floor((subtotalCents * value) / 100);
  } else {
    return { valid: false, reason: '优惠券配置无效' };
  }
  // 保底实付 ≥ 1 分（¥0.01）
  const discountCents = Math.max(0, Math.min(rawDiscount, subtotalCents - 1));
  const finalCents = subtotalCents - discountCents;
  return { valid: true, discountCents, finalCents };
}

export async function fetchCouponRow(env: Env, code: string): Promise<StoreCouponRow | null> {
  return dbFirstLocal<StoreCouponRow>(
    env,
    'SELECT * FROM store_coupons WHERE code = ?',
    code
  );
}

export interface ResolvedCouponForOrder {
  code: string;
  coupon: StoreCouponRow;
  subtotalCents: number;
  discountCents: number;
  finalCents: number;
}

/** 下单时服务端校验优惠券（非原子预检；原子核销由 redeemCouponAtomic 完成） */
export async function resolveCouponForOrder(
  env: Env,
  input: { code: string; skuId: string; subtotalCents: number; nowMs?: number }
): Promise<ResolvedCouponForOrder> {
  await requireCatalogSchema(env);
  const code = normalizeCouponCode(input.code);
  if (!code || !COUPON_CODE_PATTERN.test(code)) {
    throw new ApiError(400, 'COUPON_INVALID', '优惠券不存在');
  }
  const coupon = await fetchCouponRow(env, code);
  if (!coupon) {
    throw new ApiError(400, 'COUPON_INVALID', '优惠券不存在');
  }
  const evaluation = evaluateCoupon(coupon, input.subtotalCents, input.skuId, input.nowMs ?? Date.now());
  if (!evaluation.valid) {
    if (evaluation.exhausted) {
      throw new ApiError(409, 'COUPON_EXHAUSTED', evaluation.reason || '优惠券使用次数已达上限');
    }
    throw new ApiError(400, 'COUPON_INVALID', evaluation.reason || '优惠券不可用');
  }
  return {
    code,
    coupon,
    subtotalCents: input.subtotalCents,
    discountCents: evaluation.discountCents ?? 0,
    finalCents: evaluation.finalCents ?? input.subtotalCents,
  };
}

/** 原子核销：并发下单时仅 max_uses 个请求能更新成功 */
export async function redeemCouponAtomic(
  env: Env,
  code: string,
  nowIso: string
): Promise<boolean> {
  const result = await dbRunLocal(
    env,
    `UPDATE store_coupons
     SET used_count = used_count + 1, updated_at = ?
     WHERE code = ? AND active = 1 AND (max_uses = 0 OR used_count < max_uses)`,
    nowIso,
    code
  );
  return changesOf(result) === 1;
}

/** 订单落库失败时回补已核销的优惠券次数（失败只记录日志，不抛出覆盖原始错误） */
export async function releaseCouponRedemption(
  env: Env,
  code: string,
  nowIso: string
): Promise<void> {
  if (!code) return;
  try {
    await dbRunLocal(
      env,
      `UPDATE store_coupons
       SET used_count = CASE WHEN used_count > 0 THEN used_count - 1 ELSE 0 END, updated_at = ?
       WHERE code = ?`,
      nowIso,
      code
    );
  } catch (error) {
    console.error('回补优惠券次数失败:', error instanceof Error ? error.message : error);
  }
}

/* -------------------------------------------------------------------------- */
/* 商品公开/管理视图                                                           */
/* -------------------------------------------------------------------------- */

interface ProductStats {
  stockBySku: Map<string, number>;
  soldBySku: Map<string, number>;
}

async function loadProductStats(env: Env): Promise<ProductStats> {
  const stockBySku = new Map<string, number>();
  const soldBySku = new Map<string, number>();
  const stockRows = await dbAllLocal<{ sku_id: string; total: number }>(
    env,
    `SELECT sku_id, COUNT(*) AS total FROM store_stock_codes
     WHERE status = 'AVAILABLE' GROUP BY sku_id`
  );
  for (const row of stockRows) {
    stockBySku.set(String(row.sku_id), Number(row.total) || 0);
  }
  const soldRows = await dbAllLocal<{ sku_id: string; sold: number }>(
    env,
    `SELECT sku_id, COALESCE(SUM(quantity), 0) AS sold FROM store_orders
     WHERE status = 'PAID' GROUP BY sku_id`
  );
  for (const row of soldRows) {
    soldBySku.set(String(row.sku_id), Number(row.sold) || 0);
  }
  return { stockBySku, soldBySku };
}

function stockRemainingOf(stats: ProductStats, skuId: string): number {
  return stats.stockBySku.get(skuId) ?? 0;
}

function soldCountOf(stats: ProductStats, skuId: string): number {
  return stats.soldBySku.get(skuId) ?? 0;
}

export interface ProductContentView {
  detailMd: string;
  usageSteps: string[];
  deliveryNote: string;
}

interface ProductContentRow {
  sku_id: string;
  detail_md: string | null;
  usage_steps_json: string | null;
  delivery_note: string | null;
}

export function parseUsageStepsJson(raw: unknown): string[] {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return [];
    try {
      value = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .slice(0, 20);
}

export async function loadProductContentMap(env: Env): Promise<Map<string, ProductContentView>> {
  const map = new Map<string, ProductContentView>();
  if (!(await isProductContentSchemaReady(env))) return map;
  try {
    const rows = await dbAllLocal<ProductContentRow>(
      env,
      'SELECT sku_id, detail_md, usage_steps_json, delivery_note FROM store_product_content'
    );
    for (const row of rows) {
      map.set(String(row.sku_id), {
        detailMd: String(row.detail_md ?? ''),
        usageSteps: parseUsageStepsJson(row.usage_steps_json),
        deliveryNote: String(row.delivery_note ?? ''),
      });
    }
  } catch {
    // ignore
  }
  return map;
}

export function decorateProductViews(
  views: Record<string, unknown>[],
  contentMap: Map<string, ProductContentView>,
  tutorialIndex: TutorialCatalogIndex
): void {
  for (const view of views) {
    const skuId = String(view.skuId ?? '');
    view.content = contentMap.get(skuId) ?? { detailMd: '', usageSteps: [], deliveryNote: '' };
    const slug = typeof view.tutorialSlug === 'string' ? view.tutorialSlug : '';
    const related = tutorialIndex.bySku.get(skuId) ?? [];
    const list = related.slice();
    if (slug) {
      const direct = tutorialIndex.bySlug.get(slug);
      if (direct && !list.some((t) => t.slug === direct.slug)) list.unshift(direct);
    }
    view.tutorials = list;
  }
}

function decorateSpuGroups(
  groups: Record<string, unknown>[],
  contentMap: Map<string, ProductContentView>,
  tutorialIndex: TutorialCatalogIndex
): void {
  for (const group of groups) {
    const skus = group.skus;
    if (Array.isArray(skus)) {
      decorateProductViews(skus as Record<string, unknown>[], contentMap, tutorialIndex);
    }
  }
}

function toPublicProductView(
  env: Env,
  row: StoreProductRow,
  stats: ProductStats,
  spu?: EffectiveSpuInfo
): Record<string, unknown> {
  const priceCents = Number(row.price_cents) || 0;
  const memberPriceCentsRaw = Number(row.member_price_cents) || 0;
  const memberPriceCents = memberPriceCentsRaw > 0 ? memberPriceCentsRaw : priceCents;
  const originalPriceCents = Number(row.original_price_cents) || 0;
  const availableCardCodes = stockRemainingOf(stats, row.sku_id);
  const inventory = computeInventoryView(row, availableCardCodes);
  const stockRemaining = inventory.stockRemaining;
  const lowStock = inventory.lowStock;
  const stockStatus = inventory.stockStatus;
  const onlineGlobalEnabled = isPublicOnlineFlagOn(env);
  const eff: EffectiveSpuInfo = spu ?? {
    spuId: String(row.sku_id),
    specLabel: '',
    specSortOrder: Number(row.sort_order) || 0,
    isDefaultSpec: true,
  };
  const purchaseMode = row.purchase_mode === 'member_only' ? 'member_only' : 'guest';
  const deliveryLabel = typeof row.delivery_label === 'string' ? row.delivery_label : '';
  const tutorialSlug =
    typeof row.tutorial_slug === 'string' && row.tutorial_slug ? row.tutorial_slug : null;
  const badges = [row.badge, row.promo_tag]
    .map((item) => String(item || '').trim())
    .filter((item) => item.length > 0);
  return {
    skuId: row.sku_id,
    name: row.name,
    subtitle: row.subtitle || '',
    category: row.category || '',
    badge: row.badge || '',
    promoTag: row.promo_tag || '',
    description: row.description || '',
    features: parseFeatures(row.features_json),
    imageUrl: row.image_url || '',
    price: centsToYuan(priceCents),
    priceCents,
    memberPrice: centsToYuan(memberPriceCents),
    memberPriceCents,
    originalPrice: centsToYuan(originalPriceCents),
    originalPriceCents,
    checkoutMode: row.checkout_mode,
    onlineEnabled: onlineGlobalEnabled && row.checkout_mode === 'online',
    fulfillmentKind: row.fulfillment_kind,
    bundleTargetSku: row.bundle_target_sku || '',
    requiresAccountInput: Number(row.requires_account_input) === 1,
    accountInputLabel: row.account_input_label || '',
    sortOrder: Number(row.sort_order) || 0,
    spuId: eff.spuId,
    spec: eff.specLabel,
    specLabel: eff.specLabel,
    specSortOrder: eff.specSortOrder,
    isDefaultSpec: eff.isDefaultSpec,
    purchaseMode,
    memberOnly: purchaseMode === 'member_only',
    deliveryLabel,
    tutorialSlug,
    active: Number(row.active) === 1,
    stockStatus,
    badges,
    content: { detailMd: '', usageSteps: [], deliveryNote: '' },
    tutorials: [],
    stockRemaining,
    lowStock,
    soldCount: soldCountOf(stats, row.sku_id),
    inventoryMode: inventory.inventoryMode,
    serviceQuota: inventory.serviceQuota,
  };
}

function toAdminProductView(
  env: Env,
  row: StoreProductRow,
  stats: ProductStats,
  spu?: EffectiveSpuInfo,
  sourcing?: SkuSourcing | null
): Record<string, unknown> {
  const pub = toPublicProductView(env, row, stats, spu);
  const sourcingOut = sourcingView(sourcing);
  const priceCents = Number(row.price_cents) || 0;
  const memberPriceCentsRaw = Number(row.member_price_cents) || 0;
  const margin = computeProductMargin(priceCents, memberPriceCentsRaw, sourcingOut.costCents);
  return {
    ...pub,
    active: Number(row.active) === 1,
    stockThreshold: Number(row.stock_threshold ?? 5),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sourcing: sourcingOut,
    regularProfitCents: margin.regularProfitCents,
    regularMarginPct: margin.regularMarginPct,
    memberProfitCents: margin.memberProfitCents,
    memberMarginPct: margin.memberMarginPct,
  };
}

/* -------------------------------------------------------------------------- */
/* SPU 多规格聚合（0007；旧库无表时全部降级为独立单规格 SPU）                     */
/* -------------------------------------------------------------------------- */

function effectiveSpuFor(
  row: StoreProductRow,
  mapBySku: Map<string, StoreSkuSpuMapRow>
): EffectiveSpuInfo {
  const skuId = String(row.sku_id);
  const sortOrder = Number(row.sort_order) || 0;
  // store-pro 永远保持独立单规格，防御性忽略任何误写映射
  if (skuId === STORE_PRO_SKU_ID) {
    return { spuId: skuId, specLabel: '', specSortOrder: sortOrder, isDefaultSpec: true };
  }
  const map = mapBySku.get(skuId);
  const mappedSpuId = map ? String(map.spu_id ?? '').trim() : '';
  if (!map || !mappedSpuId || mappedSpuId === STORE_PRO_SKU_ID) {
    return { spuId: skuId, specLabel: '', specSortOrder: sortOrder, isDefaultSpec: true };
  }
  const rawSpecSort = Number(map.spec_sort_order);
  return {
    spuId: mappedSpuId,
    specLabel: String(map.spec_label ?? ''),
    specSortOrder: Number.isFinite(rawSpecSort) ? rawSpecSort : sortOrder,
    isDefaultSpec: Number(map.is_default_spec) === 1,
  };
}

interface SpuContext {
  spuSchemaReady: boolean;
  mapBySku: Map<string, StoreSkuSpuMapRow>;
  groupBySpuId: Map<string, StoreSpuGroupRow>;
}

async function loadSpuContext(env: Env): Promise<SpuContext> {
  const mapBySku = new Map<string, StoreSkuSpuMapRow>();
  const groupBySpuId = new Map<string, StoreSpuGroupRow>();
  const ready = await isSpuSchemaReady(env);
  if (!ready) return { spuSchemaReady: false, mapBySku, groupBySpuId };
  try {
    const mapRows = await dbAllLocal<StoreSkuSpuMapRow>(env, 'SELECT * FROM store_sku_spu_map');
    for (const row of mapRows) mapBySku.set(String(row.sku_id), row);
  } catch {
    // 忽略读取异常，降级为独立单规格 SPU
  }
  try {
    const groupRows = await dbAllLocal<StoreSpuGroupRow>(env, 'SELECT * FROM store_spu_groups');
    for (const row of groupRows) groupBySpuId.set(String(row.spu_id), row);
  } catch {
    // 忽略读取异常
  }
  return { spuSchemaReady: true, mapBySku, groupBySpuId };
}

async function listEffectiveMembers(
  env: Env
): Promise<{ row: StoreProductRow; spu: EffectiveSpuInfo }[]> {
  const ctx = await loadSpuContext(env);
  const rows = await dbAllLocal<StoreProductRow>(env, 'SELECT * FROM store_products');
  return rows.map((row) => ({ row, spu: effectiveSpuFor(row, ctx.mapBySku) }));
}

interface SpuMember {
  row: StoreProductRow;
  spu: EffectiveSpuInfo;
  view: Record<string, unknown>;
}

function compareSpuMembers(
  a: { row: StoreProductRow; spu: EffectiveSpuInfo },
  b: { row: StoreProductRow; spu: EffectiveSpuInfo }
): number {
  if (a.spu.specSortOrder !== b.spu.specSortOrder) return a.spu.specSortOrder - b.spu.specSortOrder;
  const aSort = Number(a.row.sort_order) || 0;
  const bSort = Number(b.row.sort_order) || 0;
  if (aSort !== bSort) return aSort - bSort;
  const aId = String(a.row.sku_id);
  const bId = String(b.row.sku_id);
  return aId < bId ? -1 : aId > bId ? 1 : 0;
}

function toSpuGroupMetaView(meta: StoreSpuGroupRow): Record<string, unknown> {
  return {
    spuId: String(meta.spu_id),
    title: String(meta.title ?? ''),
    subtitle: String(meta.subtitle ?? ''),
    description: String(meta.description ?? ''),
    category: String(meta.category ?? ''),
    imageUrl: String(meta.image_url ?? ''),
    badge: String(meta.badge ?? ''),
    promoTag: String(meta.promo_tag ?? ''),
    sortOrder: Number(meta.sort_order) || 0,
    createdAt: String(meta.created_at ?? ''),
    updatedAt: String(meta.updated_at ?? ''),
  };
}

function pickMetaText(metaValue: string | undefined, fallback: unknown): string {
  if (typeof metaValue === 'string' && metaValue.trim()) return metaValue;
  return typeof fallback === 'string' ? fallback : '';
}

function buildSpuGroups(
  env: Env,
  rows: StoreProductRow[],
  stats: ProductStats,
  ctx: SpuContext,
  options: { includeInactive: boolean },
  sourcingMap?: Map<string, SkuSourcing>
): Record<string, unknown>[] {
  const buckets = new Map<string, SpuMember[]>();
  for (const row of rows) {
    const active = Number(row.active) === 1;
    if (!options.includeInactive && !active) continue;
    const spu = effectiveSpuFor(row, ctx.mapBySku);
    // 公开目录与前台货架过滤一致：排除 store-pro（其由会员权益区块单独展示）
    if (!options.includeInactive && spu.spuId === STORE_PRO_SKU_ID) continue;
    const view = options.includeInactive
      ? toAdminProductView(env, row, stats, spu, sourcingMap?.get(String(row.sku_id)) ?? null)
      : toPublicProductView(env, row, stats, spu);
    const member: SpuMember = { row, spu, view };
    const bucket = buckets.get(spu.spuId);
    if (bucket) bucket.push(member);
    else buckets.set(spu.spuId, [member]);
  }

  const groups: { sortOrder: number; spuId: string; group: Record<string, unknown> }[] = [];
  for (const [spuId, rawMembers] of buckets.entries()) {
    const members = rawMembers.slice().sort(compareSpuMembers);
    if (!members.length) continue;
    const defaultMember = options.includeInactive
      ? members.find((m) => m.spu.isDefaultSpec && Number(m.row.active) === 1) ??
        members.find((m) => m.spu.isDefaultSpec) ??
        members.find((m) => Number(m.row.active) === 1) ??
        members[0]
      : members.find((m) => m.spu.isDefaultSpec) ?? members[0];
    const defaultSku = defaultMember.row;
    const meta = ctx.groupBySpuId.get(spuId);
    const defaultSort = Number(defaultSku.sort_order) || 0;
    const metaSort = meta ? Number(meta.sort_order) : NaN;
    const sortOrder = meta && Number.isFinite(metaSort) ? metaSort : defaultSort;
    const priceList = members.map((m) => Number(m.row.price_cents) || 0);
    const memberPriceList = members.map((m) => {
      const regular = Number(m.row.price_cents) || 0;
      const memberRaw = Number(m.row.member_price_cents) || 0;
      return memberRaw > 0 ? memberRaw : regular;
    });
    const group: Record<string, unknown> = {
      spuId,
      title: pickMetaText(meta?.title, defaultSku.name),
      subtitle: pickMetaText(meta?.subtitle, defaultSku.subtitle),
      description: pickMetaText(meta?.description, defaultSku.description),
      category: pickMetaText(meta?.category, defaultSku.category),
      imageUrl: pickMetaText(meta?.image_url, defaultSku.image_url),
      badge: pickMetaText(meta?.badge, defaultSku.badge),
      promoTag: pickMetaText(meta?.promo_tag, defaultSku.promo_tag),
      sortOrder,
      defaultSkuId: defaultSku.sku_id,
      hasMultipleSpecs: members.length > 1,
      specCount: members.length,
      minPriceCents: priceList.length ? Math.min(...priceList) : 0,
      minMemberPriceCents: memberPriceList.length ? Math.min(...memberPriceList) : 0,
      skus: members.map((m) => m.view),
    };
    if (options.includeInactive) {
      const activeCount = members.filter((m) => Number(m.row.active) === 1).length;
      group.activeSpecCount = activeCount;
      group.inactiveSpecCount = members.length - activeCount;
      group.groupMeta = meta ? toSpuGroupMetaView(meta) : null;
      group.hasCustomMeta = Boolean(meta);
    }
    groups.push({ sortOrder, spuId, group });
  }
  groups.sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.spuId < b.spuId ? -1 : a.spuId > b.spuId ? 1 : 0;
  });
  return groups.map((g) => g.group);
}

/* -------------------------------------------------------------------------- */
/* 设置读写                                                                    */
/* -------------------------------------------------------------------------- */

function normalizePromoBanner(raw: unknown): PromoBannerSettings {
  if (!isPlainObject(raw)) return { ...DEFAULT_SETTINGS.promoBanner };
  return {
    enabled: raw.enabled === true,
    text: typeof raw.text === 'string' ? sanitizeText(raw.text, 200) : '',
    endsAt: typeof raw.endsAt === 'string' ? raw.endsAt.trim().slice(0, 64) : '',
    ctaText: typeof raw.ctaText === 'string' ? sanitizeText(raw.ctaText, 60) : '',
    ctaSku: typeof raw.ctaSku === 'string' ? sanitizeText(raw.ctaSku, 64) : '',
  };
}

export async function getStoreSettings(env: Env): Promise<StoreSettings> {
  const settings: StoreSettings = {
    promoBanner: { ...DEFAULT_SETTINGS.promoBanner },
    contactWechat: DEFAULT_SETTINGS.contactWechat,
    afterSaleNotice: DEFAULT_SETTINGS.afterSaleNotice,
    showSoldCount: DEFAULT_SETTINGS.showSoldCount,
    showLowStockBadge: DEFAULT_SETTINGS.showLowStockBadge,
    termsTitle: DEFAULT_SETTINGS.termsTitle,
    termsContent: DEFAULT_SETTINGS.termsContent,
    memberMonthlyOrderLimit: DEFAULT_SETTINGS.memberMonthlyOrderLimit,
    memberAnnualOrderLimit: DEFAULT_SETTINGS.memberAnnualOrderLimit,
  };
  if (!(await isCatalogSchemaReady(env))) return settings;
  try {
    const allKeys = Object.values(SETTINGS_KEYS);
    const placeholders = allKeys.map(() => '?').join(', ');
    const rows = await dbAllLocal<{ key: string; value_json: string }>(
      env,
      `SELECT key, value_json FROM store_settings WHERE key IN (${placeholders})`,
      ...allKeys
    );
    for (const row of rows) {
      const value = parseJsonSafe(row.value_json, undefined);
      if (row.key === SETTINGS_KEYS.promoBanner) {
        settings.promoBanner = normalizePromoBanner(value);
      } else if (row.key === SETTINGS_KEYS.contactWechat) {
        if (typeof value === 'string') settings.contactWechat = sanitizeText(value, 80);
      } else if (row.key === SETTINGS_KEYS.afterSaleNotice) {
        if (typeof value === 'string') settings.afterSaleNotice = sanitizeText(value, 500);
      } else if (row.key === SETTINGS_KEYS.showSoldCount) {
        if (typeof value === 'boolean') settings.showSoldCount = value;
      } else if (row.key === SETTINGS_KEYS.showLowStockBadge) {
        if (typeof value === 'boolean') settings.showLowStockBadge = value;
      } else if (row.key === SETTINGS_KEYS.termsTitle) {
        if (typeof value === 'string') settings.termsTitle = sanitizeText(value, 120);
      } else if (row.key === SETTINGS_KEYS.termsContent) {
        if (typeof value === 'string') settings.termsContent = sanitizeText(value, 12000);
      } else if (row.key === SETTINGS_KEYS.memberMonthlyOrderLimit) {
        if (
          typeof value === 'number' &&
          Number.isSafeInteger(value) &&
          value >= 0 &&
          value <= MAX_MEMBER_ORDER_LIMIT
        ) {
          settings.memberMonthlyOrderLimit = value;
        }
      } else if (row.key === SETTINGS_KEYS.memberAnnualOrderLimit) {
        if (
          typeof value === 'number' &&
          Number.isSafeInteger(value) &&
          value >= 0 &&
          value <= MAX_MEMBER_ORDER_LIMIT
        ) {
          settings.memberAnnualOrderLimit = value;
        }
      }
    }
  } catch {
    return settings;
  }
  return settings;
}

/* -------------------------------------------------------------------------- */
/* 公开接口：GET /api/store/catalog                                             */
/* -------------------------------------------------------------------------- */

export async function handlePublicStoreCatalog(env: Env): Promise<Record<string, unknown>> {
  await requireCatalogSchema(env);
  await ensureCatalogSeeded(env);
  const rows = await dbAllLocal<StoreProductRow>(
    env,
    `SELECT * FROM store_products WHERE active = 1
     ORDER BY sort_order ASC, created_at ASC, sku_id ASC`
  );
  const stats = await loadProductStats(env);
  const baseSettings = await getStoreSettings(env);
  const settings = await buildExtendedStoreSettings(env, baseSettings);
  const spuCtx = await loadSpuContext(env);
  const products = rows.map((row) =>
    toPublicProductView(env, row, stats, effectiveSpuFor(row, spuCtx.mapBySku))
  );
  const spuGroups = buildSpuGroups(env, rows, stats, spuCtx, { includeInactive: false });
  const contentMap = await loadProductContentMap(env);
  const tutorialIndex = await loadTutorialCatalogIndex(env);
  decorateProductViews(products, contentMap, tutorialIndex);
  decorateSpuGroups(spuGroups, contentMap, tutorialIndex);
  const memberQuotaPolicy = {
    monthlyLimit: baseSettings.memberMonthlyOrderLimit,
    annualLimit: baseSettings.memberAnnualOrderLimit,
  };
  const onlineEnabled = isPublicOnlineFlagOn(env);
  return {
    ok: true,
    products,
    spuGroups,
    settings,
    memberQuotaPolicy,
    onlineGlobalEnabled: onlineEnabled,
    promos: [],
  };
}

/* -------------------------------------------------------------------------- */
/* 公开接口：GET /api/store/terms                                               */
/* -------------------------------------------------------------------------- */

export async function handlePublicStoreTerms(env: Env): Promise<Record<string, unknown>> {
  await requireOrderAccessSchema(env);
  await ensureCatalogSeeded(env);
  const settings = await getStoreSettings(env);
  let updatedAt = '';
  try {
    const allKeys = Object.values(SETTINGS_KEYS);
    const placeholders = allKeys.map(() => '?').join(', ');
    const row = await dbFirstLocal<{ updated_at: string | null }>(
      env,
      `SELECT MAX(updated_at) AS updated_at FROM store_settings WHERE key IN (${placeholders})`,
      ...allKeys
    );
    updatedAt = typeof row?.updated_at === 'string' ? row.updated_at : '';
  } catch {
    updatedAt = '';
  }
  if (!updatedAt) updatedAt = new Date().toISOString();
  return {
    ok: true,
    termsTitle: settings.termsTitle,
    termsContent: settings.termsContent,
    afterSaleNotice: settings.afterSaleNotice,
    contactWechat: settings.contactWechat,
    memberQuotaPolicy: {
      monthlyLimit: settings.memberMonthlyOrderLimit,
      annualLimit: settings.memberAnnualOrderLimit,
    },
    updatedAt,
  };
}

/* -------------------------------------------------------------------------- */
/* 公开接口：POST /api/store/coupon/preview                                    */
/* -------------------------------------------------------------------------- */

function constantTimeEqual(a: string, b: string): boolean {
  const left = a ?? '';
  const right = b ?? '';
  const max = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let i = 0; i < max; i += 1) {
    diff |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function parseMemberProofLocal(proof: string): { orderId: string; token: string } | null {
  const trimmed = proof.trim();
  if (!trimmed || trimmed.length > 256) return null;
  const dot = trimmed.indexOf('.');
  const colon = trimmed.indexOf(':');
  let idx = -1;
  if (dot > 0 && colon > 0) idx = Math.min(dot, colon);
  else if (dot > 0) idx = dot;
  else if (colon > 0) idx = colon;
  if (idx <= 0) return null;
  const orderId = trimmed.slice(0, idx);
  const token = trimmed.slice(idx + 1);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(orderId) || !token || token.length > 128) return null;
  return { orderId, token };
}

async function verifyMemberProofForPreview(
  env: Env,
  proof: string
): Promise<{ valid: boolean; orderId?: string }> {
  const parsed = parseMemberProofLocal(proof);
  if (!parsed) return { valid: false };
  const order = await dbFirstLocal<{
    order_id: string;
    sku_id: string;
    query_token: string;
    status: string;
  }>(env, 'SELECT order_id, sku_id, query_token, status FROM store_orders WHERE order_id = ?', parsed.orderId);
  if (!order) return { valid: false };
  if (!constantTimeEqual(parsed.token, String(order.query_token ?? ''))) return { valid: false };
  if (order.status !== 'PAID') return { valid: false };
  const membership = await dbFirstLocal<{
    active: number;
    expires_at: string;
    revoked_at: string | null;
  }>(
    env,
    'SELECT active, expires_at, revoked_at FROM store_memberships WHERE order_id = ?',
    order.order_id
  );
  if (!membership) return { valid: false };
  if (Number(membership.active) !== 1) return { valid: false };
  if (membership.revoked_at) return { valid: false };
  const expiresMs = Date.parse(membership.expires_at);
  if (!Number.isFinite(expiresMs) || Date.now() >= expiresMs) return { valid: false };
  return { valid: true, orderId: order.order_id };
}

export async function handleCouponPreview(
  env: Env,
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  await requireCatalogSchema(env);
  await ensureCatalogSeeded(env);

  if (body.code === undefined || body.code === null || body.code === '') {
    throw new ApiError(400, 'MISSING_COUPON_CODE', '缺少优惠码 code');
  }
  if (typeof body.code !== 'string') {
    throw new ApiError(400, 'INVALID_COUPON_CODE', '优惠码必须为字符串');
  }
  const code = normalizeCouponCode(body.code);
  if (!code || code.length > 64) {
    throw new ApiError(400, 'INVALID_COUPON_CODE', '优惠码格式不合法');
  }

  if (body.skuId === undefined || body.skuId === null || body.skuId === '') {
    throw new ApiError(400, 'MISSING_SKU', '缺少 skuId');
  }
  if (typeof body.skuId !== 'string') {
    throw new ApiError(400, 'INVALID_SKU', 'skuId 必须为字符串');
  }
  const skuId = sanitizeText(body.skuId, 64);
  if (!skuId) {
    throw new ApiError(400, 'INVALID_SKU', 'skuId 格式不合法');
  }

  let quantity = 1;
  if (body.quantity !== undefined && body.quantity !== null) {
    if (typeof body.quantity !== 'number' || !Number.isInteger(body.quantity) || body.quantity < 1 || body.quantity > 20) {
      throw new ApiError(400, 'INVALID_QUANTITY', 'quantity 必须为 1–20 的整数');
    }
    quantity = body.quantity;
  }

  const invalid = (error: string, title?: string): Record<string, unknown> => {
    const result: Record<string, unknown> = { ok: true, valid: false, code, error };
    if (title) result.title = title;
    return result;
  };

  if (!COUPON_CODE_PATTERN.test(code)) {
    return invalid('优惠券不存在');
  }

  const product = await dbFirstLocal<StoreProductRow>(
    env,
    'SELECT * FROM store_products WHERE sku_id = ?',
    skuId
  );
  if (!product || Number(product.active) !== 1) {
    return invalid('商品不存在或已下架');
  }

  let isMember = body.isMember === true;
  let verifiedMembershipId: string | null = null;
  let quotaSummary: MemberQuotaSummary | null = null;
  let quotaFallbackReason: QuotaFallbackReason = null;
  if (typeof body.memberProof === 'string' && body.memberProof.trim()) {
    const validProof = await verifyMemberProofForPreview(env, body.memberProof);
    if (validProof.valid && validProof.orderId) {
      isMember = true;
      verifiedMembershipId = validProof.orderId;
    } else if (body.isMember === undefined) {
      isMember = false;
    }
  }
  if (hasMemberContactCredential(body)) {
    const resolved = await resolveMembershipByContactPin(
      env,
      body.memberContact,
      body.memberQueryPin,
      Date.now()
    );
    if (!resolved.valid || !resolved.orderId) {
      throw new ApiError(403, 'INVALID_MEMBER_PROOF', '会员凭证无效或已过期');
    }
    isMember = true;
    verifiedMembershipId = resolved.orderId;
  }
  if (verifiedMembershipId && skuId !== 'store-pro') {
    quotaSummary = await computeMemberQuota(env, verifiedMembershipId, Date.now());
    if (!quotaSummary.eligible) {
      isMember = false;
      quotaFallbackReason = quotaFallbackReasonFromQuota(quotaSummary);
    }
  }
  const unitPriceCents = resolveDynamicUnitPriceCents(product, isMember);
  if (unitPriceCents === null || unitPriceCents <= 0) {
    return invalid('商品价格异常，暂不支持使用优惠券');
  }
  const subtotalCents = unitPriceCents * quantity;
  if (!Number.isSafeInteger(subtotalCents) || subtotalCents <= 0) {
    return invalid('订单金额异常');
  }

  const coupon = await fetchCouponRow(env, code);
  if (!coupon) return invalid('优惠券不存在');
  const evaluation = evaluateCoupon(coupon, subtotalCents, skuId, Date.now());
  if (!evaluation.valid) {
    return invalid(evaluation.reason || '优惠券不可用', coupon.title);
  }
  const discountCents = evaluation.discountCents ?? 0;
  const finalCents = evaluation.finalCents ?? subtotalCents - discountCents;
  const response: Record<string, unknown> = {
    ok: true,
    valid: true,
    code,
    title: coupon.title,
    discountType: coupon.discount_type,
    discountValue: Number(coupon.discount_value),
    subtotalCents,
    discountCents,
    finalCents,
    subtotal: centsToYuan(subtotalCents),
    discount: centsToYuan(discountCents),
    finalAmount: centsToYuan(finalCents),
    skuId,
    quantity,
    isMember,
  };
  if (quotaFallbackReason) {
    response.quotaFallbackReason = quotaFallbackReason;
    response.quota = quotaSummary;
  }
  return response;
}

/* -------------------------------------------------------------------------- */
/* 管理端：商品 CRUD                                                           */
/* -------------------------------------------------------------------------- */

function parseNonNegativeInt(value: unknown, code: string, message: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new ApiError(400, code, message);
  }
  return value;
}

function parseBoolField(value: unknown, code: string, message: string): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 0 || value === 1) return value === 1;
  throw new ApiError(400, code, message);
}

function parseStringField(
  value: unknown,
  code: string,
  message: string,
  maxLength: number,
  options: { required?: boolean; defaultValue?: string } = {}
): string {
  if (value === undefined || value === null) {
    if (options.required) throw new ApiError(400, code, message);
    return options.defaultValue ?? '';
  }
  if (typeof value !== 'string') throw new ApiError(400, code, message);
  const text = sanitizeText(value, maxLength);
  if (options.required && !text) throw new ApiError(400, code, message);
  return text;
}

function validateImageUrl(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    throw new ApiError(400, 'INVALID_IMAGE_URL', 'imageUrl 必须为字符串');
  }
  const url = raw.trim();
  if (!url) return '';
  if (url.length > MAX_IMAGE_URL_LENGTH) {
    throw new ApiError(400, 'INVALID_IMAGE_URL', 'imageUrl 过长');
  }
  if (/^\/api\/store\/media\/[A-Za-z0-9_-]{8,64}$/.test(url)) return url;
  if (url.startsWith('https://')) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' && parsed.hostname) return url;
    } catch {
      // fallthrough
    }
  }
  throw new ApiError(
    400,
    'INVALID_IMAGE_URL',
    'imageUrl 仅支持空值、/api/store/media/<id> 或 https:// 地址'
  );
}

function parseFeaturesField(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new ApiError(400, 'INVALID_FEATURES', 'features 必须为字符串数组');
  }
  if (raw.length > MAX_FEATURES_ITEMS) {
    throw new ApiError(400, 'INVALID_FEATURES', `features 最多 ${MAX_FEATURES_ITEMS} 项`);
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new ApiError(400, 'INVALID_FEATURES', 'features 必须为字符串数组');
    }
    const text = sanitizeText(item, MAX_FEATURES_LENGTH);
    if (text) out.push(text);
  }
  return out;
}

function parsePriceCentsField(
  body: Record<string, unknown>,
  centsKey: string,
  yuanKey: string,
  code: string,
  label: string,
  required: boolean
): number | undefined {
  if (hasOwn(body, centsKey) && body[centsKey] !== undefined && body[centsKey] !== null) {
    return parseNonNegativeInt(
      body[centsKey],
      code,
      `${label} 必须为非负整数（单位：分）`
    );
  }
  if (hasOwn(body, yuanKey) && body[yuanKey] !== undefined && body[yuanKey] !== null) {
    const cents = parseAmountToCents(body[yuanKey]);
    if (cents === null) {
      throw new ApiError(400, code, `${label} 必须为大于等于 0 且最多两位小数的金额（元）`);
    }
    return cents;
  }
  if (required) {
    throw new ApiError(400, code, `缺少 ${label}`);
  }
  return undefined;
}

/** 支持 priceCents / priceYuan / price（元）多种金额入参（新多规格接口同时兼容 priceYuan） */
function parsePriceCentsFlexible(
  body: Record<string, unknown>,
  centsKey: string,
  yuanKeys: string[],
  code: string,
  label: string,
  required: boolean
): number | undefined {
  if (hasOwn(body, centsKey) && body[centsKey] !== undefined && body[centsKey] !== null) {
    return parseNonNegativeInt(body[centsKey], code, `${label} 必须为非负整数（单位：分）`);
  }
  for (const yuanKey of yuanKeys) {
    if (hasOwn(body, yuanKey) && body[yuanKey] !== undefined && body[yuanKey] !== null) {
      const cents = parseAmountToCents(body[yuanKey]);
      if (cents === null) {
        throw new ApiError(400, code, `${label} 必须为大于等于 0 且最多两位小数的金额（元）`);
      }
      return cents;
    }
  }
  if (required) {
    throw new ApiError(400, code, `缺少 ${label}`);
  }
  return undefined;
}

function parseSpuIdValue(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new ApiError(400, 'INVALID_SPU_ID', 'spuId 必须为字符串');
  }
  const spuId = raw.trim();
  if (!spuId || !SPU_ID_PATTERN.test(spuId)) {
    throw new ApiError(
      400,
      'INVALID_SPU_ID',
      'spuId 必须为 1–64 位字母、数字、点、下划线或连字符，且以字母或数字开头'
    );
  }
  if (spuId === STORE_PRO_SKU_ID) {
    throw new ApiError(400, 'STORE_PRO_SPU_FORBIDDEN', 'store-pro 必须保持独立单规格，不能加入普通多规格 SPU');
  }
  return spuId;
}

function parseSpecLabelValue(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new ApiError(400, 'INVALID_SPEC_LABEL', 'specLabel 必须为字符串');
  }
  const cleaned = sanitizeText(raw, 256);
  if (Array.from(cleaned).length > MAX_SPEC_LABEL_LENGTH) {
    throw new ApiError(400, 'INVALID_SPEC_LABEL', `specLabel 最多 ${MAX_SPEC_LABEL_LENGTH} 个字符`);
  }
  return cleaned;
}

function parseSpecSortOrderValue(raw: unknown): number {
  if (
    typeof raw !== 'number' ||
    !Number.isInteger(raw) ||
    raw < 0 ||
    raw > MAX_SPEC_SORT_ORDER
  ) {
    throw new ApiError(
      400,
      'INVALID_SPEC_SORT_ORDER',
      `specSortOrder 必须为 0–${MAX_SPEC_SORT_ORDER} 的整数`
    );
  }
  return raw;
}

function parseStatusField(body: Record<string, unknown>, fallback: number): number {
  if (hasOwn(body, 'active') && body.active !== undefined && body.active !== null) {
    return parseBoolField(body.active, 'INVALID_ACTIVE', 'active 必须为布尔值') ? 1 : 0;
  }
  if (hasOwn(body, 'status') && body.status !== undefined && body.status !== null) {
    if (typeof body.status === 'boolean') return body.status ? 1 : 0;
    if (typeof body.status === 'string') {
      const normalized = body.status.trim().toLowerCase();
      if (normalized === 'active') return 1;
      if (normalized === 'inactive') return 0;
    }
    throw new ApiError(400, 'INVALID_STATUS', 'status 仅支持 active / inactive');
  }
  return fallback;
}

function inheritSpuText(
  baseValue: string | undefined,
  metaValue: string | undefined,
  fallback = ''
): string {
  if (typeof baseValue === 'string' && baseValue.trim()) return baseValue;
  if (typeof metaValue === 'string' && metaValue.trim()) return metaValue;
  return fallback;
}

export async function loadSingleAdminProduct(
  env: Env,
  skuId: string
): Promise<Record<string, unknown>> {
  const row = await dbFirstLocal<StoreProductRow>(
    env,
    'SELECT * FROM store_products WHERE sku_id = ?',
    skuId
  );
  if (!row) throw new ApiError(404, 'SKU_NOT_FOUND', '商品不存在');
  const stats = await loadProductStats(env);
  const spuCtx = await loadSpuContext(env);
  const sourcing = await getSourcingForSku(env, skuId);
  const view = toAdminProductView(env, row, stats, effectiveSpuFor(row, spuCtx.mapBySku), sourcing);
  const contentMap = await loadProductContentMap(env);
  const tutorialIndex = await loadTutorialCatalogIndex(env);
  decorateProductViews([view], contentMap, tutorialIndex);
  return view;
}

export async function handleAdminProductsList(
  env: Env,
  _body: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  await requireCatalogSchema(env);
  await ensureCatalogSeeded(env);
  const rows = await dbAllLocal<StoreProductRow>(
    env,
    'SELECT * FROM store_products ORDER BY sort_order ASC, created_at ASC, sku_id ASC'
  );
  const stats = await loadProductStats(env);
  const spuCtx = await loadSpuContext(env);
  const sourcingMap = await loadSourcingMap(env);
  const products = rows.map((row) =>
    toAdminProductView(
      env,
      row,
      stats,
      effectiveSpuFor(row, spuCtx.mapBySku),
      sourcingMap.get(String(row.sku_id)) ?? null
    )
  );
  const spuGroups = buildSpuGroups(
    env,
    rows,
    stats,
    spuCtx,
    { includeInactive: true },
    sourcingMap
  );
  const contentMap = await loadProductContentMap(env);
  const tutorialIndex = await loadTutorialCatalogIndex(env);
  decorateProductViews(products, contentMap, tutorialIndex);
  decorateSpuGroups(spuGroups, contentMap, tutorialIndex);
  return { ok: true, products, total: products.length, spuGroups };
}

// Operations can validate/preview the exact same write and include its audit in the D1 batch.
export interface ProductPlan {
  statements: D1PreparedStatement[];
  dryRun: boolean;
}
export async function handleAdminProductsUpsert(
  env: Env,
  body: Record<string, unknown>,
  plan?: ProductPlan
): Promise<Record<string, unknown>> {
  await requireCatalogSchema(env);
  if (!plan?.dryRun) await ensureCatalogSeeded(env);

  if (typeof body.skuId !== 'string') {
    throw new ApiError(400, 'MISSING_SKU', '缺少 skuId');
  }
  const skuId = body.skuId.trim();
  if (!skuId) throw new ApiError(400, 'MISSING_SKU', '缺少 skuId');
  if (!PRODUCT_SKU_PATTERN.test(skuId)) {
    throw new ApiError(400, 'INVALID_SKU_ID', 'skuId 必须为 2–48 位小写字母、数字或连字符');
  }

  const existing = await dbFirstLocal<StoreProductRow>(
    env,
    'SELECT * FROM store_products WHERE sku_id = ?',
    skuId
  );
  const creating = !existing;
  const nowIso = new Date().toISOString();
  const sourcingPatchResult = parseSourcingPatch(body);
  if (sourcingPatchResult.provided) {
    await requireSourcingSchema(env);
  }

  const pick = <T>(value: T | undefined, fallback: T): T =>
    value === undefined ? fallback : value;

  if (creating) {
    if (body.name === undefined || body.name === null) {
      throw new ApiError(400, 'MISSING_NAME', '缺少商品名称 name');
    }
  }
  const name = pick(
    hasOwn(body, 'name')
      ? parseStringField(body.name, 'INVALID_NAME', '商品名称 name 必须为非空字符串', 120, { required: true })
      : undefined,
    existing?.name ?? ''
  );
  const subtitle = pick(
    hasOwn(body, 'subtitle')
      ? parseStringField(body.subtitle, 'INVALID_SUBTITLE', 'subtitle 必须为字符串', 160)
      : undefined,
    existing?.subtitle ?? ''
  );
  const category = pick(
    hasOwn(body, 'category')
      ? parseStringField(body.category, 'INVALID_CATEGORY', 'category 必须为字符串', 40) || 'ai'
      : undefined,
    existing?.category ?? 'ai'
  );
  const badge = pick(
    hasOwn(body, 'badge')
      ? parseStringField(body.badge, 'INVALID_BADGE', 'badge 必须为字符串', 60)
      : undefined,
    existing?.badge ?? ''
  );
  const promoTag = pick(
    hasOwn(body, 'promoTag')
      ? parseStringField(body.promoTag, 'INVALID_PROMO_TAG', 'promoTag 必须为字符串', 60)
      : undefined,
    existing?.promo_tag ?? ''
  );
  const description = pick(
    hasOwn(body, 'description')
      ? parseStringField(body.description, 'INVALID_DESCRIPTION', 'description 必须为字符串', 5000)
      : undefined,
    existing?.description ?? ''
  );
  const features = pick(
    hasOwn(body, 'features') || hasOwn(body, 'featuresJson')
      ? parseFeaturesField(hasOwn(body, 'features') ? body.features : body.featuresJson)
      : undefined,
    existing ? parseFeatures(existing.features_json) : []
  );
  const imageUrl = pick(
    hasOwn(body, 'imageUrl') ? validateImageUrl(body.imageUrl) : undefined,
    existing?.image_url ?? ''
  );

  const priceCents = pick(
    parsePriceCentsField(body, 'priceCents', 'price', 'INVALID_PRICE', 'priceCents', creating),
    existing?.price_cents ?? 0
  );
  if (!Number.isSafeInteger(priceCents) || priceCents < 0) {
    throw new ApiError(400, 'INVALID_PRICE', 'priceCents 必须为非负整数（单位：分）');
  }
  const memberPriceCents = pick(
    parsePriceCentsField(body, 'memberPriceCents', 'memberPrice', 'INVALID_MEMBER_PRICE', 'memberPriceCents', false),
    existing?.member_price_cents ?? 0
  );
  if (!Number.isSafeInteger(memberPriceCents) || memberPriceCents < 0) {
    throw new ApiError(400, 'INVALID_MEMBER_PRICE', 'memberPriceCents 必须为非负整数（单位：分）');
  }
  const originalPriceCents = pick(
    parsePriceCentsField(body, 'originalPriceCents', 'originalPrice', 'INVALID_ORIGINAL_PRICE', 'originalPriceCents', false),
    existing?.original_price_cents ?? 0
  );
  if (!Number.isSafeInteger(originalPriceCents) || originalPriceCents < 0) {
    throw new ApiError(400, 'INVALID_ORIGINAL_PRICE', 'originalPriceCents 必须为非负整数（单位：分）');
  }

  let checkoutMode: DynamicCheckoutMode;
  if (hasOwn(body, 'checkoutMode') && body.checkoutMode !== undefined && body.checkoutMode !== null) {
    if (
      typeof body.checkoutMode !== 'string' ||
      !(VALID_CHECKOUT_MODES as string[]).includes(body.checkoutMode.trim())
    ) {
      throw new ApiError(400, 'INVALID_CHECKOUT_MODE', 'checkoutMode 仅支持 online / manual / inquiry');
    }
    checkoutMode = body.checkoutMode.trim() as DynamicCheckoutMode;
  } else {
    checkoutMode = existing?.checkout_mode ?? 'manual';
  }

  let fulfillmentKind: DynamicFulfillmentKind;
  if (
    hasOwn(body, 'fulfillmentKind') &&
    body.fulfillmentKind !== undefined &&
    body.fulfillmentKind !== null
  ) {
    if (
      typeof body.fulfillmentKind !== 'string' ||
      !(VALID_FULFILLMENT_KINDS as string[]).includes(body.fulfillmentKind.trim())
    ) {
      throw new ApiError(
        400,
        'INVALID_FULFILLMENT_KIND',
        'fulfillmentKind 仅支持 voucher_topup / membership_annual / manual_service / bundle_pro_plus_sku'
      );
    }
    fulfillmentKind = body.fulfillmentKind.trim() as DynamicFulfillmentKind;
  } else {
    fulfillmentKind = existing?.fulfillment_kind ?? 'voucher_topup';
  }

  let bundleTargetSku = existing?.bundle_target_sku ?? '';
  if (hasOwn(body, 'bundleTargetSku') && body.bundleTargetSku !== undefined && body.bundleTargetSku !== null) {
    if (typeof body.bundleTargetSku !== 'string') {
      throw new ApiError(400, 'INVALID_BUNDLE_TARGET_SKU', 'bundleTargetSku 必须为字符串');
    }
    const trimmed = body.bundleTargetSku.trim();
    if (trimmed && !PRODUCT_SKU_PATTERN.test(trimmed)) {
      throw new ApiError(400, 'INVALID_BUNDLE_TARGET_SKU', 'bundleTargetSku 必须为空或合法 SKU');
    }
    bundleTargetSku = trimmed;
  }

  let requiresAccountInput = existing ? Number(existing.requires_account_input) : 0;
  if (hasOwn(body, 'requiresAccountInput') && body.requiresAccountInput !== undefined && body.requiresAccountInput !== null) {
    requiresAccountInput = parseBoolField(
      body.requiresAccountInput,
      'INVALID_REQUIRES_ACCOUNT_INPUT',
      'requiresAccountInput 必须为布尔值'
    )
      ? 1
      : 0;
  }
  const accountInputLabel = pick(
    hasOwn(body, 'accountInputLabel')
      ? parseStringField(
          body.accountInputLabel,
          'INVALID_ACCOUNT_INPUT_LABEL',
          'accountInputLabel 必须为字符串',
          120
        )
      : undefined,
    existing?.account_input_label ?? ''
  );

  let stockThreshold = existing ? Number(existing.stock_threshold) : 5;
  if (hasOwn(body, 'stockThreshold') && body.stockThreshold !== undefined && body.stockThreshold !== null) {
    const value = parseNonNegativeInt(
      body.stockThreshold,
      'INVALID_STOCK_THRESHOLD',
      'stockThreshold 必须为非负整数'
    );
    if (value > 1000000) {
      throw new ApiError(400, 'INVALID_STOCK_THRESHOLD', 'stockThreshold 过大');
    }
    stockThreshold = value;
  }

  const inventoryReady = await isInventorySchemaReady(env);
  const inventoryModeProvided =
    (hasOwn(body, 'inventoryMode') && body.inventoryMode !== undefined && body.inventoryMode !== null) ||
    (hasOwn(body, 'inventory_mode') && body.inventory_mode !== undefined && body.inventory_mode !== null);
  const serviceQuotaProvided =
    (hasOwn(body, 'serviceQuota') && body.serviceQuota !== undefined && body.serviceQuota !== null) ||
    (hasOwn(body, 'service_quota') && body.service_quota !== undefined && body.service_quota !== null);
  if ((inventoryModeProvided || serviceQuotaProvided) && !inventoryReady) {
    throw new ApiError(
      503,
      'STORE_SCHEMA_NOT_READY',
      '库存模型数据表尚未迁移（请先应用 0011_inventory_mode_and_heartbeat.sql）'
    );
  }
  let inventoryMode: InventoryMode;
  if (inventoryModeProvided) {
    const rawMode = hasOwn(body, 'inventoryMode') ? body.inventoryMode : body.inventory_mode;
    if (typeof rawMode !== 'string' || !isInventoryMode(rawMode.trim())) {
      throw new ApiError(
        400,
        'INVALID_INVENTORY_MODE',
        `inventoryMode 仅支持 ${INVENTORY_MODES.join(' / ')}`
      );
    }
    inventoryMode = rawMode.trim() as InventoryMode;
  } else if (existing) {
    inventoryMode = normalizeInventoryMode(existing.inventory_mode, existing);
  } else {
    inventoryMode = inferInventoryMode({
      sku_id: skuId,
      category,
      fulfillment_kind: fulfillmentKind,
    });
  }
  let serviceQuota = existing ? normalizeServiceQuota(existing.service_quota) : 0;
  if (serviceQuotaProvided) {
    const rawQuota = hasOwn(body, 'serviceQuota') ? body.serviceQuota : body.service_quota;
    const numeric =
      typeof rawQuota === 'string' && rawQuota.trim() !== '' ? Number(rawQuota) : rawQuota;
    if (
      typeof numeric !== 'number' ||
      !Number.isInteger(numeric) ||
      numeric < 0 ||
      numeric > 1_000_000_000
    ) {
      throw new ApiError(400, 'INVALID_SERVICE_QUOTA', 'serviceQuota 必须为非负整数');
    }
    serviceQuota = numeric;
  }

  let sortOrder = existing ? Number(existing.sort_order) : 100;
  if (hasOwn(body, 'sortOrder') && body.sortOrder !== undefined && body.sortOrder !== null) {
    if (
      typeof body.sortOrder !== 'number' ||
      !Number.isInteger(body.sortOrder) ||
      Math.abs(body.sortOrder) > 1000000
    ) {
      throw new ApiError(400, 'INVALID_SORT_ORDER', 'sortOrder 必须为整数');
    }
    sortOrder = body.sortOrder;
  }

  let active = existing ? Number(existing.active) : 1;
  if (hasOwn(body, 'active') && body.active !== undefined && body.active !== null) {
    active = parseBoolField(body.active, 'INVALID_ACTIVE', 'active 必须为布尔值') ? 1 : 0;
  }

  // ---- 0007 SPU 多规格字段（spuId / specLabel / specSortOrder / isDefaultSpec） ----
  const spuSchemaReady = await isSpuSchemaReady(env);
  const spuFieldsProvided =
    (hasOwn(body, 'spuId') && body.spuId !== undefined && body.spuId !== null) ||
    (hasOwn(body, 'specLabel') && body.specLabel !== undefined && body.specLabel !== null) ||
    (hasOwn(body, 'specSortOrder') && body.specSortOrder !== undefined && body.specSortOrder !== null) ||
    (hasOwn(body, 'isDefaultSpec') && body.isDefaultSpec !== undefined && body.isDefaultSpec !== null);
  if (spuFieldsProvided && !spuSchemaReady) {
    await requireSpuSchema(env);
  }
  const existingMap = spuSchemaReady
    ? await dbFirstLocal<StoreSkuSpuMapRow>(
        env,
        'SELECT * FROM store_sku_spu_map WHERE sku_id = ?',
        skuId
      )
    : null;

  let restoreStandalone = false;
  let explicitSpuProvided = false;
  let targetSpuId: string | null = existingMap ? String(existingMap.spu_id ?? '').trim() || null : null;
  if (hasOwn(body, 'spuId') && body.spuId !== undefined && body.spuId !== null) {
    if (typeof body.spuId !== 'string') {
      throw new ApiError(400, 'INVALID_SPU_ID', 'spuId 必须为字符串');
    }
    const rawSpuId = body.spuId.trim();
    if (rawSpuId === '') {
      restoreStandalone = true;
    } else {
      if (!SPU_ID_PATTERN.test(rawSpuId)) {
        throw new ApiError(
          400,
          'INVALID_SPU_ID',
          'spuId 必须为 1–64 位字母、数字、点、下划线或连字符，且以字母或数字开头'
        );
      }
      if (rawSpuId === STORE_PRO_SKU_ID || skuId === STORE_PRO_SKU_ID) {
        throw new ApiError(
          400,
          'STORE_PRO_SPU_FORBIDDEN',
          'store-pro 必须保持独立单规格，不能加入普通多规格 SPU'
        );
      }
      explicitSpuProvided = true;
      targetSpuId = rawSpuId;
    }
  }

  let specLabelPatch: string | undefined;
  if (hasOwn(body, 'specLabel') && body.specLabel !== undefined && body.specLabel !== null) {
    specLabelPatch = parseSpecLabelValue(body.specLabel);
  }
  let specSortOrderPatch: number | undefined;
  if (hasOwn(body, 'specSortOrder') && body.specSortOrder !== undefined && body.specSortOrder !== null) {
    specSortOrderPatch = parseSpecSortOrderValue(body.specSortOrder);
  }
  let isDefaultSpecPatch: boolean | undefined;
  if (hasOwn(body, 'isDefaultSpec') && body.isDefaultSpec !== undefined && body.isDefaultSpec !== null) {
    isDefaultSpecPatch = parseBoolField(
      body.isDefaultSpec,
      'INVALID_IS_DEFAULT_SPEC',
      'isDefaultSpec 必须为布尔值'
    );
  }

  if (skuId === STORE_PRO_SKU_ID) {
    if (specLabelPatch && specLabelPatch.length > 0) {
      throw new ApiError(
        400,
        'STORE_PRO_SPU_FORBIDDEN',
        'store-pro 必须保持独立单规格，specLabel 必须为空'
      );
    }
    if (isDefaultSpecPatch === false) {
      throw new ApiError(400, 'INVALID_IS_DEFAULT_SPEC', 'store-pro 始终为默认规格');
    }
    if (spuSchemaReady && existingMap) restoreStandalone = true;
  }

  if (restoreStandalone) {
    if (specLabelPatch && specLabelPatch.length > 0) {
      throw new ApiError(400, 'INVALID_SPEC_LABEL', '恢复独立商品时 specLabel 必须为空');
    }
    if (isDefaultSpecPatch === false) {
      throw new ApiError(400, 'INVALID_IS_DEFAULT_SPEC', '独立商品始终为默认规格');
    }
  }

  const wantsMapWrite =
    spuSchemaReady &&
    !restoreStandalone &&
    skuId !== STORE_PRO_SKU_ID &&
    (explicitSpuProvided ||
      specLabelPatch !== undefined ||
      specSortOrderPatch !== undefined ||
      isDefaultSpecPatch !== undefined);

  const mapStatements: D1PreparedStatement[] = [];
  if (spuSchemaReady && restoreStandalone && existingMap) {
    mapStatements.push(prepareLocal(env, 'DELETE FROM store_sku_spu_map WHERE sku_id = ?', skuId));
  } else if (wantsMapWrite) {
    const mapSpuId = targetSpuId ?? skuId;
    let finalIsDefault = isDefaultSpecPatch;
    if (finalIsDefault === undefined) {
      const members = await listEffectiveMembers(env);
      const otherDefaults = members.some(
        (m) => String(m.row.sku_id) !== skuId && m.spu.spuId === mapSpuId && m.spu.isDefaultSpec
      );
      const stayingInSameGroup = Boolean(existingMap) && String(existingMap?.spu_id) === mapSpuId;
      finalIsDefault = stayingInSameGroup ? Number(existingMap?.is_default_spec) === 1 : !otherDefaults;
    }
    const finalSpecLabel =
      specLabelPatch !== undefined ? specLabelPatch : String(existingMap?.spec_label ?? '');
    const finalSpecSortOrder =
      specSortOrderPatch !== undefined
        ? specSortOrderPatch
        : existingMap
          ? Number(existingMap.spec_sort_order)
          : DEFAULT_SPEC_SORT_ORDER;
    if (finalIsDefault) {
      mapStatements.push(
        prepareLocal(
          env,
          'UPDATE store_sku_spu_map SET is_default_spec = 0, updated_at = ? WHERE spu_id = ? AND sku_id <> ? AND is_default_spec = 1',
          nowIso,
          mapSpuId,
          skuId
        )
      );
      // 隐式默认锚点（sku_id === spuId 且尚无映射行）显式落一行非默认，避免同组双默认
      const anchorRow = await dbFirstLocal<StoreProductRow>(
        env,
        'SELECT * FROM store_products WHERE sku_id = ?',
        mapSpuId
      );
      if (anchorRow && mapSpuId !== skuId && mapSpuId !== STORE_PRO_SKU_ID) {
        const anchorMap = await dbFirstLocal<StoreSkuSpuMapRow>(
          env,
          'SELECT * FROM store_sku_spu_map WHERE sku_id = ?',
          mapSpuId
        );
        if (!anchorMap) {
          mapStatements.push(
            prepareLocal(
              env,
              `INSERT INTO store_sku_spu_map
                 (sku_id, spu_id, spec_label, spec_sort_order, is_default_spec, created_at, updated_at)
               VALUES (?, ?, '', ?, 0, ?, ?)
               ON CONFLICT(sku_id) DO UPDATE SET is_default_spec = 0, updated_at = excluded.updated_at`,
              mapSpuId,
              mapSpuId,
              Number(anchorRow.sort_order) || 0,
              nowIso,
              nowIso
            )
          );
        }
      }
    }
    mapStatements.push(
      prepareLocal(
        env,
        `INSERT INTO store_sku_spu_map
           (sku_id, spu_id, spec_label, spec_sort_order, is_default_spec, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(sku_id) DO UPDATE SET
           spu_id = excluded.spu_id,
           spec_label = excluded.spec_label,
           spec_sort_order = excluded.spec_sort_order,
           is_default_spec = excluded.is_default_spec,
           updated_at = excluded.updated_at`,
        skuId,
        mapSpuId,
        finalSpecLabel,
        finalSpecSortOrder,
        finalIsDefault ? 1 : 0,
        existingMap?.created_at ?? nowIso,
        nowIso
      )
    );
  }

  const productV2Ready = await isProductV2ColumnsReady(env);
  const contentSchemaReady = await isProductContentSchemaReady(env);

  let purchaseMode: 'guest' | 'member_only' =
    existing && existing.purchase_mode === 'member_only' ? 'member_only' : 'guest';
  if (hasOwn(body, 'purchaseMode') && body.purchaseMode !== undefined && body.purchaseMode !== null) {
    if (
      typeof body.purchaseMode !== 'string' ||
      !['guest', 'member_only'].includes(body.purchaseMode.trim())
    ) {
      throw new ApiError(400, 'INVALID_PURCHASE_MODE', 'purchaseMode 仅支持 guest / member_only');
    }
    purchaseMode = body.purchaseMode.trim() as 'guest' | 'member_only';
  }
  let deliveryLabel =
    existing && typeof existing.delivery_label === 'string' ? existing.delivery_label : '';
  if (hasOwn(body, 'deliveryLabel') && body.deliveryLabel !== undefined && body.deliveryLabel !== null) {
    deliveryLabel = parseStringField(
      body.deliveryLabel,
      'INVALID_DELIVERY_LABEL',
      'deliveryLabel 必须为字符串',
      80
    );
  }
  let tutorialSlug: string | null =
    existing && typeof existing.tutorial_slug === 'string' && existing.tutorial_slug
      ? existing.tutorial_slug
      : null;
  if (hasOwn(body, 'tutorialSlug')) {
    const rawSlug = body.tutorialSlug;
    if (rawSlug === null || rawSlug === '') {
      tutorialSlug = null;
    } else if (typeof rawSlug !== 'string') {
      throw new ApiError(400, 'INVALID_TUTORIAL_SLUG', 'tutorialSlug 必须为字符串或 null');
    } else {
      const slug = rawSlug.trim();
      if (!TUTORIAL_SLUG_PATTERN.test(slug)) {
        throw new ApiError(
          400,
          'INVALID_TUTORIAL_SLUG',
          'tutorialSlug 必须为 2–64 位小写字母、数字或连字符'
        );
      }
      tutorialSlug = slug;
    }
  }

  const readAliasField = (camel: string, snake: string): { present: boolean; value: unknown } => {
    if (hasOwn(body, camel)) return { present: true, value: body[camel] };
    if (hasOwn(body, snake)) return { present: true, value: body[snake] };
    return { present: false, value: undefined };
  };
  const detailField = readAliasField('detailMd', 'detail_md');
  const stepsField = readAliasField('usageSteps', 'usage_steps');
  const noteField = readAliasField('deliveryNote', 'delivery_note');
  const contentProvided = detailField.present || stepsField.present || noteField.present;
  let contentDetailMd: string | undefined;
  let contentUsageSteps: string[] | undefined;
  let contentDeliveryNote: string | undefined;
  if (detailField.present && detailField.value !== undefined && detailField.value !== null) {
    if (typeof detailField.value !== 'string') {
      throw new ApiError(400, 'INVALID_DETAIL_MD', 'detailMd 必须为字符串');
    }
    if (detailField.value.length > 20000) {
      throw new ApiError(400, 'INVALID_DETAIL_MD', 'detailMd 长度不能超过 20000 字符');
    }
    contentDetailMd = detailField.value;
  }
  if (noteField.present && noteField.value !== undefined && noteField.value !== null) {
    if (typeof noteField.value !== 'string') {
      throw new ApiError(400, 'INVALID_DELIVERY_NOTE', 'deliveryNote 必须为字符串');
    }
    if (noteField.value.length > 2000) {
      throw new ApiError(400, 'INVALID_DELIVERY_NOTE', 'deliveryNote 长度不能超过 2000 字符');
    }
    contentDeliveryNote = noteField.value;
  }
  if (stepsField.present && stepsField.value !== undefined && stepsField.value !== null) {
    let rawSteps: unknown = stepsField.value;
    if (typeof rawSteps === 'string') {
      rawSteps = rawSteps.split(/\r?\n/);
    }
    if (!Array.isArray(rawSteps)) {
      throw new ApiError(400, 'INVALID_USAGE_STEPS', 'usageSteps 必须为字符串数组');
    }
    const steps: string[] = [];
    for (const item of rawSteps) {
      if (typeof item !== 'string') {
        throw new ApiError(400, 'INVALID_USAGE_STEPS', 'usageSteps 必须为字符串数组');
      }
      const trimmed = item.trim();
      if (!trimmed) continue;
      if (trimmed.length > 200) {
        throw new ApiError(400, 'INVALID_USAGE_STEPS', 'usageSteps 每项不能超过 200 字符');
      }
      steps.push(trimmed);
    }
    if (steps.length > 20) {
      throw new ApiError(400, 'INVALID_USAGE_STEPS', 'usageSteps 最多 20 项');
    }
    contentUsageSteps = steps;
  }

  const featuresJson = JSON.stringify(features);
  const createdAt = existing?.created_at ?? nowIso;

  const productColumns = [
    'sku_id', 'name', 'subtitle', 'category', 'badge', 'promo_tag', 'description', 'features_json',
    'image_url', 'price_cents', 'member_price_cents', 'original_price_cents', 'checkout_mode',
    'fulfillment_kind', 'bundle_target_sku', 'requires_account_input', 'account_input_label',
    'stock_threshold', 'sort_order', 'active', 'created_at', 'updated_at',
  ];
  const productValues: unknown[] = [
    skuId, name, subtitle, category, badge, promoTag, description, featuresJson, imageUrl,
    priceCents, memberPriceCents, originalPriceCents, checkoutMode, fulfillmentKind,
    bundleTargetSku, requiresAccountInput, accountInputLabel, stockThreshold, sortOrder, active,
    createdAt, nowIso,
  ];
  if (productV2Ready) {
    productColumns.push('purchase_mode', 'delivery_label', 'tutorial_slug');
    productValues.push(purchaseMode, deliveryLabel, tutorialSlug);
  }
  if (inventoryReady) {
    productColumns.push('inventory_mode', 'service_quota');
    productValues.push(inventoryMode, serviceQuota);
  }
  const productStatement = creating
    ? prepareLocal(
        env,
        `INSERT INTO store_products (${productColumns.join(', ')})
         VALUES (${productColumns.map(() => '?').join(', ')})`,
        ...productValues
      )
    : (() => {
        const updateColumns = [
          'name', 'subtitle', 'category', 'badge', 'promo_tag', 'description', 'features_json',
          'image_url', 'price_cents', 'member_price_cents', 'original_price_cents', 'checkout_mode',
          'fulfillment_kind', 'bundle_target_sku', 'requires_account_input', 'account_input_label',
          'stock_threshold', 'sort_order', 'active', 'updated_at',
        ];
        const updateValues: unknown[] = [
          name, subtitle, category, badge, promoTag, description, featuresJson, imageUrl,
          priceCents, memberPriceCents, originalPriceCents, checkoutMode, fulfillmentKind,
          bundleTargetSku, requiresAccountInput, accountInputLabel, stockThreshold, sortOrder,
          active, nowIso,
        ];
        if (productV2Ready) {
          updateColumns.push('purchase_mode', 'delivery_label', 'tutorial_slug');
          updateValues.push(purchaseMode, deliveryLabel, tutorialSlug);
        }
        if (inventoryReady) {
          updateColumns.push('inventory_mode', 'service_quota');
          updateValues.push(inventoryMode, serviceQuota);
        }
        return prepareLocal(
          env,
          `UPDATE store_products SET ${updateColumns.map((c) => `${c} = ?`).join(', ')} WHERE sku_id = ?`,
          ...updateValues,
          skuId
        );
      })();
  // 显式保存标记：此后该 SKU 的 checkout_mode 以 D1 为权威，不再受旧白名单环境兼容分支影响
  const overrideStatement = prepareLocal(
    env,
    `INSERT INTO store_product_overrides (sku_id, updated_at) VALUES (?, ?)
     ON CONFLICT(sku_id) DO UPDATE SET updated_at = excluded.updated_at`,
    skuId,
    nowIso
  );
  let sourcingStatement: D1PreparedStatement | null = null;
  if (sourcingPatchResult.provided) {
    const existingSourcing = await getSourcingForSku(env, skuId);
    sourcingStatement = buildSourcingUpsertStmt(
      env,
      skuId,
      existingSourcing,
      sourcingPatchResult.patch,
      nowIso
    );
  }
  const extraStatements: D1PreparedStatement[] = [...mapStatements];
  if (sourcingStatement) extraStatements.push(sourcingStatement);
  if (contentSchemaReady && contentProvided) {
    const existingContent = await dbFirstLocal<ProductContentRow>(
      env,
      'SELECT sku_id, detail_md, usage_steps_json, delivery_note FROM store_product_content WHERE sku_id = ?',
      skuId
    );
    const finalDetailMd =
      contentDetailMd !== undefined ? contentDetailMd : String(existingContent?.detail_md ?? '');
    const finalUsageSteps =
      contentUsageSteps !== undefined
        ? contentUsageSteps
        : parseUsageStepsJson(existingContent?.usage_steps_json);
    const finalDeliveryNote =
      contentDeliveryNote !== undefined
        ? contentDeliveryNote
        : String(existingContent?.delivery_note ?? '');
    extraStatements.push(
      prepareLocal(
        env,
        `INSERT INTO store_product_content (sku_id, detail_md, usage_steps_json, delivery_note, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(sku_id) DO UPDATE SET
           detail_md = excluded.detail_md,
           usage_steps_json = excluded.usage_steps_json,
           delivery_note = excluded.delivery_note,
           updated_at = excluded.updated_at`,
        skuId,
        finalDetailMd,
        JSON.stringify(finalUsageSteps),
        finalDeliveryNote,
        nowIso
      )
    );
  }
  if (plan) {
    plan.statements.push(productStatement, overrideStatement, ...extraStatements);
    return {
      skuId,
      name,
      priceCents,
      memberPriceCents,
      checkoutMode,
      active: !!active,
      updatedAt: nowIso,
      purchaseMode,
      deliveryLabel,
      tutorialSlug,
      inventoryMode,
      serviceQuota,
    };
  }
  if (extraStatements.length > 0) {
    const db = env.STORE_DB;
    if (!db) throw new ApiError(500, 'STORE_NOT_CONFIGURED', '服务端未绑定 D1 数据库 STORE_DB');
    await db.batch([productStatement, overrideStatement, ...extraStatements]);
  } else {
    await productStatement.run();
    await overrideStatement.run();
  }

  const product = await loadSingleAdminProduct(env, skuId);
  return { ok: true, created: creating, product };
}

export async function buildProductDeleteStatements(
  env: Env,
  skuId: string
): Promise<D1PreparedStatement[]> {
  const spuSchemaReady = await isSpuSchemaReady(env);
  const sourcingReady = await isSourcingSchemaReady(env);
  const statements: D1PreparedStatement[] = [
    prepareLocal(env, 'DELETE FROM store_products WHERE sku_id = ?', skuId),
    prepareLocal(env, 'DELETE FROM store_product_overrides WHERE sku_id = ?', skuId),
  ];
  if (spuSchemaReady) {
    statements.push(prepareLocal(env, 'DELETE FROM store_sku_spu_map WHERE sku_id = ?', skuId));
  }
  if (await hasOps(env)) {
    statements.push(prepareLocal(env, 'DELETE FROM store_sku_sources WHERE sku_id = ?', skuId));
  }
  if (sourcingReady) {
    statements.push(prepareLocal(env, 'DELETE FROM store_sku_sourcing WHERE sku_id = ?', skuId));
  }
  if (await isProductContentSchemaReady(env)) {
    statements.push(prepareLocal(env, 'DELETE FROM store_product_content WHERE sku_id = ?', skuId));
  }
  return statements;
}

export async function handleAdminProductsDelete(
  env: Env,
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  await requireCatalogSchema(env);
  await ensureCatalogSeeded(env);
  if (typeof body.skuId !== 'string' || !body.skuId.trim()) {
    throw new ApiError(400, 'MISSING_SKU', '缺少 skuId');
  }
  const skuId = body.skuId.trim();
  if (skuId === STORE_PRO_SKU_ID) {
    throw new ApiError(409, 'STORE_PRO_PROTECTED', '商店年度会员 store-pro 为核心商品，禁止删除');
  }
  const existing = await dbFirstLocal<StoreProductRow>(
    env,
    'SELECT * FROM store_products WHERE sku_id = ?',
    skuId
  );
  if (!existing) {
    throw new ApiError(404, 'SKU_NOT_FOUND', '商品不存在');
  }
  const orderRef = await dbFirstLocal<{ total: number }>(
    env,
    'SELECT COUNT(*) AS total FROM store_orders WHERE sku_id = ?',
    skuId
  );
  if (Number(orderRef?.total ?? 0) > 0) {
    throw new ApiError(
      409,
      'SKU_HAS_ORDERS',
      '该商品已有历史订单引用，不能物理删除，请改为下架（active=0）'
    );
  }
  const db = env.STORE_DB;
  if (!db) throw new ApiError(500, 'STORE_NOT_CONFIGURED', '服务端未绑定 D1 数据库 STORE_DB');
  await db.batch(await buildProductDeleteStatements(env, skuId));
  return { ok: true, skuId, deleted: true };
}

/* -------------------------------------------------------------------------- */
/* 管理端：SPU 多规格（0007）                                                   */
/* -------------------------------------------------------------------------- */

export async function handleAdminSpuCreateSku(
  env: Env,
  spuIdRaw: unknown,
  body: Record<string, unknown>,
  plan?: ProductPlan
): Promise<Record<string, unknown>> {
  await requireCatalogSchema(env);
  if (!plan?.dryRun) await ensureCatalogSeeded(env);
  await requireSpuSchema(env);
  const spuId = parseSpuIdValue(spuIdRaw);

  if (typeof body.skuId !== 'string' || !body.skuId.trim()) {
    throw new ApiError(400, 'MISSING_SKU', '缺少 skuId');
  }
  const skuId = body.skuId.trim();
  if (!PRODUCT_SKU_PATTERN.test(skuId)) {
    throw new ApiError(400, 'INVALID_SKU_ID', 'skuId 必须为 2–48 位小写字母、数字或连字符');
  }
  if (skuId === STORE_PRO_SKU_ID) {
    throw new ApiError(400, 'STORE_PRO_SPU_FORBIDDEN', 'store-pro 必须保持独立单规格，不能加入普通多规格 SPU');
  }
  const existing = await dbFirstLocal<StoreProductRow>(
    env,
    'SELECT * FROM store_products WHERE sku_id = ?',
    skuId
  );
  if (existing) {
    throw new ApiError(409, 'SKU_ALREADY_EXISTS', 'SKU 已存在，请改用商品更新接口');
  }
  const sourcingPatchResult = parseSourcingPatch(body);
  if (sourcingPatchResult.provided) {
    await requireSourcingSchema(env);
  }

  const spuCtx = await loadSpuContext(env);
  const allRows = await dbAllLocal<StoreProductRow>(env, 'SELECT * FROM store_products');
  const groupMembers = allRows
    .map((row) => ({ row, spu: effectiveSpuFor(row, spuCtx.mapBySku) }))
    .filter((m) => m.spu.spuId === spuId)
    .sort(compareSpuMembers);
  const meta = spuCtx.groupBySpuId.get(spuId) ?? null;
  if (groupMembers.length === 0 && !meta) {
    throw new ApiError(
      404,
      'SPU_NOT_FOUND',
      'SPU 不存在，请先保存归属该 SPU 的商品或先更新 SPU 信息'
    );
  }
  const baseMember =
    groupMembers.find((m) => m.spu.isDefaultSpec && Number(m.row.active) === 1) ??
    groupMembers.find((m) => m.spu.isDefaultSpec) ??
    groupMembers.find((m) => Number(m.row.active) === 1) ??
    groupMembers[0];
  const base = baseMember ? baseMember.row : null;

  if (!hasOwn(body, 'specLabel') || body.specLabel === undefined || body.specLabel === null) {
    throw new ApiError(400, 'MISSING_SPEC_LABEL', '缺少规格名 specLabel');
  }
  const specLabel = parseSpecLabelValue(body.specLabel);
  if (!specLabel) {
    throw new ApiError(400, 'MISSING_SPEC_LABEL', '缺少规格名 specLabel');
  }

  const priceCents = parsePriceCentsFlexible(
    body,
    'priceCents',
    ['priceYuan', 'price'],
    'INVALID_PRICE',
    'priceCents',
    true
  ) as number;
  if (!Number.isSafeInteger(priceCents) || priceCents < 0) {
    throw new ApiError(400, 'INVALID_PRICE', 'priceCents 必须为非负整数（单位：分）');
  }
  const memberPriceCents =
    parsePriceCentsFlexible(
      body,
      'memberPriceCents',
      ['memberPriceYuan', 'memberPrice'],
      'INVALID_MEMBER_PRICE',
      'memberPriceCents',
      false
    ) ?? 0;
  if (!Number.isSafeInteger(memberPriceCents) || memberPriceCents < 0) {
    throw new ApiError(400, 'INVALID_MEMBER_PRICE', 'memberPriceCents 必须为非负整数（单位：分）');
  }
  const originalPriceCents =
    parsePriceCentsFlexible(
      body,
      'originalPriceCents',
      ['originalPriceYuan', 'originalPrice'],
      'INVALID_ORIGINAL_PRICE',
      'originalPriceCents',
      false
    ) ?? 0;
  if (!Number.isSafeInteger(originalPriceCents) || originalPriceCents < 0) {
    throw new ApiError(400, 'INVALID_ORIGINAL_PRICE', 'originalPriceCents 必须为非负整数（单位：分）');
  }

  let checkoutMode: DynamicCheckoutMode = base?.checkout_mode ?? 'manual';
  if (hasOwn(body, 'checkoutMode') && body.checkoutMode !== undefined && body.checkoutMode !== null) {
    if (
      typeof body.checkoutMode !== 'string' ||
      !(VALID_CHECKOUT_MODES as string[]).includes(body.checkoutMode.trim())
    ) {
      throw new ApiError(400, 'INVALID_CHECKOUT_MODE', 'checkoutMode 仅支持 online / manual / inquiry');
    }
    checkoutMode = body.checkoutMode.trim() as DynamicCheckoutMode;
  }

  let fulfillmentKind: DynamicFulfillmentKind = base?.fulfillment_kind ?? 'voucher_topup';
  if (
    hasOwn(body, 'fulfillmentKind') &&
    body.fulfillmentKind !== undefined &&
    body.fulfillmentKind !== null
  ) {
    if (
      typeof body.fulfillmentKind !== 'string' ||
      !(VALID_FULFILLMENT_KINDS as string[]).includes(body.fulfillmentKind.trim())
    ) {
      throw new ApiError(
        400,
        'INVALID_FULFILLMENT_KIND',
        'fulfillmentKind 仅支持 voucher_topup / membership_annual / manual_service / bundle_pro_plus_sku'
      );
    }
    fulfillmentKind = body.fulfillmentKind.trim() as DynamicFulfillmentKind;
  }

  let bundleTargetSku = base?.bundle_target_sku ?? '';
  if (hasOwn(body, 'bundleTargetSku') && body.bundleTargetSku !== undefined && body.bundleTargetSku !== null) {
    if (typeof body.bundleTargetSku !== 'string') {
      throw new ApiError(400, 'INVALID_BUNDLE_TARGET_SKU', 'bundleTargetSku 必须为字符串');
    }
    const trimmed = body.bundleTargetSku.trim();
    if (trimmed && !PRODUCT_SKU_PATTERN.test(trimmed)) {
      throw new ApiError(400, 'INVALID_BUNDLE_TARGET_SKU', 'bundleTargetSku 必须为空或合法 SKU');
    }
    bundleTargetSku = trimmed;
  }

  let requiresAccountInput = base ? Number(base.requires_account_input) : 0;
  if (hasOwn(body, 'requiresAccountInput') && body.requiresAccountInput !== undefined && body.requiresAccountInput !== null) {
    requiresAccountInput = parseBoolField(
      body.requiresAccountInput,
      'INVALID_REQUIRES_ACCOUNT_INPUT',
      'requiresAccountInput 必须为布尔值'
    )
      ? 1
      : 0;
  }
  const accountInputLabel = hasOwn(body, 'accountInputLabel')
    ? parseStringField(
        body.accountInputLabel,
        'INVALID_ACCOUNT_INPUT_LABEL',
        'accountInputLabel 必须为字符串',
        120
      )
    : base?.account_input_label ?? '';

  let stockThreshold = base ? Number(base.stock_threshold) : 5;
  if (hasOwn(body, 'stockThreshold') && body.stockThreshold !== undefined && body.stockThreshold !== null) {
    const value = parseNonNegativeInt(
      body.stockThreshold,
      'INVALID_STOCK_THRESHOLD',
      'stockThreshold 必须为非负整数'
    );
    if (value > 1000000) {
      throw new ApiError(400, 'INVALID_STOCK_THRESHOLD', 'stockThreshold 过大');
    }
    stockThreshold = value;
  }

  let sortOrder = base ? Number(base.sort_order) : 100;
  if (hasOwn(body, 'sortOrder') && body.sortOrder !== undefined && body.sortOrder !== null) {
    if (
      typeof body.sortOrder !== 'number' ||
      !Number.isInteger(body.sortOrder) ||
      Math.abs(body.sortOrder) > 1000000
    ) {
      throw new ApiError(400, 'INVALID_SORT_ORDER', 'sortOrder 必须为整数');
    }
    sortOrder = body.sortOrder;
  }

  const active = parseStatusField(body, 1);
  const specSortOrder =
    hasOwn(body, 'specSortOrder') && body.specSortOrder !== undefined && body.specSortOrder !== null
      ? parseSpecSortOrderValue(body.specSortOrder)
      : DEFAULT_SPEC_SORT_ORDER;
  const otherDefaults = groupMembers.some((m) => m.spu.isDefaultSpec);
  let isDefaultSpec = !otherDefaults;
  if (hasOwn(body, 'isDefaultSpec') && body.isDefaultSpec !== undefined && body.isDefaultSpec !== null) {
    isDefaultSpec = parseBoolField(
      body.isDefaultSpec,
      'INVALID_IS_DEFAULT_SPEC',
      'isDefaultSpec 必须为布尔值'
    );
  }

  const baseTitle = base?.name?.trim() ? base.name : '';
  const metaTitle = meta?.title?.trim() ? meta.title : '';
  let name = sanitizeText(`${baseTitle || metaTitle || spuId}（${specLabel}）`, 120);
  if (hasOwn(body, 'name') && body.name !== undefined && body.name !== null) {
    if (typeof body.name !== 'string') {
      throw new ApiError(400, 'INVALID_NAME', '商品名称 name 必须为非空字符串');
    }
    const parsedName = sanitizeText(body.name, 120);
    if (parsedName) name = parsedName;
  }
  const subtitle = hasOwn(body, 'subtitle')
    ? parseStringField(body.subtitle, 'INVALID_SUBTITLE', 'subtitle 必须为字符串', 160)
    : inheritSpuText(base?.subtitle, meta?.subtitle);
  const category = hasOwn(body, 'category')
    ? parseStringField(body.category, 'INVALID_CATEGORY', 'category 必须为字符串', 40) ||
      inheritSpuText(base?.category, meta?.category, 'ai')
    : inheritSpuText(base?.category, meta?.category, 'ai');
  const badge = hasOwn(body, 'badge')
    ? parseStringField(body.badge, 'INVALID_BADGE', 'badge 必须为字符串', 60)
    : inheritSpuText(base?.badge, meta?.badge);
  const promoTag = hasOwn(body, 'promoTag')
    ? parseStringField(body.promoTag, 'INVALID_PROMO_TAG', 'promoTag 必须为字符串', 60)
    : inheritSpuText(base?.promo_tag, meta?.promo_tag);
  const description = hasOwn(body, 'description')
    ? parseStringField(body.description, 'INVALID_DESCRIPTION', 'description 必须为字符串', 5000)
    : inheritSpuText(base?.description, meta?.description);
  const features = hasOwn(body, 'features') || hasOwn(body, 'featuresJson')
    ? parseFeaturesField(hasOwn(body, 'features') ? body.features : body.featuresJson)
    : base
      ? parseFeatures(base.features_json)
      : [];
  const imageUrl = hasOwn(body, 'imageUrl')
    ? validateImageUrl(body.imageUrl)
    : inheritSpuText(base?.image_url, meta?.image_url);

  const inventoryReady = await isInventorySchemaReady(env);
  const spuInventoryModeProvided =
    (hasOwn(body, 'inventoryMode') && body.inventoryMode !== undefined && body.inventoryMode !== null) ||
    (hasOwn(body, 'inventory_mode') && body.inventory_mode !== undefined && body.inventory_mode !== null);
  const spuServiceQuotaProvided =
    (hasOwn(body, 'serviceQuota') && body.serviceQuota !== undefined && body.serviceQuota !== null) ||
    (hasOwn(body, 'service_quota') && body.service_quota !== undefined && body.service_quota !== null);
  if ((spuInventoryModeProvided || spuServiceQuotaProvided) && !inventoryReady) {
    throw new ApiError(
      503,
      'STORE_SCHEMA_NOT_READY',
      '库存模型数据表尚未迁移（请先应用 0011_inventory_mode_and_heartbeat.sql）'
    );
  }
  let spuInventoryMode: InventoryMode;
  if (spuInventoryModeProvided) {
    const rawMode = hasOwn(body, 'inventoryMode') ? body.inventoryMode : body.inventory_mode;
    if (typeof rawMode !== 'string' || !isInventoryMode(rawMode.trim())) {
      throw new ApiError(
        400,
        'INVALID_INVENTORY_MODE',
        `inventoryMode 仅支持 ${INVENTORY_MODES.join(' / ')}`
      );
    }
    spuInventoryMode = rawMode.trim() as InventoryMode;
  } else if (base) {
    spuInventoryMode = normalizeInventoryMode(base.inventory_mode, base);
  } else {
    spuInventoryMode = inferInventoryMode({
      sku_id: skuId,
      category,
      fulfillment_kind: fulfillmentKind,
    });
  }
  let spuServiceQuota = base ? normalizeServiceQuota(base.service_quota) : 0;
  if (spuServiceQuotaProvided) {
    const rawQuota = hasOwn(body, 'serviceQuota') ? body.serviceQuota : body.service_quota;
    const numeric =
      typeof rawQuota === 'string' && rawQuota.trim() !== '' ? Number(rawQuota) : rawQuota;
    if (
      typeof numeric !== 'number' ||
      !Number.isInteger(numeric) ||
      numeric < 0 ||
      numeric > 1_000_000_000
    ) {
      throw new ApiError(400, 'INVALID_SERVICE_QUOTA', 'serviceQuota 必须为非负整数');
    }
    spuServiceQuota = numeric;
  }

  const nowIso = new Date().toISOString();
  const featuresJson = JSON.stringify(features);
  const spuV2Ready = await isProductV2ColumnsReady(env);
  let spuPurchaseMode: 'guest' | 'member_only' =
    base && base.purchase_mode === 'member_only' ? 'member_only' : 'guest';
  if (hasOwn(body, 'purchaseMode') && body.purchaseMode !== undefined && body.purchaseMode !== null) {
    if (
      typeof body.purchaseMode !== 'string' ||
      !['guest', 'member_only'].includes(body.purchaseMode.trim())
    ) {
      throw new ApiError(400, 'INVALID_PURCHASE_MODE', 'purchaseMode 仅支持 guest / member_only');
    }
    spuPurchaseMode = body.purchaseMode.trim() as 'guest' | 'member_only';
  }
  let spuDeliveryLabel =
    base && typeof base.delivery_label === 'string' ? base.delivery_label : '';
  if (hasOwn(body, 'deliveryLabel') && body.deliveryLabel !== undefined && body.deliveryLabel !== null) {
    spuDeliveryLabel = parseStringField(
      body.deliveryLabel,
      'INVALID_DELIVERY_LABEL',
      'deliveryLabel 必须为字符串',
      80
    );
  }
  let spuTutorialSlug: string | null =
    base && typeof base.tutorial_slug === 'string' && base.tutorial_slug ? base.tutorial_slug : null;
  if (hasOwn(body, 'tutorialSlug')) {
    const rawSlug = body.tutorialSlug;
    if (rawSlug === null || rawSlug === '') {
      spuTutorialSlug = null;
    } else if (typeof rawSlug !== 'string') {
      throw new ApiError(400, 'INVALID_TUTORIAL_SLUG', 'tutorialSlug 必须为字符串或 null');
    } else {
      const slug = rawSlug.trim();
      if (!TUTORIAL_SLUG_PATTERN.test(slug)) {
        throw new ApiError(400, 'INVALID_TUTORIAL_SLUG', 'tutorialSlug 必须为 2–64 位小写字母、数字或连字符');
      }
      spuTutorialSlug = slug;
    }
  }
  const spuColumns = [
    'sku_id', 'name', 'subtitle', 'category', 'badge', 'promo_tag', 'description', 'features_json',
    'image_url', 'price_cents', 'member_price_cents', 'original_price_cents', 'checkout_mode',
    'fulfillment_kind', 'bundle_target_sku', 'requires_account_input', 'account_input_label',
    'stock_threshold', 'sort_order', 'active', 'created_at', 'updated_at',
  ];
  const spuValues: unknown[] = [
    skuId, name, subtitle, category, badge, promoTag, description, featuresJson, imageUrl,
    priceCents, memberPriceCents, originalPriceCents, checkoutMode, fulfillmentKind,
    bundleTargetSku, requiresAccountInput, accountInputLabel, stockThreshold, sortOrder, active,
    nowIso, nowIso,
  ];
  if (spuV2Ready) {
    spuColumns.push('purchase_mode', 'delivery_label', 'tutorial_slug');
    spuValues.push(spuPurchaseMode, spuDeliveryLabel, spuTutorialSlug);
  }
  if (inventoryReady) {
    spuColumns.push('inventory_mode', 'service_quota');
    spuValues.push(spuInventoryMode, spuServiceQuota);
  }
  const statements: D1PreparedStatement[] = [
    prepareLocal(
      env,
      `INSERT INTO store_products (${spuColumns.join(', ')})
       VALUES (${spuColumns.map(() => '?').join(', ')})`,
      ...spuValues
    ),
    prepareLocal(
      env,
      `INSERT INTO store_product_overrides (sku_id, updated_at) VALUES (?, ?)
       ON CONFLICT(sku_id) DO UPDATE SET updated_at = excluded.updated_at`,
      skuId,
      nowIso
    ),
  ];
  if (isDefaultSpec) {
    statements.push(
      prepareLocal(
        env,
        'UPDATE store_sku_spu_map SET is_default_spec = 0, updated_at = ? WHERE spu_id = ? AND sku_id <> ? AND is_default_spec = 1',
        nowIso,
        spuId,
        skuId
      )
    );
    const anchorRow = await dbFirstLocal<StoreProductRow>(
      env,
      'SELECT * FROM store_products WHERE sku_id = ?',
      spuId
    );
    if (anchorRow && spuId !== skuId && !spuCtx.mapBySku.has(spuId)) {
      statements.push(
        prepareLocal(
          env,
          `INSERT INTO store_sku_spu_map
             (sku_id, spu_id, spec_label, spec_sort_order, is_default_spec, created_at, updated_at)
           VALUES (?, ?, '', ?, 0, ?, ?)
           ON CONFLICT(sku_id) DO UPDATE SET is_default_spec = 0, updated_at = excluded.updated_at`,
          spuId,
          spuId,
          Number(anchorRow.sort_order) || 0,
          nowIso,
          nowIso
        )
      );
    }
  }
  statements.push(
    prepareLocal(
      env,
      `INSERT INTO store_sku_spu_map
         (sku_id, spu_id, spec_label, spec_sort_order, is_default_spec, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      skuId,
      spuId,
      specLabel,
      specSortOrder,
      isDefaultSpec ? 1 : 0,
      nowIso,
      nowIso
    )
  );
  if (sourcingPatchResult.provided) {
    statements.push(buildSourcingUpsertStmt(env, skuId, null, sourcingPatchResult.patch, nowIso));
  }
  const db = env.STORE_DB;
  if (!db) throw new ApiError(500, 'STORE_NOT_CONFIGURED', '服务端未绑定 D1 数据库 STORE_DB');
  if (plan) {
    plan.statements.push(...statements);
    return {
      skuId,
      spuId,
      name,
      priceCents,
      memberPriceCents,
      checkoutMode,
      active: !!active,
      updatedAt: nowIso,
      inventoryMode: spuInventoryMode,
      serviceQuota: spuServiceQuota,
    };
  }
  await db.batch(statements);

  const product = await loadSingleAdminProduct(env, skuId);
  return { ok: true, created: true, spuId, product };
}

export async function handleAdminSpuUpdate(
  env: Env,
  spuIdRaw: unknown,
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  await requireCatalogSchema(env);
  await ensureCatalogSeeded(env);
  await requireSpuSchema(env);
  const pathSpuId = typeof spuIdRaw === 'string' ? spuIdRaw.trim() : '';
  const spuId = parseSpuIdValue(pathSpuId || body.spuId);

  const spuCtx = await loadSpuContext(env);
  const allRows = await dbAllLocal<StoreProductRow>(env, 'SELECT * FROM store_products');
  const groupMembers = allRows
    .map((row) => ({ row, spu: effectiveSpuFor(row, spuCtx.mapBySku) }))
    .filter((m) => m.spu.spuId === spuId)
    .sort(compareSpuMembers);
  const existingMeta = spuCtx.groupBySpuId.get(spuId) ?? null;
  if (groupMembers.length === 0 && !existingMeta) {
    throw new ApiError(404, 'SPU_NOT_FOUND', 'SPU 不存在');
  }
  const defaultMember =
    groupMembers.find((m) => m.spu.isDefaultSpec && Number(m.row.active) === 1) ??
    groupMembers.find((m) => m.spu.isDefaultSpec) ??
    groupMembers.find((m) => Number(m.row.active) === 1) ??
    groupMembers[0];
  const defaultSku = defaultMember ? defaultMember.row : null;

  const readAlias = (camel: string, snake: string): { present: boolean; value: unknown } => {
    if (hasOwn(body, camel)) return { present: true, value: body[camel] };
    if (hasOwn(body, snake)) return { present: true, value: body[snake] };
    return { present: false, value: undefined };
  };

  const next = {
    title: existingMeta ? String(existingMeta.title ?? '') : '',
    subtitle: existingMeta ? String(existingMeta.subtitle ?? '') : '',
    description: existingMeta ? String(existingMeta.description ?? '') : '',
    category: existingMeta ? String(existingMeta.category ?? '') : '',
    imageUrl: existingMeta ? String(existingMeta.image_url ?? '') : '',
    badge: existingMeta ? String(existingMeta.badge ?? '') : '',
    promoTag: existingMeta ? String(existingMeta.promo_tag ?? '') : '',
    sortOrder: existingMeta
      ? Number(existingMeta.sort_order) || 0
      : Number(defaultSku?.sort_order ?? 100) || 0,
  };

  const titleField = readAlias('title', 'title');
  if (titleField.present && titleField.value !== undefined) {
    next.title = parseStringField(titleField.value, 'INVALID_TITLE', 'title 必须为字符串', 120);
  }
  const subtitleField = readAlias('subtitle', 'subtitle');
  if (subtitleField.present && subtitleField.value !== undefined) {
    next.subtitle = parseStringField(subtitleField.value, 'INVALID_SUBTITLE', 'subtitle 必须为字符串', 160);
  }
  const descriptionField = readAlias('description', 'description');
  if (descriptionField.present && descriptionField.value !== undefined) {
    next.description = parseStringField(
      descriptionField.value,
      'INVALID_DESCRIPTION',
      'description 必须为字符串',
      5000
    );
  }
  const categoryField = readAlias('category', 'category');
  if (categoryField.present && categoryField.value !== undefined) {
    next.category = parseStringField(categoryField.value, 'INVALID_CATEGORY', 'category 必须为字符串', 40);
  }
  const imageUrlField = readAlias('imageUrl', 'image_url');
  if (imageUrlField.present && imageUrlField.value !== undefined) {
    next.imageUrl = validateImageUrl(imageUrlField.value);
  }
  const badgeField = readAlias('badge', 'badge');
  if (badgeField.present && badgeField.value !== undefined) {
    next.badge = parseStringField(badgeField.value, 'INVALID_BADGE', 'badge 必须为字符串', 60);
  }
  const promoTagField = readAlias('promoTag', 'promo_tag');
  if (promoTagField.present && promoTagField.value !== undefined) {
    next.promoTag = parseStringField(promoTagField.value, 'INVALID_PROMO_TAG', 'promoTag 必须为字符串', 60);
  }
  const sortOrderField = readAlias('sortOrder', 'sort_order');
  if (sortOrderField.present && sortOrderField.value !== undefined && sortOrderField.value !== null) {
    if (
      typeof sortOrderField.value !== 'number' ||
      !Number.isInteger(sortOrderField.value) ||
      Math.abs(sortOrderField.value) > 1000000
    ) {
      throw new ApiError(400, 'INVALID_SORT_ORDER', 'sortOrder 必须为整数');
    }
    next.sortOrder = sortOrderField.value;
  }

  const nowIso = new Date().toISOString();
  await dbRunLocal(
    env,
    `INSERT INTO store_spu_groups
       (spu_id, title, subtitle, description, category, image_url, badge, promo_tag, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(spu_id) DO UPDATE SET
       title = excluded.title,
       subtitle = excluded.subtitle,
       description = excluded.description,
       category = excluded.category,
       image_url = excluded.image_url,
       badge = excluded.badge,
       promo_tag = excluded.promo_tag,
       sort_order = excluded.sort_order,
       updated_at = excluded.updated_at`,
    spuId,
    next.title,
    next.subtitle,
    next.description,
    next.category,
    next.imageUrl,
    next.badge,
    next.promoTag,
    next.sortOrder,
    existingMeta?.created_at ?? nowIso,
    nowIso
  );

  const savedMeta = await dbFirstLocal<StoreSpuGroupRow>(
    env,
    'SELECT * FROM store_spu_groups WHERE spu_id = ?',
    spuId
  );
  const groupMeta = savedMeta ? toSpuGroupMetaView(savedMeta) : null;
  const ctxAfter = await loadSpuContext(env);
  const rowsAfter = await dbAllLocal<StoreProductRow>(env, 'SELECT * FROM store_products');
  const stats = await loadProductStats(env);
  const sourcingMap = await loadSourcingMap(env);
  const spuGroups = buildSpuGroups(
    env,
    rowsAfter,
    stats,
    ctxAfter,
    { includeInactive: true },
    sourcingMap
  );
  const spuGroup = spuGroups.find((g) => g.spuId === spuId) ?? null;
  return { ok: true, spuId, groupMeta, spuGroup };
}

/* -------------------------------------------------------------------------- */
/* 管理端：优惠券 CRUD                                                         */
/* -------------------------------------------------------------------------- */

export function toCouponView(row: StoreCouponRow): Record<string, unknown> {
  const applicableSkus = parseApplicableSkus(row.applicable_skus_json);
  const maxUses = Number(row.max_uses) || 0;
  const usedCount = Number(row.used_count) || 0;
  return {
    code: row.code,
    title: row.title,
    discountType: row.discount_type,
    discountValue: Number(row.discount_value),
    minAmountCents: Number(row.min_amount_cents),
    minAmount: centsToYuan(Number(row.min_amount_cents)),
    applicableSkus: applicableSkus.length > 0 ? applicableSkus : null,
    maxUses,
    usedCount,
    remainingUses: maxUses > 0 ? Math.max(0, maxUses - usedCount) : null,
    exhausted: maxUses > 0 && usedCount >= maxUses,
    startsAt: row.starts_at ?? null,
    expiresAt: row.expires_at ?? null,
    active: Number(row.active) === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseIsoDateField(
  raw: unknown,
  code: string,
  label: string
): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw new ApiError(400, code, `${label} 必须为 ISO 时间字符串或 null`);
  }
  const text = raw.trim();
  if (!text) return null;
  if (text.length > 64 || !Number.isFinite(Date.parse(text))) {
    throw new ApiError(400, code, `${label} 必须为合法 ISO 时间字符串`);
  }
  return text;
}

export async function handleAdminCouponsList(
  env: Env,
  _body: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  await requireCatalogSchema(env);
  await ensureCatalogSeeded(env);
  const rows = await dbAllLocal<StoreCouponRow>(
    env,
    'SELECT * FROM store_coupons ORDER BY created_at DESC, code ASC'
  );
  const coupons = rows.map(toCouponView);
  return { ok: true, coupons, total: coupons.length };
}

export async function handleAdminCouponsUpsert(
  env: Env,
  body: Record<string, unknown>,
  plan?: { statements: D1PreparedStatement[] }
): Promise<Record<string, unknown>> {
  await requireCatalogSchema(env);
  await ensureCatalogSeeded(env);

  if (typeof body.code !== 'string') {
    throw new ApiError(400, 'MISSING_COUPON_CODE', '缺少优惠码 code');
  }
  const code = normalizeCouponCode(body.code);
  if (!code) throw new ApiError(400, 'MISSING_COUPON_CODE', '缺少优惠码 code');
  if (!COUPON_CODE_PATTERN.test(code)) {
    throw new ApiError(
      400,
      'INVALID_COUPON_CODE',
      '优惠码必须为 3–32 位大写字母、数字、连字符或下划线'
    );
  }
  const existing = await fetchCouponRow(env, code);
  const creating = !existing;
  const nowIso = new Date().toISOString();

  if (creating && (body.title === undefined || body.title === null)) {
    throw new ApiError(400, 'MISSING_COUPON_TITLE', '缺少优惠券标题 title');
  }
  if (creating && (body.discountType === undefined || body.discountType === null)) {
    throw new ApiError(400, 'MISSING_DISCOUNT_TYPE', '缺少折扣类型 discountType');
  }
  if (creating && (body.discountValue === undefined || body.discountValue === null)) {
    throw new ApiError(400, 'MISSING_DISCOUNT_VALUE', '缺少折扣值 discountValue');
  }

  const title = hasOwn(body, 'title')
    ? parseStringField(body.title, 'INVALID_COUPON_TITLE', '优惠券标题 title 必须为非空字符串', 120, { required: true })
    : existing?.title ?? '';

  let discountType: 'fixed_cents' | 'percent';
  if (hasOwn(body, 'discountType') && body.discountType !== undefined && body.discountType !== null) {
    const raw = typeof body.discountType === 'string' ? body.discountType.trim() : '';
    if (raw !== 'fixed_cents' && raw !== 'percent') {
      throw new ApiError(400, 'INVALID_DISCOUNT_TYPE', 'discountType 仅支持 fixed_cents 或 percent');
    }
    discountType = raw;
  } else {
    discountType = existing?.discount_type ?? 'fixed_cents';
  }

  let discountValue: number;
  if (hasOwn(body, 'discountValue') && body.discountValue !== undefined && body.discountValue !== null) {
    if (
      typeof body.discountValue !== 'number' ||
      !Number.isSafeInteger(body.discountValue)
    ) {
      throw new ApiError(400, 'INVALID_DISCOUNT_VALUE', 'discountValue 必须为整数');
    }
    discountValue = body.discountValue;
  } else {
    discountValue = existing ? Number(existing.discount_value) : 0;
  }
  if (discountType === 'fixed_cents' && (discountValue < 1 || discountValue > 100000000)) {
    throw new ApiError(400, 'INVALID_DISCOUNT_VALUE', '固定立减金额必须为 ≥ 1 的整数（单位：分）');
  }
  if (discountType === 'percent' && (discountValue < 1 || discountValue > 95)) {
    throw new ApiError(
      400,
      'INVALID_DISCOUNT_VALUE',
      '百分比折扣（减免百分比）必须为 1–95 的整数，例如 10 表示立减 10%'
    );
  }

  let minAmountCents: number;
  if (hasOwn(body, 'minAmountCents') && body.minAmountCents !== undefined && body.minAmountCents !== null) {
    minAmountCents = parseNonNegativeInt(
      body.minAmountCents,
      'INVALID_MIN_AMOUNT',
      'minAmountCents 必须为非负整数（单位：分）'
    );
  } else if (hasOwn(body, 'minAmount') && body.minAmount !== undefined && body.minAmount !== null) {
    const cents = parseAmountToCents(body.minAmount);
    if (cents === null) {
      throw new ApiError(400, 'INVALID_MIN_AMOUNT', 'minAmount 必须为大于等于 0 且最多两位小数的金额（元）');
    }
    minAmountCents = cents;
  } else {
    minAmountCents = existing ? Number(existing.min_amount_cents) : 0;
  }

  let applicableSkusJson: string | null;
  if (
    hasOwn(body, 'applicableSkus') &&
    body.applicableSkus !== undefined
  ) {
    const raw = body.applicableSkus;
    if (raw === null || raw === '') {
      applicableSkusJson = null;
    } else if (!Array.isArray(raw)) {
      throw new ApiError(400, 'INVALID_APPLICABLE_SKUS', 'applicableSkus 必须为 SKU 字符串数组或 null');
    } else {
      const list: string[] = [];
      for (const item of raw) {
        if (typeof item !== 'string' || !item.trim()) {
          throw new ApiError(400, 'INVALID_APPLICABLE_SKUS', 'applicableSkus 必须为 SKU 字符串数组');
        }
        const sku = item.trim();
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(sku)) {
          throw new ApiError(400, 'INVALID_APPLICABLE_SKUS', `applicableSkus 包含非法 SKU：${sku}`);
        }
        if (!list.includes(sku)) list.push(sku);
      }
      applicableSkusJson = list.length > 0 ? JSON.stringify(list) : null;
    }
  } else if (hasOwn(body, 'applicableSkusJson')) {
    const raw = body.applicableSkusJson;
    if (raw === null || raw === undefined || raw === '') {
      applicableSkusJson = null;
    } else if (typeof raw !== 'string') {
      throw new ApiError(400, 'INVALID_APPLICABLE_SKUS', 'applicableSkusJson 必须为 JSON 字符串或 null');
    } else {
      const parsed = parseJsonSafe(raw, undefined);
      if (!Array.isArray(parsed)) {
        throw new ApiError(400, 'INVALID_APPLICABLE_SKUS', 'applicableSkusJson 必须为 JSON 字符串数组');
      }
      const list: string[] = [];
      for (const item of parsed) {
        if (typeof item !== 'string' || !item.trim()) {
          throw new ApiError(400, 'INVALID_APPLICABLE_SKUS', 'applicableSkusJson 必须为 JSON 字符串数组');
        }
        const sku = item.trim();
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(sku)) {
          throw new ApiError(400, 'INVALID_APPLICABLE_SKUS', `applicableSkusJson 包含非法 SKU：${sku}`);
        }
        if (!list.includes(sku)) list.push(sku);
      }
      applicableSkusJson = list.length > 0 ? JSON.stringify(list) : null;
    }
  } else {
    applicableSkusJson = existing?.applicable_skus_json ?? null;
  }

  let maxUses: number;
  if (hasOwn(body, 'maxUses') && body.maxUses !== undefined && body.maxUses !== null) {
    maxUses = parseNonNegativeInt(body.maxUses, 'INVALID_MAX_USES', 'maxUses 必须为非负整数（0 表示不限次）');
  } else {
    maxUses = existing ? Number(existing.max_uses) : 0;
  }

  const startsAt = hasOwn(body, 'startsAt')
    ? parseIsoDateField(body.startsAt, 'INVALID_STARTS_AT', 'startsAt')
    : existing?.starts_at ?? null;
  const expiresAt = hasOwn(body, 'expiresAt')
    ? parseIsoDateField(body.expiresAt, 'INVALID_EXPIRES_AT', 'expiresAt')
    : existing?.expires_at ?? null;
  if (startsAt && expiresAt && Date.parse(expiresAt) <= Date.parse(startsAt)) {
    throw new ApiError(400, 'INVALID_EXPIRES_AT', 'expiresAt 必须晚于 startsAt');
  }

  let active = existing ? Number(existing.active) : 1;
  if (hasOwn(body, 'active') && body.active !== undefined && body.active !== null) {
    active = parseBoolField(body.active, 'INVALID_ACTIVE', 'active 必须为布尔值') ? 1 : 0;
  }

  if (plan) {
    plan.statements.push(
      creating
        ? prepareLocal(
            env,
            `INSERT INTO store_coupons
              (code, title, discount_type, discount_value, min_amount_cents, applicable_skus_json,
               max_uses, used_count, starts_at, expires_at, active, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
            code,
            title,
            discountType,
            discountValue,
            minAmountCents,
            applicableSkusJson,
            maxUses,
            startsAt,
            expiresAt,
            active,
            nowIso,
            nowIso
          )
        : prepareLocal(
            env,
            `UPDATE store_coupons SET
               title = ?, discount_type = ?, discount_value = ?, min_amount_cents = ?,
               applicable_skus_json = ?, max_uses = ?, starts_at = ?, expires_at = ?,
               active = ?, updated_at = ?
             WHERE code = ?`,
            title,
            discountType,
            discountValue,
            minAmountCents,
            applicableSkusJson,
            maxUses,
            startsAt,
            expiresAt,
            active,
            nowIso,
            code
          )
    );
    return {
      ok: true,
      created: creating,
      coupon: toCouponView({
        code,
        title,
        discount_type: discountType,
        discount_value: discountValue,
        min_amount_cents: minAmountCents,
        applicable_skus_json: applicableSkusJson,
        max_uses: maxUses,
        used_count: existing ? Number(existing.used_count) : 0,
        starts_at: startsAt,
        expires_at: expiresAt,
        active,
        created_at: existing?.created_at ?? nowIso,
        updated_at: nowIso,
      }),
    };
  }

  if (creating) {
    await dbRunLocal(
      env,
      `INSERT INTO store_coupons
        (code, title, discount_type, discount_value, min_amount_cents, applicable_skus_json,
         max_uses, used_count, starts_at, expires_at, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
      code,
      title,
      discountType,
      discountValue,
      minAmountCents,
      applicableSkusJson,
      maxUses,
      startsAt,
      expiresAt,
      active,
      nowIso,
      nowIso
    );
  } else {
    await dbRunLocal(
      env,
      `UPDATE store_coupons SET
         title = ?, discount_type = ?, discount_value = ?, min_amount_cents = ?,
         applicable_skus_json = ?, max_uses = ?, starts_at = ?, expires_at = ?,
         active = ?, updated_at = ?
       WHERE code = ?`,
      title,
      discountType,
      discountValue,
      minAmountCents,
      applicableSkusJson,
      maxUses,
      startsAt,
      expiresAt,
      active,
      nowIso,
      code
    );
  }

  const saved = await fetchCouponRow(env, code);
  if (!saved) throw new ApiError(500, 'COUPON_SAVE_FAILED', '优惠券保存失败');
  return { ok: true, created: creating, coupon: toCouponView(saved) };
}

export async function handleAdminCouponsToggle(
  env: Env,
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  await requireCatalogSchema(env);
  await ensureCatalogSeeded(env);
  if (typeof body.code !== 'string' || !body.code.trim()) {
    throw new ApiError(400, 'MISSING_COUPON_CODE', '缺少优惠码 code');
  }
  const code = normalizeCouponCode(body.code);
  if (!COUPON_CODE_PATTERN.test(code)) {
    throw new ApiError(400, 'INVALID_COUPON_CODE', '优惠码格式不合法');
  }
  const existing = await fetchCouponRow(env, code);
  if (!existing) throw new ApiError(404, 'COUPON_NOT_FOUND', '优惠券不存在');
  let nextActive: boolean;
  if (body.active !== undefined && body.active !== null) {
    nextActive = parseBoolField(body.active, 'INVALID_ACTIVE', 'active 必须为布尔值');
  } else if (hasOwn(body, 'enabled') && body.enabled !== undefined && body.enabled !== null) {
    nextActive = parseBoolField(body.enabled, 'INVALID_ACTIVE', 'enabled 必须为布尔值');
  } else {
    nextActive = Number(existing.active) !== 1;
  }
  const nowIso = new Date().toISOString();
  await dbRunLocal(
    env,
    'UPDATE store_coupons SET active = ?, updated_at = ? WHERE code = ?',
    nextActive ? 1 : 0,
    nowIso,
    code
  );
  const saved = await fetchCouponRow(env, code);
  if (!saved) throw new ApiError(500, 'COUPON_SAVE_FAILED', '优惠券状态更新失败');
  return { ok: true, code, active: nextActive, coupon: toCouponView(saved) };
}

/* -------------------------------------------------------------------------- */
/* 管理端：运营设置                                                             */
/* -------------------------------------------------------------------------- */

const V2_SETTING_DEFAULTS = {
  accountsEnabled: true,
  guestCheckoutEnabled: true,
  cartMaxSkus: 20,
  cartMaxQtyPerSku: 20,
  tutorialsEnabled: true,
  requireEmailVerification: false,
} as const;

const V2_SETTING_KEYS = {
  accountsEnabled: 'store_accounts_enabled',
  guestCheckoutEnabled: 'guest_checkout_enabled',
  cartMaxSkus: 'cart_max_skus',
  cartMaxQtyPerSku: 'cart_max_qty_per_sku',
  tutorialsEnabled: 'store_tutorials_enabled',
  requireEmailVerification: 'require_email_verification',
} as const;

export async function getStoreV2Settings(env: Env): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { ...V2_SETTING_DEFAULTS };
  try {
    const keys = Object.values(V2_SETTING_KEYS);
    const placeholders = keys.map(() => '?').join(', ');
    const rows = await dbAllLocal<{ key: string; value_json: string }>(
      env,
      `SELECT key, value_json FROM store_settings WHERE key IN (${placeholders})`,
      ...keys
    );
    for (const row of rows) {
      const value = parseJsonSafe(row.value_json, undefined);
      if (row.key === V2_SETTING_KEYS.accountsEnabled && typeof value === 'boolean') {
        out.accountsEnabled = value;
      } else if (row.key === V2_SETTING_KEYS.guestCheckoutEnabled && typeof value === 'boolean') {
        out.guestCheckoutEnabled = value;
      } else if (row.key === V2_SETTING_KEYS.tutorialsEnabled && typeof value === 'boolean') {
        out.tutorialsEnabled = value;
      } else if (row.key === V2_SETTING_KEYS.requireEmailVerification && typeof value === 'boolean') {
        out.requireEmailVerification = value;
      } else if (
        row.key === V2_SETTING_KEYS.cartMaxSkus &&
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= 1 &&
        value <= 50
      ) {
        out.cartMaxSkus = value;
      } else if (
        row.key === V2_SETTING_KEYS.cartMaxQtyPerSku &&
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= 1 &&
        value <= 50
      ) {
        out.cartMaxQtyPerSku = value;
      }
    }
  } catch {
    // ignore
  }
  return out;
}

async function buildExtendedStoreSettings(
  env: Env,
  baseSettings?: StoreSettings
): Promise<Record<string, unknown>> {
  const base = baseSettings ?? (await getStoreSettings(env));
  const v2 = await getStoreV2Settings(env);
  const rows = await dbAllLocal<{ sku_id: string }>(
    env,
    "SELECT sku_id FROM store_products WHERE active = 1 AND checkout_mode = 'online' ORDER BY sort_order ASC, sku_id ASC"
  ).catch(() => [] as { sku_id: string }[]);
  return {
    ...base,
    ...v2,
    memberQuotaPolicy: {
      monthlyLimit: base.memberMonthlyOrderLimit,
      annualLimit: base.memberAnnualOrderLimit,
    },
    onlineEnabled: isPublicOnlineFlagOn(env),
    confirmedSkus: rows.map((row) => String(row.sku_id)),
    cookieMode: getStoreCookieMode(env),
  };
}

export async function handleAdminSettingsGet(
  env: Env,
  _body: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  await requireCatalogSchema(env);
  await ensureCatalogSeeded(env);
  const settings = await buildExtendedStoreSettings(env);
  return { ok: true, settings };
}

export async function handleAdminSettingsUpdate(
  env: Env,
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  await requireCatalogSchema(env);
  await ensureCatalogSeeded(env);
  const current = await getStoreSettings(env);
  let patchRaw: unknown = body;
  if (hasOwn(body, 'settings')) patchRaw = body.settings;
  if (!isPlainObject(patchRaw)) {
    throw new ApiError(400, 'INVALID_SETTINGS', 'settings 必须为对象');
  }
  const patch = patchRaw;

  const next: StoreSettings = {
    promoBanner: { ...current.promoBanner },
    contactWechat: current.contactWechat,
    afterSaleNotice: current.afterSaleNotice,
    showSoldCount: current.showSoldCount,
    showLowStockBadge: current.showLowStockBadge,
    termsTitle: current.termsTitle,
    termsContent: current.termsContent,
    memberMonthlyOrderLimit: current.memberMonthlyOrderLimit,
    memberAnnualOrderLimit: current.memberAnnualOrderLimit,
  };

  if (hasOwn(patch, 'promoBanner') && patch.promoBanner !== undefined && patch.promoBanner !== null) {
    if (!isPlainObject(patch.promoBanner)) {
      throw new ApiError(400, 'INVALID_PROMO_BANNER', 'promoBanner 必须为对象');
    }
    const pb = patch.promoBanner;
    const banner: PromoBannerSettings = { ...next.promoBanner };
    if (hasOwn(pb, 'enabled')) {
      if (typeof pb.enabled !== 'boolean') {
        throw new ApiError(400, 'INVALID_PROMO_BANNER', 'promoBanner.enabled 必须为布尔值');
      }
      banner.enabled = pb.enabled;
    }
    if (hasOwn(pb, 'text')) {
      if (typeof pb.text !== 'string') {
        throw new ApiError(400, 'INVALID_PROMO_BANNER', 'promoBanner.text 必须为字符串');
      }
      banner.text = sanitizeText(pb.text, 200);
    }
    if (hasOwn(pb, 'endsAt')) {
      if (pb.endsAt !== null && typeof pb.endsAt !== 'string') {
        throw new ApiError(400, 'INVALID_PROMO_BANNER', 'promoBanner.endsAt 必须为 ISO 时间字符串或空');
      }
      const endsAt = typeof pb.endsAt === 'string' ? pb.endsAt.trim() : '';
      if (endsAt && (endsAt.length > 64 || !Number.isFinite(Date.parse(endsAt)))) {
        throw new ApiError(400, 'INVALID_PROMO_BANNER', 'promoBanner.endsAt 必须为合法 ISO 时间字符串');
      }
      banner.endsAt = endsAt;
    }
    if (hasOwn(pb, 'ctaText')) {
      if (typeof pb.ctaText !== 'string') {
        throw new ApiError(400, 'INVALID_PROMO_BANNER', 'promoBanner.ctaText 必须为字符串');
      }
      banner.ctaText = sanitizeText(pb.ctaText, 60);
    }
    if (hasOwn(pb, 'ctaSku')) {
      if (pb.ctaSku !== null && typeof pb.ctaSku !== 'string') {
        throw new ApiError(400, 'INVALID_PROMO_BANNER', 'promoBanner.ctaSku 必须为字符串');
      }
      const ctaSku = typeof pb.ctaSku === 'string' ? pb.ctaSku.trim() : '';
      if (ctaSku && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(ctaSku)) {
        throw new ApiError(400, 'INVALID_PROMO_BANNER', 'promoBanner.ctaSku 必须为空或合法 SKU');
      }
      banner.ctaSku = ctaSku;
    }
    next.promoBanner = banner;
  }

  if (hasOwn(patch, 'contactWechat')) {
    if (typeof patch.contactWechat !== 'string') {
      throw new ApiError(400, 'INVALID_CONTACT_WECHAT', 'contactWechat 必须为字符串');
    }
    next.contactWechat = sanitizeText(patch.contactWechat, 80);
  }
  if (hasOwn(patch, 'afterSaleNotice')) {
    if (typeof patch.afterSaleNotice !== 'string') {
      throw new ApiError(400, 'INVALID_AFTER_SALE_NOTICE', 'afterSaleNotice 必须为字符串');
    }
    next.afterSaleNotice = sanitizeText(patch.afterSaleNotice, 500);
  }
  if (hasOwn(patch, 'showSoldCount')) {
    if (typeof patch.showSoldCount !== 'boolean') {
      throw new ApiError(400, 'INVALID_SETTINGS', 'showSoldCount 必须为布尔值');
    }
    next.showSoldCount = patch.showSoldCount;
  }
  if (hasOwn(patch, 'showLowStockBadge')) {
    if (typeof patch.showLowStockBadge !== 'boolean') {
      throw new ApiError(400, 'INVALID_SETTINGS', 'showLowStockBadge 必须为布尔值');
    }
    next.showLowStockBadge = patch.showLowStockBadge;
  }
  if (hasOwn(patch, 'termsTitle')) {
    if (typeof patch.termsTitle !== 'string') {
      throw new ApiError(400, 'INVALID_TERMS_TITLE', 'termsTitle 必须为字符串');
    }
    next.termsTitle = sanitizeText(patch.termsTitle, 120);
  }
  if (hasOwn(patch, 'termsContent')) {
    if (typeof patch.termsContent !== 'string') {
      throw new ApiError(400, 'INVALID_TERMS_CONTENT', 'termsContent 必须为字符串');
    }
    next.termsContent = sanitizeText(patch.termsContent, 12000);
  }

  const parseQuotaLimitPatch = (
    camelKey: 'memberMonthlyOrderLimit' | 'memberAnnualOrderLimit',
    snakeKey: 'member_monthly_order_limit' | 'member_annual_order_limit'
  ): number | undefined => {
    const hasCamel = hasOwn(patch, camelKey);
    const hasSnake = hasOwn(patch, snakeKey);
    if (!hasCamel && !hasSnake) return undefined;
    const validate = (raw: unknown, label: string): number => {
      if (
        typeof raw !== 'number' ||
        !Number.isSafeInteger(raw) ||
        raw < 0 ||
        raw > MAX_MEMBER_ORDER_LIMIT
      ) {
        throw new ApiError(
          400,
          'INVALID_MEMBER_ORDER_LIMIT',
          `${label} 必须为 0–${MAX_MEMBER_ORDER_LIMIT} 的整数（0 表示不限）`
        );
      }
      return raw;
    };
    const camelVal = hasCamel ? validate(patch[camelKey], camelKey) : undefined;
    const snakeVal = hasSnake ? validate(patch[snakeKey], snakeKey) : undefined;
    if (camelVal !== undefined && snakeVal !== undefined && camelVal !== snakeVal) {
      throw new ApiError(
        400,
        'INVALID_MEMBER_ORDER_LIMIT',
        `${camelKey} 与 ${snakeKey} 数值不一致`
      );
    }
    return camelVal ?? snakeVal;
  };

  const nextMonthlyLimit = parseQuotaLimitPatch(
    'memberMonthlyOrderLimit',
    'member_monthly_order_limit'
  );
  if (nextMonthlyLimit !== undefined) {
    next.memberMonthlyOrderLimit = nextMonthlyLimit;
  }
  const nextAnnualLimit = parseQuotaLimitPatch(
    'memberAnnualOrderLimit',
    'member_annual_order_limit'
  );
  if (nextAnnualLimit !== undefined) {
    next.memberAnnualOrderLimit = nextAnnualLimit;
  }

  const v2Patch: [string, unknown][] = [];
  const parseV2Bool = (camel: keyof typeof V2_SETTING_KEYS): boolean | undefined => {
    const key = V2_SETTING_KEYS[camel];
    if (!hasOwn(patch, camel) && !hasOwn(patch, key)) return undefined;
    const raw = hasOwn(patch, camel) ? patch[camel] : patch[key];
    if (typeof raw !== 'boolean') {
      throw new ApiError(400, 'INVALID_SETTINGS', `${camel} 必须为布尔值`);
    }
    return raw;
  };
  const parseV2Int = (camel: 'cartMaxSkus' | 'cartMaxQtyPerSku'): number | undefined => {
    const key = V2_SETTING_KEYS[camel];
    if (!hasOwn(patch, camel) && !hasOwn(patch, key)) return undefined;
    const raw = hasOwn(patch, camel) ? patch[camel] : patch[key];
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1 || raw > 50) {
      throw new ApiError(400, 'INVALID_SETTINGS', `${camel} 必须为 1–50 的整数`);
    }
    return raw;
  };
  for (const camel of [
    'accountsEnabled',
    'guestCheckoutEnabled',
    'tutorialsEnabled',
    'requireEmailVerification',
  ] as const) {
    const val = parseV2Bool(camel);
    if (val !== undefined) v2Patch.push([V2_SETTING_KEYS[camel], val]);
  }
  for (const camel of ['cartMaxSkus', 'cartMaxQtyPerSku'] as const) {
    const val = parseV2Int(camel);
    if (val !== undefined) v2Patch.push([V2_SETTING_KEYS[camel], val]);
  }

  const nowIso = new Date().toISOString();
  const kvMap = new Map<string, unknown>([
    ...v2Patch,
    [SETTINGS_KEYS.promoBanner, next.promoBanner],
    [SETTINGS_KEYS.contactWechat, next.contactWechat],
    [SETTINGS_KEYS.afterSaleNotice, next.afterSaleNotice],
    [SETTINGS_KEYS.showSoldCount, next.showSoldCount],
    [SETTINGS_KEYS.showLowStockBadge, next.showLowStockBadge],
    [SETTINGS_KEYS.termsTitle, next.termsTitle],
    [SETTINGS_KEYS.termsContent, next.termsContent],
    [SETTINGS_KEYS.memberMonthlyOrderLimit, next.memberMonthlyOrderLimit],
    [SETTINGS_KEYS.memberAnnualOrderLimit, next.memberAnnualOrderLimit],
  ]);
  const db = env.STORE_DB;
  if (!db) throw new ApiError(500, 'STORE_NOT_CONFIGURED', '服务端未绑定 D1 数据库 STORE_DB');
  const statements = Array.from(kvMap.entries()).map(([key, value]) =>
    prepareLocal(
      env,
      `INSERT INTO store_settings (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      key,
      JSON.stringify(value),
      nowIso
    )
  );
  await db.batch(statements);
  const settings = await buildExtendedStoreSettings(env);
  return { ok: true, settings };
}

/* -------------------------------------------------------------------------- */
/* 媒体库：严格魔数校验上传 + 公开安全读取                                       */
/* -------------------------------------------------------------------------- */

const ALLOWED_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

interface DetectedImage {
  contentType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  ext: string;
}

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

/** 仅按文件头魔数识别白名单位图，SVG/HTML/未知格式一律返回 null */
export function detectImageType(bytes: Uint8Array): DetectedImage | null {
  if (!bytes || bytes.length < 4) return null;
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { contentType: 'image/png', ext: 'png' };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { contentType: 'image/jpeg', ext: 'jpg' };
  }
  if (asciiAt(bytes, 0, 'GIF87a') || asciiAt(bytes, 0, 'GIF89a')) {
    return { contentType: 'image/gif', ext: 'gif' };
  }
  if (asciiAt(bytes, 0, 'RIFF') && asciiAt(bytes, 8, 'WEBP')) {
    return { contentType: 'image/webp', ext: 'webp' };
  }
  return null;
}

const MEDIA_STORAGE_PREFIX = 'CCMEDIA1:';

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunk));
    let part = '';
    for (let j = 0; j < slice.length; j += 1) part += String.fromCharCode(slice[j]);
    binary += part;
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array | null {
  const cleaned = b64.replace(/\s+/g, '');
  if (!cleaned || cleaned.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) return null;
  try {
    const binary = atob(cleaned);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function encodeStoredMedia(bytes: Uint8Array): string {
  return MEDIA_STORAGE_PREFIX + bytesToBase64(bytes);
}

function decodeStoredMedia(raw: unknown): Uint8Array | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    if (raw.startsWith(MEDIA_STORAGE_PREFIX)) {
      return base64ToBytes(raw.slice(MEDIA_STORAGE_PREFIX.length));
    }
    return base64ToBytes(raw);
  }
  let bytes: Uint8Array;
  if (raw instanceof ArrayBuffer) {
    bytes = new Uint8Array(raw);
  } else if (ArrayBuffer.isView(raw)) {
    bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  } else {
    return null;
  }
  // 兼容真实 KV 按 arrayBuffer 读取时得到的前缀字节
  if (bytes.length > MEDIA_STORAGE_PREFIX.length && asciiAt(bytes, 0, MEDIA_STORAGE_PREFIX)) {
    let text = '';
    for (let i = MEDIA_STORAGE_PREFIX.length; i < bytes.length; i += 1) {
      text += String.fromCharCode(bytes[i]);
    }
    return base64ToBytes(text);
  }
  return bytes;
}

function requireKv(env: Env): KVNamespace {
  if (!env || !env.STORE_KV || typeof env.STORE_KV.get !== 'function') {
    throw new ApiError(500, 'KV_NOT_CONFIGURED', '服务端未绑定 KV 命名空间 STORE_KV');
  }
  return env.STORE_KV;
}

export async function handleAdminMediaUpload(
  request: Request,
  env: Env
): Promise<Record<string, unknown>> {
  await requireCatalogSchema(env);
  const kv = requireKv(env);
  const contentTypeRaw = String(request.headers.get('Content-Type') ?? '');
  const contentTypeRoot = contentTypeRaw.split(';')[0].trim().toLowerCase();

  let bytes: Uint8Array | null = null;
  let declaredType = '';

  if (contentTypeRoot === 'application/json') {
    const text = await request.text();
    if (text.length > MAX_MEDIA_JSON_CHARS) {
      throw new ApiError(413, 'MEDIA_TOO_LARGE', '图片数据过大（上限 1.5 MB）');
    }
    let parsed: unknown;
    try {
      parsed = text.trim() ? JSON.parse(text) : {};
    } catch {
      throw new ApiError(400, 'INVALID_JSON', '请求体不是合法 JSON');
    }
    if (!isPlainObject(parsed)) {
      throw new ApiError(400, 'INVALID_BODY', '请求体必须为 JSON 对象');
    }
    if (typeof parsed.dataBase64 !== 'string' || !parsed.dataBase64.trim()) {
      throw new ApiError(400, 'MISSING_MEDIA_DATA', '缺少图片数据 dataBase64');
    }
    let b64 = parsed.dataBase64.trim();
    const dataUrlMatch = /^data:([^;,]*);base64,/i.exec(b64);
    if (dataUrlMatch) {
      declaredType = dataUrlMatch[1].trim().toLowerCase();
      b64 = b64.slice(dataUrlMatch[0].length);
    }
    if (typeof parsed.contentType === 'string' && parsed.contentType.trim()) {
      declaredType = parsed.contentType.split(';')[0].trim().toLowerCase();
    }
    if (declaredType && !ALLOWED_MEDIA_TYPES.has(declaredType) && declaredType !== 'application/octet-stream') {
      throw new ApiError(400, 'UNSUPPORTED_MEDIA_TYPE', '仅支持 PNG / JPEG / WebP / GIF 图片');
    }
    const cleaned = b64.replace(/\s+/g, '');
    if (!cleaned || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
      throw new ApiError(400, 'INVALID_MEDIA_DATA', 'dataBase64 不是合法 Base64');
    }
    // 预估解码后大小，避免超大 payload 解码
    const estimatedBytes = Math.floor((cleaned.length * 3) / 4);
    if (estimatedBytes > MAX_MEDIA_BYTES + 4) {
      throw new ApiError(413, 'MEDIA_TOO_LARGE', '图片超过 1.5 MB 上限');
    }
    const decoded = base64ToBytes(cleaned);
    if (!decoded) throw new ApiError(400, 'INVALID_MEDIA_DATA', 'dataBase64 不是合法 Base64');
    bytes = decoded;
  } else {
    if (
      contentTypeRoot === 'image/svg+xml' ||
      contentTypeRoot === 'text/html' ||
      contentTypeRoot === 'application/xhtml+xml' ||
      contentTypeRoot.startsWith('text/')
    ) {
      throw new ApiError(400, 'UNSUPPORTED_MEDIA_TYPE', '仅支持 PNG / JPEG / WebP / GIF 图片');
    }
    const buffer = await request.arrayBuffer();
    bytes = new Uint8Array(buffer);
  }

  if (!bytes || bytes.length === 0) {
    throw new ApiError(400, 'EMPTY_MEDIA', '图片内容为空');
  }
  if (bytes.length > MAX_MEDIA_BYTES) {
    throw new ApiError(413, 'MEDIA_TOO_LARGE', '图片超过 1.5 MB 上限');
  }
  const detected = detectImageType(bytes);
  if (!detected) {
    throw new ApiError(
      400,
      'UNSUPPORTED_MEDIA_TYPE',
      '图片文件头校验失败：仅支持 PNG / JPEG / WebP / GIF（禁止 SVG / HTML）'
    );
  }
  if (declaredType && ALLOWED_MEDIA_TYPES.has(declaredType) && declaredType !== detected.contentType) {
    // 以真实文件头为准；声明类型与内容不一致时拒绝，避免类型混淆
    throw new ApiError(400, 'UNSUPPORTED_MEDIA_TYPE', '图片声明类型与实际文件头不一致');
  }

  const id = randomHex(16);
  await kv.put(`media:${id}`, encodeStoredMedia(bytes));
  return {
    ok: true,
    id,
    url: `/api/store/media/${id}`,
    contentType: detected.contentType,
    size: bytes.length,
  };
}

function mediaNotFoundResponse(): Response {
  return new Response('Not Found', {
    status: 404,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function handleStoreMediaRequest(
  env: Env,
  mediaId: string,
  method: string
): Promise<Response> {
  if (!MEDIA_ID_PATTERN.test(mediaId)) {
    return mediaNotFoundResponse();
  }
  const kv = env && env.STORE_KV && typeof env.STORE_KV.get === 'function' ? env.STORE_KV : null;
  if (!kv) return mediaNotFoundResponse();
  let raw: unknown;
  try {
    raw = await kv.get(`media:${mediaId}`, { type: 'arrayBuffer' });
  } catch {
    return mediaNotFoundResponse();
  }
  const bytes = decodeStoredMedia(raw);
  if (!bytes || bytes.length === 0) return mediaNotFoundResponse();
  const detected = detectImageType(bytes);
  if (!detected) return mediaNotFoundResponse();

  const headers: Record<string, string> = {
    'Content-Type': detected.contentType,
    'Content-Length': String(bytes.length),
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'",
    'Cache-Control': 'public, max-age=31536000, immutable',
  };
  if (method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }
  return new Response(bytes as unknown as BodyInit, { status: 200, headers });
}
