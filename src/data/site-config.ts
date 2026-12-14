/**
 * 电商策库（ecom-space）站点商业化、卡密解锁与配套服务集中配置
 * ------------------------------------------------------------
 * 1. 替换收款/联系二维码：放入 `public/images/wechat-qr.png` 并将 `qrImageUrl` 改为 `'/images/wechat-qr.png'`
 * 2. 启用自助发卡平台：将 `cardShopUrl` 填写为你的发卡平台购买链接（留空则仅展示微信扫码通道）
 * 3. 接入线上权益验证：部署私有验证服务后，将 `unlockApiUrl` 改为服务地址（不含末尾斜杠）。
 *    留空时页面运行在体验通道，支持公开演示码 `DEMO-ECOM-2026`。
 */

import { FEISHU_WIKI_HOME_URL } from './feishu-curated';
import type { RoleKey } from './roles';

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
  feishuSubscribeUrl: FEISHU_WIKI_HOME_URL,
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
  notice:
    '工具与资料会员支持扫码/微信购卡或通过自助发卡平台获取卡密；凭卡密在 /unlock/ 验证权益并下载完整资料包，早鸟买断一次付费锁定五大岗位后续更新。商店 Pro 会员为独立商品，仅包含海外账号代充与礼品卡商店权益，不含电商工具与知识资料卡密。',
  deliverySteps: [
    {
      index: '01',
      title: '扫码或自助渠道获取专属卡密',
      desc: '选择「早鸟永久买断 ¥99」或「年度会员 ¥199」，备注口令添加作者或通过已配置的发卡通道获取卡密。',
    },
    {
      index: '02',
      title: '输入卡密，验证权益',
      desc: '在 /unlock/ 输入卡密，验证有效期与可用次数后查看完整下载清单。',
    },
    {
      index: '03',
      title: '下载完整资料包并同步后续更新',
      desc: '下载 job-hunter-ops 工程包与实盘原件；主播、美工、财务、客服四岗后续工具开放后自动出现在清单中。',
    },
  ],
  announcementText:
    '电商策库 v2026.12 · 早鸟永久买断 ¥99（原价 ¥299）锁定五大岗位后续更新 · ¥29 商店 Pro 会员独立可选',
} as const;

/**
 * 促销紧迫感统一配置（顶栏 / 定价卡 / 扫码弹窗共用）
 * ------------------------------------------------------------
 * 老板只需改这一处：截止时间、席位进度、阶梯价与弹窗锁价时长会自动同步全站。
 * 注意：`earlyBirdDeadline` 为含时区的 ISO 时间，过期后页面自动切换为
 * 「早鸟通道即将关闭」的优雅回退文案，不会出现负数或 00:00:00 假倒计时。
 */
export const URGENCY_CONFIG = {
  /** 本期早鸟调价截止时间（北京时间）。建议维护为「当前日期 + 3 天」左右的真实档期。 */
  earlyBirdDeadline: '2026-12-17T23:59:59+08:00',
  /** 第 1 批早鸟席位总数 */
  seatsTotal: 200,
  /** 第 1 批已被锁定（已售）的席位数量 */
  seatsClaimed: 173,
  /** 第 2 批早鸟价（满席后自动涨至此价） */
  secondBatchPrice: 149,
  /** 扫码购买弹窗的锁价分钟数：每次打开重置，关闭后失效 */
  lockMinutes: 15,
  /** 倒计时结束后的优雅回退文案 */
  countdownFallback: '早鸟通道即将关闭',
} as const;

/** 由价格与席位自动推导的算账数字，避免多处手改导致口径不一致 */
export const PROMO_MATH = {
  seatsRemaining: Math.max(URGENCY_CONFIG.seatsTotal - URGENCY_CONFIG.seatsClaimed, 0),
  seatsPercent: Math.min(
    Math.round((URGENCY_CONFIG.seatsClaimed / URGENCY_CONFIG.seatsTotal) * 100),
    100
  ),
  earlyBirdSavings: SITE_CONFIG.lifetimeOriginalPrice - SITE_CONFIG.earlyBirdPrice,
  yearlySavings: SITE_CONFIG.yearlyPrice - SITE_CONFIG.earlyBirdPrice,
  /** 99 / 299 → 3.3 折 */
  discountLabel: ((SITE_CONFIG.earlyBirdPrice / SITE_CONFIG.lifetimeOriginalPrice) * 10).toFixed(1),
} as const;

/** 早鸟卡 4 重催单文案（价格、折扣与席位全部来自上面的配置） */
export const EARLY_BIRD_PROMO = {
  anchor: `立省 ¥${PROMO_MATH.earlyBirdSavings} · ${PROMO_MATH.discountLabel} 折 · 比年卡还省 ¥${PROMO_MATH.yearlySavings}`,
  cardCountdownPrefix: `本期早鸟价倒计时`,
  cardCountdownSuffix: `截止自动调价`,
  seatsLabel: `第 1 批早鸟席位：已锁 ${URGENCY_CONFIG.seatsClaimed} / ${URGENCY_CONFIG.seatsTotal} 席`,
  seatsRemainingLabel: `仅剩 ${PROMO_MATH.seatsRemaining} 席`,
  ctaLabel: `立即锁定 ¥${SITE_CONFIG.earlyBirdPrice} 早鸟价（立省 ¥${PROMO_MATH.earlyBirdSavings}）`,
  ctaNote: `一次买断永久有效 · 满 ${URGENCY_CONFIG.seatsTotal} 席自动涨至 ¥${URGENCY_CONFIG.secondBatchPrice} · 后续 4 岗上线自动同步不加价`,
  annualAnchor: `常规按年订阅 · 当前早鸟买断更划算（立省 ¥${PROMO_MATH.yearlySavings}）`,
} as const;

/** 早鸟阶梯涨价轴：第 1 批 → 第 2 批 → 正式版 */
export const PROMO_TIERS = [
  { key: 'batch-1', label: '第 1 批', price: SITE_CONFIG.earlyBirdPrice, current: true },
  { key: 'batch-2', label: '第 2 批', price: URGENCY_CONFIG.secondBatchPrice, current: false },
  { key: 'official', label: '正式版', price: SITE_CONFIG.lifetimeOriginalPrice, current: false },
] as const;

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
      title: '电商运营实盘带公式 Excel / 飞书原件合集（持续更新）',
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
 * 商店 Pro 会员：代充与礼品卡商店的独立商品，
 * 与「工具与资料会员（年度 ¥199 / 早鸟买断 ¥99）」互不包含。
 */
export const STORE_PRO_MEMBERSHIP = {
  index: 'PRODUCT 01',
  kicker: 'STORE PRO · 代充与礼品卡商店会员',
  name: '商店 Pro 会员',
  priceLabel: `¥${SITE_CONFIG.storeProPrice} / ${SITE_CONFIG.storeProPeriod} · 商店权益`,
  /** 价格旁的回本锚点（拼多多式算账，但不使用廉价红黄） */
  anchor: '首笔代充即回本 · 延保名额开放中',
  /** 极简 2 行权益对照：非会员 vs 商店 Pro */
  comparison: [
    { label: '非会员', value: '标准汇率 · 基础核验', isPro: false },
    {
      label: `商店 Pro ¥${SITE_CONFIG.storeProPrice}`,
      value: '会员折扣汇率 · 延长质保异常优先补单',
      isPro: true,
    },
  ],
  tagline:
    '适合长期自行订阅海外 AI 工具的用户：开通代充与采购权限，享会员折扣，并在官方基础核验之外获得延长质保。',
  benefits: [
    '开通本站代充与采购权限：海外 AI 官方账号代充值、美区/港区礼品卡直购与代付通道',
    '会员专属折扣：享会员专属汇率折率或代充服务费减免',
    '延长质保保障：在官方基础核验之外享受延长质保期；若延保期内因渠道或支付原因发生异常掉订阅、兑换失败，提供优先免费补单或按剩余周期比例赔付',
    '免责边界：质保覆盖正规渠道支付异常，不包含多人共享拼车、高频更换高风险 IP 触发官方风控或违规内容导致的封号',
  ],
  boundary: '仅限海外账号代充与礼品卡商店权益，不包含电商工具与知识资料卡密。',
  inquiryCode: SITE_CONFIG.storeProNoteCode,
  ctaLabel: `立即开通 ¥${SITE_CONFIG.storeProPrice} 商店 Pro（首单即回本）`,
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
      '独立上线电商运营、主播/场控、美工/视觉、电商财务、客服/售后 5 个工作台路由；按「已上线 / 开发中」如实标注交付状态；上线 /unlock/ 卡密下载页与 /services/ 配套服务专区。',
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
    date: '2026.12.04',
    version: 'v2026.09',
    tag: 'WIKI 3.0',
    title: '完成飞书资料库 3.0 免费开源常青精华二次校对',
    detail:
      '剔除已失效的旧版后台截图与过时平台玩法，保留经过 3 年跨周期验证的底层财务、货品、大促倒排与团队分工框架。',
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
    desc: '先跑免费开源的 ec-ops-diagnosis 与飞书资料库常青精华，确认是否契合你的日常工作流。',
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
      '两者解锁的工具与资料权益完全一致；区别在于年度会员为 ¥199/年，而早鸟永久买断当前限时 ¥99（原价 ¥299），一次付费永久有效并锁定后续运营及主播/美工/财务/客服四岗新增工具同步。如运行 AI Skill 时遇到海外官方账号订阅或支付障碍，可查看站内 /services/ 配套服务专区。',
  },
  {
    question: '买断或年度会员包含 ¥29 商店 Pro 会员吗？',
    answer:
      '不包含，两者为独立产品线。年度 ¥199 与早鸟买断 ¥99 只解锁电商知识与工具资料包（卡密在 /unlock/ 下载）；¥29 商店 Pro 会员只包含海外 AI 官方账号代充值、美区/港区礼品卡直购与代付、会员折扣及延长质保，不包含任何电商工具与知识资料卡密。',
  },
];
