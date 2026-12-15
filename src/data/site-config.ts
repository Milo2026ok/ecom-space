/**
 * 电商策库（ecom-space）站点商业化、卡密解锁与配套服务集中配置
 * ------------------------------------------------------------
 * 1. 替换收款/联系二维码：放入 `public/images/wechat-qr.png` 并将 `qrImageUrl` 改为 `'/images/wechat-qr.png'`
 * 2. 启用自助发卡平台：将 `cardShopUrl` 填写为你的发卡平台购买链接（留空则仅展示扫码通道）
 * 3. 接入统一支付服务：通过环境变量 `PUBLIC_PAYMENT_API_BASE` 或此处 `PAYMENT_API_BASE` 配置服务地址（不含末尾斜杠）。
 *    留空时前端优雅运行静态预览 / 人工兜底模式。
 * 4. 接入线上权益验证：部署私有验证服务后，将 `unlockApiUrl` 改为服务地址（不含末尾斜杠）。
 *    留空时页面运行在体验通道，支持公开演示码 `DEMO-ECOM-2026`。
 */

import type { RoleKey } from './roles';

export type PaymentBizType = 'membership' | 'store';

export type PaymentSkuId =
  | 'pro-annual'
  | 'pro-lifetime'
  | 'pro-lifetime-regular'
  | 'store-pro'
  | 'chatgpt-plus'
  | 'claude-pro'
  | 'cursor-pro'
  | 'us-apple-gift'
  | 'hk-apple-gift'
  | 'cloud-api';

export interface PaymentSkuMeta {
  skuId: PaymentSkuId;
  bizType: PaymentBizType;
  title: string;
  displayPrice: number;
  referencePrice: number;
}

/**
 * 支付宝 AI 付统一收款服务地址（不含末尾斜杠）。
 * 优先读取构建环境变量 PUBLIC_PAYMENT_API_BASE；留空时自动降级为静态预览 / 人工兜底模式。
 */
export const PAYMENT_API_BASE: string = (
  (import.meta.env.PUBLIC_PAYMENT_API_BASE as string | undefined) || ''
)
  .trim()
  .replace(/\/+$/, '');

export const PAYMENT_ORDERS_STORAGE_KEY = 'ecom_space_pay_orders_v1';
export const PAYMENT_API_OVERRIDE_STORAGE_KEY = 'ecom_space_payment_api_base';

/**
 * 与统一收款服务严格对齐的 10 个商品 SKU 标识（前端仅传 skuId，结算金额以服务端为准）
 */
export const PAYMENT_SKUS: Record<PaymentSkuId, PaymentSkuMeta> = {
  'pro-annual': {
    skuId: 'pro-annual',
    bizType: 'membership',
    title: '电商策库 · 工具与资料年度会员',
    displayPrice: 199,
    referencePrice: 199,
  },
  'pro-lifetime': {
    skuId: 'pro-lifetime',
    bizType: 'membership',
    title: '电商策库 · 早鸟永久买断',
    displayPrice: 99,
    referencePrice: 299,
  },
  'pro-lifetime-regular': {
    skuId: 'pro-lifetime-regular',
    bizType: 'membership',
    title: '电商策库 · 永久买断（原价档）',
    displayPrice: 299,
    referencePrice: 299,
  },
  'store-pro': {
    skuId: 'store-pro',
    bizType: 'store',
    title: '商店 Pro 年度会员',
    displayPrice: 29,
    referencePrice: 79,
  },
  'chatgpt-plus': {
    skuId: 'chatgpt-plus',
    bizType: 'store',
    title: 'ChatGPT Plus 官方月度代充',
    displayPrice: 138,
    referencePrice: 168,
  },
  'claude-pro': {
    skuId: 'claude-pro',
    bizType: 'store',
    title: 'Claude Pro 官方月度代充',
    displayPrice: 148,
    referencePrice: 180,
  },
  'cursor-pro': {
    skuId: 'cursor-pro',
    bizType: 'store',
    title: 'Cursor Pro 官方代充',
    displayPrice: 118,
    referencePrice: 140,
  },
  'us-apple-gift': {
    skuId: 'us-apple-gift',
    bizType: 'store',
    title: '美区 Apple ID 礼品卡 $10 / $25 / $50',
    displayPrice: 75,
    referencePrice: 88,
  },
  'hk-apple-gift': {
    skuId: 'hk-apple-gift',
    bizType: 'store',
    title: '港区 Apple 礼品卡',
    displayPrice: 78,
    referencePrice: 92,
  },
  'cloud-api': {
    skuId: 'cloud-api',
    bizType: 'store',
    title: '海外云与 API 充值协助',
    displayPrice: 99,
    referencePrice: 129,
  },
};

export interface ChangelogEntry {
  date: string;
  version: string;
  title: string;
  detail: string;
  tag: string;
}

export interface FaqItem {
  question: string;
  answer: string;
}

export interface EfficiencyDeltaRow {
  roleKey: RoleKey;
  roleName: string;
  roleStatus: '已上线' | '开发中';
  scenario: string;
  legacyWay: string;
  legacyCost: string;
  workbenchWay: string;
  workbenchCost: string;
}

export interface DemoDownloadItem {
  id: string;
  title: string;
  version: string;
  roleLabel: string;
  filename: string;
  sizeLabel: string;
  note: string;
}

export interface CompanionServiceItem {
  id: string;
  index: string;
  kicker: string;
  name: string;
  tagline: string;
  scope: string[];
  deliveryMethod: string;
  turnaround: string;
  priceDisplay: string;
  inquiryCode: string;
  ctaLabel: string;
}

export interface ComplianceRule {
  index: string;
  title: string;
  detail: string;
}

export const SITE_CONFIG = {
  version: 'v2026.12',
  releaseLabel: 'V2026.12',
  wechatId: 'zhangfacai_ecom',
  /**
   * 替换为真实微信/收款二维码路径（如 '/images/wechat-qr.png' 或完整 https URL）。
   * 留空时，前端自动展示精致的编辑部占位二维码框与一键复制微信号引导。
   */
  qrImageUrl: '',
  /**
   * 可选发卡平台购买直达链接（如爱发电 / 独立发卡页）。留空时仅展示占位说明，不渲染死链。
   */
  cardShopUrl: '',
  cardShopLabel: '发卡平台自助购卡（配置后启用）',
  /**
   * 线上权益验证服务地址（不含末尾斜杠）。留空时页面运行在体验通道。
   */
  unlockApiUrl: '',
  demoRedeemCode: 'DEMO-ECOM-2026',
  freePrice: 0,
  earlyBirdPrice: 99,
  yearlyPrice: 199,
  lifetimeOriginalPrice: 299,
  /** 商店 Pro 会员（代充与礼品卡商店独立商品，不含电商工具与知识资料卡密） */
  storeProPrice: 29,
  /** 周期可在此改为 '季'；改后同步检查首页定价卡与配套服务页文案 */
  storeProPeriod: '年',
  storeProNoteCode: '电商策库商店Pro29',
  earlyBirdNoteCode: '电商策库早鸟99',
  yearlyNoteCode: '电商策库年度199',
  paymentApiBase: PAYMENT_API_BASE,
  notice:
    '工具与资料会员支持通过支付宝官方收银台在线付款，到账后自动回跳结果页发放激活卡密，也支持扫码备注人工核验；凭卡密在 /unlock/ 验证权益并下载完整资料包，早鸟买断一次付费锁定五大岗位后续更新。海外账号代充与礼品卡为独立商店 /store/，其商店 Pro 会员不含电商工具与知识资料卡密。',
  deliverySteps: [
    {
      index: '01',
      title: '选择会员档位并通过支付宝官方收银台付款',
      desc: '选择「早鸟永久买断 ¥99」或「年度会员 ¥199」，支持 PC 扫码或账号登录及手机端支付。',
    },
    {
      index: '02',
      title: '支付核验后自动回跳结果页领取专属卡密',
      desc: '到账后系统自动跳转至 /pay/result/ 核验实付状态并展示激活卡密，同步保留本机查单记录。',
    },
    {
      index: '03',
      title: '前往 /unlock/ 验证卡密并下载完整资料包',
      desc: '一键带入卡密完成校验，下载 job-hunter-ops 工程包与实盘原件，后续四岗更新自动同步。',
    },
  ],
  announcementText:
    '电商策库 v2026.12 · 早鸟永久买断 ¥99（原价 ¥299）锁定五大岗位后续更新 · 海外代充与礼品卡请前往独立商店',
} as const;

/**
 * 早鸟 24 小时触发式限时促销（不限额、只限时）
 * ------------------------------------------------------------
 * 未触发时不显示任何倒计时，只展示静态提示；访客首次滚动进入 #pricing，
 * 或首次点击「开通会员 / 早鸟买断」时，前端写入触发时间戳并开启 24 小时倒计时。
 * 刷新页面后按剩余时间继续倒数，不重置。配置不设任何虚拟席位或阶梯名额。
 */
export const PROMO_CONFIG = {
  /** 首次进入定价区或点击购买后开启的限时小时数（24 小时，页面显示 23:59:59） */
  earlyBirdTriggerHours: 24,
  /** 触发时间戳在 localStorage 中的键名 */
  storageKey: 'ecom_space_eb24_start',
  /** 倒计时结束后的回退文案，不出现负数或 00:00:00 假倒计时 */
  countdownFallback: '本期早鸟通道已结束',
  /** 未触发时定价区横幅文案 */
  pendingBanner: '限时 24 小时早鸟通道 · 浏览即开启专属倒计时',
  /** 已触发时定价区横幅主文案 */
  activeBanner: `限时 24 小时早鸟大促 · 距恢复原价 ¥${SITE_CONFIG.lifetimeOriginalPrice} 仅剩`,
  /** 已触发时定价区横幅尾注 */
  activeBannerTail: '不限名额过时不候',
} as const;

/** 由价格自动推导的算账数字，避免多处手改导致口径不一致 */
export const PROMO_MATH = {
  earlyBirdSavings: SITE_CONFIG.lifetimeOriginalPrice - SITE_CONFIG.earlyBirdPrice,
  yearlySavings: SITE_CONFIG.yearlyPrice - SITE_CONFIG.earlyBirdPrice,
  /** 99 / 299 → 3.3 折 */
  discountLabel: ((SITE_CONFIG.earlyBirdPrice / SITE_CONFIG.lifetimeOriginalPrice) * 10).toFixed(1),
} as const;

/** 早鸟主推卡与顶栏文案（价格与折扣全部来自上面的配置） */
export const EARLY_BIRD_PROMO = {
  anchor: `直降 ¥${PROMO_MATH.earlyBirdSavings} · ${PROMO_MATH.discountLabel} 折 · 比年卡还省 ¥${PROMO_MATH.yearlySavings}`,
  ctaLabel: `立即锁定 ¥${SITE_CONFIG.earlyBirdPrice} 早鸟买断（立省 ¥${PROMO_MATH.earlyBirdSavings}）`,
  ctaNote: `一次买断永久有效 · 24 小时限时结束后恢复原价 ¥${SITE_CONFIG.lifetimeOriginalPrice} · 后续 4 岗上线自动同步不加价`,
  annualAnchor: `常规按年订阅 · 当前早鸟买断更划算（立省 ¥${PROMO_MATH.yearlySavings}）`,
  stripPending: `早鸟永久买断 ¥${SITE_CONFIG.earlyBirdPrice}（直降 ¥${PROMO_MATH.earlyBirdSavings}）· 限时 24 小时`,
} as const;

/**
 * 体验通道下的展示清单（仅作页面结构与交互演示，不包含任何真实私有文件或密钥）
 */
export const DEMO_UNLOCK_MANIFEST: {
  planLabel: string;
  expiresLabel: string;
  downloads: DemoDownloadItem[];
} = {
  planLabel: '早鸟永久买断 · 五大岗位后续更新（体验态）',
  expiresLabel: '永久有效 · 体验通道仅展示结构',
  downloads: [
    {
      id: 'job-hunter-ops-pkg',
      title: 'job-hunter-ops · 三平台求职巡检旗舰工程包',
      version: 'v1.0.0',
      roleLabel: '全 5 岗通用',
      filename: 'job-hunter-ops-v1.0.0.zip',
      sizeLabel: '私有资料包',
      note: '含 11 个本地脚本、8 份 SOP、onboarding.mjs --demo 与离线自检 self-test.mjs',
    },
    {
      id: 'ops-real-workbooks',
      title: '电商运营实盘带公式 Excel 原件合集（持续更新）',
      version: 'v2026.12',
      roleLabel: '01 电商运营',
      filename: 'ecom-ops-real-sheets-bundle.zip',
      sizeLabel: '私有资料包',
      note: '随框架参考逐套替换为经脱敏校验的实盘原件，同卡密持续获取最新包',
    },
    {
      id: 'five-roles-early-sync',
      title: '主播 / 美工 / 财务 / 客服 四岗后续工具更新通道',
      version: '按验收节奏',
      roleLabel: '02–05 四岗锁定',
      filename: 'five-roles-roadmap-manifest.txt',
      sizeLabel: '按发版同步',
      note: '其余四岗每项新工具通过验收后，直接出现在本卡密下载列表中',
    },
  ],
};

export const COMPANION_SERVICES: CompanionServiceItem[] = [
  {
    id: 'ai-official-topup',
    index: '01',
    kicker: 'AI SUBSCRIPTION · 官方账号代充值',
    name: '主流 AI 工具官方账号代充值协助',
    tagline: '适配运行本库 Claude Code / Codex / 网页版工作流时的官方 Plus / Pro 订阅续费。',
    scope: [
      '支持 Claude Pro / ChatGPT Plus / Cursor Pro 等个人自有官方账号正规订阅协助',
      '优先采用礼品卡兑换或官方支付链接，尽量避免密码交接',
      '全程一对一核对到账截图与官方账单邮件',
    ],
    deliveryMethod: '官方正规通道协助订阅 / iOS 美区礼品卡直充',
    turnaround: '工作时间 15–30 分钟内处理',
    priceDisplay: '官方原价按实时汇率折算 + 服务费（见备注口令询价）',
    inquiryCode: '配套服务-AI代充值',
    ctaLabel: '扫码 / 微信咨询代充值',
  },
  {
    id: 'apple-gift-card',
    index: '02',
    kicker: 'GIFT CARD · 外区官方礼品卡',
    name: '美区 / 港区 Apple ID 官方礼品卡代购',
    tagline: '适合使用 iOS 客户端自行订阅 Claude / ChatGPT，账号完全掌握在自己手中。',
    scope: [
      '提供 $10 / $25 / $50 / $100 等常见面额官方正规电子兑换码',
      '附带基础美区/港区 App Store 兑换核对指引，不接触你的 Apple ID 密码',
      '卡密文本一对一交付，支持现场兑换核验余额到账',
    ],
    deliveryMethod: '官方正版电子兑换码（无需提供账号密码）',
    turnaround: '10–20 分钟内核验发码',
    priceDisplay: '按实时汇率与面额报价（无隐性溢价）',
    inquiryCode: '配套服务-Apple礼品卡',
    ctaLabel: '获取礼品卡当日报价',
  },
  {
    id: 'cloud-api-assist',
    index: '03',
    kicker: 'DEV & API · 开发者额度与云服务',
    name: '海外 API 额度与开发云服务充值协助',
    tagline: '面向需要自备 API Key（Anthropic / OpenAI）或自建私有资料分发的进阶用户。',
    scope: [
      '协助梳理官方 API 绑卡、额度充值流程与费用上限（Spending Limit）设置',
      '提供 Personal Memory 可选 DeepSeek / 本地模型配置边界咨询',
      '提供个人私有资料分发方案的 Cloudflare 免费额度配置核对',
    ],
    deliveryMethod: '一对一流程指引 + 正规渠道充值协助',
    turnaround: '当日预约 · 30 分钟内响应',
    priceDisplay: '按实际额度核算（小额试跑友好）',
    inquiryCode: '配套服务-API与云服务',
    ctaLabel: '预约充值与配置协助',
  },
];

/**
 * 商店 Pro 会员：海外代充与礼品卡独立商店的商品，
 * 与「工具与资料会员（年度 ¥199 / 早鸟买断 ¥99）」互不包含。
 */
export const STORE_PRO_MEMBERSHIP = {
  index: 'STORE PRO',
  kicker: '会员直供 · 下单延长质保',
  name: '商店 Pro 年度会员',
  priceLabel: `¥${SITE_CONFIG.storeProPrice} / ${SITE_CONFIG.storeProPeriod}`,
  originalPrice: 79,
  /** 价格旁的算账锚点 */
  anchor: `直降 ¥${79 - SITE_CONFIG.storeProPrice} · ${((SITE_CONFIG.storeProPrice / 79) * 10).toFixed(1)} 折`,
  tagline:
    '仅需 ¥29/年，解锁海外 AI 官方账号代充与外区礼品卡会员专享价，全店支持下单延长质保。',
  /** 4 条 ✓ + 1 条 ✕ 权益 */
  benefits: [
    {
      ok: true,
      text: '解锁会员直供价：ChatGPT / Claude / Cursor 官方代充与外区礼品卡均享会员专享价',
    },
    {
      ok: true,
      text: '下单延长质保 · 渠道异常优先补发或按约售后：有效期内通过本店下单的订单，如遇正规渠道支付或订阅异常，优先补发或按约售后处理',
    },
    {
      ok: true,
      text: '下单即走自动发码闭环：支付核验后立即发放对应兑换卡密 / 激活凭证，历史记录本地可随时回看',
    },
    {
      ok: true,
      text: '透明保障边界：质保覆盖正规渠道支付与订阅异常，不涵盖多人拼车共享及违规内容封号',
    },
    {
      ok: false,
      text: '独立会员：不含电商策库主站知识与工具卡密',
    },
  ],
  boundary:
    '仅限海外账号代充与礼品卡商店权益，不包含电商策库主站知识与工具卡密；虚拟数字商品一经发出或到账即不支持无理由退换。',
  inquiryCode: SITE_CONFIG.storeProNoteCode,
  ctaLabel: `立即开通 ¥${SITE_CONFIG.storeProPrice} 商店 Pro（享会员专享价）`,
} as const;

export interface StoreProduct {
  id: string;
  category: string;
  name: string;
  spec: string;
  badges: string[];
  memberPriceLabel: string;
  memberPriceAmount: number;
  nonMemberPriceAmount: number;
  referencePriceLabel: string;
  delivery: string;
  note: string;
  codePrefix: string;
  usageSteps: string[];
  /** 可配置的外部支付/发卡平台直达链接；留空时展示微信扫码支付通道 */
  ctaUrl: string;
}

/**
 * 独立海外商店（/store/）商品与会员配置
 * ------------------------------------------------------------
 * 所有商品集中在此维护：价格、标签、交付时效、卡密前缀与可选外部发卡链接。
 */
export const STORE_CONFIG = {
  name: '海外 AI 订阅 · 会员直供商店',
  proPrice: SITE_CONFIG.storeProPrice,
  proOriginalPrice: 79,
  demoTrialCode: 'STORE-PRO-29',
  memberStorageKey: 'ecom_space_store_pro',
  ordersStorageKey: 'ecom_space_store_orders_v1',
  activationNote: '扫码备注「商店Pro29」或输入会员码，核验后开通会员直供与下单延长质保权限',
  products: [
    {
      id: 'chatgpt-plus',
      category: 'AI 订阅',
      name: 'ChatGPT Plus 官方月度代充',
      spec: '个人自有官方账号 · 官方渠道续费',
      badges: ['会员直供', '官方渠道', '下单延长质保'],
      memberPriceLabel: '¥138',
      memberPriceAmount: 138,
      nonMemberPriceAmount: 168,
      referencePriceLabel: '常规价 ¥168',
      delivery: '15–30 分钟到账',
      note: '仅协助本人自有账号正规订阅，不接触主邮箱密码。',
      codePrefix: 'ECOM-GPT',
      usageSteps: [
        '复制下方专属激活凭证码，保留本笔订单号以便售后核验。',
        '打开官方订阅助手或添加店员微信发送凭证码与待充账号邮箱。',
        '15–30 分钟内核对官方账单邮件到账，自动生效下单延长质保。',
      ],
      ctaUrl: '',
    },
    {
      id: 'claude-pro',
      category: 'AI 订阅',
      name: 'Claude Pro 官方月度代充',
      spec: '个人自有官方账号 · 官方支付链接',
      badges: ['会员直供', '官方渠道', '下单延长质保'],
      memberPriceLabel: '¥148',
      memberPriceAmount: 148,
      nonMemberPriceAmount: 180,
      referencePriceLabel: '常规价 ¥180',
      delivery: '15–30 分钟到账',
      note: '优先官方支付链接代付，尽量避免密码交接。',
      codePrefix: 'ECOM-CLD',
      usageSteps: [
        '复制专属激活凭证码，并在 Claude 账单页复制官方 Checkout 链接。',
        '提交凭证码与官方支付链接完成代付核验，全程不接触账号密码。',
        '收到官方 Pro 账单确认后即可在 Claude Code / 网页端正常使用。',
      ],
      ctaUrl: '',
    },
    {
      id: 'cursor-pro',
      category: 'AI 订阅',
      name: 'Cursor Pro 官方代充',
      spec: '个人自有账号 · 官方订阅续费',
      badges: ['会员直供', '官方渠道', '下单延长质保'],
      memberPriceLabel: '¥118',
      memberPriceAmount: 118,
      nonMemberPriceAmount: 140,
      referencePriceLabel: '常规价 ¥140',
      delivery: '10–20 分钟到账',
      note: '支持独立开发者与小型团队账号，按官方账单核验。',
      codePrefix: 'ECOM-CSR',
      usageSteps: [
        '复制专属激活凭证码并登录你的 Cursor 账号后台 Billing 页面。',
        '使用官方支付链接核验或联系客服凭码完成当月正规续费。',
        '在 Cursor 客户端刷新账户状态，核对 Pro 额度与账单发票。',
      ],
      ctaUrl: '',
    },
    {
      id: 'us-apple-gift',
      category: '礼品卡',
      name: '美区 Apple ID 礼品卡 $10 / $25 / $50',
      spec: '官方电子兑换码 · 多面额可选',
      badges: ['会员直供', '会员专享价', '免密交付'],
      memberPriceLabel: '¥75',
      memberPriceAmount: 75,
      nonMemberPriceAmount: 88,
      referencePriceLabel: '常规价 ¥88（$10 起）',
      delivery: '10–20 分钟发码',
      note: '卡密文本一对一交付，附美区 App Store 兑换指引。',
      codePrefix: 'ECOM-USA',
      usageSteps: [
        '复制下方美区电子兑换卡密（示例面额 $10，可按需叠加）。',
        '打开美区 App Store → 点击右上角头像 → 选择 Redeem Gift Card or Code。',
        '粘贴卡密立即充入 Apple 账户余额，用于 iOS 端自行订阅 AI 应用。',
      ],
      ctaUrl: '',
    },
    {
      id: 'hk-apple-gift',
      category: '礼品卡',
      name: '港区 Apple 礼品卡',
      spec: '官方电子兑换码 · 港币面额',
      badges: ['会员直供', '会员专享价', '免密交付'],
      memberPriceLabel: '¥78',
      memberPriceAmount: 78,
      nonMemberPriceAmount: 92,
      referencePriceLabel: '常规价 ¥92',
      delivery: '10–20 分钟发码',
      note: '适合港区 App Store 订阅，无需提供 Apple ID 密码。',
      codePrefix: 'ECOM-HKA',
      usageSteps: [
        '复制下方港区 Apple 电子兑换码，核对账号地区为香港区。',
        '在港区 App Store 头像页点击「兑换礼品卡或代码」粘贴提交。',
        '余额到账后即可直接在 App Store 绑定并按月扣费续订。',
      ],
      ctaUrl: '',
    },
    {
      id: 'cloud-api',
      category: '云与 API',
      name: '海外云与 API 充值协助',
      spec: 'Anthropic / OpenAI / Cloudflare 等',
      badges: ['会员专享价', '官方渠道', '下单延长质保'],
      memberPriceLabel: '¥99',
      memberPriceAmount: 99,
      nonMemberPriceAmount: 129,
      referencePriceLabel: '常规价 ¥129（含试跑协助）',
      delivery: '30 分钟内响应',
      note: '协助核对官方账单、额度上限与绑卡流程。',
      codePrefix: 'ECOM-API',
      usageSteps: [
        '复制专属服务核销码，记录你要充值的平台（Anthropic / OpenAI / Cloudflare）。',
        '凭核销码预约一对一协助，按官方实时汇率与小额试跑额度完成绑卡与限额设置。',
        '核对官方 Console 余额与 Spending Limit 生效后确认收货。',
      ],
      ctaUrl: '',
    },
  ] as StoreProduct[],
} as const;

export const SERVICE_COMPLIANCE_RULES: ComplianceRule[] = [
  {
    index: '01',
    title: '仅协助官方正规渠道，零黑号与拼车号',
    detail:
      '本专区仅协助你本人的自有官方账号完成正规渠道订阅或代购正版外区礼品卡。绝不出售共享拼车账号、低价黑卡、盗刷卡或任何违反平台风控的灰色账号。',
  },
  {
    index: '02',
    title: '账号安全与密码最小接触边界',
    detail:
      '优先推荐“外区礼品卡自充”或“官方支付链接代付”，全程不接触你的账号密码；如个别渠道确需临时协助登录，绝不索要主邮箱密码，且交付完成后务必第一时间修改密码并核查二次验证（2FA）。',
  },
  {
    index: '03',
    title: '虚拟数字商品不支持退款的明示边界',
    detail:
      '外区礼品卡兑换码及已完成官方扣款到账的代充值服务，属于即时消耗型虚拟数字权益，一经发出或到账即不支持无理由退换。若经核实为我方提供的卡密本身无效，全额补发或退款。',
  },
  {
    index: '04',
    title: '独立配套定位与品牌声明',
    detail:
      '本专区仅为解决国内电商从业者运行 ecom-space AI Skill 时遇到的跨境订阅与支付最后一公里而设；本站与 Anthropic、OpenAI、Apple、Cloudflare 等官方品牌无任何隶属、授权或代理关系。',
  },
];

export const CHANGELOG_ENTRIES: ChangelogEntry[] = [
  {
    date: '2026.12.14',
    version: 'v2026.12',
    tag: 'ARCHITECTURE',
    title: '上线五大岗位工作台、6 项交付标准与卡密下载流程',
    detail:
      '独立上线电商运营、主播/场控、美工/视觉、电商财务、客服/售后 5 个工作台路由；按「已上线 / 开发中」如实标注交付状态；上线 /unlock/ 卡密下载页与独立海外商店 /store/。',
  },
  {
    date: '2026.12.13',
    version: 'v2026.12',
    tag: 'FLAGSHIP',
    title: '上架 job-hunter-ops v1.0 与 ec-ops-diagnosis v1.8.0',
    detail:
      '新增三平台求职巡检 7 步发前校验流程（Pro 旗舰），同步升级电商运营诊断至 v1.8.0 症状分诊、诊断存档与「张发财」六槽位决策卡。',
  },
  {
    date: '2026.12.11',
    version: 'v2026.11',
    tag: 'MCP BASE',
    title: '上线 Personal Memory 本机 AI 持久记忆库预览版',
    detail:
      'Windows x64 独立本地服务（127.0.0.1:8765），支持双击一键安装与 MCP 接入，把店铺复盘口径与个人履历留在本机按需检索。',
  },
  {
    date: '2026.12.14',
    version: 'v2026.12',
    tag: 'ROI TOOL',
    title: '上线单品保本 ROI 专业测算器（双 SVG 图表 + 历史记忆）',
    detail:
      '提供单笔资金流向堆叠拆解图、退款率敏感度柱状与保本线双轴图，支持本地草稿自动恢复与 30 条 SKU 测算历史回填。',
  },
];

export const EFFICIENCY_DELTA_ROWS: EfficiencyDeltaRow[] = [
  {
    roleKey: 'ops',
    roleName: '电商运营',
    roleStatus: '已上线',
    scenario: '全链路诊断、周一复盘与求职投递',
    legacyWay:
      '在生意参谋、抖店罗盘、巨量千川之间来回导表，手工拼 4 张表丢给通用 AI 得到空泛套话；下班手动刷三平台招聘耗时且易踩坑',
    legacyCost: '复盘 2 小时 + 刷岗 2 小时',
    workbenchWay:
      '目标能力：在生意参谋、抖店罗盘、巨量千川、万相台无界、小红书聚光之间对齐口径，围绕坑产、UV 价值、自然搜索占比、千川空耗计划、转化成本（CPA）、扣退货实收净投产（净 ROI）、动销率与滞销库龄、推广费比输出诊断卡，并附次日调优动作',
    workbenchCost: '15 分钟决策卡 / 10 分钟确认',
  },
  {
    roleKey: 'anchor',
    roleName: '主播 / 场控',
    roleStatus: '开发中',
    scenario: '下播流速掉点归因与过品节拍复用',
    legacyWay:
      '下播凭体感复盘“今天流量不行”，说不清场观、在线峰值与瞬时流失率的关系；换人代播 GPM 腰斩，极限词违规断流事后才发现',
    legacyCost: '复盘难落点 / 新人接不住',
    workbenchWay:
      '目标能力：抖店罗盘分钟级曲线 × 巨量百应逐字稿对齐掉点 + 场观、在线峰值、瞬时流失率、人均停留时长、评论/加粉互动率、小黄车弹窗曝光点击率（CTR）与千次观看成交额（GPM）复盘 + 过品节拍卡（福利引流款 → 憋单转款 → 利润款拉均价）+ 极速流承接与极限词/违规断流自检',
    workbenchCost: '开发中 · 早鸟锁定',
  },
  {
    roleKey: 'design',
    roleName: '美工 / 视觉',
    roleStatus: '开发中',
    scenario: '首图 CTR 诊断与详情页前三屏审稿',
    legacyWay:
      '运营口头提“做高级点”，没有核心卖点层级与转化阻断点，改 5 稿仍不知道首图点击率为什么低，大促切图易漏卖点',
    legacyCost: '返工 3–5 轮 / 权责扯皮',
    workbenchWay:
      '目标能力：3:4 竖版主图同屏审计 + 直通车/引力魔方测图赛马 + 首图点击率（CTR）、搜索瀑布流同屏竞品对比、详情页前三屏跳失率与平均停留时长诊断 + 核心卖点层级与转化阻断点标注 + 需求 Brief 冻结签字（锁死返工边界）',
    workbenchCost: '开发中 · 早鸟锁定',
  },
  {
    roleKey: 'finance',
    roleName: '电商财务',
    roleStatus: '开发中',
    scenario: '多平台账单三方勾稽与 SKU 实收净利',
    legacyWay:
      '抖店资金结算账单、支付宝商家账务明细、拼多多货款账户与聚水潭/旺店通 ERP 明细手工 VLOOKUP，漏算仅退款、运费险与技术服务费',
    legacyCost: '月初对账 2 天 / 口径打架',
    workbenchWay:
      '目标能力：抖店资金结算账单、支付宝商家账务明细、拼多多货款账户与聚水潭/旺店通 ERP 明细三方勾稽 + 权责发生制 vs 收付实现制口径对齐 + 跨期在途未结算货款、技术服务费、精选联盟/团长佣金、运费险与小额打款、不可二次销售退货折损逐项还原 + SKU 边际贡献与实收净利率测算',
    workbenchCost: '开发中 · 早鸟锁定',
  },
  {
    roleKey: 'cs',
    roleName: '客服 / 售后',
    roleStatus: '开发中',
    scenario: '询单流失归因与售后退货反哺选品',
    legacyWay:
      '飞鸽与千牛客服工作台几百段聊天记录沉底，只考核 3 分钟人工响应率，询单转化率与退货根因没人复盘',
    legacyCost: '一线信息沉没 / 退货反复',
    workbenchWay:
      '目标能力：飞鸽/千牛客服工作台记录脱敏归因 + 3 分钟人工响应率与询单转化率拆解 + 发货前仅退款 vs 签收后异常仅退款分类 + 平台介入纠纷率与判责扣分追踪 + 店铺体验分（抖店体验分 / 淘天综合体验星级）监控 + 退货根因归类（质量/尺码偏差/描述不符/物流破损）周报 + 申诉举证四件套模板',
    workbenchCost: '开发中 · 早鸟锁定',
  },
];

export const ONBOARDING_STEPS = [
  {
    index: '01',
    duration: '第 1–3 分钟',
    title: '进入对应岗位工作台查看已上线工具',
    desc: '先跑免费开源的 ec-ops-diagnosis 与免费 ROI 计算器，确认是否契合你的日常工作流。',
  },
  {
    index: '02',
    duration: '第 4–7 分钟',
    title: '输入卡密，验证权益并下载资料包',
    desc: '获取卡密后直接前往 /unlock/ 验证并下载完整资料包；也可先用公开演示码 DEMO-ECOM-2026 预览解锁后页面。',
  },
  {
    index: '03',
    duration: '第 8–10 分钟',
    title: '把店铺核算口径存入本机记忆库，持续获取 5 岗后续更新',
    desc: '用 Personal Memory 保存店铺核算口径与个人项目经历，后续五大岗位新增工具会在同一卡密下同步。',
  },
] as const;

export const FAQ_ITEMS: FaqItem[] = [
  {
    question: '为什么主播、美工、财务、客服四岗标着「开发中」，部分表格标着「框架参考」？',
    answer:
      '这些岗位的工具还在用真实店铺数据做验收，未通过验收前不会标成已上线。当前 3 个工程项目（ec-ops-diagnosis、job-hunter-ops、Personal Memory）已可直接使用；早期整理的表格与文章标为「框架参考（实盘原件开发中）」，可先免费查阅方法，等实盘原件替换后同一卡密直接下载。',
  },
  {
    question: '卡密解锁和下载怎么用？没有接入线上验证前能体验吗？',
    answer:
      '流程是「输入卡密 → 验证权益 → 下载完整资料包」。在 /unlock/ 输入卡密即可查看已解锁权益与下载清单；当前未接入线上验证接口，可先用演示码 DEMO-ECOM-2026 预览解锁后的页面。',
  },
  {
    question: '不会写代码，能用 ec-ops-diagnosis 和 job-hunter-ops 这些 AI Skill 吗？',
    answer:
      '可以。ec-ops-diagnosis 提供复制即用的 npx 一行安装命令，也支持直接把 SKILL.md 上传到 Kimi、Claude 网页版或豆包运行；job-hunter-ops 内置 onboarding.mjs --demo 交互向导与自检脚本 self-test.mjs，默认 dry-run 安全模式，不需要手写代码。',
  },
  {
    question: '早鸟买断 ¥99 和年度 ¥199 有什么区别？海外 AI 账号订阅问题怎么解决？',
    answer:
      '两者解锁的工具与资料权益完全一致；区别在于年度会员为 ¥199/年，而早鸟永久买断当前限时 ¥99（原价 ¥299），一次付费永久有效并锁定后续运营及主播/美工/财务/客服四岗新增工具同步。如运行 AI Skill 时遇到海外官方账号订阅或支付障碍，可前往独立海外商店 /store/。',
  },
  {
    question: '买断或年度会员包含 ¥29 商店 Pro 会员吗？',
    answer:
      '不包含，两者为独立产品线。年度 ¥199 与早鸟买断 ¥99 只解锁电商知识与工具资料包（卡密在 /unlock/ 下载）；¥29 商店 Pro 会员只在独立商店 /store/ 生效，包含海外 AI 官方账号代充值、美区/港区礼品卡直购与代付、会员折扣及延长质保，不包含任何电商工具与知识资料卡密。',
  },
];
