---
title: "高退货率 SKU 利润止血审计 Skill"
summary: "合并订单表、售后退款表与推广消耗表，穿透到 SKU 与尺码维度算出真实净利，定位“越卖越亏”的隐形出血单品。"
scene: "利润财务"
roles: ["ops","finance"]
readiness: "blueprint"
platforms:
  - "抖店/千川"
  - "淘天/阿里妈妈"
  - "拼多多"
agents:
  - "Claude Code"
  - "Codex"
  - "Cursor"
flowIn: "平台订单明细 + 售后退换货记录 + 运费险/包材与采购成本表"
flowOut: "SKU 真实净利排行榜 + 退货原因聚类 + 止血降本优先级清单"
installCmd: "npx skills add Milo2026ok/ecom-space --skill sku-profit-bleed-audit"
repoUrl: "https://github.com/Milo2026ok/ecom-space"
license: "MIT"
tier: "pro"
tierLabel: "会员专享"
featuredRank: 6
roleLevel: "团队汇报"
timeSaved: "财务三表手工核对半天 → 8 分钟定位亏损 Top 10 SKU"
goodFit:
  - "女装、鞋靴、配饰、家居等退货率超过 25% 的多 SKU 店铺"
  - "月底对账发现 GMV 创新高但账上现金变少的老板与财务运营"
notFor:
  - "尚未建立基础 SKU 进货价台账的极早期测试店"
  - "需要直接生成税务申报凭证的合规会计场景"
relatedIds:
  - "sheets/high-return-hidden-loss"
  - "sheets/breakeven-roi-calculator"
  - "articles/high-return-profit-stop-bleeding"
tags:
  - "退货率"
  - "单品净利"
  - "利润止血"
  - "成本核算"
updatedAt: "2026-12-10"
---

## 核心工作流

很多店铺只看店铺总退货率，却忽略了**「80% 的退货亏损往往集中在 15% 的问题 SKU 或特定尺码」**。本 Skill 引导 AI Agent 编写本地 Python/DuckDB 脚本（数据全程留在本地，不上传云端）完成三表联查：

1. **口径对齐**：自动剔除刷单/测试单，区分「发货前仅退款」与「签收后退货退款」。
2. **隐性成本还原**：按单分摊正向快递费、运费险、退回质检翻新人工、不可二次销售折损率与平台扣点。
3. **原因聚类**：将买家退货备注按「尺码偏小 / 色差 / 面料起球 / 发货慢 / 拍错」归类，直接输出产品端与详情页端的整改清单。

## 示例调用

```text
运行 sku-profit-bleed-audit，读取 ./finance/orders.csv、./finance/refunds.csv 和 ./finance/sku_cost.csv：
- 正向运费 3.8 元，运费险均价 2.6 元，平台佣金 5%，退回二次翻新损耗按 4.5 元/单计
- 输出过去 30 天亏损最严重的 Top 10 SKU，并拆解每个 SKU 亏损是因为退货率还是投流 ROI 不达标。
```

## 典型输出片段

| SKU 编码 | 发货件数 | 签收退货率 | 单件隐性损耗 | 30 天实收净利 | 建议动作 |
| :--- | ---: | ---: | ---: | ---: | :--- |
| YF-204-L | 642 | 54.2% | ¥11.8 | -¥4,920 | 暂停投流，修正 L 码肩宽版型说明 |
| YF-118-M | 1,108 | 21.5% | ¥4.2 | +¥18,640 | 利润核心款，优先承接自然与付费流量 |
