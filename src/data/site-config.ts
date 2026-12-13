/**
 * 电商策库（ecom-space）站点商业化与联系配置
 * ------------------------------------------------------------
 * 替换收款/联系二维码只需修改下方 `wechatId` 与 `qrImageUrl`：
 * 1. 把真实二维码图片放入 `public/images/wechat-qr.png`
 * 2. 将下方 `qrImageUrl` 改为 `'/images/wechat-qr.png'`（自动适配子路径）
 * 3. 修改 `wechatId` 与 `contactNoteCode` 后运行 `npm run build` 即可生效
 */

import { FEISHU_WIKI_HOME_URL } from './feishu-curated';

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
  scenario: string;
  roleTag: string;
  legacyWay: string;
  legacyCost: string;
  workbenchWay: string;
  workbenchCost: string;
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
  feishuSubscribeUrl: FEISHU_WIKI_HOME_URL,
  earlyBirdPrice: 99,
  yearlyPrice: 199,
  lifetimeOriginalPrice: 299,
  earlyBirdNoteCode: '电商策库早鸟99',
  yearlyNoteCode: '电商策库年度199',
  notice:
    '当前为早鸟人工交付通道：添加作者微信并发送口令后，5 分钟内发放全部 Pro 旗舰 Skill 安装包、带公式测算表原件、飞书资料库 3.0 成员权限与 10 分钟上手向导。',
  deliverySteps: [
    {
      index: '01',
      title: '扫码或复制微信号添加作者',
      desc: '复制下方备注口令发送，标明选择「早鸟永久买断 ¥99」或「年度会员 ¥199」。',
    },
    {
      index: '02',
      title: '5 分钟内收到完整 Pro 交付包',
      desc: '含 job-hunter-ops 私有工程包、6 套带公式 Excel/飞书表格与全部深度实盘文档。',
    },
    {
      index: '03',
      title: '10 分钟跑通并同步后续版本',
      desc: '附上手向导与离线自检命令；早鸟买断一次付费，后续新增 Skill 与表格免费同步。',
    },
  ],
  announcementText:
    '电商策库 v2026.12 · 早鸟永久买断 ¥99（原价 ¥299），含全部实战 Skill、公式表格与飞书常青精华',
} as const;

export const CHANGELOG_ENTRIES: ChangelogEntry[] = [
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
    date: '2026.12.08',
    version: 'v2026.10',
    tag: 'SHEETS',
    title: '补齐 6 套高频测算表的「扣退货实收净利」口径',
    detail:
      '统一单品保本 ROI、高退货隐形损耗、千川日复盘与多 SKU 安全库存的公式注释，并开放 3 套核心底稿免费试领。',
  },
  {
    date: '2026.12.04',
    version: 'v2026.09',
    tag: 'WIKI 3.0',
    title: '完成飞书资料库 3.0 常青精华二次校对',
    detail:
      '剔除已失效的旧版后台截图与过时平台玩法，只保留经过 3 年跨周期验证的底层财务、货品、大促倒排与面试晋升框架。',
  },
];

export const EFFICIENCY_DELTA_ROWS: EfficiencyDeltaRow[] = [
  {
    scenario: '周一早会经营诊断与复盘',
    roleTag: '操盘提效',
    legacyWay: '人工导出 4 张表手工拼接，丢给通用 AI 得到一堆空泛套话',
    legacyCost: '约 2 小时 / 结论难溯源',
    workbenchWay: 'ec-ops-diagnosis 五段流水线 + 六槽位决策卡，数据不足强制标注补数',
    workbenchCost: '15 分钟 / 有据可查',
  },
  {
    scenario: '新品测款前算真实保本线',
    roleTag: '专员保命',
    legacyWay: '只按进价和售价算账面毛利，漏算退货运费险与推广空耗，卖爆反亏',
    legacyCost: '拍脑袋定 ROI / 极易踩坑',
    workbenchWay: '填入单品保本 ROI 与隐形损耗公式表，红绿阈值自动标出真实净利',
    workbenchCost: '3 分钟 / 口径零遗漏',
  },
  {
    scenario: '竞品差评挖卖点与改详情页',
    roleTag: '专员保命',
    legacyWay: '通宵翻几百条评论手抄笔记，给美工提需求反复返工扯皮',
    legacyCost: '约 1.5 小时 / 返工率高',
    workbenchWay: '差评挖掘 Skill + 详情页前三屏分镜，直接输出痛点排序与拍摄清单',
    workbenchCost: '12 分钟 / 美工直出稿',
  },
  {
    scenario: '跳槽季三平台海选与个性化沟通',
    roleTag: '跳槽涨薪',
    legacyWay: '每晚下班手工刷 BOSS/智联/猎聘，逐条看 JD 改招呼，精疲力竭',
    legacyCost: '每晚 2 小时 / 容易漏好岗',
    workbenchWay: 'job-hunter-ops 客观硬筛 + HR 复核草稿队列，本人 10 分钟确认发送',
    workbenchCost: '10 分钟 / 零群发风控',
  },
];

export const ONBOARDING_STEPS = [
  {
    index: '01',
    duration: '第 1–3 分钟',
    title: '选定你眼下最痛的场景',
    desc: '先跑免费的 ec-ops-diagnosis 诊断主力款，或直接下载单品保本 ROI 测算表，不折腾复杂环境。',
  },
  {
    index: '02',
    duration: '第 4–7 分钟',
    title: '丢进本周真实数据跑通首单',
    desc: '导出店铺 CSV、主图截图或准备个人简历，按自带的 Prompt 模板跑出第一份决策卡或岗位草稿。',
  },
  {
    index: '03',
    duration: '第 8–10 分钟',
    title: '沉淀到本机记忆与例行节奏',
    desc: '把高频口径存入 Personal Memory 本机记忆库，周一早会、新品测款与跳槽复盘从此直接复用。',
  },
] as const;

export const FAQ_ITEMS: FaqItem[] = [
  {
    question: '不会写代码，能用 ec-ops-diagnosis 和 job-hunter-ops 这些 AI Skill 吗？',
    answer:
      '可以。ec-ops-diagnosis 提供复制即用的 npx / PowerShell 一行安装命令，也支持不装任何终端工具——直接把 SKILL.md 和子技能文件上传到 Kimi、Claude 网页版或豆包就能跑。job-hunter-ops 内置了 onboarding.mjs --demo 交互式上手向导和离线自检脚本 self-test.mjs，按中文指引一步步确认即可，不需要手写代码。',
  },
  {
    question: '表格模板支持 Excel、WPS 还是飞书多维表格？买了会不会看不懂公式？',
    answer:
      '全套 6 张核心经营表格均兼容 Excel（.xlsx）、WPS 表格，并同步提供飞书多维表格结构说明。每一张表都把核心计算逻辑、退货率折算口径与红黄绿预警阈值拆解在详情页与表格批注里，输入售价、成本与退货率就会自动联动出结果，不需要自己重搭公式。',
  },
  {
    question: 'job-hunter-ops 求职巡检会自动群发导致封号吗？',
    answer:
      '不会。job-hunter-ops 的设计红线就是“克制、可控、绝不替你擅自发消息”：系统先执行采集、客观硬筛（PASS/HOLD/REJECT）与 HR 视角复核，生成个性化招呼草稿队列；默认处于 dry-run 安全模式，只有经过你本人逐条确认，才会触发双核对发送，不群发、不绕平台风控、也不编造任何简历事实。',
  },
  {
    question: '早鸟买断 ¥99 和年度 ¥199 有什么区别？后续新增 Skill 还要再收费吗？',
    answer:
      '两者在当前解锁的 Pro 内容完全一致（均包含 job-hunter-ops 旗舰包、全部 Pro Skill、全套公式表格、深度实盘复盘与飞书 3.0 常青精华）。区别在于付费周期与早鸟特权：年度会员为 ¥199/年，适合按年评估；早鸟永久买断当前限时 ¥99（原价 ¥299），一次付费永久有效，后续武器库新增的电商 Skill、测算模型与复盘文档均免费同步，无二次续费。',
  },
];
