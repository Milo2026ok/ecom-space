# PROGRESS

## 支付宝 AI 付（Vibe Pay）升级（workers/alipay-store-api 专用，src/ 零改动）

- [x] `workers/alipay-store-api/src/types.ts`：扩展 Env（ALIPAY_ENV / PAYMENT_MODE / ALIPAY_GATEWAY_URL / PUBLIC_SITE_URL / ALLOWED_RETURN_ORIGINS / WORKER_PUBLIC_URL）、BizType、PaymentMode、OrderStatus（新增 CLOSED / REFUNDED）、RefundRecord 与订单退款/回跳/通知字段。
- [x] `workers/alipay-store-api/src/catalog.ts`：统一内置目录 10 个 SKU（membership：pro-annual 199 / pro-lifetime 99 / pro-lifetime-regular 299；store：store-pro 29 + 6 个商店商品与 site-config.ts 定价对齐，cloud-api 99/129 改为可售）；`bizType` 白名单、KV 覆盖 key `catalog:default`（回退 `catalog:current`）、服务端计价 `resolveUnitPriceCents`（会员与 store-pro 固定价，商店商品按 isStorePro 取会员价/常规价）。
- [x] `workers/alipay-store-api/src/alipay.ts`：新增 `buildPagePayParams`（product_code=FAST_INSTANT_TRADE_PAY）、`buildAutoSubmitFormHtml`（POST action=`<gateway>?charset=utf-8`）、`buildTradeQueryParams` / `buildRefundParams` / `buildRefundQueryParams` / `buildCloseParams`、`resolveAlipayGatewayUrl`、`postAlipayGateway` + `extractJsonNodeRaw` + `verifyAlipayResponseSign`（同步响应按节点原始 JSON 验签）。
- [x] `workers/alipay-store-api/src/index.ts`：重写路由 —— `/api/orders/create`（服务端计价、bizType 校验、returnUrl 白名单、mode demo/sandbox/production、payRedirectUrl + payFormHtml）、`GET /api/orders/pay`（真实模式自动提交表单 / demo 模拟确认页）、`POST /api/orders/demo-confirm`（非 demo 403）、`/api/orders/status`（PENDING 时主动 `alipay.trade.query` + 验签 + 金额核对后幂等发卡）、`/api/alipay/notify`（失败返回 400 failure；demo 订单拒绝真实通知）、管理员 `refund` / `refund-query` / `close` 与旧版 stock/catalog/catalog/fulfill 兼容，`/api/health` 返回 mode / SKU 数 / CORS 状态。
- [x] `npx tsc -p workers/alipay-store-api/tsconfig.json --noEmit`：exit 0。
- [x] `workers/alipay-store-api/tests/self-test.mjs`：重写为 63 项离线自测（RSA2 page.pay/表单/returnUrl 白名单/服务端计价/notify 验签+篡改拦截+幂等/PAID_WAIT_RESTOCK/trade.query 主动查单/refund/refund-query/close/demo 与生产隔离），`node workers/alipay-store-api/tests/self-test.mjs` → `通过 63 项，失败 0 项 / 全部通过（PASS）`。
- [x] `workers/alipay-store-api/.dev.vars.example`、`wrangler.toml`：更新为 demo / sandbox / production 三态配置（PAYMENT_MODE / ALIPAY_ENV / PUBLIC_SITE_URL / WORKER_PUBLIC_URL / ALIPAY_NOTIFY_URL / ALLOWED_RETURN_ORIGINS 等），无真实密钥。
- [x] `workers/alipay-store-api/README.md`：重写为 Vibe Pay 完整文档 —— 10 个 SKU 定价表、三态模式说明、Stage 2 前端契约（create / pay / status / demo-confirm / notify / 退款查询关单管理接口 / `/pay/result/` 约定 / 状态枚举 / 错误码 / fetch 示例）、老板沙箱联调（`wrangler dev` + 沙箱买家账号登录或安卓沙箱版支付宝扫码）与 `aipay.alipay.com` 签约后 `wrangler secret put` 切 `ALIPAY_ENV=production` 正式上线步骤。
- [x] `npx tsc -p workers/alipay-store-api/tsconfig.json --noEmit` exit 0；`node workers/alipay-store-api/tests/self-test.mjs` 63/63 PASS；根目录 `npm run check` exit 0（0 errors / 0 warnings / 1 hint，hint 为 `tools/supplier-monitor/parser.mjs:412` 既有未使用函数，未改动）。
- [x] `git status` 确认根 `src/` 零改动（仅 `workers/alipay-store-api/` 与 `PROGRESS.md`）；下一步：提交并推送 `origin/main`。

## 2026-12-15 合并 backend-alipay-monitor（供应商监控台 + 支付宝商店 Worker）

- [x] `git merge --no-ff origin/Milo2026ok/backend-alipay-monitor` 干净合并 `8fadf23` → `main`（merge commit `c4755dd`），仅新增 `tools/supplier-monitor/` 与 `workers/alipay-store-api/` 共 19 个文件，`src/` 零改动、零冲突。
- [x] `npm run check`：exit 0，0 errors / 0 warnings / 1 hint（`tools/supplier-monitor/parser.mjs:412` 未使用函数 `removeLastNumberOccurrence`，未改动）。
- [x] `MSYS_NO_PATHCONV=1 ASTRO_BASE=/ecom-space npm run build`：exit 0，36 页构建成功。
- [x] 离线自测：`node tools/supplier-monitor/self-test.mjs` 24/24 PASS；`node workers/alipay-store-api/tests/self-test.mjs` 33/33 PASS。
- [x] 已推送 `origin/main`（`e9ab3e0..c4755dd`）；GitHub Actions Run `49330689140`「Deploy to GitHub Pages」conclusion `success`。
- [x] 线上实测 `https://milo2026ok.github.io/ecom-space/`、`/store/`、`/tools/roi-calculator/` 均 HTTP 200。

### 下一步命令

```bash
# 后端模块改动时重跑离线自测：
node tools/supplier-monitor/self-test.mjs
node workers/alipay-store-api/tests/self-test.mjs
```

## 2026-12-14 促销紧迫感改造（早鸟倒计时 / 席位进度 / 锁价弹窗）

- [x] `src/data/site-config.ts`：新增 `URGENCY_CONFIG`（截止时间 / 席位 173/200 / 阶梯价 / 锁价 15 分钟）、`PROMO_MATH`、`EARLY_BIRD_PROMO`、`PROMO_TIERS`；商店 Pro 增加 `anchor` 与 2 行 `comparison`，CTA 改为「首单即回本」。
- [x] `src/scripts/urgency.ts`：新增全站倒计时引擎（每秒跳秒、`tabular-nums`、过期优雅回退）。
- [x] `src/layouts/BaseLayout.astro`：挂载倒计时。
- [x] `src/components/Header.astro`：顶栏静态文字 → 实时跳秒倒计时 + `立即锁 ¥99 →` 弹窗按钮。
- [x] `src/pages/index.astro`：早鸟卡 4 重催单（立省锚点 / 卡内倒计时 / 阶梯价轴 / 席位进度条 / 强 CTA + 定心小字）；年度卡加对比锚点；商店 Pro 卡加回本锚点、2 行对照与紧迫 CTA。
- [x] `src/components/ProModal.astro`：新增 15 分钟锁价倒计时条，三档方案动态切换文案，复制口令提示倒计时。
- [x] `src/pages/services.astro`：商店 Pro 卡片同步回本锚点、2 行对照与紧迫 CTA。
- [x] 已跑 `npm run check`（0 错误 0 警告）与 `ASTRO_BASE=/ecom-space npm run build`（34 页成功）；`dist/` 违禁词扫描 0 命中。
- [x] 移动端 390px 横向溢出修复：`.pb-step-name` 加 `flex: 1 1 auto; width: 0`（方案卡长标题不再撑破网格）；`.bento-card` 加 `min-width: 0`（首页卡片最小内容宽度不再超出容器）。
- [x] 弹窗商店 Pro 锁价文案补「内」：`当日核验名额 · 14:44 内完成扫码备注 · 享会员折率与延长质保`，避免时间与文案脱节。
- [x] 实测：390px 深色 首页 / services 均 `scrollWidth == 可视宽度`、0 溢出、0 Emoji；桌面 1440px 深色无溢出，顶栏与卡内倒计时逐秒递减；弹窗三档切换文案与锁价计时正常。
- [x] 已提交 `bb60eba` 并推送 `origin/main`；GitHub Actions Run 49250706887 `success`。
- [x] 线上实测 `https://milo2026ok.github.io/ecom-space/` 与 `/services/` 均 200，倒计时跳秒、席位 87%、0 控制台错误、390px 无横向溢出。
- [x] 截图（最终构建）：`C:\Users\adnim\AppData\Roaming\orca\chat-scratch\191fbbd3328f08bc6c698ce78f9845ac\ecom-space-urgency-pricing.png` 与 `ecom-space-urgency-modal.png`。

### 下一步命令

```bash
# 如后续调整早鸟参数，只改 src/data/site-config.ts 的 URGENCY_CONFIG，然后：
npm run check
MSYS_NO_PATHCONV=1 ASTRO_BASE=/ecom-space npm run build
```

## 2026-12-14 全站文案与术语清洗 + 双产品线定价

- [x] `src/lib/site.ts`：站点副标题/描述改为「五大岗位」「实战工具与模板库」，状态标签统一为 已上线 / 框架参考（实盘原件开发中）/ 开发中。
- [x] `src/data/roles.ts`：六公理改为「6 项交付标准」，五岗补齐国内电商一线术语（生意参谋、抖店罗盘、巨量千川、万相台无界、小红书聚光等）。
- [x] `src/data/site-config.ts`：新增 `storeProPrice/storeProPeriod/storeProNoteCode`、`STORE_PRO_MEMBERSHIP`、双产品线 FAQ；`redeemApiUrl` → `unlockApiUrl`；效率对照表五岗术语重写。
- [x] `src/pages/index.astro`：定价区拆为 PRODUCT 01（商店 Pro ¥29）与 PRODUCT 02（年度 ¥199 / 早鸟买断 ¥99），开源内容改为脚注；修复水平内边距被覆盖的问题。
- [x] `src/pages/services.astro` `/unlock.astro` `/wiki.astro`：删除全部内部实现说明；`padding: 36px 0 80px` 改为 `padding-top/bottom` 以保留 `.container` 横向留白。
- [x] `src/components/{Header,Footer,ProModal,ResourceDrawer}.astro`：三档方案切换（商店 Pro / 年度 / 早鸟买断）、边界文案、导航与按钮命名统一。
- [x] 内容集合与文档：`专员保命/操盘提效/主管汇报` 映射为 `专员日常/操盘进阶/团队汇报`；`武器库/救命包/门禁/流水线` 等词清除；README 与 Worker README 只改文档，后端代码未动。

### 下一步命令

```bash
npm run check
MSYS_NO_PATHCONV=1 ASTRO_BASE=/ecom-space npm run build
git add -A && git commit -m "..." && git push origin main
```

## 2026-12-14 Phase 1：问题入口 + ROI 计算器 + 定价减法 + 独立商店

- [x] `src/data/site-config.ts`：`PROMO_CONFIG` 改为 24 小时触发配置（`earlyBirdTriggerHours`、localStorage key、横幅文案）；`STORE_PRO_MEMBERSHIP` 改为 4✓+1✕；新增 `STORE_CONFIG`（¥29 商店 Pro、演示码 `STORE-PRO-29`、6 个商品）。
- [x] `src/scripts/urgency.ts`：改为「进入 #pricing 或点击开通才写入时间戳」的 24 小时倒计时，刷新续走，并暴露 `window.__ecomPromoActivate` 供弹窗复用。
- [x] `src/components/Header.astro` / `Footer.astro` / `ProModal.astro` / `BaseLayout.astro`：导航精简为 6 项；弹窗只保留年度 ¥199 / 早鸟 ¥99 + 卡密 Tab，移除商店 Pro 与 15 分钟锁价逻辑。
- [x] `src/pages/index.astro`：首屏新增 2×3 问题入口、ROI 高存在感入口、三步职业价值链；定价区删除商店卡/席位/阶梯，改为深朱红×暖金 24h 横幅 + 年度/早鸟两张 4 行权益卡 + 开源与商店脚注。
- [x] 新建 `src/pages/tools/roi-calculator.astro`：8 项输入 + 3 预设，实时单笔净利、真实/账面保本 ROI、¥10,000 加投、退款 ±5/±10 敏感度、优先改善建议与会员承接卡。
- [x] 新建 `src/pages/store/index.astro`：拼多多风独立商店，¥29 商店 Pro 锁态、演示码解锁、金色已开通条与退出；6 商品卡全部由 `STORE_CONFIG` 驱动。
- [x] `src/pages/services.astro` 改为跳转 `/store/`；`roles/[role].astro`、`unlock.astro` 链接同步；`src/lib/site.ts` 描述更新。
- [x] playbook 文件名改为 `monday-ad-review.md` / `new-product-launch.md`，满足首页入口 URL。

### 下一步命令

```bash
npm run check
MSYS_NO_PATHCONV=1 ASTRO_BASE=/ecom-space npm run build
```

### Phase 1 验收结果（2026-12-14）

- [x] `npm run check`：0 errors / 0 warnings / 0 hints。
- [x] `MSYS_NO_PATHCONV=1 ASTRO_BASE=/ecom-space npm run build`：36 页构建成功。
- [x] `dist/` 敏感词扫描：六公理、平权、沉默公理、武器库、救命包、173/200、site-config.ts、feishu-curated.ts、redeemApiUrl、HMAC、CORS 均 0 命中。
- [x] 桌面 1440 / 移动 390 浏览器实测：首页问题入口 6 个、价值链 3 步、定价仅 2 卡；ROI 计算器默认净利 ¥8.96、退款改 45% 后 -¥10.54、敏感度 5 行、美妆预设佣金 20%；商店锁态 6 个购买按钮、演示码 `STORE-PRO-29` 解锁并刷新保持、退出恢复；`/services/` 自动跳 `/store/`；三页均 0 横向溢出。
- [x] 24h 倒计时：滚动进入 `#pricing` 后启动 23:59:59，刷新后继续；ProModal 锁价条同步显示。
- [x] 截图：`C:/Users/adnim/AppData/Roaming/orca/chat-scratch/191fbbd3328f08bc6c698ce78f9845ac/ecom-space-p1-{roi-calc,pricing,pdd-store}.png`。

### 下一步命令

```bash
git add -A && git commit -m "feat(p1): 问题入口、ROI 计算器、24h 早鸟定价与独立商店"
git push origin main
```

- [2026-12-20 Stage1] 新增 workers/alipay-store-api/migrations/0010_store_accounts_cart.sql（账号/会话/验证码/购物车/订单行/商品扩展/教程/订单归集列/默认设置）。下一步：本地 wrangler d1 migrations apply --local 校验 0001~0010，并开始写 src/accounts.ts。
- [2026-12-20 Stage1] 新增 src/store-v2-schema.ts（0010 结构就绪检测/降级）、src/order-items.ts（订单行读写/状态汇总/对外视图）。下一步：npm run typecheck。
- [2026-12-20 Stage1] 新增 src/accounts.ts（PBKDF2/会话/Cookie-Bearer/限流/验证码/归集/个人中心）、src/tutorials.ts（教程公开+后台 CRUD）、src/checkout-quote.ts（多商品统一报价）、src/cart.ts（服务端购物车）。下一步：改 types.ts/store-access.ts 并接入 index.ts 路由。
- [2026-12-20] 本地 wrangler d1 migrations apply --local 验证 0001~0010 全部通过（临时 persist 目录在仓库外）。下一步：修改 src/catalog-promo.ts 商品新字段/内容/教程装饰。
- [2026-12-20] src/catalog-promo.ts：StoreProductRow/toPublicProductView 追加 purchaseMode/memberOnly/deliveryLabel/tutorialSlug/spec/active/stockStatus/badges/content/tutorials；目录与后台列表装饰内容+教程；products upsert/SPU 新建写入 0010 新列与 store_product_content；运营设置支持 0010 键；typecheck 通过。下一步：改 src/store.ts 多商品订单与履约。
- [2026-12-20] src/store.ts：订单行写入（item_count/checkout_source）、登录会员续费顺延、多行逐行履约、管理端 lineNo 履约、退款/关闭行级 REVOKED+优惠券回退一次、查单返回 items[]/userIdBound、member-check 支持 items[] 报价；同步更新 account-lookup-terms-test 期望（lookup 新键/settings 扩展键）；typecheck 与 account-lookup-terms-test 23/23 通过。下一步：改 src/index.ts 路由/ASSETS/CORS/多商品下单。
- [2026-12-20] src/index.ts：多 Origin 清洗与 CORS 扩展、returnUrl 路径白名单、多商品下单与单商品登录/游客开关/member_only/items 记录、订单状态回填 D1 订单行、健康检查新字段、auth/account/cart/checkout-quote/tutorials 路由、非 /api 请求交 env.ASSETS；同步更新 self-test/catalog-promo-test/console-test 的 CORS 与 returnUrl 期望；既有 10 套测试全绿、typecheck 通过。下一步：改 console.ts/feishu-notify.ts/ai-api.ts、MCP 与发布脚本，再写 6 套新测试。
- [2026-12-20] console.ts 订单详情返回 items[]；feishu-notify.ts 已付款卡片支持多商品摘要（前 3 件+等 N 件）；ai-commerce/ai-api 增加商品内容快照与回滚；store-ops-mcp 商品 schema 支持新字段与 lineNo、README 更新；store-release-lib/mjs/test 支持多 Origin 白名单（quceku.app,shop.quceku.app）与 0010 迁移校验，103 项通过；typecheck 与 MCP 自检通过。下一步：写 6 套新测试。
- [2026-12-20] tests/store-migration-0010.test.mjs：10/10 通过（全量 0001–0010、新表/列/索引/默认设置、0001–0009 存量升级保留数据与默认值、非 ALTER 幂等、CHECK/UNIQUE/PK 约束）。下一步：写 tests/store-accounts.test.mjs。
- [2026-12-20] tests/store-accounts.test.mjs：18/18 通过（注册/会话/Cookie 属性、Bearer 模式、弱密码与邮箱校验、重复邮箱、注册与登录 IP 限流、5 次锁定 429+Retry-After、账号禁用、登出、改密保留当前会话、重置密码 devCode/冷却/吊销全部会话、邮箱验证码 5 次作废/一次性/冷却/require_email_verification、审计事件哈希）。下一步：写 tests/store-cart-checkout.test.mjs。
- [2026-12-20] 接棒检查：已执行 git status/diff stat，恢复无关 package-lock.json 变更。已修复多商品下单误传 body 导致 includeMembership 永远 400，并在价格跳变 409 中补 totalCents + quote。下一步：运行 workers/alipay-store-api 全量 typecheck/test，定位剩余失败并补齐测试。
- [2026-12-20] 新增 tests/store-cart-checkout.test.mjs：购物车增改删、登录态报价、价格跳变 409 返回最新 totalCents/quote，8 项通过。package.json test 纳入 migration/accounts/cart 新测。下一步：跑全量离线测试、发布脚本和 MCP 自检。
