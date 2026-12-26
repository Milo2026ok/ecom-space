---
name: quceku-brief
description: 趣策库周期精选与偏好记录及短视频三位编号暗号（108–114）入口。帮用户快速区分🟢放心忽略 / 🟡先留个眼 / 🔴立刻可用，并承接暗号直接进入对应离线工具。
---

# 周期精选与偏好记录及三位编号暗号（`quceku-brief`）

替用户做减法：把噪音直接标绿放心忽略，把真正影响经营的动作标红并接到现成工具。

## 执行步骤

1. 拉取内参（无网自动使用内置离线兜底，并按 `~/.quceku/profile/preferences.json` 过滤已点“没用”的类目）：
   ```bash
   quceku brief
   ```
   若用户指定本地文件或自定义地址，传入 `--source <url|file>`。
2. 记录用户轻反馈（写入 `~/.quceku/profile/preferences.json`）：
   - 跟我有关：`quceku brief --useful <主题或ID>`
   - 对我没用：`quceku brief --ignore <主题或ID>`
3. 当用户输入三位编号暗号 `108`–`114` 时：
   ```bash
   quceku <编号>
   ```
   向用户清晰提供两个选项：
   - 选项 1：零数据先生成/打开虚构「禾木居家旗舰店」脱敏样板 HTML（`quceku try <编号> --sample`）；
   - 选项 2：传入本机表格直接运行对应离线引擎。
