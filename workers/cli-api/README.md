# 趣策库 Pro 分发接口

仅本地验证。Node 22+，在本目录执行 `npm install`、`npm run typecheck`、`npm test`。测试使用内存模拟，不需要 Cloudflare 凭据。

## 接入约定

- `GET /v1/health` 检查进程和版本。除 OPTIONS 外，接口不接受查询串。
- `POST /v1/auth/login` 只接受 application/json 的 `{"code":"…"}`。响应包含 token、tokenExpiresAt、tail、tier 和 expiresAt。永久卡 expiresAt 为 null。请勿记录请求正文或 Authorization。
- `Authorization: Bearer <token>` 最长 24 小时，可读取 `GET /v1/auth/status`、`GET /v1/pro/manifest` 和 `GET /v1/pro/download/108` 等。manifest 的 packages 按编号排列，包含 weaponId、version、sha256 和 cliSkill。下载后核验 SHA-256。
- 如需单次授权，使用 Bearer 调用 `POST /v1/pro/ticket/108`，返回 ticket 与 expiresAt。下载使用 `Authorization: Ticket <ticket>`，仅限指定编号，最长 15 分钟。签名绑定随机数和 KV 中的整条授权记录。首次合法请求即消耗票据，读取文件失败也需重签。
- 401 表示凭据无效，403 表示来源或权限拒绝，404 表示资源不存在，429 表示限流，503 表示依赖不可用或投影过旧。每分钟登录限每 IP 12 次、每凭据 5 次，其他受保护请求每 IP 90 次。

## 独立资源

- wrangler.toml 的两个 KV ID 须由环境提供。QUCEKU_CLI_KV 存会话、签名票据记录、限流计数和七天脱敏审计。GUARDS 通过独立 Durable Object 串行计数，避免 KV 最终一致性导致的并发重放。TICKET_SIGNING_SECRET 通过 Worker Secret 注入，使用至少 32 字节高熵随机值，严禁提交。
- PRO_ENTITLEMENTS 只接收主站 membership_codes 权益投影。键为 membership: 加 trim 后大写会员码的 UTF-8 SHA-256 小写十六进制。值为 entitlements.ts 中的 Entitlement JSON。旧码兼容依赖可信投影，严禁混入商店库存、查单、会话、AI 或管理令牌。投影端须定期刷新 synced_at 并及时同步撤销，时间统一 ISO 8601。超过 5 分钟或未来超过 30 秒即拒绝。KV 跨区域传播存在延迟，撤销以读到的新状态为准。独立表适配器 selectOnly 仅查询 pro_entitlements，本项目未绑定商店数据库。
- 私有 QUCEKU_PRO_BUCKET 约定 v1/108.zip 至 v1/114.zip，上传时写入 R2 原生 SHA-256 校验和和自定义 version 元数据（如 1.0.0）。七件缺任一版本或校验和时 manifest 返回 503。仓库不包含真实发行包和投影同步任务。
- 主站 src/data/v1 的编号均为字符串，金额为元，Rate 为小数比例，Pct 为百分数。108 的 returns 独立于 days，缺表时净成交与毛利留空。109 单件毛利按券后价乘以一减平台费率与佣金率之和，再减成本、包材、运费险。
