/**
 * 飞书资料库 3.0「常青精华摘录」配置文件
 * ------------------------------------------------------------
 * 维护原则：
 * 1. 旧飞书知识库中存在大量随平台算法迭代而过时的玩法，因此本站**不做整库搬运**，
 *    仅精选底层财务模型、复盘框架、货品体系与团队管理等“常青模块”做克制展示。
 * 2. 维护方式：
 *    - 临时隐藏某条：将 `enabled` 改为 `false` 即可，无需删除代码。
 *    - 替换为具体子文档直链：把 `url` 改为对应的飞书文档链接即可。
 *    - 新增模块：按 `FeishuCuratedItem` 结构追加一条对象。
 */

import type { Scene } from '../lib/site';

export interface FeishuCuratedItem {
  /** 唯一标识 */
  id: string;
  /** 露出开关：false 时前台自动隐藏 */
  enabled: boolean;
  /** 模块标题 */
  title: string;
  /** 归属分类（用于卡片角标与筛选） */
  category: '财务模型' | '复盘框架' | '货品爆款' | '大促排期' | '团队管理';
  /** 关联业务场景 */
  scene: Scene;
  /** 入选理由（说明为什么这部分常青、不过时） */
  reason: string;
  /** 核心摘录要点（2~3 条） */
  highlights: string[];
  /** 飞书原文链接（可替换为具体子文档直链） */
  url: string;
  /** 访问权限标注：public 公开可读 / member 需飞书成员权限 */
  access: 'public' | 'member';
  /** 编者校对备注 */
  reviewNote: string;
}

export const FEISHU_WIKI_HOME_URL =
  'https://my.feishu.cn/wiki/Dr5Mws07OiLf9KkNvsxcuxRbnfd';

export const FEISHU_CURATED_META = {
  sourceTitle: '张发财的电商运营资料库 3.0',
  subtitle: '仅精选不易过时的底层常青模块，已过滤老旧平台玩法',
  policyNote:
    '平台投放规则每季度都在变，但单品账本、复盘口径、货品结构与团队分工是跨周期复用的基本功。以下清单由维护者人工筛选自原飞书资料库 3.0，可通过修改 src/data/feishu-curated.ts 随时勾选增删。',
};

export const feishuCuratedItems: FeishuCuratedItem[] = [
  {
    id: 'feishu-finance-foundation',
    enabled: true,
    title: '电商财务底层模型与保本测算口径',
    category: '财务模型',
    scene: '利润财务',
    reason:
      '退货率、平台扣点、运费险与税负的勾稽关系跨平台通用，不随单次流量规则调整失效。',
    highlights: [
      '明确区分「账面毛利」与「扣退货实收净利」两套核算口径',
      '沉淀保本 ROI、盈亏平衡转化率与现金流回款周期公式',
      '附常见隐性损耗清单：仅退款、破损换新、达人样品与包材折损',
    ],
    url: FEISHU_WIKI_HOME_URL,
    access: 'public',
    reviewNote: '常青底层 · 建议搭配本站《单品保本 ROI & 净利测算表》使用',
  },
  {
    id: 'feishu-review-framework',
    enabled: true,
    title: '运营常用日 / 周 / 月复盘标准框架',
    category: '复盘框架',
    scene: '投流转化',
    reason:
      '复盘看的是“拆解归因”而非具体后台按钮位置，结构化复盘模板适合长期作为团队例会底稿。',
    highlights: [
      '流量—点击—转化—客单—复购五层漏斗拆解表结构',
      '明确日复盘看异常止损、周复盘看素材/货品迭代、月复盘看利润结构',
      '提供“现象 → 假设 → 数据验证 → 次日动作”四段式汇报口径',
    ],
    url: FEISHU_WIKI_HOME_URL,
    access: 'public',
    reviewNote: '常青底层 · 已剔除旧版后台界面截图，保留方法框架',
  },
  {
    id: 'feishu-merchandising-system',
    enabled: true,
    title: '货品矩阵规划与爆款生命周期管理',
    category: '货品爆款',
    scene: '选品测款',
    reason:
      '引流款、利润款、形象款与清仓款的梯队配比，以及上新测款淘汰纪律，是所有类目共通的经营骨架。',
    highlights: [
      '4 类角色货品占比参考与价格带卡位方法',
      '测款 7 天 / 14 天赛马淘汰阈值设定逻辑',
      '老爆款衰退预警信号与承接款提前接力节奏',
    ],
    url: FEISHU_WIKI_HOME_URL,
    access: 'public',
    reviewNote: '常青底层 · 适合季度盘货与上新前对齐',
  },
  {
    id: 'feishu-promo-rhythm',
    enabled: true,
    title: '618 / 双11 大促倒排 SOP 与坑产节奏',
    category: '大促排期',
    scene: '库存补货',
    reason:
      '尽管平台满减门槛每年微调，但“蓄水—预热—爆发—返场”的供应链备货与跨部门倒排节点高度稳定。',
    highlights: [
      'T-45 天备货锁仓到 T+7 天售后承接的倒排里程碑',
      '赠品机制、客服话术与仓库峰值发货能力压力测试清单',
      '大促后库存消化与老客二次触达收尾动作',
    ],
    url: FEISHU_WIKI_HOME_URL,
    access: 'member',
    reviewNote: '常青底层 · 平台具体玩法请以当季官方规则为准',
  },
  {
    id: 'feishu-team-hiring',
    enabled: true,
    title: '电商团队岗位 JD、绩效考核与晋升标准',
    category: '团队管理',
    scene: '私域复购',
    reason:
      '运营、投手、美工、客服与主播的权责边界与提成设计思路长期有效，便于中小团队避免“大锅饭”。',
    highlights: [
      '投手按净利/消耗阶梯提成 vs 运营按店铺净利润分红方案对比',
      '面试实操题库：现场算保本 ROI、拆解竞品详情页逻辑',
      '新人 30 / 60 / 90 天上手检查清单',
    ],
    url: FEISHU_WIKI_HOME_URL,
    access: 'member',
    reviewNote: '常青底层 · 适合 5~50 人电商团队搭建制度参考',
  },
];

export function getEnabledFeishuItems(): FeishuCuratedItem[] {
  return feishuCuratedItems.filter((item) => item.enabled);
}
