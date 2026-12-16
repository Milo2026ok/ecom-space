/**
 * 商店发布配置校验 / 构建产物隔离校验 / 回滚计划（无外部依赖，纯函数，便于离线自测）
 *
 * 约定：
 * - 商店发布只读取两个独立构建变量：
 *     PUBLIC_STORE_API_BASE      商店专用 API 根地址（https，无末尾斜杠，可留空）
 *     PUBLIC_STORE_ONLINE_ENABLED 仅当显式为 "true" 时开启在线收款（默认关闭）
 * - 主站收款变量 PUBLIC_PAYMENT_API_BASE 保持不变，不与商店变量混用。
 * - 构建产物中，除 /store/ 外的任何页面及其引用的 JS 都不允许出现商店 API 地址，
 *   防止商店配置串入主站页面。
 */

import fs from 'node:fs';
import path from 'node:path';

export const STORE_API_BASE_ENV = 'PUBLIC_STORE_API_BASE';
export const STORE_ONLINE_ENABLED_ENV = 'PUBLIC_STORE_ONLINE_ENABLED';
export const MAIN_PAYMENT_API_BASE_ENV = 'PUBLIC_PAYMENT_API_BASE';
export const DEFAULT_SITE_URL = 'https://quceku.app';

/** 主站静态托管域名：商店 API 地址绝不能指向这些站点 */
export const PROTECTED_SITE_HOSTS = [
  'quceku.app',
  'www.quceku.app',
  'milo2026ok.github.io',
];

// 在线开启标记兼容两种构建形态：显式 HTML/JS 属性，或前端把
// STORE_ONLINE_ENABLED 编译出的 true 开关常量（当前 Astro 产物为此形态）。
export const STORE_ONLINE_ENABLED_MARKER_RE =
  /data-store-online-enabled\s*=\s*["']true["']|["']true["']\s*\.trim\(\)\s*\.toLowerCase\(\)\s*===\s*["']true["']/i;

function parseUrlSafe(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export function normalizeSiteOrigin(siteUrl) {
  const fallback = new URL(DEFAULT_SITE_URL);
  const raw = typeof siteUrl === 'string' && siteUrl.trim() ? siteUrl.trim() : DEFAULT_SITE_URL;
  const parsed = parseUrlSafe(raw);
  if (!parsed || !/^https?:$/.test(parsed.protocol)) {
    return { origin: fallback.origin, host: fallback.hostname.toLowerCase() };
  }
  return { origin: parsed.origin, host: parsed.hostname.toLowerCase() };
}

export function isLocalOrPrivateHost(hostname) {
  const host = String(hostname || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '127.0.0.1' || host === '0.0.0.0' || host === '::1') return true;
  if (host.endsWith('.local')) return true;
  if (/^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  return false;
}

/**
 * 校验商店发布环境变量。
 * @param {Record<string, string | undefined>} env
 * @param {{ siteUrl?: string }} [options]
 */
export function validateStoreReleaseConfig(env = {}, options = {}) {
  const errors = [];
  const warnings = [];
  const site = normalizeSiteOrigin(options.siteUrl ?? env.SITE_URL);

  let apiBase = '';
  let apiUrl = null;
  const rawBase = env[STORE_API_BASE_ENV];

  if (rawBase !== undefined && rawBase !== null && typeof rawBase !== 'string') {
    errors.push(`${STORE_API_BASE_ENV} 必须为字符串`);
  } else if (typeof rawBase === 'string' && rawBase !== '') {
    if (rawBase !== rawBase.trim()) {
      errors.push(`${STORE_API_BASE_ENV} 不能包含首尾空白`);
    }
    if (/\s/.test(rawBase)) {
      errors.push(`${STORE_API_BASE_ENV} 不能包含空白或换行`);
    }
    if (rawBase.endsWith('/')) {
      errors.push(`${STORE_API_BASE_ENV} 不能以 "/" 结尾（前端会自行拼接 /api/store/...）`);
    }
    const trimmed = rawBase.trim();
    const parsed = parseUrlSafe(trimmed);
    if (!parsed) {
      errors.push(`${STORE_API_BASE_ENV} 不是合法 URL：${trimmed}`);
    } else {
      apiUrl = parsed;
      if (parsed.protocol !== 'https:') {
        errors.push(`${STORE_API_BASE_ENV} 必须使用 https://（当前协议 ${parsed.protocol}）`);
      }
      if (parsed.username || parsed.password) {
        errors.push(`${STORE_API_BASE_ENV} 不能内嵌用户名或密码`);
      }
      if (parsed.search || parsed.hash) {
        errors.push(`${STORE_API_BASE_ENV} 不能包含查询参数或锚点`);
      }
      const pathname = parsed.pathname === '/' ? '' : parsed.pathname;
      if (pathname.endsWith('/api/store') || pathname.endsWith('/api/admin')) {
        errors.push(
          `${STORE_API_BASE_ENV} 应为根地址，不要带 /api/store 或 /api/admin 后缀`
        );
      }
      const canonical = `${parsed.origin}${pathname.replace(/\/+$/, '')}`;
      if (trimmed !== canonical && errors.length === 0) {
        errors.push(
          `${STORE_API_BASE_ENV} 需为规范化地址 "${canonical}"（不要带多余斜杠、默认端口或大写主机名）`
        );
      }
      const host = parsed.hostname.toLowerCase();
      if (isLocalOrPrivateHost(host)) {
        errors.push(`${STORE_API_BASE_ENV} 不能指向本机 / 内网地址（${host}）`);
      }
      if (PROTECTED_SITE_HOSTS.includes(host) || host === site.host || parsed.origin === site.origin) {
        errors.push(
          `${STORE_API_BASE_ENV} 不能指向主站静态站点 ${parsed.origin}（商店接口必须使用独立 API 地址）`
        );
      }
      apiBase = canonical;
    }
  }

  // 主站收款变量只用于对照告警，绝不改写
  const rawMain = env[MAIN_PAYMENT_API_BASE_ENV];
  const mainBase =
    typeof rawMain === 'string' ? rawMain.trim().replace(/\/+$/, '') : '';
  if (apiBase && mainBase) {
    if (apiBase === mainBase) {
      warnings.push(
        `${STORE_API_BASE_ENV} 与主站 ${MAIN_PAYMENT_API_BASE_ENV} 相同；请确认后端为同一 Worker 且新旧端点按路径隔离，主站变量保持不变`
      );
    } else {
      const mainUrl = parseUrlSafe(mainBase);
      if (mainUrl && apiUrl && mainUrl.origin === apiUrl.origin) {
        warnings.push(
          `商店 API 与主站收款 API 同源不同路径（${apiUrl.origin}）；请确认网关已按 /api/store 与 /api/orders 隔离`
        );
      }
    }
  }

  let onlineEnabled = false;
  const rawEnabled = env[STORE_ONLINE_ENABLED_ENV];
  if (rawEnabled !== undefined && rawEnabled !== null && typeof rawEnabled !== 'string') {
    errors.push(`${STORE_ONLINE_ENABLED_ENV} 必须为字符串`);
  } else if (typeof rawEnabled === 'string') {
    const normalized = rawEnabled.trim().toLowerCase();
    if (normalized === '' || normalized === 'false') {
      onlineEnabled = false;
    } else if (normalized === 'true') {
      onlineEnabled = true;
    } else {
      errors.push(
        `${STORE_ONLINE_ENABLED_ENV} 仅接受 "true" 或 "false"（留空视为 false），当前值非法`
      );
    }
  }

  if (onlineEnabled && !apiBase) {
    errors.push(
      `${STORE_ONLINE_ENABLED_ENV}=true 时必须同时配置有效的 ${STORE_API_BASE_ENV}，否则前端无法调用商店接口`
    );
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    config: {
      apiBase,
      onlineEnabled,
      siteOrigin: site.origin,
      hasMainPaymentBase: Boolean(mainBase),
    },
  };
}

function walkFiles(root) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) out.push(full);
    }
  }
  return out;
}

function toPosix(rel) {
  return rel.split(path.sep).join('/');
}

function resolveAssetRef(ref, fileSet) {
  let clean = String(ref || '').trim();
  if (!clean) return null;
  clean = clean.split('#')[0].split('?')[0];
  try {
    clean = decodeURIComponent(clean);
  } catch {
    // keep raw
  }
  clean = clean.replace(/^\.?\//, '');
  const candidates = [clean];
  const segments = clean.split('/');
  for (let i = 1; i < segments.length; i += 1) {
    candidates.push(segments.slice(i).join('/'));
  }
  for (const candidate of candidates) {
    if (fileSet.has(candidate)) return candidate;
  }
  const base = path.posix.basename(clean);
  const byBase = [...fileSet].filter((file) => path.posix.basename(file) === base);
  if (byBase.length === 1) return byBase[0];
  return null;
}

function extractReferencedAssets(html) {
  const refs = new Set();
  const patterns = [
    /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi,
    /<link\b[^>]*\bhref\s*=\s*["']([^"']+\.m?js(?:\?[^"']*)?)["'][^>]*>/gi,
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(html)) !== null) {
      refs.add(match[1]);
    }
  }
  return refs;
}

/**
 * 校验构建产物：
 * - /store/index.html 必须存在；
 * - 主站页面（/store/ 之外）及其引用的 JS 不得包含商店 API 地址；
 * - 在线收款开启时，商店产物必须实际引用 PUBLIC_STORE_API_BASE；
 * - 在线收款关闭（默认）时，商店产物不得出现显式启用标记。
 *
 * @param {{ distDir: string, config: { apiBase: string, onlineEnabled: boolean } }} params
 */
export function verifyBuiltSite({ distDir, config }) {
  const errors = [];
  const warnings = [];
  const stats = {
    totalFiles: 0,
    mainHtmlFiles: 0,
    storeHtmlFiles: 0,
    mainAssetsChecked: 0,
    storeApiBaseInStorePage: false,
    storeApiBaseLeakedToMain: false,
  };

  if (!distDir || !fs.existsSync(distDir)) {
    errors.push(`构建产物目录不存在：${distDir}`);
    return { ok: false, errors, warnings, stats };
  }

  const storeIndexPath = path.join(distDir, 'store', 'index.html');
  if (!fs.existsSync(storeIndexPath)) {
    errors.push('构建产物缺少 store/index.html（商店页面未生成）');
  }

  const absFiles = walkFiles(distDir);
  const relFiles = absFiles.map((full) => toPosix(path.relative(distDir, full)));
  const fileSet = new Set(relFiles);
  stats.totalFiles = relFiles.length;

  const readFile = (rel) => {
    try {
      return fs.readFileSync(path.join(distDir, ...rel.split('/')), 'utf8');
    } catch {
      return '';
    }
  };

  const mainHtmlFiles = relFiles.filter((rel) => rel.endsWith('.html') && !rel.startsWith('store/'));
  const storeHtmlFiles = relFiles.filter((rel) => rel.endsWith('.html') && rel.startsWith('store/'));
  stats.mainHtmlFiles = mainHtmlFiles.length;
  stats.storeHtmlFiles = storeHtmlFiles.length;

  const storeApiBase = config.apiBase || '';

  // 递归展开 JS 的静态/动态 import：共享 chunk 会经由主站脚本间接加载，
  // 只检查 HTML 直接引用的脚本会漏掉这类串主站。
  const collectJsGraph = (htmlFiles) => {
    const seen = new Set();
    const queue = [];
    const enqueueRef = (ref, fromRel) => {
      let clean = String(ref || '').trim();
      if (!clean) return;
      if (clean.startsWith('.')) {
        const dir = path.posix.dirname(fromRel);
        const joined = path.posix.normalize(dir === '.' ? clean : `${dir}/${clean}`);
        clean = joined.replace(/^\.\//, '');
      }
      const resolved = resolveAssetRef(clean, fileSet);
      if (resolved && /\.m?js$/i.test(resolved) && !seen.has(resolved)) {
        seen.add(resolved);
        queue.push(resolved);
      }
    };
    for (const rel of htmlFiles) {
      for (const ref of extractReferencedAssets(readFile(rel))) enqueueRef(ref, rel);
    }
    const importRe = /["']((?:\.{1,2}\/|\/)?[^"'\s]+\.m?js)["']/gi;
    while (queue.length) {
      const rel = queue.shift();
      const js = readFile(rel);
      let match;
      importRe.lastIndex = 0;
      while ((match = importRe.exec(js)) !== null) {
        const spec = match[1];
        if (!spec.startsWith('.') && !spec.startsWith('/')) continue;
        enqueueRef(spec, rel);
      }
    }
    return seen;
  };

  const mainAssets = collectJsGraph(mainHtmlFiles);
  for (const rel of mainHtmlFiles) {
    const html = readFile(rel);
    if (storeApiBase && html.includes(storeApiBase)) {
      stats.storeApiBaseLeakedToMain = true;
      errors.push(`主站页面 ${rel} 出现商店 API 地址 ${storeApiBase}，疑似串主站`);
    }
    if (STORE_ONLINE_ENABLED_MARKER_RE.test(html)) {
      errors.push(`主站页面 ${rel} 出现商店在线收款启用标记，疑似串主站`);
    }
  }

  for (const rel of mainAssets) {
    const js = readFile(rel);
    stats.mainAssetsChecked += 1;
    if (storeApiBase && js.includes(storeApiBase)) {
      stats.storeApiBaseLeakedToMain = true;
      errors.push(`主站页面引用的脚本 ${rel} 出现商店 API 地址 ${storeApiBase}，疑似串主站`);
    }
    if (STORE_ONLINE_ENABLED_MARKER_RE.test(js)) {
      errors.push(`主站页面引用的脚本 ${rel} 出现商店在线收款启用标记，疑似串主站`);
    }
  }

  // 商店自身产物（页面 + 其直接或间接引用的脚本）
  const storeAssets = collectJsGraph(storeHtmlFiles);
  const storeHtmlContents = [];
  let storeAssetSelfContained = '';
  for (const rel of storeHtmlFiles) {
    const html = readFile(rel);
    storeHtmlContents.push({ rel, html });
    storeAssetSelfContained += html;
  }
  for (const rel of storeAssets) {
    storeAssetSelfContained += readFile(rel);
  }
  // 商店可能还有独立的 _astro chunk（通过动态 import 间接引用），保守起见把 store/ 下所有 js 也算入
  for (const rel of relFiles) {
    if (rel.startsWith('store/') && /\.m?js$/i.test(rel)) storeAssetSelfContained += readFile(rel);
  }

  const storeIndexContent = fs.existsSync(storeIndexPath)
    ? fs.readFileSync(storeIndexPath, 'utf8')
    : '';
  const storePageHasBase = Boolean(storeApiBase) && storeIndexContent.includes(storeApiBase);
  const storeBundleHasBase =
    Boolean(storeApiBase) && storeAssetSelfContained.includes(storeApiBase);
  stats.storeApiBaseInStorePage = storePageHasBase || storeBundleHasBase;

  if (storeApiBase && !stats.storeApiBaseInStorePage) {
    errors.push(
      config.onlineEnabled
        ? `${STORE_ONLINE_ENABLED_ENV}=true，但商店构建产物未引用 ${STORE_API_BASE_ENV}；请先完成商店前端接入再开启在线收款`
        : `${STORE_API_BASE_ENV} 已配置，但商店构建产物未引用该地址；人工接单同样必须由商店产物读取 ${STORE_API_BASE_ENV}`
    );
  }

  if (config.onlineEnabled) {
    if (!STORE_ONLINE_ENABLED_MARKER_RE.test(storeAssetSelfContained)) {
      warnings.push(
        `未检测到在线收款启用标记（data-store-online-enabled="true" 或编译出的 "true" 在线开关常量）；请确认前端已读取 ${STORE_ONLINE_ENABLED_ENV} 且服务端已显式放行对应单品`
      );
    }
  } else if (STORE_ONLINE_ENABLED_MARKER_RE.test(storeAssetSelfContained)) {
    errors.push(
      `在线收款默认关闭（${STORE_ONLINE_ENABLED_ENV} 非 true），但商店构建产物出现在线启用标记（data-store-online-enabled="true" 或编译出的 "true" 在线开关常量）`
    );
  }

  return { ok: errors.length === 0, errors, warnings, stats };
}

/**
 * 发布前静态核对商店 Worker 的迁移与安全默认（只读，不访问远端）。
 * 正式行为契约由 workers/alipay-store-api/tests/store-core-test.mjs 与
 * Wrangler 本地联调覆盖；此处防止发布分支漏带迁移或退回不安全默认。
 * @param {{ repoRoot?: string }} [options]
 */
export function verifyStoreBackendContract({ repoRoot = process.cwd() } = {}) {
  const errors = [];
  const stats = {
    migrations: [],
    hasTradeNoUniqueIndex: false,
    hasCoreTablesMigration: false,
    safeDefaults: false,
    returnConfigOk: false,
    returnConfig: {
      publicSiteUrl: '',
      allowedOrigins: '',
      allowedReturnOrigins: '',
    },
    secretKeysInVars: [],
  };
  const workerDir = path.join(repoRoot, 'workers', 'alipay-store-api');
  const migrationsDir = path.join(workerDir, 'migrations');

  if (!fs.existsSync(migrationsDir)) {
    errors.push(`缺少商店 Worker 迁移目录：${migrationsDir}`);
  } else {
    const sqlFiles = fs
      .readdirSync(migrationsDir)
      .filter((name) => name.endsWith('.sql'))
      .sort();
    stats.migrations = sqlFiles;
    for (const required of ['0001_store_core.sql', '0002_manual_trade_no_unique.sql']) {
      if (!sqlFiles.includes(required)) {
        errors.push(`商店 Worker 缺少迁移文件 ${required}（需同时具备 0001 基础表与 0002 人工流水唯一索引）`);
      }
    }
    const coreSql = sqlFiles.includes('0001_store_core.sql')
      ? fs.readFileSync(path.join(migrationsDir, '0001_store_core.sql'), 'utf8')
      : '';
    stats.hasCoreTablesMigration = /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+store_orders\b/i.test(coreSql);
    if (sqlFiles.includes('0001_store_core.sql') && !stats.hasCoreTablesMigration) {
      errors.push('0001_store_core.sql 缺少 store_orders 基础表定义');
    }
    const tradeSql = sqlFiles.includes('0002_manual_trade_no_unique.sql')
      ? fs.readFileSync(path.join(migrationsDir, '0002_manual_trade_no_unique.sql'), 'utf8')
      : '';
    stats.hasTradeNoUniqueIndex =
      /CREATE\s+UNIQUE\s+INDEX[\s\S]*?\bON\s+store_orders\s*\(\s*trade_no\s*\)[\s\S]*?\bWHERE\s+kind\s*=\s*'manual'/i.test(
        tradeSql
      );
    if (sqlFiles.includes('0002_manual_trade_no_unique.sql') && !stats.hasTradeNoUniqueIndex) {
      errors.push('0002_manual_trade_no_unique.sql 缺少人工单 trade_no 部分唯一索引（防重复流水跨单核账）');
    }
  }

  const tomlPath = path.join(workerDir, 'wrangler.toml');
  if (!fs.existsSync(tomlPath)) {
    errors.push(`缺少商店 Worker 配置文件：${tomlPath}`);
  } else {
    const toml = fs.readFileSync(tomlPath, 'utf8');
    const vars = new Map();
    let inVars = false;
    for (const line of toml.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (/^\[/.test(trimmed)) {
        inVars = /^\[vars\]$/i.test(trimmed);
        continue;
      }
      if (!inVars) continue;
      const match = trimmed.match(/^([A-Z0-9_]+)\s*=\s*"([^"]*)"\s*(?:#.*)?$/);
      if (match) vars.set(match[1], match[2]);
    }
    const expectedVars = {
      ENVIRONMENT: 'production',
      PAYMENT_MODE: 'production',
      PUBLIC_STORE_ONLINE_ENABLED: 'false',
      STORE_ONLINE_CONFIRMED_SKUS: '',
    };
    let defaultsOk = true;
    for (const [key, expected] of Object.entries(expectedVars)) {
      if (!vars.has(key)) {
        errors.push(`wrangler.toml [vars] 缺少安全默认 ${key}="${expected}"`);
        defaultsOk = false;
      } else if (vars.get(key) !== expected) {
        errors.push(
          `wrangler.toml [vars] 的 ${key} 必须为 "${expected}"（当前 "${vars.get(key)}"）；请勿在发布分支放开演示或在线收款`
        );
        defaultsOk = false;
      }
    }
    const expectedOrigin = 'https://quceku.app';
    const expectedReturnVars = {
      PUBLIC_SITE_URL: expectedOrigin,
      ALLOWED_ORIGINS: expectedOrigin,
      ALLOWED_RETURN_ORIGINS: expectedOrigin,
    };
    stats.returnConfig = {
      publicSiteUrl: vars.get('PUBLIC_SITE_URL') ?? '',
      allowedOrigins: vars.get('ALLOWED_ORIGINS') ?? '',
      allowedReturnOrigins: vars.get('ALLOWED_RETURN_ORIGINS') ?? '',
    };
    let returnConfigOk = true;
    for (const [key, expected] of Object.entries(expectedReturnVars)) {
      if (!vars.has(key)) {
        errors.push(
          `生产模板 wrangler.toml 缺少生产回跳配置 ${key}="${expected}"（须显式设置，不得依赖内置默认或被注释）`
        );
        returnConfigOk = false;
      } else if (vars.get(key) !== expected) {
        errors.push(
          `生产模板 wrangler.toml 的 ${key} 必须为 "${expected}"（当前 "${vars.get(key)}"）；不得放宽到其它来源、通配符或非 https://quceku.app 地址`
        );
        returnConfigOk = false;
      }
    }
    stats.returnConfigOk = returnConfigOk;
    stats.secretKeysInVars = [...vars.keys()].filter((key) =>
      /^(ADMIN_TOKEN|CLOUDFLARE_|ALIPAY_(APP_ID|PRIVATE_KEY|PUBLIC_KEY|SELLER_ID))/i.test(key)
    );
    if (stats.secretKeysInVars.length) {
      errors.push(
        `wrangler.toml [vars] 不得写入敏感配置 ${stats.secretKeysInVars.join(', ')}；管理员令牌与支付宝密钥须在官方环境通过 wrangler secret 注入`
      );
      defaultsOk = false;
    }
    stats.safeDefaults = defaultsOk;
  }

  return { ok: errors.length === 0, errors, stats };
}

/**
 * 生成回滚计划。默认只返回命令，不执行任何远端操作。
 * @param {{ repo: string, targetRef: string, workflow?: string, mainBranch?: string }} params
 */
export function buildRollbackPlan({
  repo,
  targetRef,
  workflow = 'deploy-pages.yml',
  mainBranch = 'main',
}) {
  const errors = [];
  if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    errors.push('缺少或非法的 GitHub 仓库标识（需为 owner/repo）');
  }
  if (!targetRef || !/^[0-9a-f]{40}$/.test(targetRef)) {
    errors.push('回滚目标需为完整 40 位十六进制提交 SHA（与 Pages 部署记录一致）');
  }

  const steps = [
    {
      label: '立即关闭商店在线收款开关（只改商店变量，主站 PUBLIC_PAYMENT_API_BASE 不动）',
      args: ['variable', 'set', STORE_ONLINE_ENABLED_ENV, '--body', 'false', '--repo', repo],
    },
    {
      label: '用已知良好提交重新发布 GitHub Pages（工作流仅在 main 分支允许部署）',
      args: [
        'workflow',
        'run',
        workflow,
        '--ref',
        mainBranch,
        '--repo',
        repo,
        '-f',
        `rollback_ref=${targetRef}`,
      ],
    },
    {
      label: '查看回滚发布流水线状态',
      args: ['run', 'list', '--workflow', workflow, '--repo', repo, '--limit', '3'],
    },
  ];

  return {
    ok: errors.length === 0,
    errors,
    steps,
    notes: [
      '默认仅打印计划；确认后加 --execute 才会通过 gh 执行。',
      '若在线收款本来未开启，可在 GitHub 仓库 Variables 中删除 PUBLIC_STORE_ONLINE_ENABLED（等价于 false）后重跑 Pages 发布。',
      'Pages 部署不可原地切换历史版本，回滚通过 workflow_dispatch 指定 rollback_ref 重新构建并部署完成。',
    ],
  };
}
