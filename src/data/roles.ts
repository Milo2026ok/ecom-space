/**
 * 电商策库（ecom-space）五大岗位工作台配置
 * ------------------------------------------------------------
 * 组织原则：
 * 1. 按岗位分设：电商运营 / 主播·场控 / 美工·视觉 / 电商财务 / 客服·售后为五个独立工作台，
 *    每个岗位按自己的真实后台、核心指标与日常动作组织工具。
 * 2. 交付标准：任何工具在标为「已上线」前，必须按 6 项交付标准完成真实数据验收；
 *    未通过验收的工具只标注「开发中 · 早鸟锁定」，不提前计入已交付。
 */

export const ROLE_KEYS = ['ops', 'anchor', 'design', 'finance', 'cs'] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export interface DeliveryStandard {
  code: '01' | '02' | '03' | '04' | '05' | '06';
  name: string;
  en: string;
  detail: string;
}

export interface RoleAxiomGate {
  code: '01' | '02' | '03' | '04' | '05' | '06';
  name: string;
  en: string;
  criteria: string;
}

export interface RoleRoadmapItem {
  title: string;
  category: string;
  targetOutput: string;
  stage: string;
}

export interface RoleWorkbench {
  key: RoleKey;
  index: string;
  name: string;
  shortName: string;
  enLabel: string;
  status: 'live' | 'polishing';
  statusLabel: string;
  progressSummary: string;
  headline: string;
  summary: string;
  kpiFocus: string[];
  painPoints: string[];
  axioms: RoleAxiomGate[];
  feishuIds: string[];
  roadmap: RoleRoadmapItem[];
}

/** 每项工具统一执行的 6 项交付标准 */
export const DELIVERY_STANDARDS: DeliveryStandard[] = [
  {
    code: '01',
    name: '真实后台数据',
    en: 'REAL DATA',
    detail: '输入来自生意参谋、抖店罗盘、千川、聚水潭等真实后台导出的报表、截图或账单，不用编造样例。',
  },
  {
    code: '02',
    name: '关键指标对齐',
    en: 'METRIC ALIGNMENT',
    detail: '先把坑产、UV 价值、净 ROI、GPM、询单转化率等口径对齐，数据缺口如实标出。',
  },
  {
    code: '03',
    name: '问题结构拆解',
    en: 'STRUCTURE',
    detail: '把“感觉不对”拆成具体环节与归因漏斗，定位到哪张图、哪条计划、哪句话术。',
  },
  {
    code: '04',
    name: '标准模板/指令',
    en: 'TEMPLATE',
    detail: '输出可直接套用的表格字段、公式、话术模板或 AI 指令，跨人协作不产生歧义。',
  },
  {
    code: '05',
    name: '10 分钟套用',
    en: '10-MINUTE APPLY',
    detail: '一线岗位拿到就能在自己的店铺数据上跑通，不需要先学一套新系统。',
  },
  {
    code: '06',
    name: '客观数据验收',
    en: 'VERIFICATION',
    detail: '用改前改后的真实指标对比验收效果，指标不改善就继续改，不靠自我评价。',
  },
];

export const ROLES: RoleWorkbench[] = [
  {
    key: 'ops',
    index: '01',
    name: '电商运营',
    shortName: '运营',
    enLabel: 'E-COMMERCE OPS',
    status: 'live',
    statusLabel: '已上线',
    progressSummary: '3 项工具已上线 · 6 套实盘原件开发中',
    headline: '从全链路诊断到求职巡检，把一线操盘手的复盘纪律装进本机',
    summary:
      '覆盖主力款五段全链路诊断（ec-ops-diagnosis）、三平台求职巡检（job-hunter-ops）与本机记忆库（Personal Memory）。日常围绕生意参谋、抖店罗盘、巨量千川、万相台无界与小红书聚光的真实后台数据，核对坑产、UV 价值、自然搜索占比、千川空耗计划、转化成本（CPA）、扣退货实收净投产（净 ROI）、动销率与滞销库龄、推广费比，输出可执行的复盘动作。',
    kpiFocus: [
      '坑产与 UV 价值',
      '自然搜索占比',
      '千川空耗计划与转化成本（CPA）',
      '扣退货实收净投产（净 ROI）',
      '动销率与滞销库龄',
      '推广费比',
    ],
    painPoints: [
      '周一早会前要从生意参谋、抖店罗盘、巨量千川分别导出流量、客群与 SKU 报表，手工拼表两小时，丢给通用 AI 只换来一堆无法溯源的套话。',
      '测款与投流只看账面 GMV 和 ROI，漏算退货、运费险与千川空耗计划，卖爆之后月底才发现扣退货实收净投产为负。',
      '在职看机会时白天盯店、晚上手刷 BOSS/智联/猎聘，低效重复还怕触发平台风控。',
    ],
    axioms: [
      {
        code: '01',
        name: '真实后台数据',
        en: 'REAL DATA',
        criteria: '直接吃生意参谋、抖店罗盘、巨量千川导出的流量/客群/SKU 三联表、主图与详情页截图及个人简历，不碰登录墙爬虫。',
      },
      {
        code: '02',
        name: '关键指标对齐',
        en: 'METRIC ALIGNMENT',
        criteria: '先把坑产、UV 价值、自然搜索占比、转化成本（CPA）与扣退货实收净投产（净 ROI）的口径写清，缺数据时强制标注「需要补数」。',
      },
      {
        code: '03',
        name: '问题结构拆解',
        en: 'STRUCTURE',
        criteria: '严格按「主图 → 详情页 → 人群 → 数据 → 运营策略」五段逐层归因，定位到具体计划、素材与 SKU。',
      },
      {
        code: '04',
        name: '标准模板/指令',
        en: 'TEMPLATE',
        criteria: '输出统一「六槽位决策卡」（建议 / 不建议 / 暂缓 / 需要补数）与带来源标签 `[数据]`/`[推断]`。',
      },
      {
        code: '05',
        name: '10 分钟套用',
        en: '10-MINUTE APPLY',
        criteria: '以 `SKILL.md` + 子技能 + `AGENT.md` 封装，配合 Personal Memory 本机 MCP 跨会话复用店铺口径。',
      },
      {
        code: '06',
        name: '客观数据验收',
        en: 'VERIFICATION',
        criteria: '诊断快照自动落盘至 `data/诊断存档/`，整改后复诊只看 delta，收敛即停、最多 3 轮验证实效。',
      },
    ],
    feishuIds: [
      'feishu-review-framework',
      'feishu-merchandising-system',
      'feishu-promo-rhythm',
      'feishu-finance-foundation',
    ],
    roadmap: [
      {
        title: '6 套运营测算表实盘带公式 Excel / 飞书原件替换',
        category: '实盘原件升级',
        targetOutput: '将现有框架参考逐一替换为经真店脱敏校验、可直接套用的 .xlsx 原件，通过 /unlock/ 分发',
        stage: '实盘原件替换中',
      },
      {
        title: '大促前中后三阶段异常巡检 Skill',
        category: 'PRO SKILL',
        targetOutput: '按坑产达成率、实时退货飙升与库存售罄预警输出 15 分钟应急指令卡',
        stage: '开发中',
      },
    ],
  },
  {
    key: 'anchor',
    index: '02',
    name: '主播 / 场控',
    shortName: '主播/场控',
    enLabel: 'LIVE HOST & CONTROL',
    status: 'polishing',
    statusLabel: '开发中 · 早鸟锁定',
    progressSummary: '全岗通用 2 项已上线 · 主播/场控专岗开发中',
    headline: '让下播复盘不再凭感觉，用抖店罗盘分钟级曲线对齐话术与过品节拍',
    summary:
      '主播与场控的日常判断集中在场观、在线峰值、瞬时流失率、人均停留时长、评论/加粉互动率、小黄车弹窗曝光点击率（CTR）与千次观看成交额（GPM）。当前可直接使用全岗通用的求职巡检与本机记忆库；主播/场控专岗工具正基于抖店罗盘分钟级曲线与巨量百应场控记录开发中，重点处理极速流承接与极限词/违规断流。',
    kpiFocus: [
      '场观与在线峰值',
      '瞬时流失率与人均停留时长',
      '小黄车弹窗曝光点击率（CTR）',
      '千次观看成交额（GPM）',
      '过品节拍与极速流承接',
      '极限词与违规断流',
    ],
    painPoints: [
      '下播只记得“今天流量不行”，打开抖店罗盘分钟级曲线也说不清是第几分钟哪段话术让瞬时流失率抬头。',
      '福利引流款 → 憋单转款 → 利润款拉均价的过品节拍全在老主播脑子里，换班或新人代播时 GPM 直接腰斩。',
      '极限词与违规话术更新频繁，口播踩线导致断流或限流，往往下一场开播才发现。',
    ],
    axioms: [
      {
        code: '01',
        name: '真实后台数据',
        en: 'REAL DATA',
        criteria: '采集抖店罗盘分钟级趋势表、巨量百应场控记录与直播录屏逐字稿，零外挂接入。',
      },
      {
        code: '02',
        name: '关键指标对齐',
        en: 'METRIC ALIGNMENT',
        criteria: '把场观、在线峰值、瞬时流失率、人均停留时长、小黄车弹窗 CTR 与 GPM 对齐到同一分钟时间轴，显性标出掉点片段。',
      },
      {
        code: '03',
        name: '问题结构拆解',
        en: 'STRUCTURE',
        criteria: '把单品讲解拆为「3 秒留人钩子 → 痛点放大 → 价值锚定 → 限时逼单 → 评论答疑」5 段原子节拍。',
      },
      {
        code: '04',
        name: '标准模板/指令',
        en: 'TEMPLATE',
        criteria: '沉淀为场控时间轴脚本、标准过品话术卡与敏感词替换对照表，开播前 10 分钟可直接对表。',
      },
      {
        code: '05',
        name: '10 分钟套用',
        en: '10-MINUTE APPLY',
        criteria: '不同品类与换班主播复用同一套过品骨架，个人高频答疑与极速流承接话术存入本机记忆库。',
      },
      {
        code: '06',
        name: '客观数据验收',
        en: 'VERIFICATION',
        criteria: '次日同款同价开播对比人均停留时长、小黄车 CTR 与 GPM 变化，量化验证新版话术是否有效。',
      },
    ],
    feishuIds: ['feishu-review-framework', 'feishu-promo-rhythm', 'feishu-team-hiring'],
    roadmap: [
      {
        title: '直播逐字稿 × 抖店罗盘分钟级掉点归因 Skill',
        category: '专岗 SKILL 开发',
        targetOutput: '输入直播逐字稿与分钟级流量 CSV，自动定位前 3 个掉人拐点并给出下一场改词建议',
        stage: '开发中',
      },
      {
        title: '开播前违规词自检与场控过品节奏表',
        category: '专岗工具开发',
        targetOutput: '标出极限词/医疗暗示高危口播并提供合规替代表达 + 场控弹链与过品节拍卡',
        stage: '开发中',
      },
    ],
  },
  {
    key: 'design',
    index: '03',
    name: '美工 / 视觉',
    shortName: '美工/视觉',
    enLabel: 'VISUAL & PDP DESIGN',
    status: 'polishing',
    statusLabel: '开发中 · 早鸟锁定',
    progressSummary: '全岗通用 2 项已上线 · 运营诊断前两段可协同 · 视觉专岗开发中',
    headline: '终止“感觉不够高级”的无效返工，用首图点击率与前三屏跳失率说话',
    summary:
      '美工与视觉的返工大多不是执行问题，而是需求 Brief 没锁死：运营说不清核心卖点层级与转化阻断点，改 5 稿仍不知道哪张能抬高首图点击率（CTR）。除全岗通用的求职与本机记忆库外，`ec-ops-diagnosis` 的主图与详情页前两段已可辅助协同；3:4 竖版主图、直通车/引力魔方测图赛马、搜索瀑布流同屏竞品对比与详情页前三屏跳失率诊断工具正在开发中。',
    kpiFocus: [
      '首图点击率（CTR）',
      '详情页前三屏跳失率',
      '平均停留时长',
      '搜索瀑布流同屏竞品对比',
      '单套需求返工轮次',
      '需求 Brief 冻结签字率',
    ],
    painPoints: [
      '需求单只有“参考竞品做高级点”，缺少核心卖点层级与转化阻断点排序，Brief 不签字就开稿，最后反复推翻返工。',
      '花 3 天精修详情页，上线后前三屏跳失率不降、平均停留时长不动，说不清是视觉层次问题还是价格/利益点没承接住。',
      '大促期间同时切几十个 SKU 的 3:4 竖版主图与活动页，缺少标准化检查清单，漏掉核心卖点就要重做。',
    ],
    axioms: [
      {
        code: '01',
        name: '真实后台数据',
        en: 'REAL DATA',
        criteria: '输入待测 3:4 竖版主图、详情页长图切片、搜索瀑布流竞品同屏截图与对应链接的首图 CTR / 停留数据，无需复杂插件。',
      },
      {
        code: '02',
        name: '关键指标对齐',
        en: 'METRIC ALIGNMENT',
        criteria: '把首图点击率（CTR）、前三屏跳失率与平均停留时长对齐到同一张稿件，明确改稿要动的指标。',
      },
      {
        code: '03',
        name: '问题结构拆解',
        en: 'STRUCTURE',
        criteria: '将视觉转化拆解为「缩略图可读性 → 信任背书 → 场景代入 → 顾虑打消 → 下单钩子」独立图层任务。',
      },
      {
        code: '04',
        name: '标准模板/指令',
        en: 'TEMPLATE',
        criteria: '输出可供设计直接落稿的分镜文案、画面构图清单与元素删减指令，并对需求 Brief 做冻结签字。',
      },
      {
        code: '05',
        name: '10 分钟套用',
        en: '10-MINUTE APPLY',
        criteria: '按类目沉淀高转化主图结构母版与前三屏审稿清单，跨新品快速套用，不从零摸索。',
      },
      {
        code: '06',
        name: '客观数据验收',
        en: 'VERIFICATION',
        criteria: '配合直通车/引力魔方测图赛马对比改稿前后的首图 CTR、加购率与返工次数，用实盘结果校准视觉规范。',
      },
    ],
    feishuIds: ['feishu-merchandising-system', 'feishu-team-hiring'],
    roadmap: [
      {
        title: '主图 CTR 可读性与搜索瀑布流同屏竞品审计 Skill',
        category: '专岗 SKILL 开发',
        targetOutput: '把你的主图放进竞品搜索结果栅格模拟，输出对比度、卖点层级与字号过小整改单',
        stage: '开发中',
      },
      {
        title: '详情页前三屏信息架构审稿表（运营-美工对齐原件）',
        category: '实盘原件开发',
        targetOutput: '替代口头需求，开稿前一次锁定人群痛点、证据素材与拍摄清单，并完成 Brief 冻结签字',
        stage: '开发中',
      },
    ],
  },
  {
    key: 'finance',
    index: '04',
    name: '电商财务',
    shortName: '财务',
    enLabel: 'E-COMMERCE FINANCE',
    status: 'polishing',
    statusLabel: '开发中 · 早鸟锁定',
    progressSummary: '全岗通用 2 项已上线 · 利润框架可读 · 多平台对账开发中',
    headline: '拉齐平台账单、退货冲减与库存现金流，让每一笔毛利和净利都有迹可循',
    summary:
      '电商财务的难点不在通用会计准则，而在多平台结算周期错配：抖店资金结算账单、支付宝商家账务明细、拼多多货款账户与聚水潭 / 旺店通 ERP 明细口径各异，三方勾稽（订单明细—平台结算—银行流水）一动就是两天。还要处理权责发生制 vs 收付实现制、跨期在途未结算货款、技术服务费、精选联盟/团长佣金、运费险与小额打款、不可二次销售退货折损，最终落到 SKU 边际贡献与实收净利率。',
    kpiFocus: [
      '三方勾稽差异率',
      'SKU 边际贡献与实收净利率',
      '跨期在途未结算货款',
      '不可二次销售退货折损',
      '推广费比与佣金分摊',
      '存货周转天数与现金流安全垫',
    ],
    painPoints: [
      '抖店资金结算账单、支付宝商家账务明细、拼多多货款账户与聚水潭/旺店通 ERP 明细表头各异，月初手工 VLOOKUP 做三方勾稽动辄两天。',
      '运营按收付实现制看回款，财务按权责发生制确认收入；跨期在途未结算货款、技术服务费与精选联盟/团长佣金一分摊，两边利润口径就开始打架。',
      '大促前压货备料，销量涨了却在次月遇到应付到期、应收未回，现金流安全垫被库存与推广费比同时吃掉。',
    ],
    axioms: [
      {
        code: '01',
        name: '真实后台数据',
        en: 'REAL DATA',
        criteria: '直接处理抖店资金结算账单、支付宝商家账务明细、拼多多货款账户、聚水潭/旺店通 ERP 成本表与推广消耗月报。',
      },
      {
        code: '02',
        name: '关键指标对齐',
        en: 'METRIC ALIGNMENT',
        criteria: '把权责发生制 vs 收付实现制的确认口径写清，显性标出跨期在途未结算货款与技术服务费。',
      },
      {
        code: '03',
        name: '问题结构拆解',
        en: 'STRUCTURE',
        criteria: '把全店利润按「单品货品毛利 → 履约退货成本 → 营销推广费 → 固定分摊」四层独立拆账。',
      },
      {
        code: '04',
        name: '标准模板/指令',
        en: 'TEMPLATE',
        criteria: '每项科目附带公式勾稽关系与口径说明书，运营、老板与财务看同一张底稿无歧义。',
      },
      {
        code: '05',
        name: '10 分钟套用',
        en: '10-MINUTE APPLY',
        criteria: '通过确定性字段映射与公式模板，次月只需替换原始导出表即可复跑全店与单 SKU 利润表。',
      },
      {
        code: '06',
        name: '客观数据验收',
        en: 'VERIFICATION',
        criteria: '内置三方勾稽校验（订单明细—平台结算—银行流水），差异不为零即报警定位；验收看 SKU 边际贡献与实收净利率。',
      },
    ],
    feishuIds: ['feishu-finance-foundation', 'feishu-promo-rhythm'],
    roadmap: [
      {
        title: '多平台资金结算单自动清洗与异常差异对账 Skill',
        category: '专岗 SKILL 开发',
        targetOutput: '本机离线脚本读取抖店/淘天/拼多多账单与支付宝商家账务明细，输出标准化利润底稿与异常赔付清单',
        stage: '开发中',
      },
      {
        title: 'SKU 级实收净利与备货现金流沙盘（实盘公式原件）',
        category: '实盘元件开发',
        targetOutput: '联动账期、回款天数与退货率，提前 30 天测算大促备货资金峰值与安全垫',
        stage: '开发中',
      },
    ],
  },
  {
    key: 'cs',
    index: '05',
    name: '客服 / 售后',
    shortName: '客服/售后',
    enLabel: 'CUSTOMER SERVICE',
    status: 'polishing',
    statusLabel: '开发中 · 早鸟锁定',
    progressSummary: '全岗通用 2 项已上线 · 客服专岗开发中',
    headline: '把每天被淹没的聊天记录与售后工单，变成可拦截退货、反哺选品的一线情报',
    summary:
      '客服与售后不是只会复制粘贴的成本中心：飞鸽与千牛客服工作台里每天沉淀着最真实的询单转化率与退货根因。当前可使用全岗通用的求职巡检与本机记忆库；聊天记录诊断与售后聚类工具正在开发中，目标是把发货前仅退款与签收后异常仅退款分开归因，降低平台介入纠纷率与判责扣分，守住店铺体验分（抖店体验分 / 淘天综合体验星级）。',
    kpiFocus: [
      '3 分钟人工响应率',
      '询单转化率',
      '平台介入纠纷率与判责扣分',
      '店铺体验分（抖店 / 淘天）',
      '发货前 vs 签收后仅退款',
      '退货根因归类准确率',
    ],
    painPoints: [
      '飞鸽与千牛客服工作台每天几百段售前会话，团队只盯 3 分钟人工响应率，没人复盘询单转化率卡在哪句话。',
      '发货前仅退款和签收后异常仅退款混在一起统计，平台介入纠纷率、判责扣分与店铺体验分被反复拖累。',
      '退货根因（质量 / 尺码偏差 / 描述不符 / 物流破损）散落各后台，申诉时凑不齐物流红章签收底单、打包称重监控、质检图与合规举证聊天记录这四件套。',
    ],
    axioms: [
      {
        code: '01',
        name: '真实后台数据',
        en: 'REAL DATA',
        criteria: '读取飞鸽/千牛客服工作台导出的脱敏聊天记录、售后退货明细与差评文本 CSV，全流程本机处理保护隐私。',
      },
      {
        code: '02',
        name: '关键指标对齐',
        en: 'METRIC ALIGNMENT',
        criteria: '把 3 分钟人工响应率、询单转化率、平台介入纠纷率与店铺体验分对齐，区分发货前仅退款与签收后异常仅退款。',
      },
      {
        code: '03',
        name: '问题结构拆解',
        en: 'STRUCTURE',
        criteria: '区分「话术回复不当导致的流失」「详情页信息缺失导致的追问」与「供应链品控导致的退货」三类责任。',
      },
      {
        code: '04',
        name: '标准模板/指令',
        en: 'TEMPLATE',
        criteria: '输出可直接导入快捷短语的分场景应答卡、申诉举证四件套清单，以及提交给运营/美工的周度缺陷反馈单。',
      },
      {
        code: '05',
        name: '10 分钟套用',
        en: '10-MINUTE APPLY',
        criteria: '按周复跑即可生成固定格式《客服情报周报》，新人培训直接沿用已验证的高转化答疑库。',
      },
      {
        code: '06',
        name: '客观数据验收',
        en: 'VERIFICATION',
        criteria: '持续追踪 TOP 3 追问频次是否随详情页补充而下降、同类售后退货率与询单转化率是否改善、判责扣分是否收敛。',
      },
    ],
    feishuIds: ['feishu-promo-rhythm', 'feishu-team-hiring'],
    roadmap: [
      {
        title: '脱敏聊天记录高意向流失归因与快捷话术优化 Skill',
        category: '专岗 SKILL 开发',
        targetOutput: '扫描未下单高意向会话，定位转化断层并输出可直接导入的快捷回复优化清单',
        stage: '开发中',
      },
      {
        title: '退货原因 / 差评自动聚类与详情页反哺周报生成器',
        category: '专岗工具开发',
        targetOutput: '按 SKU 聚合真实退货与中差评证据，每周一键生成给运营与供应链的整改清单',
        stage: '开发中',
      },
    ],
  },
];

export const ROLE_MAP: Record<RoleKey, RoleWorkbench> = ROLES.reduce(
  (acc, role) => {
    acc[role.key] = role;
    return acc;
  },
  {} as Record<RoleKey, RoleWorkbench>
);

export function getRoleByKey(key: RoleKey): RoleWorkbench {
  return ROLE_MAP[key];
}
