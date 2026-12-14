---
title: "多 SKU 动销预测与补货预警 Skill"
summary: "结合近 7/14/30 天加权日销、供应商交期与大促系数，自动计算每个 SKU 的断货倒计时与建议下单量，区分快反补货与滞销清仓。"
scene: "库存补货"
roles: ["ops","finance"]
readiness: "blueprint"
platforms:
  - "淘天/阿里妈妈"
  - "抖店/千川"
  - "拼多多"
agents:
  - "Claude Code"
  - "Codex"
  - "Cursor"
flowIn: "ERP 库存与在途表 + 近 30 天日销明细 + 供应商交期（Lead Time）"
flowOut: "红黄绿断货预警表 + 分 SKU 建议采购单 + 滞销积压清仓提醒"
installCmd: "npx skills add Milo2026ok/ecom-space --skill multi-sku-restock-alert"
repoUrl: "https://github.com/Milo2026ok/ecom-space"
license: "MIT"
tier: "pro"
tierLabel: "会员专享"
featuredRank: 8
roleLevel: "操盘进阶"
timeSaved: "手工算百款 SKU 安全库存 2 小时 → 5 分钟红绿补货单"
goodFit:
  - "管理 50 ~ 2,000 个 SKU、经常“爆款断货、滞销款堆满仓”的供应链与运营团队"
  - "备战 618 / 双11 / 年货节需要按周滚动锁仓的店铺"
notFor:
  - "一件代发无自有库存的纯分销店铺"
  - "保质期极短（< 7 天）的生鲜日配业务（需专用冷链排程模型）"
relatedIds:
  - "sheets/multi-sku-safety-stock"
  - "articles/inventory-turnover-cashflow"
  - "sheets/promo-schedule-pit-output"
tags:
  - "安全库存"
  - "补货预警"
  - "周转率"
updatedAt: "2026-12-08"
---

## 核心算法说明

本 Skill 拒绝用简单的「过去 30 天平均销量」来补货（新品起量期会严重低估，老品衰退期会严重超买），而是采用**加权动销预测 + 安全库存缓冲**：

- **加权日销** = `0.5 × 近7天日均 + 0.3 × 近14天日均 + 0.2 × 近30天日均`（自动剔除缺货日与异常大促峰值日）。
- **可售天数（DOS）** = `(现货可用 + 7日内到货在途) ÷ 加权日销`。
- **补货触发线** = `供应商交期 + 物流在途 + 安全缓冲天数`；一旦 `DOS ≤ 触发线`，自动标红并按目标覆盖天数计算建议采购量（同时校验 MOQ 起订量）。

## 示例调用

```text
运行 multi-sku-restock-alert 分析 ./erp/inventory.csv 和 ./erp/sales_30d.csv：
- 默认安全缓冲 7 天，目标补货覆盖 30 天，下月有平台满减活动（爆款系数按 1.35 计）
- 导出需本周下单的紧急补货清单，并单独列出可售天数 > 90 天的滞销 SKU。
```
