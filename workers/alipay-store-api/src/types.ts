/**
 * 最小化本地类型声明（不依赖 @cloudflare/workers-types，便于离线 tsc 校验）
 * 运行时与 Cloudflare Workers 的 KVNamespace 结构完全兼容。
 */

export interface KVListKey {
  name: string;
  expiration?: number;
  metadata?: unknown;
}

export interface KVListResult {
  keys: KVListKey[];
  list_complete: boolean;
  cursor?: string;
}

export interface KVNamespace {
  get(key: string, options?: { type?: 'text' | 'json'; cacheTtl?: number }): Promise<unknown>;
  put(
    key: string,
    value: string,
    options?: { expirationTtl?: number; expiration?: number; metadata?: unknown }
  ): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<KVListResult>;
}

export interface Env {
  /** KV 命名空间：订单 order:<orderNo>、卡密池 stock:<skuId>、商品目录 catalog:current */
  STORE_KV: KVNamespace;
  /** 支付宝开放平台应用 APPID（wrangler secret put ALIPAY_APP_ID） */
  ALIPAY_APP_ID?: string;
  /** 应用私钥 PKCS8 PEM（wrangler secret put ALIPAY_PRIVATE_KEY） */
  ALIPAY_PRIVATE_KEY?: string;
  /** 支付宝公钥证书公钥 PEM（wrangler secret put ALIPAY_PUBLIC_KEY） */
  ALIPAY_PUBLIC_KEY?: string;
  /** 管理接口 Bearer 令牌（wrangler secret put ADMIN_TOKEN） */
  ADMIN_TOKEN?: string;
  /** "true" 时使用支付宝沙箱网关 */
  ALIPAY_SANDBOX?: string;
  /** "true" 时启用离线 mock 模式（不调用支付宝，启用 /api/orders/mock-pay） */
  MOCK_MODE?: string;
  /** 自定义异步通知地址；缺省使用请求来源域名 + /api/alipay/notify */
  ALIPAY_NOTIFY_URL?: string;
  /** 可选：校验异步通知 seller_id 与商户 PID 一致 */
  ALIPAY_SELLER_ID?: string;
  /** CORS 来源白名单，英文逗号分隔 */
  ALLOWED_ORIGINS?: string;
  /** 待支付订单 TTL（秒），默认 900 = 15 分钟 */
  ORDER_TTL_SECONDS?: string;
  /** 管理台展示用的低库存阈值，默认 5 */
  RESTOCK_THRESHOLD?: string;
}

export interface CatalogItem {
  skuId: string;
  name: string;
  category?: string;
  spec?: string;
  delivery?: string;
  instructions?: string;
  badges?: string[];
  /** 商店 Pro 会员价（元） */
  memberPrice: number;
  /** 非会员参考价（元） */
  referencePrice: number;
  active: boolean;
}

export type OrderStatus = 'PENDING' | 'PAID' | 'PAID_WAIT_RESTOCK';

export interface OrderRecord {
  orderNo: string;
  queryToken: string;
  skuId: string;
  skuName: string;
  quantity: number;
  unitPriceCents: number;
  amountCents: number;
  /** 支付宝 total_amount 同格式字符串，例如 "138.00" */
  amount: string;
  contact: string;
  isStorePro: boolean;
  status: OrderStatus;
  createdAt: string;
  expiresAt: string;
  qrCode?: string;
  mode: 'mock' | 'sandbox' | 'live';
  instructions?: string;
  paidAt?: string;
  activationCode?: string;
  tradeNo?: string;
  paidAmountCents?: number;
}
