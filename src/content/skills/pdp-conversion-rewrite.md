---
title: "详情页首屏卖点与视觉分镜脚本 Skill"
summary: "根据客单价与受众认知阶段，重构详情页前三屏信息层级与信任证据链，直接输出美工可执行的分镜文档与文案标注。"
scene: "视觉详情页"
roles: ["ops","design"]
readiness: "blueprint"
platforms:
  - "淘天/阿里妈妈"
  - "抖店/千川"
  - "小红书/聚光"
agents:
  - "Claude Code"
  - "Cursor"
  - "Codex"
flowIn: "商品参数表 + 目标人群画像 + 竞品痛点清单"
flowOut: "10 屏详情页线框脚本 + 前三屏主副标题 + 信任背书拍摄清单"
installCmd: "npx skills add Milo2026ok/ecom-space --skill pdp-conversion-rewrite"
repoUrl: "https://github.com/Milo2026ok/ecom-space"
license: "MIT"
tier: "pro"
tierLabel: "会员专享"
featuredRank: 7
roleLevel: "专员日常"
timeSaved: "改版详情页反复返工 3 天 → 20 分钟出美工可执行分镜"
goodFit:
  - "客单价 80 ~ 800 元、需要靠详情页承接搜索和种草流量的品牌或白牌升级店"
  - "运营与视觉设计师反复返工、缺少标准化页面 Brief 的团队"
notFor:
  - "9.9 元纯冲动型低价日百（依赖主图价格锚点即可，无需长详情页）"
relatedIds:
  - "articles/pdp-first-three-screens"
  - "skills/new-sku-launch-scout"
tags:
  - "详情页"
  - "视觉脚本"
  - "转化率"
updatedAt: "2026-12-09"
---

## 为什么详情页总改不出转化率？

多数团队做详情页只顾着堆「设计感」和「产品参数」，却忽略了用户在手机端停留的前 6 秒只想确认三件事：**这是不是给我用的？比我原来买的强在哪？凭什么信你不是吹牛？**

本 Skill 强制按照「钩子定性 → 痛点对比 → 实测证据 → 使用场景 → 规格避坑 → 售后保障」的结构输出视觉 Brief，让设计师直接拿到画面构图、文字字数上限与需要实拍的素材清单。

## 输出内容包含

- **主图 5 张结构表**：点击图（场景痛点）、卖点对比图、实测证据图、规格/赠品图、背书保障图。
- **详情页前三屏黄金结构**：每屏严格限制主标题 ≤ 12 字、副标题 ≤ 22 字，杜绝大段没人看的说明文。
- **反证与质检清单**：明确列出哪些卖点必须配「对比实验 / 检测报告 / 尺码上身实拍」，禁止空口写形容词。

## 示例调用

```text
使用 pdp-conversion-rewrite 为这款「控油蓬松洗发水（售价 129 元/500ml）」重写详情页脚本：
- 核心受众：细软塌油头上班族，最怕洗完假滑、下午就贴头皮
- 已有凭证：第三方 48 小时控油功效报告、真人半边头实测对比图。
```
