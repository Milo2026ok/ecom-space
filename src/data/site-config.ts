/**
 * 电商策库（ecom-space）站点商业化、卡密解锁与配套服务集中配置
 * ------------------------------------------------------------
 * 1. 替换收款/联系二维码：放入 `public/images/wechat-qr.png` 并将 `qrImageUrl` 改为 `'/images/wechat-qr.png'`
 * 2. 启用自助发卡平台：将 `cardShopUrl` 填写为你的发卡平台购买链接（留空则仅展示微信扫码通道）
 * 3. 切换真实卡密验签后端：部署 `workers/redeem-api/` 后，将 `redeemApiUrl` 改为你的 Worker 域名
 *    （例如 'https://ecom-redeem-api.your-subdomain.workers.dev'，不含末尾斜杠）。
 *    `redeemApiUrl` 留空时，前端自动运行在透明标注的「前端交互演示模式」，支持公开演示码 `DEMO-ECOM-2026`。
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
  roleStatus: '已上线' | '六公理打磨中';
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
   * Cloudflare Workers 卡密验签与签名下载后端地址（不含末尾斜杠）。
   * 例如：'https://ecom-redeem-api.your-account.workers.dev'
   * 留空时自动切换为「前端交互演示模式」，公开演示码：DEMO-ECOM-2026。
   */
  redeemApiUrl: '',
  demoRedeemCode: 'DEMO-ECOM-2026',
  feishuSubscribeUrl: FEISHU_WIKI_HOME_URL,
  freePrice: 0,
  earlyBirdPrice: 99,
  yearlyPrice: 199,
  lifetimeOriginalPrice: 299,
  earlyBirdNoteCode: '电商策库早鸟99',
  yearlyNoteCode: '电商策库年度199',
  notice:
    '支持扫码/微信购卡或对接自助发卡平台获取卡密；凭卡密在 /unlock/ 页校验即可下载受控 Pro 交付包。早鸟买断一次付费，锁定运营及后续其余 4 岗通过六公理门禁后的全部新增真货同步。',
  deliverySteps: [
    {
      index: '01',
      title: '扫码或自助渠道获取专属卡密',
      desc: '选择「早鸟永久买断 ¥99」或「年度会员 ¥199」，备注口令添加作者或通过已配置的发卡通道获取卡密。',
    },
    {
      index: '02',
      title: '在 /unlock/ 或右侧 Tab 校验卡密',
      desc: '输入卡密后由 Cloudflare Workers 核验有效期与额度，即时签发带时效签名的受控下载通道。',
    },
    {
      index: '03',
      title: '下载真货工程包并同步五岗后续迭代',
      desc: '下载 job-hunter-ops 工程包与实盘原件；主播、美工、财务、客服四岗真货通过六公理后免费同步。',
    },
  ],
  announcementText:
    '电商策库 v2026.12 · 五岗平权架构与六公理门禁上线 · 早鸟永久买断 ¥99（原价 ¥299）锁定全 5 岗真货同步',
} as const;

/**
 * 演示模式下的展示清单（仅作前端交互与结构演示，绝不包含任何真实私有文件或密钥）
 */
export const DEMO_UNLOCK_MANIFEST: {
  planLabel: string;
  expiresLabel: string;
  downloads: DemoDownloadItem[];
} = {
  planLabel: '早鸟永久买断 · 全 5 岗真货同步（演示态）',
  expiresLabel: '永久有效 · 演示模式仅展示结构',
  downloads: [
    {
      id: 'job-hunter-ops-pkg',
      title: 'job-hunter-ops · 三平台求职巡检旗舰工程包',
      version: 'v1.0.0',
      roleLabel: '全 5 岗通用',
      filename: 'job-hunter-ops-v1.0.0.zip',
      sizeLabel: 'R2 私有受控包',
      note: '含 11 确定性脚本、8 份 SOP、onboarding.mjs --demo 与离线自检 self-test.mjs',
    },
    {
      id: 'ops-real-workbooks',
      title: '电商运营实盘带公式 Excel / 飞书原件合集（持续替换交付）',
      version: 'v2026.12',
      roleLabel: '01 电商运营',
      filename: 'ecom-ops-real-sheets-bundle.zip',
      sizeLabel: 'R2 私有受控包',
      note: '随口径示范逐套替换为经脱敏实盘校验原件，同卡密持续获取最新包',
    },
    {
      id: 'five-roles-early-sync',
      title: '主播 / 美工 / 财务 / 客服 四岗真货早鸟同步通道',
      version: '六公理准入制',
      roleLabel: '02–05 四岗锁定',
      filename: 'five-roles-roadmap-manifest.txt',
      sizeLabel: '按发版同步',
      note: '其余四岗每项新工具通过六公理真货门禁后，直接出现在本卡密下载列表中',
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
    priceDisplay: '官方原价按实时汇率折算 + 透明服务费（见备注口令询价）',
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
    tagline: '面向需要自备 API Key（Anthropic / OpenAI）或部署 Cloudflare R2 私有仓的进阶用户。',
    scope: [
      '协助梳理官方 API 绑卡、额度充值流程与费用上限（Spending Limit）设置',
      '提供 Personal Memory 可选 DeepSeek / 本地模型配置边界咨询',
      '提供 workers/redeem-api 自部署前的 Cloudflare 免费额度配置核对',
    ],
    deliveryMethod: '一对一流程指引 + 正规渠道充值协助',
    turnaround: '当日预约 · 30 分钟内响应',
    priceDisplay: '按实际额度透明核算（小额试跑友好）',
    inquiryCode: '配套服务-API与云服务',
    ctaLabel: '预约充值与配置协助',
  },
];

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
    title: '升级五岗平权分仓架构、六公理门禁与卡密下载闭环',
    detail:
      '独立上线电商运营、主播/场控、美工/视觉、电商财务、客服/售后 5 个平等工作台路由；明确标注真货已上线与口径示范边界；上线 /unlock/ 卡密验签页、Cloudflare Workers 后端模板与 /services/ 合规配套专区。',
  },
  {
    date: '2026.12.13',
    version: 'v2026.12',
    tag: 'FLAGSHIP',
    title: '上架 job-hunter-ops v1.0 与 ec-ops-diagnosis v1.8.0',
    detail:
      '新增三平台求职巡检 7 步安全门禁流水线（Pro 旗舰），同步升级电商运营诊断至 v1.8.0 症状分诊、诊断存档与「张发财」六槽位决策卡。',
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
    scenario: '全链路诊断、周一早会复盘与跳槽海选',
    legacyWay: '手工拼 4 张表丢给通用 AI 得到空泛套话；下班手动刷三平台招聘耗时且易踩坑',
    legacyCost: '复盘 2 小时 + 刷岗 2 小时',
    workbenchWay: 'ec-ops-diagnosis 五段流水线出六槽位决策卡 + job-hunter-ops 客观硬筛与草稿队列',
    workbenchCost: '15 分钟决策卡 / 10 分钟确认',
  },
  {
    roleKey: 'anchor',
    roleName: '主播 / 场控',
    roleStatus: '六公理打磨中',
    scenario: '下播流速掉点归因与高转化话术复用',
    legacyWay: '下播凭体感复盘“今天流量不行”，换人代播转化腰斩，口播违禁词出事后才发现',
    legacyCost: '复盘难落点 / 新人接不住',
    workbenchWay: '目标架构：逐字稿 × 分钟级流速对齐掉点 + 5 段过品节拍卡 + 开播前违禁词自检',
    workbenchCost: '六公理校验中 · 早鸟锁定',
  },
  {
    roleKey: 'design',
    roleName: '美工 / 视觉',
    roleStatus: '六公理打磨中',
    scenario: '主图 CTR 诊断与详情页前三屏审稿',
    legacyWay: '运营口头提“做高级点”，改 5 稿仍不知道点击为什么低，大促切图易漏核心卖点',
    legacyCost: '返工 3–5 轮 / 权责扯皮',
    workbenchWay: '现可用 ec-ops-diagnosis 前两段协同；专岗主图同屏审计与前三屏分镜表打磨中',
    workbenchCost: '六公理校验中 · 早鸟锁定',
  },
  {
    roleKey: 'finance',
    roleName: '电商财务',
    roleStatus: '六公理打磨中',
    scenario: '多平台账单对账与 SKU 扣退货真实净利',
    legacyWay: '抖店/淘天/拼多多账单手工 VLOOKUP，漏算仅退款与运费险，月底和运营吵口径',
    legacyCost: '月初对账 2 天 / 口径打架',
    workbenchWay: '现可读保本与隐形损耗口径示范；多平台离线对账与试算平衡真货原件打磨中',
    workbenchCost: '六公理校验中 · 早鸟锁定',
  },
  {
    roleKey: 'cs',
    roleName: '客服 / 售后',
    roleStatus: '六公理打磨中',
    scenario: '未下单询单归因与售后退货反哺选品',
    legacyWay: '几百段聊天记录和差评沉底，只考核响应时长，高频品控和详情页缺口反复扣血',
    legacyCost: '一线情报沉没 / 退货反复',
    workbenchWay: '目标架构：脱敏聊天记录卡点归因 + 退货差评自动聚类周报，反哺运营与供应链',
    workbenchCost: '六公理校验中 · 早鸟锁定',
  },
];

export const ONBOARDING_STEPS = [
  {
    index: '01',
    duration: '第 1–3 分钟',
    title: '进入对应岗位工作台核验真货',
    desc: '先跑免费开源的 ec-ops-diagnosis 与飞书 3.0 常青精华，看清真货与口径示范边界再做决定。',
  },
  {
    index: '02',
    duration: '第 4–7 分钟',
    title: '扫码或卡密在 /unlock/ 解锁交付包',
    desc: '获取卡密后直接前往 /unlock/ 验签下载受控工程包；也可先用公开演示码 DEMO-ECOM-2026 体验闭环。',
  },
  {
    index: '03',
    duration: '第 8–10 分钟',
    title: '沉淀到本机记忆并同步五岗演进',
    desc: '把高频口径存入 Personal Memory 本机记忆库，并持续接收后续其余 4 岗通过六公理门禁的新真货。',
  },
] as const;

export const FAQ_ITEMS: FaqItem[] = [
  {
    question: '为什么主播、美工、财务、客服四个岗位标着「六公理打磨中」，部分表格标着「口径示范」？',
    answer:
      '这是电商策库的「真货与沉默公理」红线：任何工具必须满足「可获取 → 可观察 → 可分解 → 可描述 → 可复用 → 复用结果可评价」六条门禁才允许标为真货已上线。当前 3 个真实工程项目已交付可用，此前 MVP 阶段整理的表格与文章我们主动标注为「口径示范 · 待替换实盘原件」，绝不拿空壳或演示文件冒充已交付 Pro 真货。',
  },
  {
    question: '卡密解锁和下载是怎么运作的？没有配置后端前能体验吗？',
    answer:
      '全站已打通「扫码/购卡 → /unlock/ 卡密验签 → 签名下载」闭环。仓库自带可直接免费部署的 Cloudflare Workers + KV + R2 后端模板（workers/redeem-api/）；当站点未填入 redeemApiUrl 时，/unlock/ 页会明确提示处于「前端交互演示模式」，你可以输入公开演示码 DEMO-ECOM-2026 完整体验解锁与清除流程。',
  },
  {
    question: '不会写代码，能用 ec-ops-diagnosis 和 job-hunter-ops 这些 AI Skill 吗？',
    answer:
      '可以。ec-ops-diagnosis 提供复制即用的 npx 一行安装命令，也支持直接把 SKILL.md 上传到 Kimi、Claude 网页版或豆包运行；job-hunter-ops 内置 onboarding.mjs --demo 交互向导与自检脚本 self-test.mjs，默认 dry-run 安全模式，不需要手写代码。',
  },
  {
    question: '早鸟买断 ¥99 和年度 ¥199 有什么区别？海外 AI 账号订阅问题怎么解决？',
    answer:
      '两者在当前解锁的 Pro 真货权益完全一致；区别在于年度会员为 ¥199/年，而早鸟永久买断当前限时 ¥99（原价 ¥299），一次付费永久有效并锁定后续运营及主播/美工/财务/客服四岗通过六公理后的全部新增真货同步。如运行 AI Skill 时遇到海外官方账号订阅或支付障碍，可查看站内 /services/ 合规配套服务专区。',
  },
];
