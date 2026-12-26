import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { formatBeijingCompact, formatBeijingIso } from './time.js';
import type {
  ColumnMapsStore,
  LocalFolderEntry,
  PreferencesStore,
  QucekuAuth,
  QucekuConfig,
  SnapshotSummary,
  ThresholdsStore,
} from './types.js';

export const ARCHIVE_SCHEMA_VERSION = '1.0.0';
export const DEFAULT_API_BASE_URL = 'https://cli.quceku.app';
export const DEFAULT_BRIEF_SOURCE_URL = 'https://quceku.app/data/briefs.json';

export interface ArchivePaths {
  homeDir: string;
  root: string;
  configFile: string;
  authFile: string;
  profileDir: string;
  columnMapsFile: string;
  thresholdsFile: string;
  preferencesFile: string;
  snapshotsDir: string;
  proPackagesDir: string;
  libraryDir: string;
  libraryIndexFile: string;
  pmDir: string;
  pmStoreDir: string;
  graphsDir: string;
  toolsWhitelistFile: string;
}

export function resolveHomeDir(): string {
  return resolve(process.env.HOME || process.env.USERPROFILE || homedir());
}

export function getArchivePaths(overrideRoot?: string): ArchivePaths {
  const homeDir = resolveHomeDir();
  const root = resolve(overrideRoot || process.env.QUCEKU_HOME || join(homeDir, '.quceku'));
  const profileDir = join(root, 'profile');
  const libraryDir = join(root, 'library');
  const pmDir = join(root, 'pm');
  return {
    homeDir,
    root,
    configFile: join(root, 'config.json'),
    authFile: join(root, 'auth.json'),
    profileDir,
    columnMapsFile: join(profileDir, 'column-maps.json'),
    thresholdsFile: join(profileDir, 'thresholds.json'),
    preferencesFile: join(profileDir, 'preferences.json'),
    snapshotsDir: join(root, 'snapshots'),
    proPackagesDir: join(root, 'pro-packages'),
    libraryDir,
    libraryIndexFile: join(libraryDir, 'index.json'),
    pmDir,
    pmStoreDir: join(pmDir, 'store'),
    graphsDir: join(root, 'graphs'),
    toolsWhitelistFile: join(root, 'tools-whitelist.json'),
  };
}

function nowIso(): string {
  return formatBeijingIso();
}

const LOCK_SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

function sleepSyncMs(ms: number): void {
  try {
    Atomics.wait(LOCK_SLEEP_BUF, 0, 0, Math.max(1, ms));
  } catch {
    const end = Date.now() + Math.max(1, ms);
    while (Date.now() < end) {
      // fallback wait
    }
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ESRCH') return false;
    // EPERM or other non-ESRCH error means the process exists or cannot be confirmed dead
    return true;
  }
}

export function withFileLock<T>(
  lockFilePath: string,
  fn: () => T,
  options?: { staleMs?: number; maxAttempts?: number; retryDelayMs?: number },
): T {
  const staleMs = options?.staleMs ?? 15_000;
  const maxAttempts = options?.maxAttempts ?? 40;
  const retryDelayMs = options?.retryDelayMs ?? 15;
  mkdirSync(dirname(lockFilePath), { recursive: true });

  const ownerToken = `${process.pid}:${Date.now()}:${randomBytes(8).toString('hex')}`;
  let acquired = false;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    let fd: number | null = null;
    try {
      fd = openSync(lockFilePath, 'wx');
      writeSync(fd, ownerToken, 0, 'utf8');
      closeSync(fd);
      fd = null;
      acquired = true;
      break;
    } catch (err) {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          // ignore
        }
      }
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EEXIST') throw err;
      try {
        const st = statSync(lockFilePath);
        if (Date.now() - st.mtimeMs > staleMs) {
          const staleOwner = readFileSync(lockFilePath, 'utf8').trim();
          const pidMatch = /^(\d+):/.exec(staleOwner);
          const holderPid = pidMatch ? Number.parseInt(pidMatch[1], 10) : Number.NaN;
          // Never unlink an expired lock while its holder PID is still alive
          if (!Number.isInteger(holderPid) || !isPidAlive(holderPid)) {
            // Re-verify lock content hasn't changed before unlinking
            const currentCheck = readFileSync(lockFilePath, 'utf8').trim();
            if (currentCheck === staleOwner) {
              unlinkSync(lockFilePath);
              continue;
            }
          }
        }
      } catch {
        continue;
      }
      sleepSyncMs(retryDelayMs);
    }
  }

  if (!acquired) {
    throw new Error(`无法获取本机文件写锁（${lockFilePath}），请稍后重试。`);
  }

  try {
    return fn();
  } finally {
    try {
      if (existsSync(lockFilePath)) {
        const currentOwner = readFileSync(lockFilePath, 'utf8').trim();
        if (currentOwner === ownerToken) {
          unlinkSync(lockFilePath);
        }
      }
    } catch {
      // ignore unlock races
    }
  }
}

export function readJsonFile<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function readJsonFileStrictChecked<T>(
  filePath: string,
): { exists: false } | { exists: true; data: T } {
  let rawText: string;
  try {
    rawText = readFileSync(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { exists: false };
    }
    throw err;
  }
  try {
    return { exists: true, data: JSON.parse(rawText) as T };
  } catch (err) {
    throw new Error(
      `本机数据文件 JSON 已损坏，已停止读写并保留原件以防覆盖破坏历史数据：${filePath}（${err instanceof Error ? err.message : String(err)}）`,
    );
  }
}

export function readJsonFileStrict<T>(filePath: string): T | null {
  const res = readJsonFileStrictChecked<T>(filePath);
  return res.exists ? res.data : null;
}

export function writeFileAtomic(
  filePath: string,
  content: string,
  mode?: number,
  deps?: { renameImpl?: (oldPath: string, newPath: string) => void },
): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(dir, `.tmp-${process.pid}-${randomBytes(6).toString('hex')}`);
  const doRename = deps?.renameImpl || renameSync;

  try {
    writeFileSync(tmpPath, content, 'utf8');
    if (mode !== undefined) {
      try {
        chmodSync(tmpPath, mode);
      } catch {
        // Windows NTFS may ignore POSIX mode bits; best effort only.
      }
    }

    let lastErr: unknown;
    let renamed = false;
    const maxRenameAttempts = deps?.renameImpl ? 1 : 5;
    for (let attempt = 0; attempt < maxRenameAttempts; attempt += 1) {
      try {
        doRename(tmpPath, filePath);
        renamed = true;
        break;
      } catch (err) {
        lastErr = err;
        const code = (err as NodeJS.ErrnoException)?.code;
        if (attempt + 1 < maxRenameAttempts && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
          sleepSyncMs(20 * (attempt + 1));
          continue;
        }
        break;
      }
    }

    if (!renamed) {
      throw new Error(
        `原子替换文件失败，已保留原文件未做截断覆盖：${filePath}（${lastErr instanceof Error ? lastErr.message : String(lastErr)}）`,
      );
    }

    if (mode !== undefined) {
      try {
        chmodSync(filePath, mode);
      } catch {
        // best effort
      }
    }
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

export function writeJsonFile(filePath: string, data: unknown, mode?: number): void {
  writeFileAtomic(filePath, `${JSON.stringify(data, null, 2)}\n`, mode);
}

export function defaultConfig(): QucekuConfig {
  return {
    schema_version: ARCHIVE_SCHEMA_VERSION,
    default_view: '淘天日常经营',
    brief_source_url: DEFAULT_BRIEF_SOURCE_URL,
    api_base_url: DEFAULT_API_BASE_URL,
    local_folders: [],
    updated_at: nowIso(),
  };
}

export function defaultColumnMaps(): ColumnMapsStore {
  return {
    schema_version: ARCHIVE_SCHEMA_VERSION,
    maps: {},
    updated_at: nowIso(),
  };
}

export function defaultThresholds(): ThresholdsStore {
  return {
    schema_version: ARCHIVE_SCHEMA_VERSION,
    min_margin_rate: 0.2,
    max_return_rate: 0.14,
    min_pxi_score: 4.78,
    sku_min_price: {},
    updated_at: nowIso(),
  };
}

export function defaultPreferences(): PreferencesStore {
  return {
    schema_version: ARCHIVE_SCHEMA_VERSION,
    useful_topics: [],
    ignored_topics: [],
    useful_brief_ids: [],
    ignored_brief_ids: [],
    saved_weapons: [],
    alt_directions: [],
    updated_at: nowIso(),
  };
}

function ensureArchiveDirs(overrideRoot?: string): ArchivePaths {
  const paths = getArchivePaths(overrideRoot);
  mkdirSync(paths.root, { recursive: true });
  mkdirSync(paths.profileDir, { recursive: true });
  mkdirSync(paths.snapshotsDir, { recursive: true });
  mkdirSync(paths.proPackagesDir, { recursive: true });
  mkdirSync(paths.libraryDir, { recursive: true });
  mkdirSync(paths.pmStoreDir, { recursive: true });
  mkdirSync(paths.graphsDir, { recursive: true });
  return paths;
}

function ensureConfigInitializedLocked(paths: ArchivePaths): void {
  withFileLock(join(paths.root, '.config.lock'), () => {
    const res = readJsonFileStrictChecked<unknown>(paths.configFile);
    if (!res.exists) {
      writeJsonFile(paths.configFile, defaultConfig());
    }
  });
}

/**
 * Ensures ~/.quceku/ structure exists WITHOUT overwriting any existing user profile, snapshot, library, or pm store.
 */
export function ensureArchive(overrideRoot?: string): ArchivePaths {
  const paths = ensureArchiveDirs(overrideRoot);

  ensureConfigInitializedLocked(paths);
  if (!existsSync(paths.columnMapsFile)) {
    withFileLock(join(paths.profileDir, '.column-maps.lock'), () => {
      const res = readJsonFileStrictChecked<unknown>(paths.columnMapsFile);
      if (!res.exists) writeJsonFile(paths.columnMapsFile, defaultColumnMaps());
    });
  }
  if (!existsSync(paths.thresholdsFile)) {
    withFileLock(join(paths.profileDir, '.thresholds.lock'), () => {
      const res = readJsonFileStrictChecked<unknown>(paths.thresholdsFile);
      if (!res.exists) writeJsonFile(paths.thresholdsFile, defaultThresholds());
    });
  }
  if (!existsSync(paths.preferencesFile)) {
    withFileLock(join(paths.profileDir, '.preferences.lock'), () => {
      const res = readJsonFileStrictChecked<unknown>(paths.preferencesFile);
      if (!res.exists) writeJsonFile(paths.preferencesFile, defaultPreferences());
    });
  }
  return paths;
}

export function readConfig(overrideRoot?: string): QucekuConfig {
  const paths = ensureArchive(overrideRoot);
  const raw = readJsonFile<Partial<QucekuConfig>>(paths.configFile) || {};
  const localFolders: LocalFolderEntry[] = Array.isArray(raw.local_folders)
    ? raw.local_folders.filter(
        (entry): entry is LocalFolderEntry =>
          Boolean(entry && typeof entry === 'object' && typeof entry.path === 'string' && entry.path.trim().length > 0),
      )
    : [];
  return {
    ...defaultConfig(),
    ...raw,
    local_folders: localFolders,
  };
}

export function saveConfig(next: Partial<QucekuConfig>, overrideRoot?: string): QucekuConfig {
  const paths = ensureArchiveDirs(overrideRoot);
  return withFileLock(join(paths.root, '.config.lock'), () => {
    const res = readJsonFileStrictChecked<unknown>(paths.configFile);
    let current: QucekuConfig;
    if (!res.exists) {
      current = defaultConfig();
    } else {
      const raw = res.data as Partial<QucekuConfig> | null;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error(`本机配置文件结构异常（顶层非 JSON 对象），已拒绝覆盖：${paths.configFile}`);
      }
      if (raw.local_folders !== undefined && !Array.isArray(raw.local_folders)) {
        throw new Error(`本机配置文件结构异常（local_folders 必须为数组），已拒绝覆盖：${paths.configFile}`);
      }
      current = {
        ...defaultConfig(),
        ...raw,
        local_folders: raw.local_folders ?? [],
      };
    }
    if (next.local_folders !== undefined && !Array.isArray(next.local_folders)) {
      throw new Error(`待写入的配置结构异常（local_folders 必须为数组），已拒绝写入：${paths.configFile}`);
    }
    const merged: QucekuConfig = {
      ...current,
      ...next,
      schema_version: ARCHIVE_SCHEMA_VERSION,
      updated_at: nowIso(),
    };
    writeJsonFile(paths.configFile, merged);
    return merged;
  });
}

export function readAuth(overrideRoot?: string): QucekuAuth | null {
  const paths = getArchivePaths(overrideRoot);
  return readJsonFile<QucekuAuth>(paths.authFile);
}

export function saveAuth(
  auth: {
    token: string;
    token_type: 'Bearer';
    api_base_url: string;
    tier: string;
    tail?: string;
    key_tail?: string;
    token_expires_at?: string;
    expires_at: string | null;
  },
  overrideRoot?: string,
): QucekuAuth {
  const paths = ensureArchive(overrideRoot);
  const resolvedTail = auth.tail || auth.key_tail || '****';
  const payload: QucekuAuth = {
    schema_version: ARCHIVE_SCHEMA_VERSION,
    token: auth.token,
    token_type: auth.token_type,
    api_base_url: auth.api_base_url,
    tier: auth.tier,
    tail: resolvedTail,
    key_tail: resolvedTail,
    token_expires_at: auth.token_expires_at || auth.expires_at || '',
    expires_at: auth.expires_at,
    saved_at: nowIso(),
  };
  writeJsonFile(paths.authFile, payload, 0o600);
  return payload;
}

export function readColumnMaps(overrideRoot?: string): ColumnMapsStore {
  const paths = ensureArchive(overrideRoot);
  return readJsonFile<ColumnMapsStore>(paths.columnMapsFile) || defaultColumnMaps();
}

export function saveColumnMap(engine: string, map: Record<string, string>, overrideRoot?: string): ColumnMapsStore {
  const paths = ensureArchive(overrideRoot);
  return withFileLock(join(paths.profileDir, '.column-maps.lock'), () => {
    const store = readJsonFileStrict<ColumnMapsStore>(paths.columnMapsFile) || defaultColumnMaps();
    store.maps[engine] = { ...(store.maps[engine] || {}), ...map };
    store.updated_at = nowIso();
    writeJsonFile(paths.columnMapsFile, store);
    return store;
  });
}

export function readThresholds(overrideRoot?: string): ThresholdsStore {
  const paths = ensureArchive(overrideRoot);
  const raw = readJsonFile<Partial<ThresholdsStore>>(paths.thresholdsFile) || {};
  const defaults = defaultThresholds();
  return {
    schema_version: ARCHIVE_SCHEMA_VERSION,
    min_margin_rate: typeof raw.min_margin_rate === 'number' ? raw.min_margin_rate : defaults.min_margin_rate,
    max_return_rate: typeof raw.max_return_rate === 'number' ? raw.max_return_rate : defaults.max_return_rate,
    min_pxi_score: typeof raw.min_pxi_score === 'number' ? raw.min_pxi_score : defaults.min_pxi_score,
    sku_min_price: raw.sku_min_price && typeof raw.sku_min_price === 'object' ? raw.sku_min_price : {},
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : defaults.updated_at,
  };
}

export function saveThresholds(next: Partial<ThresholdsStore>, overrideRoot?: string): ThresholdsStore {
  const paths = ensureArchive(overrideRoot);
  return withFileLock(join(paths.profileDir, '.thresholds.lock'), () => {
    const raw = readJsonFileStrict<Partial<ThresholdsStore>>(paths.thresholdsFile) || {};
    const defaults = defaultThresholds();
    const current: ThresholdsStore = {
      schema_version: ARCHIVE_SCHEMA_VERSION,
      min_margin_rate: typeof raw.min_margin_rate === 'number' ? raw.min_margin_rate : defaults.min_margin_rate,
      max_return_rate: typeof raw.max_return_rate === 'number' ? raw.max_return_rate : defaults.max_return_rate,
      min_pxi_score: typeof raw.min_pxi_score === 'number' ? raw.min_pxi_score : defaults.min_pxi_score,
      sku_min_price: raw.sku_min_price && typeof raw.sku_min_price === 'object' ? raw.sku_min_price : {},
      updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : defaults.updated_at,
    };
    const merged: ThresholdsStore = {
      ...current,
      ...next,
      sku_min_price: { ...current.sku_min_price, ...(next.sku_min_price || {}) },
      schema_version: ARCHIVE_SCHEMA_VERSION,
      updated_at: nowIso(),
    };
    writeJsonFile(paths.thresholdsFile, merged);
    return merged;
  });
}

export function readPreferences(overrideRoot?: string): PreferencesStore {
  const paths = ensureArchive(overrideRoot);
  const raw = readJsonFile<Partial<PreferencesStore>>(paths.preferencesFile) || {};
  return {
    schema_version: ARCHIVE_SCHEMA_VERSION,
    useful_topics: Array.isArray(raw.useful_topics) ? raw.useful_topics : [],
    ignored_topics: Array.isArray(raw.ignored_topics) ? raw.ignored_topics : [],
    useful_brief_ids: Array.isArray(raw.useful_brief_ids) ? raw.useful_brief_ids : [],
    ignored_brief_ids: Array.isArray(raw.ignored_brief_ids) ? raw.ignored_brief_ids : [],
    saved_weapons: Array.isArray(raw.saved_weapons) ? raw.saved_weapons : [],
    alt_directions: Array.isArray(raw.alt_directions) ? raw.alt_directions : [],
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : nowIso(),
  };
}

export function savePreferences(store: PreferencesStore, overrideRoot?: string): PreferencesStore {
  const paths = ensureArchive(overrideRoot);
  return withFileLock(join(paths.profileDir, '.preferences.lock'), () => {
    // Fail-closed if existing preferences file is corrupted JSON
    readJsonFileStrict<Partial<PreferencesStore>>(paths.preferencesFile);
    const next: PreferencesStore = { ...store, schema_version: ARCHIVE_SCHEMA_VERSION, updated_at: nowIso() };
    writeJsonFile(paths.preferencesFile, next);
    return next;
  });
}

export function saveSnapshot(
  summary: Omit<SnapshotSummary, 'id' | 'html_file'>,
  htmlContent: string,
  overrideRoot?: string,
): { summary: SnapshotSummary; htmlPath: string; summaryPath: string } {
  const paths = ensureArchive(overrideRoot);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const id = `${stamp}_${summary.engine}`;
  const htmlFile = `${id}.html`;
  const htmlPath = join(paths.snapshotsDir, htmlFile);
  const summaryPath = join(paths.snapshotsDir, `${id}.summary.json`);
  const record: SnapshotSummary = {
    ...summary,
    id,
    html_file: htmlFile,
  };
  writeFileSync(htmlPath, htmlContent, 'utf8');
  writeJsonFile(summaryPath, record);
  return { summary: record, htmlPath, summaryPath };
}

export function listSnapshots(overrideRoot?: string): SnapshotSummary[] {
  const paths = ensureArchive(overrideRoot);
  if (!existsSync(paths.snapshotsDir)) return [];
  const files = readdirSync(paths.snapshotsDir)
    .filter((name) => name.endsWith('.summary.json'))
    .sort()
    .reverse();
  const items: SnapshotSummary[] = [];
  for (const name of files) {
    const parsed = readJsonFile<SnapshotSummary>(join(paths.snapshotsDir, name));
    if (parsed) items.push(parsed);
  }
  return items;
}

export function maskSecretTail(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return '****';
  if (trimmed.length <= 4) return '****';
  return `****${trimmed.slice(-4)}`;
}

function redactForPortable(text: string): string {
  return text
    .replace(/「[^」]{2,20}(?:旗舰店|专营店|专卖店|小店|店铺)」/g, '「[已脱敏店铺]」')
    .replace(/[\u4e00-\u9fa5A-Za-z0-9]{2,16}(?:旗舰店|专营店|专卖店)/g, '[已脱敏店铺]')
    .replace(/\b(?:SKU|sku)[-_]?[A-Za-z0-9-]+\b/g, '[已脱敏SKU]')
    .replace(/[-+－]?\s*[¥￥]\s*[-+－]?\s*\d[\d,]*(?:\.\d{1,2})?/g, '[已脱敏金额]')
    .replace(/(?:\+?86[\s\u3000\-－—–·.]*)?1[3-9](?:[\s\u3000\-－—–·.]*\d){9}(?!\d)/g, '[已脱敏手机号]');
}

export interface ArchiveSummaryResult {
  generated_at: string;
  total_snapshots: number;
  by_engine: Record<string, number>;
  saved_weapons_count: number;
  ignored_topics_count: number;
  boss_markdown: string;
  portable_markdown: string;
  portable_json: {
    schema_version: string;
    generated_at: string;
    total_snapshots: number;
    by_engine: Record<string, number>;
    saved_weapons: string[];
    alt_directions: string[];
    calibrated_rules_count: number;
    highlights: string[];
  };
}

export function generateArchiveSummary(overrideRoot?: string): ArchiveSummaryResult {
  const paths = ensureArchive(overrideRoot);
  const snapshots = listSnapshots(overrideRoot);
  const prefs = readPreferences(overrideRoot);
  const thresholds = readThresholds(overrideRoot);
  const maps = readColumnMaps(overrideRoot);

  const byEngine: Record<string, number> = {
    'ops-board': 0,
    'sku-margin': 0,
    'return-pxi': 0,
  };
  for (const snap of snapshots) {
    byEngine[snap.engine] = (byEngine[snap.engine] || 0) + 1;
  }

  const calibratedRulesCount =
    Object.keys(maps.maps).length + Object.keys(thresholds.sku_min_price).length + 3;
  const recentHighlights = Array.from(
    new Set(snapshots.flatMap((s) => s.highlights.slice(0, 2))),
  ).slice(0, 12);

  const generatedCompact = formatBeijingCompact();
  const bossLines = [
    '# 经营复盘摘要（老板汇报版）',
    '',
    `- 生成时间：${generatedCompact}（北京时间）`,
    `- 档案目录：\`${paths.root}\``,
    `- 累计离线快照：${snapshots.length} 份（异常看板 ${byEngine['ops-board']} / 毛利体检 ${byEngine['sku-margin']} / 退货归因 ${byEngine['return-pxi']}）`,
    `- 已校准本地规则：${calibratedRulesCount} 项（毛利底线 ${(thresholds.min_margin_rate * 100).toFixed(1)}%｜退货红线 ${(thresholds.max_return_rate * 100).toFixed(1)}%｜体验分提醒线 ${thresholds.min_pxi_score}）`,
    `- 已收藏工具件数：${prefs.saved_weapons.length}｜已过滤噪音类目：${prefs.ignored_topics.length}`,
    '',
    '## 近期关键事实',
    ...(recentHighlights.length > 0 ? recentHighlights.map((h) => `- ${h}`) : ['- 暂无历史快照记录。']),
  ];

  const portableHighlights = Array.from(new Set(recentHighlights.map((h) => redactForPortable(h))));
  const portableLines = [
    '# 个人可带走复盘摘要（脱敏版）',
    '',
    `- 生成时间：${generatedCompact}（北京时间）`,
    '- 隐私说明：已自动剔除店铺名、真实 SKU 编码、原始金额与手机号，仅保留方法沉淀与执行次数。',
    `- 累计完成离线分析：${snapshots.length} 次（异常看板 ${byEngine['ops-board']} / 毛利体检 ${byEngine['sku-margin']} / 退货归因 ${byEngine['return-pxi']}）`,
    `- 沉淀个人校准规则：${calibratedRulesCount} 项`,
    `- 收藏实战工具：${prefs.saved_weapons.length} 件｜留存备选方向：${prefs.alt_directions.length} 条`,
    '',
    '## 可复用经验切片',
    ...(portableHighlights.length > 0 ? portableHighlights.map((h) => `- ${h}`) : ['- 暂无可汇总切片。']),
  ];

  return {
    generated_at: nowIso(),
    total_snapshots: snapshots.length,
    by_engine: byEngine,
    saved_weapons_count: prefs.saved_weapons.length,
    ignored_topics_count: prefs.ignored_topics.length,
    boss_markdown: bossLines.join('\n'),
    portable_markdown: portableLines.join('\n'),
    portable_json: {
      schema_version: ARCHIVE_SCHEMA_VERSION,
      generated_at: nowIso(),
      total_snapshots: snapshots.length,
      by_engine: byEngine,
      saved_weapons: prefs.saved_weapons.map((w) => redactForPortable(w)),
      alt_directions: prefs.alt_directions.map((d) => redactForPortable(d)),
      calibrated_rules_count: calibratedRulesCount,
      highlights: portableHighlights,
    },
  };
}
