---
title: "千川投流日复盘看板"
summary: "标准化记录每日千川消耗、成交、直接/间接 ROI、CTR、CVR 与素材状态，自动标红异常计划，让早会复盘压缩到 15 分钟。"
scene: "投流转化"
roles: ["ops"]
readiness: "blueprint"
platforms:
  - "抖店/千川"
formats:
  - "飞书多维表格"
  - "Excel (.xlsx)"
  - "WPS 表格"
previewColumns:
  - "计划 / 素材组"
  - "日消耗"
  - "CTR"
  - "净ROI"
  - "次日动作"
previewRows:
  - - "A组-痛点开箱"
    - "¥6,420"
    - "4.8%"
    - { value: "3.42", tone: "good" }
    - { value: "加预算+20%", tone: "good" }
  - - "B组-达人口播"
    - "¥4,180"
    - "3.1%"
    - "2.56"
    - "稳量观察"
  - - "C组-老素材剪辑"
    - "¥3,850"
    - { value: "1.4%", tone: "warn" }
    - { value: "1.38", tone: "warn" }
    - { value: "立即关停", tone: "warn" }
formulaNotes:
  - "净 ROI = 账面 ROI × (1 - 店铺近 30 天退货率)，防止被高账面 GMV 迷惑"
  - "自动计算千次曝光成本 CPM 与单次点击成本 CPC，定位是素材问题还是承接页问题"
  - "条件格式规则：净 ROI ≥ 保本线 × 1.15 标绿放量；连续 2 天低于保本线 × 0.85 标红关停"
downloadUrl: "https://github.com/Milo2026ok/ecom-space"
feishuUrl: "https://my.feishu.cn/wiki/Dr5Mws07OiLf9KkNvsxcuxRbnfd"
tier: "free"
tierLabel: "免费试领"
featuredRank: 2
roleLevel: "操盘提效"
timeSaved: "每天拼多张导出表 45 分钟 → 15 分钟红绿灯早会看板"
goodFit:
  - "抖店图文/短视频/直播间千川投放团队每日例会追踪"
  - "搭配千川日复盘 Skill 实现 CSV 自动清洗填入"
notFor:
  - "完全依赖随心推零散投放的个人小号"
relatedIds:
  - "skills/qianchuan-daily-diagnose"
  - "articles/qianchuan-juguang-review-sop"
  - "sheets/breakeven-roi-calculator"
tags:
  - "千川看板"
  - "日复盘"
  - "投流指标"
updatedAt: "2026-12-10"
---

## 看板三大视图

- **视图 1 · 店铺日大盘趋势**：按日期聚合总消耗、付费成交占比、整体投产比（全店 ROI）、扣退货预估盈亏额，监控“付费是否带动了自然流”。
- **视图 2 · 计划红黄绿诊断池**：按单品保本线自动打标，早会只重点讨论「红灯止损项」和「绿灯放量项」，不再逐条念流水账。
- **视图 3 · 素材生命周期追踪**：记录每条核心视频/图文上线日期、峰值 CTR 与连续下滑天数，提前通知编导补拍新前 3 秒钩子。

## 每日 15 分钟更新 SOP

1. 每日上午 9:30 从千川后台导出昨日计划报表（CSV）。
2. 粘贴至「原始数据」Sheet，或直接交给 `qianchuan-daily-diagnose` Skill 汇总。
3. 查看自动生成的异常标红行，在「次日动作」列填写具体负责人与截止时间。
