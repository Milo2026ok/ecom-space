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

- `PUBLIC_STORE_ONLINE_ENABLED=true` 时必须同时配置合法的 `PUBLIC_STORE_API_BASE`；只要配置了 `PUBLIC_STORE_API_BASE`（人工或在线），构建产物中商店页面直接或间接引用的脚本都必须实际引用该地址，否则构建校验失败。
- 商店所有接口（人工与在线）只读取 `PUBLIC_STORE_API_BASE`，不要求配置主站 `PUBLIC_PAYMENT_API_BASE`，也不会改写或依赖主站变量。在线支付仅由 `PUBLIC_STORE_ONLINE_ENABLED=true` 与合法的 `PUBLIC_STORE_API_BASE` 决定；新接口只在服务端按已确认单品显式放行，前端开关打开不等于服务端放行，二者需同时满足。
- 人工核单订单必须保留人工核对付款步骤，**未核款不得发货**；`PUBLIC_STORE_ONLINE_ENABLED=false` 不影响人工核单接口（`/api/store/manual`、`/api/store/lookup`、`/api/store/member`）。
- 前端报价必须携带 `expectedAmount` 并在会员到期/撤权或金额变化后重新确认；后端以 `expectedAmount`、`memberProof` 与核款凭据为准，不以界面展示或 `isStorePro` 标记代替校验。
- `PUBLIC_STORE_API_BASE` 与主站 `PUBLIC_PAYMENT_API_BASE` 相同或同源不同路径时仅输出告警，提醒确认后端按路径隔离新旧端点；不会改写主站变量。

### 商店新接口契约（供前端/后端对齐）

统一 `POST` JSON、无外层包装；非 2xx 响应体含 `error` 字段。

| 接口 | 请求体 | 成功响应 / 关键错误 |
| --- | --- | --- |
| `/api/store/manual` | `{ skuId, quantity, requestId, memberProof?, expectedAmount? }` | `{ orderId, queryToken, amount, status }`，`amount` 为元（数字）；人工核对付款后发货。`expectedAmount`（可选，单位元，最多两位小数）在落单前按会员价后的服务端应收金额校验，非法返回 `400 INVALID_EXPECTED_AMOUNT`，不符返回 `409 EXPECTED_AMOUNT_MISMATCH` 且不落单、不消耗 `requestId`。年卡 `store-pro` 仅允许 `quantity=1`（`400 INVALID_QUANTITY`）；询价礼卡 `us-apple-gift` / `hk-apple-gift` 仅展示询价，人工与在线均返回 `400 SKU_QUOTE_ONLY`；无效或过期 `memberProof` 返回 `403 INVALID_MEMBER_PROOF`，不按会员价落单。 |
| `/api/store/lookup` | `{ orderId, queryToken }` | `{ orderId, skuId, quantity, amount, status, fulfillmentStatus, expiresAt? }` |
| `/api/store/member` | 年卡 `{ orderId, queryToken }`；或会员凭证 `{ memberProof }`（`${年卡orderId}.${年卡queryToken}`） | `{ active, expiresAt }` |
| `/api/admin/orders` | `{ cursor?, status?, orderId? }` | `{ orders, nextCursor? }`，沿用现有管理员鉴权 |
| `/api/admin/fulfill` | `{ orderId, action, note, requestId, receivedAmount?, channel?, reference? }`，`action` ∈ `confirm_paid` / `start` / `complete` / `after_sale` | 管理员履约结果，沿用现有管理员鉴权。`confirm_paid` 必须同时提供非空 `note`、`receivedAmount`（精确等于订单应收金额）、`channel`、`reference`；缺项/非法金额/金额不符返回 `4xx`，`reference`（存入 `trade_no`）在人工单间全局唯一，重复返回 `409 PAYMENT_REFERENCE_DUPLICATE`（`0002` 部分唯一索引兜底），仅纯 `note` 不再视为有效核款。`start` → `complete` 顺序强制，未 `start` 直接完工返回 `409 INVALID_STATE`；缺货核款后进入 `WAIT_RESTOCK`，补入库存后重试 `start` 重新分配并发放，不可跳过 `start` 直接完工；重复 `start`/`complete` 不重复扣库存或发码。`after_sale` 仅登记售后，**不撤销年卡权益**。 |
| `/api/admin/orders/refund` | `{ orderNo, refundAmount?, reason, outRequestNo? }` | 人工单同样支持 `outRequestNo` 重放幂等；跨单复用返回 `409 REQUEST_ID_CONFLICT`。部分退款累计已退金额并写 `refund_partial`，**不撤年卡**；累计全额退款写 `refund` 并撤权（会员 `active:false`），重放不重复退款/不重复撤权；不可退状态返回 `409 ORDER_NOT_REFUNDABLE`，已全额退款返回 `409 ALREADY_REFUNDED`。旧商家 CLI 的 `order after-sale --type refund` 仅登记售后、不调用本接口，实际退款须直接调用本接口（见 6.4）。 |

## 2. 工作流

### `deploy-pages.yml`（现有 Pages 发布，已接入商店变量）

- 触发：`push` 到 `main`，或 `workflow_dispatch`（可填 `rollback_ref` 完整 40 位提交 SHA 用于回滚重发）。
- 构建前：
  1. `node scripts/store-release.test.mjs`（商店发布离线自测）
  2. `node scripts/store-release.mjs check`（校验两个商店变量）
- 构建：将 `PUBLIC_STORE_API_BASE` 与 `PUBLIC_STORE_ONLINE_ENABLED`（未配置时回退 `'false'`）传入 `npm run build`；`PUBLIC_PAYMENT_API_BASE` 仍只读取原来的仓库变量。
- 构建后：`node scripts/store-release.mjs verify --dist dist`，验证产物隔离：
  - `/store/index.html` 必须存在；
  - `/store/` 之外的所有 HTML 及其直接或间接 import（含多层共享 chunk）的 JS 不得出现商店 API 地址或在线启用标记（`data-store-online-enabled="true"` 或前端编译出的 `"true"` 在线开关常量），防串主站；
  - 配置了 `PUBLIC_STORE_API_BASE` 时，无论人工还是在线模式，商店页面及其直接或间接 import 的脚本必须引用该地址；未找到即失败；
  - 在线收款开启时会核对商店产物中的在线启用标记（未检出仅告警）；在线收款关闭时，商店产物不得出现在线启用标记（失败）。
- 回滚兼容：对早于本改造的提交执行回滚重发时，缺少 `scripts/store-release*` 的提交会自动跳过新增校验步骤，其它构建步骤不变。

### `store-release-preflight.yml`（只读部署预检，手动触发）

- 权限仅 `contents: read`、`actions: read`、`pages: read`，不部署、不上传 Pages artifact、不改任何远端。
- 运行环境：预检工作流固定 Node 24（Worker 核心契约测试使用 `node:sqlite` 模拟 D1）。
- 步骤：发布离线自测（含后端迁移/安全默认/生产回跳配置契约反例）→ Worker 核心契约自测（`store-core-test.mjs`，覆盖 0001+0002 模拟迁移、核款凭据与流水唯一、`expectedAmount`、先分派再完工、缺货重分配、售后不撤权与部分/全额退款）→ 商家 CLI 自测 → 文案门禁自测 → Astro typecheck → 变量校验 → 用与生产相同的变量构建预览 → 产物隔离校验 → `preflight --dist dist`（环境变量 + Worker `0001`/`0002` 迁移、人工模式安全默认与生产回跳配置静态核对 + git 状态 + 产物 + GitHub Variables/Pages/环境只读核对）。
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
  - 本机未安装全局 `wrangler`（全局 npm 与仓库 `node_modules` 均无，`npx --no-install wrangler` 不可用），没有 `~/.wrangler` 登录配置，环境变量中也没有 `CLOUDFLARE_*` 凭据；仅存在与 Workers 部署无关的 `cloudflared`。
  - 补充（2026-12-17 本地隔离联调）：已在独立临时目录用官方 npm 安装锁定版 `wrangler 4.86.0`（未全局安装、未写入仓库依赖），`wrangler whoami` 只读确认当前未登录；仅执行了本地 `--local` 迁移、隔离 `dev` 联调与 `deploy --dry-run`，没有远程迁移、部署、使用实际密钥或真实交易。Cloudflare 远端仍不可自动部署。
  - 因此无法在正常权限、不启动授权的前提下确认当前 Cloudflare 账号、KV 命名空间或 Worker 部署权限；本改造也不新增 Cloudflare 部署工作流。
  - 仓库内两个 Worker 模板（`workers/alipay-store-api`、`workers/redeem-api`）的 `wrangler.toml` 仍使用 `REPLACE_WITH_YOUR_KV_NAMESPACE_ID` 占位符；`workers/alipay-store-api` 另含 `REPLACE_WITH_YOUR_D1_DATABASE_ID` 占位符，且未配置部署凭据。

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
   - 在服务端显式配置 `PUBLIC_SITE_URL`、`ALLOWED_ORIGINS`、`ALLOWED_RETURN_ORIGINS` 对齐 `https://quceku.app`（不放宽到其他来源），并显式为已确认单品开启在线放行；
   - 部署成功后将 Worker 的 `https://` 根地址填入 `PUBLIC_STORE_API_BASE`。
4. **人工核单基线**：即使未配置任何变量，商店默认关闭在线收款，人工核单仍须保留人工核对付款步骤，未核款不发货。

## 6. 商店核心后端：D1 + KV 与无收款部署配置（仅人工接单）

商店核心后端位于 `workers/alipay-store-api`。在旧 KV 订单/库存/目录之上，人工接单、年卡、库存码与审计事件写入 **Cloudflare D1**；`wrangler.toml` 已内置“生产 + 仅人工接单 + 在线支付关闭”安全默认，**不配置任何支付宝凭证也可上线人工接单**。

### 6.1 绑定与迁移

| 绑定 | 类型 | 用途 | 说明 |
| --- | --- | --- | --- |
| `STORE_DB` | D1 | `store_orders` / `store_memberships` / `store_stock_codes` / `store_order_events` | 新契约接口必需；未绑定返回 `500 STORE_NOT_CONFIGURED`。建议库名 `ecom-space-store`，迁移按序号应用 `migrations/0001_store_core.sql` + `migrations/0002_manual_trade_no_unique.sql`（人工单 `trade_no` 部分唯一索引，防同一流水跨单重复核账）。 |
| `STORE_KV` | KV | 旧 `order:*` / `stock:*` / `catalog:default`、库存导入与旧接口兼容 | 必需；新订单/库存会同步或镜像使用。 |

```bash
cd workers/alipay-store-api
# 1) 创建实际资源（需已获授权的 Cloudflare 账号；本地联调无需执行）
npx wrangler d1 create ecom-space-store
npx wrangler kv namespace create STORE_KV
# 2) 将返回的 database_id / id 填入 wrangler.toml，替换：
#    REPLACE_WITH_YOUR_D1_DATABASE_ID / REPLACE_WITH_YOUR_KV_NAMESPACE_ID
# 3) 本地隔离迁移（依次应用 0001 + 0002，可重复执行；只写本地持久化目录）
npx wrangler d1 migrations apply STORE_DB --local
# 4) 远程迁移仅在真实 D1 已创建、完成备份与变更确认后由有权限的人手动执行：
npx wrangler d1 migrations apply STORE_DB --remote
```

迁移约束：

- 全新本地数据库执行 `migrations apply` 会应用 `0001_store_core.sql` 与 `0002_manual_trade_no_unique.sql`；
- 仅应用过 `0001` 的既有本地数据库再次执行 `migrations apply` 只追加 `0002`，既有订单、年卡、库存与事件保留，`store_orders` 行数与订单号不变；新唯一索引仅约束 `kind='manual'` 且 `trade_no` 非空的人工单，在线订单不受影响；
- 若历史数据已存在重复人工流水，`0002` 会建索引失败，需先核对清理重复核款记录再迁移；禁止跳过迁移直接部署新版本。

禁止把任何真实绑定 ID、令牌或支付宝密钥写入仓库；远程迁移与部署均不在本发布流程或联调脚本中自动执行。

### 6.2 无收款（仅人工接单）生产配置

`wrangler.toml` 的 `[vars]` 采用以下生产默认值，部署前只需补齐上述两个资源 ID（非敏感）：

| 配置 | 生产默认 | 说明 |
| --- | --- | --- |
| `ENVIRONMENT` | `production` | 硬锁：禁用 demo / mock-pay / 演示支付页；缺支付宝凭证时不回落 demo。 |
| `PAYMENT_MODE` | `production` | 即使被覆盖为 `demo` 仍受生产锁忽略。 |
| `ALIPAY_ENV` | `production` | 网关环境保持正式；仅人工接单时不会调用网关。 |
| `PUBLIC_STORE_ONLINE_ENABLED` | `false` | 前端在线支付开关默认关闭。 |
| `STORE_ONLINE_CONFIRMED_SKUS` | `""` | 服务端在线支付单品清单为空 = 全部拒绝在线下单；逐项精确匹配 skuId，`*` 不是有效通配项（仅配置 `*` 等于空清单）。 |
| `STORE_MEMBER_DURATION_DAYS` | `365` | 年卡 `store-pro` 核款后有效期。 |
| `PUBLIC_SITE_URL` | `https://quceku.app` | 默认回跳地址基址（生成 `${PUBLIC_SITE_URL}/pay/result/?orderNo=...`）。 |
| `ALLOWED_ORIGINS` | `https://quceku.app` | CORS 白名单，生产模板仅允许正式站点，不放宽到其他来源。 |
| `ALLOWED_RETURN_ORIGINS` | `https://quceku.app` | 显式 `returnUrl` 回跳 Origin 白名单，与 `PUBLIC_SITE_URL`/`ALLOWED_ORIGINS` 对齐；不放宽到其他来源。 |
| `ORDER_TTL_SECONDS` | `900` | 待支付订单有效期。 |
| `RESTOCK_THRESHOLD` | `5` | 库存预警阈值。 |

- **生产回跳配置固定要求**：仓库生产模板 `workers/alipay-store-api/wrangler.toml` 与外部人工部署包 `store-worker-manual-deploy/wrangler.toml` 均显式设置上述三项为 `https://quceku.app`；Worker 对该 Origin 下的显式 `/store/` 与 `/pay/result/` 回跳均通过校验，其他来源（包括旧 github.io、localhost、通配符或带路径的值）一律拒绝。不得依赖 Worker 内置回退默认值。发布预检 `scripts/store-release-lib.mjs` 会拒绝缺失、被注释或错误的三项配置（含额外来源/通配符/非 `https://quceku.app` 地址）。本地联调 localhost 前端时，仅可在本地 `.dev.vars` 临时覆盖这三项，不得放宽生产模板或人工部署包。

- **无收款模式唯一必需的 Secret**：`ADMIN_TOKEN`（在官方 Cloudflare 环境通过 `wrangler secret put ADMIN_TOKEN` 或受控 CI Secret 注入足够长的随机值，禁止写入 `wrangler.toml` `[vars]`、仓库、构建日志或发布预检输出）。管理端 `/api/admin/orders`、`/api/admin/fulfill`、`/api/admin/orders/refund` 等沿用 `Authorization: Bearer <ADMIN_TOKEN>`。
- **无需配置** `ALIPAY_APP_ID` / `ALIPAY_PRIVATE_KEY` / `ALIPAY_PUBLIC_KEY`；缺少凭证时 `paymentConfigured=false`，`mode` 仍为 `production`，所有在线支付入口明确拒绝而不是落入演示模式。后续如确需开启在线支付，必须另行完成支付宝签约、凭证注入、单品验证并将 `STORE_ONLINE_CONFIRMED_SKUS` 与 `PUBLIC_STORE_ONLINE_ENABLED` 显式放行。
- **GitHub Variables（前端）**：
  - `PUBLIC_STORE_API_BASE` = 已部署 Worker 的 `https://` 根地址（不得是 `quceku.app` / `*.github.io`，不能带路径、查询参数或凭据）；
  - `PUBLIC_STORE_ONLINE_ENABLED` = `false`（无收款阶段保持关闭）；
  - 主站 `PUBLIC_PAYMENT_API_BASE` 不变。
- **部署前 dry-run（不登录、不上传、仅本地打包校验）**：

```bash
cd workers/alipay-store-api
npx wrangler deploy --dry-run
```

实际部署由有权限的人在完成 dry-run、绑定替换与远程迁移确认后手动执行（`wrangler secret put ADMIN_TOKEN` → `wrangler deploy`）；本仓库工作流不自动部署 Worker。

### 6.3 生产默认行为验收点（本地隔离联调已覆盖）

- `GET /api/health`：`mode="production"`、`paymentConfigured=false`、`store.dbConfigured=true`、`store.productionLock=true`、`store.simulationAllowed=false`、`store.online={publicFlag:false, allowlistEnforced:true, confirmedSkus:[], enabled:false}`。
- 可用：`POST /api/store/manual`、`POST /api/store/lookup`、`POST /api/store/member`、`POST /api/admin/orders`、`POST /api/admin/fulfill`（核款 `confirm_paid` / 分派 `start` / 完工 `complete` / 售后 `after_sale`，`requestId` 幂等）、旧库存导入与汇总。
- 拒绝在线/演示：`POST /api/orders/create` → `403 ONLINE_SKU_NOT_CONFIRMED`；`POST /api/orders/demo-confirm` → `403 DEMO_DISABLED`；`POST /api/orders/mock-pay` → `404 MOCK_DISABLED`；旧 KV demo 订单支付页 → `403 DEMO_DISABLED`；旧 KV 生产待支付订单支付页 → `503 PAYMENT_NOT_CONFIGURED`。
- 旧接口不误到账：`POST /api/alipay/notify` 无有效签名 → `400 failure`；旧 `/api/admin/orders/fulfill` 对旧 KV 未支付单 → `409 ORDER_NOT_PAID`；旧 `/api/admin/orders/refund` 对未支付单 → `409 ORDER_NOT_REFUNDABLE`；旧 `/api/orders/status` 仍为 `PENDING`。
- 人工核款前不得发货：`confirm_paid` 需管理员携带非空 `note`、`receivedAmount`（等于应收）、`channel`、`reference` 与 `requestId`；缺项、金额不符或流水被其它人工单占用均拒绝且不改单、不扣库存。未核款不产生卡密或会员；核款后待履约订单按库存发凭证/卡密。
- `expectedAmount`：人工下单传入时落单前校验，不符返回 `409 EXPECTED_AMOUNT_MISMATCH` 且不消耗 `requestId`；不传则跳过前端金额确认（前端必须传入以避免报价与落单金额不一致）。
- 履约顺序：`confirm_paid` → `start` → `complete`；不可跳过 `start` 直接完工（`409 INVALID_STATE`）。缺货核款进入 `WAIT_RESTOCK`，补入库存后重试 `start` 会重新分配库存，再可 `complete`；重复 `start`/`complete` 不重复扣库存或发码。
- 退款权益：`after_sale` 仅登记售后、不撤年卡；部分退款累计但不撤年卡；累计全额退款才撤销对应年卡（`active:false`）；同一 `outRequestNo` 重放幂等不重复扣款/撤权，跨单复用 `409 REQUEST_ID_CONFLICT`。
- 生产回跳配置：本地真实 Wrangler 联调确认 `/api/health` 的 `cors.publicSiteUrl`、`cors.allowedOrigins`、`cors.returnUrlOrigins` 均为 `https://quceku.app` 且 `returnUrlOriginsConfigured=true`；在线下单显式传入 `https://quceku.app/store/` 与 `https://quceku.app/pay/result/` 均通过回跳校验（无支付宝凭证时到达 `500 PAYMENT_NOT_CONFIGURED`，而非 `INVALID_RETURN_URL`），其他来源返回 `400 INVALID_RETURN_URL`。
- **本地隔离联调命令（可重复）**：

```bash
# 需本地有 Wrangler；脚本只使用 --local、127.0.0.1 与随机本地 ADMIN_TOKEN，
# 不登录 Cloudflare、不读取真实密钥、不执行远程迁移/部署。
WRANGLER_BIN=<wrangler> \
STORE_IT_TMP=<临时父目录> \
node workers/alipay-store-api/tests/wrangler-integration-test.mjs
```

2026-12-17 使用锁定版 Wrangler `4.86.0`（兼容 Node >=20.3；当前最新 4.174 需 Node >=22.19）在隔离沙箱执行通过：本地 D1 迁移（`0001` + `0002`）+ KV 绑定、生产锁与禁用在线/演示、旧 KV 未支付单不误到账、真实 HTTP 与商家 CLI 人工下单→查单→核款→分派→完工→售后、重复操作幂等与跨单冲突、年卡恢复/会员价、核款凭据强校验与重复流水拒绝、`expectedAmount` 校验、缺货核款转待补发及补货后 `start` 重新分配、禁止跳过 `start` 直接完工、询价礼卡与年卡多份拒绝、售后不撤权及部分/全额退款重放幂等且只撤权一次、重启后 D1/KV 持久化与幂等保持、强制注入 `PAYMENT_MODE=demo`/`MOCK_MODE=true` 仍被生产锁拒绝、生产在线白名单逐项精确匹配（通配符无效）、生产模板回跳配置仅认可 `https://quceku.app` 的 `/store/` 与 `/pay/result/` 并拒绝其他来源（17 项全过）。另以真实 Wrangler 本地 D1 验证“全新库”与“仅应用 0001 后升级到 0001+0002”均无丢单；这只证明本地隔离行为，不等同于 Cloudflare 远端部署、远程迁移或真实支付验证。

### 6.4 旧 CLI 兼容限制

- 商家 CLI（`tools/merchant-ops`）的 `order after-sale --type refund --amount ... --refund-request-no ...` **只调用 `/api/admin/fulfill` 的 `action=after_sale` 登记售后工单**，不会调用 `POST /api/admin/orders/refund`，不会退款、不会撤年卡权益。人工单实际退款须由管理员直接调用 `POST /api/admin/orders/refund`（`{orderNo, refundAmount?, reason, outRequestNo?}`）：部分退款只累计不撤权，累计全额退款才撤权；`after_sale` 登记后的订单仍保持会员有效，最终以服务端退款与权益状态为准。
- CLI 的 `refund verify` 仅调用旧只读接口 `GET /api/admin/orders/refund-query`（支付宝退款查询/旧 KV 订单查询），不会发起退款；仅存在于 D1 的人工单可能不在旧 KV 中而返回 `404 ORDER_NOT_FOUND`，不能据此判断人工单未退款；人工单退款结果以 `POST /api/admin/orders/refund` 响应与服务端订单/会员查询为准。
- 服务端对 `confirm_paid` 仍保留旧版格式化 `note` 前缀（`核对到账 ¥X；渠道 M；凭证 REF`）的兜底解析，但仅为旧 CLI 兼容；新调用方必须显式传 `receivedAmount`、`channel`、`reference` 及非空 `note`，任意纯文本 `note` 仍被拒绝，金额相等与流水全局唯一校验不会放宽。当前 CLI 已发送结构化字段。
