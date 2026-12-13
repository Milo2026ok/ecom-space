export const SITE_NAME = '电商策库';
export const SITE_EN = 'ecom-space';
export const SITE_TAGLINE = '面向打工电商运营的个人效率武器库';
export const SITE_DESCRIPTION =
  '电商策库（ecom-space）面向一线打工电商运营，整合工程级 AI Skill（电商运营诊断、求职巡检流水线、本机 AI 记忆库）、带公式经营测算表、一线实盘复盘与飞书资料库 3.0 常青精华。';
export const GITHUB_REPO_URL = 'https://github.com/Milo2026ok/ecom-space';
export const GITHUB_NEW_ISSUE_URL = 'https://github.com/Milo2026ok/ecom-space/issues/new';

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
