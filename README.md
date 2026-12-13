# 电商策库 · `ecom-space`

> 线上预览地址：**[https://milo2026ok.github.io/ecom-space/](https://milo2026ok.github.io/ecom-space/)**

面向国内电商操盘手与 AI Agent 的开源实战工作台（Astro 静态站 · 方案 A 暖灰极简数字书房）。

- **站点定位**：把国内电商一线验证过的「开源 Skill」「实战表格模板」「深度方法论文章」与「场景实战包（Playbooks）」整合在同一张清晰克制的数字书桌上，支持按平台（`抖店/千川`、`淘天/阿里妈妈`、`小红书/聚光`、`拼多多`、`视频号/私域`）与业务场景（`选品测款`、`利润财务`、`投流转化`、`视觉详情页`、`库存补货`、`私域复购`）实时检索与右侧抽屉速览。
- **飞书资料库 3.0 融合原则**：不做整库搬运（旧资料库大量玩法已过时），仅通过 `src/data/feishu-curated.ts` 配置化维护**常青精华摘录**，并在 `/wiki` 专页提供精选卡片 + 可按需展开的飞书原页内嵌预览（iframe）与新窗口打开兜底。

---

## 本地开发与构建

要求 Node.js >= 20。

```bash
# 1. 安装依赖
npm install

# 2. 启动本地开发服务器（默认 http://localhost:4321）
npm run dev

# 3. 类型与 Astro 模板静态检查
npm run check

# 4. 生产静态构建（产物输出至 dist/）
npm run build

# 5. 本地预览生产构建结果
npm run preview
```

---

## 项目目录与内容维护

```text
src/
├── content.config.ts          # Astro Content Collections Schema 定义
├── content/
│   ├── skills/                # 开源 Skill（6 篇种子内容，新增 .md 自动上线）
│   ├── sheets/                # 实战表格模板（6 套种子内容，支持微缩表红绿高亮）
│   ├── articles/              # 精选深度文章（6 篇种子内容）
│   └── playbooks/             # 场景实战包（3 套种子内容，串联 文章+表格+Skill）
├── data/
│   └── feishu-curated.ts      # 飞书资料库 3.0「常青精华摘录」配置（可随时开关/增删）
├── components/                # Header / Footer / MicroTable / ResourceDrawer 等组件
├── layouts/                   # BaseLayout（含暖浅/暖暗主题持久化与 Toast）
├── styles/                    # tokens.css / global.css / markdown.css
└── pages/                     # /、/skills/[slug]、/sheets/[slug]、/articles/[slug]、/playbooks/[slug]、/wiki、/submit
```

### 1. 如何新增开源 Skill / 表格模板 / 精选文章

1. 在对应目录新建 `.md` 文件（文件名即为页面 URL slug）：
   - Skill：`src/content/skills/<slug>.md`
   - 表格：`src/content/sheets/<slug>.md`
   - 文章：`src/content/articles/<slug>.md`
   - 实战包：`src/content/playbooks/<slug>.md`
2. 按 `src/content.config.ts`（或访问站点 `/submit` 页面复制模板）填写 Frontmatter。
3. 运行 `npm run check && npm run build` 确认 Schema 校验与静态路由全部通过，提交 PR 即可。

### 2. 如何维护飞书资料库「常青精华」列表

直接编辑 `src/data/feishu-curated.ts`：

- **隐藏某条**：把对应项的 `enabled` 改为 `false`，无需删除对象；
- **替换具体子文档链接**：修改对应项的 `url` 字段即可；
- **新增常青模块**：按 `FeishuCuratedItem` 接口向 `feishuCuratedItems` 数组追加一条，并标明 `access: 'public' | 'member'`。

---

## 部署指南

### 部署到 Cloudflare Pages（推荐）

1. 登录 Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → 关联 GitHub 仓库 `Milo2026ok/ecom-space`。
2. 构建配置：
   - **Framework preset**: `Astro`
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
   - 环境变量（可选）：`SITE_URL=https://你的域名`
3. 推送到 `main` 分支即自动触发构建与全球 CDN 发布。

### 部署到 GitHub Pages（已配置自动部署）

仓库已内置 [`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml)，每次推送至 `main` 分支（或手动触发 `workflow_dispatch`）时自动使用 `ASTRO_BASE=/ecom-space` 构建并部署到 `https://milo2026ok.github.io/ecom-space/`。

如需在本地复现子路径构建与预览（全站路由已内置 `withBase()` 适配）：

```bash
ASTRO_BASE="/ecom-space" npm run build
ASTRO_BASE="/ecom-space" npm run preview
```

---

## 开源协议

MIT License · 仓库地址：[https://github.com/Milo2026ok/ecom-space](https://github.com/Milo2026ok/ecom-space)
