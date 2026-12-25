export const SITE_NAME = '趣策库';
export const SITE_EN = 'QUCEKU';
export const SITE_TAGLINE = '面向一线电商运营的个人防掉队内参与实战工具库';
export const SITE_DESCRIPTION =
  '趣策库（quceku.app）面向一线电商运营提供每周降噪内参、30 秒脱敏试玩工具、五大岗位工作台、免费保本 ROI 计算器与本机离线 CLI 套件；独立商店支持年费会员与海外工具配套下单。';
export const GITHUB_REPO_URL = 'https://github.com/Milo2026ok/ecom-space';
export const GITHUB_NEW_ISSUE_URL = 'https://github.com/Milo2026ok/ecom-space/issues/new';

export const ROLES_ENUM = ['ops', 'anchor', 'design', 'finance', 'cs'] as const;
export type RoleId = (typeof ROLES_ENUM)[number];

export const READINESS_STATES = ['live', 'blueprint', 'upcoming'] as const;
export type ReadinessState = (typeof READINESS_STATES)[number];

export const READINESS_LABELS: Record<ReadinessState, string> = {
  live: '可直接使用',
  blueprint: '未交付（仅配置保留）',
  upcoming: '未交付（仅配置保留）',
};

export const SCENES = [
  '选品测款',
  '利润财务',
  '投流转化',
  '视觉详情页',
  '库存补货',
  '私域复购',
  '求职提效',
] as const;

export const PLATFORMS = [
  '抖店/千川',
  '淘天/阿里妈妈',
  '小红书/聚光',
  '拼多多',
  '视频号/私域',
  'BOSS/智联/猎聘',
  '全平台/本机',
] as const;

export type Scene = (typeof SCENES)[number];
export type Platform = (typeof PLATFORMS)[number];
export type ResourceTier = 'free' | 'pro';

export function withBase(path: string): string {
  const rawBase = import.meta.env.BASE_URL || '/';
  const cleanBase = rawBase === '/' ? '' : rawBase.replace(/\/+$/, '');

  if (!path || path === '/') {
    return cleanBase ? `${cleanBase}/` : '/';
  }

  if (/^(?:[a-z][a-z\d+\-.]*:|\/\/)/i.test(path)) {
    return path;
  }

  if (path.startsWith('#')) {
    return path;
  }

  const match = path.match(/^([^?#]*)(\?[^#]*)?(#.*)?$/);
  const rawPathname = match?.[1] ?? path;
  const search = match?.[2] ?? '';
  const hash = match?.[3] ?? '';

  let normalizedPath = rawPathname.startsWith('/') ? rawPathname : `/${rawPathname}`;

  if (cleanBase && (normalizedPath === cleanBase || normalizedPath.startsWith(`${cleanBase}/`))) {
    normalizedPath = normalizedPath.slice(cleanBase.length) || '/';
  }

  const lastSegment = normalizedPath.split('/').pop() ?? '';
  const hasFileExt = /\.[a-z0-9]+$/i.test(lastSegment);
  if (!hasFileExt && !normalizedPath.endsWith('/')) {
    normalizedPath = `${normalizedPath}/`;
  }

  return `${cleanBase}${normalizedPath}${search}${hash}`;
}
