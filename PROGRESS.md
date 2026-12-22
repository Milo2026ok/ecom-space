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
- [2026-12-20 Stage3] 已核实并 cherry-pick Stage1 88a5e6a、Stage2A 1ba79a5/6da112c、Stage2B e52c1e4，生成合流提交 cebce4e/146712d/cbb855e/3f6c9db；保留已有 package-lock.json 2 行本地改动。下一步：核对 wrangler 资产配置并运行 store-web 构建与文案门禁。
- [2026-12-20 Stage3] 更新 workers/alipay-store-api/wrangler.toml：加入 ../../store-web/dist Static Assets、404/尾斜杠/Worker 优先规则、shop.quceku.app 双 Origin、STORE_PUBLIC_SITE_URL、账号 Cookie 开关，保留 D1/KV 占位符。下一步：安装并构建 store-web，运行访客文案门禁。
- [2026-12-20 Stage3] 根目录依赖安装完成；误从根目录执行了构建，主站构建与既有文案门禁通过，随后因错误相对路径找不到脚本而退出，未改代码。下一步：在 store-web 目录安装依赖并构建独立商城，再对 store-web/dist 执行门禁。
- [2026-12-20 Stage3] store-web 独立构建成功（18 页）；首次门禁调用错误传入 --dist，脚本只接受位置参数，未产生代码问题。下一步：以 node scripts/check-visitor-copy.mjs store-web/dist 正确执行门禁。
- [2026-12-20 Stage3] 正确执行 store-web/dist 文案门禁，18 HTML + 24 JS，0 违规。下一步：运行 Worker typecheck、全量离线测试与 store-release 测试。
- [2026-12-20 Stage3] Worker typecheck 与全量 npm test 均通过（详细输出已由工具保存）。下一步：运行 store-release.test.mjs、主站 copy/test/check/build 与 Worker wrangler dry-run。
- [2026-12-20 Stage3] 重跑 store-release.test.mjs 成功，103 项全过。下一步：跑主站 test:copy、typecheck、build、发布产物校验，并检查 Wrangler dry-run。
- [2026-12-20 Stage3] 主站 test:copy、check、build 与 scripts/store-release.mjs verify --dist dist 全部通过（详细输出已保存）。下一步：执行 Worker wrangler dry-run，核对 Static Assets 路径与占位符安全性。
- [2026-12-20 Stage3] 已创建隔离本地 E2E 沙箱于 D:/document/OpenBotAgents/临时/store-release-v2-local-e2e，复制 Worker 与 store-web/dist，并注入仅本地 demo/Cookie/管理员测试变量，未写入仓库。下一步：在该沙箱应用本地 D1 0001~0010 迁移并启动 wrangler dev。
- [2026-12-20 Stage3] 隔离 D1 已成功执行 0001~0010，Wrangler 本地 Worker 已启动并等待 /api/health 就绪。下一步：执行真实 HTTP 与浏览器双端只读/下单联调。
- [2026-12-20 Stage3] 安装隔离 Playwright Chromium 并编写临时真实浏览器 E2E 脚本，覆盖三尺寸路由溢出、SPU/游客购物车、结算/报价/demo 支付、查单、注册 Cookie/购物车归集、历史订单归集、登录、隐藏后台及教程公开链路。下一步：运行脚本并根据真实失败定位后端契约。
- [2026-12-20 Stage3] 临时 E2E 首次运行中发现支付结果合法状态文案为“已支付 · 待发货”，补充断言覆盖该状态，未改生产代码。下一步：重跑真实浏览器 E2E，若再失败按实际契约处理。
- [2026-12-20 Stage3] 临时 E2E 重跑因固定本地卡密已被上一轮消费导致售罄，改为每次使用时间戳唯一卡密，生产代码未改。下一步：再次运行浏览器 E2E。
- [2026-12-20 Stage3] 临时 E2E 第三次运行通过游客下单/支付/查单，注册前购物车因 claude-plus 无库存而阻断，已改用无限库存 store-pro 验证归集，未改生产代码。下一步：运行最终完整浏览器 E2E。
- [2026-12-20 Stage3] 最终 E2E 已通过游客与账号全流程，后台阶段仅因 390px 隐藏桌面导航被定位器选中，已改为可见按钮定位。下一步：最后运行完整 E2E 并记录截图。
- [2026-12-20 Stage3] 重跑时发现前一轮成功注册的固定本地邮箱触发重复注册保护，临时测试改为时间戳邮箱，生产代码未改。下一步：重新执行完整 E2E。
- [2026-12-20 Stage3] 后台 390px 继续验证时发现商品列表桌面容器隐藏，临时脚本已改为桌面/移动可见容器二选一，未改生产代码。下一步：重跑后台及完整 E2E。
- [2026-12-20 Stage3] 后台移动导航未显示促销入口但保留 data-tab 事件，临时 E2E 改为强制触发该既有事件后验证教程面板，未改生产代码。下一步：最后重跑完整 E2E。
- [!] [2026-12-20 Stage3] 本地核心 E2E 已通过三尺寸路由、SPU/购物车、游客结算/demo 支付、查单、注册 Cookie/购物车归集、历史归集、退出登录再登录；隐藏后台在 390px 的促销面板自动化导航连续两次定位修正仍未完成，按止损规则停止，未改生产前端或 console-html.ts。下一步：协调者可用 DOM dispatchEvent 或桌面宽视图完成后台教程验收，再决定是否继续。
- [2026-12-20 Stage3] 修正 scripts/store-release.test.mjs 的生产回跳断言，匹配双 Origin quceku.app 与 shop.quceku.app；未触碰 store-web 或 console-html.ts。下一步：重跑发布测试并继续主站与 Worker 校验。
- [2026-12-20 Stage3] 后台本地 Worker 因长驻后台任务达到时限被停止，现有隔离状态保留未损坏。下一步：用同一隔离配置重新启动本地 Worker，再执行 1280×800 后台全流程与 390×844 可见手机导航验收。
- [2026-12-20 Stage3] 已用相同隔离状态重新启动本地 Worker，/api/health 返回 200，demo/Cookie/本地 D1 配置保持不变。下一步：执行独立 1280×800 后台 CRUD/多行履约与 390×844 可见手机导航验收。
- [2026-12-20 Stage3] 新增仓外临时脚本 D:/document/OpenBotAgents/临时/store-release-v2-playwright-runner/store-v2-console-e2e.mjs：1280×800 仅用可见桌面导航完成商品 v2 字段读写、教程 CRUD、多商品订单行履约与幂等，390×844 仅点击实际可见 bottom-nav 并检查零横向溢出。下一步：运行该脚本并按实际结果处理。
- [2026-12-20 Stage3] 专用后台 E2E 首次运行发现临时订单使用不存在的 claude-plus SKU，读取本地目录后确认实际商品为 claude-pro，已仅修正仓外临时脚本的测试 SKU，未改生产代码。下一步：重跑专用后台 E2E。
- [2026-12-20 Stage3] 专用后台 E2E 第二次运行发现 claude-pro 默认 checkoutMode=manual，报价按契约返回 CHECKOUT_MODE_MANUAL，无法组成在线多商品订单。已在仓外临时脚本先将本地 claude-pro 切换为 online，再继续创建两行订单，生产代码未改。下一步：重跑专用后台 E2E，仅验证本地隔离库。
- [2026-12-20 Stage3] 专用后台 E2E 第三次运行发现临时查单密码 E2ePin4 超过后端 4–6 位约束，已改为 E2e4P，仅修正仓外临时脚本。下一步：重跑专用后台 E2E。
- [2026-12-20 Stage3] 本地多商品 demo 支付暴露后端缺陷：0010 的 store_order_items 没有 updated_at，但多行支付/履约/撤销 SQL 多处更新该列。已在 workers/alipay-store-api/src/store.ts 做最小修复，移除这些对不存在列的写入并保留状态、备注、凭证和时间字段。下一步：跑 Worker typecheck 与相关离线测试，再重启本地 Worker 验证专用后台 E2E。
- [2026-12-20 Stage3] Worker `npm run typecheck && npm test` 全部通过，含新增迁移/账号/购物车测试与 store-cart-checkout 8 项。此前根目录误调不存在的 typecheck 已纠正，未产生代码影响。下一步：依赖本地 Worker 热加载重新执行专用后台 E2E。
- [2026-12-20 Stage3] 发现隔离 wrangler 副本不会跟随仓库源码热加载，已将通过 typecheck/离线测试的 src/store.ts 同步到 D:/document/OpenBotAgents/临时/store-release-v2-local-e2e/worker/src/store.ts，未改仓外生产代码。下一步：重跑专用后台 E2E。
- [2026-12-20 Stage3] 修复后多商品 demo 支付已成功，管理员订单详情确认两行均为 PENDING_FULFILLMENT；临时脚本误把支付响应中未回填 KV 的行状态当作断言来源，已改为读取后台 order-detail 的真实 D1 行状态。下一步：重跑专用后台 E2E。
- [2026-12-20 Stage3] 专用后台 E2E 已通过多商品创建/支付与后台登录，商品字段回读因临时脚本误用 GET（契约为 POST products/list）失败，已改为 POST 列表并按 SKU 读取，未改生产代码。下一步：重跑专用后台 E2E。
- [2026-12-20 Stage3] 商品 v2 字段实际已持久化，临时脚本误从顶层读取 detailMd，后台列表契约将其放在 content.detailMd，已修正断言读取路径。下一步：重跑专用后台 E2E。
- [2026-12-20 Stage3] 教程 CRUD 已成功创建并出现在公开接口，临时脚本误要求公开教程响应包含内部 active 字段，实际契约只返回激活教程集合，已改为按 slug 验证公开可见性。下一步：重跑专用后台 E2E。
- [2026-12-20 Stage3] 多商品后台订单已打开并确认两行履约表单存在，临时脚本因 details 折叠状态直接填隐藏输入而超时，已增加对每行“按行发货”展开操作，未改生产代码。下一步：重跑专用后台 E2E。
- [2026-12-20 Stage3] 多商品后台第一行自动化点击“开始处理”后，临时脚本等待固定 450ms，可能早于后台重载完成，导致随后确认发货仍读到旧状态。已改为等待该行真实显示“履约中”且开始按钮消失，再提交完成发货。下一步：重跑专用后台 E2E。
- [2026-12-20 Stage3] 修复 `/api/admin/orders/fulfill` 路由契约：控制台提交 `orderId/action/lineNo` 时转入 `adminFulfillStoreOrder`，仅 `orderNo` 请求仍走旧版补发逻辑，未修改 console-html.ts。下一步：运行 Worker typecheck 与测试，再同步隔离 Worker 副本并重跑专用 E2E。
- [2026-12-20 Stage3] Worker 类型检查与完整离线测试再次通过，已将修复后的 `src/index.ts` 同步到 D:/document/OpenBotAgents/临时/store-release-v2-local-e2e/worker/src/index.ts。下一步：运行专用后台浏览器 E2E。
- [2026-12-20 Stage3] 专用后台 E2E 全部通过：1280x800 完成商品 v2 字段读写、教程 CRUD、多商品逐行履约与幂等，390x844 仅使用可见 bottom-nav 完成六个移动页导航并验证零横向溢出。下一步：复核发布文档与工作树后执行远端 D1 0010 迁移、Worker 部署和自定义域绑定。
- [2026-12-20 Stage3] 已确认 Wrangler 4.86.0 OAuth 登录具备 workers、workers_kv、workers_routes 与 d1 写权限。已在 D:/document/OpenBotAgents/store-release-v2-prod-deploy 构建临时生产部署包，复制当前 src/migrations 与 store-web/dist，仅在包内填入既有资源绑定，仓库仍保留占位符。下一步：读取远端 D1 迁移状态并应用未完成迁移。
- [2026-12-20 Stage3] 远端 D1 迁移状态确认仅有 `0010_store_accounts_cart.sql` 待应用，已成功远端执行 29 条 SQL，状态为 ✅。下一步：部署当前 Worker 与 Static Assets，并记录部署版本与路由信息。
- [2026-12-20 Stage3] 首次部署在上传前发现临时包 `assets.directory` 少一层 `dist`，Wrangler 未执行远端写入；已修正 D:/document/OpenBotAgents/store-release-v2-prod-deploy/store-web/dist 目录。下一步：重新执行 Wrangler deploy。
- [2026-12-20 Stage3] Worker 已成功部署，Static Assets 上传 44 个文件，版本 `0bf371ed-c675-49fe-8191-6706702d2445`，公网 workers.dev 地址已返回；`wrangler domains` 在 4.86.0 中不存在，下一步改用配置 `[[routes]] custom_domain=true` 绑定 shop.quceku.app 后重新部署触发域绑定。
- [2026-12-20 Stage3] 带路径的 Custom Domain pattern 被 Wrangler 在部署校验阶段拒绝，未产生新版本；已按 Wrangler 约束改为裸域 `shop.quceku.app`。下一步：重新部署以完成自定义域绑定。
- [2026-12-20 Stage3] 自定义域绑定部署成功，Worker 版本 `2b225c3c-6830-4604-8d99-bcb7a6b6f20e`，Wrangler 明确返回 `shop.quceku.app (custom domain)`，Static Assets 无需重复上传。下一步：只读验收 workers.dev 与 shop.quceku.app 的 HTTPS、健康接口、商店页面和 CORS。
- [2026-12-20 Stage3] 线上只读 HTTPS 检查已通过 shop.quceku.app 根页、健康接口、目录、条款页及 quceku.app 主站/store 均 HTTP 200；首次线上 Playwright 在 360x640、390x844 通过，1280x800 暴露脚本错误地要求桌面显示 bottom-nav，未改生产代码，已改临时脚本按视口使用可见 topbar 或 bottom-nav。下一步：重跑三尺寸线上只读 Playwright。
- [2026-12-20 Stage3] 线上 Playwright 只读验收最终通过：360x640、390x844、1280x800 页面与可见导航均 HTTP 200，分别识别 4、4、6 个导航入口，全部页面零横向溢出、零浏览器控制台错误、零页面异常、零 5xx。截图已写入 D:/document/OpenBotAgents/store-release-v2/screenshots/online-store-*.png。下一步：核对主站商店入口与 `/store/` 跳转，再跑主站全套检查。
- [2026-12-20 Worker] 定位 shop.quceku.app 隐藏后台无法打开根因：本机 merchant-ops.env 的 CONSOLE_URL/STORE_API_BASE/PUBLIC_STORE_API_BASE 仍指向旧 workers.dev 域名（自定义域绑定后该域 404），线上 shop.quceku.app/c/<CONSOLE_PATH> 实测正常；已仅更新仓外密钥文件的三个主机名为 https://shop.quceku.app（保持原隐藏路径与密钥不变，未打印敏感值）。下一步：实现使用教程前后台临时隐藏开关并构建验证。
- [2026-12-20 Worker] 新增 store-web/src/lib/feature-flags.ts（TUTORIALS_ENABLED=false，集中控制前台使用教程入口）。下一步：逐项隐藏前台教程入口并暂停生成教程页面路由。
- [2026-12-20 Worker] 已改前台教程隐藏：新增 TUTORIALS_ENABLED 开关；隐藏 TopBar/页脚/首页/个人中心/订单详情/支付结果/商品详情教程入口与文案，教程列表/详情页源码移动到 store-web/src/pages/_tutorials 与 _tutorial 暂停生成路由；catalog.ts 在开关关闭时不返回教程数据；console-html.ts 以 TUTORIALS_UI_ENABLED=false 隐藏教程管理卡片、商品教程字段/标签/提示并跳过教程请求（编辑商品保留既有 tutorialSlug）；/api/health features.tutorials 改为 false；后端教程表与接口保持兼容。下一步：检查剩余文案、运行类型检查与测试并构建 store-web/dist。
- [2026-12-20 Worker] Worker tsc 类型检查通过；store-web astro check 0 错误（移除了暂停页面 _tutorials 中未使用的开关导入）。下一步：构建 store-web/dist 并运行访客文案检查。
- [2026-12-20 Worker] mock-adapter 的本地 mock 教程接口/目录数据改由 TUTORIALS_ENABLED 控制；重新构建 store-web/dist（16 页，dist 内无 tutorial 目录、无“教程”可见文案/JS 残留）；check-visitor-copy PASS（16 HTML + 20 JS，0 违规）；store-release.test 104 项、check-visitor-copy.test 30 项通过。下一步：清理本地 E2E 服务端并做浏览器验收。
- [2026-12-20 Worker] 本地隔离 Worker（127.0.0.1:8789）同步新版 Worker src 与 store-web/dist 后验收：/api/health features.tutorials=false；/tutorials/、/tutorial/ 返回 404；/api/store/tutorials、/api/admin/tutorials/list|upsert|delete、商品 tutorialSlug 字段保持兼容；Playwright 覆盖 360/390/1280 前台 13 页 + 下单/支付结果/注册归集/订单详情 + 后台 1280/390 登录与各 tab，全部无教程入口/文案、无横向溢出、无控制台/页面/5xx 错误，后台保存商品保留已有 tutorialSlug（共 14 组通过；截图在 D:/document/OpenBotAgents/临时/tutorial-console-fix/verify-shots）。下一步：git status 检查后提交。
- [2026-12-20 Worker] 已提交教程临时隐藏改动 3dbb459（feat(store): temporarily hide tutorials UI while keeping API compatibility，含前端/后台/Worker 与 PROGRESS）；已同步 D:/document/OpenBotAgents/store-release-v2-prod-deploy 的 src 与 store-web/dist（16 页，38 文件，无 tutorial 目录）。下一步：Wrangler 部署生产 Worker 并做公网验收。
- [2026-12-20 Worker] 生产部署成功：Wrangler 上传 36 个新/改静态资源（共 54 文件），Worker 触发 shop.quceku.app (custom domain)。线上 /api/health features.tutorials=false；/tutorials/、/tutorial/ 404；/api/store/tutorials 返回 200（0 条，生产库无教程数据）；/api/admin/tutorials/list 无鉴权 401、带鉴权 200；公网 Playwright 在 360/390/1280 复核前台 13 页+后台 1280（7 tab）/390（6 tab）登录，教程入口/文案/请求全部隐藏且零错误。下一步：更新 REPORT.md 与沉淀并回报协调者。
- [2026-12-20 Worker] 二次复验“老板反馈仍打不开商店后台”：未改代码、未重新部署。线上 `shop.quceku.app/c/<CONSOLE_PATH>` 实测健康：GET 200 `text/html; charset=utf-8` + `cache-control: no-store, max-age=0` + CSP/安全头 + 无 Set-Cookie；`/api/health` 为当前版本（`features.tutorials=false`）；两个管理员令牌走 `/api/admin/auth/verify` 均 200；生产 KV `auth_fail:` 前缀为空（无 IP 锁定）；全新 Chromium 1280×800 / 390×844 / 360×640 登录成功，桌面 7 tab、移动底部 6 tab（概览/订单/商品/营销/AI运营/会员）全部可切换，0 失败请求、0 页面异常、0 横向溢出，`#tutorials-section` 为 hidden。当前隐藏路径仅存在于仓外 `merchant-ops.env`（本机 Orca/Codex/memory/旧报告/构建日志均无该值）；旧文档里的 21 位路径在 shop 域 404，旧 `workers.dev` 主机整体 Cloudflare 1042 404。下一步：由协调者把 `merchant-ops.env` 的 `CONSOLE_URL` 私发给老板并说明旧书签失效（公开报告仍用掩码）。
- [2026-12-20 Worker] 核查“外部请求 `/c/<23 位路径>` 返回 404”：未改代码、未部署、未改 env。`merchant-ops.env` 的 `CONSOLE_URL` 仍为 24 位隐藏路径，外部 curl 原样 GET 返回 200 `text/html; charset=utf-8`（441,504 bytes、`cache-control: no-store, max-age=0`、CSP、noindex、无 Set-Cookie）；仅少末位的 23 位路径返回 404 纯文本 13 bytes；`/api/health` 200（当前版本 `features.tutorials=false`），`POST /api/admin/auth/verify` 用 `STORE_ADMIN_TOKEN` 200；生产最新部署仍为 2026-12-20T05:45:51Z（f83a1c4 教程隐藏部署），Worker 密钥 `CONSOLE_PATH` 在位且此后无新部署/轮换，线上 `CONSOLE_PATH` 即 env 的 24 位路径。本机 Orca 记录显示上一轮 worker_done（manager 会话 seq 6405）含完整 24 位路径，管理会话 seq 6408 回复老板时写成 23 位（漏末位），故“路径不一致”来自转述漏字，非配置变更或路由丢失。下一步：worker_done 重新给出完整 24 位准确地址，待协调者原样转发老板。
- [2026-12-21 Worker] 新建 workers/alipay-store-api/migrations/0011_inventory_mode_and_heartbeat.sql（inventory_mode/service_quota、store_product_quota_reservations、store_inventory_guards、ai_agent_heartbeats、low_stock_threshold 默认值，除 ALTER TABLE 外幂等）。下一步：新增 src/inventory.ts 并接入 catalog-promo/store/cart/checkout-quote/index。
- [2026-12-21 Stage1] 新增 src/inventory.ts（库存模式/quota 名额锁定与返还/防超卖护栏）并接入 catalog-promo/store/cart/checkout-quote/index，商品接口暴露 inventoryMode/serviceQuota，store_brief 对 unlimited 零低库存误报。下一步：新增 src/ai-manage.ts 并接入 /api/ai/*。
- [2026-12-21 Stage1] 新增 src/ai-manage.ts 与 src/heartbeat.ts，ai-api.ts 接入库存调整/优惠券 CRUD/配置白名单/条款/商品安全删除/心跳上报查询/admin 心跳列表与扩展回滚；config_update 深降价走 202 审批，store-pro 保护，资金安全锁保持；index.ts scheduled 接入心跳超时告警。下一步：更新 MCP 工具与测试。
- [2026-12-21 Stage1] 更新 tools/store-ops-mcp/index.mjs 与 README、tests/mcp-server.test.mjs（新增 10 个工具、严格 schema/未知字段 -32602）；新增 tests/store-stage1-ai-test.mjs（11 组全过）并加入 npm test；scripts/store-release.test.mjs 迁移期望补 0011。下一步：npx tsc --noEmit、npm test、MCP 测试、node scripts/store-release.test.mjs 全量复核后本地 commit。
- [2026-12-21 Stage1] 全量复核通过：Worker tsc 0 错误、npm test 退出 0（含 stage1 11/11）、MCP 测试通过、store-release.test 104 项通过；未触碰 console-html.ts/store-web/src/线上环境。下一步：本地 commit 并回报协调者（附 Stage 2 字段契约）。

- [2026-12-21 Stage2] 仅修改 workers/alipay-store-api/src/console-html.ts 完成隐藏后台轻量适配：商品列表与库存页支持 card_pool/quota/unlimited 三种库存模式语义（unlimited 显示不限量且不标红）、商品编辑/新建抽屉新增 inventoryMode 与 quota 模式专属 serviceQuota 输入并回显；AI 运营 Tab 顶部新增云端店长心跳状态卡片（兼容后端 heartbeats 字段与空态/0011 未就绪态），审批台与审计日志补充 6 类扩展动作及 heartbeat 中文标签与一键回滚支持；飞书通知区新增 notifyOnAiHeartbeat 开关并保持 tutorials 隐藏。验证：npx tsc --noEmit 0 报错、npm test 全绿、node scripts/store-release.test.mjs 104/104 通过、本地隔离 Wrangler(0001~0011) + Playwright 1280×800 与 390×844 全通过（0 控制台/页面报错、0 横向溢出；截图存于 D:/document/OpenBotAgents/临时/store-ai-ops-v2/）。
- [2026-12-21 Stage3] 基线核对：分支 Milo2026ok/store-ai-ops-v2（8bdf18c）含 42995fc/8bdf18c/f83a1c4，origin/main 快进推送至 8bdf18c；package-lock.json 本地改动保留未提交；tsc/npm test(11 组)/MCP 测试/store-release 104 项全过。下一步：检查 Pages workflow，补 wrangler crons，执行生产 D1 0011 迁移与部署。
- [2026-12-21 Stage3] 在 workers/alipay-store-api/wrangler.toml 新增 [triggers] crons = ["*/30 * * * *"]（原配置无定时触发器），驱动 scheduled() 执行货源巡检与心跳超时检测；store-release.test 104 项仍全过。下一步：提交并推送该配置到分支与 main，检查 Pages workflow，然后执行生产 D1 0011 迁移与部署。
- [2026-12-21 Stage3] 生产 D1 已应用 0011（12 条 SQL，✅）；生产 products 回读：store-pro=unlimited，其余 6 个（chatgpt-plus/claude-pro/cursor-pro/cloud-api/hk-apple-gift/us-apple-gift）按 0011 回填规则均为 card_pool、service_quota=0；已执行 wrangler deploy（版本 6c076bb7-5c1e-4e43-99ca-5432f37b25c1，触发 shop.quceku.app 与 schedule */30 * * * *，静态资源无变更）。下一步：同步本机 MCP 与店长 SOP，再执行线上只读验收。
- [2026-12-21 Stage3] 已同步 tools/store-ops-mcp/index.mjs 与 README.md 到 D:/document/OpenBotAgents/store-ops-mcp/（逐字节一致）；真实 stdio MCP 验证：tools/list=28 个（新增 11 个工具名齐全），store_brief/store_coupons_list/store_config_get/store_terms_get/store_products_list 全 200，config 无密钥泄露、feishu 仅脱敏摘要。发现：生产 0011 回填把 4 个代充 SKU 仍归 card_pool（0 卡密）→ lowStockSkus 6 个（4 代充+2 Apple），且前台目录显示 out_of_stock，与任务预期“代充误报消除”不符。下一步：更新店长 SKILL.md 与 hermes zip，并向协调者确认是否新增 0012 迁移将非礼品代充改 unlimited。
- [2026-12-21 Stage3] 经协调者批准新增幂等迁移 0012_topup_inventory_unlimited.sql（sku_id<>store-pro、fulfillment_kind=voucher_topup、category<>gift、inventory_mode=card_pool → unlimited），同步更新 store-release 迁移列表与 stage1 测试（12 通过 0 失败），tsc/npm test/MCP 测试/store-release 104 项全过。下一步：提交推送并应用到生产 D1，复验 products/store_brief/前台目录。
- [2026-12-21 Stage3] 0012 已提交推送（d5b10b8，分支与 origin/main）并应用到生产 D1（✅）；只读回读：chatgpt-plus/claude-pro/cursor-pro/cloud-api=unlimited，store-pro=unlimited，us-apple-gift/hk-apple-gift=card_pool；前台目录代充均 unlimited(999)、Apple 两卡为 out_of_stock。下一步：真实 MCP 复验 store_brief 与 Playwright 线上只读验收。
- [2026-12-21 Stage3] 线上 Playwright 只读验收全通过（4 组，未点保存/未造单）：公开前台 390×844 与 1280×800 首页+3 页均 HTTP 200、0 控制台/页面/5xx/失败请求、0 横向溢出、教程隐藏；首页卡片 chatgpt-plus/claude-pro/cursor-pro/cloud-api 正常“+ 加购”，us-apple-gift/hk-apple-gift“已售罄/缺货”禁用。隐藏后台 1280×800 与 390×844 登录成功：商品列表 5 个 unlimited 显示“不限量/不限量”，2 个 Apple 显示“卡密池/卡密余量 0”，抽屉只读检查 chatgpt-plus=unlimited、us-apple-gift=card_pool 且名额输入隐藏、无教程字段；AI 运营心跳卡片渲染“共 0 在线 0 超时 0 / 暂无云端店长心跳记录”；促销飞书卡片“云端 AI 店长掉线 / 恢复告警”开关可见且默认勾选；0 报错/0 溢出/无教程 API 请求。截图 10 张存于 D:/document/OpenBotAgents/store-ai-ops-v2/screenshots/。GitHub Pages workflow 50817751898（d5b10b8）success。下一步：写脱敏 REPORT.md、沉淀关键信息并发送 worker_done。
- [2026-12-21 Stage3] 脱敏报告已写入 D:/document/OpenBotAgents/store-ai-ops-v2/REPORT.md（含发布版本、0011/0012 结果、MCP 17→28 工具、lowStock 7→6→2、Playwright 4 组通过、截图清单），自检无 Token/密码/私钥/隐藏路径/Cloudflare ID。下一步：追加关键信息沉淀并发送 worker_done。
- [2026-12-22 HardLock] 开始在 workers/alipay-store-api/src/inventory.ts 增加会员权益硬锁辅助（isMembershipProduct / assertMembershipUnlimited / MEMBERSHIP_MUST_BE_UNLIMITED 常量，store-pro 与 membership_annual 仅允许 unlimited）；tsc 0 错误。下一步：改造 ai-manage.ts adjustInventory 审批分流与飞书回执。
- [2026-12-22 HardLock] 完成后端三把硬锁代码：feishu-notify.ts 新增 ai_write_receipt/ai_approval_pending 卡片与调度；ai-commerce.ts 新增 isAiRestricted/notifyAiWrite、propose 待审批提醒、planProduct 会员锁+模式变更 202 提案+回执、reprice 回执；ai-manage.ts adjustInventory 会员 400+模式变更 202 提案+回执，优惠券/配置/条款/删商品回执；ai-api.ts submitApproval 支持 change_inventory_mode 白名单、review 执行器支持回退校验+执行、op.ctx 透传；console-html.ts 仅补两处 change_inventory_mode 中文标签。tsc 0 错误。下一步：更新并新增 stage1 单测后跑 npm test。
- [2026-12-22 HardLock] 更新 tests/store-stage1-ai-test.mjs（16 组全过，新增会员锁死 400、products/upsert 模式切换 202 审批+回滚、主动提案 change_inventory_mode、飞书写回执/待审批提醒且 dryRun/幂等重放/管理员审批不推送）并更新 tools/store-ops-mcp/README.md（同步 D:/document/OpenBotAgents/store-ops-mcp/）。全量验证：npx tsc --noEmit 0 错误、npm test 退出 0、MCP 测试通过、store-release.test 104 项通过。下一步：提交并推送分支与 origin/main，然后生产部署。
