# 电商策库 · `ecom-space`

> 线上预览地址：**[https://milo2026ok.github.io/ecom-space/](https://milo2026ok.github.io/ecom-space/)**

面向电商 **5 大一线岗位** 的六公理实战武器库（Astro 静态站 · `anthropic-editorial-web` 暖纸衬线研究期刊美学）。

---

## 一、核心架构：五岗平权分仓与六公理真货门禁

### 1. 五岗平权工作台（`src/data/roles.ts`）

电商策库拒绝把运营以外的岗位降格为附属标签，而是为 5 个一线岗位设立**平等独立的工作台路由**：

| 序号 | 岗位名称 | 独立路由 | 当前状态 |
| --- | --- | --- | --- |
| `01` | **电商运营** | `/roles/ops/` | `已上线`（含 `ec-ops-diagnosis`、`job-hunter-ops`、`Personal Memory` 及运营口径示范） |
| `02` | **主播 / 场控** | `/roles/anchor/` | `六公理打磨中 · 早鸟锁定`（含全岗通用真货 + 专岗六公理门禁与路线图） |
| `03` | **美工 / 视觉** | `/roles/design/` | `六公理打磨中 · 早鸟锁定`（含全岗通用真货 + 主图/详情前两段协同 + 专岗路线图） |
| `04` | **电商财务** | `/roles/finance/` | `六公理打磨中 · 早鸟锁定`（含全岗通用真货 + 利润口径示范 + 财务对账路线图） |
| `05` | **客服 / 售后** | `/roles/cs/` | `六公理打磨中 · 早鸟锁定`（含全岗通用真货 + 私域口径示范 + 客服聚类路线图） |

### 2. 六公理准入标准与「真货与沉默公理」

每项工具被标注为 `readiness: "live"`（**真货已上线**）前，必须通过六条门禁：

`01 可获取` → `02 可观察` → `03 可分解` → `04 可描述` → `05 可复用` → `06 复用结果可评价`

- **真货已上线（`live`）**：仅标注在经实盘验证的 3 个真实工程项目（`ec-ops-diagnosis`、`job-hunter-ops`、`personal-memory`）。
- **口径示范 · 待替换实盘原件（`blueprint`）**：早期 MVP 整理的表格与文章均坦诚标示为口径示范，绝不拿示例文件冒充已交付的 Pro 真货。
- **飞书资料库 3.0 免费开源常青摘录（`/wiki/`）**：通过 `src/data/feishu-curated.ts` 仅维护跨周期底层骨架，已剔除过时平台玩法。

---

## 二、卡密解锁与下载闭环（`/unlock/` + `workers/redeem-api/`）

站点完整内置了「扫码/发卡购卡 → 输入卡密验签 → 带时效签名 R2 流式下载」前后端闭环：

1. **双 Tab 暖纸弹窗（`ProModal.astro`）**：
   - Tab 1（扫码购买 / 获取卡密）：二维码占位或真实收款码、微信号/口令一键复制、可选发卡平台直达按钮与购后 3 步说明；
   - Tab 2（已有卡密 · 立即解锁）：直接校验并保存至 `localStorage`，一键进入 `/unlock/` 完整下载中心。
2. **独立卡密解锁页（`/unlock/`）**：
   - 当 `src/data/site-config.ts` 的 `redeemApiUrl` 留空时，页面明确提示处于 **「前端交互演示模式」**，可输入公开测试码 **`DEMO-ECOM-2026`** 体验解锁状态切换、权益展示与「退出/清除本地卡密」（前端绝不含任何真实私有文件或秘密）；
   - 当填入已部署的 Cloudflare Worker 地址后，自动切换为线上 `POST <redeemApiUrl>/api/redeem` 真后端校验。
3. **Cloudflare Workers 真后端模板（[`workers/redeem-api/`](workers/redeem-api/)）**：
   - `src/index.ts`：`POST /api/redeem` 查 KV 校验卡密有效性/过期时间/兑换次数，签发 HMAC-SHA256 过期签名 Token；`GET /api/download?token=...` 流式读取私有 R2 文件；内置 CORS 白名单与单 IP 滑动窗口防爆破限流；
   - `wrangler.toml`：KV + R2 绑定配置模板；
   - `scripts/generate-codes.mjs`：批量生成卡密与 `wrangler kv bulk put` JSON 导入文件；
   - 详细 5 分钟零门槛部署步骤（Cloudflare 免费额度即可跑）请见 [`workers/redeem-api/README.md`](workers/redeem-api/README.md)。

---

## 三、配套服务专区（`/services/`）与集中配置（`src/data/site-config.ts`）

`/services/` 面向运行本库 AI Skill 时遇到海外账号订阅与支付障碍的国内电商从业者，提供与主站完全一致的冷静研究机构级展示，并明确列出**合规与风控红线**（仅协助官方正规渠道与正版外区礼品卡，不售共享黑号，明示密码安全边界与虚拟商品退款边界）。

所有商业化参数、二维码、卡密接口与配套服务清单均集中在 [`src/data/site-config.ts`](src/data/site-config.ts)：

```ts
export const SITE_CONFIG = {
  wechatId: '你的真实微信号',
  qrImageUrl: '/images/wechat-qr.png',       // 放图片到 public/images/，留空则显示编辑部占位框
  cardShopUrl: '',                           // 可选：填入发卡平台购买链接后自动显示直达按钮
  redeemApiUrl: '',                          // 部署 workers/redeem-api/ 后填入 Worker 域名即切换真后端
  demoRedeemCode: 'DEMO-ECOM-2026',          // 演示模式公开测试码
  freePrice: 0,
  earlyBirdPrice: 99,
  yearlyPrice: 199,
  lifetimeOriginalPrice: 299,
  // ...
};
```

如需增改 `/services/` 中的服务类目与合规条款，直接编辑 `src/data/site-config.ts` 中的 `COMPANION_SERVICES` 与 `SERVICE_COMPLIANCE_RULES` 数组即可。

---

## 四、本地开发、校验与构建

要求 Node.js >= 20。

```bash
# 1. 安装依赖
npm install

# 2. 启动本地开发服务器（默认 http://localhost:4321）
npm run dev

# 3. TypeScript 与 Astro 静态模板检查（0 错误 0 警告）
npm run check

# 4. GitHub Pages 子路径构建与预览
ASTRO_BASE="/ecom-space" npm run build
ASTRO_BASE="/ecom-space" npm run preview
```

---

## 五、项目目录一览

```text
├── src/
│   ├── content.config.ts          # Astro Content Collections Schema（含 roles / readiness / tier）
│   ├── content/                   # skills / sheets / articles / playbooks Markdown 内容源
│   ├── data/
│   │   ├── roles.ts               # 五岗平权分仓定义、六公理门禁标准与路线图
│   │   ├── site-config.ts         # 定价、二维码、发卡链接、redeemApiUrl、配套服务与 FAQ 配置
│   │   └── feishu-curated.ts      # 飞书资料库 3.0 免费开源常青摘录配置
│   ├── components/                # Header / Footer / ProModal（双 Tab） / ResourceDrawer 等
│   ├── layouts/                   # BaseLayout（暖浅/暖暗主题持久化、Pro 弹窗与 Toast）
│   ├── styles/                    # tokens.css / global.css / markdown.css（DESIGN.md 规范）
│   └── pages/
│       ├── index.astro            # 首页（三大旗舰 + 五岗矩阵 + 五岗效率代差 + 全量武器库 + 定价）
│       ├── roles/[role].astro     # 5 个平等独立岗位工作台（/roles/ops|anchor|design|finance|cs/）
│       ├── unlock.astro           # 卡密解锁与受控下载中心（/unlock/）
│       ├── services.astro         # AI 账号代充值与礼品卡合规配套专区（/services/）
│       ├── wiki.astro             # 飞书资料库 3.0 常青精华专页
│       ├── submit.astro           # 投稿共建与维护指南
│       └── skills|sheets|articles|playbooks/[slug].astro
├── workers/
│   └── redeem-api/                # Cloudflare Workers + KV + R2 真后端模板与批量发码脚本
└── .github/workflows/deploy-pages.yml
```

---

## 六、自动部署与许可

- **GitHub Pages 自动部署**：推送至 `main` 分支即触发 [`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml)，使用 `ASTRO_BASE=/ecom-space` 自动构建并发布至 `https://milo2026ok.github.io/ecom-space/`。
- **许可说明**：站点源码采用 MIT License（`ec-ops-diagnosis`、`personal-memory`、`job-hunter-ops` 等遵循各自独立协议）。仓库地址：[https://github.com/Milo2026ok/ecom-space](https://github.com/Milo2026ok/ecom-space)
