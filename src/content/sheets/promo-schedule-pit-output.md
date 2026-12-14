---
title: "大促排期与坑产测算表"
summary: "面向 618、双11、年货节与平台超品日，拆解蓄水—预热—爆发各阶段目标 GMV、坑产缺口、赠品成本与全店付费预算分配。"
scene: "投流转化"
roles: ["ops","anchor"]
readiness: "blueprint"
platforms:
  - "淘天/阿里妈妈"
  - "抖店/千川"
formats:
  - "飞书多维表格"
  - "Excel (.xlsx)"
  - "WPS 表格"
previewColumns:
  - "大促阶段"
  - "目标GMV"
  - "付费预算"
  - "目标全店ROI"
  - "赠品成本占比"
previewRows:
  - - "蓄水种草期"
    - "¥180,000"
    - "¥45,000"
    - "4.0"
    - "3.2%"
  - - "预热加购期"
    - "¥120,000"
    - "¥38,000"
    - { value: "3.16", tone: "muted" }
    - "4.5%"
  - - "爆发前4小时"
    - "¥650,000"
    - "¥92,000"
    - { value: "7.06", tone: "good" }
    - { value: "7.8%", tone: "warn" }
formulaNotes:
  - "按历史转化率倒推预热期必需的加购/收藏人数，量化“蓄水够不够”"
  - "将满减让利、平台券、店铺券、买赠小样全部折算为综合折扣率，防大促“赔本赚吆喝”"
  - "内置跨部门倒排甘特清单：备货锁仓、详情页换肤、客服应急话术、物流峰值保障"
downloadUrl: "https://github.com/Milo2026ok/ecom-space"
feishuUrl: "https://my.feishu.cn/wiki/Dr5Mws07OiLf9KkNvsxcuxRbnfd"
tier: "pro"
tierLabel: "会员专享"
featuredRank: 6
roleLevel: "团队汇报"
timeSaved: "大促目标拍脑袋拆解 → 10 分钟倒排坑产与预算缺口"
goodFit:
  - "单场大促目标 30 万 ~ 2,000 万、需要运营/投手/美工/供应链协同的店铺"
  - "复盘大促真实净利、防止机制叠加击穿底价的运营总监"
notFor:
  - "不参与平台大型节点、纯日常平销的小型店铺"
relatedIds:
  - "sheets/multi-sku-safety-stock"
  - "sheets/breakeven-roi-calculator"
  - "articles/qianchuan-juguang-review-sop"
tags:
  - "大促排期"
  - "坑产测算"
  - "预算分配"
updatedAt: "2026-12-08"
---

## 为什么大促经常“机制叠加算穿底价”？

大促期间优惠往往多层叠加：跨店满 300 减 50 + 品类券 + 88VIP / 会员折扣 + 直播间限时立减 + 买一送三小样。本表专设「底价校验器」，只要叠加后综合到手价低于「成本+运费+佣金+底线毛利」，单元格立即自动标红预警。

## 包含的 4 个核心工作表

1. **阶段目标与预算拆解表**：把总 GMV 目标拆分到每日、甚至爆发期每 2 小时节点。
2. **单品机制与底价校验表**：核对主推款、引流款、凑单款的最终到手价与毛利率。
3. **付费与达人排期日历**：对齐直通车/引力魔方/千川预算节奏与达人开播档期。
4. **跨部门 T-45 倒排检查表**：明确每个节点的交付物与验收人。
