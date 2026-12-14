---
title: "新品测款竞品差评与卖点挖掘 Skill"
summary: "批量解析竞品中差评、追评与小红书笔记评论区，提炼真实痛点与高频购买决策词，生成新品测款差异化卖点卡。"
scene: "选品测款"
roles: ["ops"]
readiness: "blueprint"
platforms:
  - "抖店/千川"
  - "淘天/阿里妈妈"
  - "小红书/聚光"
agents:
  - "Claude Code"
  - "Cursor"
  - "Codex"
flowIn: "竞品评价文本 / 小红书评论 CSV + 目标客群与价格带"
flowOut: "高频差评痛点矩阵 + 差异化卖点排序 + 3 组测款首图/视频钩子"
installCmd: "npx skills add Milo2026ok/ecom-space --skill new-sku-launch-scout"
repoUrl: "https://github.com/Milo2026ok/ecom-space"
license: "MIT"
tier: "free"
tierLabel: "开源免费"
featuredRank: 5
roleLevel: "专员日常"
timeSaved: "翻 300 条差评 1.5 小时 → 12 分钟差异化卖点卡"
goodFit:
  - "准备切入成熟红海类目、需要靠微创新做差异化的选品与产品经理"
  - "测款前需要快速提炼主图卖点与短视频前 3 秒痛点钩子的团队"
notFor:
  - "全新无竞品可参考的强原创硬件发明"
  - "未准备原始评论导出文本、指望 Skill 自动绕过平台反爬抓数据的场景"
relatedIds:
  - "articles/cold-start-product-testing"
  - "sheets/xhs-kol-roi-tracker"
  - "skills/pdp-conversion-rewrite"
tags:
  - "选品"
  - "竞品差评"
  - "测款卖点"
updatedAt: "2026-12-09"
---

## 为什么从「竞品差评」而不是「夸奖」挖卖点？

好评大多是刷单或笼统的「很好看、物流快」，而**中差评和 30 天追评才是消费者花钱买出来的真实痛点**。只要你能解决头部竞品前 3 大高频抱怨中的 1~2 个，并用可视化证据放到首图和前 3 秒视频里，测款点击率通常能直接高出大盘 30% 以上。

## Skill 执行步骤

1. **去噪清洗**：过滤无意义凑字评价与默认好评，保留包含具体使用场景、身体/环境参数和情绪词的有效评论。
2. **痛点频次与严重度打分**：按「功能失效 / 材质做工 / 体验不便 / 预期落差」分类统计占比。
3. **转译为测款假设**：把每条高频痛点翻译为「供应链可改进项」或「页面可提前打消顾虑项」，并给出 3 套 A/B 测款首图标题与测试顺序。

## 示例调用

```text
用 new-sku-launch-scout 分析 ./research/competitor_reviews.csv（目标类目：便携保温杯，定价 89-119 元）：
- 提取前 8 大差评原因并附原话摘录
- 输出 3 组最适合在小红书和抖店同步测款的差异化卖点方向。
```
