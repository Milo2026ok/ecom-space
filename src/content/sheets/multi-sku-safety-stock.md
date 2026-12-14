---
title: "多 SKU 安全库存补货预警表"
summary: "结合加权日销、供应商交期与大促系数，自动算出每个 SKU 的可售天数（DOS）、红黄绿缺货预警与建议下单量，兼顾不断货与不压现金。"
scene: "库存补货"
roles: ["ops","finance"]
readiness: "blueprint"
platforms:
  - "淘天/阿里妈妈"
  - "抖店/千川"
  - "拼多多"
formats:
  - "Excel (.xlsx)"
  - "飞书多维表格"
  - "WPS 表格"
previewColumns:
  - "SKU 编码"
  - "现货+在途"
  - "加权日销"
  - "可售天数"
  - "补货状态"
previewRows:
  - - "KU-01-黑M"
    - "380"
    - "42"
    - { value: "9 天", tone: "warn" }
    - { value: "紧急下单 900", tone: "warn" }
  - - "KU-01-黑L"
    - "820"
    - "31"
    - "26 天"
    - { value: "库存健康", tone: "good" }
  - - "KU-09-粉S"
    - "640"
    - "4"
    - { value: "160 天", tone: "warn" }
    - { value: "滞销清仓", tone: "warn" }
formulaNotes:
  - "加权日销 = 近7天日均×50% + 近14天日均×30% + 近30天日均×20%"
  - "补货点（ROP）= 加权日销 × (生产交期 + 物流天数 + 安全缓冲天数)"
  - "建议下单量 = MAX(0, 加权日销 × 目标覆盖天数 × 活动系数 - 现货 - 在途)，自动向上取整至 MOQ"
downloadUrl: "https://github.com/Milo2026ok/ecom-space"
feishuUrl: "https://my.feishu.cn/wiki/Dr5Mws07OiLf9KkNvsxcuxRbnfd"
tier: "pro"
tierLabel: "会员专享"
featuredRank: 5
roleLevel: "操盘进阶"
timeSaved: "旺季断货淡季压仓 → 自动算出可售天数与下单红线"
goodFit:
  - "服装、标品日百、食品美妆等自有库存 30 个以上 SKU 的电商供应链"
  - "每周一固定开产销协同会的老板、采购与主运营"
notFor:
  - "无库存一件代发或纯按单定制（MTO）的业务模式"
relatedIds:
  - "skills/multi-sku-restock-alert"
  - "articles/inventory-turnover-cashflow"
  - "sheets/promo-schedule-pit-output"
tags:
  - "安全库存"
  - "补货表"
  - "现金流"
updatedAt: "2026-12-09"
---

## 一张表管住“断货”与“积压”两头亏

- **断货的代价**：不仅丢掉缺货期间的毛利，更会把好不容易打起来的付费权重与搜索坑产直接打回原型。
- **积压的代价**：利润全变成了仓库里的尾货，最终只能 2 折打包处理，吞噬掉全年净利润。

本模板把库存健康度划分为四档：
1. **红灯断货预警**（可售天数 ≤ 供应商交期 + 3 天）：本周必须锁料下单，同时前端适当控流提价保权重。
2. **黄灯常规补货**（交期 + 3 天 < 可售天数 ≤ 交期 + 10 天）：纳入常规周度采购单。
3. **绿灯健康周转**（30 ~ 55 天）：保持节奏。
4. **滞销积压警示**（> 90 天）：自动汇总占压货值，触发「搭配满赠 / 直播间福利款 / 折扣清仓」动作。
