#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  UNDELIVERED_SLUGS,
  resolveUndeliveredSlugs,
  scanDistDirectory,
  scanHtmlString,
  scanJsString,
} from './check-visitor-copy.mjs';

const cases = [
  ...[
    ['unsupported-delivery', '<script>button.textContent="支付成功后即时发放商店会员激活码"</script>'],
    ['unsupported-delivery', '<button>卡密解锁工具与资料</button>'],
    ['unsupported-delivery', '<p>未识别到该<span>卡密</span></p>'],
    ['unsupported-delivery', '<p>完成支付后会自动跳转至本页展示专属卡密</p>'],
    ['scope-or-privacy', '<meta name="description" content="全留本机不传云端">'],
    ['scope-or-privacy', '<section aria-label="每项工具的 6 项交付标准"></section>'],
    ['scope-or-privacy', '<strong>全店支持下单延长质保</strong>'],
  ].map(([expectedRule, html]) => ({ name: `Rejects ${html}`, expectedRule, html, shouldFail: true })),
  {
    name: 'Allows scoped membership warranty and demo preview',
    shouldFail: false,
    html: '<p>商店 Pro 会员享下单延长质保。预览资料清单，联系微信核对领取方式。</p>',
  },
  // Original core cases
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

  // 8 Codex-reported regression bypasses
  {
    name: '[Regression 1] Blocks inline-split progress count: 3 项工具已<strong>上线</strong>',
    shouldFail: true,
    expectedRule: 'screenshot-progress-count',
    html: `<html><body><p>3 项工具已<strong>上线</strong></p></body></html>`,
  },
  {
    name: '[Regression 2] Blocks inline-split blueprint & dev copy: 18 项框架<span>参考</span>（实盘原件开<strong>发中</strong>）',
    shouldFail: true,
    expectedRule: 'screenshot-dev-original',
    html: `<html><body><p>18 项框架<span>参考</span>（实盘原件开<strong>发中</strong>）</p></body></html>`,
  },
  {
    name: '[Regression 3] Blocks inline-split & HTML-entity encoded release tag (V2026.<b>12</b>, V2026&period;12, V2026&#46;12)',
    shouldFail: true,
    expectedRule: 'internal-release-tag',
    html: `<html><body>
      <p>WORKBENCH · V2026.<b>12</b></p>
      <p>WORKBENCH · V2026&period;12</p>
      <p>WORKBENCH · V2026&#46;12</p>
    </body></html>`,
  },
  {
    name: '[Regression 4] Blocks forbidden copy in <input value="..."> and <noscript>',
    shouldFail: true,
    expectedRule: 'dev-progress-phrase',
    html: `<html><body>
      <input type="text" value="即将上线 · 后续 4 岗上线自动同步" />
      <noscript><p>未交付（仅配置保留）</p></noscript>
    </body></html>`,
  },
  {
    name: '[Regression 5] Blocks forbidden copy in data-search and #catalog-data JSON display fields',
    shouldFail: true,
    expectedRule: 'store-forbidden-claims',
    html: `<html><body>
      <article data-search="百亿补贴 全年延保 异常全额退">商品</article>
      <script id="catalog-data" type="application/json">[{"title":"测试工具","summary":"即将上线 · 实盘原件开发中","href":"/sheets/breakeven-roi-calculator/"}]</script>
    </body></html>`,
  },
  {
    name: '[Regression 6] Blocks leaked dev/mock/sandbox strings inside client <script> UI copy',
    shouldFail: true,
    expectedRule: 'backend-config-leak',
    html: `<html><body><script>
      const msg1 = "当前暂未启用在线自动收银，请稍后重试";
      const msg2 = "支付宝沙箱测试环境 · 演示模式 · 非真实扣款";
      const msg3 = "模拟核验模式 STORE-PRO-29 模拟凭证已生成";
    </script></body></html>`,
  },
  {
    name: '[Regression 7] Blocks leaked internal/dev UI phrases (保持中性状态 / 中性查询视图 / orderNo / queryToken / 配套服务专区 / Astro Content Collections)',
    shouldFail: true,
    expectedRule: 'api-field-leak',
    html: `<html><body>
      <span class="badge">Astro Content Collections</span>
      <p>直接访问本页时保持中性状态，默认展示中性查询视图。</p>
      <label>订单编号（orderNo）</label>
      <label>订单查询凭证（queryToken）</label>
      <p>如有问题请前往配套服务专区</p>
    </body></html>`,
  },
  {
    name: '[Regression 8] Blocks undelivered slug in non-anchor text & data-copy-text (dynamically resolved from src/content)',
    shouldFail: true,
    expectedRule: 'undelivered-slug',
    html: `<html><body>
      <button data-copy-text='relatedIds: ["sheets/breakeven-roi-calculator"]'>复制模板</button>
      <pre><code>relatedIds:\n  - "skills/new-sku-launch-scout"</code></pre>
    </body></html>`,
  },

  // 3 new Codex round-2 regression bypasses
  {
    name: '[Regression 9] Blocks V2026.12 and 异常全额退 inside inline <script>',
    shouldFail: true,
    expectedRule: 'internal-release-tag',
    html: `<html><body><script>
      document.title = "电商策库 · V2026.12";
      const promo = "支持异常全额退保障";
    </script></body></html>`,
  },
  {
    name: '[Regression 10] Blocks forbidden copy in #catalog-data typeKicker, scene, and platforms',
    shouldFail: true,
    expectedRule: 'store-forbidden-claims',
    html: `<html><body>
      <script id="catalog-data" type="application/json">[{
        "key": "skills/ec-ops-diagnosis",
        "typeKicker": "OPEN SKILL · V2026.12",
        "scene": "即将上线场景",
        "platforms": ["抖店/千川", "百亿补贴频道"],
        "title": "电商运营诊断 Skill"
      }]</script>
    </body></html>`,
  },
  {
    name: '[Regression 11a] Blocks EOF inline-split version tag when </body></html> omitted: <body><span>V2026.<b>12</b></span>',
    shouldFail: true,
    expectedRule: 'internal-release-tag',
    html: `<body><span>V2026.<b>12</b></span>`,
  },
  {
    name: '[Regression 11b] Blocks EOF inline progress count when </body></html> omitted: <body><span>3 项工具已上线</span>',
    shouldFail: true,
    expectedRule: 'screenshot-progress-count',
    html: `<body><span>3 项工具已上线</span>`,
  },

  // Clean positive test with legitimate comments & technical code exemptions
  {
    name: 'Passes clean visitor copy AND ignores comments, CSS, hidden inputs, and pure technical JS identifiers',
    shouldFail: false,
    html: `<!doctype html>
      <html lang="zh-CN" data-promo-key="ecom_space_eb24_start" data-readiness="blueprint">
        <head>
          <title>电商策库 · ecom-space</title>
          <meta name="description" content="提供店铺全链路诊断与求职巡检工作流、本机记忆库与单品保本 ROI 计算器。" />
          <style>/* 开发中 占位 V2026.12 百亿补贴 */ .is-blueprint { color: red; }</style>
        </head>
        <body>
          <!-- 内部备注：3 项工具已上线 · 18 项框架参考（实盘原件开发中） V2026.12 -->
          <main>
            <h1>把一线电商运营的测算工具、复盘口径与 AI 工作流装进你的电脑</h1>
            <p>支持在测款前用单品保本 ROI 计算器核对退货率与真实净利，避免新品亏损。</p>
            <p>更新记录：2026.12.14 · ec-ops-diagnosis v1.8.0</p>
            <input type="hidden" value="blueprint_internal_v2026.12" />
            <input type="search" placeholder="搜索张发财、求职巡检、退货、复盘..." aria-label="搜索实战资源" />
          </main>
          <script id="catalog-data" type="application/json">[{"key":"skills/ec-ops-diagnosis","title":"电商运营诊断 Skill","summary":"五段全链路诊断","status":"blueprint"}]</script>
          <script>
            // 注释豁免：暂未启用在线自动收银 沙箱测试环境 保持中性状态 STORE-PRO-29
            /* 块注释豁免：百亿补贴 全年延保 异常全额退 即将上线 */
            const params = new URLSearchParams(window.location.search);
            const orderNo = params.get('orderNo');
            const queryToken = params.get('queryToken');
            const okMsg = "在线收银通道维护中，请添加客服微信 zhangfacai_ecom 并备注口令人工核验开通";
          </script>
        </body>
      </html>`,
  },
];

// Verify dynamic slug resolution actually loads non-live slugs from src/content/
const dynamicSlugs = resolveUndeliveredSlugs();
assert.ok(dynamicSlugs.length >= 12, `Expected >= 12 dynamic undelivered slugs, got ${dynamicSlugs.length}`);
assert.ok(UNDELIVERED_SLUGS.includes('breakeven-roi-calculator'));
assert.ok(UNDELIVERED_SLUGS.includes('new-sku-launch-scout'));
assert.ok(!UNDELIVERED_SLUGS.includes('ec-ops-diagnosis'));
console.log(`PASS (dynamic slugs): resolved ${dynamicSlugs.length} non-live slugs from src/content/`);

// Verify JS bundle scanning catches Chinese UI string with orderNo / queryToken, V2026.12, and store claims
const jsLeak = scanJsString(
  `const err = "请输入该订单对应的查询凭证（queryToken），暂未启用在线自动收银，享受全年延保"; const v = "V2026.12"; const claim = "异常全额退";`,
  'bundle.js'
);
assert.ok(jsLeak.violations.some((v) => v.ruleId === 'api-field-leak'));
assert.ok(jsLeak.violations.some((v) => v.ruleId === 'backend-config-leak'));
assert.ok(jsLeak.violations.some((v) => v.ruleId === 'store-forbidden-claims'));
assert.ok(jsLeak.violations.some((v) => v.ruleId === 'internal-release-tag'));
console.log('PASS (JS bundle scanner): blocked api-field-leak + backend-config-leak + store-forbidden-claims + internal-release-tag');

// Verify scanDistDirectory scans plain local <script src="/site.js"> AND /_astro/app.js (not just _astro/)
const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'ecom-copy-gate-test-'));
try {
  fs.mkdirSync(path.join(tmpDist, '_astro'), { recursive: true });
  fs.writeFileSync(
    path.join(tmpDist, 'index.html'),
    '<!doctype html><html><body><p>正常首页内容</p><script src="/site.js"></script><script src="/_astro/app.js"></script></body></html>',
    'utf8'
  );
  fs.writeFileSync(
    path.join(tmpDist, 'site.js'),
    'const badge = "V2026.12"; const refund = "支持异常全额退";',
    'utf8'
  );
  fs.writeFileSync(
    path.join(tmpDist, '_astro', 'app.js'),
    'const label = "WORKBENCH V2026.12";',
    'utf8'
  );
  const distRes = scanDistDirectory(tmpDist);
  assert.ok(
    distRes.violations.some((v) => v.file === 'site.js' && v.ruleId === 'internal-release-tag'),
    'Expected site.js V2026.12 to be blocked'
  );
  assert.ok(
    distRes.violations.some((v) => v.file === 'site.js' && v.ruleId === 'store-forbidden-claims'),
    'Expected site.js 异常全额退 to be blocked'
  );
  assert.ok(
    distRes.violations.some((v) => v.file === '_astro/app.js' && v.ruleId === 'internal-release-tag'),
    'Expected _astro/app.js V2026.12 to be blocked'
  );
  console.log('PASS (dist scanner): blocked V2026.12 & 异常全额退 in plain /site.js and /_astro/app.js');
} finally {
  fs.rmSync(tmpDist, { recursive: true, force: true });
}

// Verify #catalog-data typeKicker, scene, and platforms are ALL independently caught
const catalogFieldCheck = scanHtmlString(
  `<html><body><script id="catalog-data" type="application/json">[{"typeKicker":"V2026.12","scene":"即将上线","platforms":["百亿补贴"]}]</script></body></html>`,
  'catalog-fields.html'
);
assert.ok(catalogFieldCheck.violations.some((v) => v.source === 'json:catalog-data.typeKicker' && v.ruleId === 'internal-release-tag'));
assert.ok(catalogFieldCheck.violations.some((v) => v.source === 'json:catalog-data.scene' && v.ruleId === 'dev-progress-phrase'));
assert.ok(catalogFieldCheck.violations.some((v) => v.source === 'json:catalog-data.platforms' && v.ruleId === 'store-forbidden-claims'));
console.log('PASS (#catalog-data fields): blocked violations in typeKicker, scene, and platforms');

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

console.log(`\n[check-visitor-copy.test] ${passed + 4}/${cases.length + 4} self-tests passed.`);
