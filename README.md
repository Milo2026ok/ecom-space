# 电商策库 · `ecom-space`

> 线上预览地址：**[https://milo2026ok.github.io/ecom-space/](https://milo2026ok.github.io/ecom-space/)**

面向一线打工电商运营的个人效率武器库（Astro 静态站 · `anthropic-editorial-web` 暖纸衬线研究期刊美学）。

- **站点定位**：把一线电商运营验证过的工程级 AI Skill（含三大真实旗舰：`ec-ops-diagnosis v1.8.0`、`job-hunter-ops`、`Personal Memory MCP`）、带公式高频经营测算表、一线实盘复盘、职场救命包（Playbooks）与飞书资料库 3.0 常青精华整合在同一张冷静克制的数字书桌上，支持按权限（`开源免费 / Pro 专享`）、平台与业务场景实时检索。
- **飞书资料库 3.0 融合原则**：不做整库搬运（旧资料库大量玩法已过时），仅通过 `src/data/feishu-curated.ts` 配置化维护**跨周期常青精华**，并在 `/wiki` 专页提供精选列表 + 按需展开的飞书原页内嵌预览与新窗口打开兜底。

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

# 5. GitHub Pages 子路径构建与预览
ASTRO_BASE="/ecom-space" npm run build
ASTRO_BASE="/ecom-space" npm run preview
```

---

## 如何替换收款 / 联系二维码与微信号

全站「解锁 Pro / 早鸟买断 ¥99 / 开通年度 ¥199」弹窗的联系配置已集中抽离在 [`src/data/site-config.ts`](src/data/site-config.ts)，只需 1 分钟即可替换为你自己的真实微信与收款码：

1. 将你的微信二维码或收款码图片放入 `public/images/wechat-qr.png`（支持 `.png` / `.jpg` / `.webp`）。
2. 打开 `src/data/site-config.ts`，修改 `SITE_CONFIG` 中的以下字段：

```ts
export const SITE_CONFIG = {
  version: 'v2026.12',
  releaseLabel: 'V2026.12',
  wechatId: '你的真实微信号',
  qrImageUrl: '/images/wechat-qr.png', // 留空则显示默认占位框；填路径自动兼容子路径
  feishuSubscribeUrl: '你的飞书成员订阅或知识库链接',
  earlyBirdPrice: 99,
  yearlyPrice: 199,
  lifetimeOriginalPrice: 299,
  earlyBirdNoteCode: '电商策库早鸟99',
  yearlyNoteCode: '电商策库年度199',
  notice: '修改为你自己的交付说明...',
  ...
};
```

3. 运行 `npm run check` 与 `ASTRO_BASE="/ecom-space" npm run build` 校验无误后推送到 `main`，GitHub Pages 会自动更新线上弹窗。

---

## 项目目录与内容维护

```text
src/
├── content.config.ts          # Astro Content Collections Schema（含 tier/featuredRank/roleLevel/timeSaved）
├── content/
│   ├── skills/                # 实战 Skill（含 3 大真工程旗舰 + 6 篇实战 Skill）
│   ├── sheets/                # 表格模型（6 套带微缩预览与公式口径）
│   ├── articles/              # 深度实盘文章（6 篇，含适用职级标注）
│   └── playbooks/             # 3 套上班高频救命包（周一早会 / 新品冷启动 / 跳槽涨薪）
├── data/
│   ├── site-config.ts         # 定价、早鸟通栏、Pro 弹窗二维码/微信号、Changelog、FAQ 集中配置
│   └── feishu-curated.ts      # 飞书资料库 3.0「常青精华摘录」配置
├── components/                # Header / Footer / ProModal / MicroTable / ResourceDrawer 等组件
├── layouts/                   # BaseLayout（含暖浅/暖暗主题持久化、Pro 弹窗与 Toast）
├── styles/                    # tokens.css / global.css / markdown.css
└── pages/                     # /、/skills/[slug]、/sheets/[slug]、/articles/[slug]、/playbooks/[slug]、/wiki、/submit
```

### 1. 如何新增实战 Skill / 表格模型 / 深度文章

1. 在对应目录新建 `.md` 文件（文件名即为页面 URL slug）：
   - Skill：`src/content/skills/<slug>.md`
   - 表格：`src/content/sheets/<slug>.md`
   - 文章：`src/content/articles/<slug>.md`
   - 救命包：`src/content/playbooks/<slug>.md`
2. 按 `src/content.config.ts`（或访问站点 `/submit` 页面复制模板）填写 Frontmatter，并注明 `tier: "free" | "pro"`、`roleLevel` 与 `timeSaved`。
3. 运行 `npm run check && ASTRO_BASE="/ecom-space" npm run build` 确认 Schema 校验与静态路由全部通过。

### 2. 如何维护飞书资料库「常青精华」列表

直接编辑 `src/data/feishu-curated.ts`：

- **隐藏某条**：把对应项的 `enabled` 改为 `false`，无需删除对象；
- **替换具体子文档链接**：修改对应项的 `url` 字段即可；
- **新增常青模块**：按 `FeishuCuratedItem` 接口向 `feishuCuratedItems` 数组追加一条，并标明 `access: 'public' | 'member'`。

---

## 部署指南

### 部署到 GitHub Pages（已配置自动部署）

仓库已内置 [`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml)，每次推送至 `main` 分支（或手动触发 `workflow_dispatch`）时自动使用 `ASTRO_BASE=/ecom-space` 构建并部署到 `https://milo2026ok.github.io/ecom-space/`。

---

## 许可说明

站点源码采用 MIT License（`ec-ops-diagnosis`、`personal-memory`、`job-hunter-ops` 等外部或 Pro 旗舰项目遵循各自独立协议）· 仓库地址：[https://github.com/Milo2026ok/ecom-space](https://github.com/Milo2026ok/ecom-space)
