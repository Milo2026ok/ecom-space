# `workers/redeem-api` — 电商策库卡密验签与 R2 受控下载后端

> 零服务器运维、Cloudflare 免费额度即可稳定运行的私有分发后端模板。  
> 架构：**Cloudflare Workers（验签 + 限流） + Cloudflare KV（卡密库） + Cloudflare R2（私有文件流式下载）**。

---

## 核心安全设计

1. **私有文件不进前端与公开仓库**：Pro 工程包（如 `job-hunter-ops` 完整包、实盘 Excel 原件）仅上传至**私有 R2 桶**，绝不开启 Public Access，也不进入 GitHub Pages 静态产物。
2. **卡密校验（`POST /api/redeem`）**：
   - 检查卡密格式、是否存在于 KV、是否被作废（`revoked`）、是否过有效期（`expiresAt`）、是否超出允许校验次数（`maxRedeems`）。
   - 内置单 IP 10 分钟滑动窗口防爆破限流（默认 `RATE_LIMIT_MAX = 20`）。
3. **HMAC-SHA256 时效签名下载（`GET /api/download?token=...`）**：
   - 验签通过后，服务端使用 `DOWNLOAD_SIGNING_SECRET` 为每个授权文件签发有效期默认 15 分钟（`900s`）的一次性下载 Token。
   - 下载接口校验签名与过期时间后，由 Worker 直接从 R2 流式返回文件并附带 `Content-Disposition: attachment` 与 `Cache-Control: private, no-store`。
4. **CORS 来源白名单**：默认仅放行 `https://milo2026ok.github.io`（可通过 `wrangler.toml` 中的 `ALLOWED_ORIGINS` 扩展）。

---

## 零门槛部署步骤（约 5 分钟）

前置条件：一个免费 Cloudflare 账号 + 本机 Node.js >= 20。

### 第 1 步：安装依赖并登录 Wrangler

```bash
cd workers/redeem-api
npm install
npx wrangler login
```

### 第 2 步：创建 KV 命名空间与私有 R2 存储桶

```bash
# 1. 创建卡密 KV 命名空间，复制终端输出的 id
npx wrangler kv namespace create REDEEM_CODES

# 2. 创建私有 R2 桶（注意：不要在控制台开启公开访问）
npx wrangler r2 bucket create ecom-space-private-releases
```

打开 [`wrangler.toml`](./wrangler.toml)，把 `REPLACE_WITH_YOUR_KV_NAMESPACE_ID` 替换成刚才输出的真实 KV Namespace ID。

### 第 3 步：设置签名密钥（Secret）

生成一个至少 32 字节的随机字符串作为签名密钥（切勿写死在代码或 git 中）：

```bash
# 生成一段随机密钥（可复制结果用于下一步）
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# 写入 Cloudflare Secret
npx wrangler secret put DOWNLOAD_SIGNING_SECRET
```

### 第 4 步：上传私有发布包到 R2

按 `scripts/generate-codes.mjs` 中的 `objectKey`（默认 `releases/...`）上传真实私有压缩包：

```bash
npx wrangler r2 object put ecom-space-private-releases/releases/job-hunter-ops-v1.0.0.zip --file ./path/to/job-hunter-ops-v1.0.0.zip
npx wrangler r2 object put ecom-space-private-releases/releases/ecom-ops-real-sheets-v2026.12.zip --file ./path/to/ecom-ops-real-sheets-v2026.12.zip
```

### 第 5 步：批量生成卡密并导入 KV

```bash
# 生成 20 个早鸟永久买断卡密（默认每张卡密可校验 15 次）
node scripts/generate-codes.mjs --count 20 --plan early-bird --max-redeems 15

# 生成 20 个年度会员卡密（有效期 365 天）
node scripts/generate-codes.mjs --count 20 --plan yearly --days 365 --max-redeems 15
```

脚本会在 `generated/` 目录生成两份文件（请**不要**将 `generated/` 提交到 Git）：
- `codes-plain-*.txt`：明文卡密，用于微信人工发码或导入第三方发卡平台；
- `kv-bulk-*.json`：运行以下命令批量导入 Cloudflare KV：

```bash
npx wrangler kv bulk put ./generated/kv-bulk-xxxx.json --binding REDEEM_CODES
```

### 第 6 步：部署 Worker 并接入前端

```bash
npx wrangler deploy
```

部署成功后终端会打印类似 `https://ecom-space-redeem-api.<你的子域>.workers.dev` 的地址。

1. 先核验健康接口：`GET https://<你的Worker地址>/api/health` 返回 `{"ok":true,...}`。
2. 打开主站仓库根目录的 `src/data/site-config.ts`，将 `unlockApiUrl` 修改为你的 Worker 地址（不含末尾斜杠）：

```ts
unlockApiUrl: 'https://ecom-space-redeem-api.<你的子域>.workers.dev',
```

3. 重新构建并推送 `main`，主站 `/unlock/` 与全局双 Tab 弹窗立即自动切换为**线上 Cloudflare Workers 验签与 R2 签名下载模式**。

---

## 日常运维速查

- **作废某张卡密**：从 KV 读取 `code:<卡密>` 的 JSON，将 `"revoked": true` 写回即可立即生效。
- **给既有卡密追加新真货文件**：更新对应 KV 记录的 `files` 数组（或通过简单脚本批量更新），老用户用同一张卡密在 `/unlock/` 重新校验即可看到新增五岗真货下载项。
- **免费额度说明**：Cloudflare Workers 免费版每天 100,000 次请求，KV 每天 100,000 次读 / 1,000 次写，R2 每月 10 GB 存储且**零出站流量费（Zero Egress）**，足以覆盖独立个人站长期分发需求。
