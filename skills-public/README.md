# 趣策库 Agent Skills（`quceku-skills`）

面向职场人与电商运营的本机优先知识存档、个人文章 MCP 服务、离线知识图谱与实用工具库 Skill 套件。原始文章、个人目录与店铺表格 100% 留在本机 `~/.quceku/`，不上传云端；生成的离线阅读页、知识图谱与诊断看板均为单文件 HTML，零外部依赖，双击断网可开。

## 包含的 7 个 Skill

| Skill | 触发方式 / 暗号 | 用途 |
|---|---|---|
| `quceku` | `/quceku` | 总调度：按你当前需求直接路由到对应本机工具或知识库能力 |
| `quceku-library` | `/quceku-library` | 本地网页归档、浏览器另存 HTML/MD 导入转离线 PDF、本机个人文章目录与 MCP 调用 |
| `quceku-graph` | `/quceku-graph` | 本机个人知识积累与方向图谱（零焦虑打分）、PM v1 记忆导入导出与实用小工具 |
| `quceku-brief` | `/quceku-brief`、`108–114` | 每周降噪判定与三位编号暗号入口 |
| `quceku-ops-board` | `108` | 日销 + 推广异常诊断轻量离线看板（缺退货表绝不估算） |
| `quceku-sku-margin` | `109` | SKU 真实毛利与越价/破价体检器 |
| `quceku-return-pxi` | `110` | 退货差评与体验分（PXI）四类止血归因 + 三端改错单 |

## 多办公助手一键安装

### WorkBuddy（腾讯）
```bash
quceku install --target workbuddy
quceku mcp --print-config --target workbuddy
```
Skill 目录：`~/.codebuddy/skills/quceku*/SKILL.md`

### 豆包办公（字节）
```bash
quceku install --target doubao
quceku mcp --print-config --target doubao
```
Skill 目录：`~/.agents/skills/quceku*/SKILL.md`

### 千问办公（阿里）
```bash
quceku install --target qwen
quceku mcp --print-config --target qwen
```
Skill 目录：`~/.qwenworkcn/skills/quceku*/SKILL.md`

### Claude Code / Codex 与通用 `skills` CLI
```bash
npx -y skills add Milo2026ok/quceku-skills -g --all
quceku mcp --print-config --target claude
quceku mcp --print-config --target codex
```
如从本地源码安装，请在克隆仓库根目录执行：
```bash
npx -y skills add ./skills-public
```
或在 Claude Code 中加载本目录下的 `.claude-plugin/marketplace.json`。

### 一次性同步到全部已支持目标
```bash
quceku install --target all
```

## 非技术用户兜底：复制一句话发给你的 AI 办公助手

```text
请帮我安装趣策库公开 Skills 并配置本机 MCP：把 skills-public/skills/ 下的 quceku、quceku-library、quceku-graph、quceku-brief、quceku-ops-board、quceku-sku-margin、quceku-return-pxi 复制到我当前办公助手的 skills 目录，保持 ~/.quceku/ 个人档案完全不动；再用 quceku mcp --print-config 帮我配好本机文章与图谱 MCP，装完运行一次 quceku doctor 检查结果。
```

## 本机档案与隐私承诺

所有个人文章归档、目录挂载清单、记忆图谱、红线阈值与历史离线看板都保存在 `~/.quceku/`。重装、升级或会员到期绝不覆盖或清空你的档案与知识库。详见 [archive-contract.md](./shared/references/archive-contract.md)。
