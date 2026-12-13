export const SITE_NAME = '电商策库';
export const SITE_EN = 'ecom-space';
export const SITE_TAGLINE = '面向国内电商操盘手与 AI Agent 的开源实战工作台';
export const SITE_DESCRIPTION =
  '电商策库（ecom-space）汇聚国内电商可落地的开源 AI Skill、高频经营表格模板、深度方法论精选与场景实战包，覆盖抖店/千川、淘天、小红书、拼多多与视频号私域。';
export const GITHUB_REPO_URL = 'https://github.com/Milo2026ok/ecom-space';
export const GITHUB_NEW_ISSUE_URL = 'https://github.com/Milo2026ok/ecom-space/issues/new';

export const SCENES = [
  '选品测款',
  '利润财务',
  '投流转化',
  '视觉详情页',
  '库存补货',
  '私域复购',
] as const;

export const PLATFORMS = [
  '抖店/千川',
  '淘天/阿里妈妈',
  '小红书/聚光',
  '拼多多',
  '视频号/私域',
] as const;

export type Scene = (typeof SCENES)[number];
export type Platform = (typeof PLATFORMS)[number];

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
