/**
 * 商店发布配置校验 / 构建产物隔离校验 / 回滚计划（无外部依赖，纯函数，便于离线自测）
 *
 * 约定：
 * - 商店发布读取三个独立构建变量：
 *     PUBLIC_STORE_API_BASE       商店专用 API 根地址（https，无末尾斜杠，可留空）
 *     PUBLIC_STORE_ONLINE_ENABLED 仅当显式为 "true" 时开启在线收款（默认关闭）
 *     PUBLIC_UNLOCK_API_BASE      主站卡密兑换 API 根地址（可留空 → 主站保持静态演示回退）
 * - 主站收款变量 PUBLIC_PAYMENT_API_BASE 保持不变，不与商店变量混用。
 * - 构建产物中，除 /store/ 外的任何页面及其引用的 JS 都不允许出现商店 API 地址，
 *   防止商店配置串入主站页面。
 * - 当 PUBLIC_PAYMENT_API_BASE 或 PUBLIC_UNLOCK_API_BASE 故意与 PUBLIC_STORE_API_BASE
 *   指向同一 Worker 根地址（同域共享 Worker）时，主站产物出现该共享地址本身不再算泄漏；
 *   但仍严格禁止商店专属路径 / 配置标记（/api/store/、PUBLIC_STORE_API_BASE、
 *   PUBLIC_STORE_ONLINE_ENABLED、data-store-online-enabled）进入主站 HTML 及其递归 JS 依赖图，
 *   并要求主站产物引用 /api/orders/ 与 V1 合法鉴权入口（/v1/auth/login 或 cli.quceku.app）、商店产物引用 PUBLIC_STORE_API_BASE。
 * - 跨域隔离（主站收款 / 兑换地址与商店地址不同）时，继续严格禁止共享地址以外的
 *   商店 API 地址出现在主站产物中。
 */

import fs from 'node:fs';
import path from 'node:path';

export const STORE_API_BASE_ENV = 'PUBLIC_STORE_API_BASE';
export const STORE_ONLINE_ENABLED_ENV = 'PUBLIC_STORE_ONLINE_ENABLED';
export const MAIN_PAYMENT_API_BASE_ENV = 'PUBLIC_PAYMENT_API_BASE';
export const UNLOCK_API_BASE_ENV = 'PUBLIC_UNLOCK_API_BASE';
export const DEFAULT_SITE_URL = 'https://quceku.app';
export const PRODUCTION_SITE_ORIGIN = 'https://quceku.app';
export const PRODUCTION_SHOP_ORIGIN = 'https://shop.quceku.app';
export const PRODUCTION_ALLOWED_ORIGINS = [PRODUCTION_SITE_ORIGIN, PRODUCTION_SHOP_ORIGIN];

/**
 * 生产回跳/跨域 Origin 白名单校验：
 * - 必须为逗号分隔的规范化 https 源（无路径、无查询、无锚点、无 userinfo、无通配符）；
 * - 每一项都必须在 PRODUCTION_ALLOWED_ORIGINS 内，且必须包含 https://quceku.app；
 * - 拒绝通配符、http、带路径或其它未登记域。
 * @param {string} raw
 * @returns {{ ok: boolean, origins: string[], error?: string }}
 */
export function validateProductionOriginList(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, origins: [], error: '不能为空' };
  }
  const parts = raw.split(',').map((part) => part.trim());
  if (!parts.length || parts.some((part) => !part)) {
    return { ok: false, origins: [], error: '存在空白的来源项' };
  }
  const seen = new Set();
  for (const part of parts) {
    if (part.includes('*')) {
      return { ok: false, origins: [], error: `不允许通配符来源（${part}）` };
    }
    let parsed;
    try {
      parsed = new URL(part);
    } catch {
      return { ok: false, origins: [], error: `不是合法来源（${part}）` };
    }
    if (parsed.protocol !== 'https:') {
      return { ok: false, origins: [], error: `仅允许 https 来源（${part}）` };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, origins: [], error: `来源不能包含用户名或密码（${part}）` };
    }
    if (parsed.origin !== part) {
      return { ok: false, origins: [], error: `来源必须为规范化 origin，不能带路径、端口、查询或锚点（${part}）` };
    }
    if (!PRODUCTION_ALLOWED_ORIGINS.includes(parsed.origin)) {
      return { ok: false, origins: [], error: `不在生产白名单内（${part}）` };
    }
    if (seen.has(parsed.origin)) {
      return { ok: false, origins: [], error: `来源重复（${part}）` };
    }
    seen.add(parsed.origin);
  }
  if (!seen.has(PRODUCTION_SITE_ORIGIN)) {
    return { ok: false, origins: [], error: `必须包含 ${PRODUCTION_SITE_ORIGIN}` };
  }
  return { ok: true, origins: parts };
}

/** 商店专属路径 / 配置标记：即使同域共享 Worker 也绝不允许出现在主站 HTML 或递归 JS 依赖图中 */
export const STORE_SPECIFIC_MARKERS = [
  { label: '/api/store/', test: (text) => text.includes('/api/store/') },
  { label: 'PUBLIC_STORE_API_BASE', test: (text) => text.includes('PUBLIC_STORE_API_BASE') },
  {
    label: 'PUBLIC_STORE_ONLINE_ENABLED',
    test: (text) => text.includes('PUBLIC_STORE_ONLINE_ENABLED'),
  },
  {
    label: 'data-store-online-enabled',
    test: (text) => /data-store-online-enabled/i.test(text),
  },
];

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

  // 主站卡密兑换地址（PUBLIC_UNLOCK_API_BASE）：可选，留空则主站保持静态演示回退；配置时按与商店地址同等的安全规则校验
  let unlockBase = '';
  const rawUnlock = env[UNLOCK_API_BASE_ENV];
  if (rawUnlock !== undefined && rawUnlock !== null && typeof rawUnlock !== 'string') {
    errors.push(`${UNLOCK_API_BASE_ENV} 必须为字符串`);
  } else if (typeof rawUnlock === 'string' && rawUnlock !== '') {
    if (rawUnlock !== rawUnlock.trim()) {
      errors.push(`${UNLOCK_API_BASE_ENV} 不能包含首尾空白`);
    }
    if (/\s/.test(rawUnlock)) {
      errors.push(`${UNLOCK_API_BASE_ENV} 不能包含空白或换行`);
    }
    if (rawUnlock.endsWith('/')) {
      errors.push(`${UNLOCK_API_BASE_ENV} 不能以 "/" 结尾（前端会自行拼接 /api/redeem）`);
    }
    const trimmed = rawUnlock.trim();
    const parsed = parseUrlSafe(trimmed);
    if (!parsed) {
      errors.push(`${UNLOCK_API_BASE_ENV} 不是合法 URL：${trimmed}`);
    } else {
      if (parsed.protocol !== 'https:') {
        errors.push(`${UNLOCK_API_BASE_ENV} 必须使用 https://（当前协议 ${parsed.protocol}）`);
      }
      if (parsed.username || parsed.password) {
        errors.push(`${UNLOCK_API_BASE_ENV} 不能内嵌用户名或密码`);
      }
      if (parsed.search || parsed.hash) {
        errors.push(`${UNLOCK_API_BASE_ENV} 不能包含查询参数或锚点`);
      }
      const pathname = parsed.pathname === '/' ? '' : parsed.pathname;
      if (pathname.endsWith('/api/redeem') || pathname.endsWith('/api/orders')) {
        errors.push(
          `${UNLOCK_API_BASE_ENV} 应为根地址，不要带 /api/redeem 或 /api/orders 后缀`
        );
      }
      const canonical = `${parsed.origin}${pathname.replace(/\/+$/, '')}`;
      if (trimmed !== canonical && errors.length === 0) {
        errors.push(
          `${UNLOCK_API_BASE_ENV} 需为规范化地址 "${canonical}"（不要带多余斜杠、默认端口或大写主机名）`
        );
      }
      const host = parsed.hostname.toLowerCase();
      if (isLocalOrPrivateHost(host)) {
        errors.push(`${UNLOCK_API_BASE_ENV} 不能指向本机 / 内网地址（${host}）`);
      }
      if (PROTECTED_SITE_HOSTS.includes(host) || host === site.host || parsed.origin === site.origin) {
        errors.push(
          `${UNLOCK_API_BASE_ENV} 不能指向主站静态站点 ${parsed.origin}（兑换接口必须使用独立 Worker 地址）`
        );
      }
      unlockBase = canonical;
    }
  }

  // 主站收款变量只用于对照告警，绝不改写
  const rawMain = env[MAIN_PAYMENT_API_BASE_ENV];
  const mainBase =
    typeof rawMain === 'string' ? rawMain.trim().replace(/\/+$/, '') : '';
  // 同域共享 Worker：主站收款地址或主站兑换地址与商店 API 根地址完全一致（后端为同一 Worker，按路径隔离）
  const sharedWorkerDomain = Boolean(
    apiBase &&
      ((mainBase && apiBase === mainBase) || (unlockBase && apiBase === unlockBase))
  );
  if (apiBase && mainBase) {
    if (apiBase === mainBase) {
      warnings.push(
        `${STORE_API_BASE_ENV} 与主站 ${MAIN_PAYMENT_API_BASE_ENV} 相同；请确认后端为同一 Worker 且新旧端点按路径隔离，主站变量保持不变（同域共享 Worker 模式将额外核对主站 JS 不含商店专属路径/配置标记与 /api/orders、/api/redeem 引用）`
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
  if (apiBase && unlockBase && apiBase === unlockBase) {
    warnings.push(
      `${UNLOCK_API_BASE_ENV} 与 ${STORE_API_BASE_ENV} 相同；按同域共享 Worker 模式校验主站产物不含商店专属路径/配置标记`
    );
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
      mainBase,
      unlockBase,
      hasUnlockBase: Boolean(unlockBase),
      sharedWorkerDomain,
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
 * - 主站页面（/store/ 之外）及其递归引用的 JS 不得包含商店 API 地址（跨域隔离）；
 * - 同域共享 Worker（mainBase / unlockBase 与 apiBase 相同）时，允许共享根地址出现在主站产物，
 *   但仍严格禁止商店专属标记进入主站 HTML / 递归 JS 依赖图，且主站产物必须引用
 *   /api/orders/ 与 V1 合法鉴权入口（/v1/auth/login 或 cli.quceku.app）；
 * - 在线收款开启时，商店产物必须实际引用 PUBLIC_STORE_API_BASE；
 * - 在线收款关闭（默认）时，商店产物不得出现显式启用标记。
 *
 * @param {{ distDir: string, config: { apiBase: string, onlineEnabled: boolean, mainBase?: string, unlockBase?: string, sharedWorkerDomain?: boolean } }} params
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
    sharedWorkerDomain: false,
    storeSpecificMarkersInMain: [],
    mainReferencesOrdersApi: false,
    mainReferencesAuthEntry: false,
    mainReferencesRedeemApi: false,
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

  const normalizeBase = (value) =>
    typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';
  const storeApiBase = normalizeBase(config.apiBase || '');
  const configMainBase = normalizeBase(config.mainBase);
  const configUnlockBase = normalizeBase(config.unlockBase);
  // 同域共享 Worker：显式标记优先，兼容调用方只传 mainBase / unlockBase 的场景
  const sharedWorkerDomain =
    config.sharedWorkerDomain !== undefined
      ? Boolean(config.sharedWorkerDomain)
      : Boolean(
          storeApiBase &&
            ((configMainBase && storeApiBase === configMainBase) ||
              (configUnlockBase && storeApiBase === configUnlockBase))
        );
  stats.sharedWorkerDomain = sharedWorkerDomain;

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
  const mainCorpusParts = [];
  // 主站文件（页面 + 递归引用的 JS）公共检查：
  // 1) 跨域隔离（非同域共享 Worker）时，商店 API 根地址绝不允许出现在主站产物；
  // 2) 无论是否同域共享，商店专属路径 / 配置标记都绝不允许进入主站产物；
  // 3) 非 data-store-online-enabled 形式的启用标记（如编译出的 true 开关常量）同样禁止。
  const checkMainContent = (kind, rel, content) => {
    mainCorpusParts.push(content);
    if (!sharedWorkerDomain && storeApiBase && content.includes(storeApiBase)) {
      stats.storeApiBaseLeakedToMain = true;
      errors.push(`${kind} ${rel} 出现商店 API 地址 ${storeApiBase}，疑似串主站`);
    }
    let hasDataAttrMarker = false;
    for (const marker of STORE_SPECIFIC_MARKERS) {
      if (marker.test(content)) {
        if (marker.label === 'data-store-online-enabled') hasDataAttrMarker = true;
        stats.storeSpecificMarkersInMain.push(`${rel}:${marker.label}`);
        errors.push(`${kind} ${rel} 出现商店专属标记 ${marker.label}，疑似串主站`);
      }
    }
    if (!hasDataAttrMarker && STORE_ONLINE_ENABLED_MARKER_RE.test(content)) {
      errors.push(`${kind} ${rel} 出现商店在线收款启用标记，疑似串主站`);
    }
  };

  for (const rel of mainHtmlFiles) {
    checkMainContent('主站页面', rel, readFile(rel));
  }
  for (const rel of mainAssets) {
    stats.mainAssetsChecked += 1;
    checkMainContent('主站页面引用的脚本', rel, readFile(rel));
  }

  const mainCorpus = mainCorpusParts.join('\n');
  stats.mainReferencesOrdersApi = mainCorpus.includes('/api/orders/');
  stats.mainReferencesAuthEntry =
    mainCorpus.includes('/v1/auth/login') || mainCorpus.includes('cli.quceku.app');
  stats.mainReferencesRedeemApi = mainCorpus.includes('/api/redeem');
  if (sharedWorkerDomain) {
    if (!stats.mainReferencesOrdersApi) {
      errors.push(
        `同域共享 Worker 模式下主站构建产物未引用 /api/orders/（主站收款接口缺失或 PUBLIC_PAYMENT_API_BASE 未正确注入）`
      );
    }
    if (!stats.mainReferencesAuthEntry) {
      errors.push(
        `同域共享 Worker 模式下主站构建产物未引用 V1 合法鉴权入口（/v1/auth/login 或 cli.quceku.app）`
      );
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
  const hasShopRefresh =
    /<meta[^>]*http-equiv=["']refresh["'][^>]*content=["'][^"']*https:\/\/shop\.quceku\.app\/[^"']*["']/i.test(
      storeIndexContent
    ) ||
    /<meta[^>]*content=["'][^"']*https:\/\/shop\.quceku\.app\/[^"']*["'][^>]*http-equiv=["']refresh["']/i.test(
      storeIndexContent
    );
  const hasShopCanonical =
    /<link[^>]*rel=["']canonical["'][^>]*href=["']https:\/\/shop\.quceku\.app\/["']/i.test(
      storeIndexContent
    ) ||
    /<link[^>]*href=["']https:\/\/shop\.quceku\.app\/["'][^>]*rel=["']canonical["']/i.test(
      storeIndexContent
    );
  const isExternalShopRedirect = hasShopRefresh && hasShopCanonical && storeAssets.size === 0;
  stats.storeIsExternalRedirect = isExternalShopRedirect;

  const storePageHasBase = Boolean(storeApiBase) && storeIndexContent.includes(storeApiBase);
  const storeBundleHasBase =
    Boolean(storeApiBase) && storeAssetSelfContained.includes(storeApiBase);
  stats.storeApiBaseInStorePage = storePageHasBase || storeBundleHasBase;

  if (isExternalShopRedirect) {
    if (STORE_ONLINE_ENABLED_MARKER_RE.test(storeAssetSelfContained)) {
      errors.push('商店跳转页不应包含旧版内联在线收款启用标记');
    }
  } else {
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
    hasMembershipCodesMigration: false,
    hasCatalogPromoMigration: false,
    hasContactLookupMigration: false,
    hasSpuMultiSkuMigration: false,
    hasUpstreamNotifyMigration: false,
    hasAccountsCartMigration: false,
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
    for (const required of [
      '0001_store_core.sql',
      '0002_manual_trade_no_unique.sql',
      '0003_membership_codes.sql',
      '0004_store_catalog_promo.sql',
      '0005_store_contact_lookup_and_terms.sql',
    ]) {
      if (!sqlFiles.includes(required)) {
        errors.push(
          `商店 Worker 缺少迁移文件 ${required}（需同时具备 0001 基础表、0002 人工流水唯一索引、0003 主站会员卡密表、0004 动态商品/优惠券/设置表与 0005 订单查单凭据/条款表）`
        );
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
    const membershipSql = sqlFiles.includes('0003_membership_codes.sql')
      ? fs.readFileSync(path.join(migrationsDir, '0003_membership_codes.sql'), 'utf8')
      : '';
    const hasMembershipTable = /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+membership_codes\b/i.test(
      membershipSql
    );
    const hasMembershipOrderUnique = /CREATE\s+UNIQUE\s+INDEX[\s\S]*?\bON\s+membership_codes\s*\(\s*order_id\s*\)/i.test(
      membershipSql
    );
    stats.hasMembershipCodesMigration = hasMembershipTable && hasMembershipOrderUnique;
    if (sqlFiles.includes('0003_membership_codes.sql') && !hasMembershipTable) {
      errors.push('0003_membership_codes.sql 缺少 membership_codes 表定义（幂等 IF NOT EXISTS）');
    }
    if (sqlFiles.includes('0003_membership_codes.sql') && !hasMembershipOrderUnique) {
      errors.push('0003_membership_codes.sql 缺少 order_id 唯一索引（一单一码、并发签名幂等兜底）');
    }
    const promoSql = sqlFiles.includes('0004_store_catalog_promo.sql')
      ? fs.readFileSync(path.join(migrationsDir, '0004_store_catalog_promo.sql'), 'utf8')
      : '';
    const requiredPromoTables = [
      'store_products',
      'store_coupons',
      'store_settings',
      'store_order_meta',
      'store_product_overrides',
    ];
    const missingPromoTables = requiredPromoTables.filter(
      (table) =>
        !new RegExp(`CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+${table}\\b`, 'i').test(promoSql)
    );
    stats.hasCatalogPromoMigration =
      sqlFiles.includes('0004_store_catalog_promo.sql') && missingPromoTables.length === 0;
    if (sqlFiles.includes('0004_store_catalog_promo.sql') && missingPromoTables.length > 0) {
      errors.push(
        `0004_store_catalog_promo.sql 缺少幂等建表（CREATE TABLE IF NOT EXISTS）：${missingPromoTables.join(', ')}`
      );
    }
    const contactLookupSql = sqlFiles.includes('0005_store_contact_lookup_and_terms.sql')
      ? fs.readFileSync(path.join(migrationsDir, '0005_store_contact_lookup_and_terms.sql'), 'utf8')
      : '';
    const hasOrderAccessTable =
      /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+store_order_access\b/i.test(contactLookupSql);
    const hasOrderAccessContactIndex =
      /CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS[\s\S]*?\bON\s+store_order_access\s*\(\s*buyer_contact_norm\b/i.test(
        contactLookupSql
      );
    stats.hasContactLookupMigration =
      sqlFiles.includes('0005_store_contact_lookup_and_terms.sql') &&
      hasOrderAccessTable &&
      hasOrderAccessContactIndex;
    if (sqlFiles.includes('0005_store_contact_lookup_and_terms.sql') && !hasOrderAccessTable) {
      errors.push(
        '0005_store_contact_lookup_and_terms.sql 缺少幂等建表（CREATE TABLE IF NOT EXISTS）：store_order_access'
      );
    }
    if (
      sqlFiles.includes('0005_store_contact_lookup_and_terms.sql') &&
      !hasOrderAccessContactIndex
    ) {
      errors.push(
        '0005_store_contact_lookup_and_terms.sql 缺少 buyer_contact_norm 幂等索引（CREATE INDEX IF NOT EXISTS ... ON store_order_access(buyer_contact_norm, ...)）'
      );
    }
    const v2SqlPath = path.join(migrationsDir, '0010_store_accounts_cart.sql');
    if (sqlFiles.includes('0010_store_accounts_cart.sql')) {
      const v2Sql = fs.readFileSync(v2SqlPath, 'utf8').replace(/--[^\n]*/g, '');
      const requiredV2Tables = [
        'store_users',
        'store_sessions',
        'store_email_codes',
        'store_cart_items',
        'store_order_items',
        'store_product_content',
        'store_tutorials',
      ];
      const missingV2Tables = requiredV2Tables.filter(
        (table) =>
          !new RegExp(`CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+${table}\\b`, 'i').test(v2Sql)
      );
      const requiredV2Columns = [
        ['store_products', 'purchase_mode'],
        ['store_products', 'delivery_label'],
        ['store_products', 'tutorial_slug'],
        ['store_order_access', 'user_id'],
        ['store_order_access', 'claim_source'],
        ['store_order_access', 'claimed_at'],
        ['store_orders', 'item_count'],
        ['store_orders', 'checkout_source'],
      ];
      const missingV2Columns = requiredV2Columns.filter(
        ([table, column]) =>
          !new RegExp(`ALTER\\s+TABLE\\s+${table}\\s+ADD\\s+COLUMN\\s+${column}\\b`, 'i').test(v2Sql)
      );
      stats.hasAccountsCartMigration =
        missingV2Tables.length === 0 && missingV2Columns.length === 0;
      if (missingV2Tables.length) {
        errors.push(
          `0010_store_accounts_cart.sql 缺少幂等建表（CREATE TABLE IF NOT EXISTS）：${missingV2Tables.join(', ')}`
        );
      }
      if (missingV2Columns.length) {
        errors.push(
          `0010_store_accounts_cart.sql 缺少新增列（ALTER TABLE ... ADD COLUMN）：${missingV2Columns
            .map(([table, column]) => `${table}.${column}`)
            .join(', ')}`
        );
      }
    }
    const spuSql = sqlFiles.includes('0007_spu_multi_sku.sql')
      ? fs.readFileSync(path.join(migrationsDir, '0007_spu_multi_sku.sql'), 'utf8')
      : '';
    const spuSqlNoComments = spuSql.replace(/--[^\n]*/g, '');
    const hasSpuGroupsTable = /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+store_spu_groups\b/i.test(
      spuSqlNoComments
    );
    const hasSkuSpuMapTable = /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+store_sku_spu_map\b/i.test(
      spuSqlNoComments
    );
    const hasSkuSpuMapIndex =
      /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_store_sku_spu_map_spu\b[\s\S]*?\bON\s+store_sku_spu_map\s*\(\s*spu_id\s*,\s*spec_sort_order\s*,\s*sku_id\s*\)/i.test(
        spuSqlNoComments
      );
    const hasSpuDestructiveSql =
      /\bALTER\s+TABLE\b|\bDROP\s+TABLE\b|\bDROP\s+INDEX\b|\bDELETE\s+FROM\b|\bTRUNCATE\b/i.test(
        spuSqlNoComments
      );
    stats.hasSpuMultiSkuMigration =
      sqlFiles.includes('0007_spu_multi_sku.sql') &&
      hasSpuGroupsTable &&
      hasSkuSpuMapTable &&
      hasSkuSpuMapIndex &&
      !hasSpuDestructiveSql;
    if (sqlFiles.includes('0007_spu_multi_sku.sql')) {
      if (!hasSpuGroupsTable || !hasSkuSpuMapTable) {
        errors.push(
          '0007_spu_multi_sku.sql 缺少幂等建表（CREATE TABLE IF NOT EXISTS）：store_spu_groups / store_sku_spu_map'
        );
      }
      if (!hasSkuSpuMapIndex) {
        errors.push(
          '0007_spu_multi_sku.sql 缺少幂等索引 idx_store_sku_spu_map_spu（CREATE INDEX IF NOT EXISTS ... ON store_sku_spu_map(spu_id, spec_sort_order, sku_id)）'
        );
      }
      if (hasSpuDestructiveSql) {
        errors.push('0007_spu_multi_sku.sql 不允许包含 ALTER TABLE / DROP / DELETE 等破坏性或非幂等语句');
      }
    }
    const upstreamSql = sqlFiles.includes('0008_upstream_sourcing_and_feishu_notify.sql')
      ? fs.readFileSync(
          path.join(migrationsDir, '0008_upstream_sourcing_and_feishu_notify.sql'),
          'utf8'
        )
      : '';
    const upstreamSqlNoComments = upstreamSql.replace(/--[^\n]*/g, '');
    const hasSkuSourcingTable =
      /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+store_sku_sourcing\b/i.test(upstreamSqlNoComments);
    const hasNotifyLogsTable =
      /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+store_notify_logs\b/i.test(upstreamSqlNoComments);
    const hasNotifyLogsIndex =
      /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_store_notify_logs_created\b[\s\S]*?\bON\s+store_notify_logs\s*\(\s*created_at\s+DESC\s*\)/i.test(
        upstreamSqlNoComments
      );
    const hasUpstreamDestructiveSql =
      /\bALTER\s+TABLE\b|\bDROP\s+TABLE\b|\bDROP\s+INDEX\b|\bDELETE\s+FROM\b|\bTRUNCATE\b/i.test(
        upstreamSqlNoComments
      );
    stats.hasUpstreamNotifyMigration =
      sqlFiles.includes('0008_upstream_sourcing_and_feishu_notify.sql') &&
      hasSkuSourcingTable &&
      hasNotifyLogsTable &&
      hasNotifyLogsIndex &&
      !hasUpstreamDestructiveSql;
    if (sqlFiles.includes('0008_upstream_sourcing_and_feishu_notify.sql')) {
      if (!hasSkuSourcingTable || !hasNotifyLogsTable) {
        errors.push(
          '0008_upstream_sourcing_and_feishu_notify.sql 缺少幂等建表（CREATE TABLE IF NOT EXISTS）：store_sku_sourcing / store_notify_logs'
        );
      }
      if (!hasNotifyLogsIndex) {
        errors.push(
          '0008_upstream_sourcing_and_feishu_notify.sql 缺少幂等索引 idx_store_notify_logs_created（CREATE INDEX IF NOT EXISTS ... ON store_notify_logs(created_at DESC)）'
        );
      }
      if (hasUpstreamDestructiveSql) {
        errors.push('0008_upstream_sourcing_and_feishu_notify.sql 不允许包含 ALTER TABLE / DROP / DELETE 等破坏性或非幂等语句');
      }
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
    const expectedOrigin = PRODUCTION_SITE_ORIGIN;
    const expectedOriginHint = `${PRODUCTION_SITE_ORIGIN}" 或 "${PRODUCTION_ALLOWED_ORIGINS.join(',')}`;
    stats.returnConfig = {
      publicSiteUrl: vars.get('PUBLIC_SITE_URL') ?? '',
      allowedOrigins: vars.get('ALLOWED_ORIGINS') ?? '',
      allowedReturnOrigins: vars.get('ALLOWED_RETURN_ORIGINS') ?? '',
    };
    let returnConfigOk = true;
    if (!vars.has('PUBLIC_SITE_URL')) {
      errors.push(
        `生产模板 wrangler.toml 缺少生产回跳配置 PUBLIC_SITE_URL="${expectedOrigin}"（须显式设置，不得依赖内置默认或被注释）`
      );
      returnConfigOk = false;
    } else if (vars.get('PUBLIC_SITE_URL') !== expectedOrigin) {
      errors.push(
        `生产模板 wrangler.toml 的 PUBLIC_SITE_URL 必须为 "${expectedOrigin}"（当前 "${vars.get('PUBLIC_SITE_URL')}"）；不得放宽到其它来源、通配符或非 https://quceku.app 地址`
      );
      returnConfigOk = false;
    }
    for (const key of ['ALLOWED_ORIGINS', 'ALLOWED_RETURN_ORIGINS']) {
      if (!vars.has(key)) {
        errors.push(
          `生产模板 wrangler.toml 缺少生产回跳配置 ${key}="${expectedOrigin}"（须显式设置，不得依赖内置默认或被注释）`
        );
        returnConfigOk = false;
        continue;
      }
      const validated = validateProductionOriginList(vars.get(key));
      if (!validated.ok) {
        errors.push(
          `生产模板 wrangler.toml 的 ${key} 必须为 "${expectedOriginHint}"（仅允许白名单内 https 来源，禁止通配符、http、带路径或其它域；当前 "${vars.get(key)}"：${validated.error}）`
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
