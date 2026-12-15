---
title: "电商运营诊断 Skill v1.8.0 · 含运营助手「张发财」"
summary: "一条工作流走完主图 → 详情页 → 人群 → 数据 → 运营策略五段全链路诊断；硬纪律约束无真实数据不硬给结论、不编百分比、不预测业绩，附「张发财」六槽位决策卡。"
scene: "投流转化"
roles: ["ops","design"]
readiness: "live"
platforms:
  - "淘天/阿里妈妈"
  - "抖店/千川"
  - "拼多多"
  - "小红书/聚光"
agents:
  - "Claude Code"
  - "Codex"
  - "Kimi / 网页版"
flowIn: "主图与详情页截图 + 真实客群占比（带来源）+ 流量/客群/SKU 三联表"
flowOut: "五段可溯源诊断结论 + 优先级运营动作清单 + 六槽位决策卡（建议/不建议/暂缓/需要补数）"
installCmd: "npx github:zhangfac-888/ec-ops-diagnosis"
repoUrl: "https://github.com/zhangfac-888/ec-ops-diagnosis"
license: "CC BY-NC 4.0"
tier: "free"
tierLabel: "开源免费"
featuredRank: 1
roleLevel: "在职提效 · 全职级通用"
timeSaved: "人工拼表+AI泛泛而谈 2 小时 → 5 段有据可查决策卡 15 分钟"
goodFit:
  - "需要快速给主力款做全链路体检、周一早会拿得出带数据归因结论的一线电商运营与操盘手"
  - "受够通用 AI 拍脑袋编数字、希望每条建议都有来源标注与补数边界的团队"
  - "使用 Claude Code / Codex，或仅用 Kimi / 豆包 / Claude 网页版粘贴提示词的运营"
notFor:
  - "只发商品链接让 AI 自动抓取页面（电商平台普遍有反爬与登录墙，本工具坚持用截图与导出表保真）"
  - "期待 AI 承诺“改完必涨 X% 转化率或预测 GMV 涨幅”的场景"
  - "将本 Skill 打包成付费课程、付费社群权益或代运营商业交付物出售（违反 CC BY-NC 4.0）"
relatedIds:
  - "articles/qianchuan-juguang-review-sop"
  - "articles/pdp-first-three-screens"
  - "articles/high-return-profit-stop-bleeding"
tags:
  - "全链路诊断"
  - "主图诊断"
  - "详情页"
  - "决策卡"
  - "开源免费"
updatedAt: "2026-12-13"
---

## 一、核心工程纪律：为什么它跟通用 AI 提示词不同

一线电商运营最怕的不是 AI 不会写，而是 AI 在缺数据时“顺嘴编出一套看似很有道理的诊断”。`ec-ops-diagnosis` 把电商运营最高频的五件事串成一条统一纪律的诊断工作流：

**第 0 段（真实数据采集）→ ① 主图情境诊断 → ② 详情页五维诊断 → ③ 人群障碍验证 → ④ 流量/客群/SKU 三联表数据分析 → ⑤ 综合运营策略**

- **硬红线约束**：没有真实数据不硬给结论，全程**不编百分比、不预测转化率/GMV 涨幅、每条结论必标 `[数据]` 或 `[推断]` 来源**；缺数据时主动降级标注，列出「当前判断不了的」清单。
- **前段喂后段**：不再把五件事拆成五个孤岛——例如人群验证引擎内置八大人群原型卡片，挖出的“最致命购买障碍”会直接传入详情页架构师作为前三屏修改优先级。
- **确定性数据引擎**：数据分析段由确定性规则先算出黑洞渠道、死流量人群与王者 SKU 等 Flag，AI 只做定性解读，不瞎改数字。
- **自进化（判例制）与复诊收敛**：每次诊断把“是非判例”存入本地 `data/经验库.md`，等你回填真实结果后再由 `[推断]` 升级为 `[数据]`；整改后复诊只看 delta，收敛即停、最多 3 轮不空转。

## 二、v1.8.0 新增：症状分诊、诊断存档与「张发财」角色层

- **症状分诊**：不需要背流程名，直接说“最近转化掉了”“主图点击低”，路由自动送进对应诊断段。
- **诊断存档 + 回填催收**：单店诊断快照落盘至 `data/诊断存档/`，方便下次复诊对照复核。
- **附带 `AGENT.md`（电商运营助手·张发财）**：诊断官 + 执行教练实例层，支持 **问诊 / 决策 / 复盘** 三模式与哨兵校验，所有结论落成统一**六槽位决策卡**（结论严格四选一：**建议 / 不建议 / 暂缓 / 需要补数**），数据不够强制触发「需要补数」，绝不骑墙和稀泥。装完后对 AI 说「读 `AGENT.md`，以张发财角色工作」即可启用。

## 三、多种安装与零门槛用法（取自真实 README）

### 1. npx 一行安装（推荐 · Windows / macOS / Linux 通用，需 Node ≥ 16.7）

```bash
npx github:zhangfac-888/ec-ops-diagnosis
```

会自动覆盖安装至 `~/.claude/skills/电商运营诊断/` 并清理旧版本残留；可追加 `--dry-run` 先预览文件清单。

### 2. 无 Node 环境：PowerShell / Shell 一行安装

- **Windows（PowerShell）**：

```powershell
irm https://raw.githubusercontent.com/zhangfac-888/ec-ops-diagnosis/main/install-remote.ps1 | iex
```

- **macOS / Linux**：

```bash
curl -fsSL https://raw.githubusercontent.com/zhangfac-888/ec-ops-diagnosis/main/install-remote.sh | bash
```

装完重启 Claude Code，直接说「跑电商运营诊断」或「给我的产品做体检」即可触发。

### 3. 不会用终端？Kimi / Claude 网页版 / 豆包也能跑

1. 在 GitHub 仓库下载并解压整个文件夹。
2. 将根目录 `SKILL.md` 全文粘贴为系统提示词，或直接上传 `SKILL.md` 文件。
3. 走到具体某一段诊断时，按路由表将对应的 `子技能/`（如 `子技能/人群验证引擎/SKILL.md`）或 `references/` 文件一并上传，再贴入主图/详情页截图与后台导出表即可（切记发截图与文字，不要只丢商品链接）。

## 四、目录结构与许可说明

- 核心文件：`SKILL.md`（总编排入口）、`AGENT.md`（张发财角色层）、`agents/openai.yaml`（Codex / 扣子唤起）、`references/`（真实数据采集、认知 OS、数据分析、运营策略、渠道与人群速查）、`子技能/`（主图情境诊断、详情页架构师、人群验证引擎）、`data/`（经验库与诊断存档模板）。
- 许可协议：**CC BY-NC 4.0（署名-非商业性使用）**。个人运营免费使用、学习与二次改编（须署名作者「张发财」），禁止打包为付费课程/社群权益或代运营交付物商用。
