---
title: "单品保本 ROI & 净利测算表"
summary: "把售价、拿货成本、退货率、运费险、平台扣点与税负一次算清，自动反推“账面保本 ROI”与“扣退货真实保本 ROI”，开投前必算底稿。"
scene: "利润财务"
roles: ["ops","finance"]
readiness: "blueprint"
platforms:
  - "抖店/千川"
  - "淘天/阿里妈妈"
  - "拼多多"
formats:
  - "Excel (.xlsx)"
  - "飞书多维表格"
  - "WPS 表格"
previewColumns:
  - "SKU 档位"
  - "售价"
  - "退货率"
  - "真实保本ROI"
  - "实收净利率"
previewRows:
  - - "羊毛打底衫"
    - "¥159"
    - { value: "32%", tone: "warn" }
    - "3.18"
    - { value: "14.2%", tone: "good" }
  - - "基础棉T恤"
    - "¥69"
    - "18%"
    - "2.45"
    - { value: "18.6%", tone: "good" }
  - - "法式连衣裙"
    - "¥239"
    - { value: "51%", tone: "warn" }
    - { value: "4.62", tone: "warn" }
    - { value: "-3.4%", tone: "warn" }
formulaNotes:
  - "真实保本 ROI = 1 ÷ [有效成交率 × (毛利率 - 扣点率 - 税负率) - 退货单均运费与运费险占比]"
  - "有效成交率 = 1 - (签收退货率 + 发货前仅退款率)，避免只按账面毛利率拍脑袋定投流线"
  - "内置“不同退货率 × 实际投放 ROI”二维敏感度矩阵，一眼看出退货率涨 5% 亏多少钱"
downloadUrl: "https://github.com/Milo2026ok/ecom-space"
feishuUrl: "https://my.feishu.cn/wiki/Dr5Mws07OiLf9KkNvsxcuxRbnfd"
tier: "free"
tierLabel: "免费试领"
featuredRank: 1
roleLevel: "专员保命"
timeSaved: "手算毛利漏退货踩坑 → 3 分钟算出扣退货真保本 ROI"
goodFit:
  - "所有准备上付费投流的新品与主推款，开计划前 5 分钟核对红线"
  - "老板与投手对齐考核口径，消除“账面 ROI 好看但月底亏钱”的扯皮"
notFor:
  - "纯线下批发或无明确单品退货统计的大宗定制单"
relatedIds:
  - "sheets/high-return-hidden-loss"
  - "skills/sku-profit-bleed-audit"
  - "articles/high-return-profit-stop-bleeding"
tags:
  - "保本ROI"
  - "利润测算"
  - "财务底稿"
updatedAt: "2026-12-10"
---

## 为什么 80% 的新手算错保本 ROI？

最常见的致命误区是直接用 `1 ÷ 毛利率` 当保本 ROI。比如一款售价 159 元、成本 60 元的衣服，账面毛利率 62%，于是误以为 ROI 做到 `1.61` 就能赚钱。

但在真实国内电商环境里，一旦扣掉 **5% 平台技术服务费、32% 退货率带来的空耗推广费、每单 3.8 元正向运费、2.6 元运费险、以及 3% 综合税负**，真实不亏钱的投流 ROI 往往高达 **3.18**——差了将近一倍！

## 表格结构说明

1. **基础参数录入区（浅灰可编辑列）**：单品吊牌价、实付客单价、采购+包材成本、正向运费、运费险、平台扣点、达人佣金（如有）、预估退货率、退回折损率。
2. **核心输出指标区（自动锁定公式）**：
   - `单笔有效订单净毛利`
   - `账面保本 ROI` vs `含退货真实保本 ROI`
   - `目标 15% 净利率对应投放 ROI`
3. **敏感度压力测试表**：自动生成退货率从 `15% ~ 55%` 步进、实际 ROI 从 `1.8 ~ 5.0` 的盈亏色阶矩阵，标红亏损区、标绿盈利区。
