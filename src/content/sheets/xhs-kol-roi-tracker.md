---
title: "小红书达人建联与 ROI 追踪表"
summary: "从达人筛选、寄样核销、笔记审核到聚光加热与回搜外溢转化全流程追踪，看清哪些垂类博主真正能带货而非只买假赞。"
scene: "选品测款"
roles: ["ops"]
readiness: "blueprint"
platforms:
  - "小红书/聚光"
formats:
  - "飞书多维表格"
  - "Excel (.xlsx)"
  - "WPS 表格"
previewColumns:
  - "达人类型"
  - "合作费"
  - "互动率"
  - "回搜/进店"
  - "综合ROI"
previewRows:
  - - "腰部实测博主"
    - "¥2,800"
    - { value: "6.4%", tone: "good" }
    - "1,420"
    - { value: "3.15", tone: "good" }
  - - "KOC 素人矩阵"
    - "¥450"
    - "3.9%"
    - "310"
    - { value: "2.68", tone: "good" }
  - - "泛颜值探店号"
    - "¥5,500"
    - { value: "1.1%", tone: "warn" }
    - "185"
    - { value: "0.42", tone: "warn" }
formulaNotes:
  - "单次有效互动成本 CPE = (蒲公英合作费 + 聚光加热费 + 样品成本) ÷ (点赞 + 收藏 + 评论)"
  - "同步记录小红书站内成交与淘天/抖店品牌词回搜增量，避免误杀高外溢优质笔记"
  - "自动计算寄样未发稿超期天数，提醒媒介跟进避免样品白白流失"
downloadUrl: "https://github.com/Milo2026ok/ecom-space"
feishuUrl: "https://my.feishu.cn/wiki/Dr5Mws07OiLf9KkNvsxcuxRbnfd"
tier: "free"
tierLabel: "免费试领"
featuredRank: 3
roleLevel: "专员日常"
timeSaved: "手工追寄样与聚光回搜 1 小时 → 1 张表管全链路投产"
goodFit:
  - "正在用小红书做新品冷启动测款、铺设 30~200 篇种草笔记的媒介与品牌运营"
  - "需要筛选高转化笔记进聚光放大投放的团队"
notFor:
  - "只做单次大型明星代言、不跑 KOC/KOB 矩阵的纯品牌公关项目"
relatedIds:
  - "articles/cold-start-product-testing"
  - "skills/new-sku-launch-scout"
  - "articles/pdp-first-three-screens"
tags:
  - "小红书"
  - "达人建联"
  - "种草ROI"
updatedAt: "2026-12-09"
---

## 为什么种草总是“花了几万听个响”？

多数团队只记达人粉丝数和报价，不记**「阅读中位数、评论区问链接占比、以及发稿后 72 小时自然流是否跑起来」**。导致 70% 的预算被数据注水的泛颜值号吃掉，真正能出单的垂直痛点博主反而没复投。

## 核心字段设计

- **筛号防坑字段**：粉丝数、近 30 天阅读中位数、赞藏比、过往商单评论区真实提问率。
- **执行状态流**：待建联 → 已谈价 → 已寄样（含快递单号）→ 审稿中 → 已发布 → 已进聚光赛马。
- **效果归因字段**：72h 自然曝光、小眼睛→进店率、站内直接 GMV、品牌词搜索增量、复投评级（S/A/B/淘汰）。
