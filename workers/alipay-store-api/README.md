# 电商策库 · 支付宝 AI 付（Vibe Pay）统一收款与卡密交付 Worker（alipay-store-api）

基于 Cloudflare Workers + KV 的统一收款后端，**同时服务主站会员与独立商店**，已升级为支付宝 **AI 付 / 网页应用收款（Vibe Pay，`alipay.trade.page.pay`）** 方案，一套接口覆盖 PC 与手机浏览器：

- **统一服务端目录**：内置 10 个 SKU（主站会员 `membership` 3 个 + 独立商店 `store` 7 个），服务端计价，**永远忽略前端传入的金额**；
- **统一网页下单**：`POST /api/orders/create` 返回 `payRedirectUrl`（收银台入口）与 `payFormHtml`（官方 POST 自动提交表单），`GET /api/orders/pay` 输出标准 `text/html` 自动提交页直达支付宝收银台（PC 扫码 / 账号登录，手机 H5）；
- **权威支付确认**：`POST /api/alipay/notify` 异步通知 RSA2 验签 + 金额精确核对 + 幂等发卡；`GET /api/orders/status` 在 `PENDING` 时自动调用 `alipay.trade.query` 主动查单兜底；**同步回跳（return_url）永远不作为支付成功依据**；
- **缺货不丢单**：并发耗尽库存时订单进入 `PAID_WAIT_RESTOCK` 并保留完整支付凭证，补货后由管理员 `fulfill` 补发；
- **完整官方生命周期管理**：`refund`（`alipay.trade.refund`）、`refund-query`（`alipay.trade.fastpay.refund.query`）、`close`（`alipay.trade.close`），并完全兼容旧版库存导入、目录同步、库存汇总、补发接口；
- **三态运行模式隔离**：`demo` 离线演练 / `sandbox` 支付宝沙箱 / `production` 正式收款，绝不把 demo 伪装成真实支付；
- 签名与验签全部使用原生 Web Crypto API（`crypto.subtle`），**零 Node 原生 `crypto` 依赖**，可直接部署到 Cloudflare Workers。

---

## 1. 安全设计

- **绝不信任前端价格**：`/api/orders/create` 只接受 `skuId / quantity / contact / isStorePro / returnUrl / bizType`，
  金额完全按服务端目录（内置默认 10 个 SKU + KV `catalog:default` 覆盖，兼容读取旧 `catalog:current`）计算，
  忽略请求里的 `price / amount / total_amount / unitPrice` 等字段。
- **主站会员与商店定价隔离**：`membership` 的 3 个 SKU 与 `store-pro` 永远按固定价 `memberPrice` 结算，即使传 `isStorePro=true` 也不打折；
  商店商品按 `isStorePro ? memberPrice : referencePrice` 计价。
- **`returnUrl` 白名单防开放重定向**：默认使用 `${PUBLIC_SITE_URL}/pay/result/?orderNo=...`；显式传入时必须为合法 `https`（仅 `localhost / 127.0.0.1 / ::1` 允许 `http`）、无 userinfo、长度 ≤512、Origin 命中 `ALLOWED_RETURN_ORIGINS`，否则 `400 INVALID_RETURN_URL`。生产模板 `wrangler.toml` 已显式设置 `PUBLIC_SITE_URL`、`ALLOWED_ORIGINS`、`ALLOWED_RETURN_ORIGINS` 均为 `https://quceku.app`（该来源下 `/store/` 与 `/pay/result/` 回跳均认可，不放宽其他来源）；仅当环境变量未设置时 Worker 才回退内置默认（github.io 站点 + 本地 4321）。**同步回跳仅用于把用户带回结果页，绝不作为已支付依据。**
- **异步通知严格验签**：`/api/alipay/notify` 使用**支付宝公钥**做 RSA2 验签，并逐项核对：
  `sign_type=RSA2`、`app_id`、可选 `seller_id`、`out_trade_no`、`total_amount`（精确到分）、`trade_status`（仅接受 `TRADE_SUCCESS` / `TRADE_FINISHED`）；
  校验失败或异常统一返回 **HTTP 400 + 纯文本 `failure`**；成功（含重复通知）返回 **HTTP 200 + `success`**。
  待验签串同时剔除 `sign` 与 `sign_type` 及空值；而出站网关请求（page.pay / trade.query / trade.close / trade.refund / trade.fastpay.refund.query）签名时**仅剔除 `sign` 与空值，必须保留 `sign_type` 参与 RSA2 签名**，`buildRequestSignContent` 与 `buildNotifySignContent` 严格区分两种规则。
- **主动查单同样严格**：`alipay.trade.query` 的同步响应按节点原始 JSON 文本（不重新序列化）用支付宝公钥验签；验签失败、单号不一致、网络异常一律保持 `PENDING` 不发卡；金额不一致返回 `502 ALIPAY_AMOUNT_MISMATCH` 并阻止发卡。
- **发卡幂等**：同一订单重复收到通知、重复查单或重复 demo 确认，直接返回已有结果，**绝不重复扣减库存**。
- **库存并发兜底**：支付成功但卡密已被并发订单领完时，订单进入 `PAID_WAIT_RESTOCK`，保留 `tradeNo / paidAt / paidAmountCents` 支付凭证且通知仍返回 `success`（避免支付宝持续重试），补货后由管理员补发或自动补发。
- **三态模式隔离**：
  - `demo`：`POST /api/orders/demo-confirm`（旧版 `POST /api/orders/mock-pay` 作为别名保留）仅在 `demo` 模式下可用，`sandbox / production` 返回 `403 DEMO_DISABLED`（旧版别名返回 `404 MOCK_DISABLED`）；
  - `demo` 订单拒绝真实支付宝通知（即使签名和金额都合法）；
  - `sandbox / production` 订单不能通过 `demo-confirm` 模拟支付；
  - demo 订单的退款 / 关单 / 退款查询均为本地模拟，不请求支付宝网关。
- **查询令牌隔离**：`queryToken` 为 24 字节随机数（48 位十六进制），仅创建订单时返回一次；查询状态 / 支付页必须同时提供 `orderNo + token`，错误令牌返回 403。
- **管理接口强鉴权**：所有 `/api/admin/*` 必须携带 `Authorization: Bearer <ADMIN_TOKEN>`；未配置 `ADMIN_TOKEN` 时 fail closed（503 `ADMIN_NOT_CONFIGURED`）。
- **目录脱敏**：`/api/admin/catalog/sync` 只按白名单字段保存目录，即使推送内容夹带 `cost / margin / profit / supplier` 等字段也会被丢弃，绝不写入 KV。
- **CORS 白名单**：生产模板 `ALLOWED_ORIGINS` 显式仅允许 `https://quceku.app`；仅当环境变量未设置时回退内置默认 `github.io` 站点 + `http://localhost:4321` + `http://127.0.0.1:4321`。只回显白名单中的 `Origin`，非白名单预检返回 403 `CORS_FORBIDDEN`。
- **零密钥硬编码**：所有敏感配置通过 `.dev.vars`（本地）或 `wrangler secret put`（线上）注入；`/api/health` 不返回任何密钥。

---

## 2. 目录结构

```text
workers/alipay-store-api/
├─ src/
│  ├─ index.ts         Worker 入口、路由、鉴权、订单/履约/退款/查单逻辑
│  ├─ alipay.ts        Web Crypto RSA2 签名/验签、page.pay/query/refund/refund.query/close 参数构造、网关请求与同步响应验签
│  ├─ catalog.ts       默认统一目录（会员 + 商店）、金额精确换算、目录白名单清洗、服务端计价与 KV 覆盖
│  └─ types.ts         本地 KVNamespace / Env / 订单 / 退款类型声明
├─ tests/
│  └─ self-test.mjs    离线自测（真实临时 RSA-2048 密钥 + 内存 KV + fetch 桩，零网络）
├─ wrangler.toml       Workers / KV / 非敏感 vars 配置（含占位符，无真实密钥）
├─ package.json
├─ tsconfig.json
├─ .dev.vars.example   本地环境变量示例（复制为 .dev.vars 使用，已被忽略）
├─ .gitignore
└─ README.md
```

---

## 3. 统一 SKU 目录（服务端定价权威）

内置默认目录共 10 个 SKU（可用 KV `catalog:default` 覆盖；旧 key `catalog:current` 仍会兼容读取）：

| `bizType` | `skuId` | 名称 | 会员价/固定价 `memberPrice` | 参考价 `referencePrice` | 计价规则 |
| --- | --- | --- | --- | --- | --- |
| `membership` | `pro-annual` | 电商策库 · 工具与资料年度会员 | ¥199.00 | ¥199.00 | 固定价，忽略 `isStorePro` |
| `membership` | `pro-lifetime` | 电商策库 · 早鸟永久买断 | ¥99.00 | ¥299.00 | 固定价，忽略 `isStorePro` |
| `membership` | `pro-lifetime-regular` | 电商策库 · 永久买断（原价档） | ¥299.00 | ¥299.00 | 固定价，忽略 `isStorePro` |
| `store` | `store-pro` | 商店 Pro 年度会员（¥29 / 年） | ¥29.00 | ¥79.00 | 固定价，忽略 `isStorePro` |
| `store` | `chatgpt-plus` | ChatGPT Plus 官方月度代充 | ¥138.00 | ¥168.00 | 会员价 / 非会员参考价 |
| `store` | `claude-pro` | Claude Pro 官方月度代充 | ¥148.00 | ¥180.00 | 会员价 / 非会员参考价 |
| `store` | `cursor-pro` | Cursor Pro 官方代充 | ¥118.00 | ¥140.00 | 会员价 / 非会员参考价 |
| `store` | `us-apple-gift` | 美区 Apple ID 礼品卡 $10 / $25 / $50 | ¥75.00 | ¥88.00 | 会员价 / 非会员参考价 |
| `store` | `hk-apple-gift` | 港区 Apple 礼品卡 | ¥78.00 | ¥92.00 | 会员价 / 非会员参考价 |
| `store` | `cloud-api` | 海外云与 API 充值协助 | ¥99.00 | ¥129.00 | 会员价 / 非会员参考价 |

- 下单价 = `resolveUnitPriceCents(sku, isStorePro) × quantity`，格式化为精确两位小数字符串（如 `"199.00"`）。
- 每个 SKU 的默认 `instructions`、`spec`、`delivery`、`badges` 均与前端 `src/data/site-config.ts` 的 `STORE_CONFIG.products` / 商店 Pro 文案对齐。
- 目录可在管理员 `POST /api/admin/catalog/sync` 中增量覆盖单个 SKU 的价格/名称/上下架（`active:false` 的 SKU 创建订单返回 `409 SKU_INACTIVE`）。

---

## 4. 前置准备（支付宝开放平台）

### 4.1 签约与产品能力

1. 在 [支付宝开放平台](https://open.alipay.com/) 创建企业/个人应用，获取应用 `APPID`。
2. 在应用的「开发设置 → 接口加签方式」选择 **公钥模式 / RSA2**：
   - 使用支付宝密钥工具生成 RSA2（2048 位）密钥对；
   - 将**应用公钥**上传到支付宝开放平台；
   - 保存**应用私钥**（本 Worker 用来给请求签名）；
   - 保存开放平台显示的**支付宝公钥**（本 Worker 用来验证异步通知与同步响应签名，**不是应用公钥**）。
3. 本 Worker 的私钥导入要求为 PKCS#8 PEM 格式。若密钥工具给出旧格式（`BEGIN RSA PRIVATE KEY`），先用 OpenSSL 转换：

```bash
openssl pkcs8 -topk8 -nocrypt -in rsa_private_key.pem -out app_private_pkcs8.pem
```

4. 正式上线前需在 [aipay.alipay.com](https://aipay.alipay.com/) 完成 **Alipay AI 付 / Vibe Pay（网页应用收款）** 产品签约，签约后获取正式应用凭证（`APPID` / 应用私钥 / 支付宝公钥），并按第 7 节切换 `ALIPAY_ENV=production`。
5. 建议记录商户 PID 作为可选 `ALIPAY_SELLER_ID`，开启异步通知 `seller_id` 校验。

---

## 5. 本地开发与配置

在仓库根目录执行（Worker 目录也可单独安装依赖）：

```bash
cd workers/alipay-store-api
npm install
npx wrangler login
```

### 5.1 创建 KV 命名空间

```bash
npx wrangler kv namespace create STORE_KV
```

将返回的 `id` 填入 `wrangler.toml` 的 `[[kv_namespaces]]` 段，替换 `REPLACE_WITH_YOUR_KV_NAMESPACE_ID`。

### 5.2 非敏感配置（`wrangler.toml` 的 `[vars]`）

| 变量 | 说明 | 默认/示例 |
| --- | --- | --- |
| `PAYMENT_MODE` | 运行模式：`demo` / `sandbox` / `production` | 仓库生产模板默认 `production`；本地沙箱用 `.dev.vars` 覆盖 |
| `ALIPAY_ENV` | 支付宝环境：`sandbox` / `production`（与 `PAYMENT_MODE` 配套） | 同上 |
| `PUBLIC_SITE_URL` | 前端站点地址，用于拼默认回跳 `${PUBLIC_SITE_URL}/pay/result/`（本地可覆盖为 `http://localhost:4321`） | 生产模板 `https://quceku.app` |
| `WORKER_PUBLIC_URL` | Worker 公网地址，用于拼 `notify_url=${WORKER_PUBLIC_URL}/api/alipay/notify`（本地可不填） | `https://ecom-space-alipay-store-api.<子域>.workers.dev` |
| `ALIPAY_NOTIFY_URL` | 显式异步通知地址（优先级高于 `WORKER_PUBLIC_URL`） | 可选 |
| `ALIPAY_GATEWAY_URL` | 自定义支付宝网关（缺省按模式自动选择） | 可选 |
| `ALLOWED_ORIGINS` | CORS 前端来源白名单，英文逗号分隔 | 生产模板 `https://quceku.app`（不放宽其他来源；本地联调仅在 `.dev.vars` 临时追加 localhost） |
| `ALLOWED_RETURN_ORIGINS` | `returnUrl` 允许回跳的 Origin 白名单，英文逗号分隔 | 生产模板显式 `https://quceku.app`（不放宽其他来源；仅未设置环境变量时回退内置默认） |
| `ALIPAY_SELLER_ID` | 可选，开启异步通知 `seller_id` 校验 | 可选 |
| `ORDER_TTL_SECONDS` | 待支付订单有效期，默认 `900`（15 分钟） | `900` |
| `RESTOCK_THRESHOLD` | 库存预警阈值（仅用于管理台汇总 `lowStock` 标记） | `5` |

### 5.3 敏感配置（`wrangler secret put` 注入，严禁写进仓库）

```bash
npx wrangler secret put ALIPAY_APP_ID
npx wrangler secret put ALIPAY_PRIVATE_KEY
npx wrangler secret put ALIPAY_PUBLIC_KEY
npx wrangler secret put ADMIN_TOKEN
```

说明：

- `ALIPAY_APP_ID`：支付宝开放平台应用 APPID（沙箱或正式）。
- `ALIPAY_PRIVATE_KEY`：应用私钥 PEM（PKCS#8）。支持完整多行 PEM、单行带 `\n` 转义，或去掉头尾的纯 Base64；也可从文件管道输入：

```bash
# Git Bash / macOS / Linux
cat app_private_pkcs8.pem | npx wrangler secret put ALIPAY_PRIVATE_KEY

# PowerShell
Get-Content app_private_pkcs8.pem -Raw | npx wrangler secret put ALIPAY_PRIVATE_KEY
```

- `ALIPAY_PUBLIC_KEY`：**支付宝公钥** PEM（用来验证异步通知与同步响应）。
- `ADMIN_TOKEN`：管理接口 Bearer 令牌，请使用足够长的随机值，例如：

```bash
openssl rand -hex 32
```

本地开发时将 `.dev.vars.example` 复制为 `.dev.vars` 并填入测试值；`.dev.vars` 已被 `.gitignore` 忽略，**不要提交**。

### 5.4 运行模式判定（从高到低）

1. `PAYMENT_MODE=demo` 或 `MOCK_MODE=true` → **`demo`**（离线演练，不调用支付宝，绝不伪装真实支付）；
2. 缺少 `ALIPAY_APP_ID` 或 `ALIPAY_PRIVATE_KEY` → 自动 **`demo`**；
3. `PAYMENT_MODE=sandbox` / `ALIPAY_ENV=sandbox` / 旧版 `ALIPAY_SANDBOX=true` → **`sandbox`**（默认网关 `https://openapi-sandbox.dl.alipaydev.com/gateway.do`）；
4. 其余（`production` 或未设置）→ **`production`**（默认网关 `https://openapi.alipay.com/gateway.do`）。

`GET /api/health` 会返回当前实际 `mode`，前端可据此展示演练/沙箱提示。

---

## 6. 老板/运维上线步骤：沙箱联调 → 正式收款

### 6.1 本地沙箱联调（`wrangler dev`）

1. 在仓库 `workers/alipay-store-api/` 下复制 `.dev.vars.example` 为 `.dev.vars`，按「方案 B：支付宝沙箱联调」填写：
   - `PAYMENT_MODE="sandbox"`、`ALIPAY_ENV="sandbox"`；
   - `ALIPAY_APP_ID` = 沙箱应用 APPID（open.alipay.com → 开发者中心 → 沙箱环境 → 沙箱应用）；
   - `ALIPAY_PRIVATE_KEY` = 沙箱应用私钥（PKCS#8 PEM）；
   - `ALIPAY_PUBLIC_KEY` = 沙箱支付宝公钥（注意不是应用公钥）；
   - `ADMIN_TOKEN` = 本地测试令牌；
   - `PUBLIC_SITE_URL="http://localhost:4321"`（生产模板默认 `https://quceku.app`，本地联调可在 `.dev.vars` 覆盖）；本地联调 localhost 前端可在 `.dev.vars` 临时追加 `ALLOWED_ORIGINS` / `ALLOWED_RETURN_ORIGINS` 的 `http://localhost:4321`、`http://127.0.0.1:4321`，但严禁修改生产 `wrangler.toml` 放宽其他来源；`WORKER_PUBLIC_URL` 可留空（本地异步通知回调不可达时，靠 `GET /api/orders/status` 主动查单发卡）。
2. 启动：

```bash
cd workers/alipay-store-api
npx wrangler dev
```

3. 另开终端导入测试卡密并验证健康检查：

```bash
curl http://127.0.0.1:8787/api/health
# 期望 mode == "sandbox"

curl -X POST http://127.0.0.1:8787/api/admin/stock/import \
  -H "Authorization: Bearer <ADMIN_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"skuId":"chatgpt-plus","codes":["SANDBOX-CODE-1","SANDBOX-CODE-2"]}'

curl -X POST http://127.0.0.1:8787/api/orders/create \
  -H "Content-Type: application/json" \
  -d '{"skuId":"chatgpt-plus","quantity":1,"isStorePro":true,"returnUrl":"http://localhost:4321/pay/result/"}'
```

4. 用浏览器打开创建订单返回的 `payRedirectUrl`（`http://127.0.0.1:8787/api/orders/pay?orderNo=...&token=...`），页面会自动 POST 跳转到支付宝沙箱收银台。
5. 沙箱付款（二选一）：
   - **沙箱账号登录付款（PC 推荐）**：在沙箱收银台页面用**沙箱买家账号**登录（沙箱应用页面可查看沙箱买家账号 / 登录密码 / 支付密码）完成付款；
   - **安卓手机沙箱版支付宝扫码**：在安卓真机安装「沙箱版支付宝」，用沙箱账号登录后扫收银台二维码付款（iOS 沙箱版 App 支持受限，建议用沙箱账号登录方式）。
6. 付款成功后：
   - 支付宝会异步回调 `notify_url`（公网地址可配内网穿透到 `ALIPAY_NOTIFY_URL`）；
   - 即使本地收不到通知，前端轮询 `GET /api/orders/status` 也会主动调用 `alipay.trade.query` 完成发卡（本地联调推荐以此验证）；
   - 在沙箱「交易查询 / 商家后台」可对交易发起退款，或在管理端用 `POST /api/admin/orders/refund`、`GET /api/admin/orders/refund-query`、`POST /api/admin/orders/close` 联调完整生命周期。
7. 验证 `returnUrl` 回跳：付款后支付宝会 302 回 `returnUrl?orderNo=...`，结果页**必须再次调用 `/api/orders/status`** 确认状态与取卡密，绝不能仅凭回跳判断支付成功。

### 6.2 部署到 Cloudflare Workers（线上）

1. 确认 `wrangler.toml` 已填写 KV `id`，显式设置 `PUBLIC_SITE_URL`、`ALLOWED_ORIGINS`、`ALLOWED_RETURN_ORIGINS` 为 `https://quceku.app`（不放宽其他来源），并填入 `WORKER_PUBLIC_URL` 或 `ALIPAY_NOTIFY_URL`（指向 Worker 的公网 HTTPS 地址 `/api/alipay/notify`）。
2. 执行第 5.3 节 4 条 `wrangler secret put`（先用沙箱凭证则保持 `PAYMENT_MODE="sandbox"`）。
3. 部署：

```bash
cd workers/alipay-store-api
npx wrangler deploy
```

4. 记录 Worker 地址（如 `https://ecom-space-alipay-store-api.<subdomain>.workers.dev`）或绑定自定义域名；如修改了 `WORKER_PUBLIC_URL` / `ALIPAY_NOTIFY_URL` 需重新 deploy。
5. 支付宝异步通知地址必须是公网可访问的 HTTPS URL，且不要经过会改写表单请求体的代理。
6. 上线后用沙箱或最小金额真实支付一笔，验证：创建订单返回 `payRedirectUrl` 可唤起支付宝收银台 → 支付后 `status` 返回 `PAID` 与卡密 → 重放通知/重复查单不二次扣库存。

### 6.3 正式上线：签约 aipay.alipay.com 后切换 `ALIPAY_ENV=production`

1. 在 [aipay.alipay.com](https://aipay.alipay.com/) 完成 **Alipay AI 付 / Vibe Pay（网页应用收款）** 签约并开通「电脑网站支付 / 手机网站支付」对应能力，获取**正式**应用的：
   - 正式 `APPID`；
   - 正式应用私钥（PKCS#8 PEM，务必用支付宝密钥工具生成并上传应用公钥）；
   - 正式**支付宝公钥**；
   - 建议记下商户 PID 作为 `ALIPAY_SELLER_ID`。
2. 用 `wrangler secret put` 替换为正式凭证（严禁写入任何文件）：

```bash
npx wrangler secret put ALIPAY_APP_ID
npx wrangler secret put ALIPAY_PRIVATE_KEY
npx wrangler secret put ALIPAY_PUBLIC_KEY
# 如启用商户校验：
npx wrangler secret put ALIPAY_SELLER_ID   # 或在 wrangler.toml [vars] 配置
```

3. 修改 `wrangler.toml` 的 `[vars]`：

```toml
PAYMENT_MODE = "production"
ALIPAY_ENV = "production"
PUBLIC_SITE_URL = "https://quceku.app"
ALLOWED_ORIGINS = "https://quceku.app"
ALLOWED_RETURN_ORIGINS = "https://quceku.app"
WORKER_PUBLIC_URL = "https://ecom-space-alipay-store-api.<你的子域>.workers.dev"
```

（如使用自定义网关才设置 `ALIPAY_GATEWAY_URL`；正式环境保持 `MOCK_MODE`、`ALIPAY_SANDBOX` 未设置或 `false`。）

4. 重新部署并核对运行模式：

```bash
npx wrangler deploy
curl https://<你的Worker域名>/api/health
# 期望：mode == "production"，gateway == "https://openapi.alipay.com/gateway.do"
```

5. 正式环境冒烟：
   - 管理端导入正式卡密；
   - 前端 / 手工 `POST /api/orders/create` 创建一笔最小金额订单，打开 `payRedirectUrl` 确认跳转 `openapi.alipay.com` 正式收银台并能真实支付；
   - 支付后确认 `/api/orders/status` 返回 `PAID` + `activationCode`，并在支付宝商家后台确认异步通知送达、重发通知不会重复扣库存；
   - 用管理端 `refund` + `refund-query`、`close` 各验证一次。
6. 若需回滚到沙箱：将 `PAYMENT_MODE` / `ALIPAY_ENV` 改回 `sandbox` 并重新用沙箱凭证 `wrangler secret put` 后 deploy。

---

## 7. 前端对接契约（Stage 2 前端工程师专用）

Base URL：`https://<你的 Worker 域名>`（本地演练 `http://127.0.0.1:8787`）。

通用约定：

- 除 `GET /api/orders/pay`（返回 HTML）与 `POST /api/alipay/notify`（纯文本）外，请求与响应均为 `application/json; charset=utf-8`；
- 所有 JSON 响应带 `Cache-Control: no-store`；
- 响应统一 `{ "ok": true, ... }`；错误统一：

```json
{ "ok": false, "error": "可展示给用户的中文错误信息", "code": "MACHINE_READABLE_CODE" }
```

- **永远不要在前端计算或提交价格**：请求里不要传 `amount / price / total_amount`，即使传了服务端也会忽略；页面展示的金额、商品名、`skuTitle`、`bizType` 一律以 `POST /api/orders/create` 响应为准。
- `queryToken` 等同于取货凭证，仅保存在当前页面/会话内存（可用 `sessionStorage` 存 `orderNo + queryToken` 以支持刷新后继续查询），不要写入 URL 分享、不要打日志、不要放入统计埋点。
- **同步回跳（`returnUrl`）不是支付成功依据**：`/pay/result/` 页面必须用 `orderNo + queryToken` 调用 `GET /api/orders/status`，拿到 `PAID` 才展示卡密。

### 7.1 健康检查

`GET /api/health`

响应 `200`：

```json
{
  "ok": true,
  "service": "alipay-store-api",
  "version": "2.0.0",
  "mode": "production",
  "gateway": "https://openapi.alipay.com/gateway.do",
  "payMethod": "alipay_page_pay",
  "skuCount": 10,
  "activeSkuCount": 10,
  "notifyUrlConfigured": true,
  "cors": {
    "configured": true,
    "allowedOrigins": ["https://quceku.app"],
    "returnUrlOrigins": ["https://quceku.app"],
    "returnUrlOriginsConfigured": true,
    "publicSiteUrl": "https://quceku.app"
  },
  "time": "..."
}
```

`mode` 取值：`demo` / `sandbox` / `production`（`demo` 时 `gateway` 为 `"demo"`）。**不会返回任何密钥。**

### 7.2 创建订单（统一入口，PC + 手机浏览器）

`POST /api/orders/create`

请求体：

```json
{
  "skuId": "chatgpt-plus",
  "quantity": 1,
  "contact": "buyer@example.com",
  "isStorePro": true,
  "bizType": "store",
  "returnUrl": "https://quceku.app/pay/result/"
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `skuId` | 是 | 目录 SKU，见第 3 节 10 个 ID |
| `quantity` | 否 | 整数 1–20，缺省 1 |
| `contact` | 否 | 联系方式（≤128 字符），仅用于售后与管理员补发 |
| `isStorePro` | 否 | `true` 时商店商品按会员价 `memberPrice`，否则按参考价 `referencePrice`；对 `membership` 与 `store-pro` 无效（固定价） |
| `bizType` | 否 | `membership` / `store`，可选强校验：与 SKU 归属不符返回 `400 BIZ_TYPE_MISMATCH`，非法值 `400 INVALID_BIZ_TYPE` |
| `returnUrl` | 否 | 支付完成后的回跳地址，必须命中白名单；缺省 `${PUBLIC_SITE_URL}/pay/result/`（生产模板默认 `https://quceku.app/pay/result/`，同时认可 `https://quceku.app/store/` 等同源路径）。服务端会自动附加 `orderNo` 查询参数，非法返回 `400 INVALID_RETURN_URL` |

响应 `200`：

```json
{
  "ok": true,
  "orderNo": "EC202612151000001A2B3C4D",
  "queryToken": "48位十六进制随机令牌",
  "skuId": "chatgpt-plus",
  "skuTitle": "ChatGPT Plus 官方月度代充",
  "skuName": "ChatGPT Plus 官方月度代充",
  "bizType": "store",
  "quantity": 1,
  "unitPrice": "138.00",
  "amount": "138.00",
  "status": "PENDING",
  "mode": "production",
  "payMethod": "alipay_page_pay",
  "payRedirectUrl": "https://<worker>/api/orders/pay?orderNo=EC...&token=...",
  "payFormHtml": "<form id=\"alipaysubmit\" ...>...</form><script>...</script>",
  "returnUrl": "https://quceku.app/pay/result/?orderNo=EC...",
  "expiresAt": "2026-12-15T10:15:00.000Z",
  "isStorePro": true
}
```

前端处理要点：

- 保存 `orderNo`、`queryToken`、`expiresAt`、`returnUrl`（建议 `sessionStorage` 一份，供 `/pay/result/` 恢复查询）。
- **唤起支付宝收银台**（二选一，推荐第一种）：
  1. **跳转支付页**：`window.location.href = payRedirectUrl` 或新窗口打开。`GET /api/orders/pay` 返回标准 `text/html` 页面，自动 `<form method="POST" action="https://<gateway>?charset=utf-8">` 提交到支付宝收银台，PC 浏览器可扫码或登录账号付款，手机浏览器进入 H5 收银台；
  2. **直接插入官方表单**：当前页把 `payFormHtml` 写入容器或 `document.write`（只在前端自己创建的弹窗里使用，服务端已做 HTML 转义）。
- `mode === "demo"`：当前是离线/演示环境，**不会产生任何真实扣款**；`payRedirectUrl` 打开的是服务端渲染的「DEMO 演示模式 · 非真实支付」确认页，页面上可一键调用 `POST /api/orders/demo-confirm` 模拟支付成功并回跳 `returnUrl`。前端也可直接调用 `POST /api/orders/demo-confirm`。`sandbox` / `production` 模式不会出现 demo 页面，且 `demo-confirm` 返回 `403 DEMO_DISABLED`。
- 可能错误码：`400 MISSING_SKU / INVALID_SKU / INVALID_QUANTITY / INVALID_BIZ_TYPE / BIZ_TYPE_MISMATCH / INVALID_RETURN_URL`、`404 SKU_NOT_FOUND`、`409 SKU_INACTIVE / OUT_OF_STOCK`、`500 PAYMENT_NOT_CONFIGURED / PAYMENT_SIGN_ERROR`。

### 7.3 打开支付收银台页（`payRedirectUrl` 目标）

`GET /api/orders/pay?orderNo=<orderNo>&token=<queryToken>`

| 场景 | 响应 |
| --- | --- |
| `sandbox` / `production` 且订单 `PENDING` | `200`，`Content-Type: text/html; charset=utf-8`，标准自动提交 `<form method="POST" action="<gateway>?charset=utf-8">`，隐藏域含 `app_id / method=alipay.trade.page.pay / biz_content / sign / sign_type=RSA2 / timestamp / return_url / notify_url?`，自动提交到支付宝收银台 |
| `demo` 且订单 `PENDING` | `200` HTML「DEMO 演示模式 · 非真实支付」确认页，含订单金额、订单号、回跳地址与「模拟支付成功」按钮（提交 `POST /api/orders/demo-confirm`，无 JS 时服务端 303 回跳） |
| 订单已 `PAID` / `PAID_WAIT_RESTOCK` / `REFUNDED` | `302` 重定向到订单 `returnUrl` |
| 订单已 `CLOSED` | `409` HTML 提示页「订单已关闭」 |
| 订单已过期 | `410` HTML 提示页「订单已过期」 |
| 参数缺失 / 令牌错误 / 订单不存在 | `400 MISSING_PARAMS` / `403 FORBIDDEN` / `404 ORDER_NOT_FOUND`（JSON） |

### 7.4 查询订单状态（轮询 + 主动查单兜底）

`GET /api/orders/status?orderNo=<orderNo>&token=<queryToken>`

- 若本地订单仍为 `PENDING` 且订单模式为 `sandbox` / `production`（当前 Worker 非 demo），服务端会**自动调用 `alipay.trade.query` 主动查单**：验签 + 单号 + 金额精确到分核对通过后，按与异步通知完全相同的幂等逻辑发卡，并直接返回 `PAID` / `PAID_WAIT_RESTOCK`。
- 支付宝返回 `WAIT_BUYER_PAY` / `ACQ.TRADE_NOT_EXIST` / 网络异常 / 同步响应验签失败：保持 `PENDING`；支付宝返回 `TRADE_CLOSED` 时本地置为 `CLOSED`；`TRADE_SUCCESS` 但金额不一致返回 `502 ALIPAY_AMOUNT_MISMATCH` 且不发卡。
- 已支付 / 已关闭 / demo 订单不会触发网关请求。

`status` 枚举：

| `status` | 含义 | 前端展示 |
| --- | --- | --- |
| `PENDING` | 待支付（未过期） | 等待支付，继续每 2–3 秒轮询；超过 `expiresAt` 停止并提示重新下单 |
| `PAID` | 支付成功并已发卡 | 展示 `activationCode`（多条以 `\n` 分隔）与 `instructions` |
| `PAID_WAIT_RESTOCK` | 已收款但库存暂缺，等待补发 | 展示「已支付，等待补发」，允许用户稍后凭保存的 `orderNo + queryToken` 再次查询；补发完成后同一接口变为 `PAID` |
| `EXPIRED` | 超过支付时限未支付 | 提示重新下单 |
| `CLOSED` | 订单已关闭（管理员关单或支付宝返回 TRADE_CLOSED） | 提示重新下单 |
| `REFUNDED` | 订单已退款 | 展示已退款与 `refundedAmount` |

响应 `200` 公共字段：

```json
{
  "ok": true,
  "orderNo": "EC...",
  "status": "PAID",
  "skuId": "chatgpt-plus",
  "skuName": "ChatGPT Plus 官方月度代充",
  "skuTitle": "ChatGPT Plus 官方月度代充",
  "bizType": "store",
  "quantity": 1,
  "amount": "138.00",
  "mode": "sandbox",
  "isStorePro": true,
  "expiresAt": "2026-12-15T10:15:00.000Z"
}
```

按状态附加字段：

- `PAID`：`activationCode`、`instructions`、`paidAt`；（若发生过部分退款）`refundedAmount`
- `PAID_WAIT_RESTOCK`：`paidAt`、`instructions`、`message`（"支付已成功，当前卡密库存暂缺，客服正在补发，请稍后刷新查询。"）
- `EXPIRED`：`message`（"订单已超过支付时限，请重新下单。"）
- `CLOSED`：`closedAt`、`message`（"订单已关闭，请重新下单。"）
- `REFUNDED`：`paidAt`、`refundedAmount`、`message`（"订单已退款。"）

可能错误：`400 MISSING_PARAMS`、`403 FORBIDDEN`（令牌错误）、`404 ORDER_NOT_FOUND`（含待支付订单 KV TTL 到期后查询，前端按过期处理）、`502 ALIPAY_AMOUNT_MISMATCH`。

说明：`PENDING` / `EXPIRED` / `CLOSED` 响应不会包含卡密；待支付订单 KV TTL 默认 15 分钟，超时未支付可能直接返回 `404 ORDER_NOT_FOUND`。

### 7.5 离线模拟支付（仅 `demo` 模式）

`POST /api/orders/demo-confirm`

请求体（JSON 或 `application/x-www-form-urlencoded` 表单均可）：

```json
{ "orderNo": "EC...", "token": "<queryToken>" }
```

- JSON 请求：响应 `200`，结构与 `GET /api/orders/status` 成功视图一致（`PAID` / `PAID_WAIT_RESTOCK`）；
- 表单请求（或 `Accept: text/html`）：成功后 `303` 重定向到 `returnUrl`（带 `orderNo`），供 demo 确认页无 JS 兜底；
- 重复调用幂等，不会二次发卡；`tradeNo` 记为 `DEMO-<orderNo>`；
- 错误：`403 DEMO_DISABLED`（当前 Worker 处于 sandbox / production）、`409 MODE_MISMATCH`（该订单不是 demo 订单）、`409 ORDER_EXPIRED`、`409 ORDER_CLOSED`、`403 FORBIDDEN`、`404 ORDER_NOT_FOUND`。
- 旧版 `POST /api/orders/mock-pay` 仍保留为同一逻辑的别名（`tradeNo` 前缀 `MOCK-`），demo 下可用，非 demo 返回 `404 MOCK_DISABLED`。

### 7.6 支付结果页 `/pay/result/` 约定（Stage 2 必读）

- 回跳地址统一为 `${PUBLIC_SITE_URL}/pay/result/`（生产模板默认 `https://quceku.app/pay/result/`；显式 `returnUrl` 须命中 `ALLOWED_RETURN_ORIGINS`）。
- 支付宝回跳时带 `?orderNo=EC...`，**不携带 `queryToken`**；前端从 `sessionStorage` 取出下单时保存的 `queryToken`（同一浏览器会话）。
- 结果页逻辑：
  1. 解析 `orderNo`；找不到本地 `queryToken` 时提示「请回到订单页查询」，不要展示任何「支付成功」文案；
  2. 立即并每 2 秒调用 `GET /api/orders/status?orderNo=...&token=...`，直到 `PAID` / `PAID_WAIT_RESTOCK` / `EXPIRED` / `CLOSED` / `REFUNDED` 或超时；
  3. `PAID` 展示卡密与使用说明，并提示用户妥善保存；
  4. **绝不以 URL 回跳参数、`return_url` 到达与否判断支付成功**，一切以 `/api/orders/status` 为准。

### 7.7 支付宝异步通知（仅支付宝服务器调用）

`POST /api/alipay/notify`，`Content-Type: application/x-www-form-urlencoded`。

- 校验顺序：`app_id` / 支付宝公钥已配置 → `sign_type=RSA2` 且 RSA2 验签通过 → `app_id` 一致 →（配置了 `ALIPAY_SELLER_ID` 时）`seller_id` 一致 → `trade_status` 为 `TRADE_SUCCESS` / `TRADE_FINISHED` → 订单号合法且订单存在 → 拒绝 demo 订单 → `total_amount` 与订单金额精确到分一致 → 幂等发卡；
- 任意校验失败或异常：**HTTP 400**，响应纯文本 `failure`；
- 处理成功（含重复通知、已 `PAID` / `PAID_WAIT_RESTOCK` 订单重放、`TRADE_FINISHED`）：**HTTP 200**，响应纯文本 `success`；
- 重复通知不会重复扣减库存；库存不足时订单记为 `PAID_WAIT_RESTOCK` 并保留 `tradeNo / paidAt / paidAmountCents`，仍返回 `success` 避免支付宝持续重试；
- 订单已 `CLOSED` / `REFUNDED` 时返回 `400 failure`。

### 7.8 管理接口（需 `Authorization: Bearer <ADMIN_TOKEN>`）

鉴权失败：缺少/错误令牌 `401 UNAUTHORIZED`；服务端未配置 `ADMIN_TOKEN` 返回 `503 ADMIN_NOT_CONFIGURED`。

| 方法与路径 | 请求 | 响应要点 |
| --- | --- | --- |
| `POST /api/admin/orders/refund` | JSON `{ orderNo, amount?, reason?, outRequestNo? }`；`amount` 缺省为剩余可退金额，最多两位小数 | 调用 `alipay.trade.refund`；`{ ok:true, orderNo, outRequestNo, refundAmount, refundedAmount, remainingRefundable, refundStatus, fundChange, status, mode, refund }`；相同 `outRequestNo` 重放幂等返回（`idempotent:true`）；全额退款后订单 `REFUNDED`，部分退款保持 `PAID` 并累计 `refundedAmount`；demo 订单本地模拟；错误：`409 ORDER_NOT_REFUNDABLE / ORDER_NOT_FOUND`、`400 INVALID_REFUND_AMOUNT / REFUND_AMOUNT_EXCEEDED`、`502 ALIPAY_REFUND_FAILED / ALIPAY_RESPONSE_SIGN_INVALID / ALIPAY_GATEWAY_ERROR`、`503 PAYMENT_NOT_CONFIGURED` |
| `GET /api/admin/orders/refund-query?orderNo=&outRequestNo=` | Query 参数 | 旧只读退款查询接口：调用 `alipay.trade.fastpay.refund.query`；`{ ok:true, orderNo, outRequestNo, found, refundStatus, refundAmount, refundFee, totalAmount, tradeNo, orderStatus, mode }`；支付宝 `ACQ.TRADE_NOT_EXIST` 返回 `found:false / refundStatus:"NOT_FOUND"`；查到 `REFUND_SUCCESS` 会同步订单退款累计并置 `REFUNDED`；demo 订单本地模拟；错误：`400 MISSING_ORDER_NO / MISSING_OUT_REQUEST_NO / INVALID_OUT_REQUEST_NO`、`404 ORDER_NOT_FOUND`、`502 ALIPAY_REFUND_QUERY_FAILED / ALIPAY_RESPONSE_SIGN_INVALID`。该接口不能发起或撤销退款；仅落 D1 的人工单未镜像到旧 KV 时可能返回 `404 ORDER_NOT_FOUND`，不能据此认定未退款 |
| `POST /api/admin/orders/close` | JSON `{ orderNo }` | 调用 `alipay.trade.close` 关闭未支付订单；`{ ok:true, orderNo, status:"CLOSED", closedAt, alreadyClosed, mode }`；已关闭订单幂等返回 `alreadyClosed:true`；支付宝 `ACQ.TRADE_NOT_EXIST` 视为已关单；已支付订单 `409 ORDER_PAID`；demo 订单本地模拟；错误：`502 ALIPAY_CLOSE_FAILED / ALIPAY_RESPONSE_SIGN_INVALID` |
| `POST /api/admin/orders/fulfill` | JSON `{ orderNo }` | 对 `PAID_WAIT_RESTOCK` 订单补发：成功返回 `PAID` 视图；库存仍不足 `409 STILL_OUT_OF_STOCK`；未支付 `409 ORDER_NOT_PAID`；已关闭/已退款 `409 ORDER_CLOSED`；已支付幂等返回原结果 |
| `POST /api/admin/stock/import` | JSON `{ skuId, codes: string[] \| string }` 或 `{ items: [{ skuId, codes }] }` | `{ ok:true, skuId, added, duplicates, total }`（批量含 `results` 与汇总）；自动去重 |
| `GET /api/admin/stock/summary` | 无 | `{ ok:true, stocks:[{ skuId, name, bizType, active, remaining, lowStock }], waitRestockOrders:[...], restockThreshold, totals:{ skuCount, totalCodes, waitRestockCount }, updatedAt }` |
| `POST /api/admin/catalog/sync` | JSON `{ items:[{ skuId, name, memberPrice, referencePrice, active?, bizType?, category?, spec?, delivery?, instructions?, badges? }], source? }` | `{ ok:true, synced, total, skus, source, updatedAt }`；写入 KV `catalog:default`；白名单清洗，丢弃任何成本/利润字段；未同步的架构字段沿用默认或旧值 |

### 7.9 CORS 与常见错误码

- 允许来源：生产模板 `ALLOWED_ORIGINS` 显式仅为 `https://quceku.app`，响应只回显命中的 `Origin` 并带 `Vary: Origin`；环境变量未设置时内置回退默认仍为 github.io 站点 + `http://localhost:4321` + `http://127.0.0.1:4321`（仅兼容旧部署，生产模板不得依赖）；
- 预检 `OPTIONS`：允许来源 `204`（`Access-Control-Allow-Methods: GET, POST, OPTIONS`、`Access-Control-Allow-Headers: Content-Type, Authorization`）；非白名单 `403 CORS_FORBIDDEN`；
- 其他通用错误：`404 NOT_FOUND`、`405 METHOD_NOT_ALLOWED`、`400 INVALID_JSON / INVALID_BODY`、`413 PAYLOAD_TOO_LARGE`、`500 INTERNAL_ERROR`。

### 7.10 前端 `fetch` 示例

```js
const API_BASE = 'https://<你的 Worker 域名>';

async function createOrder(payload) {
  const res = await fetch(`${API_BASE}/api/orders/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload), // { skuId, quantity, isStorePro, contact, bizType, returnUrl }
  });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(data.error || `下单失败（${res.status}）`);
  // 保存 data.orderNo / data.queryToken / data.expiresAt 到 sessionStorage
  return data; // { orderNo, queryToken, amount, skuTitle, bizType, mode, payRedirectUrl, payFormHtml, returnUrl, expiresAt, ... }
}

async function queryOrder(orderNo, queryToken) {
  const url = `${API_BASE}/api/orders/status?orderNo=${encodeURIComponent(orderNo)}&token=${encodeURIComponent(queryToken)}`;
  const res = await fetch(url, { cache: 'no-store' });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(data.error || `查询失败（${res.status}）`);
  return data; // status: PENDING | PAID | PAID_WAIT_RESTOCK | EXPIRED | CLOSED | REFUNDED
}

async function demoConfirm(orderNo, token) {
  const res = await fetch(`${API_BASE}/api/orders/demo-confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ orderNo, token }),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(data.error || `模拟支付失败（${res.status}）`);
  return data;
}
```

---

## 8. KV 数据结构

| Key | Value | 说明 |
| --- | --- | --- |
| `stock:<skuId>` | JSON 字符串数组 `["CODE-1","CODE-2"]` | 卡密池，按队列顺序发放；导入自动去重 |
| `order:<orderNo>` | JSON 订单对象（含 `mode / bizType / payMethod / returnUrl / notifyUrl / refunds / refundedAmountCents / closedAt` 等） | `PENDING` 写入带 TTL（默认 900 秒）；支付/补发后保留 7 天便于查码；退款记录保留 30 天 |
| `catalog:default` | `{ items: [...], updatedAt }` | 统一目录覆盖层，只含白名单字段；未覆盖的 SKU 使用内置默认目录；兼容读取旧 key `catalog:current` |

订单状态机：

```text
PENDING ──支付成功且有库存──▶ PAID ──部分退款──▶ PAID（累计 refundedAmount）
   │                            │
   │                            ├─全额退款──▶ REFUNDED
   │                            └─管理员关单被拒（409 ORDER_PAID）
   ├─支付成功但库存耗尽──▶ PAID_WAIT_RESTOCK ──补货 fulfill──▶ PAID
   ├─管理员关单 / 支付宝 TRADE_CLOSED──▶ CLOSED
   └─超时未支付──▶ 查询视图 EXPIRED（KV 到期后 404）
```

---

## 9. 自测与类型校验

离线自测（零外部依赖、零真实网络：真实临时 RSA-2048 密钥 + 内存 KV + fetch 桩）：

```bash
node workers/alipay-store-api/tests/self-test.mjs
```

覆盖 63 项：

1. RSA2 签名/验签、`buildRequestSignContent`（出站，含 `sign_type`）/ `buildNotifySignContent`（入站，剔除 `sign` 与 `sign_type`）、`normalizePem`、`buildPagePayParams`、`buildAutoSubmitFormHtml`（POST 自动提交表单）、`verifyAlipayNotify`、网关解析、北京时间、同步响应按原始 JSON 节点验签、`parseNotifyForm`、trade.query / refund / refund.query / close 参数构造；
2. 统一目录 10 个 SKU 定价与 `site-config.ts` 对齐、主站会员 vs 商店定价隔离、`sanitizeCatalogItem` 白名单脱敏、KV `catalog:default` 覆盖与旧 key 兼容、金额精确到分；
3. 运行模式判定（demo / sandbox / production / 旧开关注入）、`/api/health` 字段与零密钥泄露、CORS 白名单 / 预检；
4. `returnUrl` 防开放重定向（默认 `/pay/result/`、子路径、白名单内保留 query、14 种绕过写法拒绝、环境变量覆盖、下单阻尼）；
5. 创建订单（demo 自动/显式强制、服务端计价忽略前端金额、`isStorePro` 与 `bizType` 隔离、参数与库存校验）；
6. `alipay.trade.page.pay` 沙箱/正式/自定义网关、`notify_url` 生成与省略、`GET /api/orders/pay`（HTML 自动提交表单 / demo 演示页 + XSS 转义 / 已支付 302 / 过期 410 / 已关闭 409）；
7. `demo-confirm`（JSON + urlencoded 303、幂等、过期、非 demo 403、真实订单 `MODE_MISMATCH`）、旧版 `mock-pay`；
8. 异步通知 400 failure 全失败分支（签名/篡改金额/篡改单号/sign_type/app_id/seller_id/trade_status/少付/未知订单/缺公钥/非 POST 405）、成功 200 success 幂等发卡、并发抢最后 1 条库存降级 `PAID_WAIT_RESTOCK` 与补货 `fulfill`；
9. `GET /api/orders/status` 主动 `alipay.trade.query`（验签、金额核对、幂等发卡、WAIT_BUYER_PAY / 40004 / 网络异常 / 金额不一致 502 / 验签失败 / 单号不一致 / TRADE_CLOSED / production 网关 / demo 不发请求）；
10. 管理端 `refund` / `refund-query` / `close`（鉴权、全额/部分退款、`outRequestNo` 幂等、超退拒绝、`fund_change=N` → PROCESSING → REFUND_SUCCESS 累计、失败 502 分支、demo 本地模拟、已支付不可关单）；
11. 旧版管理接口兼容（stock import / summary、catalog sync 脱敏与即时价格生效、fulfill）；
12. 路由兜底（未知路由 404、尾斜杠归一化、方法不匹配、非法 JSON）。

预期输出末尾：

```text
通过 63 项，失败 0 项
全部通过（PASS）
```

TypeScript 类型校验：

```bash
npx tsc -p workers/alipay-store-api/tsconfig.json --noEmit
```

---

## 10. 运维与安全清单

- [ ] `ALIPAY_APP_ID` / `ALIPAY_PRIVATE_KEY` / `ALIPAY_PUBLIC_KEY` / `ADMIN_TOKEN` 全部用 `wrangler secret put` 注入，仓库中无真实密钥；
- [ ] 正式环境 `PAYMENT_MODE="production"`、`ALIPAY_ENV="production"`，`MOCK_MODE` / `ALIPAY_SANDBOX` 未开启；
- [ ] 生产 `wrangler.toml` 的 `PUBLIC_SITE_URL`、`ALLOWED_ORIGINS`、`ALLOWED_RETURN_ORIGINS` 均显式且仅设为 `https://quceku.app`（不放宽到其他来源/通配符/路径；本地开发只在 `.dev.vars` 临时覆盖）；
- [ ] `WORKER_PUBLIC_URL` 或 `ALIPAY_NOTIFY_URL` 指向公网 HTTPS Worker 地址；
- [ ] 私钥使用 PKCS#8 PEM；`ALIPAY_PUBLIC_KEY` 填的是支付宝公钥而非应用公钥；
- [ ] 上线后先沙箱联调（`wrangler dev` + 沙箱买家账号登录 / 安卓沙箱版支付宝扫码），再切正式凭证做最小金额真实支付，验证下单、收银台、通知、主动查单、退款、关单与通知重放幂等；
- [ ] 定期备份卡密池；`ADMIN_TOKEN` 泄露时立即 `wrangler secret put ADMIN_TOKEN` 轮换；
- [ ] 本实现使用 isolate 内键控锁保证同一实例内幂等；Cloudflare KV 为最终一致存储，极端高并发多实例场景如需强一致扣库存，建议后续迁移到 Durable Objects。

---

## 11. 商店核心后端（订单 / 支付 / 库存 / 年卡，D1 持久化）

在原有 KV 收款与卡密流程之上新增 **Cloudflare D1（SQLite，免费层可用）** 持久层，绑定名 `STORE_DB`，迁移文件 `migrations/0001_store_core.sql`（`store_orders` / `store_memberships` / `store_stock_codes` / `store_order_events`）与 `migrations/0002_manual_trade_no_unique.sql`（人工单 `trade_no` 部分唯一索引，防同一流水跨单重复核账）。旧接口、旧 KV 数据与旧测试保持兼容。

### 11.1 绑定、迁移与配置

```bash
# 1. 创建 D1 与 KV（KV 若已存在可复用）
npx wrangler d1 create ecom-space-store
npx wrangler kv namespace create STORE_KV
# 2. 把返回的 database_id / id 填入 wrangler.toml 的 [[d1_databases]] / [[kv_namespaces]]
# 3. 执行迁移
npx wrangler d1 migrations apply STORE_DB --local
npx wrangler d1 migrations apply STORE_DB --remote
# 4. 注入敏感配置（严禁写进仓库）
#    ALIPAY_APP_ID / ALIPAY_PRIVATE_KEY / ALIPAY_PUBLIC_KEY / ADMIN_TOKEN
```

| 名称 | 类型 | 说明 |
| --- | --- | --- |
| `STORE_DB` | D1 binding | 商店订单、年卡、库存码、审计事件（必填；新契约接口未绑定时返回 `500 STORE_NOT_CONFIGURED`） |
| `STORE_KV` | KV binding | 既有 `order:*` / `stock:*` / `catalog:default`，并镜像新订单状态供旧接口读取 |
| `ENVIRONMENT` | var | `production` / `prod` 触发生产锁；`PAYMENT_MODE` 或 `ALIPAY_ENV` 为 `production` 时同样上锁 |
| `STORE_ONLINE_CONFIRMED_SKUS` | var | 显式放行在线支付的商店 skuId（英文逗号分隔，逐项精确匹配；`*`、空白与非法项会被丢弃，不表示全部）；生产默认/留空 = 全部拒绝 |
| `PUBLIC_STORE_ONLINE_ENABLED` | var | 单独的前端在线支付开关，默认 `false`；仅 `true` 时前端展示在线支付，服务端仍校验清单（不依赖该开关） |
| `STORE_MEMBER_DURATION_DAYS` | var | 年卡有效期天数，默认 `365` |

**生产仅人工接单（默认配置）**：`ENVIRONMENT="production"`、`STORE_ONLINE_CONFIRMED_SKUS=""`、`PUBLIC_STORE_ONLINE_ENABLED="false"`，即使不配置任何支付宝凭证：
- ✅ 可用：`/api/store/manual` 持久人工下单、`/api/store/lookup` 查单、`/api/store/member` 年卡恢复、`/api/admin/orders`、`/api/admin/fulfill` 授权核款/履约/售后、`/api/admin/stock/import`；
- ⛔ 拒绝：`/api/orders/create` 在线下单 `403 ONLINE_SKU_NOT_CONFIRMED`（清单放行但缺支付宝凭证时 `500 PAYMENT_NOT_CONFIGURED`，绝不落 demo 单）；`/api/orders/demo-confirm` `403 DEMO_DISABLED`、`/api/orders/mock-pay` `404 MOCK_DISABLED`、演示支付页 `403 DEMO_DISABLED`；
- ⛔ 旧接口不会产生假到账：旧 KV demo 待支付单仍为 `PENDING`；`/api/alipay/notify` 缺公钥/验签失败返回 400 `failure`；旧 `/api/admin/orders/fulfill` 对旧 KV 未支付单返回 `409 ORDER_NOT_PAID`（仅存在于 D1 的人工单未镜像进旧 KV 时返回 `404 ORDER_NOT_FOUND`）；旧 `/api/admin/orders/refund` 对未支付单返回 `409 ORDER_NOT_REFUNDABLE`。

### 11.2 新契约接口（统一 `POST` JSON，无外层包装，非 2xx 返回 `{error, code}`）

商店前端使用独立基址 `PUBLIC_STORE_API_BASE`（主站 `PUBLIC_PAYMENT_API_BASE` 不变）；仅当 `PUBLIC_STORE_ONLINE_ENABLED === "true"` 时前端才可开启在线支付。

**人工下单** `POST /api/store/manual`
```json
// 请求 {skuId, quantity, requestId, memberProof?, expectedAmount?}
{"skuId":"chatgpt-plus","quantity":1,"requestId":"manual-20261217-001","expectedAmount":168}
// 200
{"orderId":"SO20261217103000A1B2C3D4","queryToken":"<48位hex>","amount":168,"status":"PENDING"}
```
- 金额为元（数字），由服务端按目录计价；`requestId` 幂等（同内容返回同单，不同内容 `409 REQUEST_ID_CONFLICT`）；`quantity` 1–20；未核款不发货。
- 可选 `expectedAmount`（元，最多两位小数）：传入时在落单前与会员价后的服务端应收金额比较，非法返回 `400 INVALID_EXPECTED_AMOUNT`，不符返回 `409 EXPECTED_AMOUNT_MISMATCH`（不消耗 `requestId`），不传则跳过该前端校验。
- 可选 `memberProof`（见下）经服务端校验后按会员价计价。
- 年卡 `store-pro` 仅允许 `quantity=1`（否则 `400 INVALID_QUANTITY`）；询价礼卡 `us-apple-gift` / `hk-apple-gift` 仅作询价展示，人工与在线下单均返回 `400 SKU_QUOTE_ONLY`。

**订单查询** `POST /api/store/lookup`
```json
// 请求 {orderId, queryToken}
{"orderId":"SO20261217103000A1B2C3D4","queryToken":"<48位hex>"}
// 200（expiresAt 仅年卡订单支付后出现；不返回任何卡密/凭证）
{"orderId":"SO20261217103000A1B2C3D4","skuId":"chatgpt-plus","quantity":1,"amount":168,"status":"PENDING","fulfillmentStatus":"UNFULFILLED"}
```
- `status`：`PENDING | PAID | CLOSED | REFUNDED`
- `fulfillmentStatus`：`UNFULFILLED | WAIT_RESTOCK | PENDING_FULFILLMENT | IN_PROGRESS | COMPLETED | AFTER_SALE | REVOKED`

**年卡会员** `POST /api/store/member`（跨设备恢复）
```json
// 方式 A：年卡订单凭据
{"orderId":"SO...","queryToken":"..."}
// 方式 B：memberProof = `${年卡orderId}.${年卡queryToken}`（也接受冒号分隔）
{"memberProof":"SO....<queryToken>"}
// 200
{"active":true,"expiresAt":"2027-12-17T02:30:00.000Z"}
```
- 年卡订单（`store-pro`）核款后生效；`memberProof` 可用于会员价下单（在线 `/api/orders/create` 或人工 `/api/store/manual` 的 `memberProof` 字段）。
- 服务端校验：无效/过期/已撤权 → `403 INVALID_MEMBER_PROOF`；仅传 `isStorePro:true` 而无有效凭证 → `403 MEMBER_PROOF_REQUIRED`；非年卡订单 → `400 NOT_MEMBERSHIP_ORDER`。
- 退款：部分退款不撤权；全额退款撤权（`active:false` 且保留原 `expiresAt`）。

**管理端订单列表** `POST /api/admin/orders`（`Authorization: Bearer <ADMIN_TOKEN>`）
```json
// 请求 {cursor?, status?, orderId?}；status 可为订单状态或履约状态
{}
// 200
{"orders":[{ "orderId":"SO...", "kind":"manual", "status":"PENDING", "fulfillmentStatus":"UNFULFILLED", "amount":168, "events":[...] }],"nextCursor":"..."}
```
- 每页 20 条，游标分页；`orderId` 精确查询返回单条（不存在返回 `{orders:[]}`）；非法状态/游标 `400 INVALID_STATUS` / `INVALID_CURSOR`。

**管理端核款与履约** `POST /api/admin/fulfill`（`Authorization: Bearer <ADMIN_TOKEN>`）
```json
// 请求 {orderId, action, note, requestId, receivedAmount?, channel?, reference?}
{"orderId":"SO...","action":"confirm_paid","note":"核对到账 ¥168.00；账单一致","receivedAmount":168,"channel":"alipay","reference":"TX-20261217-001","requestId":"op-20261217-001"}
// 200 返回最新订单视图（含 events 审计数组、action、requestId、idempotent）
```
- `action=confirm_paid`：仅人工单 `PENDING → PAID`（在线单需走验签通知/查单，返回 `409 ONLINE_ORDER_NEEDS_VERIFIED_PAYMENT`）；服务端强制凭据校验：
  - `note` 必填非空（`400 MISSING_PAYMENT_NOTE`）；`receivedAmount` 必填且与订单应收金额精确相等（缺失 `400 MISSING_RECEIVED_AMOUNT`、非法 `400 INVALID_RECEIVED_AMOUNT`、不符 `409 RECEIVED_AMOUNT_MISMATCH`）；`channel` 必填（`400 MISSING_PAYMENT_CHANNEL`）；`reference` 必填（`400 MISSING_PAYMENT_REFERENCE`），均做去空白校验；非字符串值拒绝。
  - `reference`（存入 `trade_no`）在人工单间全局唯一：其它订单已用同一流水返回 `409 PAYMENT_REFERENCE_DUPLICATE`（查询 + `0002` 部分唯一索引双保险）。同单同 `requestId` 重放优先于凭据校验并幂等返回。
  - 落库 `paid_amount_cents`、`trade_no`、`payment_confirmed_by='admin'`、`payment_confirmed_note`，并写 `confirm_paid` 事件明细 `{source:"manual_reconciliation", channel, reference, tradeNo, receivedAmountCents, expectedAmountCents}`；管理端订单视图返回 `paidAmount / tradeNo / paymentConfirmedBy / paymentConfirmedNote / paymentChannel / paymentReference`。
  - 仅纯 `note` 文本（无结构化金额/渠道/凭证）的调用不再视为有效核款凭据；服务端仅为旧 CLI 兼容保留对旧格式 `note` 前缀（含 `receivedAmount`、`channel`、`reference`）的兜底解析，显式结构化字段优先且校验规则一致。新调用必须显式传 `receivedAmount`、`channel`、`reference` 及非空 `note`；当前 `tools/merchant-ops` CLI 已发送结构化字段。
- `action=start`：`PAID + PENDING_FULFILLMENT → IN_PROGRESS`（或直发/年卡核款后直接 `COMPLETED`）；缺货 `WAIT_RESTOCK` 补货后重试 `start` 会重新分配库存并发货（成功写 `reallocatedFromRestock:true` 事件；仍缺货 `409 STOCK_NOT_READY`，订单保持 `WAIT_RESTOCK`）；重复 `start` 返回 `409 INVALID_STATE`，不重复扣库存。
- `action=complete`：必须已完成 `start`（`IN_PROGRESS`）或直发/年卡核款即 `COMPLETED` 的订单；未 `start` 直接完工返回 `409 INVALID_STATE`（缺货 `WAIT_RESTOCK` 亦然，不可跳过分派直接完工），重复 `complete` 返回 `409 ALREADY_COMPLETED`，均不重复扣库存或发码。
- `action=after_sale`：登记售后 → `AFTER_SALE`（保留原凭证与交付记录）；**售后登记不撤权**，年卡会员保持有效，以服务端为准。旧 CLI `order after-sale --type refund` 仅调用本动作登记售后工单，不会发起退款或撤销权益；实际退款须调用 `POST /api/admin/orders/refund`。
- 代充类（如 `chatgpt-plus`、`cursor-pro`）**代充凭证 `voucherCode` 与实际交付分离**：核款发凭证并进入 `PENDING_FULFILLMENT`，`start/complete` 记录操作与交付，不覆盖凭证；直发卡密类核款即 `COMPLETED` 并写 `deliveryCode`；库存不足进入 `WAIT_RESTOCK`，补货后 `start` 重新分配并进入履约。
- `requestId` 全局幂等：同单同动作重放返回当前视图且 `idempotent:true`，不重复发码/扣库存；跨单或跨动作复用返回 `409 REQUEST_ID_CONFLICT`。
- 退款：`POST /api/admin/orders/refund` 对人工单同样支持 `outRequestNo` 重放幂等（先按 `outRequestNo` 查重，返回 `idempotent:true` 与已存退款金额/当前状态）；跨订单复用已用 `outRequestNo` 返回 `409 REQUEST_ID_CONFLICT`；不可退状态 `409 ORDER_NOT_REFUNDABLE` / `409 ALREADY_REFUNDED`。部分退款累计已退金额并写 `refund_partial`，**不撤年卡权**；累计全额退款写 `refund` 并撤权（`revoke_membership`，会员 `active:false`），重放不重复退款/不重复撤权。旧 CLI 的 `order after-sale --type refund` 不是此退款接口（仅登记售后）；`refund verify/check` 走旧只读 `refund-query`，且仅落 D1 的人工单可能查不到。

### 11.3 在线支付（默认关闭，沿用旧接口）

配置支付宝凭证后，仅当 `PUBLIC_STORE_ONLINE_ENABLED="true"` 且 skuId 在 `STORE_ONLINE_CONFIRMED_SKUS` 中时，前端才可调用旧 `/api/orders/create` 开启在线支付；支付确认继续使用 `/api/alipay/notify`（RSA2 验签）、`/api/orders/status`（主动查单）、`/api/admin/orders/refund` / `refund-query` / `close`，并同步落库 D1、撤权年卡与镜像旧 KV 状态。重复通知/并发回调/并发补发均幂等且只扣一次库存。

白名单校验由服务端强制且不依赖 `PUBLIC_STORE_ONLINE_ENABLED`：生产环境（或显式开启强制）下未在 `STORE_ONLINE_CONFIRMED_SKUS` 显式列出的 SKU 一律 `403 ONLINE_SKU_NOT_CONFIRMED`；通配符 `*` 不是有效放行项（仅配置 `*` 时清单为空）；询价礼卡 `us-apple-gift` / `hk-apple-gift` 即使列入白名单仍返回 `400 SKU_QUOTE_ONLY`；年卡 `store-pro` 仅允许 `quantity=1`（`400 INVALID_QUANTITY`）。

### 11.4 新契约测试

```bash
node workers/alipay-store-api/tests/store-core-test.mjs   # 23 项：D1(node:sqlite 模拟)+KV 隔离全流程与生产负测
node workers/alipay-store-api/tests/self-test.mjs         # 68 项：既有行为回归
npx tsc -p workers/alipay-store-api/tsconfig.json --noEmit

# 真实 Wrangler 本地隔离联调（需本机有 wrangler 4.86+；不登录、不联网、不写仓库）
WRANGLER_BIN=<wrangler 可执行文件或 bin/wrangler.js> \
  node workers/alipay-store-api/tests/wrangler-integration-test.mjs
# 或在 workers/alipay-store-api 下：WRANGLER_BIN=<...> npm run test:integration
```

联调测试（17 项）会在临时沙箱复制本 Worker、替换占位绑定 ID 并生成随机本地 `ADMIN_TOKEN`，只执行 `wrangler d1 migrations apply STORE_DB --local`（应用 `0001` + `0002`）、`wrangler dev --local --persist-to <临时目录>` 与本地 KV 夹具写入；覆盖生产默认配置、生产模板回跳配置（`PUBLIC_SITE_URL`/`ALLOWED_ORIGINS`/`ALLOWED_RETURN_ORIGINS` 仅 `https://quceku.app`，实际 Worker 认可 `/store/` 与 `/pay/result/` 并拒绝其他来源）、人工模式禁用在线/演示/旧模拟接口、旧 KV 未支付单不误到账、真实 HTTP + 商家 CLI 的人工下单→查单→核款→分派→完工→售后、重放幂等与冲突、年卡恢复/会员价、`expectedAmount` 校验、`confirm_paid` 凭据强校验与重复流水拒绝、缺货核款转待补发后补货 `start` 重新分配、不可跳过 `start` 直接完工、重复操作不多扣、年卡多份/询价礼卡拒绝、售后登记不撤权、部分/全额退款幂等与撤权一次、重启持久化，以及强制注入 demo 变量仍受生产锁约束、生产白名单逐项精确匹配（通配符无效、仅通配符等于空清单）。未找到 wrangler 时脚本会打印跳过说明并退出 0；`STORE_IT_KEEP=1` 可保留沙箱日志。
