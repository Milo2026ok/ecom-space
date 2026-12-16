# 商店发布配置与生产部署预检

本文档说明独立商店（`/store/`）的发布变量、构建校验、只读部署预检与回滚流程。
基线提交：`451f2b4`（`quceku.app` 当前为纯静态 GitHub Pages 站点）。
本流程不读取任何密钥值、不启动授权、不操作 Cloudflare 资源、不修改远端；所有写入仅发生在 GitHub Pages 发布流水线中。

## 1. 两个独立构建变量（默认关闭收款）

商店发布只新增以下两个构建变量，与主站收款变量 `PUBLIC_PAYMENT_API_BASE` 完全分离，**主站变量保持原样不改**：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PUBLIC_STORE_API_BASE` | 空 | 商店专用 API 根地址（如 `https://store-api.example.com`）。必须为规范化的 `https://` 地址、无末尾斜杠、无查询参数/锚点、不含凭据、不指向本机/内网、不指向主站静态域名（`quceku.app`、`www.quceku.app`、`<owner>.github.io`）或 `SITE_URL` 同源地址。留空时商店保持静态 / 人工核单模式。 |
| `PUBLIC_STORE_ONLINE_ENABLED` | `false` | 仅当值显式为 `true`（忽略大小写与首尾空白）时才允许前端开启在线收款。未配置、留空、`false` 或其它任意值均不会开启；非 `true`/`false` 的非法值会直接让构建失败。 |

约束：

- `PUBLIC_STORE_ONLINE_ENABLED=true` 时必须同时配置合法的 `PUBLIC_STORE_API_BASE`，且构建产物中 `/store/` 页面必须实际引用该地址，否则构建校验失败。
- 在线支付沿用原支付 API；新接口只在服务端按已确认单品显式放行。前端开关打开不等于服务端放行，二者需同时满足。
- 人工核单订单必须保留人工核对付款步骤，**未核款不得发货**；`PUBLIC_STORE_ONLINE_ENABLED=false` 不影响人工核单接口（`/api/store/manual`、`/api/store/lookup`、`/api/store/member`）。
- `PUBLIC_STORE_API_BASE` 与主站 `PUBLIC_PAYMENT_API_BASE` 相同或同源不同路径时仅输出告警，提醒确认后端按路径隔离新旧端点；不会改写主站变量。

### 商店新接口契约（供前端/后端对齐）

统一 `POST` JSON、无外层包装；非 2xx 响应体含 `error` 字段。

| 接口 | 请求体 | 成功响应 |
| --- | --- | --- |
| `/api/store/manual` | `{ skuId, quantity, requestId }` | `{ orderId, queryToken, amount, status }`，`amount` 为元（数字）；人工核对付款后发货 |
| `/api/store/lookup` | `{ orderId, queryToken }` | `{ orderId, skuId, quantity, amount, status, fulfillmentStatus, expiresAt? }` |
| `/api/store/member` | 年卡 `{ orderId, queryToken }`；会员购 `{ orderId, queryToken, memberProof }` | `{ active, expiresAt }` |
| `/api/admin/orders` | `{ cursor?, status?, orderId? }` | `{ orders, nextCursor? }`，沿用现有管理员鉴权 |
| `/api/admin/fulfill` | `{ orderId, action, note, requestId }`，`action` ∈ `confirm_paid` / `start` / `complete` / `after_sale` | 管理员履约结果，沿用现有管理员鉴权 |

## 2. 工作流

### `deploy-pages.yml`（现有 Pages 发布，已接入商店变量）

- 触发：`push` 到 `main`，或 `workflow_dispatch`（可填 `rollback_ref` 完整 40 位提交 SHA 用于回滚重发）。
- 构建前：
  1. `node scripts/store-release.test.mjs`（商店发布离线自测）
  2. `node scripts/store-release.mjs check`（校验两个商店变量）
- 构建：将 `PUBLIC_STORE_API_BASE` 与 `PUBLIC_STORE_ONLINE_ENABLED`（未配置时回退 `'false'`）传入 `npm run build`；`PUBLIC_PAYMENT_API_BASE` 仍只读取原来的仓库变量。
- 构建后：`node scripts/store-release.mjs verify --dist dist`，验证产物隔离：
  - `/store/index.html` 必须存在；
  - `/store/` 之外的所有 HTML 及其引用的 JS 不得出现商店 API 地址或 `data-store-online-enabled="true"` 标记（防串主站）；
  - 在线收款开启时，商店产物必须引用 `PUBLIC_STORE_API_BASE`；
  - 在线收款关闭时，商店产物不得出现 `data-store-online-enabled="true"` 启用标记。
- 回滚兼容：对早于本改造的提交执行回滚重发时，缺少 `scripts/store-release*` 的提交会自动跳过新增校验步骤，其它构建步骤不变。

### `store-release-preflight.yml`（只读部署预检，手动触发）

- 权限仅 `contents: read`、`actions: read`、`pages: read`，不部署、不上传 Pages artifact、不改任何远端。
- 步骤：离线自测 → 文案门禁自测 → Astro typecheck → 变量校验 → 用与生产相同的变量构建预览 → 产物隔离校验 → `preflight --dist dist`（环境变量 + git 状态 + 产物 + GitHub Variables/Pages/环境只读核对）。
- 用于生产发布前确认配置可用，不产生部署副作用。

## 3. 本地命令与离线验证

```bash
# 离线自测（不联网、不读密钥）
node scripts/store-release.test.mjs

# 仅校验环境变量
PUBLIC_STORE_API_BASE= \
PUBLIC_STORE_ONLINE_ENABLED=false \
node scripts/store-release.mjs check

# 带变量离线构建并校验产物隔离（默认关闭收款）
SITE_URL=https://quceku.app ASTRO_BASE=/ \
PUBLIC_STORE_API_BASE= \
PUBLIC_STORE_ONLINE_ENABLED=false \
node scripts/store-release.mjs check
SITE_URL=https://quceku.app ASTRO_BASE=/ \
PUBLIC_STORE_API_BASE= \
PUBLIC_STORE_ONLINE_ENABLED=false \
npm run build
SITE_URL=https://quceku.app ASTRO_BASE=/ \
PUBLIC_STORE_API_BASE= \
PUBLIC_STORE_ONLINE_ENABLED=false \
node scripts/store-release.mjs verify --dist dist

# 只读部署预检（本地；--no-remote 跳过 GitHub 只读核对）
PUBLIC_STORE_API_BASE= PUBLIC_STORE_ONLINE_ENABLED=false \
node scripts/store-release.mjs preflight --dist dist --no-remote
```

本地预览开启在线收款（仅验证逻辑，不代表服务端放行）：

```bash
PUBLIC_STORE_API_BASE=https://store-api.example.com \
PUBLIC_STORE_ONLINE_ENABLED=true \
npm run build
```

## 4. 回滚

### 4.1 快速止损（关闭商店在线收款）

在 GitHub 仓库 Variables 中将 `PUBLIC_STORE_ONLINE_ENABLED` 设为 `false` 或删除该变量，然后重新触发 `deploy-pages.yml`（或直接 `gh workflow run deploy-pages.yml --ref main -f rollback_ref=<当前完整 SHA>`），使静态产物回到默认关闭在线收款。主站 `PUBLIC_PAYMENT_API_BASE` 不受影响。

### 4.2 回滚站点到已知良好提交

1. 确认目标为完整 40 位提交 SHA（可从 Pages 历史部署记录获取，例如基线 `451f2b4a3fff35ca7a7314b73e8abc80f7cc99eb`）。
2. 生成回滚计划（默认只打印，不改远端）：

```bash
node scripts/store-release.mjs rollback --to <40位已知良好提交SHA> --repo Milo2026ok/ecom-space
```

3. 计划包含三步：
   - `gh variable set PUBLIC_STORE_ONLINE_ENABLED --body false --repo <repo>`（只改商店开关）；
   - `gh workflow run deploy-pages.yml --ref main --repo <repo> -f rollback_ref=<SHA>`（在 `main` 上重跑 Pages 发布，`github-pages` 环境的部署分支策略仅允许 `main`）；
   - `gh run list --workflow deploy-pages.yml --repo <repo> --limit 3`（确认回滚流水线结果）。
4. 确认无误后追加 `--execute` 由脚本执行，或手动执行上述 `gh` 命令。
5. 也可在 `main` 上用 `git revert <问题提交>` 生成反向提交并正常推送发布；若只是误开在线收款，优先使用 4.1 的开关回退。

回滚注意：

- `rollback_ref` 必须是 40 位小写十六进制 SHA；短 SHA、标签或分支名会被工作流校验拒绝。
- 回滚重发使用 `main` 上当前版本的工作流定义 + 目标提交的站点源码，因此可回到较早基线；较早提交缺少 `scripts/store-release*` 时相关校验会自动跳过。
- 回滚只会重新构建并部署静态站点，不会撤销 GitHub Variables 之外的后端/云端状态；已产生的人工核单订单仍需在管理端按真实付款与履约状态处理，未核款不发货。

## 5. 只读能力核对结果与前置条件（2026-12-17）

仅使用现有官方 CLI（`gh`、本地 `git`）以正常权限只读核对，未读取任何 Secret/密钥值、未启动授权、未使用浏览器、未操作云资源、未修改远端。

### 已核对事实

- **GitHub Pages（可自动部署）**：
  - 仓库 `ecom-space` 的 Pages 已启用，`build_type=workflow`，自定义域名 `quceku.app`，证书已批准且强制 HTTPS；`github-pages` 环境配置了自定义分支策略，仅允许 `main`。
  - Actions 已启用（`allowed_actions=all`，默认工作流权限为只读；Pages 工作流自行声明 `pages: write`、`id-token: write`）。
  - 最近 `Deploy to GitHub Pages` 运行成功（基线 `451f2b4` 于 2026-12-16 部署成功；Pages 历史部署记录包含 `451f2b4`、`6ac783b` 等）。
  - 仓库 Variables 当前为空（未配置 `PUBLIC_PAYMENT_API_BASE`、`PUBLIC_STORE_API_BASE`、`PUBLIC_STORE_ONLINE_ENABLED`）；Secrets 名称列表为空。
- **Cloudflare（暂不可自动部署，无法只读确认账号可用性）**：
  - 本机未安装 `wrangler`（全局 npm 与仓库 `node_modules` 均无，`npx --no-install wrangler` 不可用），没有 `~/.wrangler` 登录配置，环境变量中也没有 `CLOUDFLARE_*` 凭据；仅存在与 Workers 部署无关的 `cloudflared`。
  - 因此无法在正常权限、不启动授权的前提下确认当前 Cloudflare 账号、KV 命名空间或 Worker 部署权限；本改造也不新增 Cloudflare 部署工作流。
  - 仓库内两个 Worker 模板（`workers/alipay-store-api`、`workers/redeem-api`）的 `wrangler.toml` 仍使用 `REPLACE_WITH_YOUR_KV_NAMESPACE_ID` 占位符，且未配置部署凭据。

### 实际可自动部署范围

- **可自动**：合并到 `main` 后，由 `deploy-pages.yml` 自动构建并发布静态站点到 GitHub Pages（`quceku.app`）；也可在 Actions 手动运行 `Store Release Preflight` 做只读预检，或用 `deploy-pages.yml` 的 `rollback_ref` 重发已知良好提交。
- **当前不可自动**：Cloudflare Worker 的部署与回滚、商家参数配置、真实支付联调均不在本流程自动范围内，以上均未执行。

### 最少前置条件（按启用顺序）

1. **GitHub 变量（生产发布前）**：在仓库 Settings → Variables 配置
   - `PUBLIC_STORE_API_BASE`：已部署的商店 API `https://` 根地址；
   - `PUBLIC_STORE_ONLINE_ENABLED`：默认不配或 `false`；仅当服务端已按已确认单品显式放行且完成真实小额验证后才设为 `true`。
   - 如需主站保持原有线上收款，另按原方式配置 `PUBLIC_PAYMENT_API_BASE`（与本流程无关，当前为空）。
2. **合并与分支策略**：将包含本工作流与脚本的变更合入 `main`；保持 `github-pages` 环境仅允许 `main` 部署。首次发布前可手动运行 `Store Release Preflight` 确认构建与变量校验通过。
3. **Cloudflare（仅在需要启用商店新 API 时）**：
   - 具备可用 Cloudflare 账号与 Workers 权限，安装 `wrangler` 并完成登录或提供 CI 用 API Token（凭据只通过 GitHub Secrets/本地 secret 注入，不写入仓库与 Variables）；
   - 新建/绑定 KV（替换 `wrangler.toml` 占位符），部署商店 Worker；
   - 在服务端配置 CORS/回跳白名单（`quceku.app` 等）并显式为已确认单品开启在线放行；
   - 部署成功后将 Worker 的 `https://` 根地址填入 `PUBLIC_STORE_API_BASE`。
4. **人工核单基线**：即使未配置任何变量，商店默认关闭在线收款，人工核单仍须保留人工核对付款步骤，未核款不发货。
