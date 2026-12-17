/**
 * 商店专用构建环境配置（仅商店页与商店客户端引用）。
 * 严禁被主站页面或主站共享组件引用，避免 PUBLIC_STORE_* 构建值泄漏进主站 JS 依赖。
 */
import { isQuoteOnly } from './site-config';

/**
 * 商店专用订单服务地址（不含末尾斜杠）：通过环境变量 PUBLIC_STORE_API_BASE 配置。
 * 与主站 PAYMENT_API_BASE 完全隔离；留空时商店保持本机人工下单与人工联系流程。
 */
export const STORE_API_BASE: string = (
  (import.meta.env.PUBLIC_STORE_API_BASE as string | undefined) || ''
)
  .trim()
  .replace(/\/+$/, '');

/**
 * 商店线上支付开关：仅当 PUBLIC_STORE_ONLINE_ENABLED 显式为 true 时，才允许商店页发起在线支付。
 * 在线支付同样通过 PUBLIC_STORE_API_BASE 下单与查单，不依赖主站 PUBLIC_PAYMENT_API_BASE。
 */
export const STORE_ONLINE_ENABLED: boolean =
  String(import.meta.env.PUBLIC_STORE_ONLINE_ENABLED || '').trim().toLowerCase() === 'true';

/**
 * 开启在线支付且未配置 PUBLIC_STORE_ONLINE_SKUS 时，默认仅放行商店 Pro 年卡（store-pro），
 * 与生产后端默认白名单对齐，避免未确认的代充商品在卡片/弹窗中误显支付宝付款入口。
 */
const DEFAULT_STORE_ONLINE_SKUS = ['store-pro'] as const;

function parseStoreOnlineSkus(rawValue: unknown, onlineEnabled: boolean): string[] {
  if (!onlineEnabled) return [];
  const raw = String(rawValue ?? '').trim();
  if (!raw) return [...DEFAULT_STORE_ONLINE_SKUS];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(',')) {
    const skuId = part.trim();
    if (!skuId || skuId === '*' || isQuoteOnly(skuId) || seen.has(skuId)) continue;
    seen.add(skuId);
    result.push(skuId);
  }
  return result;
}

/**
 * 已确认可在线支付的商店 skuId 列表（读取构建变量 PUBLIC_STORE_ONLINE_SKUS，逗号分隔，自动 trim/去空/忽略通配符 *）。
 * 当 STORE_ONLINE_ENABLED === true 且 PUBLIC_STORE_ONLINE_SKUS 未设置或为空时，默认仅包含 ['store-pro']。
 */
export const STORE_ONLINE_CONFIRMED_SKUS: readonly string[] = Object.freeze(
  parseStoreOnlineSkus(import.meta.env.PUBLIC_STORE_ONLINE_SKUS, STORE_ONLINE_ENABLED)
);

const STORE_ONLINE_SKU_SET = new Set<string>(STORE_ONLINE_CONFIRMED_SKUS);

/**
 * 仅当商店线上支付开关开启、商品非询价礼卡且 skuId 在在线白名单内时返回 true。
 */
export function isStoreSkuOnlineEnabled(skuId: string): boolean {
  const cleanId = String(skuId || '').trim();
  if (!STORE_ONLINE_ENABLED || !cleanId || isQuoteOnly(cleanId)) return false;
  return STORE_ONLINE_SKU_SET.has(cleanId);
}
