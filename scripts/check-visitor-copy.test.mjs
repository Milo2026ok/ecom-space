#!/usr/bin/env node
import assert from 'node:assert/strict';
import { scanHtmlString } from './check-visitor-copy.mjs';

const cases = [
  {
    name: 'Blocks screenshot hero manifest sentence',
    shouldFail: true,
    expectedRule: 'screenshot-progress-count',
    html: `<html><body><p class="hero-manifest">3 项工具已上线 · 18 项框架参考（实盘原件开发中） · 5 个岗位工作台 · 免费单品保本 ROI 计算器</p></body></html>`,
  },
  {
    name: 'Blocks screenshot hero subtitle sentence',
    shouldFail: true,
    expectedRule: 'screenshot-hero-running',
    html: `<html><body><p>面向电商运营、主播场控、美工视觉、电商财务、客服售后五大岗位的工作台：已上线的工具可直接运行，开发中的条目如实标注。</p></body></html>`,
  },
  {
    name: 'Blocks internal version V2026.12 in visible text',
    shouldFail: true,
    expectedRule: 'internal-release-tag',
    html: `<html><body><span>E-COMMERCE OPERATOR WORKBENCH · V2026.12</span></body></html>`,
  },
  {
    name: 'Blocks forbidden copy in alt, aria-label, title, placeholder, and meta description',
    shouldFail: true,
    expectedRule: 'placeholder-copy',
    html: `<html><head><meta name="description" content="待后端支付接口配置上线后启用" /></head><body>
      <img src="/x.png" alt="收款码占位" />
      <button aria-label="开发中 · 早鸟锁定" title="体验通道">开通</button>
      <input placeholder="静态预览态" />
    </body></html>`,
  },
  {
    name: 'Blocks links to undelivered blueprint routes',
    shouldFail: true,
    expectedRule: 'undelivered-link',
    html: `<html><body><a href="/ecom-space/sheets/breakeven-roi-calculator/">表格</a></body></html>`,
  },
  {
    name: 'Passes clean visitor copy AND ignores non-display script/style/comments/internal data attrs',
    shouldFail: false,
    html: `<!doctype html>
      <html lang="zh-CN" data-promo-key="ecom_space_eb24_start" data-readiness="blueprint">
        <head>
          <title>电商策库 · ecom-space</title>
          <meta name="description" content="提供店铺全链路诊断与求职巡检工作流、本机记忆库与单品保本 ROI 计算器。" />
          <style>/* 开发中 占位 V2026.12 */ .is-blueprint { color: red; }</style>
        </head>
        <body>
          <!-- 内部备注：3 项工具已上线 · 18 项框架参考（实盘原件开发中） V2026.12 -->
          <main>
            <h1>把一线电商运营的测算表、复盘口径与 AI 工作流装进你的电脑</h1>
            <p>支持在测款上线前用单品保本 ROI 计算器核对退货率与真实净利，避免新品一上线就亏损。</p>
            <p>更新记录：2026.12.14 · ec-ops-diagnosis v1.8.0</p>
            <input type="search" placeholder="搜索张发财、求职巡检、保本 ROI..." aria-label="搜索实战资源" />
          </main>
          <script type="application/json">{"status":"blueprint","version":"V2026.12","note":"开发中占位"}</script>
          <script>const msg = "待后端接口上线后启用 体验通道";</script>
        </body>
      </html>`,
  },
];

let passed = 0;
for (const tc of cases) {
  const { violations } = scanHtmlString(tc.html, `${tc.name}.html`);
  if (tc.shouldFail) {
    assert.ok(violations.length > 0, `Expected failure for "${tc.name}", got 0 violations`);
    if (tc.expectedRule) {
      assert.ok(
        violations.some((v) => v.ruleId === tc.expectedRule),
        `Expected rule "${tc.expectedRule}" for "${tc.name}", got ${violations.map((v) => v.ruleId).join(', ')}`
      );
    }
    console.log(`PASS (blocked as expected): ${tc.name} -> [${violations.map((v) => v.ruleId).join(', ')}]`);
  } else {
    assert.equal(
      violations.length,
      0,
      `Expected 0 violations for "${tc.name}", got: ${JSON.stringify(violations)}`
    );
    console.log(`PASS (clean allowed): ${tc.name}`);
  }
  passed += 1;
}

console.log(`\n[check-visitor-copy.test] ${passed}/${cases.length} self-tests passed.`);
