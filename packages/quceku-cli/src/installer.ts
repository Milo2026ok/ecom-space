import { cpSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureArchive, getArchivePaths, listSnapshots, readAuth, readConfig } from './archive.js';
import type { InstallTarget } from './types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface TargetSpec {
  id: Exclude<InstallTarget, 'all'>;
  label: string;
  dirName: string;
  subPath: string[];
}

export const TARGET_SPECS: Record<Exclude<InstallTarget, 'all'>, TargetSpec> = {
  workbuddy: { id: 'workbuddy', label: 'WorkBuddy（腾讯）', dirName: '.codebuddy', subPath: ['skills'] },
  doubao: { id: 'doubao', label: '豆包办公（字节）', dirName: '.agents', subPath: ['skills'] },
  qwen: { id: 'qwen', label: '千问办公（阿里）', dirName: '.qwenworkcn', subPath: ['skills'] },
  claude: { id: 'claude', label: 'Claude / 通用插件', dirName: '.claude', subPath: ['skills'] },
};

export function resolveSkillsPublicDir(): string {
  // Resolve only trusted package-relative paths (packaged tarball mode first, then monorepo dev mode).
  // Never trust arbitrary process.cwd() directories.
  const candidates = [
    resolve(__dirname, '..', 'skills-public'),
    resolve(__dirname, '..', '..', '..', 'skills-public'),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, 'skills')) && existsSync(join(dir, 'VERSION'))) {
      return dir;
    }
  }
  throw new Error('未找到可信的 skills-public 目录，请确认已完整安装 quceku-cli 或在仓库内运行。');
}

export function getTargetSkillsDir(target: Exclude<InstallTarget, 'all'>, homeDir: string): string {
  const spec = TARGET_SPECS[target];
  return join(homeDir, spec.dirName, ...spec.subPath);
}

export interface InstallResultItem {
  target: Exclude<InstallTarget, 'all'>;
  label: string;
  destination: string;
  installedSkills: string[];
}

export interface InstallResult {
  skillsSourceDir: string;
  results: InstallResultItem[];
  archiveRoot: string;
  archivePreserved: boolean;
}

/**
 * Installs/updates quceku skills into agent skill directories.
 * HARD RULE: Only copies skill files; NEVER overwrites or deletes ~/.quceku/profile/ or ~/.quceku/snapshots/.
 */
export function installSkills(
  target: InstallTarget,
  options?: { homeDir?: string; qucekuHome?: string; skillsPublicDir?: string },
): InstallResult {
  const archivePaths = ensureArchive(options?.qucekuHome);
  const homeDir = resolve(options?.homeDir || archivePaths.homeDir);
  const skillsPublicDir = options?.skillsPublicDir ? resolve(options.skillsPublicDir) : resolveSkillsPublicDir();
  const sourceSkillsDir = join(skillsPublicDir, 'skills');

  const skillNames = readdirSync(sourceSkillsDir).filter((name) => {
    const p = join(sourceSkillsDir, name);
    return name.startsWith('quceku') && statSync(p).isDirectory() && existsSync(join(p, 'SKILL.md'));
  });
  if (skillNames.length === 0) {
    throw new Error(`在 ${sourceSkillsDir} 下未找到任何 quceku* SKILL.md。`);
  }

  const targets: Array<Exclude<InstallTarget, 'all'>> =
    target === 'all' ? ['workbuddy', 'doubao', 'qwen', 'claude'] : [target];

  const results: InstallResultItem[] = [];
  for (const t of targets) {
    const destRoot = getTargetSkillsDir(t, homeDir);
    mkdirSync(destRoot, { recursive: true });
    for (const skillName of skillNames) {
      const src = join(sourceSkillsDir, skillName);
      const dst = join(destRoot, skillName);
      cpSync(src, dst, { recursive: true, force: true });
    }
    results.push({
      target: t,
      label: TARGET_SPECS[t].label,
      destination: destRoot,
      installedSkills: skillNames,
    });
  }

  return {
    skillsSourceDir: sourceSkillsDir,
    results,
    archiveRoot: archivePaths.root,
    archivePreserved: true,
  };
}

export interface DoctorReport {
  node_version: string;
  node_ok: boolean;
  platform: string;
  archive_root: string;
  archive_healthy: boolean;
  snapshots_count: number;
  targets: Array<{
    target: Exclude<InstallTarget, 'all'>;
    label: string;
    path: string;
    installed_count: number;
    skills: string[];
  }>;
  pro_auth: {
    logged_in: boolean;
    tier: string | null;
    tail: string | null;
    key_tail: string | null;
    token_expires_at: string | null;
    expires_at: string | null;
    expired: boolean;
  };
  config: {
    default_view: string;
    api_base_url: string;
  };
}

export function runDoctor(options?: { homeDir?: string; qucekuHome?: string }): DoctorReport {
  const archivePaths = ensureArchive(options?.qucekuHome);
  const homeDir = resolve(options?.homeDir || archivePaths.homeDir);
  const config = readConfig(options?.qucekuHome);
  const auth = readAuth(options?.qucekuHome);
  const snapshots = listSnapshots(options?.qucekuHome);

  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0] || '0', 10);
  const targets = (['workbuddy', 'doubao', 'qwen', 'claude'] as const).map((t) => {
    const dir = getTargetSkillsDir(t, homeDir);
    let skills: string[] = [];
    if (existsSync(dir)) {
      skills = readdirSync(dir).filter(
        (name) => name.startsWith('quceku') && existsSync(join(dir, name, 'SKILL.md')),
      );
    }
    return {
      target: t,
      label: TARGET_SPECS[t].label,
      path: dir,
      installed_count: skills.length,
      skills,
    };
  });

  const archiveHealthy =
    existsSync(archivePaths.configFile) &&
    existsSync(archivePaths.columnMapsFile) &&
    existsSync(archivePaths.thresholdsFile) &&
    existsSync(archivePaths.preferencesFile) &&
    existsSync(archivePaths.snapshotsDir);

  const effectiveExpiry = auth?.token_expires_at || auth?.expires_at || null;
  const expired = effectiveExpiry ? new Date(effectiveExpiry).getTime() <= Date.now() : false;
  const authTail = auth ? (auth.tail || auth.key_tail) : null;

  return {
    node_version: process.version,
    node_ok: nodeMajor >= 20,
    platform: `${process.platform}-${process.arch}`,
    archive_root: archivePaths.root,
    archive_healthy: archiveHealthy,
    snapshots_count: snapshots.length,
    targets,
    pro_auth: auth
      ? {
          logged_in: true,
          tier: auth.tier,
          tail: authTail,
          key_tail: authTail,
          token_expires_at: auth.token_expires_at || null,
          expires_at: auth.expires_at,
          expired,
        }
      : {
          logged_in: false,
          tier: null,
          tail: null,
          key_tail: null,
          token_expires_at: null,
          expires_at: null,
          expired: false,
        },
    config: {
      default_view: config.default_view,
      api_base_url: config.api_base_url,
    },
  };
}
