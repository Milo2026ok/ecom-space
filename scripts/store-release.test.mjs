#!/usr/bin/env node
/**
 * 商店发布配置校验离线自测（无网络、无云资源、不读取任何密钥）
 * 运行：node scripts/store-release.test.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STORE_API_BASE_ENV,
  STORE_ONLINE_ENABLED_ENV,
  MAIN_PAYMENT_API_BASE_ENV,
  buildRollbackPlan,
  validateStoreReleaseConfig,
  verifyBuiltSite,
  verifyStoreBackendContract,
} from './store-release-lib.mjs';

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const VALID_BASE = 'https://store-api.example.com';

check('默认空环境：配置通过，在线收款关闭，API 未配置', () => {
  const result = validateStoreReleaseConfig({}, {});
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.config.onlineEnabled, false);
  assert.equal(result.config.apiBase, '');
});

check('合法 https 商店地址：通过', () => {
  const result = validateStoreReleaseConfig(
    {
      [STORE_API_BASE_ENV]: VALID_BASE,
      [STORE_ONLINE_ENABLED_ENV]: 'false',
    },
    {}
  );
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.config.apiBase, VALID_BASE);
  assert.equal(result.config.onlineEnabled, false);
});

check('合法 https 带路径前缀地址：通过', () => {
  const result = validateStoreReleaseConfig(
    { [STORE_API_BASE_ENV]: 'https://api.example.com/store-gateway' },
    {}
  );
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.config.apiBase, 'https://api.example.com/store-gateway');
});

const invalidBases = [
  ['http 协议被拒绝', 'http://store-api.example.com'],
  ['末尾斜杠被拒绝', 'https://store-api.example.com/'],
  ['内嵌凭据被拒绝', 'https://user:pass@store-api.example.com'],
  ['查询参数被拒绝', 'https://store-api.example.com?x=1'],
  ['锚点被拒绝', 'https://store-api.example.com#x'],
  ['localhost 被拒绝', 'https://localhost:8787'],
  ['127.0.0.1 被拒绝', 'https://127.0.0.1:8787'],
  ['内网 192.168 被拒绝', 'https://192.168.1.10'],
  ['内网 10.x 被拒绝', 'https://10.0.0.8'],
  ['首尾空白被拒绝', ' https://store-api.example.com'],
  ['中间空白被拒绝', 'https://store-api.example.com /x'],
  ['非法 URL 被拒绝', 'not-a-url'],
  ['主站 quceku.app 被拒绝', 'https://quceku.app'],
  ['主站 www 被拒绝', 'https://www.quceku.app'],
  ['GitHub Pages 主站被拒绝', 'https://milo2026ok.github.io'],
  ['带 /api/store 后缀被拒绝', 'https://store-api.example.com/api/store'],
  ['带 /api/admin 后缀被拒绝', 'https://store-api.example.com/api/admin'],
  ['大写主机名未规范化被拒绝', 'https://STORE-API.example.com'],
  ['多余默认端口未规范化被拒绝', 'https://store-api.example.com:443'],
];

for (const [name, value] of invalidBases) {
  check(name, () => {
    const result = validateStoreReleaseConfig({ [STORE_API_BASE_ENV]: value }, {});
    assert.equal(result.ok, false, `Expected invalid: ${value}`);
    assert.ok(result.errors.length > 0);
  });
}

check('SITE_URL 指定的站点源也被禁止作为商店 API', () => {
  const result = validateStoreReleaseConfig(
    { [STORE_API_BASE_ENV]: 'https://preview.example.org' },
    { siteUrl: 'https://preview.example.org' }
  );
  assert.equal(result.ok, false);
});

check('在线收款默认关闭：未设置开关时为 false', () => {
  const result = validateStoreReleaseConfig(
    { [STORE_API_BASE_ENV]: VALID_BASE },
    {}
  );
  assert.equal(result.ok, true);
  assert.equal(result.config.onlineEnabled, false);
});

check('在线收款只有显式 true 才开启', () => {
  for (const value of ['true', 'TRUE', ' true ']) {
    const result = validateStoreReleaseConfig(
      {
        [STORE_API_BASE_ENV]: VALID_BASE,
        [STORE_ONLINE_ENABLED_ENV]: value,
      },
      {}
    );
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.equal(result.config.onlineEnabled, true, `value=${value}`);
  }
  for (const value of ['', 'false', 'FALSE', ' false ']) {
    const result = validateStoreReleaseConfig(
      {
        [STORE_API_BASE_ENV]: VALID_BASE,
        [STORE_ONLINE_ENABLED_ENV]: value,
      },
      {}
    );
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.equal(result.config.onlineEnabled, false, `value=${value}`);
  }
});

check('非法在线收款开关值被拒绝且不会默认为开启', () => {
  for (const value of ['yes', '1', 'on', 'enabled', 'tru']) {
    const result = validateStoreReleaseConfig(
      {
        [STORE_API_BASE_ENV]: VALID_BASE,
        [STORE_ONLINE_ENABLED_ENV]: value,
      },
      {}
    );
    assert.equal(result.ok, false, `value=${value}`);
    assert.equal(result.config.onlineEnabled, false, `value=${value}`);
  }
});

check('开启在线收款但缺少商店 API 地址：失败', () => {
  const result = validateStoreReleaseConfig(
    { [STORE_ONLINE_ENABLED_ENV]: 'true' },
    {}
  );
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes(STORE_API_BASE_ENV)));
});

check('开启在线收款但 API 地址非法：失败', () => {
  const result = validateStoreReleaseConfig(
    {
      [STORE_API_BASE_ENV]: 'http://localhost:8787',
      [STORE_ONLINE_ENABLED_ENV]: 'true',
    },
    {}
  );
  assert.equal(result.ok, false);
});

check('主站收款地址保持一致，相同地址仅告警不报错', () => {
  const result = validateStoreReleaseConfig(
    {
      [STORE_API_BASE_ENV]: VALID_BASE,
      [MAIN_PAYMENT_API_BASE_ENV]: VALID_BASE,
    },
    {}
  );
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.ok(result.warnings.some((w) => w.includes(MAIN_PAYMENT_API_BASE_ENV)));
});

function withTempDist(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-release-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(dir, ...rel.split('/'));
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, 'utf8');
    }
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

check('产物校验：干净的默认构建（在线关闭）通过', () => {
  withTempDist(
    {
      'index.html': '<html><body>main</body></html>',
      'store/index.html': '<html><body>store manual</body></html>',
    },
    (distDir) => {
      const result = verifyBuiltSite({
        distDir,
        config: { apiBase: '', onlineEnabled: false },
      });
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.equal(result.stats.storeHtmlFiles, 1);
    }
  );
});

check('产物校验：缺少 store/index.html 失败', () => {
  withTempDist({ 'index.html': '<html></html>' }, (distDir) => {
    const result = verifyBuiltSite({
      distDir,
      config: { apiBase: '', onlineEnabled: false },
    });
    assert.equal(result.ok, false);
  });
});

check('产物校验：商店 API 地址出现在主站页面即失败（防串主站）', () => {
  withTempDist(
    {
      'index.html': `<html><script>const x="${VALID_BASE}";</script></html>`,
      'store/index.html': `<html>${VALID_BASE}</html>`,
    },
    (distDir) => {
      const result = verifyBuiltSite({
        distDir,
        config: { apiBase: VALID_BASE, onlineEnabled: false },
      });
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((e) => e.includes('index.html')));
      assert.equal(result.stats.storeApiBaseLeakedToMain, true);
    }
  );
});

check('产物校验：商店 API 地址出现在主站引用的 JS 即失败（防串主站）', () => {
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
      '_astro/main.js': `export const base = "${VALID_BASE}";`,
      'store/index.html': `<html>${VALID_BASE}</html>`,
    },
    (distDir) => {
      const result = verifyBuiltSite({
        distDir,
        config: { apiBase: VALID_BASE, onlineEnabled: false },
      });
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((e) => e.includes('_astro/main.js')));
      assert.equal(result.stats.mainAssetsChecked, 1);
    }
  );
});

check('产物校验：仅商店页面引用商店 API 地址不告警不报错', () => {
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
      '_astro/main.js': 'export const x = 1;',
      'store/index.html': `<html><script>const base="${VALID_BASE}";</script></html>`,
    },
    (distDir) => {
      const result = verifyBuiltSite({
        distDir,
        config: { apiBase: VALID_BASE, onlineEnabled: false },
      });
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.equal(result.warnings.length, 0, JSON.stringify(result.warnings));
      assert.equal(result.stats.storeApiBaseInStorePage, true);
    }
  );
});

check('产物校验：在线开启但商店页面未引用 API 地址失败', () => {
  withTempDist(
    {
      'index.html': '<html></html>',
      'store/index.html': '<html>store</html>',
    },
    (distDir) => {
      const result = verifyBuiltSite({
        distDir,
        config: { apiBase: VALID_BASE, onlineEnabled: true },
      });
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((e) => e.includes(STORE_API_BASE_ENV)));
    }
  );
});

check('产物校验：在线开启且商店页面引用 API 地址与启用标记通过', () => {
  withTempDist(
    {
      'index.html': '<html></html>',
      'store/index.html': `<html><body data-store-online-enabled="true" data-api="${VALID_BASE}">store</body></html>`,
    },
    (distDir) => {
      const result = verifyBuiltSite({
        distDir,
        config: { apiBase: VALID_BASE, onlineEnabled: true },
      });
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.equal(result.warnings.length, 0, JSON.stringify(result.warnings));
    }
  );
});

check('产物校验：在线关闭时商店产物出现启用标记失败', () => {
  withTempDist(
    {
      'index.html': '<html></html>',
      'store/index.html': `<html><body data-store-online-enabled="true" data-api="${VALID_BASE}">store</body></html>`,
    },
    (distDir) => {
      const result = verifyBuiltSite({
        distDir,
        config: { apiBase: VALID_BASE, onlineEnabled: false },
      });
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((e) => e.includes('data-store-online-enabled')));
    }
  );
});

check('产物校验：商店启用标记出现在主站页面失败（防串主站）', () => {
  withTempDist(
    {
      'index.html': '<html><div data-store-online-enabled="true"></div></html>',
      'store/index.html': '<html>store</html>',
    },
    (distDir) => {
      const result = verifyBuiltSite({
        distDir,
        config: { apiBase: '', onlineEnabled: false },
      });
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((e) => e.includes('index.html')));
    }
  );
});

check('产物校验：主站脚本间接 import 的共享 chunk 含商店 API 地址失败', () => {
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
      '_astro/main.js': 'import{a}from"./shared.js";',
      '_astro/shared.js': `const u="${VALID_BASE}";`,
      'store/index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
    },
    (distDir) => {
      const result = verifyBuiltSite({
        distDir,
        config: { apiBase: VALID_BASE, onlineEnabled: false },
      });
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((e) => e.includes('_astro/shared.js')));
      assert.equal(result.stats.storeApiBaseLeakedToMain, true);
    }
  );
});

check('产物校验：商店脚本间接 import 的 chunk 含 API 地址时在线开启通过', () => {
  withTempDist(
    {
      'index.html': '<html></html>',
      'store/index.html': '<html><script type="module" src="/_astro/store.js"></script></html>',
      '_astro/store.js': 'import{a}from"./shared.js";',
      '_astro/shared.js': `const u="${VALID_BASE}";`,
    },
    (distDir) => {
      const result = verifyBuiltSite({
        distDir,
        config: { apiBase: VALID_BASE, onlineEnabled: true },
      });
      assert.equal(result.stats.storeApiBaseInStorePage, true);
      assert.equal(result.ok, true, JSON.stringify(result.errors));
    }
  );
});

check('产物校验：主站脚本导入的不含商店地址的共享 chunk 通过', () => {
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
      '_astro/main.js': 'import{a}from"./shared.js";',
      '_astro/shared.js': 'export const a=1;',
      'store/index.html': `<html>${VALID_BASE}</html>`,
    },
    (distDir) => {
      const result = verifyBuiltSite({
        distDir,
        config: { apiBase: VALID_BASE, onlineEnabled: false },
      });
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.equal(result.stats.mainAssetsChecked, 2);
    }
  );
});

check('产物校验：人工模式配置了商店 API 地址但商店产物未引用时失败', () => {
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
      '_astro/main.js': 'export const x = 1;',
      'store/index.html': '<html><script type="module" src="/_astro/store.js"></script></html>',
      '_astro/store.js': 'export const y = 2;',
    },
    (distDir) => {
      const result = verifyBuiltSite({
        distDir,
        config: { apiBase: VALID_BASE, onlineEnabled: false },
      });
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((e) => e.includes(STORE_API_BASE_ENV)));
      assert.equal(result.stats.storeApiBaseInStorePage, false);
    }
  );
});

check('产物校验：在线开启时商店脚本编译出的 true 开关常量算启用标记（不再误报缺失）', () => {
  withTempDist(
    {
      'index.html': '<html></html>',
      'store/index.html': '<html><script type="module" src="/_astro/store.js"></script></html>',
      '_astro/store.js': 'import{a}from"./shared.js";',
      '_astro/shared.js': `const u="${VALID_BASE}",v="true".trim().toLowerCase()==="true";`,
    },
    (distDir) => {
      const result = verifyBuiltSite({
        distDir,
        config: { apiBase: VALID_BASE, onlineEnabled: true },
      });
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.equal(result.warnings.length, 0, JSON.stringify(result.warnings));
    }
  );
});

check('产物校验：在线关闭时商店脚本出现编译后的 true 开关常量失败', () => {
  withTempDist(
    {
      'index.html': '<html></html>',
      'store/index.html': `<html>${VALID_BASE}<script type="module" src="/_astro/store.js"></script></html>`,
      '_astro/store.js': 'const v="true".trim().toLowerCase()==="true";',
    },
    (distDir) => {
      const result = verifyBuiltSite({
        distDir,
        config: { apiBase: VALID_BASE, onlineEnabled: false },
      });
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((e) => e.includes('data-store-online-enabled')));
    }
  );
});

check('产物校验：主站间接 import 的脚本含编译后的 true 开关常量失败（防串主站）', () => {
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
      '_astro/main.js': 'import{a}from"./shared.js";',
      '_astro/shared.js': 'export const v="true".trim().toLowerCase()==="true";',
      'store/index.html': '<html></html>',
    },
    (distDir) => {
      const result = verifyBuiltSite({
        distDir,
        config: { apiBase: '', onlineEnabled: true },
      });
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((e) => e.includes('_astro/shared.js')));
    }
  );
});

check('产物校验：多层间接 import 的共享 chunk 含商店 API 地址仍失败', () => {
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/a.js"></script></html>',
      '_astro/a.js': 'import{b}from"./b.js";',
      '_astro/b.js': 'import{c}from"./c.js";',
      '_astro/c.js': `export const base="${VALID_BASE}";`,
      'store/index.html': '<html></html>',
    },
    (distDir) => {
      const result = verifyBuiltSite({
        distDir,
        config: { apiBase: VALID_BASE, onlineEnabled: false },
      });
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((e) => e.includes('_astro/c.js')));
      assert.equal(result.stats.mainAssetsChecked, 3);
    }
  );
});

check('配置校验：在线开启不要求配置主站 PUBLIC_PAYMENT_API_BASE', () => {
  const result = validateStoreReleaseConfig({
    PUBLIC_STORE_API_BASE: VALID_BASE,
    PUBLIC_STORE_ONLINE_ENABLED: 'true',
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.config.onlineEnabled, true);
  assert.equal(result.config.hasMainPaymentBase, false);
});

function withTempRepo(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-release-repo-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(dir, ...rel.split('/'));
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, 'utf8');
    }
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const SAFE_RETURN_VARS = {
  PUBLIC_SITE_URL: 'https://quceku.app',
  ALLOWED_ORIGINS: 'https://quceku.app',
  ALLOWED_RETURN_ORIGINS: 'https://quceku.app',
};
const makeSafeWranglerToml = (overrides = {}) => {
  const merged = { ...SAFE_RETURN_VARS, ...overrides };
  const lines = [
    '[vars]',
    'ENVIRONMENT = "production"',
    'PAYMENT_MODE = "production"',
    'PUBLIC_STORE_ONLINE_ENABLED = "false"',
    'STORE_ONLINE_CONFIRMED_SKUS = ""',
  ];
  for (const [key, value] of Object.entries(merged)) {
    if (value === null) continue;
    lines.push(`${key} = "${value}"`);
  }
  return `${lines.join('\n')}\n`;
};
const SAFE_WRANGLER_TOML = makeSafeWranglerToml();
const CORE_SQL = 'CREATE TABLE IF NOT EXISTS store_orders (order_id TEXT PRIMARY KEY);';
const TRADE_UNIQUE_SQL =
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_store_orders_manual_trade_no ON store_orders(trade_no) WHERE kind = 'manual' AND trade_no IS NOT NULL AND trade_no <> '';";

check('后端契约：仓库内迁移 0001+0002、仅人工安全默认与生产回跳配置通过', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const result = verifyStoreBackendContract({ repoRoot });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(result.stats.migrations, [
    '0001_store_core.sql',
    '0002_manual_trade_no_unique.sql',
  ]);
  assert.equal(result.stats.hasTradeNoUniqueIndex, true);
  assert.equal(result.stats.safeDefaults, true);
  assert.equal(result.stats.returnConfigOk, true);
  assert.deepEqual(result.stats.returnConfig, {
    publicSiteUrl: 'https://quceku.app',
    allowedOrigins: 'https://quceku.app',
    allowedReturnOrigins: 'https://quceku.app',
  });
  assert.equal(result.stats.secretKeysInVars.length, 0);
});

check('后端契约：缺少 0002 人工流水唯一迁移失败', () => {
  withTempRepo(
    {
      'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
      'workers/alipay-store-api/wrangler.toml': SAFE_WRANGLER_TOML,
    },
    (repoRoot) => {
      const result = verifyStoreBackendContract({ repoRoot });
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((e) => e.includes('0002_manual_trade_no_unique.sql')));
    }
  );
});

check('后端契约：0002 未限制 manual 部分唯一索引失败', () => {
  withTempRepo(
    {
      'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
      'workers/alipay-store-api/migrations/0002_manual_trade_no_unique.sql':
        "CREATE UNIQUE INDEX idx_trade ON store_orders(trade_no);",
      'workers/alipay-store-api/wrangler.toml': SAFE_WRANGLER_TOML,
    },
    (repoRoot) => {
      const result = verifyStoreBackendContract({ repoRoot });
      assert.equal(result.ok, false);
      assert.equal(result.stats.hasTradeNoUniqueIndex, false);
    }
  );
});

check('后端契约：0002 人工流水部分唯一索引通过', () => {
  withTempRepo(
    {
      'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
      'workers/alipay-store-api/migrations/0002_manual_trade_no_unique.sql': TRADE_UNIQUE_SQL,
      'workers/alipay-store-api/wrangler.toml': SAFE_WRANGLER_TOML,
    },
    (repoRoot) => {
      const result = verifyStoreBackendContract({ repoRoot });
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.equal(result.stats.hasTradeNoUniqueIndex, true);
    }
  );
});

check('后端契约：生产默认被改成 demo 或放开在线/白名单失败', () => {
  withTempRepo(
    {
      'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
      'workers/alipay-store-api/migrations/0002_manual_trade_no_unique.sql': TRADE_UNIQUE_SQL,
      'workers/alipay-store-api/wrangler.toml': `[vars]
ENVIRONMENT = "development"
PAYMENT_MODE = "demo"
PUBLIC_STORE_ONLINE_ENABLED = "true"
STORE_ONLINE_CONFIRMED_SKUS = "*"
PUBLIC_SITE_URL = "https://quceku.app"
ALLOWED_ORIGINS = "https://quceku.app"
ALLOWED_RETURN_ORIGINS = "https://quceku.app"
`,
    },
    (repoRoot) => {
      const result = verifyStoreBackendContract({ repoRoot });
      assert.equal(result.ok, false);
      assert.equal(result.stats.safeDefaults, false);
      assert.equal(result.stats.returnConfigOk, true);
      assert.equal(result.errors.length, 4);
    }
  );
});

check('后端契约：缺少生产回跳配置或配置被注释失败', () => {
  withTempRepo(
    {
      'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
      'workers/alipay-store-api/migrations/0002_manual_trade_no_unique.sql': TRADE_UNIQUE_SQL,
      'workers/alipay-store-api/wrangler.toml': `[vars]
ENVIRONMENT = "production"
PAYMENT_MODE = "production"
PUBLIC_STORE_ONLINE_ENABLED = "false"
STORE_ONLINE_CONFIRMED_SKUS = ""
# PUBLIC_SITE_URL = "https://quceku.app"
# ALLOWED_ORIGINS = "https://quceku.app"
# ALLOWED_RETURN_ORIGINS = "https://quceku.app"
`,
    },
    (repoRoot) => {
      const result = verifyStoreBackendContract({ repoRoot });
      assert.equal(result.ok, false);
      assert.equal(result.stats.returnConfigOk, false);
      for (const key of Object.keys(SAFE_RETURN_VARS)) {
        assert.ok(
          result.errors.some((e) => e.includes(key) && e.includes('缺少生产回跳配置')),
          `应报告缺少 ${key}：${JSON.stringify(result.errors)}`
        );
      }
    }
  );
});

check('后端契约：错误生产回跳配置、额外来源、通配符或非 https 源失败', () => {
  const badCases = [
    ['PUBLIC_SITE_URL', 'https://example.github.io/ecom-space'],
    ['PUBLIC_SITE_URL', 'https://quceku.app/'],
    ['ALLOWED_ORIGINS', 'https://quceku.app,http://localhost:4321'],
    ['ALLOWED_ORIGINS', 'https://quceku.app,https://evil.example.com'],
    ['ALLOWED_ORIGINS', '*'],
    ['ALLOWED_RETURN_ORIGINS', '*'],
    ['ALLOWED_RETURN_ORIGINS', 'https://quceku.app,https://evil.example.com'],
    ['ALLOWED_RETURN_ORIGINS', 'https://quceku.app/pay/result/'],
    ['ALLOWED_RETURN_ORIGINS', 'http://quceku.app'],
  ];
  for (const [key, value] of badCases) {
    withTempRepo(
      {
        'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
        'workers/alipay-store-api/migrations/0002_manual_trade_no_unique.sql': TRADE_UNIQUE_SQL,
        'workers/alipay-store-api/wrangler.toml': makeSafeWranglerToml({ [key]: value }),
      },
      (repoRoot) => {
        const result = verifyStoreBackendContract({ repoRoot });
        assert.equal(result.ok, false, `${key}=${value} 应失败`);
        assert.equal(result.stats.returnConfigOk, false, `${key}=${value}`);
        assert.ok(
          result.errors.some((e) => e.includes(key) && e.includes('必须为')),
          `应报告 ${key} 配置错误：${JSON.stringify(result.errors)}`
        );
      }
    );
  }
});

check('后端契约：wrangler.toml [vars] 写入管理员令牌或支付宝密钥失败', () => {
  withTempRepo(
    {
      'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
      'workers/alipay-store-api/migrations/0002_manual_trade_no_unique.sql': TRADE_UNIQUE_SQL,
      'workers/alipay-store-api/wrangler.toml': `${SAFE_WRANGLER_TOML}ADMIN_TOKEN = "not-a-real-token-placeholder"
ALIPAY_APP_ID = "2021000000000000"
`,
    },
    (repoRoot) => {
      const result = verifyStoreBackendContract({ repoRoot });
      assert.equal(result.ok, false);
      assert.deepEqual(result.stats.secretKeysInVars.sort(), ['ADMIN_TOKEN', 'ALIPAY_APP_ID']);
    }
  );
});

check('回滚计划：生成开关关闭与指定提交重发命令，默认不执行', () => {
  const goodSha = '451f2b4a3fff35ca7a7314b73e8abc80f7cc99eb';
  const plan = buildRollbackPlan({
    repo: 'Milo2026ok/ecom-space',
    targetRef: goodSha,
  });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  const flat = plan.steps.map((step) => step.args.join(' ')).join('\n');
  assert.ok(flat.includes(`variable set ${STORE_ONLINE_ENABLED_ENV} --body false`));
  assert.ok(flat.includes('workflow run deploy-pages.yml --ref main'));
  assert.ok(flat.includes(`rollback_ref=${goodSha}`));
  assert.ok(!flat.includes(MAIN_PAYMENT_API_BASE_ENV));
});

check('回滚计划：缺少目标、短 SHA 或非法仓库时报错', () => {
  const goodSha = '451f2b4a3fff35ca7a7314b73e8abc80f7cc99eb';
  assert.equal(buildRollbackPlan({ repo: '', targetRef: goodSha }).ok, false);
  assert.equal(buildRollbackPlan({ repo: 'a/b', targetRef: '' }).ok, false);
  assert.equal(buildRollbackPlan({ repo: 'a/b', targetRef: '451f2b4' }).ok, false);
  assert.equal(buildRollbackPlan({ repo: 'a/b', targetRef: '../bad' }).ok, false);
});

check('CLI check：空配置退出码 0，非法配置退出码 1', () => {
  const scriptPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'store-release.mjs');
  const okRun = spawnSync(process.execPath, [scriptPath, 'check'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      [STORE_API_BASE_ENV]: '',
      [STORE_ONLINE_ENABLED_ENV]: '',
    },
  });
  assert.equal(okRun.status, 0, okRun.stderr || okRun.stdout);

  const badRun = spawnSync(process.execPath, [scriptPath, 'check'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      [STORE_API_BASE_ENV]: 'https://quceku.app',
      [STORE_ONLINE_ENABLED_ENV]: 'true',
    },
  });
  assert.equal(badRun.status, 1, badRun.stdout);
});

console.log(`\n[store-release.test] ${passed} self-tests passed.`);
