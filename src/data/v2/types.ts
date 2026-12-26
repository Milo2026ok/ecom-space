export const V2_ARTICLE_CATEGORY_IDS = [
  'profit-decision',
  'efficiency-growth',
  'traffic-conversion',
  'tools-methods',
] as const;

export type V2ArticleCategoryId = (typeof V2_ARTICLE_CATEGORY_IDS)[number];

export const V2_ARTICLE_CATEGORY_LABELS = [
  '利润与决策',
  '效率与增长',
  '流量与转化',
  '工具与方法',
] as const;

export type V2ArticleCategoryLabel = (typeof V2_ARTICLE_CATEGORY_LABELS)[number];

export interface V2ArticleCategoryMeta {
  id: V2ArticleCategoryId;
  label: V2ArticleCategoryLabel;
  shortLabel: string;
  description: string;
  scenes: string[];
  order: number;
}

export type FrontendToolRoute =
  | '/tools/roi-calculator/'
  | '/tools/sku-margin/'
  | '/tools/clearance/'
  | '/tools/table-cleaner/'
  | '/tools/web-to-md-pdf/'
  | '/tools/text-inspector/';

export interface FrontendToolMeta {
  id: string;
  slug: string;
  route: FrontendToolRoute;
  title: string;
  oneLiner: string;
  category: V2ArticleCategoryLabel;
  tags: string[];
  offlineReady: true;
  privacyNote: string;
}

export interface AgentOssToolMeta {
  id: string;
  name: string;
  license: string;
  category: V2ArticleCategoryLabel;
  oneLiner: string;
  scenarios: string[];
  officialUrl: string;
  installCmd: string;
  installAlt?: string;
  verifyCmd: string;
  platforms: ('macOS' | 'Linux' | 'Windows')[];
}
