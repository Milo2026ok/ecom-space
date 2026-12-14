---
title: "Personal Memory · 本机 AI 持久记忆库（MCP）"
summary: "Windows x64 本机隐私 AI 记忆服务（127.0.0.1:8765）：程序、网页、记忆库与密钥全留本机不传云端，通过 MCP 接入 AI 客户端，把店铺历史复盘、业务口径与个人履历沉淀为可检索资产。"
scene: "求职提效"
roles: ["ops","anchor","design","finance","cs"]
readiness: "live"
platforms:
  - "全平台/本机"
agents:
  - "Claude Code"
  - "MCP Client"
  - "DeepSeek Harness"
flowIn: "历史店铺复盘口径、单品财务底稿、个人项目履历与过往决策记录"
flowOut: "本机只读 MCP 记忆检索 + 本地网页审核台（127.0.0.1:8765）+ 跨会话免重复解释"
repoUrl: "https://github.com/zhangfac-888/personal-memory"
license: "Windows x64 预览快照"
tier: "free"
tierLabel: "开源预览"
featuredRank: 3
roleLevel: "个人效率底座 · 长期复用"
timeSaved: "每次开新对话重复贴背景 20 分钟 → 本机 MCP 自动检索历史上下文"
goodFit:
  - "每天在多个会话、不同模型间切换做电商复盘或改简历，厌倦反复粘贴背景资料的运营"
  - "对店铺利润数据、SKU 口径与个人履历高度敏感、不愿把核心上下文托管到陌生云端的用户"
  - "使用 Windows 11 x64，希望双击安装而非手工配 Python/Node 环境的个人效率进阶者"
notFor:
  - "macOS / Linux 环境（当前分享预览版首版仅面向 Windows 11 x64）"
  - "期望多台设备云端实时同步的团队协作知识库（本工具刻意坚持纯本机架构）"
  - "未看清功能边界就误以为“本地零成本自带云端大模型提炼”（AI 提炼需自备 DeepSeek API Key）"
relatedIds:
  - "skills/ec-ops-diagnosis"
  - "skills/job-hunter-ops"
  - "articles/qianchuan-juguang-review-sop"
tags:
  - "本机MCP"
  - "隐私记忆库"
  - "Windows"
  - "上下文复用"
  - "开源预览"
updatedAt: "2026-12-13"
---

## 一、为什么打工运营需要一块“属于自己电脑的记忆硬盘”

做电商运营最常遇到的隐形时间黑洞，是每次新开一个 AI 对话都要重新解释一遍背景：我们店铺客单价多少、退货率口径怎么算、主力 SKU 去年双 11 踩过什么坑、我个人简历里哪三个项目最能打……更现实的是，**店铺真实账本与个人跳槽履历，本来就不该随便传到云端第三方记忆服务里。**

`Personal Memory` 把 AI 助手用过的上下文留在你自己的 Windows 电脑里，下次按需检索，换模型、换会话都不用从头解释：

- **纯本机运行**：程序、管理网页、记忆库（schema 16）与管理密钥全部存在本机（`%LOCALAPPDATA%\PersonalMemoryShare\`），服务监听 `http://127.0.0.1:8765/`。
- **只读 MCP 安全边界**：获得授权的 AI 客户端通过 MCP 检索你审核通过的正式记忆；读到的内容只是历史资料，不是对 Agent 的执行授权，且只读客户端无法绕过你直接篡改正式库。
- **零环境折腾安装**：下载 Releases 里的 `Personal-Memory-Windows-x64-preview.zip`，解压后双击 **`一键安装.cmd`** 即可自动准备锁定依赖并打开本地管理台，不需要提前装 Python、uv 或 Node。

## 二、免费能力与按需开通边界（透明公开）

本项目在 README 中明确划清了免费本机能力与可选进阶能力的边界，绝不模糊宣传：

| 功能模块 | 安装后状态与边界说明 |
| --- | --- |
| **本地网页、手动记录、关键词搜索** | **立即可用，完全免费**，无需任何大模型 API Key |
| **AI 客户端连接（MCP）** | 双击 `Connect-Agents.cmd` 选择客户端，或使用仓库内置 DSH 插件接入 |
| **AI 自动提炼** | 可选；需自备 DeepSeek API Key（`Configure-Key.cmd`），开启后所选文本会发往 DeepSeek 并产生对应费用 |
| **本机语义检索** | 可选；另需本地 Ollama 与符合校验的 BGE-M3 向量模型，缺失时不虚报就绪 |
| **自动采集** | 默认关闭，避免未经确认自动抓取对话 |

## 三、电商运营的 3 个高频复用场景

1. **沉淀店铺经营口径**：把核心 SKU 的保本 ROI、高退货预警线、平台禁用词与历次大促踩坑记入本机库，下次跑 `ec-ops-diagnosis` 诊断时直接调用历史对照。
2. **跨会话积累个人作品集**：把每次成功止血、推爆款、降退货的真实数据与决策过程留存为正式记忆，跳槽季写述职报告或配合 `job-hunter-ops` 审定简历亮点时一键调取。
3. **本机命令行快速管理**：随包附带 `PM.cmd` 与 `pm_admin.py`，支持 `search`、`projects`、`create`、`approve`、`archive` 等受控命令，且写入默认先进候选池审核，只有显式确认才会生效。

## 四、获取与安装方式

1. 前往公开仓库 Releases 页面下载 **`Personal-Memory-Windows-x64-preview.zip`**（请下载打包好的预览压缩包，不要直接下载 GitHub 自动生成的 Source code）。
2. 右键压缩包全部解压后，双击 **`一键安装.cmd`** 按提示确认。
3. 安装完成后浏览器自动打开 **`http://127.0.0.1:8765/`**，粘贴自动生成的本地管理密钥登录即可开始使用；也可把仓库链接与 `install.md` 交给 AI 按预检与只读校验 `verify.ps1` 协助安装。

> 提示：当前为 Windows 11 x64 公开分享预览快照，包含完整 `package-manifest.json` 与 `SHA256SUMS.txt` 校验清单；公开可见不代表授予商业再分发许可。
