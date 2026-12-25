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
  UNLOCK_API_BASE_ENV,
  buildRollbackPlan,
  validateStoreReleaseConfig,
  verifyBuiltSite,
  verifyStoreBackendContract,
  validateProductionOriginList,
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

const SHARED_BASE = 'https://api.quceku-worker.example.com';
const MAIN_ONLY_BASE = 'https://main-api.example.com';

check('配置校验：PUBLIC_UNLOCK_API_BASE 留空时保持静态回退且不报错', () => {
  const result = validateStoreReleaseConfig({}, {});
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.config.unlockBase, '');
  assert.equal(result.config.hasUnlockBase, false);
  assert.equal(result.config.sharedWorkerDomain, false);
});

check('配置校验：合法 PUBLIC_UNLOCK_API_BASE 通过并输出规范化地址', () => {
  const result = validateStoreReleaseConfig({ [UNLOCK_API_BASE_ENV]: SHARED_BASE }, {});
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.config.unlockBase, SHARED_BASE);
  assert.equal(result.config.hasUnlockBase, true);
});

const invalidUnlockBases = [
  ['http 协议被拒绝', 'http://api.example.com'],
  ['末尾斜杠被拒绝', 'https://api.example.com/'],
  ['localhost 被拒绝', 'https://localhost:8787'],
  ['127.0.0.1 被拒绝', 'https://127.0.0.1:8787'],
  ['内网 192.168 被拒绝', 'https://192.168.1.10'],
  ['主站 quceku.app 被拒绝', 'https://quceku.app'],
  ['GitHub Pages 主站被拒绝', 'https://milo2026ok.github.io'],
  ['带 /api/redeem 后缀被拒绝', 'https://api.example.com/api/redeem'],
  ['带 /api/orders 后缀被拒绝', 'https://api.example.com/api/orders'],
  ['查询参数被拒绝', 'https://api.example.com?x=1'],
  ['锚点被拒绝', 'https://api.example.com#x'],
  ['首尾空白被拒绝', ' https://api.example.com'],
  ['中间空白被拒绝', 'https://api.example.com /x'],
  ['非法 URL 被拒绝', 'not-a-url'],
  ['大写主机名未规范化被拒绝', 'https://API.example.com'],
  ['多余默认端口未规范化被拒绝', 'https://api.example.com:443'],
];

for (const [name, value] of invalidUnlockBases) {
  check(`配置校验：非法 PUBLIC_UNLOCK_API_BASE ${name}`, () => {
    const result = validateStoreReleaseConfig({ [UNLOCK_API_BASE_ENV]: value }, {});
    assert.equal(result.ok, false, `Expected invalid: ${value}`);
    assert.ok(
      result.errors.some((e) => e.includes(UNLOCK_API_BASE_ENV)),
      JSON.stringify(result.errors)
    );
  });
}

check('配置校验：三地址同域共享 Worker 判定与告警', () => {
  const result = validateStoreReleaseConfig(
    {
      [STORE_API_BASE_ENV]: SHARED_BASE,
      [STORE_ONLINE_ENABLED_ENV]: 'true',
      [MAIN_PAYMENT_API_BASE_ENV]: SHARED_BASE,
      [UNLOCK_API_BASE_ENV]: SHARED_BASE,
    },
    {}
  );
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.config.sharedWorkerDomain, true);
  assert.equal(result.config.mainBase, SHARED_BASE);
  assert.equal(result.config.unlockBase, SHARED_BASE);
  assert.ok(result.warnings.some((w) => w.includes(MAIN_PAYMENT_API_BASE_ENV)));
  assert.ok(result.warnings.some((w) => w.includes(UNLOCK_API_BASE_ENV)));
});

check('配置校验：仅 PUBLIC_UNLOCK_API_BASE 与商店同址也判定为同域共享', () => {
  const result = validateStoreReleaseConfig(
    {
      [STORE_API_BASE_ENV]: SHARED_BASE,
      [STORE_ONLINE_ENABLED_ENV]: 'true',
      [UNLOCK_API_BASE_ENV]: SHARED_BASE,
    },
    {}
  );
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.config.sharedWorkerDomain, true);
  assert.equal(result.config.hasMainPaymentBase, false);
});

check('配置校验：主站收款/兑换地址与商店不同域时不是同域共享', () => {
  const result = validateStoreReleaseConfig(
    {
      [STORE_API_BASE_ENV]: SHARED_BASE,
      [STORE_ONLINE_ENABLED_ENV]: 'true',
      [MAIN_PAYMENT_API_BASE_ENV]: MAIN_ONLY_BASE,
      [UNLOCK_API_BASE_ENV]: MAIN_ONLY_BASE,
    },
    {}
  );
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.config.sharedWorkerDomain, false);
  assert.equal(result.config.mainBase, MAIN_ONLY_BASE);
  assert.equal(result.config.unlockBase, MAIN_ONLY_BASE);
});

const sharedReleaseConfig = () => {
  const result = validateStoreReleaseConfig(
    {
      [STORE_API_BASE_ENV]: SHARED_BASE,
      [STORE_ONLINE_ENABLED_ENV]: 'true',
      [MAIN_PAYMENT_API_BASE_ENV]: SHARED_BASE,
      [UNLOCK_API_BASE_ENV]: SHARED_BASE,
    },
    {}
  );
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  return result.config;
};

const SHARED_STORE_HTML = `<html><body data-store-online-enabled="true" data-api="${SHARED_BASE}"><script type="module" src="/_astro/store.js"></script></body></html>`;
const SHARED_STORE_JS = `const s="${SHARED_BASE}";fetch(s+"/api/store/manual");const v="true".trim().toLowerCase()==="true";`;

check('产物校验：同域共享 Worker 在线开启且主站仅引用共享地址与主站路径时通过（消除误报）', () => {
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
      '_astro/main.js': `const p="${SHARED_BASE}";fetch(p+"/api/orders/create");const a="https://cli.quceku.app";fetch(a+"/v1/auth/login");`,
      'store/index.html': SHARED_STORE_HTML,
      '_astro/store.js': SHARED_STORE_JS,
    },
    (distDir) => {
      const result = verifyBuiltSite({ distDir, config: sharedReleaseConfig() });
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.equal(result.stats.sharedWorkerDomain, true);
      assert.equal(result.stats.storeApiBaseLeakedToMain, false);
      assert.equal(result.stats.mainReferencesOrdersApi, true);
      assert.equal(result.stats.mainReferencesAuthEntry, true);
      assert.deepEqual(result.stats.storeSpecificMarkersInMain, []);
      assert.equal(result.stats.storeApiBaseInStorePage, true);
      assert.equal(result.warnings.length, 0, JSON.stringify(result.warnings));
    }
  );
});

check('产物校验：同域共享 Worker 下主站 JS 出现 PUBLIC_STORE_API_BASE 失败', () => {
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
      '_astro/main.js': `const env="PUBLIC_STORE_API_BASE";const p="${SHARED_BASE}";fetch(p+"/api/orders/create");fetch("https://cli.quceku.app/v1/auth/login");`,
      'store/index.html': SHARED_STORE_HTML,
      '_astro/store.js': SHARED_STORE_JS,
    },
    (distDir) => {
      const result = verifyBuiltSite({ distDir, config: sharedReleaseConfig() });
      assert.equal(result.ok, false);
      assert.ok(
        result.errors.some((e) => e.includes('_astro/main.js') && e.includes('PUBLIC_STORE_API_BASE')),
        JSON.stringify(result.errors)
      );
      assert.ok(result.stats.storeSpecificMarkersInMain.includes('_astro/main.js:PUBLIC_STORE_API_BASE'));
    }
  );
});

check('产物校验：同域共享 Worker 下主站 JS 出现 PUBLIC_STORE_ONLINE_ENABLED 失败', () => {
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
      '_astro/main.js': `const env="PUBLIC_STORE_ONLINE_ENABLED";const p="${SHARED_BASE}";fetch(p+"/api/orders/create");fetch("https://cli.quceku.app/v1/auth/login");`,
      'store/index.html': SHARED_STORE_HTML,
      '_astro/store.js': SHARED_STORE_JS,
    },
    (distDir) => {
      const result = verifyBuiltSite({ distDir, config: sharedReleaseConfig() });
      assert.equal(result.ok, false);
      assert.ok(
        result.errors.some(
          (e) => e.includes('_astro/main.js') && e.includes('PUBLIC_STORE_ONLINE_ENABLED')
        ),
        JSON.stringify(result.errors)
      );
    }
  );
});

check('产物校验：同域共享 Worker 下主站间接 import 的 chunk 出现 /api/store/ 失败', () => {
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
      '_astro/main.js': `import{a}from"./shared.js";const p="${SHARED_BASE}";fetch(p+"/api/orders/create");fetch("https://cli.quceku.app/v1/auth/login");`,
      '_astro/shared.js': 'export const a="/api/store/lookup";',
      'store/index.html': SHARED_STORE_HTML,
      '_astro/store.js': SHARED_STORE_JS,
    },
    (distDir) => {
      const result = verifyBuiltSite({ distDir, config: sharedReleaseConfig() });
      assert.equal(result.ok, false);
      assert.ok(
        result.errors.some((e) => e.includes('_astro/shared.js') && e.includes('/api/store/')),
        JSON.stringify(result.errors)
      );
      assert.ok(result.stats.storeSpecificMarkersInMain.includes('_astro/shared.js:/api/store/'));
    }
  );
});

check('产物校验：同域共享 Worker 下主站页面出现 data-store-online-enabled 失败', () => {
  withTempDist(
    {
      'index.html': `<html><body data-store-online-enabled="true"><script type="module" src="/_astro/main.js"></script></body></html>`,
      '_astro/main.js': `const p="${SHARED_BASE}";fetch(p+"/api/orders/create");fetch("https://cli.quceku.app/v1/auth/login");`,
      'store/index.html': SHARED_STORE_HTML,
      '_astro/store.js': SHARED_STORE_JS,
    },
    (distDir) => {
      const result = verifyBuiltSite({ distDir, config: sharedReleaseConfig() });
      assert.equal(result.ok, false);
      assert.ok(
        result.errors.some((e) => e.includes('index.html') && e.includes('data-store-online-enabled')),
        JSON.stringify(result.errors)
      );
    }
  );
});

check('产物校验：同域共享 Worker 下主站产物未引用 /api/orders/ 失败', () => {
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
      '_astro/main.js': `const p="${SHARED_BASE}";fetch("https://cli.quceku.app/v1/auth/login");`,
      'store/index.html': SHARED_STORE_HTML,
      '_astro/store.js': SHARED_STORE_JS,
    },
    (distDir) => {
      const result = verifyBuiltSite({ distDir, config: sharedReleaseConfig() });
      assert.equal(result.ok, false);
      assert.equal(result.stats.mainReferencesOrdersApi, false);
      assert.ok(result.errors.some((e) => e.includes('/api/orders/')));
    }
  );
});

check('产物校验：同域共享 Worker 下主站产物未引用 V1 合法鉴权入口失败', () => {
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
      '_astro/main.js': `const p="${SHARED_BASE}";fetch(p+"/api/orders/create");`,
      'store/index.html': SHARED_STORE_HTML,
      '_astro/store.js': SHARED_STORE_JS,
    },
    (distDir) => {
      const result = verifyBuiltSite({ distDir, config: sharedReleaseConfig() });
      assert.equal(result.ok, false);
      assert.equal(result.stats.mainReferencesAuthEntry, false);
      assert.ok(
        result.errors.some((e) => e.includes('/v1/auth/login') || e.includes('cli.quceku.app'))
      );
    }
  );
});

check('产物校验：同域共享 Worker 下商店产物未引用 PUBLIC_STORE_API_BASE 仍失败', () => {
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
      '_astro/main.js': `const p="${SHARED_BASE}";fetch(p+"/api/orders/create");fetch("https://cli.quceku.app/v1/auth/login");`,
      'store/index.html': '<html><body data-store-online-enabled="true"></body></html>',
      '_astro/store.js': 'const v="true".trim().toLowerCase()==="true";',
    },
    (distDir) => {
      const result = verifyBuiltSite({ distDir, config: sharedReleaseConfig() });
      assert.equal(result.ok, false);
      assert.equal(result.stats.storeApiBaseInStorePage, false);
      assert.ok(result.errors.some((e) => e.includes(STORE_API_BASE_ENV)));
    }
  );
});

check('产物校验：跨域隔离模式下主站递归 JS 出现商店 API 地址仍严格失败', () => {
  const config = validateStoreReleaseConfig(
    {
      [STORE_API_BASE_ENV]: SHARED_BASE,
      [STORE_ONLINE_ENABLED_ENV]: 'true',
      [MAIN_PAYMENT_API_BASE_ENV]: MAIN_ONLY_BASE,
      [UNLOCK_API_BASE_ENV]: MAIN_ONLY_BASE,
    },
    {}
  ).config;
  assert.equal(config.sharedWorkerDomain, false);
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
      '_astro/main.js': `import{a}from"./shared.js";const m="${MAIN_ONLY_BASE}";fetch(m+"/api/orders/create");fetch(m+"/api/redeem");`,
      '_astro/shared.js': `export const a="${SHARED_BASE}";`,
      'store/index.html': SHARED_STORE_HTML,
      '_astro/store.js': SHARED_STORE_JS,
    },
    (distDir) => {
      const result = verifyBuiltSite({ distDir, config });
      assert.equal(result.ok, false);
      assert.equal(result.stats.sharedWorkerDomain, false);
      assert.equal(result.stats.storeApiBaseLeakedToMain, true);
      assert.ok(
        result.errors.some((e) => e.includes('_astro/shared.js') && e.includes(SHARED_BASE)),
        JSON.stringify(result.errors)
      );
    }
  );
});

check('产物校验：跨域隔离模式下主站只引用自身地址、商店独立引用商店地址通过', () => {
  const config = validateStoreReleaseConfig(
    {
      [STORE_API_BASE_ENV]: SHARED_BASE,
      [STORE_ONLINE_ENABLED_ENV]: 'true',
      [MAIN_PAYMENT_API_BASE_ENV]: MAIN_ONLY_BASE,
      [UNLOCK_API_BASE_ENV]: MAIN_ONLY_BASE,
    },
    {}
  ).config;
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
      '_astro/main.js': `const m="${MAIN_ONLY_BASE}";fetch(m+"/api/orders/create");fetch(m+"/api/redeem");`,
      'store/index.html': SHARED_STORE_HTML,
      '_astro/store.js': SHARED_STORE_JS,
    },
    (distDir) => {
      const result = verifyBuiltSite({ distDir, config });
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.equal(result.stats.sharedWorkerDomain, false);
      assert.equal(result.stats.storeApiBaseLeakedToMain, false);
      assert.equal(result.stats.storeApiBaseInStorePage, true);
      assert.deepEqual(result.stats.storeSpecificMarkersInMain, []);
    }
  );
});

check('产物校验：未配置商店/解锁地址（静态回退）时主站引用 /api/orders/ 与 /api/redeem 通过', () => {
  const config = validateStoreReleaseConfig({}, {}).config;
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
      '_astro/main.js': 'fetch("/api/orders/create");fetch("/api/redeem");',
      'store/index.html': '<html>store static</html>',
    },
    (distDir) => {
      const result = verifyBuiltSite({ distDir, config });
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.equal(result.stats.sharedWorkerDomain, false);
      assert.equal(result.stats.mainReferencesOrdersApi, true);
      assert.equal(result.stats.mainReferencesRedeemApi, true);
      assert.equal(result.stats.storeApiBaseInStorePage, false);
    }
  );
});

check('产物校验：仅人工核单模式（商店在线关闭、主站跨域）通过且不误报', () => {
  const cfg = validateStoreReleaseConfig(
    {
      [STORE_API_BASE_ENV]: SHARED_BASE,
      [STORE_ONLINE_ENABLED_ENV]: 'false',
      [MAIN_PAYMENT_API_BASE_ENV]: MAIN_ONLY_BASE,
      [UNLOCK_API_BASE_ENV]: MAIN_ONLY_BASE,
    },
    {}
  );
  assert.equal(cfg.ok, true, JSON.stringify(cfg.errors));
  assert.equal(cfg.config.onlineEnabled, false);
  assert.equal(cfg.config.sharedWorkerDomain, false);
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
      '_astro/main.js': `const m="${MAIN_ONLY_BASE}";fetch(m+"/api/orders/create");fetch(m+"/api/redeem");`,
      'store/index.html': '<html><script type="module" src="/_astro/store.js"></script></html>',
      '_astro/store.js': `const s="${SHARED_BASE}";fetch(s+"/api/store/manual");`,
    },
    (distDir) => {
      const result = verifyBuiltSite({ distDir, config: cfg.config });
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.equal(result.stats.sharedWorkerDomain, false);
      assert.equal(result.stats.storeApiBaseInStorePage, true);
      assert.equal(result.stats.mainAssetsChecked, 1);
    }
  );
});

check('产物校验：仅人工核单模式下主站 JS 出现商店专属标记仍失败', () => {
  const cfg = validateStoreReleaseConfig(
    {
      [STORE_API_BASE_ENV]: SHARED_BASE,
      [STORE_ONLINE_ENABLED_ENV]: 'false',
      [MAIN_PAYMENT_API_BASE_ENV]: MAIN_ONLY_BASE,
      [UNLOCK_API_BASE_ENV]: MAIN_ONLY_BASE,
    },
    {}
  ).config;
  withTempDist(
    {
      'index.html': '<html><script type="module" src="/_astro/main.js"></script></html>',
      '_astro/main.js': 'const marker="/api/store/";',
      'store/index.html': `<html>${SHARED_BASE}</html>`,
    },
    (distDir) => {
      const result = verifyBuiltSite({ distDir, config: cfg });
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((e) => e.includes('/api/store/')));
    }
  );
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
const MEMBERSHIP_SQL = `CREATE TABLE IF NOT EXISTS membership_codes (code TEXT PRIMARY KEY, order_id TEXT NOT NULL, sku_id TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS ux_membership_codes_order ON membership_codes(order_id);`;
const PROMO_SQL = `CREATE TABLE IF NOT EXISTS store_products (sku_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS store_coupons (code TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS store_settings (key TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS store_order_meta (order_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS store_product_overrides (sku_id TEXT PRIMARY KEY);`;
const CONTACT_SQL = `CREATE TABLE IF NOT EXISTS store_order_access (order_id TEXT PRIMARY KEY, buyer_contact_norm TEXT NOT NULL, buyer_contact_raw TEXT NOT NULL, pin_salt TEXT NOT NULL, pin_hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_store_order_access_contact ON store_order_access(buyer_contact_norm, created_at DESC);`;

check('后端契约：仓库内迁移 0001 至 0012、仅人工安全默认与生产回跳配置通过', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const result = verifyStoreBackendContract({ repoRoot });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(result.stats.migrations, [
    '0001_store_core.sql',
    '0002_manual_trade_no_unique.sql',
    '0003_membership_codes.sql',
    '0004_store_catalog_promo.sql',
    '0005_store_contact_lookup_and_terms.sql',
    '0006_member_quota_and_checkout.sql',
    '0007_spu_multi_sku.sql',
    '0008_upstream_sourcing_and_feishu_notify.sql',
    '0009_ai_ops_multi_sources.sql',
    '0010_store_accounts_cart.sql',
    '0011_inventory_mode_and_heartbeat.sql',
    '0012_topup_inventory_unlimited.sql',
    '0013_scoped_ai_tokens.sql',
  ]);
  assert.equal(result.stats.hasTradeNoUniqueIndex, true);
  assert.equal(result.stats.hasMembershipCodesMigration, true);
  assert.equal(result.stats.hasCatalogPromoMigration, true);
  assert.equal(result.stats.hasContactLookupMigration, true);
  assert.equal(result.stats.hasSpuMultiSkuMigration, true);
  assert.equal(result.stats.hasUpstreamNotifyMigration, true);
  assert.equal(result.stats.hasAccountsCartMigration, true);
  assert.equal(result.stats.safeDefaults, true);
  assert.equal(result.stats.returnConfigOk, true);
  assert.deepEqual(result.stats.returnConfig, {
    publicSiteUrl: 'https://quceku.app',
    allowedOrigins: 'https://quceku.app,https://shop.quceku.app',
    allowedReturnOrigins: 'https://quceku.app,https://shop.quceku.app',
  });
  assert.equal(result.stats.secretKeysInVars.length, 0);
});

check('后端契约：0007 多规格迁移含 ALTER TABLE 或缺少幂等索引失败', () => {
  withTempRepo(
    {
      'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
      'workers/alipay-store-api/migrations/0002_manual_trade_no_unique.sql': TRADE_UNIQUE_SQL,
      'workers/alipay-store-api/migrations/0003_membership_codes.sql': MEMBERSHIP_SQL,
      'workers/alipay-store-api/migrations/0004_store_catalog_promo.sql': PROMO_SQL,
      'workers/alipay-store-api/migrations/0005_store_contact_lookup_and_terms.sql': CONTACT_SQL,
      'workers/alipay-store-api/migrations/0007_spu_multi_sku.sql': `CREATE TABLE IF NOT EXISTS store_spu_groups (spu_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS store_sku_spu_map (sku_id TEXT PRIMARY KEY, spu_id TEXT NOT NULL);
ALTER TABLE store_products ADD COLUMN spu_id TEXT;`,
      'workers/alipay-store-api/wrangler.toml': SAFE_WRANGLER_TOML,
    },
    (repoRoot) => {
      const result = verifyStoreBackendContract({ repoRoot });
      assert.equal(result.ok, false);
      assert.equal(result.stats.hasSpuMultiSkuMigration, false);
      assert.ok(result.errors.some((e) => e.includes('0007_spu_multi_sku.sql')));
    }
  );
});

check('后端契约：0008 上游采购/飞书推送迁移含 ALTER TABLE 或缺少幂等索引失败', () => {
  withTempRepo(
    {
      'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
      'workers/alipay-store-api/migrations/0002_manual_trade_no_unique.sql': TRADE_UNIQUE_SQL,
      'workers/alipay-store-api/migrations/0003_membership_codes.sql': MEMBERSHIP_SQL,
      'workers/alipay-store-api/migrations/0004_store_catalog_promo.sql': PROMO_SQL,
      'workers/alipay-store-api/migrations/0005_store_contact_lookup_and_terms.sql': CONTACT_SQL,
      'workers/alipay-store-api/migrations/0008_upstream_sourcing_and_feishu_notify.sql': `CREATE TABLE IF NOT EXISTS store_sku_sourcing (sku_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS store_notify_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, dedup_key TEXT NOT NULL UNIQUE);
ALTER TABLE store_products ADD COLUMN cost_cents INTEGER;`,
      'workers/alipay-store-api/wrangler.toml': SAFE_WRANGLER_TOML,
    },
    (repoRoot) => {
      const result = verifyStoreBackendContract({ repoRoot });
      assert.equal(result.ok, false);
      assert.equal(result.stats.hasUpstreamNotifyMigration, false);
      assert.ok(result.errors.some((e) => e.includes('0008_upstream_sourcing_and_feishu_notify.sql')));
    }
  );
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
      'workers/alipay-store-api/migrations/0003_membership_codes.sql': MEMBERSHIP_SQL,
      'workers/alipay-store-api/migrations/0004_store_catalog_promo.sql': PROMO_SQL,
      'workers/alipay-store-api/migrations/0005_store_contact_lookup_and_terms.sql': CONTACT_SQL,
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
      'workers/alipay-store-api/migrations/0003_membership_codes.sql': MEMBERSHIP_SQL,
      'workers/alipay-store-api/migrations/0004_store_catalog_promo.sql': PROMO_SQL,
      'workers/alipay-store-api/migrations/0005_store_contact_lookup_and_terms.sql': CONTACT_SQL,
      'workers/alipay-store-api/wrangler.toml': SAFE_WRANGLER_TOML,
    },
    (repoRoot) => {
      const result = verifyStoreBackendContract({ repoRoot });
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.equal(result.stats.hasTradeNoUniqueIndex, true);
      assert.equal(result.stats.hasMembershipCodesMigration, true);
    }
  );
});

check('后端契约：缺少 0003 主站会员卡密迁移失败', () => {
  withTempRepo(
    {
      'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
      'workers/alipay-store-api/migrations/0002_manual_trade_no_unique.sql': TRADE_UNIQUE_SQL,
      'workers/alipay-store-api/migrations/0004_store_catalog_promo.sql': PROMO_SQL,
      'workers/alipay-store-api/migrations/0005_store_contact_lookup_and_terms.sql': CONTACT_SQL,
      'workers/alipay-store-api/wrangler.toml': SAFE_WRANGLER_TOML,
    },
    (repoRoot) => {
      const result = verifyStoreBackendContract({ repoRoot });
      assert.equal(result.ok, false);
      assert.ok(
        result.errors.some((e) => e.includes('0003_membership_codes.sql')),
        JSON.stringify(result.errors)
      );
      assert.equal(result.stats.hasMembershipCodesMigration, false);
    }
  );
});

check('后端契约：0003 缺少 order_id 唯一索引或非幂等建表失败', () => {
  withTempRepo(
    {
      'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
      'workers/alipay-store-api/migrations/0002_manual_trade_no_unique.sql': TRADE_UNIQUE_SQL,
      'workers/alipay-store-api/migrations/0003_membership_codes.sql':
        'CREATE TABLE membership_codes (code TEXT PRIMARY KEY);',
      'workers/alipay-store-api/migrations/0004_store_catalog_promo.sql': PROMO_SQL,
      'workers/alipay-store-api/migrations/0005_store_contact_lookup_and_terms.sql': CONTACT_SQL,
      'workers/alipay-store-api/wrangler.toml': SAFE_WRANGLER_TOML,
    },
    (repoRoot) => {
      const result = verifyStoreBackendContract({ repoRoot });
      assert.equal(result.ok, false);
      assert.equal(result.stats.hasMembershipCodesMigration, false);
      assert.ok(result.errors.some((e) => e.includes('membership_codes 表定义')));
      assert.ok(result.errors.some((e) => e.includes('order_id 唯一索引')));
    }
  );
});

check('后端契约：缺少 0004 动态目录促销迁移失败', () => {
  withTempRepo(
    {
      'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
      'workers/alipay-store-api/migrations/0002_manual_trade_no_unique.sql': TRADE_UNIQUE_SQL,
      'workers/alipay-store-api/migrations/0003_membership_codes.sql': MEMBERSHIP_SQL,
      'workers/alipay-store-api/wrangler.toml': SAFE_WRANGLER_TOML,
    },
    (repoRoot) => {
      const result = verifyStoreBackendContract({ repoRoot });
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((e) => e.includes('0004_store_catalog_promo.sql')));
      assert.equal(result.stats.hasCatalogPromoMigration, false);
    }
  );
});

check('后端契约：0004 非幂等建表或缺表失败', () => {
  withTempRepo(
    {
      'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
      'workers/alipay-store-api/migrations/0002_manual_trade_no_unique.sql': TRADE_UNIQUE_SQL,
      'workers/alipay-store-api/migrations/0003_membership_codes.sql': MEMBERSHIP_SQL,
      'workers/alipay-store-api/migrations/0004_store_catalog_promo.sql': `CREATE TABLE store_products (sku_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS store_coupons (code TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS store_settings (key TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS store_order_meta (order_id TEXT PRIMARY KEY);`,
      'workers/alipay-store-api/migrations/0005_store_contact_lookup_and_terms.sql': CONTACT_SQL,
      'workers/alipay-store-api/wrangler.toml': SAFE_WRANGLER_TOML,
    },
    (repoRoot) => {
      const result = verifyStoreBackendContract({ repoRoot });
      assert.equal(result.ok, false);
      assert.equal(result.stats.hasCatalogPromoMigration, false);
      assert.ok(result.errors.some((e) => e.includes('store_products') && e.includes('store_product_overrides')));
    }
  );
});

check('后端契约：缺少 0005 查单凭据迁移失败', () => {
  withTempRepo(
    {
      'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
      'workers/alipay-store-api/migrations/0002_manual_trade_no_unique.sql': TRADE_UNIQUE_SQL,
      'workers/alipay-store-api/migrations/0003_membership_codes.sql': MEMBERSHIP_SQL,
      'workers/alipay-store-api/migrations/0004_store_catalog_promo.sql': PROMO_SQL,
      'workers/alipay-store-api/wrangler.toml': SAFE_WRANGLER_TOML,
    },
    (repoRoot) => {
      const result = verifyStoreBackendContract({ repoRoot });
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((e) => e.includes('0005_store_contact_lookup_and_terms.sql')));
      assert.equal(result.stats.hasContactLookupMigration, false);
    }
  );
});

check('后端契约：0005 非幂等建表或缺少联系人索引失败', () => {
  withTempRepo(
    {
      'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
      'workers/alipay-store-api/migrations/0002_manual_trade_no_unique.sql': TRADE_UNIQUE_SQL,
      'workers/alipay-store-api/migrations/0003_membership_codes.sql': MEMBERSHIP_SQL,
      'workers/alipay-store-api/migrations/0004_store_catalog_promo.sql': PROMO_SQL,
      'workers/alipay-store-api/migrations/0005_store_contact_lookup_and_terms.sql': `CREATE TABLE store_order_access (order_id TEXT PRIMARY KEY);
CREATE INDEX idx_store_order_access_contact ON store_order_access(buyer_contact_norm);`,
      'workers/alipay-store-api/wrangler.toml': SAFE_WRANGLER_TOML,
    },
    (repoRoot) => {
      const result = verifyStoreBackendContract({ repoRoot });
      assert.equal(result.ok, false);
      assert.equal(result.stats.hasContactLookupMigration, false);
      assert.ok(result.errors.some((e) => e.includes('store_order_access') && e.includes('CREATE TABLE IF NOT EXISTS')));
      assert.ok(result.errors.some((e) => e.includes('buyer_contact_norm')));
    }
  );
});

check('后端契约：0005 缺少联系人索引但幂等建表失败', () => {
  withTempRepo(
    {
      'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
      'workers/alipay-store-api/migrations/0002_manual_trade_no_unique.sql': TRADE_UNIQUE_SQL,
      'workers/alipay-store-api/migrations/0003_membership_codes.sql': MEMBERSHIP_SQL,
      'workers/alipay-store-api/migrations/0004_store_catalog_promo.sql': PROMO_SQL,
      'workers/alipay-store-api/migrations/0005_store_contact_lookup_and_terms.sql': `CREATE TABLE IF NOT EXISTS store_order_access (order_id TEXT PRIMARY KEY);`,
      'workers/alipay-store-api/wrangler.toml': SAFE_WRANGLER_TOML,
    },
    (repoRoot) => {
      const result = verifyStoreBackendContract({ repoRoot });
      assert.equal(result.ok, false);
      assert.equal(result.stats.hasContactLookupMigration, false);
      assert.ok(result.errors.some((e) => e.includes('buyer_contact_norm')));
      assert.ok(!result.errors.some((e) => e.includes('CREATE TABLE IF NOT EXISTS')));
    }
  );
});

check('后端契约：生产默认被改成 demo 或放开在线/白名单失败', () => {
  withTempRepo(
    {
      'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
      'workers/alipay-store-api/migrations/0002_manual_trade_no_unique.sql': TRADE_UNIQUE_SQL,
      'workers/alipay-store-api/migrations/0003_membership_codes.sql': MEMBERSHIP_SQL,
      'workers/alipay-store-api/migrations/0004_store_catalog_promo.sql': PROMO_SQL,
      'workers/alipay-store-api/migrations/0005_store_contact_lookup_and_terms.sql': CONTACT_SQL,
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
      'workers/alipay-store-api/migrations/0003_membership_codes.sql': MEMBERSHIP_SQL,
      'workers/alipay-store-api/migrations/0004_store_catalog_promo.sql': PROMO_SQL,
      'workers/alipay-store-api/migrations/0005_store_contact_lookup_and_terms.sql': CONTACT_SQL,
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
        'workers/alipay-store-api/migrations/0003_membership_codes.sql': MEMBERSHIP_SQL,
        'workers/alipay-store-api/migrations/0004_store_catalog_promo.sql': PROMO_SQL,
        'workers/alipay-store-api/migrations/0005_store_contact_lookup_and_terms.sql': CONTACT_SQL,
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

check('生产 Origin 白名单：允许 quceku.app 单源或加入 shop.quceku.app，拒绝通配符/http/带路径/其它域', () => {
  for (const okValue of ['https://quceku.app', 'https://quceku.app,https://shop.quceku.app']) {
    const validated = validateProductionOriginList(okValue);
    assert.equal(validated.ok, true, okValue);
    assert.deepEqual(validated.origins, okValue.split(','));
  }
  const badValues = [
    '',
    '*',
    'https://*.quceku.app',
    'https://quceku.app,*',
    'https://quceku.app,https://*.quceku.app',
    'http://quceku.app',
    'https://quceku.app,http://localhost:4321',
    'https://quceku.app,https://evil.example.com',
    'https://quceku.app/pay/result/',
    'https://quceku.app,',
    'https://quceku.app,https://quceku.app',
    'https://shop.quceku.app',
    'https://user@quceku.app',
  ];
  for (const badValue of badValues) {
    assert.equal(validateProductionOriginList(badValue).ok, false, badValue);
  }
});

check('后端契约：生产模板允许 ALLOWED_ORIGINS / ALLOWED_RETURN_ORIGINS 为 quceku.app,shop.quceku.app 双源', () => {
  withTempRepo(
    {
      'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
      'workers/alipay-store-api/migrations/0002_manual_trade_no_unique.sql': TRADE_UNIQUE_SQL,
      'workers/alipay-store-api/migrations/0003_membership_codes.sql': MEMBERSHIP_SQL,
      'workers/alipay-store-api/migrations/0004_store_catalog_promo.sql': PROMO_SQL,
      'workers/alipay-store-api/migrations/0005_store_contact_lookup_and_terms.sql': CONTACT_SQL,
      'workers/alipay-store-api/wrangler.toml': makeSafeWranglerToml({
        ALLOWED_ORIGINS: 'https://quceku.app,https://shop.quceku.app',
        ALLOWED_RETURN_ORIGINS: 'https://quceku.app,https://shop.quceku.app',
      }),
    },
    (repoRoot) => {
      const result = verifyStoreBackendContract({ repoRoot });
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      assert.equal(result.stats.returnConfigOk, true);
      assert.equal(result.stats.returnConfig.allowedOrigins, 'https://quceku.app,https://shop.quceku.app');
      assert.equal(result.stats.returnConfig.allowedReturnOrigins, 'https://quceku.app,https://shop.quceku.app');
    }
  );
});

check('后端契约：wrangler.toml [vars] 写入管理员令牌或支付宝密钥失败', () => {
  withTempRepo(
    {
      'workers/alipay-store-api/migrations/0001_store_core.sql': CORE_SQL,
      'workers/alipay-store-api/migrations/0002_manual_trade_no_unique.sql': TRADE_UNIQUE_SQL,
      'workers/alipay-store-api/migrations/0003_membership_codes.sql': MEMBERSHIP_SQL,
      'workers/alipay-store-api/migrations/0004_store_catalog_promo.sql': PROMO_SQL,
      'workers/alipay-store-api/migrations/0005_store_contact_lookup_and_terms.sql': CONTACT_SQL,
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

check('产物校验：独立域名跳转页在同域共享 Worker + 在线开关开启时通过，并保留主站隔离校验', () => {
  const sharedBase = 'https://ecom-space-alipay-store-api.example.workers.dev';
  withTempDist(
    {
      'index.html': `<html><script src="/_astro/pay.js"></script></html>`,
      '_astro/pay.js': `const a="${sharedBase}/api/orders/create";const b="https://cli.quceku.app/v1/auth/login";`,
      'store/index.html': `<html><head><meta http-equiv="refresh" content="0;url=https://shop.quceku.app/"><link rel="canonical" href="https://shop.quceku.app/"></head></html>`,
    },
    (distDir) => {
      const result = verifyBuiltSite({
        distDir,
        config: {
          apiBase: sharedBase,
          onlineEnabled: true,
          mainBase: sharedBase,
          unlockBase: sharedBase,
          sharedWorkerDomain: true,
        },
      });
      assert.equal(result.ok, true, result.errors.join('; '));
      assert.equal(result.stats.storeIsExternalRedirect, true);
      assert.equal(result.stats.mainReferencesOrdersApi, true);
      assert.equal(result.stats.mainReferencesAuthEntry, true);
    }
  );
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
