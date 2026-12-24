# Store Ops MCP 与 Worker 接口

## 本地接入

Node.js 22.13+，纯 ESM，无第三方运行依赖。用 dsh 或 Orca 的 stdio MCP 配置启动 `node`，参数为仓库中 `tools/store-ops-mcp/index.mjs` 的绝对路径。每行一个 UTF-8 JSON-RPC 2.0 消息。支持 `initialize`、`notifications/initialized`、`ping`、`tools/list`、`tools/call`。以 `tools/list` 返回的 JSON Schema 为输入契约，客户端传未知字段会收到 `-32602`。

- `STORE_API_BASE` 填 Worker 根地址，可有反代前缀，不含 `/api/ai`。使用 HTTPS，回环地址允许 HTTP 本地联调。禁用重定向。
- `STORE_AI_TOKEN` 是独立运营令牌。缺失时才读取 `STORE_ADMIN_TOKEN`。**常驻 AI 请只配运营令牌**。管理员回退拥有老板读取权限。MCP 始终发送 `X-Store-Require-Review: 1`，让商品修改和调价沿用 AI 审批规则。MCP 退款工具始终只提交提案。
- `STORE_MCP_ACTOR` 默认 `ai:store-manager-dsh`。可用 `STORE_OPS_ENV_FILE` 指向仓库外只读 `.env`，按 Node `parseEnv` 解析，同名进程变量优先。不要将凭据写进工具参数、日志、版本库或命令行。
- `STORE_MCP_ROLE` 可选（`all` 默认 | `patrol` | `proposer` | `executor`）。设为具体角色时，`tools/list` 仅返回该角色允许的工具，`tools/call` 调用角色外工具返回明确错误（与后端 `403 AI_SCOPE_FORBIDDEN` 形成双层防线）：
  - `patrol`：全部只读工具 + `store_heartbeat` + `store_sources_check`（后端强制只读巡检，不落库）；
  - `proposer`：`patrol` 工具 + `store_approval_create` + `store_order_request_refund`；
  - `executor`：全部只读工具 + `store_heartbeat` + `store_approval_execute`。
- 返回 `result.content[0].text` 为 JSON 字符串，附带 `httpStatus`。202 表示待审，`isError=false`，不代表资金或价格已变更。HTTP 错误仅返回状态，网络和配置错误返回通用提示。超时后先核对提案或审计，重放须保持原请求和幂等键。

## 运营接口与工具映射

先应用 `workers/alipay-store-api/migrations/0001…0013`（0010 账号/查单、0011 库存模式与心跳、0012 非礼品代充归为 unlimited、0013 三助手分级令牌与两段式审批执行；缺失 0011 时库存模式按兼容规则推断，心跳接口返回 `503 STORE_SCHEMA_NOT_READY`）。Worker 的 `/api/ai` 按 `ADMIN_TOKEN` → `ai_scoped_tokens`（`patrol`/`proposer`/`executor`）→ legacy `AI_OPS_TOKEN` 顺序鉴权。下表路径均相对此前缀。AI 可携带 `X-AI-Actor`，格式为 `ai:` 加 1–64 个字母、数字、点、下划线或连字符，分级令牌默认 `ai:<scope>`，旧令牌默认 `ai:store-ops`。共享同一令牌的调用方使用自报标签区分审计，不能将标签当作独立用户凭据。老板身份固定为 `owner`。越权返回 `403 { ok:false, code:'AI_SCOPE_FORBIDDEN', error, requiredScope, actualScope }`。

写入均可带 `dryRun`、`idempotencyKey`（1–128 字）、`reason`（最多 300 字）。默认执行，MCP 毛利调价工具默认试算。试算不落库、不写审计、不发飞书通知，巡检试算会访问上游。复用相同幂等键及请求体返回 `idempotent` 和简短回执且不重复写库/推送，异参、处理中或快照过期返回 409。成功返回 `{ok:true,...}`，错误返回 `{ok:false,code,error}`。金额分字段为整数，元字段最多两位小数。

| MCP 工具 | HTTP | 输入与主要返回 |
| --- | --- | --- |
| `store_brief` | GET `/brief` | `today`、`last7Days`（上海自然日的 `orderCount`、实付扣退款 `revenueCents`、`estimatedProfitCents`、`actualProfitCents`），`pendingFulfillmentCount`、`pendingApprovalsCount`、`lowStockSkus`、`outOfStockSkus`、`autoOfflineSkus`、`lowMarginSkus`、`recentEvents` |
| `store_orders_list` | POST `/orders` | 可选 `status,search,limit`，返回商店 `orders[]` |
| `store_order_detail` | POST `/orders/detail` | `orderId`，返回 `order,items[],events,membership`；`items[]` 含每行 SKU/规格/数量/金额/履约状态与已发卡密 |
| `store_order_record_actual_sourcing` | POST `/orders/:orderId/sourcing-actual` | `sourceId` 或 `sourceName`、整单 `actualCostCents`、可选 `note`，返回 `actualSourcing` 含 `actualProfitCents` |
| `store_order_fulfill` | POST `/orders/fulfill` | `orderId,action`，可选 `lineNo,note,requestId`，支持 `start,complete,after_sale`，传 `lineNo` 只更新该订单行，核款仍由管理员操作 |
| `store_order_request_refund` | POST `/approvals` | `orderId`、可选 `amountCents`，省略退剩余全额，工具组装 `refund_order` |
| `store_products_list` | GET `/products` | `products[]`、`spuGroups[].skus[]`，含 `sources[]` 与 `purchaseMode,memberOnly,deliveryLabel,tutorialSlug,content,tutorials[]` |
| `store_product_upsert` | POST `/products/upsert` | `skuId` 加变化字段，新建需 `name,priceCents`。支持 `memberPriceCents,active,checkoutMode,inventoryMode,serviceQuota,spuId,specLabel,purchaseMode,deliveryLabel,tutorialSlug,detailMd,usageSteps,deliveryNote` 等商品字段。`store-pro` / `membership_annual` 仅允许 `inventoryMode=unlimited`，否则 400 `MEMBERSHIP_MUST_BE_UNLIMITED`；已有商品改变 `inventoryMode` 时 AI 调用返回 202 `action=change_inventory_mode` 待审批。返回 `preview` 和执行后的 `product` |
| `store_spu_add_sku` | POST `/spus/:spuId/skus` | `spuId,skuId,specLabel,priceCents`，可选其它商品字段。会员类商品同样只允许 `unlimited`（否则 400 `MEMBERSHIP_MUST_BE_UNLIMITED`），已有 SKU 改变 `inventoryMode` 转 202 审批 |
| `store_sources_list` | GET `/sources` | 可选 `?skuId=`，返回 `sources[]`，旧渠道用 `legacy:SKU` 作为 ID |
| `store_source_upsert` | POST `/sources/upsert` | `skuId`，新增给 `name`，更新给 `id` 或 `sourceId`。返回 `source,sources,primarySourceId,switched,autoOffline,readyToRelist,memberMarginPct,lowMargin` |
| `store_sources_check` | POST `/sources/check` | 可选 `skuId,sourceId`，返回 `checked,checks[],results[]` |
| `store_sources_feed_quotes` | POST `/sources/feed-quotes` | `quotes[]` 含 `skuId`、可选 `sourceId` 或 `sourceName`、`costYuan` 或 `costCents`、`stockStatus,note`，可带 `autoRepriceTargetMarginPct`。返回 `results[],pricing`。报价和库存立即生效，需审批的价格单独挂起 |
| `store_reprice_by_margin` | POST `/reprice` | `skuIds[],targetMarginPct`，常规价与会员价均按进价除以一减目标毛利率并向上取整至分。明确传 `dryRun:false` 才执行。HTTP 也接受 `items:[{skuId,priceCents,memberPriceCents}]`，只改指定价格。返回 `items[].before/after,approvalRequired` |
| `store_stock_import` | POST `/stock/import` | `skuId,codes[]`，返回 `added,duplicates,total` |
| `store_approvals_list` | GET `/approvals` | 可选 `?status=pending` 或 `all` 等、`?mine=1`，返回 `approvals[]`（含 `executedBy,executedAt`；`stock_import` 载荷脱敏为 `codeCount,codesRedacted:true`） |
| `store_approval_create` | POST `/approvals` | `action,targetId?,payload,reason,idempotencyKey?,dryRun?`。支持全部经营变更提案（含 `product_upsert,spu_add_sku,product_delete,inventory_adjust,reprice,coupon_upsert,coupon_delete,config_update,terms_update,source_upsert,sources_feed_quotes,stock_import,order_fulfill,order_record_actual_sourcing` 及既有 5 种审批动作），返回 202 `approvalId,status:'pending'` |
| `store_approval_execute` | POST `/approvals/:approvalId/execute` | `approvalId,note?,idempotencyKey?,dryRun?`。仅 `executor` / 管理员可调，要求提案当前状态为 `approved`（已由老板审批通过），执行落地并写入审计日志与飞书回执 |
| `store_audit_logs_list` | GET `/audit-logs` | 返回 `logs[]` 含 `id,actor,action,targetType,targetId,reason,before,after,createdAt` |
| `store_inventory_adjust` | POST `/inventory/adjust` | 单项 `skuId,inventoryMode?,setQuota?,delta?` 或 `items[]`（1–100 项）。`inventoryMode` 为 `card_pool,quota,unlimited`；`setQuota` 绝对名额（≥0），`delta` 相对变化（整数或 `+10`/`-2`）。会员权益类（`store-pro` 或 `fulfillmentKind=membership_annual`）强制 `unlimited`，任何改为其它模式或数字名额调整均返回 400 `MEMBERSHIP_MUST_BE_UNLIMITED`（`dryRun` 也拒绝）。对 `card_pool` 做数字调整返回 400 `CARD_POOL_REQUIRES_STOCK_IMPORT`。已有商品改变 `inventoryMode`（如 `card_pool→quota`、`unlimited→quota`）时：`dryRun:true` 返回 `approvalRequired:true,action:change_inventory_mode,summary,reason`；正式调用返回 202 `approvalId,action,summary,status:'pending'` 且不落库，须老板在隐藏后台「AI 运营」审批台通过后执行。已是 `quota` 模式且仅调整 `setQuota/delta` 不改变模式时直接 200。返回 `items[].before/after,updated` |
| `store_coupons_list` | GET `/coupons` | 返回 `coupons[],total` |
| `store_coupon_upsert` | POST `/coupons/upsert` | `code` 必填；可传 `title,discountType(fixed_cents/percent),discountValue,minAmountCents/minAmount,applicableSkus/applicableSkusJson,maxUses,startsAt,expiresAt,active`。返回 `created,coupon` |
| `store_coupon_delete` | POST `/coupons/delete` | `code`，返回 `code,deleted,coupon`（删除前快照） |
| `store_config_get` | GET `/config` | 返回 `config`：`membershipAnnualPriceCents/Yuan,memberMonthlyOrderLimit,memberAnnualOrderLimit,lowStockThreshold,notifyEnabled,notifyOnPaid,notifyOnManualOrder,notifyOnLowStock,notifyOnAiHeartbeat,feishu{webhookConfigured,webhookMasked,hasSigningSecret,source}`，不返回密钥 |
| `store_config_update` | POST `/config` | 仅白名单字段：`membershipAnnualPriceCents/Yuan,memberMonthlyOrderLimit,memberAnnualOrderLimit,lowStockThreshold,notifyEnabled,notifyOnPaid,notifyOnManualOrder,notifyOnLowStock,notifyOnAiHeartbeat`。敏感字段返回 400 `FORBIDDEN_CONFIG_FIELD`，未知字段返回 400 `INVALID_CONFIG_FIELD`。会员年卡价降幅 >25% 按资金安全锁转 202 审批（`action=config_update`） |
| `store_terms_get` | GET `/terms` | 返回 `terms{termsTitle,termsContent,afterSaleNotice,contactWechat,memberQuotaPolicy,updatedAt}` |
| `store_terms_update` | POST `/terms` | 可传 `termsTitle,termsContent,afterSaleNotice,contactWechat`，返回更新后的 `terms` |
| `store_product_delete` | POST `/products/delete` | `skuId`。`store-pro` 返回 409 `STORE_PRO_PROTECTED`；存在历史订单时安全降级为 `active=0` 停售（`degraded:true,action:'offline'`），无订单时删除并保留审计快照，支持回滚 |
| `store_heartbeat` | POST `/heartbeat` | `status` 为 `online,degraded,error,maintenance`（默认 `online`），可选 `summary`（≤500）、`timeoutMinutes`（1–1440，默认沿用或 90）。返回 `heartbeat,recovered`；恢复心跳会清除告警并推送恢复通知 |
| `store_heartbeats_list` | GET `/heartbeat` | 可选 `?actor=`，返回 `heartbeats[],total,online,timedOut` |

`DELETE /api/ai/sources/:id` 接受 JSON 写入选项，删除后重算。`GET /api/admin/products`、`POST /api/admin/console/orders` 和 `/api/admin/console/order-detail` 在商品或订单对象上附带 `sources[]`，订单另有 `actualSourcing`，未登记时为 `null`。估算按当前主源单价乘数量，真实成本按整单录入，组合单毛利剔除加购会员金额。未登记成本的订单不计入相应毛利汇总。

## 库存模式

`store_products.inventory_mode` 取 `card_pool`（按可用卡密计数）、`quota`（按 `service_quota` 名额计数，≤0 即售罄并阻断下单，下单锁定扣减、取消/退款幂等返还）、`unlimited`（虚拟/会员等不限库存，展示 `stockRemaining:999,stockStatus:'unlimited'`，不参与低库存/售罄告警）。`/api/store/catalog`、`/api/admin/products`、`/api/ai/products` 均附带 `inventoryMode,serviceQuota`，原有 `stockStatus,stockRemaining,lowStock` 保持兼容。`store_brief` 的 `lowStockSkus/outOfStockSkus` 只统计 `card_pool/quota`，排除 `unlimited`。

**硬锁**：
- 会员权益类（`store-pro`、`fulfillmentKind=membership_annual`）始终 `unlimited`，AI 写入口改为 `quota/card_pool` 或数字调整一律 400 `MEMBERSHIP_MUST_BE_UNLIMITED`（`会员权益类商品必须保持 unlimited 自动开通模式，禁止改为卡密或限额模式`）；管理员 `/api/admin/*` 不受此锁限制。
- AI 修改已有商品的 `inventoryMode` 一律走老板审批（`action=change_inventory_mode`，HTTP 202），`dryRun:true` 仅预览并标记 `approvalRequired:true`，不落库；老板审批通过后才执行并写审计日志，支持一键回滚。`store_stock_import` 仍直接执行。
- AI 正式写操作（库存调整、商品/规格/删除、调价、配置、条款、优惠券等）成功后按 `notifyEnabled` 总开关推送飞书「AI 写操作回执」，附操作者、动作、对象、前后变化和隐藏后台「AI 运营」一键回滚提示；AI 新提交的 pending 审批提案推送飞书「待老板审批提醒」（审批单号、操作者、摘要、原因）。`dryRun:true`、只读查询、幂等重放和管理员审批执行不推送；推送异步执行且不阻塞/不影响主请求。

## 云端店长心跳

`POST /api/ai/heartbeat` 写入 `ai_agent_heartbeats`（按 `actor` upsert），`GET /api/ai/heartbeat` 返回 `heartbeats[],total,online,timedOut`，`store_brief` 附带 `heartbeats{total,online,timedOut,items}`。`scheduled` 入口同时执行货源巡检与心跳巡检：对 `alert_enabled=1` 且超过 `timeoutMinutes` 未心跳的记录复用飞书推送离线告警（同一离线段只告警一次，默认 6 小时冷却后再次提醒），成功后写 `alerted_at` 防刷；下次心跳自动清除告警状态并发送“云端店长已恢复上线”通知。飞书开关 `notifyOnAiHeartbeat` 默认开启，可由 `store_config_update` 调整。

## 货源与巡检

货源字段有 `id,skuId,name,url,costCents,priority,isPrimary,stockStatus,monitorMode,monitorConfig,note,lastCheckedAt,lastCheckStatus,lastCheckMessage,createdAt,updatedAt`。缺省 `priority=100`、`stockStatus=in_stock`、`monitorMode=manual_feed`。可选 `out_of_stock`、`disabled`。主源失效时按优先级数字、进价升序切换。所有渠道失效时自动下架，`store-pro` 除外。恢复提示 `readyToRelist:true` 后，核对价格再用商品编辑设置 `active:true`。飞书事件沿用低库存推送开关。

仅在已获许可且没有验证挑战的渠道使用 `api_poll` 或 `public_http`。`monitorConfig` 可传 `checkUrl`（缺省采购链接）、`method`（GET 或只读查询 POST）、`headers`（只写）、`priceJsonPath`（元）、`inStockJsonPath`、`inStockValues`、`priceRegex`、`outOfStockText`。例子如下。

```json
{"checkUrl":"https://supplier.example.org/stock","priceJsonPath":"$.data.price","inStockJsonPath":"data.available","inStockValues":[true,1]}
```

```json
{"priceRegex":"¥\\s*([0-9.]+)","outOfStockText":"售罄"}
```

正则仅允许文字前缀、可选空白与末尾数字捕获组。配置 `inStockValues` 后，非匹配的标量视为缺货，字段缺失按错误处理。8 秒超时，最多读取 512 KiB，禁止重定向，拒绝本地和非公网 IP 字面量。域名解析后的网络隔离依赖 Cloudflare Workers 公网出口，不应在可访问内网的代理中运行。遇到验证页标记 `challenge_blocked` 并暂停巡检，请切换 `manual_feed` 或更新为正规 API 配置。`scheduled` 入口已导出，定时频率由部署方配置，本地测试不启用线上触发器。

## 仅老板审批、回滚和令牌管理

AI 对任一 SKU 的常规价或有效会员价单次降幅超过 25% 时，整批价格进入审批。商品编辑和报价调价也执行该检查。AI 更改 SKU 的 `checkoutMode`（`manual,online,inquiry`）或 `inventoryMode`（`card_pool/quota/unlimited`）同样需审批，后者动作为 `change_inventory_mode`。主动提案用 `POST /api/ai/approvals`，传 `action,targetId,payload,reason`，支持 `refund_order`（`orderId,amountCents?`）、`change_checkout_mode`（`skuId,checkoutMode`）、`change_inventory_mode`（`items:[{skuId,inventoryMode,setQuota?,delta?}]` 或 `targetId+inventoryMode+setQuota`）、`deep_price_drop` 或 `bulk_reprice`（`items`）。也可 POST `/api/ai/orders/refund` 或 `/api/ai/checkout-mode`。202 返回 `approvalId,action,summary,status`，并向飞书推送「待老板审批提醒」。AI 列表仅显示当前调用方，老板可查看全部，按新到旧最多 100 条。

下列路径相对 `/api/admin/ai`，只接受老板 `ADMIN_TOKEN`，不暴露为 MCP 工具。

| HTTP | 返回与行为 |
| --- | --- |
| GET `/approvals?status=pending` 或 `all` | `approvals[]` 含 `id,actor,action,targetId,payload,summary,reason,status,reviewedBy,reviewedAt,reviewNote,executedBy,executedAt,result,createdAt,updatedAt` |
| POST `/approvals/:id/approve` 或 `/reject` | 可带 `reviewNote` 与可选 `executionMode`（`'execute_now'` 默认立即执行 \| `'defer_to_executor'` 仅标记 `approved` 交由 `executor` 令牌调用 `/api/ai/approvals/:id/execute` 执行）。仅 `pending` 可处理一次 |
| GET `/scoped-tokens` | 返回 `{ ok:true, tokens:{ patrol, proposer, executor }, legacy }`（仅含 `scope,enabled,prefix,updatedAt,revokedAt`，绝不返回明文） |
| POST `/scoped-tokens/:scope/rotate` | 仅 `scope in ('patrol','proposer','executor')`，生成 `scai_<scope>_...` 随机令牌，随机盐 + SHA-256 存库，仅本次响应返回明文 `token` |
| POST `/scoped-tokens/:scope/revoke` | 将指定 `scope` 置为 `enabled=0, revoked_at=now`，立即失效且不影响其他令牌与 legacy 令牌 |
| GET `/audit-logs` | `logs[]`，同上 |
| POST `/audit-logs/:id/rollback` | 支持 `source_switch,auto_offline,reprice,product_upsert,inventory_adjust,coupon_upsert,coupon_delete,config_update,terms_update,product_delete`。恢复变更前快照并记录 `rollback`。断货回滚也会恢复原货源状态，执行前核对可售性 |
| GET `/heartbeats?actor=` | 老板查询全部云端店长心跳，字段同 `/api/ai/heartbeat` |
| GET `/token/status` | `enabled,prefix,source,updatedAt`，仅显示脱敏前缀 |
| POST `/token/rotate` | 仅本次返回 `token`，D1 存储随机盐和 SHA-256 摘要，立即取代环境变量 |
| POST `/token/revoke` | 吊销动态令牌并禁用环境令牌回退，重新签发后才能继续使用 |

## 离线验证

在仓库根运行 `node tools/store-ops-mcp/tests/mcp-server.test.mjs` 及 `node scripts/store-release.test.mjs`。在 Worker 目录运行 `npx tsc --noEmit` 和 `npm test`。MCP 测试使用回环模拟服务器，Worker 测试使用内存 SQLite、内存 KV 和模拟 HTTP。
