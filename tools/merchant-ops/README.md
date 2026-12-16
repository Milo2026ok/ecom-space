# 本地商家订单、供货与售后管理工具（tools/merchant-ops）

命令行优先、零第三方依赖的本地商家运营工具：订单检索 → 人工核对到账登记 → 分派代充 → 完工回执 → 售后/退款查验，以及供应报价导入 → 补货清单 → 人工采购 → 验收去重 → 入库核对 → 成本对账 → 服务端库存导入与核对。所有数据保存在本机 JSON 状态文件，不修改前端、worker 源码或上游配置。

## 快速开始

```bash
# 1. 设置环境变量（PowerShell 用 $env:名称="值"；令牌只从环境变量读取，不写进命令或文件）
export PUBLIC_STORE_API_BASE="https://你的商店域名"
export STORE_ADMIN_TOKEN="管理员令牌"          # 兼容 ALIPAY_ADMIN_TOKEN
export STORE_OPS_STATE="D:/merchant-ops/state.json"   # 可选，默认 tools/merchant-ops/runtime/state.json
export STORE_OPS_OPERATOR="your-name"          # 可选，审计操作人

# 2. 查看帮助
node tools/merchant-ops/cli.mjs --help
```

- `PUBLIC_STORE_API_BASE` 是商店专用地址；工具**只**读取它（或 `--base-url`），绝不读取主站 `PUBLIC_PAYMENT_API_BASE`。只设置主站地址时会直接报错提示。
- 新接口约定：统一 `POST JSON`，请求/响应无外层包装；错误为非 2xx 且响应体含 `error`。
- 令牌、客户 `queryToken`、`memberProof` 不写入状态文件、不打印到错误信息。

## 安全红线与确认机制

- **默认只读**：所有写操作不带 `--confirm` 时只做校验和预览，不写本地状态、不调用写接口，退出码为 `2`。
- 退出码：`0` 成功；`1` 校验/接口错误；`2` 需要 `--confirm`（未执行写入）。
- 不绕过上游验证：
  - `order start` 前必须已通过 `order confirm-paid` 做人工到账核对，且本地核对金额与当前服务端订单金额一致；状态为关闭/退款/取消类订单拒绝。
  - `order complete` 前必须已 `start`（不可跳过 `start` 直接完工；缺货待补发订单补入库存后以 `order start` 重新分配）。
  - `confirm-paid` 必须提供 `--received-amount`（必须等于订单金额）、`--method`、`--reference`；除本地校验外，CLI 会向服务端发送结构化凭据 `receivedAmount`、`channel`、`reference` 以及带核对摘要前缀的 `note`（如 `核对到账 ¥168.00；渠道 alipay；凭证 TX-...；备注：...`），由服务端强制校验金额相等、渠道/流水非空及跨单流水唯一，核对字段同时写入本地 `paymentCheck` 供审计。
- 写操作带 `requestId` 并先落本地，网络/5xx 失败保留待重试状态，重试复用同一 `requestId`（服务端幂等）；4xx 标记失败。
- 人工采购只做登记，不自动下单、不对外发送消息、不发起真实支付。
- 卡密：本地状态文件需要保存原始卡密以便后续导入服务端库存，因此状态文件在 `runtime/` 下已 `.gitignore`，请自行限制本机文件权限；命令行与日志只输出脱敏样本（末 4 位）。重复卡密不会进入库存，也不会被导入服务端。
- 状态文件原子写入（临时文件 + 重命名），首次写操作才创建；只读命令不会创建或修改状态文件。

## 新接口约定（工具已对接的契约）

| 接口 | 请求体 | 响应 |
| --- | --- | --- |
| `POST /api/store/manual` | `{skuId,quantity,requestId,memberProof?,expectedAmount?}`（`expectedAmount` 可选，单位元，服务端落单前校验，不符 `409 EXPECTED_AMOUNT_MISMATCH`） | `{orderId,queryToken,amount,status}`（金额为元数字） |
| `POST /api/store/lookup` | `{orderId,queryToken}` | `{orderId,skuId,quantity,amount,status,fulfillmentStatus,expiresAt?}` |
| `POST /api/store/member` | 年卡 `{orderId,queryToken}`；会员购 `{orderId,memberProof}` | `{active,expiresAt}` |
| `POST /api/admin/orders` | `{cursor?,status?,orderId?}` | `{orders,nextCursor?}` |
| `POST /api/admin/fulfill` | `{orderId,action,note,requestId,receivedAmount?,channel?,reference?}`，action=`confirm_paid/start/complete/after_sale`；`confirm_paid` 服务端要求非空 `note`、`receivedAmount`（等于应收）、`channel`、`reference`，流水跨单唯一 | 管理接口响应（含 `paidAmount/tradeNo/paymentConfirmedBy/paymentConfirmedNote/paymentChannel/paymentReference` 与 `events`） |

管理接口沿用 `Authorization: Bearer <管理员令牌>`。既有接口复用：`GET /api/admin/stock/summary`、`POST /api/admin/stock/import`、`GET /api/admin/orders/refund-query`（旧只读退款查询；实际退款见 `POST /api/admin/orders/refund`，本工具 CLI 未直接封装该写接口）。

> 注意：上表接口已由本仓库 worker（`workers/alipay-store-api`）实现，本工具亦保留本地模拟服务端用于离线端到端验证。生产环境在线支付需服务端按确认单品显式放行（`STORE_ONLINE_CONFIRMED_SKUS` 精确列表，`*` 无效；前端开启另需 `PUBLIC_STORE_ONLINE_ENABLED=true`，本工具不涉及前端）。

## 操作手册

所有命令都可加 `--state <path>`、`--base-url <url>`、`--json`；`--help` 查看完整参数。

### 1. 订单与履约

```bash
# 只读检索/查看
node tools/merchant-ops/cli.mjs orders list --status PAID
node tools/merchant-ops/cli.mjs orders list --all --json
node tools/merchant-ops/cli.mjs orders list --cursor <nextCursor>
node tools/merchant-ops/cli.mjs orders get <orderId>

# 客户侧只读查验（不保存凭证）
node tools/merchant-ops/cli.mjs store lookup <orderId> --query-token <queryToken>
node tools/merchant-ops/cli.mjs store member <orderId> --query-token <queryToken>        # 年卡
node tools/merchant-ops/cli.mjs store member <orderId> --member-proof <memberProof>      # 会员购

# 人工核对到账后登记（不加 --confirm 只预览）
node tools/merchant-ops/cli.mjs order confirm-paid <orderId> \
  --received-amount 278 --method alipay --reference TX-2026-0001 --note "账单核对一致"
node tools/merchant-ops/cli.mjs order confirm-paid <orderId> \
  --received-amount 278 --method alipay --reference TX-2026-0001 --confirm

# 分派代充（必须已完成到账核对）
node tools/merchant-ops/cli.mjs order start <orderId> --assignee 小代 --channel manual --confirm

# 完工回执（必须先 start）
node tools/merchant-ops/cli.mjs order complete <orderId> --receipt REC-2026-001 --note "续费成功截图已存档" --confirm
```

### 2. 售后与退款查验

```bash
# 仅登记售后工单（type: refund|resend|repair|other；可选 --amount、--refund-request-no）
# 注意：只调用 /api/admin/fulfill action=after_sale，不会发起退款或撤销年卡权益
node tools/merchant-ops/cli.mjs order after-sale <orderId> --type refund --reason "用户申请退款" \
  --amount 278 --refund-request-no RF-001 --confirm
# 网络异常时重试未确认结果的售后登记（复用 requestId）
node tools/merchant-ops/cli.mjs order retry <orderId> <ticketId> --confirm

# 退款查验（只读，GET /api/admin/orders/refund-query，旧只读接口）
node tools/merchant-ops/cli.mjs refund verify <orderId> --out-request-no RF-001 --amount 278
# 查验并记录到本地（需 --confirm），可自动关联同退款单号的售后工单
node tools/merchant-ops/cli.mjs refund verify <orderId> --out-request-no RF-001 --amount 278 --record --confirm
```

`refund verify` 输出 `found`、`refundStatus`、`refundAmount`、`amountMatches` 与检查项（`PASS/WARN/FAIL`）；金额不符或未找到会明确标出。

> **旧 CLI 兼容限制（勿把售后登记当退款）**
> - `order after-sale --type refund --amount --refund-request-no` 只调用 `/api/admin/fulfill` 的 `action=after_sale` 登记工单；服务端售后登记**不撤权**，本命令也**不会调用** `POST /api/admin/orders/refund`、不会退回款项或撤销年卡。人工单实际退款须由管理员直接调用 `POST /api/admin/orders/refund`（`{orderNo, refundAmount?, reason, outRequestNo?}`）：部分退款只累计不撤权，累计全额退款才撤权。
> - `refund verify` 仅查询旧只读接口 `GET /api/admin/orders/refund-query`，不会发起退款；仅存于 D1 的人工单不在旧 KV 时可能返回 `404 ORDER_NOT_FOUND`，不能据此判断未退款，人工单退款结果应以 `POST /api/admin/orders/refund` 响应及服务端订单/会员查询为准。
> - 当前 `order confirm-paid` 会发送结构化 `receivedAmount/channel/reference`；服务端仍兼容旧版格式化 `note` 前缀（`核对到账 ¥X；渠道 M；凭证 REF`），但任意纯文本 `note` 不再视为有效核款凭据，金额相等与流水唯一校验不放宽。

### 3. 供应报价与补货

复用 `tools/supplier-monitor` 的报价解析与算价引擎（15% 毛利红线、22% 目标毛利、5 件补货阈值可按参数调整；报价支持 CSV/JSON/文本，如 `tools/supplier-monitor/samples/upstream-sample.csv`）。

```bash
node tools/merchant-ops/cli.mjs quote import tools/supplier-monitor/samples/upstream-sample.csv --confirm
node tools/merchant-ops/cli.mjs quote show
node tools/merchant-ops/cli.mjs quote config --target-margin 22 --restock-threshold 5 --confirm

# 补货清单：markdown / csv / json；写文件需 --confirm
node tools/merchant-ops/cli.mjs restock plan
node tools/merchant-ops/cli.mjs restock plan --format csv
node tools/merchant-ops/cli.mjs restock plan --output restock.md --confirm
```

### 4. 人工采购、验收去重、入库核对、成本对账

```bash
# 人工采购登记（不自动下单）；也可 --from-restock 从补货清单生成
node tools/merchant-ops/cli.mjs purchase create --supplier 上游人工渠道A --ref WX-ORDER-001 \
  --item cursor-pro:5:84 --item cloud-api:2:40 --note "人工聊天下单" --confirm
node tools/merchant-ops/cli.mjs purchase list
node tools/merchant-ops/cli.mjs purchase show <purchaseId>

# 验收回执：卡密文件（每行一条）批内/跨回执去重；非卡密按 --qty 记批次
node tools/merchant-ops/cli.mjs receipt add <purchaseId> --ref DELIV-001 --sku cursor-pro \
  --codes-file codes.txt --confirm
node tools/merchant-ops/cli.mjs receipt add <purchaseId> --ref DELIV-003 --sku cloud-api \
  --qty 2 --unit-cost 38 --confirm
node tools/merchant-ops/cli.mjs receipt list

# 入库核对（只读）→ 入库（需确认；入库后禁止重复入库）
node tools/merchant-ops/cli.mjs stock-in check <receiptId>
node tools/merchant-ops/cli.mjs stock-in post <receiptId> --confirm

# 成本对账与已入库库存估值（只读）
node tools/merchant-ops/cli.mjs reconcile cost
node tools/merchant-ops/cli.mjs reconcile cost --purchase <purchaseId> --json
```

说明：`receipt add` 的 `expectedQty` 为“采购数量 − 已验收数量”；重复码只计数、不入台账；非卡密批次记录实际单价。`stock-in check` 会校验采购单匹配、验收数量、成本小计、单价与采购单差异、卡密台账/批次完整性；出现 `FAIL` 时 `stock-in post` 拒绝执行。

### 5. 库存台账、服务端库存导入与核对

```bash
node tools/merchant-ops/cli.mjs stock list
node tools/merchant-ops/cli.mjs stock import cursor-pro              # 预览（脱敏）
node tools/merchant-ops/cli.mjs stock import cursor-pro --confirm    # 仅提交已入库且未导入的卡密
node tools/merchant-ops/cli.mjs stock server-summary
node tools/merchant-ops/cli.mjs stock server-summary --save --confirm
node tools/merchant-ops/cli.mjs stock reconcile
node tools/merchant-ops/cli.mjs audit tail --limit 20
```

- `stock import` 只提交“已入库 + 未导入”的卡密；本地台账按 SHA-256 去重，重复码永不提交；成功后标记已导入并审计。
- `stock reconcile` 对比服务端剩余、本地已入库/已导入/待导入/非卡密余量，服务端剩余少于本地已导入时给出提醒。

## 模拟端到端测试

```bash
node tools/merchant-ops/self-test.mjs
```

测试只在 `127.0.0.1` 启动本地模拟服务端（`lib/mock-server.mjs`），不连接真实支付、上游或外网；使用临时状态文件，结束后清理。覆盖：建单与幂等、环境隔离（不读主站变量）、订单分页/筛选/详情、只读查验、未核款禁止分派、到账金额校验与确认（含结构化 `receivedAmount/channel/reference/note` 载荷与本地核对前缀）、分派/完工幂等、售后与退款查验、报价导入与补货清单、人工采购、验收去重（批内/跨回执）、非卡密批次、入库核对与禁止重复入库、成本对账与库存估值、服务端库存导入去重与核对、令牌/客户凭证不落盘、只读命令不改状态。预期末尾输出 `通过 32 项，失败 0 项` 与 `全部通过（PASS）`。

## 已知缺口

- 真实 Wrangler 联调由 `workers/alipay-store-api/tests/wrangler-integration-test.mjs` 覆盖；本工具的 `self-test` 仍使用本地模拟服务端，不连接真实环境。
- 人工采购与回执为本地登记，不对接上游下单 API 或物流系统；`order after-sale --type refund` 仅登记售后工单、不发起退款也不撤权，`refund verify` 仅调用旧只读查询；人工单实际退款与撤权须直接调用管理员 `POST /api/admin/orders/refund`。
- 卡密原始值保存在本地状态文件以便导入服务端，请妥善保管状态文件并勿提交到版本库（`tools/merchant-ops/.gitignore` 已忽略 `runtime/`）。
- 服务端库存导入的 `added/duplicates` 归属无法逐条回传，本地按整批标记已导入并保留汇总审计。
