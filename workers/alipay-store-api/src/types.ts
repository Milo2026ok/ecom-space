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
  get(
    key: string,
    options?: { type?: 'text' | 'json' | 'arrayBuffer' | 'stream'; cacheTtl?: number }
  ): Promise<unknown>;
  put(
    key: string,
    value: string | ArrayBuffer | ArrayBufferView,
    options?: { expirationTtl?: number; expiration?: number; metadata?: unknown }
  ): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<KVListResult>;
}

/** D1 最小类型声明（与 Cloudflare Workers 的 D1Database 结构兼容） */
export interface D1Meta {
  changes?: number;
  last_row_id?: number;
  [key: string]: unknown;
}

export interface D1Result<T = unknown> {
  results?: T[];
  success: boolean;
  meta?: D1Meta;
  error?: string;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
  exec?(query: string): Promise<unknown>;
}

/** 运行模式：demo 演示（不真实收款）/ sandbox 支付宝沙箱 / production 支付宝正式 */
export type PaymentMode = 'demo' | 'sandbox' | 'production';

/** 业务线：membership 主站工具与资料会员 / store 独立海外商店 */
export type BizType = 'membership' | 'store';

export interface Env {
  /** KV 命名空间：订单 order:<orderNo>、卡密池 stock:<skuId>、目录覆盖 catalog:default */
  STORE_KV: KVNamespace;
  /** 支付宝开放平台应用 APPID（wrangler secret put ALIPAY_APP_ID） */
  ALIPAY_APP_ID?: string;
  /** 应用私钥 PKCS#8 PEM（wrangler secret put ALIPAY_PRIVATE_KEY） */
  ALIPAY_PRIVATE_KEY?: string;
  /** 支付宝公钥 PEM（wrangler secret put ALIPAY_PUBLIC_KEY） */
  ALIPAY_PUBLIC_KEY?: string;
  /** 管理接口 Bearer 令牌（wrangler secret put ADMIN_TOKEN） */
  ADMIN_TOKEN?: string;
  /** Bootstrap only. A rotation or revocation in D1 supersedes this token. */
  AI_OPS_TOKEN?: string;
  /** 可选：校验异步通知 seller_id 与商户 PID 一致 */
  ALIPAY_SELLER_ID?: string;
  /** 支付宝环境："sandbox" | "production"；未设置时按 ALIPAY_SANDBOX 兼容判断，默认 production */
  ALIPAY_ENV?: string;
  /** 旧版兼容开关："true" 时使用支付宝沙箱网关 */
  ALIPAY_SANDBOX?: string;
  /** 旧版兼容开关："true" 时启用离线演示模式 */
  MOCK_MODE?: string;
  /** "demo" 时强制演示模式；"sandbox" / "production" 可显式指定环境（需已配置凭证） */
  PAYMENT_MODE?: string;
  /** 可选：自定义支付宝网关地址（覆盖 ALIPAY_ENV 默认网关） */
  ALIPAY_GATEWAY_URL?: string;
  /** 可选：异步通知地址；未配置时按公网 Worker 地址推导，本地地址则省略 */
  ALIPAY_NOTIFY_URL?: string;
  /** 可选：Worker 公网地址（如 https://xxx.workers.dev），用于拼接 payRedirectUrl 与 notify_url */
  WORKER_PUBLIC_URL?: string;
  /** 前端站点地址（含 Astro 子路径，如 https://host/ecom-space），默认指向上线站点 */
  PUBLIC_SITE_URL?: string;
  /** CORS 来源白名单，英文逗号分隔 */
  ALLOWED_ORIGINS?: string;
  /** returnUrl 允许的 Origin 白名单，英文逗号分隔 */
  ALLOWED_RETURN_ORIGINS?: string;
  /** 待支付订单 TTL（秒），默认 900 = 15 分钟 */
  ORDER_TTL_SECONDS?: string;
  /** 管理台展示用的低库存阈值，默认 5 */
  RESTOCK_THRESHOLD?: string;
  /**
   * D1 数据库绑定（商店订单、人工核账/履约/售后审计、年卡权益、独立库存池）。
   * 未绑定时：商店新接口返回 503 STORE_NOT_CONFIGURED，旧版在线支付流程保持兼容。
   */
  STORE_DB?: D1Database;
  /**
   * 运行环境："production" 时进入生产安全模式：
   * - 禁止 demo 演示支付（绝不因缺密钥退化到 demo）
   * - 商店在线支付必须显式配置 STORE_ONLINE_CONFIRMED_SKUS 白名单
   */
  ENVIRONMENT?: string;
  /** 已确认可在线收款的门店单品 SKU，英文逗号分隔；生产环境未配置时默认全部拒绝 */
  STORE_ONLINE_CONFIRMED_SKUS?: string;
  /** 前端构建期开关（本 Worker 仅回显）：PUBLIC_STORE_ONLINE_ENABLED=true 才允许前端开启在线支付 */
  PUBLIC_STORE_ONLINE_ENABLED?: string;
  /** 年卡会员有效天数，默认 365 */
  STORE_MEMBER_DURATION_DAYS?: string;
  /**
   * 可选：管理后台隐藏访问路径（仅通过 wrangler secret 注入，严禁写入 wrangler.toml）。
   * 去除首尾空白后长度须 ≥ 16 且仅允许 [A-Za-z0-9_-]；未配置或非法时隐藏路径一律 404。
   */
  CONSOLE_PATH?: string;
  /**
   * 可选：飞书自定义机器人 Webhook 兜底地址（wrangler secret 注入）。
   * 仅允许 https://open.feishu.cn/open-apis/bot/v2/hook/... 或
   * https://open.larksuite.com/open-apis/bot/v2/hook/...；当 store_settings 未配置 webhookUrl 时生效。
   */
  FEISHU_BOT_WEBHOOK_URL?: string;
  /** 可选：飞书机器人签名密钥兜底值（与 FEISHU_BOT_WEBHOOK_URL 配套使用） */
  FEISHU_BOT_SIGNING_SECRET?: string;
}

export interface CatalogItem {
  skuId: string;
  name: string;
  /** membership 主站会员 / store 独立商店 */
  bizType: BizType;
  category?: string;
  spec?: string;
  delivery?: string;
  /** 商店货架展示用正式说明（与购后交付步骤 instructions 分离） */
  description?: string;
  instructions?: string;
  badges?: string[];
  /** 目录会员价 / 固定售价（元） */
  memberPrice: number;
  /** 非会员参考价 / 划线原价（元） */
  referencePrice: number;
  active: boolean;
}

export type OrderStatus = 'PENDING' | 'PAID' | 'PAID_WAIT_RESTOCK' | 'CLOSED' | 'REFUNDED';

export type RefundStatus = 'SUCCESS' | 'PROCESSING' | 'FAILED' | 'NOT_FOUND';

export interface RefundRecord {
  outRequestNo: string;
  amount: string;
  amountCents: number;
  reason: string;
  status: RefundStatus;
  fundChange?: string;
  refundFee?: string;
  tradeNo?: string;
  mode: PaymentMode;
  createdAt: string;
  updatedAt: string;
}

export interface OrderRecord {
  orderNo: string;
  queryToken: string;
  skuId: string;
  skuName: string;
  skuTitle?: string;
  bizType: BizType;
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
  mode: PaymentMode;
  payMethod?: 'alipay_page_pay';
  /** 支付完成后回跳的完整地址（已附带 orderNo 参数） */
  returnUrl?: string;
  /** 创建订单时解析出的异步通知地址（可能为空，此时依赖主动查单） */
  notifyUrl?: string;
  instructions?: string;
  paidAt?: string;
  activationCode?: string;
  tradeNo?: string;
  paidAmountCents?: number;
  refundedAmountCents?: number;
  refunds?: RefundRecord[];
  closedAt?: string;
}
