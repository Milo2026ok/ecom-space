import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

export const ROLES = ['ops', 'anchor', 'design', 'finance', 'cs'] as const;
export const READINESS = ['live', 'blueprint', 'upcoming'] as const;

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

const roleSchema = z.enum(ROLES);
const readinessSchema = z.enum(READINESS);
const sceneSchema = z.enum(SCENES);
const platformSchema = z.enum(PLATFORMS);
const tierSchema = z.enum(['free', 'pro']);

const previewCellSchema = z.union([
  z.string(),
  z.object({
    value: z.string(),
    tone: z.enum(['normal', 'good', 'warn', 'muted']).optional(),
  }),
]);

const skills = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/skills' }),
  schema: z.object({
    title: z.string(),
    summary: z.string(),
    scene: sceneSchema,
    roles: z.array(roleSchema).min(1).default(['ops']),
    readiness: readinessSchema.default('blueprint'),
    platforms: z.array(platformSchema).min(1),
    agents: z.array(z.string()).min(1),
    flowIn: z.string(),
    flowOut: z.string(),
    installCmd: z.string().optional(),
    repoUrl: z.string().url().optional(),
    license: z.string(),
    tier: tierSchema.default('free'),
    tierLabel: z.string().optional(),
    featuredRank: z.number().int().positive().optional(),
    roleLevel: z.string().optional(),
    timeSaved: z.string().optional(),
    ctaLabel: z.string().optional(),
    goodFit: z.array(z.string()).min(1),
    notFor: z.array(z.string()).min(1),
    relatedIds: z.array(z.string()).default([]),
    tags: z.array(z.string()).default([]),
    updatedAt: z.string().optional(),
  }),
});

const sheets = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/sheets' }),
  schema: z.object({
    title: z.string(),
    summary: z.string(),
    scene: sceneSchema,
    roles: z.array(roleSchema).min(1).default(['ops']),
    readiness: readinessSchema.default('blueprint'),
    platforms: z.array(platformSchema).min(1),
    formats: z.array(z.string()).min(1),
    previewColumns: z.array(z.string()).min(2),
    previewRows: z.array(z.array(previewCellSchema)).min(1),
    formulaNotes: z.array(z.string()).min(1),
    downloadUrl: z.string().url(),
    feishuUrl: z.string().url().optional(),
    tier: tierSchema.default('pro'),
    tierLabel: z.string().optional(),
    featuredRank: z.number().int().positive().optional(),
    roleLevel: z.string().optional(),
    timeSaved: z.string().optional(),
    goodFit: z.array(z.string()).min(1),
    notFor: z.array(z.string()).min(1),
    relatedIds: z.array(z.string()).default([]),
    tags: z.array(z.string()).default([]),
    updatedAt: z.string().optional(),
  }),
});

const articles = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/articles' }),
  schema: z.object({
    title: z.string(),
    summary: z.string(),
    scene: sceneSchema,
    roles: z.array(roleSchema).min(1).default(['ops']),
    readiness: readinessSchema.default('blueprint'),
    platforms: z.array(platformSchema).min(1),
    takeaway: z.string(),
    oneLiner: z.string().optional(),
    readingTime: z.string(),
    readingMinutes: z.number().int().positive().optional(),
    category: z.enum(['利润与决策', '效率与增长', '流量与转化', '工具与方法']).optional(),
    sourceName: z.string(),
    sourceUrl: z.string().url(),
    tier: tierSchema.default('free'),
    tierLabel: z.string().optional(),
    featuredRank: z.number().int().positive().optional(),
    roleLevel: z.string().optional(),
    timeSaved: z.string().optional(),
    goodFit: z.array(z.string()).min(1),
    notFor: z.array(z.string()).min(1),
    relatedIds: z.array(z.string()).default([]),
    tags: z.array(z.string()).default([]),
    updatedAt: z.string().optional(),
  }),
});

const playbooks = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/playbooks' }),
  schema: z.object({
    order: z.number().int().positive().default(99),
    title: z.string(),
    summary: z.string(),
    scene: sceneSchema,
    roles: z.array(roleSchema).min(1).default(['ops']),
    platforms: z.array(platformSchema).min(1),
    goal: z.string(),
    duration: z.string(),
    tier: tierSchema.default('free'),
    roleLevel: z.string().optional(),
    itemIds: z.array(z.string()).min(3),
    steps: z.array(
      z.object({
        phase: z.string(),
        action: z.string(),
        itemId: z.string(),
      })
    ),
    goodFit: z.array(z.string()).min(1),
    notFor: z.array(z.string()).min(1),
    updatedAt: z.string().optional(),
  }),
});

export const collections = {
  skills,
  sheets,
  articles,
  playbooks,
};
