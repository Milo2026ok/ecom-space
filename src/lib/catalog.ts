import { getCollection } from 'astro:content';
import {
  READINESS_LABELS,
  withBase,
  type Platform,
  type ReadinessState,
  type ResourceTier,
  type RoleId,
  type Scene,
} from './site';
import { ROLE_MAP } from '../data/roles';

export type ResourceType = 'skill' | 'sheet' | 'article';

export interface PreviewCell {
  value: string;
  tone: 'normal' | 'good' | 'warn' | 'muted';
}

export interface InlineMetric {
  label: string;
  value: string;
  tone: 'normal' | 'good' | 'warn' | 'muted';
}

export interface RelatedRef {
  key: string;
  type: ResourceType;
  typeLabel: string;
  typeKicker: string;
  title: string;
  scene: Scene;
  tier: ResourceTier;
  tierLabel: string;
  readiness: ReadinessState;
  readinessLabel: string;
  href: string;
}

export interface CatalogItem {
  key: string;
  slug: string;
  type: ResourceType;
  typeLabel: string;
  typeKicker: string;
  shortTypeLabel: string;
  title: string;
  summary: string;
  scene: Scene;
  roles: RoleId[];
  roleNames: string[];
  readiness: ReadinessState;
  readinessLabel: string;
  platforms: Platform[];
  href: string;
  tier: ResourceTier;
  tierLabel: string;
  featuredRank?: number;
  roleLevel?: string;
  timeSaved?: string;
  ctaLabel?: string;
  goodFit: string[];
  notFor: string[];
  relatedIds: string[];
  tags: string[];
  searchText: string;
  // Skill specific
  agents?: string[];
  flowIn?: string;
  flowOut?: string;
  installCmd?: string;
  repoUrl?: string;
  license?: string;
  // Sheet specific
  formats?: string[];
  previewColumns?: string[];
  previewRows?: PreviewCell[][];
  inlineMetrics?: InlineMetric[];
  formulaNotes?: string[];
  downloadUrl?: string;
  // Article specific
  takeaway?: string;
  readingTime?: string;
  sourceName?: string;
  sourceUrl?: string;
  // Resolved relations for drawer
  related: RelatedRef[];
}

export function normalizePreviewCell(
  cell: string | { value: string; tone?: 'normal' | 'good' | 'warn' | 'muted' }
): PreviewCell {
  if (typeof cell === 'string') {
    return { value: cell, tone: 'normal' };
  }
  return {
    value: cell.value,
    tone: cell.tone ?? 'normal',
  };
}

export function normalizePreviewRows(
  rows: Array<Array<string | { value: string; tone?: 'normal' | 'good' | 'warn' | 'muted' }>>
): PreviewCell[][] {
  return rows.map((row) => row.map(normalizePreviewCell));
}

export function getTypeLabel(type: ResourceType): string {
  switch (type) {
    case 'skill':
      return '实战 Skill';
    case 'sheet':
      return '表格模型';
    case 'article':
      return '深度文章';
  }
}

export function getTypeKicker(type: ResourceType, tier?: ResourceTier): string {
  switch (type) {
    case 'skill':
      return tier === 'pro' ? 'MEMBER SKILL' : 'OPEN SKILL';
    case 'sheet':
      return 'FINANCIAL SHEET';
    case 'article':
      return 'FIELD NOTE';
  }
}

export function getShortTypeLabel(type: ResourceType): string {
  switch (type) {
    case 'skill':
      return 'Skill';
    case 'sheet':
      return '表格';
    case 'article':
      return '文章';
  }
}

export function resolveTierLabel(
  type: ResourceType,
  tier: ResourceTier,
  explicit?: string
): string {
  if (explicit) return explicit;
  if (tier === 'pro') return '会员专享';
  if (type === 'skill') return '开源免费';
  if (type === 'sheet') return '免费模板';
  return '免费阅读';
}

export function resolveReadinessLabel(readiness: ReadinessState): string {
  return READINESS_LABELS[readiness];
}

function buildInlineMetrics(columns: string[], rows: PreviewCell[][]): InlineMetric[] {
  const firstRow = rows[0];
  if (!firstRow) return [];
  const metrics: InlineMetric[] = [];
  for (let i = 0; i < Math.min(columns.length, firstRow.length, 4); i += 1) {
    const col = columns[i];
    const cell = firstRow[i];
    if (!col || !cell) continue;
    metrics.push({
      label: col,
      value: cell.value,
      tone: cell.tone,
    });
  }
  return metrics;
}

function mapRoleNames(roles: RoleId[]): string[] {
  return roles.map((r) => ROLE_MAP[r]?.shortName ?? r);
}

const EXCLUDED_SKILL_SLUGS = new Set(['job-hunter-ops']);

export async function getAllCatalogItems(): Promise<CatalogItem[]> {
  const [skills, sheets, articles] = await Promise.all([
    getCollection('skills'),
    getCollection('sheets'),
    getCollection('articles'),
  ]);

  const skillItems: CatalogItem[] = skills
    .filter((entry) => entry.data.readiness === 'live' && !EXCLUDED_SKILL_SLUGS.has(entry.id))
    .map((entry) => {
      const tier = entry.data.tier;
      const tierLabel = resolveTierLabel('skill', tier, entry.data.tierLabel);
      const roles = entry.data.roles;
      const roleNames = mapRoleNames(roles);
      const readiness = entry.data.readiness;
      const readinessLabel = resolveReadinessLabel(readiness);
      return {
        key: `skills/${entry.id}`,
        slug: entry.id,
        type: 'skill' as const,
        typeLabel: getTypeLabel('skill'),
        typeKicker: getTypeKicker('skill', tier),
        shortTypeLabel: getShortTypeLabel('skill'),
        title: entry.data.title,
        summary: entry.data.summary,
        scene: entry.data.scene,
        roles,
        roleNames,
        readiness,
        readinessLabel,
        platforms: entry.data.platforms,
        href: withBase(`/skills/${entry.id}`),
        tier,
        tierLabel,
        featuredRank: entry.data.featuredRank,
        roleLevel: entry.data.roleLevel,
        timeSaved: entry.data.timeSaved,
        ctaLabel: entry.data.ctaLabel,
        goodFit: entry.data.goodFit,
        notFor: entry.data.notFor,
        relatedIds: entry.data.relatedIds,
        tags: entry.data.tags,
        agents: entry.data.agents,
        flowIn: entry.data.flowIn,
        flowOut: entry.data.flowOut,
        installCmd: entry.data.installCmd,
        repoUrl: entry.data.repoUrl,
        license: entry.data.license,
        searchText: [
          entry.data.title,
          entry.data.summary,
          entry.data.scene,
          ...roles,
          ...roleNames,
          tier === 'pro' ? 'pro 会员 买断 付费 卡密 member skill' : '免费 开源 free 开源 skill open skill',
          tierLabel,
          entry.data.roleLevel ?? '',
          entry.data.timeSaved ?? '',
          ...entry.data.platforms,
          ...entry.data.agents,
          entry.data.flowIn,
          entry.data.flowOut,
          ...entry.data.tags,
          '实战 Skill',
        ]
          .join(' ')
          .toLowerCase(),
        related: [],
      };
    })
    .sort((a, b) => (a.featuredRank ?? 999) - (b.featuredRank ?? 999));

  const sheetItems: CatalogItem[] = sheets
    .filter((entry) => entry.data.readiness === 'live')
    .map((entry) => {
      const normalizedRows = normalizePreviewRows(entry.data.previewRows);
      const tier = entry.data.tier;
      const tierLabel = resolveTierLabel('sheet', tier, entry.data.tierLabel);
      const roles = entry.data.roles;
      const roleNames = mapRoleNames(roles);
      const readiness = entry.data.readiness;
      const readinessLabel = resolveReadinessLabel(readiness);
      return {
        key: `sheets/${entry.id}`,
        slug: entry.id,
        type: 'sheet' as const,
        typeLabel: getTypeLabel('sheet'),
        typeKicker: getTypeKicker('sheet', tier),
        shortTypeLabel: getShortTypeLabel('sheet'),
        title: entry.data.title,
        summary: entry.data.summary,
        scene: entry.data.scene,
        roles,
        roleNames,
        readiness,
        readinessLabel,
        platforms: entry.data.platforms,
        href: withBase(`/sheets/${entry.id}`),
        tier,
        tierLabel,
        featuredRank: entry.data.featuredRank,
        roleLevel: entry.data.roleLevel,
        timeSaved: entry.data.timeSaved,
        goodFit: entry.data.goodFit,
        notFor: entry.data.notFor,
        relatedIds: entry.data.relatedIds,
        tags: entry.data.tags,
        formats: entry.data.formats,
        previewColumns: entry.data.previewColumns,
        previewRows: normalizedRows,
        inlineMetrics: buildInlineMetrics(entry.data.previewColumns, normalizedRows),
        formulaNotes: entry.data.formulaNotes,
        downloadUrl: entry.data.downloadUrl,
        searchText: [
          entry.data.title,
          entry.data.summary,
          entry.data.scene,
          ...roles,
          ...roleNames,
          tier === 'pro' ? 'pro 会员 买断 付费 卡密' : '免费 free',
          tierLabel,
          entry.data.roleLevel ?? '',
          entry.data.timeSaved ?? '',
          ...entry.data.platforms,
          ...entry.data.formats,
          ...entry.data.tags,
          '表格模型',
          '表格模板',
          'financial sheet',
        ]
          .join(' ')
          .toLowerCase(),
        related: [],
      };
    })
    .sort((a, b) => (a.featuredRank ?? 999) - (b.featuredRank ?? 999));

  const articleItems: CatalogItem[] = articles
    .filter((entry) => entry.data.readiness === 'live')
    .map((entry) => {
      const tier = entry.data.tier;
      const tierLabel = resolveTierLabel('article', tier, entry.data.tierLabel);
      const roles = entry.data.roles;
      const roleNames = mapRoleNames(roles);
      const readiness = entry.data.readiness;
      const readinessLabel = resolveReadinessLabel(readiness);
      return {
        key: `articles/${entry.id}`,
        slug: entry.id,
        type: 'article' as const,
        typeLabel: getTypeLabel('article'),
        typeKicker: getTypeKicker('article', tier),
        shortTypeLabel: getShortTypeLabel('article'),
        title: entry.data.title,
        summary: entry.data.summary,
        scene: entry.data.scene,
        roles,
        roleNames,
        readiness,
        readinessLabel,
        platforms: entry.data.platforms,
        href: withBase(`/articles/${entry.id}`),
        tier,
        tierLabel,
        featuredRank: entry.data.featuredRank,
        roleLevel: entry.data.roleLevel,
        timeSaved: entry.data.timeSaved,
        goodFit: entry.data.goodFit,
        notFor: entry.data.notFor,
        relatedIds: entry.data.relatedIds,
        tags: entry.data.tags,
        takeaway: entry.data.takeaway,
        readingTime: entry.data.readingTime,
        sourceName: entry.data.sourceName,
        sourceUrl: entry.data.sourceUrl,
        searchText: [
          entry.data.title,
          entry.data.summary,
          entry.data.takeaway,
          entry.data.scene,
          ...roles,
          ...roleNames,
          tier === 'pro' ? 'pro 会员 买断 付费 卡密' : '免费 阅读 free',
          tierLabel,
          entry.data.roleLevel ?? '',
          ...entry.data.platforms,
          entry.data.sourceName,
          ...entry.data.tags,
          '深度文章',
          '精选文章',
          'field note',
        ]
          .join(' ')
          .toLowerCase(),
        related: [],
      };
    })
    .sort((a, b) => (a.featuredRank ?? 999) - (b.featuredRank ?? 999));

  // Lead with the 3 real flagship live projects, then interleave remaining items
  const liveItems = skillItems.filter((item) => item.readiness === 'live');
  const remainingSkills = skillItems.filter((item) => item.readiness !== 'live');

  const rawItems: CatalogItem[] = [...liveItems];
  const maxLen = Math.max(sheetItems.length, articleItems.length, remainingSkills.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (sheetItems[i]) rawItems.push(sheetItems[i]);
    if (articleItems[i]) rawItems.push(articleItems[i]);
    if (remainingSkills[i]) rawItems.push(remainingSkills[i]);
  }

  const byKey = new Map<string, CatalogItem>(rawItems.map((item) => [item.key, item]));

  for (const item of rawItems) {
    const explicit = item.relatedIds
      .map((id) => byKey.get(id))
      .filter((x): x is CatalogItem => Boolean(x));

    const sameScene = rawItems.filter(
      (candidate) =>
        candidate.key !== item.key &&
        candidate.scene === item.scene &&
        !explicit.some((e) => e.key === candidate.key)
    );

    const combined = [...explicit, ...sameScene].slice(0, 4);
    item.related = combined.map((rel) => ({
      key: rel.key,
      type: rel.type,
      typeLabel: rel.typeLabel,
      typeKicker: rel.typeKicker,
      title: rel.title,
      scene: rel.scene,
      tier: rel.tier,
      tierLabel: rel.tierLabel,
      readiness: rel.readiness,
      readinessLabel: rel.readinessLabel,
      href: rel.href,
    }));
  }

  return rawItems;
}

export function roleHasOnlineRoiTool(roleKey: RoleId): boolean {
  return roleKey === 'ops' || roleKey === 'finance';
}

export function getRoleResourceCount(roleKey: RoleId, items: CatalogItem[]): number {
  const catalogCount = items.filter((item) => item.roles.includes(roleKey)).length;
  return catalogCount + (roleHasOnlineRoiTool(roleKey) ? 1 : 0);
}

export async function getCatalogMap(): Promise<Map<string, CatalogItem>> {
  const items = await getAllCatalogItems();
  return new Map(items.map((item) => [item.key, item]));
}
