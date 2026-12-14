# 电商策库 · 上游进货监控台（supplier-monitor）

纯本地、零第三方依赖（仅 Node.js 18+ 内置模块）的私有进销存辅助工具，用于：

- 读取老板在浏览器中**正常通过 `https://shuita.xyz/relay` 验证后**手动复制/导出的价目文本、CSV 或 JSON；
- 在本地计算每个 SKU 的进货成本、15%–30% 利润红线、建议会员价/参考价、单件利润与补货提醒；
- 一键导出**严格脱敏**的前台同步 JSON（只含零售价、参考价、有货状态，绝不含进货价/利润率/供应商），
  以及 Markdown / CSV 格式的补货采购清单；
- 可选用管理员令牌向 `workers/alipay-store-api` 查询实时卡密库存，或推送脱敏后的零售价目录。

> 本工具不包含、也不会添加任何爬虫、反爬、绕过 Cloudflare 人机验证或自动抓取代码。
> 数据来源完全依赖人工在正常浏览器中通过验证后复制/导出的文本。

---

## 1. 安全与隐私红线

1. **仅本机使用**：内置 HTTP 控制台只监听 `127.0.0.1:4329`，且校验请求 `Host` 头（仅允许 `127.0.0.1` / `localhost`），不会暴露到公网。
2. **成本数据不出本机**：导出的「前台同步 JSON」只包含白名单字段；任何键名命中
   `cost / margin / profit / supplier / purchase / restock / upstream / markup / wholesale / secret / token / password`
   的字段都会被递归校验并拒绝导出。
3. **不信任前端**：同步到 Worker 时只推送零售价目录；订单金额由 Worker 服务端按目录重新计算。
4. **凭据不落盘**：控制台里填写的 `ADMIN_TOKEN` 只保存在当前页面内存，不写入 localStorage、不写入导出的任何文件。
5. **零外部资源**：控制台是单文件内联 HTML/CSS/JS，不引用外部脚本、字体或图片，也不含 Emoji。

---

## 2. 文件说明

| 文件 | 作用 |
| --- | --- |
| `server.mjs` | 本地 Web 控制台与 JSON API，监听 `127.0.0.1:4329` |
| `pricing.mjs` | 定价引擎：利润红线、最低价、会员价/参考价、利润、库存与补货状态、脱敏导出 |
| `parser.mjs` | 宽松解析器：CSV / JSON / 粘贴的纯文本价目 |
| `sync-to-site.mjs` | CLI：校验脱敏同步 JSON，`--dry-run` 预览差异，写入目标配置或推送到 Worker KV |
| `samples/upstream-sample.csv` | 脱敏示例价目表（可直接导入试用） |
| `self-test.mjs` | 离线自测：解析、15% 红线、脱敏导出、补货提醒、本地 HTTP 服务 |
| `runtime/` | 本地运行时产物（默认同步目标 `runtime/store-catalog.json`，已在 `.gitignore` 中忽略） |

---

## 3. 快速开始

环境要求：Node.js 18 及以上（无需 `npm install`）。

在仓库根目录执行：

```bash
node tools/supplier-monitor/server.mjs
```

看到提示后，用浏览器打开：

```text
http://127.0.0.1:4329/
```

操作步骤：

1. 在「导入上游价目」区域粘贴文本，或点击「载入示例」/ 选择文件导入 CSV / JSON；
   支持格式见下文第 4 节。
2. 解析后核对商品列表：每行可修改「进货价」「上游库存」「本地卡密库存」。
3. 调整顶部「全局目标毛利率」（默认 22%，锁定在 15%–30%）和「补货阈值」（默认 5）；
   也可对单个 SKU 单独设置目标毛利率、手填会员价或折扣价。
4. 查看每行计算结果：
   - 会员价（商店 Pro 价）与参考价；
   - 单件利润、实际毛利率；
   - 低于 15% 红线时出现红色警告，并给出「最低可售价」；
   - 库存 `<= 阈值` 时显示补货提醒（`NEED_RESTOCK`），库存为 0 显示缺货。
5. 点击导出：
   - 「导出脱敏前台同步 JSON」：生成只含零售价与有货状态的 JSON（页面底部实时预览）；
   - 「导出补货清单 Markdown / CSV」：仅列出需要补货的 SKU、建议补货量、预计补货成本。
6. 可选：填写 Worker 地址与 `ADMIN_TOKEN`：
   - 「同步卡密库存」：调用 `GET /api/admin/stock/summary`，回填本地卡密库存并展示待补发订单；
   - 「推送脱敏目录到 Worker」：调用 `POST /api/admin/catalog/sync`，更新线上商品目录价格。

也可在启动时指定端口（仅供本机调试；默认端口 4329）：

```bash
PORT=4329 node tools/supplier-monitor/server.mjs
```

---

## 4. 支持的价目输入格式

### 4.1 CSV（推荐）

- 自动识别 UTF-8 BOM、引号、转义引号、字段内换行，以及 `,` / `Tab` / `;` 分隔符；
- 自动映射中英文表头，例如：
  `商品编码/SKU`、`商品名称/名称/name`、`分类`、`规格`、`进货价/成本/cost`、`库存/stock`、`交付时效`、`使用说明`、`手动售价`；
- 无表头时按列位置兜底识别：
  - 2 列：`商品名称, 进货价`
  - 3 列：`商品名称, 进货价, 库存`
  - 4 列（第二列非纯数字时视作 SKU 列）：`SKU/名称/分类?, 商品名称, 进货价, 库存`
- 金额支持 `¥`、`￥`、`$`、`元`、`块`、千分位逗号；库存支持「充足/不限/无限/无货/缺货/售罄」等中文描述。

示例见 `samples/upstream-sample.csv`。

### 4.2 JSON

- 支持数组，或对象包装：`{ "items": [...] }` / `{ "products": [...] }` / `{ "data": [...] }` / `{ "list": [...] }` / `{ "rows": [...] }` / `{ "records": [...] }`；
- 字段名支持与 CSV 相同的中英文别名；
- 缺少进货价的行会被跳过并给出警告。

### 4.3 粘贴的纯文本

支持多行自由文本：

- 带标签：`ChatGPT Plus 进货价：¥102 库存：18`
- 竖线 / Tab 分隔：`claude-pro | Claude Pro | 110 | 9`
- 名称 + 裸数字：`Cursor Pro 86 4`（会避免误把商品名里的 `$10 / $25 / $50` 当作价格）
- 多行块：

```text
港区 Apple 礼品卡
进货价 60
库存：2
```

- 以 `#` 或 `//` 开头的行视为注释；无货号时会根据名称生成稳定 SKU（非 ASCII 名称生成 `sku-001` 形式，重复自动加后缀并给出警告）。

---

## 5. 定价规则与公式

默认参数集中在 `pricing.mjs`：

- 全局目标毛利率默认 `22%`，合法范围锁定 `15%–30%`（超出自动夹紧并提示）；
- 15% 为绝对红线：任何手填会员价、单 SKU 目标价或折扣价，只要实际毛利率 `< 15%`，即标记红色告警 `ALERT_BELOW_FLOOR`；
- 最低可售价（不能再低）：

```text
minViablePrice = Math.ceil(cost / (1 - 0.15)) = Math.ceil(cost / 0.85)
```

- 自动会员价（商店 Pro 价）：

```text
autoMemberPrice = cost / (1 - targetMargin)
```

- 非会员参考价：目标毛利率基础上加价 6 个百分点，并夹在 `25%–30%`：

```text
referenceMargin = clamp(targetMargin + 6, 25, 30)
referencePrice  = cost / (1 - referenceMargin)
```

- 单件利润与实际毛利率：

```text
profit = price - cost
marginPct = (price - cost) / price * 100
```

- 数量与总利润：`memberProfitTotal = memberProfit * quantity`（quantity 缺省为 1）。
- 成本价为 0 或未填时，不会触发红线误报。

库存与补货：

- 每个商品可同时有「上游库存（upstreamStock）」和「本地卡密库存（localStock）」；
- 任一已提供库存 `<= restockThreshold`（默认 5）即标记 `NEED_RESTOCK`；库存为 0 标记 `OUT_OF_STOCK`；
- 未提供任何库存时视为库存未知并提示补货；
- 建议补货量 `suggestedRestockQty = max(1, threshold + 1 - 最低库存)`，预计补货成本 = 建议量 × 进货价；
- 补货清单只包含需要补货的 SKU，支持 Markdown 与 CSV 两种输出。

---

## 6. 脱敏前台同步 JSON

由控制台或 `sync-to-site.mjs` 生成的同步 JSON 结构如下：

```json
{
  "schemaVersion": 1,
  "source": "supplier-monitor",
  "generatedAt": "2026-12-14T10:00:00.000Z",
  "currency": "CNY",
  "products": [
    {
      "skuId": "chatgpt-plus",
      "name": "ChatGPT Plus 官方月度代充",
      "memberPrice": 139,
      "referencePrice": 170,
      "memberPriceLabel": "¥139",
      "referencePriceLabel": "¥170",
      "inStock": true,
      "availability": "IN_STOCK",
      "active": true,
      "category": "AI 订阅",
      "spec": "个人自有官方账号 · 官方渠道续费",
      "delivery": "15–30 分钟到账",
      "instructions": "……",
      "badges": ["会员专享价"]
    }
  ]
}
```

安全约束：

- `products` 只输出白名单字段；下架（`active=false`）商品不会导出；
- `availability` 只可能是 `IN_STOCK` / `LOW_STOCK` / `OUT_OF_STOCK`，仅表达是否有货，不包含具体剩余卡密数量；
- 导出前会再次执行递归敏感字段扫描，发现 `cost / margin / profit / supplier` 等键名立即抛错，防止内部数据泄露；
- 推送到 Worker 的目录项（`buildWorkerCatalogItems`）同样只保留
  `skuId, name, memberPrice, referencePrice, active` 及可选展示字段。

---

## 7. 命令行同步工具 `sync-to-site.mjs`

用法：

```bash
# 仅预览差异（不写文件、不发网络请求）
node tools/supplier-monitor/sync-to-site.mjs --input <sync.json> --dry-run

# 写入本地目标配置（默认 tools/supplier-monitor/runtime/store-catalog.json）
node tools/supplier-monitor/sync-to-site.mjs --input <sync.json> --target <path>

# 推送到 Worker KV 目录（POST /api/admin/catalog/sync）
node tools/supplier-monitor/sync-to-site.mjs --input <sync.json> \
  --worker-url https://<your-worker>.workers.dev \
  --admin-token <ADMIN_TOKEN>
```

参数：

- `--input, -i <path>`：监控台导出的脱敏前台同步 JSON（必填）；
- `--dry-run`：只打印新增/变更/移除差异与统计；
- `--target, -t <path>`：本地目标配置文件路径；
- `--worker-url <url>`：推送到 Worker，需同时提供 `--admin-token` 或环境变量 `ALIPAY_ADMIN_TOKEN`；
- `--help, -h`：显示帮助。

退出码：`0` 成功；`1` 参数/IO 错误；`2` 输入文件校验失败（例如检测到 `cost` 字段或价格非法）。

---

## 8. 本地控制台 API（仅监听 127.0.0.1）

控制台前后端同源，所有接口只接受 Host 为 `127.0.0.1` / `localhost` 的请求：

- `GET /`：单文件内联控制台页面（含 CSP 安全头）
- `GET /api/health`：健康检查
- `GET /api/sample`：读取示例 CSV
- `POST /api/parse`：`{ text, format? }` → 解析商品
- `POST /api/evaluate`：`{ products, settings }` → 评估结果与脱敏预览
- `POST /api/export/sync`：导出脱敏同步 JSON
- `POST /api/export/restock`：导出补货清单（`format: "markdown" | "csv"`）
- `POST /api/worker/summary`：服务端代理查询 Worker 库存汇总（令牌仅在单次请求内使用）
- `POST /api/worker/catalog-sync`：服务端代理推送脱敏零售价目录到 Worker

---

## 9. 自测

```bash
node tools/supplier-monitor/self-test.mjs
```

覆盖：

- CSV（含 BOM、引号、千分位、无表头）、JSON 包装对象、纯文本多行块解析；
- 15%–30% 红线夹紧、手填/折扣价低于 15% 告警与最低可售价；
- 补货阈值、缺货/未知状态、Markdown/CSV 补货清单；
- 脱敏导出白名单、敏感字段递归拦截、额外夹带字段/嵌套字段清洗；
- `sync-to-site` 拒绝脏输入、差异统计；
- 本地 HTTP 服务：Host 校验、无 Emoji、无外部脚本/样式引用、接口联调。

预期输出末尾：

```text
通过 24 项，失败 0 项
全部通过（PASS）
```
