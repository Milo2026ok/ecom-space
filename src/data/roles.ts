/**
 * 电商策库（ecom-space）五岗平权分仓架构 & 六公理真货门禁
 * ------------------------------------------------------------
 * 架构原则：
 * 1. 五岗平权：电商运营 / 主播·场控 / 美工·视觉 / 电商财务 / 客服·售后为五个独立平等的工作台，
 *    绝不把运营以外的四岗降格为运营的附属标签。
 * 2. 真货与沉默公理：未通过六公理门禁的岗位资产，绝不拿示例或空壳冒充已交付真货，
 *    一律坦诚标注为「六公理打磨中 · 早鸟锁定」或「口径示范 · 待替换实盘原件」。
 */

export const ROLE_KEYS = ['ops', 'anchor', 'design', 'finance', 'cs'] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export interface AxiomDefinition {
  code: '01' | '02' | '03' | '04' | '05' | '06';
  name: string;
  en: string;
  principle: string;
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

export const SIX_AXIOMS: AxiomDefinition[] = [
  {
    code: '01',
    name: '可获取',
    en: 'ACQUIRABLE',
    principle: '输入对象来自岗位真实导出的本地文件、截图、逐字稿或账单，不依赖违禁爬虫或虚构样例。',
  },
  {
    code: '02',
    name: '可观察',
    en: 'OBSERVABLE',
    principle: '关键异常信号与指标口径显性可见，数据不足时强制声明缺口，绝不编造百分比。',
  },
  {
    code: '03',
    name: '可分解',
    en: 'DECOMPOSABLE',
    principle: '把复杂体感拆解为确定的环节、槽位或归因漏斗，定位到具体动作而非泛泛建议。',
  },
  {
    code: '04',
    name: '可描述',
    en: 'DESCRIBABLE',
    principle: '规则、公式、红黄绿阈值与话术边界写成结构化文本与确定性脚本，跨人协作无歧义。',
  },
  {
    code: '05',
    name: '可复用',
    en: 'REUSABLE',
    principle: '沉淀为可一键调用的 AI Skill、公式原件或本机记忆规则，跨店铺、跨大促与跨周期复用。',
  },
  {
    code: '06',
    name: '复用结果可评价',
    en: 'EVALUABLE',
    principle: '具备复诊快照、前后 delta 对照或硬核验收指标，能验证“用了之后到底省了多少、涨了多少”。',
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
    progressSummary: '3 项真工程旗舰已上线 + 口径示范工具',
    headline: '从全链路诊断到跳槽巡检，把一线操盘手的复盘纪律装进本机',
    summary:
      '覆盖主力款五段全链路诊断（ec-ops-diagnosis）、三平台求职巡检安全流水线（job-hunter-ops）与本机隐私记忆底座（Personal Memory），并透明区分已交付真货与待替换实盘原件的口径示范。',
    kpiFocus: ['真实扣退货净利', '主图 CTR / 详情转化率', '付费投流真实 ROI', '单店复盘与跳槽效率'],
    painPoints: [
      '周一早会前人工拼接流量、客群、SKU 三联表耗时 2 小时，丢给通用 AI 只换来一堆无法溯源的空话。',
      '测款与投流只看账面毛利，漏算退货率、运费险与推广空耗，卖爆之后月底才发现净亏。',
      '在职看跳槽机会白天盯店、晚上手动刷 BOSS/智联/猎聘，低效重复还怕触发平台风控。',
    ],
    axioms: [
      {
        code: '01',
        name: '可获取',
        en: 'ACQUIRABLE',
        criteria: '直接吃店铺导出的流量/客群/SKU 三联 CSV、主图与详情页实拍截图及个人简历，不碰登录墙黑产爬虫。',
      },
      {
        code: '02',
        name: '可观察',
        en: 'OBSERVABLE',
        criteria: '先由确定性规则标出黑洞渠道、死流量人群与亏损 SKU Flag，缺数据时强制标注「需要补数」。',
      },
      {
        code: '03',
        name: '可分解',
        en: 'DECOMPOSABLE',
        criteria: '严格按「主图 → 详情页 → 人群 → 数据 → 运营策略」五段逐层归因，杜绝结论与证据脱节。',
      },
      {
        code: '04',
        name: '可描述',
        en: 'DESCRIBABLE',
        criteria: '输出统一「六槽位决策卡」（建议 / 不建议 / 暂缓 / 需要补数）与带来源标签 `[数据]`/`[推断]`。',
      },
      {
        code: '05',
        name: '可复用',
        en: 'REUSABLE',
        criteria: '以 `SKILL.md` + 子技能 + `AGENT.md` 封装，配合 Personal Memory 本机 MCP 跨会话复用店铺口径。',
      },
      {
        code: '06',
        name: '复用结果可评价',
        en: 'EVALUABLE',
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
        targetOutput: '将现有口径示范逐一替换为经真店脱敏校验的可直接套用 .xlsx 原件，通过 /unlock/ 分发',
        stage: '04 可描述 → 05 可复用校验中',
      },
      {
        title: '大促前中后三阶段异常巡检 Skill',
        category: 'PRO SKILL',
        targetOutput: '按坑产达成率、实时退货飙升与库存售罄预警输出 15 分钟应急指令卡',
        stage: '03 可分解设计中',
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
    statusLabel: '六公理打磨中 · 早鸟锁定',
    progressSummary: '全岗通用 2 项真货可用 · 专岗工具六公理打磨中',
    headline: '让下播复盘不再凭感觉背锅，把直播间流速、话术与节奏拆成可验证对象',
    summary:
      '主播与场控的高频痛点集中在停留掉点归因不清、逼单话术难以稳定复用、违禁词踩线扣分。当前可直接使用全岗通用的求职巡检与本机记忆库，主播/场控专属 Skill 正按六公理严格实测打磨，未达真货标准绝不提前上架凑数。',
    kpiFocus: ['人均停留时长与互动率', '千次观看成交额（GPM）', '话术合规与零违规扣分', '场控上下架与福利节奏'],
    painPoints: [
      '下播后看大屏只知道“这场流速掉下去了”，但说不清是第几分钟哪段话术导致观众滑走。',
      '优秀主播的破冰、塑品、逼单节奏全在脑子里，换时段或新人代播时转化直接腰斩。',
      '平台广告法与直播违禁词频繁更新，口播踩雷导致断流或限流往往事后才发现。',
    ],
    axioms: [
      {
        code: '01',
        name: '可获取',
        en: 'ACQUIRABLE',
        criteria: '采集抖音/视频号直播后台导出的分钟级趋势表与直播录屏/语音转写逐字稿，零外挂接入。',
      },
      {
        code: '02',
        name: '可观察',
        en: 'OBSERVABLE',
        criteria: '将在线人数拐点、进房流失峰值、点击弹出峰值与时间戳逐字稿精准对齐，显性暴露掉点片段。',
      },
      {
        code: '03',
        name: '可分解',
        en: 'DECOMPOSABLE',
        criteria: '把单品讲解拆为「3 秒留人钩子 → 痛点放大 → 价值锚定 → 限时逼单 → 评论答疑」5 段原子节拍。',
      },
      {
        code: '04',
        name: '可描述',
        en: 'DESCRIBABLE',
        criteria: '沉淀为场控时间轴脚本、标准过品话术卡与敏感词替换对照表，开播前 10 分钟可直接对表。',
      },
      {
        code: '05',
        name: '可复用',
        en: 'REUSABLE',
        criteria: '不同品类与换班主播可复用同一套过品骨架，个人高频顺口溜与高转化答疑存入本机记忆库。',
      },
      {
        code: '06',
        name: '复用结果可评价',
        en: 'EVALUABLE',
        criteria: '次日同款同价开播对比停留时长、商品点击率与 GPM 变化，量化验证新版话术是否有效。',
      },
    ],
    feishuIds: ['feishu-review-framework', 'feishu-promo-rhythm', 'feishu-team-hiring'],
    roadmap: [
      {
        title: '直播逐字稿 × 分钟级流速掉点归因 Skill',
        category: '专岗 SKILL 筹备',
        targetOutput: '输入直播逐字稿与分钟级流量 CSV，自动定位前 3 个掉人拐点并给出下一场改词建议',
        stage: '02 可观察 → 03 可分解实测中',
      },
      {
        title: '开播前违禁词自检与场控排品节奏表',
        category: '专岗工具筹备',
        targetOutput: '标出极限词/医疗暗示高危口播并提供合规替代表达 + 场控弹链节奏卡',
        stage: '04 可描述整理中',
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
    statusLabel: '六公理打磨中 · 早鸟锁定',
    progressSummary: '全岗真货 + 运营诊断前两段协同可用 · 视觉专岗打磨中',
    headline: '终止“感觉不够高级”的无效返工，用可观察的点击与前三屏信息架构说话',
    summary:
      '美工与视觉设计师最大的内耗不是不会做图，而是运营提不出结构化需求、改了 5 稿依然不知道哪张能提升点击率。除全岗通用的求职与本机记忆库外，`ec-ops-diagnosis` 的主图与详情页前两段已可直接辅助协同，视觉专岗独立真货正在六公理打磨。',
    kpiFocus: ['首图点击率（CTR）', '详情页前三屏跳失率', '单套需求返工轮次', '竞品视觉差异化识别'],
    painPoints: [
      '需求单只有“参考竞品做高级点”，缺少核心卖点排序与目标人群障碍，导致反复推翻返工。',
      '花 3 天精修完详情页，上线后转化不动，说不清是视觉层次问题还是价格/利益点没承接住。',
      '大促期间同时面对几十个 SKU 主图与活动页切图，缺少标准化检查清单极易漏掉核心利益点。',
    ],
    axioms: [
      {
        code: '01',
        name: '可获取',
        en: 'ACQUIRABLE',
        criteria: '输入待测主图截图、详情页长图切片、竞品图与对应链接的点击率/停留数据，无需复杂插件。',
      },
      {
        code: '02',
        name: '可观察',
        en: 'OBSERVABLE',
        criteria: '按移动端 150px 缩略图可读性、首屏核心利益点占比与视觉焦点路径做客观检视，拒绝玄学评价。',
      },
      {
        code: '03',
        name: '可分解',
        en: 'DECOMPOSABLE',
        criteria: '将视觉转化拆解为「缩略图抢眼度 → 信任背书 → 场景代入 → 顾虑打消 → 下单钩子」独立图层任务。',
      },
      {
        code: '04',
        name: '可描述',
        en: 'DESCRIBABLE',
        criteria: '输出可供设计直接落稿的分镜文案、画面构图清单与元素删减指令，对齐运营与美工语言。',
      },
      {
        code: '05',
        name: '可复用',
        en: 'REUSABLE',
        criteria: '按类目沉淀高转化主图结构母版与详情页前三屏审稿清单，跨新品快速套用不从零摸索。',
      },
      {
        code: '06',
        name: '复用结果可评价',
        en: 'EVALUABLE',
        criteria: '配合测图计划对比改稿前后的 CTR、加购率与改稿返工次数，用实盘结果校准视觉规范。',
      },
    ],
    feishuIds: ['feishu-merchandising-system', 'feishu-team-hiring'],
    roadmap: [
      {
        title: '主图 CTR 缩略图可读性与竞品同屏审计 Skill',
        category: '专岗 SKILL 筹备',
        targetOutput: '把你的主图放入竞品搜索结果栅格模拟，输出对比度、卖点层级与字号过小整改单',
        stage: '02 可观察 → 03 可分解实测中',
      },
      {
        title: '详情页前三屏信息架构审稿表（运营-美工对齐原件）',
        category: '实盘原件筹备',
        targetOutput: '替代口头需求，开稿前一次锁定人群痛点、证据素材与拍摄清单，减少 50% 返工',
        stage: '04 可描述校验中',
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
    statusLabel: '六公理打磨中 · 早鸟锁定',
    progressSummary: '全岗真货 + 利润口径示范可读 · 财务对账真货打磨中',
    headline: '拉齐平台账单、退货冲减与库存现金流，让每一笔毛利和净利都有迹可循',
    summary:
      '电商财务的难点不在通用会计准则，而在多平台结算周期错配、仅退款与运费险碎片化冲减、推广费归属争议及大促现金流断层。当前已提供全岗通用真货与 2 套利润口径示范，多平台自动对账与实盘核算原件正按六公理打磨。',
    kpiFocus: ['多平台资金对账差异率', 'SKU 级扣退货真实净利', '存货周转天数与现金流安全垫', '推广费/达人佣金分摊准确度'],
    painPoints: [
      '抖店、淘天、拼多多与聚水潭/旺店通导出表头各异，每月初手工 VLOOKUP 对账动辄耗掉 2 天。',
      '运营口径只算 GMV 和账面 ROI，财务口径含退货、仅退款、平台扣点与达人佣金，月底利润会经常扯皮。',
      '大促前盲目压货备料，销量涨了却在次月出现应收未回、应付到期的现金流紧张。',
    ],
    axioms: [
      {
        code: '01',
        name: '可获取',
        en: 'ACQUIRABLE',
        criteria: '直接处理各平台导出的原始结算账单、资金流水、ERP 成本表与推广消耗月报 CSV/XLSX。',
      },
      {
        code: '02',
        name: '可观察',
        en: 'OBSERVABLE',
        criteria: '自动暴露未结算订单、异常赔付、高退货隐性损耗与账实差异行，不允许模糊打包进“其他费用”。',
      },
      {
        code: '03',
        name: '可分解',
        en: 'DECOMPOSABLE',
        criteria: '把全店利润按「单品货品毛利 → 履约退货成本 → 营销推广费 → 固定分摊」四层独立拆账。',
      },
      {
        code: '04',
        name: '可描述',
        en: 'DESCRIBABLE',
        criteria: '每项科目附带明确公式勾稽关系与口径说明书，运营、老板与财务看同一张底稿无歧义。',
      },
      {
        code: '05',
        name: '可复用',
        en: 'REUSABLE',
        criteria: '通过确定性字段映射与公式模板，次月只需替换原始导出表即可复跑全店与单 SKU 利润表。',
      },
      {
        code: '06',
        name: '复用结果可评价',
        en: 'EVALUABLE',
        criteria: '内置试算平衡校验项（总回款 = 净成交 - 扣点 - 赔付 ± 期末待结），差异不为零即报警定位。',
      },
    ],
    feishuIds: ['feishu-finance-foundation', 'feishu-promo-rhythm'],
    roadmap: [
      {
        title: '多平台资金结算单自动清洗与异常差异对账 Skill',
        category: '专岗 SKILL 筹备',
        targetOutput: '本机离线脚本读取抖店/淘天/拼多多账单 CSV，输出标准化利润底稿与异常赔付清单',
        stage: '01 可获取 → 03 可分解校验中',
      },
      {
        title: 'SKU 级实收净利与备货现金流沙盘（实盘公式原件）',
        category: '实盘原件筹备',
        targetOutput: '联动账期、回款天数与退货率，提前 30 天测算大促备货资金峰值与安全垫',
        stage: '04 可描述校验中',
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
    statusLabel: '六公理打磨中 · 早鸟锁定',
    progressSummary: '全岗真货 + 私域口径示范可读 · 客服专岗真货打磨中',
    headline: '把每天被淹没的聊天记录与售后工单，变成可拦截退货、反哺选品的一线情报',
    summary:
      '客服与售后不是只会复制粘贴的成本中心：买家在询单里的犹豫、在售后里的吐槽，是全公司最真实的转化与品控线索。当前可使用全岗通用真货与私域复购口径示范，客服聊天记录诊断与售后聚类真货正在按六公理打磨。',
    kpiFocus: ['询单转化率与 30 秒响应率', '高意向未下单挽回率', '仅退款/差评拦截与申诉成功率', '退货原因反哺详情页效率'],
    painPoints: [
      '每天几百段售前聊天记录，团队只看响应速度，没人有时间翻出“买家问完哪句话就不下单了”。',
      '退货和差评工单散落在不同平台后台，尺码偏小、物流破损等问题重复发生却无法量化推给运营改详情页。',
      '遇到恶意仅退款或大促爆单咨询，新手客服缺少标准化定责与申诉话术边界，极易错赔或引发升级投诉。',
    ],
    axioms: [
      {
        code: '01',
        name: '可获取',
        en: 'ACQUIRABLE',
        criteria: '读取千牛/飞鸽/ERP 导出的脱敏聊天记录、售后退货明细与差评文本 CSV，全流程本机处理保护隐私。',
      },
      {
        code: '02',
        name: '可观察',
        en: 'OBSERVABLE',
        criteria: '将未成交询单按卡点归类（尺码/发货/材质/比价），将售后按原因与 SKU 频次显性排行。',
      },
      {
        code: '03',
        name: '可分解',
        en: 'DECOMPOSABLE',
        criteria: '区分「话术回复不当导致的流失」「详情页信息缺失导致的追问」与「供应链品控导致的退货」三类责任。',
      },
      {
        code: '04',
        name: '可描述',
        en: 'DESCRIBABLE',
        criteria: '输出可直接导入快捷短语的分场景应答卡、仅退款举证清单，以及提交给运营/美工的周度缺陷反馈单。',
      },
      {
        code: '05',
        name: '可复用',
        en: 'REUSABLE',
        criteria: '按周复跑即可生成固定格式《客服情报周报》，新人培训直接沿用已验证的高转化答疑库。',
      },
      {
        code: '06',
        name: '复用结果可评价',
        en: 'EVALUABLE',
        criteria: '持续追踪 TOP 3 追问频次是否随详情页补充而下降、同类售后退货率与询单转化率是否改善。',
      },
    ],
    feishuIds: ['feishu-promo-rhythm', 'feishu-team-hiring'],
    roadmap: [
      {
        title: '脱敏聊天记录高意向流失归因与快捷话术优化 Skill',
        category: '专岗 SKILL 筹备',
        targetOutput: '扫描未下单高意向会话，定位转化断层并输出可直接导入的快捷回复优化清单',
        stage: '02 可观察 → 03 可分解校验中',
      },
      {
        title: '退货原因 / 差评自动聚类与详情页反哺周报生成器',
        category: '专岗工具筹备',
        targetOutput: '按 SKU 聚合真实退货与中差评证据，每周一键生成给运营与供应链的整改清单',
        stage: '03 可分解设计中',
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
