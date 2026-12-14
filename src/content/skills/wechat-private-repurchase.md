---
title: "企微私域首单转复购分层触达 Skill"
summary: "按 RFM 与商品消耗周期对企微客户分层，自动生成包裹卡钩子、加微 7 天养熟 SOP 及复购节点 1v1 话术，避免群发骚扰拉黑。"
scene: "私域复购"
roles: ["ops","cs"]
readiness: "blueprint"
platforms:
  - "视频号/私域"
  - "小红书/聚光"
agents:
  - "Claude Code"
  - "Cursor"
  - "Codex"
flowIn: "历史订单导出（含复购间隔）+ 主力 SKU 消耗周期与毛利空间"
flowOut: "客户分层标签体系 + 加微 7 天节奏表 + 分人群低打扰复购话术包"
installCmd: "npx skills add Milo2026ok/ecom-space --skill wechat-private-repurchase"
repoUrl: "https://github.com/Milo2026ok/ecom-space"
license: "MIT"
tier: "pro"
tierLabel: "会员专享"
featuredRank: 9
roleLevel: "操盘进阶"
timeSaved: "从零写企微 7 天养熟 SOP 1 天 → 10 分钟生成分层触达稿"
goodFit:
  - "美妆护肤、食品保健、宠物、母婴、茶饮等具备天然复购周期的品牌"
  - "通过视频号直播或公域包裹卡沉淀企微，但只懂发广告图导致拉黑率高的团队"
notFor:
  - "低频耐用品（如大家电、婚庆用品）强行追求 30 天复购"
relatedIds:
  - "articles/private-domain-ltv-playbook"
tags:
  - "企微私域"
  - "视频号"
  - "复购SOP"
  - "RFM"
updatedAt: "2026-12-08"
---

## 设计原则：先给确定性价值，再谈二次成交

私域做不起来的最大原因不是没加到人，而是**一加好友就发 20 元优惠券群发轰炸**，把高价值老客逼成「免打扰」。本 Skill 会结合你的单品消耗周期（例如 30 天一瓶、45 天一袋）设计「服务型触发节点」：

1. **T+0（加微当天）**：兑现包裹卡/直播间承诺福利 + 1 个轻量标签问题（如肤质/宠物年龄/饮用偏好），为后续精准推荐打底。
2. **T+3（签收使用期）**：发送「避坑使用指南 / 正确冲泡或搭配方式」，降低退货率并建立专业信任。
3. **T+22（消耗临界前 7 天）**：定向推送「老客专属续杯装 / 组合装」，比全员群发转化率高 2~4 倍且投诉率极低。

## 示例调用

```text
用 wechat-private-repurchase 为「冻干精品咖啡（客单 118 元，约 25 天喝完）」设计企微私域复购方案：
- 结合视频号每周 3 场自播节奏，输出加微 30 天触达日历与 4 类客户（首单新客 / 2 次复购客 / 沉默 60 天客 / 高客单 VIP）的话术脚本。
```
