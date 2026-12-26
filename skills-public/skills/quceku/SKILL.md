---
name: quceku
description: 趣策库总调度入口。当用户输入 /quceku、三位编号暗号（108–114），或用自然语言描述网页存档转 PDF、个人文章目录检索、个人知识图谱、实用小工具计算、电商运营卡点（成交下跌、推广排查、算毛利破价、退货差评拖体验分、看周期精选与偏好记录、导出复盘摘要）时触发。
---

# 趣策库总调度（`/quceku`）

用人话接住用户当前需求，直接路由到对应本机工具或技能，原始文章、笔记与表格全程留在本机 `~/.quceku/`，绝不上传云端。

## 场景路由表

| 用户需求或触发词 | 路由目标 | 对应命令 |
|---|---|---|
| 收藏网页链接、另存 HTML/MD 归档、转 PDF、挂载个人文章目录 | `quceku-library` | `quceku clip` / `quceku save` / `quceku folder` / `quceku library` |
| 回顾个人知识沉淀、生成离线关系图谱、导出/导入本机记忆 | `quceku-graph` | `quceku graph` / `quceku pm` |
| 保本 ROI、单品毛利、清仓对比、表格清洗、文本统计、本机工具白名单 | 实用小工具 | `quceku tools list` / `quceku tools run` |
| 为 WorkBuddy / 豆包办公 / 千问办公 / Claude Code / Codex 配 MCP | 本机 MCP 服务 | `quceku mcp --print-config --target <client>` |
| 暗号 `108`、成交掉了、早会排查日销和推广波动 | `quceku-ops-board` | `quceku run ops-board` |
| 暗号 `109`、叠券后赚不赚钱、有没有破价/越价/倒贴 | `quceku-sku-margin` | `quceku run sku-margin` |
| 暗号 `110`、退货备注归因、体验分（PXI）拖分止血 | `quceku-return-pxi` | `quceku run return-pxi` |
| 本周该忽略什么热点、暗号 `111–114` | `quceku-brief` | `quceku brief` / `quceku <编号>` |
| 汇总给老板看的复盘，或个人可带走脱敏摘要 | 本机档案汇总 | `quceku archive summary` |
| 检查环境、安装情况、登录态 | 环境体检 | `quceku doctor` |

## 交互原则

1. **零负担起步**：用户还没传文件时，给出清晰的下一步（例如先体验虚构「禾木居家旗舰店」脱敏样板，或直接归档一篇文章/笔记）。
2. **严格合规**：绝不绕过网站登录墙、付费墙或验证码；遇到受限页面提示用户用浏览器「网页另存为 HTML」后再用 `quceku save --file` 归档。
3. **保护本机档案**：任何安装、更新或状态异常都绝不覆盖或删除 `~/.quceku/profile/`、`~/.quceku/snapshots/`、`~/.quceku/library/` 与 `~/.quceku/pm/`。
