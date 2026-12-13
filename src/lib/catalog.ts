import { getCollection } from 'astro:content';
import { withBase, type Platform, type Scene } from './site';

export type ResourceType = 'skill' | 'sheet' | 'article';

export interface PreviewCell {
  value: string;
  tone: 'normal' | 'good' | 'warn' | 'muted';
}

export interface RelatedRef {
  key: string;
  type: ResourceType;
  typeLabel: string;
  title: string;
  scene: Scene;
  href: string;
}

export interface CatalogItem {
  key: string;
  slug: string;
  type: ResourceType;
  typeLabel: string;
  title: string;
  summary: string;
  scene: Scene;
  platforms: Platform[];
  href: string;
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
  formulaNotes?: string[];
  downloadUrl?: string;
  feishuUrl?: string;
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
      return '开源 Skill';
    case 'sheet':
      return '表格模板';
    case 'article':
      return '精选文章';
  }
}

export async function getAllCatalogItems(): Promise<CatalogItem[]> {
  const [skills, sheets, articles] = await Promise.all([
    getCollection('skills'),
    getCollection('sheets'),
    getCollection('articles'),
  ]);

  const skillItems: CatalogItem[] = skills.map((entry) => ({
      key: `skills/${entry.id}`,
      slug: entry.id,
      type: 'skill' as const,
      typeLabel: '开源 Skill',
      title: entry.data.title,
      summary: entry.data.summary,
      scene: entry.data.scene,
      platforms: entry.data.platforms,
      href: withBase(`/skills/${entry.id}`),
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
        ...entry.data.platforms,
        ...entry.data.agents,
        entry.data.flowIn,
        entry.data.flowOut,
        ...entry.data.tags,
        '开源 Skill',
      ]
        .join(' ')
        .toLowerCase(),
      related: [],
    }));

  const sheetItems: CatalogItem[] = sheets.map((entry) => ({
      key: `sheets/${entry.id}`,
      slug: entry.id,
      type: 'sheet' as const,
      typeLabel: '表格模板',
      title: entry.data.title,
      summary: entry.data.summary,
      scene: entry.data.scene,
      platforms: entry.data.platforms,
      href: withBase(`/sheets/${entry.id}`),
      goodFit: entry.data.goodFit,
      notFor: entry.data.notFor,
      relatedIds: entry.data.relatedIds,
      tags: entry.data.tags,
      formats: entry.data.formats,
      previewColumns: entry.data.previewColumns,
      previewRows: normalizePreviewRows(entry.data.previewRows),
      formulaNotes: entry.data.formulaNotes,
      downloadUrl: entry.data.downloadUrl,
      feishuUrl: entry.data.feishuUrl,
      searchText: [
        entry.data.title,
        entry.data.summary,
        entry.data.scene,
        ...entry.data.platforms,
        ...entry.data.formats,
        ...entry.data.tags,
        '表格模板',
      ]
        .join(' ')
        .toLowerCase(),
      related: [],
    }));

  const articleItems: CatalogItem[] = articles.map((entry) => ({
      key: `articles/${entry.id}`,
      slug: entry.id,
      type: 'article' as const,
      typeLabel: '精选文章',
      title: entry.data.title,
      summary: entry.data.summary,
      scene: entry.data.scene,
      platforms: entry.data.platforms,
      href: withBase(`/articles/${entry.id}`),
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
        ...entry.data.platforms,
        entry.data.sourceName,
        ...entry.data.tags,
        '精选文章',
      ]
        .join(' ')
        .toLowerCase(),
      related: [],
    }));

  // Interleave Skill / Sheet / Article so the default "全部" square showcases all 3 card types above the fold
  const rawItems: CatalogItem[] = [];
  const maxLen = Math.max(skillItems.length, sheetItems.length, articleItems.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (skillItems[i]) rawItems.push(skillItems[i]);
    if (sheetItems[i]) rawItems.push(sheetItems[i]);
    if (articleItems[i]) rawItems.push(articleItems[i]);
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
      title: rel.title,
      scene: rel.scene,
      href: rel.href,
    }));
  }

  return rawItems;
}

export async function getCatalogMap(): Promise<Map<string, CatalogItem>> {
  const items = await getAllCatalogItems();
  return new Map(items.map((item) => [item.key, item]));
}
