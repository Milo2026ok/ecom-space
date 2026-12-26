# quceku-cli

趣策库（[quceku.app](https://quceku.app)）本机优先 CLI、标准 stdio MCP 服务器、本地网页/文档存档转 PDF 工具，以及纯离线个人知识记忆图谱引擎。

- **100% 本机运行**：原始文章、个人目录、表格与记忆索引全部留在本机 `~/.quceku/`，绝不强制上传云端。
- **零重型依赖**：纯 Node.js（Node ≥ 20，ESM），零原生编译依赖、零 Python 依赖、不捆绑数百 MB 浏览器二进制。
- **合规守信**：严禁绕过登录墙、付费墙或验证码；升级与会员到期绝不覆盖或删除 `~/.quceku/` 个人档案。

## 快速安装

```bash
npm install -g quceku-cli
quceku doctor
```

或同步公开 Agent Skills 到常用办公助手（WorkBuddy / 豆包办公 / 千问办公 / Claude Code）：

```bash
quceku install --target all
```

## 核心命令速查

### 1. 本地网页存档、导入与离线 PDF 导出

```bash
# 归档公开网页（内置 SSRF 防护与登录墙合规降级，生成 0-Token 离线暖纸封面与排版页）
quceku clip https://example.com/article --tags 电商,复盘 --category 深度阅读 --pdf

# 一等公民本机导入（支持浏览器「网页另存为 HTML」、Markdown、纯文本或 stdin）
quceku save --file ./saved-page.html --tags 运营 --pdf
cat note.md | quceku save --stdin --title "复盘笔记" --tags 复盘

# 检索、查看与导出
quceku library list
quceku library search "体验分"
quceku library show <id>
quceku library export <id> --format pdf --out ./article.pdf
```

### 2. 本机个人文章目录（只读挂载）

```bash
quceku folder add ~/Documents/my-notes
quceku folder list
quceku folder scan --json
quceku folder remove ~/Documents/my-notes
```

### 3. 标准 stdio MCP 服务器（供本机 Agent 调用）

```bash
# 启动 stdio JSON-RPC 2.0 MCP 服务（日志仅输出至 stderr）
quceku mcp

# 打印指定客户端的标准 MCP 配置 JSON 片段
quceku mcp --print-config --target workbuddy
quceku mcp --print-config --target doubao
quceku mcp --print-config --target qwen
quceku mcp --print-config --target claude
quceku mcp --print-config --target codex
```

内置 6 个最小权限确定性 MCP Tools：
1. `quceku_search_library`：跨 `~/.quceku/library/` 与授权本机目录检索
2. `quceku_read_article`：按文章 ID 或授权目录路径分段读取（严格 `realpath` 越界防护）
3. `quceku_save_local_note`：将整理好的 Markdown 笔记写入本机知识库与记忆流
4. `quceku_query_graph`：查询沉淀主题权重、周度趋势、客观观察与显式偏好
5. `quceku_list_tools`：列出内置纯计算工具与已确认本机白名单工具
6. `quceku_run_tool`：运行内置确定性工具或经用户显式确认的只读本机工具

### 4. 纯离线记忆引擎与个人认知积累图谱

```bash
# 生成 0 外部 CDN 暖纸+陶土交互式单文件 HTML 图谱
quceku graph --weeks 12 --out ./my-graph.html

# 导入/导出 PM v1 兼容记忆快照
quceku pm export --format json --out ./pm-backup.json
quceku pm export --format md --out ./pm-summary.md
quceku pm import ./pm-backup.json
```

### 5. 声明式实用小工具与白名单

```bash
quceku tools list
quceku tools run roi-calculator --input '{"price":129,"cost":48,"feeRate":0.05,"commissionRate":0.1}'
quceku tools allow my-tool --command /usr/bin/wc --pattern "^-l$" --desc "统计行数" --confirm
```

### 6. 电商实战离线引擎与降噪内参

```bash
quceku brief
quceku 108 --sample
quceku run ops-board --sycm <商品日报> --wxt <万相台报表> [--returns <退货明细>]
quceku run sku-margin --input <SKU核价表>
quceku run return-pxi --input <退货明细表>
quceku archive summary --mode portable
```

## 本机档案目录（`~/.quceku/`）

- `config.json`：默认配置与授权本机文章目录清单
- `profile/`：列名映射、红线阈值与降噪偏好（升级绝不覆盖）
- `library/`：本地归档文章（`meta.json` / `article.md` / `article.html` / 可选 `article.pdf`）与原子 `index.json`
- `pm/store/`：本机事件流 `events.jsonl`、`memories.json` 与可重建 `graph-index.json`
- `graphs/`：离线单文件交互式图谱归档
- `snapshots/`：历史离线分析看板快照
- `tools-whitelist.json`：经用户显式确认的本机工具白名单
