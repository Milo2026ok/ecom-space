---
title: "千川 / 聚光投流日复盘诊断 Skill"
summary: "自动读取每日导出投流报表，按计划与素材维度识别“高消耗低转化”出血点，输出次日关停、加预算与素材迭代清单。"
scene: "投流转化"
roles: ["ops"]
readiness: "blueprint"
platforms:
  - "抖店/千川"
  - "小红书/聚光"
agents:
  - "Claude Code"
  - "Codex"
  - "Cursor"
flowIn: "千川 / 聚光计划与素材明细 CSV + 单品保本 ROI 阈值"
flowOut: "分计划红黄绿诊断表 + 10 分钟止损动作清单 + 素材衰减预警"
installCmd: "npx skills add Milo2026ok/ecom-space --skill qianchuan-daily-diagnose"
repoUrl: "https://github.com/Milo2026ok/ecom-space"
license: "MIT"
tier: "free"
tierLabel: "开源免费"
featuredRank: 4
roleLevel: "操盘进阶"
timeSaved: "1 小时翻千川报表 → 10 分钟红黄绿止损动作单"
goodFit:
  - "日消耗 2,000 ~ 100,000 元、同时跑 15 条以上计划的抖店或小红书团队"
  - "需要每天早会前 10 分钟快速出复盘结论的投手与运营主管"
notFor:
  - "纯自然流店铺或单日消耗低于 300 元的零散测试账号"
  - "期望 AI 直接调用广告 API 自动改价（本 Skill 只输出可执行决策单，保障资金安全）"
relatedIds:
  - "sheets/qianchuan-daily-dashboard"
  - "articles/qianchuan-juguang-review-sop"
  - "sheets/breakeven-roi-calculator"
tags:
  - "千川"
  - "聚光"
  - "日复盘"
  - "素材衰减"
updatedAt: "2026-12-10"
---

## 解决什么痛点

一线投手每天最耗时的不是建计划，而是从几十条计划、上百条短视频或图文笔记的 CSV 报表里，判断**「哪条该立刻止损、哪条是被短时波动误杀、哪条素材已经进入衰退期」**。

本 Skill 把成熟的「四象限漏斗归因」固化为确定性指令：Agent 会先用单品保本 ROI 和退货率折算**真实结算 ROI**，再逐层拆解点击率（CTR）、点击转化率（CVR）与千次曝光成本（CPM），避免拍脑袋关掉潜力计划。

## 输入数据规范

把千川后台（推广 → 计划报表 / 素材报表）或小红书聚光后台导出的近 7 天 CSV 放到工作目录 `./data/` 下，调用时告知：

- **单品保本 ROI**（例如 `2.45`）
- **近 30 天退货率**（例如 `28%`，用于折算净 ROI）
- **单条计划测试止损线**（例如 `1.2 倍客单价无成交即预警`）

## 示例 Prompt

```text
使用 qianchuan-daily-diagnose 分析 ./data/qianchuan-2026-12-12.csv：
- 主推 SKU：羊毛打底衫（售价 159，保本直接 ROI 2.35，预估退货率 32%）
- 给出今天早会要关停的计划、可放量 20% 的计划，以及点击率连续 3 天下滑的衰减素材清单。
```

## 标准输出结构

1. **大盘健康度速览**：总消耗、账面 ROI vs 扣退货实收净 ROI、整体盈亏额。
2. **立即止损清单（红灯）**：消耗超过止损线且净 ROI < 保本线 × 0.85 的计划与具体归因（是前 3 秒完播低、点击贵还是承接转化差）。
3. **加预算观察清单（绿灯）**：连续 2 天净 ROI 达标且消耗占比未见顶的计划，给出建议加幅（默认不超过 20%~30%）。
4. **素材疲劳预警**：对比近 7 天 CTR 与 3 秒完播曲线，标出需要替换前 3 秒钩子的老素材。
