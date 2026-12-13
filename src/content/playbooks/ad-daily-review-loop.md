---
title: "千川与聚光投流日复盘包"
summary: "把每日投流复盘从 1 小时翻报表压缩到 15 分钟：按净 ROI 对齐标准、用看板沉淀历史曲线、由 AI Skill 每日自动产出止损与放量动作单。"
scene: "投流转化"
platforms:
  - "抖店/千川"
  - "小红书/聚光"
goal: "每天早会 15 分钟内完成计划红黄绿诊断与素材衰减预警，消灭情绪化调价"
duration: "每日 15 分钟例行循环"
itemIds:
  - "articles/qianchuan-juguang-review-sop"
  - "sheets/qianchuan-daily-dashboard"
  - "skills/qianchuan-daily-diagnose"
steps:
  - phase: "01 · 学方法"
    action: "明确“每天只调两次”与四象限漏斗归因框架，区分素材、人群与承接问题。"
    itemId: "articles/qianchuan-juguang-review-sop"
  - phase: "02 · 建标准"
    action: "用日复盘看板沉淀每天消耗、净 ROI 与素材生命周期，红绿灯自动预警。"
    itemId: "sheets/qianchuan-daily-dashboard"
  - phase: "03 · 交给 AI 执行"
    action: "把后台导出的计划与素材 CSV 喂给诊断 Skill，自动生成今日关停与加预算清单。"
    itemId: "skills/qianchuan-daily-diagnose"
goodFit:
  - "日耗 2,000 元以上、需要建立稳定早会复盘节奏的抖店与小红书投放团队"
  - "想把资深投手的排查经验沉淀为 AI 可执行 SOP 的主管与老板"
notFor:
  - "尚未算清单品真实保本 ROI 的团队（请先完成《单品保本 ROI 测算表》）"
updatedAt: "2026-12-10"
---

## 每日 15 分钟闭环执行节奏

1. **09:20 · 导出数据**：从千川或聚光后台导出近 7 天计划与素材明细 CSV。
2. **09:25 · AI 预诊断**：调用 `qianchuan-daily-diagnose` Skill，结合单品保本 ROI 和近 30 天退货率，1 分钟生成红灯止损项、绿灯放量项与素材衰退预警。
3. **09:30 · 录入看板与早会拍板**：把结论更新进《千川投流日复盘看板》，团队 10 分钟内敲定今日关停计划、预算加幅与编导补拍脚本，10:00 前完成执行。

## 预期改善效果

- 避免样本量不足时的焦虑改价，核心计划跑量稳定性显著提升。
- 衰退素材提前 2~3 天被预警，不会等到消耗掉几万块才发现点击率腰斩。
- 老板与投手对齐「扣退货实收净 ROI」同一把尺子，复盘不再扯皮。
