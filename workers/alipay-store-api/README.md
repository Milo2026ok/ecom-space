# 电商策库 · 独立商店支付与卡密交付 Worker（alipay-store-api）

基于 Cloudflare Workers + KV 的独立商店后端，为前端 `/store/` 提供：

- 服务端定价的支付宝**当面付（扫码支付）**预下单，返回真实 `qr_code`；
- 支付宝异步通知 **RSA2（SHA256withRSA）验签**与幂等发卡；
- 凭 `orderNo + queryToken` 查询支付状态与卡密/使用说明；
- 管理员批量导入卡密、查看各 SKU 剩余库存与 `PAID_WAIT_RESTOCK` 待补发订单、同步脱敏零售价目录；
- 统一 CORS 白名单、可配置 `MOCK_MODE` 离线演练模式。

签名与验签全部使用原生 Web Crypto API（`crypto.subtle`），**零 Node 原生 `crypto` 依赖**，可直接部署到 Cloudflare Workers。

---

## 1. 安全设计

- **绝不信任前端价格**：`/api/orders/create` 只接受 `skuId / quantity / contact / isStorePro`，
  金额完全按服务端目录（内置默认 6 个 SKU + KV `catalog:current` 覆盖）计算，忽略请求里的 `price / amount / unitPrice` 等字段。
- **通知严格验签**：`/api/alipay/notify` 使用支付宝公钥做 RSA2 验签，并逐项核对：
  `app_id`、可选 `seller_id`、`out_trade_no`、`total_amount`（精确到分）、`trade_status`（仅接受 `TRADE_SUCCESS` / `TRADE_FINISHED`）。
- **发卡幂等**：同一订单重复收到通知（或用户重复轮询/模拟支付）时直接返回已有结果，**绝不重复扣减库存**。
- **库存并发兜底**：支付成功但卡密已被并发订单领完时，订单进入 `PAID_WAIT_RESTOCK`，保留已支付记录且通知仍返回 `success`，待补货后由管理员补发或自动接口补发。
- **查询令牌隔离**：`queryToken` 为 24 字节随机数，仅创建订单时返回一次；查询状态必须同时提供 `orderNo + token`，错误令牌返回 403。
- **管理接口强鉴权**：所有 `/api/admin/*` 必须携带 `Authorization: Bearer <ADMIN_TOKEN>`；未配置 `ADMIN_TOKEN` 时 fail closed（503）。
- **目录脱敏**：`/api/admin/catalog/sync` 只按白名单字段保存目录，即使推送内容夹带 `cost / margin / profit / supplier` 等字段也会被丢弃，绝不写入 KV。
- **CORS 白名单**：默认仅允许 `https://milo2026ok.github.io` 与本地 `http://localhost:4321`，只回显白名单中的 `Origin`，非白名单预检返回 403。
- **零密钥硬编码**：所有敏感配置通过 `.dev.vars`（本地）或 `wrangler secret put`（线上）注入。

---

## 2. 目录结构

```text
workers/alipay-store-api/
├─ src/
│  ├─ index.ts         Worker 入口、路由、鉴权、订单与履约逻辑
│  ├─ alipay.ts        Web Crypto RSA2 签名/验签、预下单参数构造
│  ├─ catalog.ts       默认目录、金额精确换算、目录白名单与 KV 覆盖
│  └─ types.ts         最小本地 KVNamespace / Env / 订单类型声明
├─ tests/
│  └─ self-test.mjs    离线自测（真实临时 RSA-2048 密钥 + 内存 KV + fetch 桩）
├─ wrangler.toml       Workers / KV 配置（含占位符，无真实密钥）
├─ package.json
├─ tsconfig.json
├─ .dev.vars.example   本地环境变量示例（复制为 .dev.vars 使用，已被忽略）
├─ .gitignore
└─ README.md
```

---

## 3. 前置准备（支付宝开放平台）

1. 在 [支付宝开放平台](https://open.alipay.com/) 创建企业/个人应用，并签约开通 **当面付（扫码支付）** 产品能力。
2. 在应用的「开发设置 → 接口加签方式」选择 **公钥模式 / RSA2**：
   - 使用支付宝密钥工具生成 RSA2（2048 位）密钥对；
   - 将**应用公钥**上传到支付宝开放平台；
   - 保存好**应用私钥**（本 Worker 用来给预下单请求签名）；
   - 保存好开放平台显示的**支付宝公钥**（本 Worker 用来验证异步通知签名，注意不是应用公钥）。
3. 本 Worker 的私钥导入要求为 PKCS#8 PEM 格式。如果密钥工具给出的是旧格式，可用 OpenSSL 转换：

```bash
openssl pkcs8 -topk8 -nocrypt -in rsa_private_key.pem -out app_private_pkcs8.pem
```

4. 记录应用的 `APPID`（`ALIPAY_APP_ID`）。建议同时记下商户 PID 作为可选的 `ALIPAY_SELLER_ID` 校验项。
5. 沙箱联调时，使用支付宝沙箱应用对应的沙箱网关与沙箱密钥，并设置 `ALIPAY_SANDBOX="true"`。

---

## 4. 安装、创建 KV 与配置

在仓库根目录执行（Worker 目录也可单独安装依赖）：

```bash
cd workers/alipay-store-api
npm install
npx wrangler login
```

### 4.1 创建 KV 命名空间

```bash
npx wrangler kv namespace create STORE_KV
```

将返回的 `id` 填入 `wrangler.toml` 中的 `[[kv_namespaces]]` 段，替换 `REPLACE_WITH_YOUR_KV_NAMESPACE_ID`。

### 4.2 配置 `wrangler.toml`

按需修改 `[vars]`：

- `ALLOWED_ORIGINS`：前端来源白名单，英文逗号分隔。默认包含 `https://milo2026ok.github.io` 与本地 `http://localhost:4321`，上线前请确认与你实际前端域名一致。
- `ORDER_TTL_SECONDS`：待支付订单有效期，默认 `900`（15 分钟）。
- `RESTOCK_THRESHOLD`：库存预警阈值，默认 `5`（仅用于管理台汇总）。
- 可选 `ALIPAY_SANDBOX="true"`、`ALIPAY_NOTIFY_URL`、`ALIPAY_SELLER_ID`。
- 生产环境不要设置 `MOCK_MODE="true"`。

### 4.3 通过 `wrangler secret put` 注入敏感配置

**严禁**把真实密钥写进 `wrangler.toml`、`.dev.vars.example` 或代码。线上使用以下命令逐个注入：

```bash
npx wrangler secret put ALIPAY_APP_ID
npx wrangler secret put ALIPAY_PRIVATE_KEY
npx wrangler secret put ALIPAY_PUBLIC_KEY
npx wrangler secret put ADMIN_TOKEN
```

说明：

- `ALIPAY_APP_ID`：支付宝开放平台应用 APPID。
- `ALIPAY_PRIVATE_KEY`：应用私钥 PEM（PKCS#8）。支持完整多行 PEM、单行带 `\n` 转义，或去掉头尾的纯 Base64；也可以从文件管道输入：

```bash
# Git Bash / macOS / Linux
cat app_private_pkcs8.pem | npx wrangler secret put ALIPAY_PRIVATE_KEY

# PowerShell
Get-Content app_private_pkcs8.pem -Raw | npx wrangler secret put ALIPAY_PRIVATE_KEY
```

- `ALIPAY_PUBLIC_KEY`：**支付宝公钥** PEM（用来验证异步通知）。
- `ADMIN_TOKEN`：管理接口 Bearer 令牌，请使用足够长的随机值，例如：

```bash
openssl rand -hex 32
```

本地开发时将 `.dev.vars.example` 复制为 `.dev.vars` 并填入测试值；`.dev.vars` 已被 `.gitignore` 忽略，**不要提交**。

---

## 5. 本地演练（离线 / 沙箱）

### 5.1 离线 MOCK 模式（不访问支付宝）

`.dev.vars` 中设置 `MOCK_MODE="true"`，启动：

```bash
npx wrangler dev
```

示例流程（假设本地地址 `http://127.0.0.1:8787`，`ADMIN_TOKEN` 为测试令牌）：

```bash
# 1. 健康检查
curl http://127.0.0.1:8787/api/health

# 2. 管理员导入卡密（按行文本或数组均可）
curl -X POST http://127.0.0.1:8787/api/admin/stock/import \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"skuId":"chatgpt-plus","codes":["CODE-A1","CODE-A2"]}'

# 3. 创建订单（服务端按目录计价）
curl -X POST http://127.0.0.1:8787/api/orders/create \
  -H "Content-Type: application/json" \
  -d '{"skuId":"chatgpt-plus","quantity":1,"contact":"buyer@example.com","isStorePro":true}'

# 4. 离线模拟支付成功（仅 MOCK_MODE=true 时可用）
curl -X POST http://127.0.0.1:8787/api/orders/mock-pay \
  -H "Content-Type: application/json" \
  -d '{"orderNo":"<上一步返回的 orderNo>","token":"<上一步返回的 queryToken>"}'

# 5. 查询状态与卡密
curl "http://127.0.0.1:8787/api/orders/status?orderNo=<orderNo>&token=<queryToken>"
```

### 5.2 支付宝沙箱

在 `.dev.vars` 中设置：

```text
MOCK_MODE="false"
ALIPAY_SANDBOX="true"
ALIPAY_APP_ID="沙箱 APPID"
ALIPAY_PRIVATE_KEY="沙箱应用私钥"
ALIPAY_PUBLIC_KEY="沙箱支付宝公钥"
ADMIN_TOKEN="本地测试令牌"
```

预下单请求会发往沙箱网关 `https://openapi-sandbox.dl.alipaydev.com/gateway.do`。
使用沙箱版支付宝扫码支付后，支付宝会回调你的公网 HTTPS 地址 `/api/alipay/notify`（本地调试可用内网穿透工具把公网地址配置到 `ALIPAY_NOTIFY_URL`）。

---

## 6. 部署上线

1. 确认 `wrangler.toml` 已填写 KV ID、`ALLOWED_ORIGINS`，且未启用 `MOCK_MODE`；生产环境 `ALIPAY_SANDBOX` 保持未设置或 `false`。
2. 已执行第 4.3 节的 4 条 `wrangler secret put`。
3. 部署：

```bash
npx wrangler deploy
```

4. 记录 Worker 地址（如 `https://ecom-space-alipay-store-api.<subdomain>.workers.dev`）或绑定自定义域名。
5. 如未使用自定义域名，建议设置 `ALIPAY_NOTIFY_URL="https://<你的Worker域名>/api/alipay/notify"` 后重新 deploy；未设置时默认使用创建订单请求来源域名 + `/api/alipay/notify`。
6. 支付宝异步通知地址必须是公网可访问的 HTTPS URL，且不要经过会改写表单请求体的代理。
7. 上线后先用最小金额真实支付一笔，验证：
   - 创建订单返回 `qr_code` 且支付宝可识别收款；
   - 支付后收到通知，`/api/orders/status` 返回 `PAID` 与卡密；
   - 在支付宝后台重发通知，确认库存没有被二次扣减。

---

## 7. 管理操作示例

```bash
# 查询库存汇总与待补发订单
curl http://<worker>/api/admin/stock/summary \
  -H "Authorization: Bearer <ADMIN_TOKEN>"

# 批量导入卡密（单 SKU）
curl -X POST http://<worker>/api/admin/stock/import \
  -H "Authorization: Bearer <ADMIN_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"skuId":"claude-pro","codes":"CODE-1\nCODE-2"}'

# 批量导入卡密（多 SKU）
curl -X POST http://<worker>/api/admin/stock/import \
  -H "Authorization: Bearer <ADMIN_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"items":[{"skuId":"claude-pro","codes":["CODE-1"]},{"skuId":"cursor-pro","codes":["CODE-2"]}]}'

# 同步脱敏零售价目录（也可由 tools/supplier-monitor 控制台或 sync-to-site.mjs 推送）
curl -X POST http://<worker>/api/admin/catalog/sync \
  -H "Authorization: Bearer <ADMIN_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"source":"supplier-monitor","items":[{"skuId":"chatgpt-plus","name":"ChatGPT Plus 官方月度代充","memberPrice":139,"referencePrice":170,"active":true}]}'

# 补货后重试补发 PAID_WAIT_RESTOCK 订单
curl -X POST http://<worker>/api/admin/orders/fulfill \
  -H "Authorization: Bearer <ADMIN_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"orderNo":"<订单号>"}'
```

---

## 8. 前端 `/store/` 对接 API 契约

Base URL：`https://<你的 Worker 域名>`（本地演练为 `http://127.0.0.1:8787`）。

通用约定：

- 请求与响应均为 `application/json; charset=utf-8`（支付宝通知除外）；
- 所有响应带 `Cache-Control: no-store`；
- 错误响应统一格式：

```json
{ "ok": false, "error": "可展示给用户的中文错误信息", "code": "MACHINE_READABLE_CODE" }
```

- 成功率最高的调用顺序：`POST /api/orders/create` → 展示 `qrCode` 让用户扫码 →
  每 2–3 秒轮询 `GET /api/orders/status`，直到 `PAID` / `PAID_WAIT_RESTOCK` / `EXPIRED`；
  也应在 `expiresAt` 到达后停止轮询并提示重新下单。
- 前端**不要**提交或依赖任何本地计算的价格；金额、商品名称以创建订单响应为准。
- `queryToken` 等同于取货凭证，仅保存在当前页面/会话内存中，不要写入 URL 分享、不要打日志、不要放入统计埋点。

### 8.1 健康检查

`GET /api/health`

响应 `200`：

```json
{ "ok": true, "service": "alipay-store-api", "mode": "live", "time": "2026-12-14T10:00:00.000Z" }
```

`mode` 取值：`mock` / `sandbox` / `live`。

### 8.2 创建订单

`POST /api/orders/create`

请求体：

```json
{
  "skuId": "chatgpt-plus",
  "quantity": 1,
  "contact": "buyer@example.com",
  "isStorePro": true
}
```

字段说明：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `skuId` | 是 | 商品 SKU，对应目录中的 `skuId` |
| `quantity` | 否 | 整数 1–20，缺省 1 |
| `contact` | 否 | 联系方式（≤128 字符），仅用于售后与管理员补发 |
| `isStorePro` | 否 | `true` 按商店 Pro 会员价（`memberPrice`），否则按非会员参考价（`referencePrice`） |

响应 `200`：

```json
{
  "ok": true,
  "orderNo": "EC202612141200001A2B3C4D",
  "queryToken": "48位十六进制随机令牌",
  "amount": "139.00",
  "qrCode": "https://qr.alipay.com/baxxxxxxxxxx",
  "expiresAt": "2026-12-14T12:15:00.000Z",
  "mode": "live",
  "status": "PENDING",
  "skuId": "chatgpt-plus",
  "skuName": "ChatGPT Plus 官方月度代充",
  "quantity": 1,
  "unitPrice": "139.00",
  "isStorePro": true
}
```

前端处理要点：

- 把 `qrCode` 生成二维码（支付宝当面付返回的是收款二维码内容，不是图片 URL）；
- 展示服务端返回的 `amount`，保存 `orderNo` 与 `queryToken` 用于轮询；
- `mode === "mock"` 表示当前为离线演练环境，`qrCode` 以 `mockpay://` 开头，可调用 `/api/orders/mock-pay` 模拟支付；生产环境不会出现；
- 可能错误：`400 MISSING_SKU / INVALID_SKU / INVALID_QUANTITY`、`404 SKU_NOT_FOUND`、
  `409 SKU_INACTIVE / OUT_OF_STOCK`、`500 PAYMENT_NOT_CONFIGURED / PAYMENT_SIGN_ERROR`、
  `502 ALIPAY_GATEWAY_ERROR / ALIPAY_PRECREATE_FAILED`。

### 8.3 查询订单状态

`GET /api/orders/status?orderNo=<orderNo>&token=<queryToken>`

响应 `200`，`status` 有 4 种：

支付成功并已发卡（`PAID`）：

```json
{
  "ok": true,
  "orderNo": "EC...",
  "status": "PAID",
  "skuId": "chatgpt-plus",
  "skuName": "ChatGPT Plus 官方月度代充",
  "quantity": 1,
  "amount": "139.00",
  "expiresAt": "2026-12-14T12:15:00.000Z",
  "activationCode": "CODE-A1",
  "instructions": "请使用本人自有官方账号……",
  "paidAt": "2026-12-14T12:05:30.000Z"
}
```

支付成功但库存耗尽待补发（`PAID_WAIT_RESTOCK`）：

```json
{
  "ok": true,
  "orderNo": "EC...",
  "status": "PAID_WAIT_RESTOCK",
  "skuId": "cursor-pro",
  "skuName": "Cursor Pro 官方代充",
  "quantity": 1,
  "amount": "118.00",
  "expiresAt": "2026-12-14T12:15:00.000Z",
  "paidAt": "2026-12-14T12:06:10.000Z",
  "instructions": "……",
  "message": "支付已成功，当前卡密库存暂缺，客服正在补发，请稍后刷新查询。"
}
```

前端应展示「已支付，等待补发」状态并允许用户稍后继续凭保存的 `orderNo + queryToken` 查询；补发完成后同一接口会变为 `PAID` 并返回 `activationCode`。

待支付（`PENDING`）与已过期（`EXPIRED`）：

```json
{ "ok": true, "orderNo": "EC...", "status": "PENDING", "skuId": "chatgpt-plus", "skuName": "...", "quantity": 1, "amount": "139.00", "expiresAt": "..." }
```

```json
{ "ok": true, "orderNo": "EC...", "status": "EXPIRED", "skuId": "chatgpt-plus", "skuName": "...", "quantity": 1, "amount": "139.00", "expiresAt": "...", "message": "订单已超过支付时限，请重新下单。" }
```

可能错误：`400 MISSING_PARAMS`、`403 FORBIDDEN`（令牌错误）、`404 ORDER_NOT_FOUND`。

说明：`PAID` 响应中的 `activationCode` 多条卡密时以换行 `\n` 分隔；`instructions` 可直接展示给用户；`PENDING` / `EXPIRED` 响应不会包含卡密。由于待支付订单 KV TTL 为 15 分钟，超时未支付后查询可能返回 `404 ORDER_NOT_FOUND`，前端按过期处理即可。

### 8.4 离线模拟支付（仅 `MOCK_MODE=true`）

`POST /api/orders/mock-pay`

请求体：`{ "orderNo": "...", "token": "..." }`

响应 `200` 与 `GET /api/orders/status` 的 `PAID` / `PAID_WAIT_RESTOCK` 结构一致。

- 生产环境未开启 `MOCK_MODE` 时返回 `404 MOCK_DISABLED`；
- 令牌错误返回 `403 FORBIDDEN`；
- 订单已过期返回 `409 ORDER_EXPIRED`；
- 重复调用幂等，不会二次发卡。

### 8.5 支付宝异步通知（仅支付宝服务器调用）

`POST /api/alipay/notify`，`Content-Type: application/x-www-form-urlencoded`。

- 校验顺序：`sign_type=RSA2` 且 RSA2 验签通过 → `app_id` 一致 →（配置了 `ALIPAY_SELLER_ID` 时）`seller_id` 一致 → `trade_status` 为 `TRADE_SUCCESS`/`TRADE_FINISHED` → 订单存在 → `total_amount` 与订单金额精确到分一致 → 幂等发卡；
- 任意校验失败或异常：HTTP 200，响应纯文本 `failure`；
- 处理成功（含重复通知）：HTTP 200，响应纯文本 `success`；
- 重复通知不会重复扣减库存；库存不足时订单记为 `PAID_WAIT_RESTOCK` 并仍返回 `success`，避免支付宝持续重试。

### 8.6 管理接口（需 `Authorization: Bearer <ADMIN_TOKEN>`）

| 方法与路径 | 请求体 | 响应要点 |
| --- | --- | --- |
| `POST /api/admin/stock/import` | `{ skuId, codes: string[] \| string }` 或 `{ items: [{ skuId, codes }] }` | `{ ok:true, skuId, added, duplicates, total }`（批量时含 `results` 与汇总 `added/duplicates`），自动去重 |
| `GET /api/admin/stock/summary` | 无 | `{ ok:true, stocks:[{ skuId, name, active, remaining, lowStock }], waitRestockOrders:[{ orderNo, skuId, skuName, quantity, amount, contact, paidAt, createdAt }], restockThreshold, totals:{ skuCount, totalCodes, waitRestockCount }, updatedAt }` |
| `POST /api/admin/catalog/sync` | `{ items:[{ skuId, name, memberPrice, referencePrice, active?, category?, spec?, delivery?, instructions?, badges? }], source?, syncedAt? }` | `{ ok:true, synced, total, skus, source, updatedAt }`；白名单清洗，丢弃任何成本/利润字段，未同步的架构字段沿用旧值 |
| `POST /api/admin/orders/fulfill` | `{ orderNo }` | 对 `PAID_WAIT_RESTOCK` 订单尝试补发：成功返回 `PAID` 视图；库存仍不足返回 `409 STILL_OUT_OF_STOCK`；未支付订单返回 `409 ORDER_NOT_PAID`；已支付订单幂等返回原结果 |

鉴权失败：缺少/错误令牌 `401 UNAUTHORIZED`；服务端未配置 `ADMIN_TOKEN` 返回 `503 ADMIN_NOT_CONFIGURED`。

### 8.7 CORS 与常见错误码

- 允许来源：`wrangler.toml` 的 `ALLOWED_ORIGINS`（英文逗号分隔），响应只回显其中命中的 `Origin`，并带 `Vary: Origin`；
- 预检 `OPTIONS`：允许来源返回 `204` 并带 `Access-Control-Allow-Methods: GET, POST, OPTIONS` 与 `Access-Control-Allow-Headers: Content-Type, Authorization`；非白名单来源返回 `403 CORS_FORBIDDEN`；
- 其他常见错误码：`404 NOT_FOUND`、`405 METHOD_NOT_ALLOWED`、`400 INVALID_JSON / INVALID_BODY`、`413 PAYLOAD_TOO_LARGE`、`500 INTERNAL_ERROR`。

前端 `fetch` 示例：

```js
async function createOrder(payload) {
  const res = await fetch(`${API_BASE}/api/orders/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(data.error || `下单失败（${res.status}）`);
  return data; // { orderNo, queryToken, amount, qrCode, expiresAt, mode, ... }
}

async function queryOrder(orderNo, queryToken) {
  const url = `${API_BASE}/api/orders/status?orderNo=${encodeURIComponent(orderNo)}&token=${encodeURIComponent(queryToken)}`;
  const res = await fetch(url, { cache: 'no-store' });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(data.error || `查询失败（${res.status}）`);
  return data; // status: PENDING | PAID | PAID_WAIT_RESTOCK | EXPIRED
}
```

---

## 9. KV 数据结构

| Key | Value | 说明 |
| --- | --- | --- |
| `stock:<skuId>` | JSON 字符串数组 `["CODE-1","CODE-2"]` | 卡密池，按队列顺序发放；导入自动去重 |
| `order:<orderNo>` | JSON 订单对象 | `PENDING` 写入时带 TTL（默认 900 秒）；支付/补发后重新写入并保留 7 天便于查码 |
| `catalog:current` | `{ version, source, syncedAt, items: [...] }` | 零售价目录覆盖层，只含白名单字段；未覆盖的 SKU 使用内置默认目录 |

订单状态机：`PENDING` → `PAID`（已发卡）或 `PAID_WAIT_RESTOCK`（已收款待补发，补发后 → `PAID`）。

---

## 10. 自测与类型校验

离线自测（无需安装依赖，使用真实临时 RSA-2048 密钥与内存 KV，零网络请求）：

```bash
node workers/alipay-store-api/tests/self-test.mjs
```

覆盖内容：

1. RSA2 签名/验签、篡改内容/篡改签名/错误公钥拒绝、预下单参数构造与北京时间格式；
2. 金额精确到分换算、目录白名单脱敏、非法目录拒绝；
3. 管理接口鉴权（缺失/错误令牌、未配置 fail closed）、卡密批量导入与去重、目录同步丢弃成本字段；
4. 创建订单忽略前端价格按服务端目录计算（会员价/参考价）、参数校验、库存不足拒绝；
5. 状态查询令牌校验、过期订单、MOCK 支付开关与幂等；
6. 通过 fetch 桩验证 `alipay.trade.precreate` 出站请求签名与失败分支；
7. 异步通知篡改金额/签名/错误 app_id/非法状态/未知订单拒绝，成功发卡与重复通知幂等；
8. 并发耗尽库存降级 `PAID_WAIT_RESTOCK`、管理台汇总、补货后补发与幂等；
9. CORS 白名单/预检、健康检查与路由兜底。

预期输出末尾：

```text
通过 33 项，失败 0 项
全部通过（PASS）
```

TypeScript 类型校验（仓库根目录已安装 typescript 时）：

```bash
npx tsc -p workers/alipay-store-api/tsconfig.json --noEmit
```

---

## 11. 运维与安全清单

- [ ] `ALIPAY_APP_ID` / `ALIPAY_PRIVATE_KEY` / `ALIPAY_PUBLIC_KEY` / `ADMIN_TOKEN` 全部用 `wrangler secret put` 注入，仓库中无真实密钥；
- [ ] 生产环境 `MOCK_MODE` 未开启，`ALIPAY_SANDBOX` 未开启；
- [ ] `ALLOWED_ORIGINS` 仅包含实际前端域名与必要的本地开发地址；
- [ ] 私钥使用 PKCS#8 PEM；`ALIPAY_PUBLIC_KEY` 填的是支付宝公钥而非应用公钥；
- [ ] 上线后用最小金额真实支付验证下单、通知、查码与通知重放幂等；
- [ ] 定期备份卡密池；`ADMIN_TOKEN` 泄露时立即 `wrangler secret put ADMIN_TOKEN` 轮换；
- [ ] 本实现使用 isolate 内键控锁保证同一实例内幂等；Cloudflare KV 为最终一致存储，极端高并发多实例场景如需强一致扣库存，建议后续迁移到 Durable Objects。
