---
name: quceku-library
description: 趣策库本地网页存档、导入转离线 PDF 与本机个人文章 MCP 调用技能。当用户想把公开文章链接或浏览器另存 HTML/Markdown 归档到本机、导出 PDF、挂载个人笔记目录，或通过 MCP 检索和保存本机文章时触发。
---

# 本地知识存档与个人文章目录（`quceku-library`）

把分散在网页和电脑里的好文章收进你自己的 `~/.quceku/library/`，全程 100% 本机运行，不上传云端、不绕过网站登录墙。

## 常用操作流程

### 1. 归档公开网页链接（带 0-Token 离线暖纸排版与可选 PDF）
```bash
quceku clip <url> --tags 电商,复盘 --category 深度阅读 --pdf
```
- 仅抓取合法公开的 `http://` / `https://` 网页；遇登录墙、付费墙、验证码或 401/403/429 限制时直接合规降级，提示改用下方本机文件导入。
- 自动清洗冗余脚本与侧边栏，生成带 YAML frontmatter 的 `article.md`、内嵌 0-Token 暖纸陶土 SVG 封面的 `article.html`，以及可选离线 `article.pdf`。

### 2. 本机文件或剪贴板正文导入（一等公民入口）
```bash
quceku save --file <浏览器另存HTML或Markdown或TXT> --tags 运营 --pdf
quceku save --stdin --title "会议复盘笔记" --category 个人笔记
```
当目标站点需要登录或有访问保护时，引导用户直接用浏览器「网页另存为 HTML」或复制正文后运行 `quceku save` 归档。

### 3. 挂载本机个人文章目录（只读扫描，绝不修改原文件）
```bash
quceku folder add <本机笔记目录>
quceku folder list
quceku folder scan
```

### 4. 检索、阅读与多格式导出
```bash
quceku library list
quceku library search "<关键词>"
quceku library show <文章ID>
quceku library export <文章ID> --format pdf --out ./output.pdf
```
若本机未安装 Edge/Chrome 浏览器，主归档仍完整成功，直接打开 `article.html` 点击「打印 / 另存为 PDF」即可。

### 5. 通过本机 MCP 供 AI 助手调用
启动或打印 MCP 配置：
```bash
quceku mcp --print-config --target workbuddy
```
已注册的本机文章类 MCP 工具：
- `quceku_search_library`：跨 `~/.quceku/library/` 与授权本机目录检索
- `quceku_read_article`：按文章 ID 或授权目录路径分段读取（严格边界校验，拒绝路径穿越与敏感文件）
- `quceku_save_local_note`：将整理好的 Markdown 笔记直接存入本机知识库
