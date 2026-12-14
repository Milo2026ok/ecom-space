# PROGRESS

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
