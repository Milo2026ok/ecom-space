/**
 * 商店专用构建环境配置（仅商店页与商店客户端引用）。
 * 严禁被主站页面或主站共享组件引用，避免 PUBLIC_STORE_* 构建值泄漏进主站 JS 依赖。
 */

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
