# 趣策库 Agent Skills（`quceku-skills`）

面向电商运营与普通职场人的本机离线工具与降噪内参 Skill 套件。原始店铺表格 100% 在本机解析，不上传任何店铺数据；生成的离线看板为单文件 HTML，零外部依赖，双击断网可开。

## 包含的 5 个 Skill

| Skill | 触发暗号 | 用途 |
|---|---|---|
| `quceku` | `/quceku` | 总调度：按你当前卡住的场景直接路由到对应工具 |
| `quceku-brief` | `/quceku-brief`、`108–114` | 每周降噪判定与三位编号暗号入口 |
| `quceku-ops-board` | `108` | 日销 + 推广异常诊断轻量离线看板（缺退货表绝不估算） |
| `quceku-sku-margin` | `109` | SKU 真实毛利与越价/破价体检器 |
| `quceku-return-pxi` | `110` | 退货差评与体验分（PXI）四类止血归因 + 三端改错单 |

## 多办公助手一键安装

### WorkBuddy（腾讯）
```bash
quceku install --target workbuddy
```
安装位置：`~/.codebuddy/skills/quceku*/SKILL.md`

### 豆包办公（字节）
```bash
quceku install --target doubao
```
安装位置：`~/.agents/skills/quceku*/SKILL.md`

### 千问办公（阿里）
```bash
quceku install --target qwen
```
安装位置：`~/.qwenworkcn/skills/quceku*/SKILL.md`

### 一次性安装到全部已支持目标
```bash
quceku install --target all
```

### 通用 `skills` CLI 与 Claude Code 插件市场
```bash
npx -y skills add Milo2026ok/quceku-skills -g --all
```
如从本地源码安装，请在克隆仓库根目录执行：
```bash
npx -y skills add ./skills-public
```
或在 Claude Code 中加载本目录下的 `.claude-plugin/marketplace.json`。

## 非技术用户兜底：复制一句话发给你的 AI 办公助手

```text
请帮我安装趣策库公开 Skills：把 skills-public/skills/ 下的 quceku、quceku-brief、quceku-ops-board、quceku-sku-margin、quceku-return-pxi 复制到我当前办公助手的 skills 目录，并保持 ~/.quceku/ 个人档案完全不动。装完帮我运行一次 quceku doctor 检查结果。
```

## 本机档案与隐私承诺

所有个人配置、列名记忆、毛利/退货红线与历史离线看板都保存在 `~/.quceku/`。重装或升级 Skill 时只更新 Skill 文件，绝不覆盖或清空你的档案与快照。详见 [archive-contract.md](./shared/references/archive-contract.md)。
