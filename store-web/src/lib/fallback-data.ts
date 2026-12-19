import type { StoreProduct, StoreTermsData, StoreTutorialDetail } from './types';
import { DEFAULT_WECHAT_ID } from './format';

export const DEFAULT_AFTER_SALE_NOTICE =
  '商店会员权益（¥99/年 · 365 天有效）：除 Claude 外，正常使用下单 7 天内异常退全款，超过 7 天根据订单时间按剩余使用时间比例退款，具体以本页条款为准。';

export const DEFAULT_TERMS_TITLE = '商店会员权益与售后保障说明';

export const DEFAULT_TERMS_CONTENT =
  '欢迎使用本商店。为保障您的会员权益与售后体验，请在购买前仔细阅读以下说明：\n' +
  '1. 商店会员权益（¥99/年）：自付款开通之日起 365 天内有效，享全店商品会员专享价、优先稳妥渠道与专属售后保障；到期前可按年续费。每个年度会员每月限享会员权益订单 3 单，全年上限 18 单，超限后仍可正常下单并自动按非会员价结算；商店会员权益仅限本人合理自用，禁止共享或用于商业代购，违规平台有权收回权益。本权益仅限独立商店使用，与电商策库主站知识与工具会员互不包含。\n' +
  '2. 会员专属售后保障（除 Claude 外）：仅限有效期内「商店会员权益」会员，在正常使用前提下，除 Claude 相关商品外：下单 7 天内（自下单付款起算 7×24 小时内）出现渠道异常，支持全额退款；超过 7 天出现渠道异常，根据订单下单时间按剩余未使用天数比例折算退款（单笔退款上限不超过该笔订单实付金额）。\n' +
  '3. Claude 商品特别说明：受上游平台风控策略限制，Claude 相关商品不适用上述 7 天全额退款及超过 7 天按剩余时间比例退款条款，具体售后口径以商品详情及客服人工核对为准。\n' +
  '4. 正常使用前提与不适用情形：上述保障仅适用于合规个人正常自用引发的渠道端异常；因多人共享账号、违反官方服务条款、滥用/违规脚本或高危节点触发封号，或拒绝配合提供异常截图/录屏核验的情形，不适用本保障。\n' +
  '5. 订单查询与售后申请方式：本商店支持账号登录管理订单，也保留免登录游客查单通道；本商店不会在当前设备本地留存订单与卡密，下单时请填写常用邮箱或 QQ 号并牢记自设的 4–6 位查单密码。申请售后请携带订单号联系页面公示客服微信处理。';

export const STORE_FOOTER_DISCLAIMER =
  '本站为独立第三方协助商店，仅提供海外 AI 自有账号合规代充与外区礼品卡代购协助，与 OpenAI、Anthropic、Cursor、Apple 等品牌官方无隶属或授权关系；商店会员权益（¥99/年）与主站知识与工具会员互不包含，按需单选。';

export const FALLBACK_TERMS: StoreTermsData = {
  termsTitle: DEFAULT_TERMS_TITLE,
  termsContent: DEFAULT_TERMS_CONTENT,
  afterSaleNotice: DEFAULT_AFTER_SALE_NOTICE,
  contactWechat: DEFAULT_WECHAT_ID,
  memberQuotaPolicy: { monthlyLimit: 3, annualLimit: 18 },
  updatedAt: '',
};

export const FALLBACK_MEMBERSHIP_SKU: StoreProduct = {
  skuId: 'store-pro',
  spuId: 'store-pro',
  name: '商店会员权益（365 天年度通卡）',
  subtitle: '解锁全店会员专享价、优先稳妥渠道与专属售后保障',
  category: 'membership',
  spec: '365 天有效 · 3 单/月 · 18 单/年',
  specLabel: '年度会员（365 天）',
  specSortOrder: 1,
  isDefaultSpec: true,
  imageUrl: '',
  priceCents: 9900,
  memberPriceCents: 9900,
  originalPriceCents: 19900,
  purchaseMode: 'guest',
  memberOnly: false,
  deliveryLabel: '付款即生效',
  tutorialSlug: null,
  content: {
    detailMd:
      '## 会员核心权益\n' +
      '- **全店会员专享价**：ChatGPT / Claude / Cursor 官方代充、外区礼品卡及海外云 API 协助均享会员价。\n' +
      '- **享权额度**：每个年度会员每月限享 3 单会员价，全年上限 18 单，超限后仍可按非会员价正常下单。\n' +
      '- **专属售后保障**：除 Claude 外，正常自用下单 7 天内异常退全款，超 7 天按剩余天数比例折算退款。\n' +
      '- **独立边界**：仅限本独立商店使用，不含电商策库主站知识与工具资料卡密。',
    usageSteps: [
      '确认联系邮箱或登录后提交年卡订单并完成支付。',
      '付款核验通过后，会员权益立即生效 365 天。',
      '购买全店其他商品时将自动识别会员身份并按会员专享价计价。',
    ],
    deliveryNote: '本权益仅限本人合理自用，禁止共享或用于商业代购；详细条款请参阅售后保障说明页。',
  },
  badges: ['365 天有效', '直降 ¥100'],
  features: ['全店会员专享价', '每月 3 单 / 全年 18 单', '专属售后保障'],
  badge: '年度通卡',
  promoTag: '立省 ¥100',
  active: true,
  stockStatus: 'in_stock',
  stockRemaining: 999,
  checkoutMode: 'online',
  fulfillmentKind: 'membership_annual',
  requiresAccountInput: false,
  accountInputLabel: '',
  sortOrder: 1,
};

export const FALLBACK_PRODUCTS: StoreProduct[] = [
  {
    skuId: 'chatgpt-plus-1m',
    spuId: 'chatgpt-plus',
    name: 'ChatGPT Plus 官方月度代充',
    subtitle: '个人自有官方账号正规续费，不接触主邮箱密码',
    category: 'ai',
    spec: '月度 Plus 订阅 · 官方正规通道',
    specLabel: '官方月度续费（1 个月）',
    specSortOrder: 1,
    isDefaultSpec: true,
    imageUrl: '',
    priceCents: 16800,
    memberPriceCents: 13800,
    originalPriceCents: 16800,
    purchaseMode: 'guest',
    memberOnly: false,
    deliveryLabel: '15–30 分钟到账',
    tutorialSlug: 'chatgpt-plus-recharge-guide',
    content: {
      detailMd:
        '## 服务说明\n' +
        '协助您本人的 **OpenAI 自有账号**完成官方 Plus 月度订阅，全程使用正规支付渠道，零共享拼车。\n\n' +
        '### 交付保障\n' +
        '- 优先使用官方支付链接代付，无需交出主邮箱密码。\n' +
        '- 开通后保留官方账单邮件，订阅状态在账号后台实时可查。',
      usageSteps: [
        '在 ChatGPT 网页端进入「升级 Plus」页面，复制官方支付链接或确认待充账号。',
        '下单时填写您的联系邮箱/QQ 号（或直接登录账号）并提交结算。',
        '付款完成后 15–30 分钟内处理，核对官方账单邮件即完成到账。',
      ],
      deliveryNote: '有效期内商店会员享除 Claude 外正常使用下单 7 天内异常退全款、超 7 天按剩余天数比例退款保障。',
    },
    badges: ['官方渠道', '会员立省 ¥30'],
    features: ['个人自有账号正规续费', '优先官方支付链接代付', '保留官方账单凭证'],
    badge: '热销',
    promoTag: '会员立省 ¥30',
    active: true,
    stockStatus: 'in_stock',
    stockRemaining: 38,
    checkoutMode: 'online',
    fulfillmentKind: 'voucher_topup',
    requiresAccountInput: true,
    accountInputLabel: '待充 ChatGPT 账号邮箱或官方支付链接',
    sortOrder: 10,
  },
  {
    skuId: 'chatgpt-plus-3m',
    spuId: 'chatgpt-plus',
    name: 'ChatGPT Plus 官方季度代充',
    subtitle: '3 个月稳定续费方案，省去每月重复操作',
    category: 'ai',
    spec: '季度 3 期连充 · 会员专享优先通道',
    specLabel: '季度专享（3 个月）',
    specSortOrder: 2,
    isDefaultSpec: false,
    imageUrl: '',
    priceCents: 48800,
    memberPriceCents: 39800,
    originalPriceCents: 48800,
    purchaseMode: 'member_only',
    memberOnly: true,
    deliveryLabel: '15–30 分钟到账',
    tutorialSlug: 'chatgpt-plus-recharge-guide',
    content: {
      detailMd:
        '## 会员专享季度方案\n' +
        '面向长期高频使用 ChatGPT Plus 的商店会员，按月官方正规续费 3 个周期，全程一对一账单核验。',
      usageSteps: [
        '确认已开通商店会员权益并登录账号。',
        '提交订单并填写待充 ChatGPT 账号邮箱。',
        '首月 15–30 分钟内到账，后续周期到期前提醒续充。',
      ],
      deliveryNote: '本规格为商店会员专享规格，仅限有效会员购买。',
    },
    badges: ['会员专享', '稳妥渠道'],
    features: ['3 个月正规周期续费', '专属客服优先处理', '会员专享价直降 ¥90'],
    badge: '会员专享',
    promoTag: '立省 ¥90',
    active: true,
    stockStatus: 'low_stock',
    stockRemaining: 4,
    checkoutMode: 'online',
    fulfillmentKind: 'voucher_topup',
    requiresAccountInput: true,
    accountInputLabel: '待充 ChatGPT 账号邮箱',
    sortOrder: 11,
  },
  {
    skuId: 'claude-pro',
    spuId: 'claude-pro',
    name: 'Claude Pro 官方月度代充',
    subtitle: '适配 Claude Code 与网页端深度工作流，正规链接代付',
    category: 'ai',
    spec: '个人自有账号 · 官方支付链接',
    specLabel: '官方月度 Pro（1 个月）',
    specSortOrder: 1,
    isDefaultSpec: true,
    imageUrl: '',
    priceCents: 18000,
    memberPriceCents: 14800,
    originalPriceCents: 18000,
    purchaseMode: 'guest',
    memberOnly: false,
    deliveryLabel: '15–30 分钟到账',
    tutorialSlug: 'claude-pro-billing-guide',
    content: {
      detailMd:
        '## 服务说明\n' +
        '支持个人自有 Claude 账号通过官方支付链接完成 Pro 订阅，适配 Claude Code 命令行与网页端长文本分析。\n\n' +
        '### 特别提示\n' +
        '- 优先使用官方 Checkout 链接完成代付，尽量避免密码交接。\n' +
        '- 受上游平台风控影响，Claude 相关商品适用独立售后口径，详见条款页。',
      usageSteps: [
        '在 Claude 账号 Billing 页面进入 Pro 订阅并复制官方支付链接。',
        '在结算页备注栏粘贴支付链接并完成下单付款。',
        '15–30 分钟内完成代付，刷新 Claude 账户状态即可使用。',
      ],
      deliveryNote: 'Claude 商品受上游风控策略限制，适用独立售后口径，下单前请阅读条款说明。',
    },
    badges: ['官方渠道', '独立售后口径'],
    features: ['官方 Checkout 链接代付', '适配 Claude Code 与网页端', '零拼车零黑卡'],
    badge: '推荐',
    promoTag: '会员立省 ¥32',
    active: true,
    stockStatus: 'in_stock',
    stockRemaining: 22,
    checkoutMode: 'online',
    fulfillmentKind: 'voucher_topup',
    requiresAccountInput: true,
    accountInputLabel: 'Claude 官方支付链接或账号邮箱',
    sortOrder: 20,
  },
  {
    skuId: 'cursor-pro',
    spuId: 'cursor-pro',
    name: 'Cursor Pro 官方代充',
    subtitle: '独立开发者与 AI 编程高频必备，按官方账单核验',
    category: 'ai',
    spec: '个人自有账号 · 官方订阅续费',
    specLabel: '官方月度 Pro',
    specSortOrder: 1,
    isDefaultSpec: true,
    imageUrl: '',
    priceCents: 14000,
    memberPriceCents: 11800,
    originalPriceCents: 14000,
    purchaseMode: 'guest',
    memberOnly: false,
    deliveryLabel: '10–20 分钟到账',
    tutorialSlug: 'chatgpt-plus-recharge-guide',
    content: {
      detailMd:
        '## 服务说明\n' +
        '为您的 Cursor 个人账号完成当月官方 Pro 订阅续费，客户端实时同步高级模型与 Fast Requests 额度。',
      usageSteps: [
        '登录 Cursor 后台 Billing 页面获取官方支付链接。',
        '下单提交并完成支付后 10–20 分钟内处理。',
        '在 Cursor 客户端刷新账户即可查看 Pro 状态与官方发票。',
      ],
      deliveryNote: '有效商店会员享正常使用下单 7 天内异常退全款、超 7 天按剩余天数比例退款保障。',
    },
    badges: ['官方渠道', '快速到账'],
    features: ['正规官方发票可查', '个人自有账号安全续费', '会员专享立省 ¥22'],
    badge: '快充',
    promoTag: '立省 ¥22',
    active: true,
    stockStatus: 'in_stock',
    stockRemaining: 30,
    checkoutMode: 'online',
    fulfillmentKind: 'voucher_topup',
    requiresAccountInput: true,
    accountInputLabel: 'Cursor 官方支付链接或账号邮箱',
    sortOrder: 30,
  },
  {
    skuId: 'us-apple-gift-10',
    spuId: 'us-apple-gift',
    name: '美区 Apple ID 官方礼品卡',
    subtitle: '免密卡密直发，适合 iOS 客户端自主订阅各类 AI 应用',
    category: 'gift',
    spec: '美区 App Store 专用 · 正版电子兑换码',
    specLabel: '$10 面额（美区）',
    specSortOrder: 1,
    isDefaultSpec: true,
    imageUrl: '',
    priceCents: 8800,
    memberPriceCents: 7500,
    originalPriceCents: 8800,
    purchaseMode: 'guest',
    memberOnly: false,
    deliveryLabel: '自动发码 / 10 分钟内',
    tutorialSlug: 'apple-gift-card-redeem',
    content: {
      detailMd:
        '## 正版美区电子礼品卡\n' +
        '适合拥有美区 Apple ID 的用户自行充值余额，在 iOS 端直接订阅 ChatGPT、Claude 等正版应用。\n\n' +
        '- 全程无需提供 Apple ID 密码，卡密一对一交付。\n' +
        '- 兑换码属一次性虚拟数字权益，发出后不支持无理由退换；如核实卡密本身无效全额补发。',
      usageSteps: [
        '打开美区 App Store，点击右上角个人头像。',
        '选择「Redeem Gift Card or Code」并选择手动输入。',
        '粘贴本单交付的 16 位兑换码，余额立即到账。',
      ],
      deliveryNote: '请确认您的 Apple ID 所属地区为美国（United States）后再兑换。',
    },
    badges: ['免密交付', '正版卡密'],
    features: ['无需账号密码', '即时充入美区余额', '附完整兑换指引'],
    badge: '直发',
    promoTag: '会员价 ¥75',
    active: true,
    stockStatus: 'in_stock',
    stockRemaining: 19,
    checkoutMode: 'online',
    fulfillmentKind: 'instant_code',
    requiresAccountInput: false,
    accountInputLabel: '',
    sortOrder: 40,
  },
  {
    skuId: 'us-apple-gift-25',
    spuId: 'us-apple-gift',
    name: '美区 Apple ID 官方礼品卡',
    subtitle: '足额覆盖单月 ChatGPT / Claude iOS 官方订阅',
    category: 'gift',
    spec: '美区 App Store 专用 · $25 面额',
    specLabel: '$25 面额（美区）',
    specSortOrder: 2,
    isDefaultSpec: false,
    imageUrl: '',
    priceCents: 21500,
    memberPriceCents: 18500,
    originalPriceCents: 21500,
    purchaseMode: 'guest',
    memberOnly: false,
    deliveryLabel: '自动发码 / 10 分钟内',
    tutorialSlug: 'apple-gift-card-redeem',
    content: {
      detailMd:
        '## $25 美区电子礼品卡\n' +
        '单卡即可覆盖主流 AI 应用 $20/月 订阅及税费缓冲，免去反复凑面额的麻烦。',
      usageSteps: [
        '打开美区 App Store，点击右上角个人头像。',
        '选择「Redeem Gift Card or Code」粘贴兑换码。',
        '余额到账后直接在应用内完成正版订阅。',
      ],
      deliveryNote: '仅限美区 Apple ID 兑换使用。',
    },
    badges: ['免密交付', '月度订阅优选'],
    features: ['单卡覆盖 $20 订阅', '正版官方兑换码', '会员立省 ¥30'],
    badge: '优选',
    promoTag: '立省 ¥30',
    active: true,
    stockStatus: 'in_stock',
    stockRemaining: 12,
    checkoutMode: 'online',
    fulfillmentKind: 'instant_code',
    requiresAccountInput: false,
    accountInputLabel: '',
    sortOrder: 41,
  },
  {
    skuId: 'us-apple-gift-50',
    spuId: 'us-apple-gift',
    name: '美区 Apple ID 官方礼品卡',
    subtitle: '大面额美区礼品卡，当前补货中',
    category: 'gift',
    spec: '美区 App Store 专用 · $50 面额',
    specLabel: '$50 面额（美区）',
    specSortOrder: 3,
    isDefaultSpec: false,
    imageUrl: '',
    priceCents: 42500,
    memberPriceCents: 36800,
    originalPriceCents: 42500,
    purchaseMode: 'guest',
    memberOnly: false,
    deliveryLabel: '10–20 分钟发码',
    tutorialSlug: 'apple-gift-card-redeem',
    content: {
      detailMd: '大面额美区官方礼品卡，适合多月连续订阅需求。',
      usageSteps: ['在美区 App Store 头像页兑换卡密即可。'],
      deliveryNote: '当前库存补货中，可先选购 $25 面额。',
    },
    badges: ['免密交付'],
    features: ['大面额省心充'],
    badge: '补货中',
    promoTag: '',
    active: true,
    stockStatus: 'out_of_stock',
    stockRemaining: 0,
    checkoutMode: 'online',
    fulfillmentKind: 'instant_code',
    requiresAccountInput: false,
    accountInputLabel: '',
    sortOrder: 42,
  },
  {
    skuId: 'hk-apple-gift',
    spuId: 'hk-apple-gift',
    name: '港区 Apple 礼品卡',
    subtitle: '港区 App Store 专用电子兑换码，无需提供密码',
    category: 'gift',
    spec: '港区账号使用 · HK$80 面额',
    specLabel: 'HK$80 面额（港区）',
    specSortOrder: 1,
    isDefaultSpec: true,
    imageUrl: '',
    priceCents: 9200,
    memberPriceCents: 7800,
    originalPriceCents: 9200,
    purchaseMode: 'guest',
    memberOnly: false,
    deliveryLabel: '10–20 分钟发码',
    tutorialSlug: 'apple-gift-card-redeem',
    content: {
      detailMd:
        '## 港区 App Store 正版礼品卡\n' +
        '适合香港区 Apple ID 用户购买应用或内购订阅，卡密一对一发送。',
      usageSteps: [
        '在港区 App Store 点击右上角头像，选择「兑换礼品卡或代码」。',
        '粘贴卡密提交，余额即时到账。',
      ],
      deliveryNote: '仅限香港区 Apple ID 使用，请勿在国区或美区账号兑换。',
    },
    badges: ['免密交付', '会员专享价'],
    features: ['无需密码', '港区官方正版', '会员立省 ¥14'],
    badge: '港区',
    promoTag: '会员价 ¥78',
    active: true,
    stockStatus: 'in_stock',
    stockRemaining: 16,
    checkoutMode: 'online',
    fulfillmentKind: 'instant_code',
    requiresAccountInput: false,
    accountInputLabel: '',
    sortOrder: 50,
  },
  {
    skuId: 'cloud-api',
    spuId: 'cloud-api',
    name: '海外云与 API 充值协助',
    subtitle: 'Anthropic / OpenAI / Cloudflare 等官方控制台额度充值协助',
    category: 'cloud',
    spec: '小额试跑友好 · 含限额设置指引',
    specLabel: 'API 充值协助（$10 档）',
    specSortOrder: 1,
    isDefaultSpec: true,
    imageUrl: '',
    priceCents: 12900,
    memberPriceCents: 9900,
    originalPriceCents: 12900,
    purchaseMode: 'member_only',
    memberOnly: true,
    deliveryLabel: '30 分钟内响应',
    tutorialSlug: 'api-spending-limit-guide',
    content: {
      detailMd:
        '## 开发者 API 与云服务充值协助\n' +
        '面向需要自备 Anthropic / OpenAI API Key 或 Cloudflare 付费额度的会员用户，提供正规绑卡与费用上限（Spending Limit）设置协助。',
      usageSteps: [
        '下单时填写需充值的平台名称与期望额度说明。',
        '付款后 30 分钟内由专人对接协助完成官方充值与费用上限配置。',
        '在官方 Console 核对可用余额后确认完成。',
      ],
      deliveryNote: '本服务为商店会员专享通道，协助核对官方账单与消费上限设置。',
    },
    badges: ['会员专享', '一对一协助'],
    features: ['小额试跑友好', '协助配置 Spending Limit', '核对官方账单余额'],
    badge: '会员专享',
    promoTag: '立省 ¥30',
    active: true,
    stockStatus: 'in_stock',
    stockRemaining: 15,
    checkoutMode: 'online',
    fulfillmentKind: 'manual_service',
    requiresAccountInput: true,
    accountInputLabel: '需充值的平台（Anthropic / OpenAI / Cloudflare）与备注',
    sortOrder: 60,
  },
];

export const FALLBACK_TUTORIALS: StoreTutorialDetail[] = [
  {
    slug: 'chatgpt-plus-recharge-guide',
    title: '如何获取 ChatGPT / Cursor 官方支付链接完成免密代充',
    summary: '3 分钟学会在网页端提取官方 Checkout 支付链接，全程无需交出主邮箱密码。',
    relatedSkus: ['chatgpt-plus-1m', 'chatgpt-plus-3m', 'cursor-pro'],
    sortOrder: 1,
    updatedAt: '2026-12-18T10:00:00Z',
    contentMd:
      '## 为什么推荐官方支付链接代付？\n' +
      '使用官方 Checkout 链接时，您的主账号密码与二步验证完全掌握在自己手中，充值完成后官方会自动向您的邮箱发送正规账单。\n\n' +
      '## 操作步骤\n' +
      '1. 使用本人常用网络登录 ChatGPT 或 Cursor 官网，点击 **Upgrade Plan / Billing**。\n' +
      '2. 进入 Stripe 官方结算页后，直接复制浏览器地址栏完整链接（以 `https://checkout.stripe.com/` 开头）。\n' +
      '3. 在本商店下单结算页的「待充账号 / 官方支付链接备注（选填）」栏粘贴该链接并提交订单。\n' +
      '4. 付款完成后，请保持支付链接有效，15–30 分钟内即可核验到账。\n\n' +
      '## 常见注意事项\n' +
      '- 请确保网络环境稳定，避免频繁切换高风险节点。\n' +
      '- 如链接失效，可随时联系客服重新生成一次即可。',
  },
  {
    slug: 'apple-gift-card-redeem',
    title: '美区 / 港区 Apple 礼品卡兑换与 iOS 订阅避坑指南',
    summary: '分步拆解 App Store 兑换礼品卡余额，以及如何用余额自动订阅海外 AI 应用。',
    relatedSkus: ['us-apple-gift-10', 'us-apple-gift-25', 'hk-apple-gift'],
    sortOrder: 2,
    updatedAt: '2026-12-18T10:00:00Z',
    contentMd:
      '## 兑换前确认事项\n' +
      '- 请确认当前登录 App Store 的 Apple ID 地区与所购礼品卡一致（美区卡仅限美区账号，港区卡仅限港区账号）。\n' +
      '- **切勿在 iPhone 系统「设置」顶部的 iCloud 退出登录**，仅在 App Store 应用内切换商店账号即可。\n\n' +
      '## 兑换步骤\n' +
      '1. 打开 App Store，点击右上角个人头像。\n' +
      '2. 点击 **Redeem Gift Card or Code（兑换礼品卡或代码）**。\n' +
      '3. 选择手动输入代码，粘贴订单交付的 16 位卡密并确认。\n' +
      '4. 余额到账后，打开对应 AI 应用选择订阅，系统将优先扣除账户余额。',
  },
  {
    slug: 'claude-pro-billing-guide',
    title: 'Claude Pro 正规订阅与日常使用防风控建议',
    summary: '了解 Claude 账号使用环境要点、官方账单核对方式以及独立售后边界。',
    relatedSkus: ['claude-pro'],
    sortOrder: 3,
    updatedAt: '2026-12-18T10:00:00Z',
    contentMd:
      '## 日常稳定使用建议\n' +
      '- 建议固定使用纯净稳定的网络线路，避免多地 IP 频繁跳跃。\n' +
      '- 个人账号仅限本人使用，不与他人共享登录凭证。\n' +
      '- 优先通过官方支付链接或 iOS 美区礼品卡方式完成订阅。\n\n' +
      '## 售后说明提示\n' +
      '受上游平台风控策略影响，Claude 商品适用独立售后口径；下单前请先阅读《商店会员权益与售后保障说明》。',
  },
  {
    slug: 'api-spending-limit-guide',
    title: '海外 API Console 余额充值与费用上限设置指南',
    summary: '在 Anthropic / OpenAI 控制台配置月度消费上限，防止自动化脚本超额扣费。',
    relatedSkus: ['cloud-api'],
    sortOrder: 4,
    updatedAt: '2026-12-18T10:00:00Z',
    contentMd:
      '## 设置消费上限（Spending Limit）\n' +
      '1. 登录平台开发者控制台（Console）进入 **Billing / Limits**。\n' +
      '2. 设置 **Monthly Spend Limit**（例如首月设为 $10–$20）以及邮件预警阈值。\n' +
      '3. 为不同工作流创建独立 API Key，方便排查调用消耗并随时吊销。',
  },
];
