export type InstallTarget = 'workbuddy' | 'doubao' | 'qwen' | 'claude' | 'all';

export type McpTarget = 'workbuddy' | 'doubao' | 'qwen' | 'claude' | 'codex';

export interface LocalFolderEntry {
  path: string;
  label?: string;
  added_at: string;
}

export interface QucekuConfig {
  schema_version: string;
  default_view: string;
  brief_source_url: string;
  api_base_url: string;
  local_folders?: LocalFolderEntry[];
  updated_at: string;
}

export interface QucekuAuth {
  schema_version: string;
  token: string;
  token_type: 'Bearer';
  api_base_url: string;
  tier: string;
  tail: string;
  key_tail: string;
  token_expires_at: string;
  expires_at: string | null;
  saved_at: string;
}

export interface ColumnMapsStore {
  schema_version: string;
  maps: Record<string, Record<string, string>>;
  updated_at: string;
}

export interface ThresholdsStore {
  schema_version: string;
  min_margin_rate: number;
  max_return_rate: number;
  min_pxi_score: number;
  sku_min_price: Record<string, number>;
  updated_at: string;
}

export interface PreferencesStore {
  schema_version: string;
  useful_topics: string[];
  ignored_topics: string[];
  useful_brief_ids: string[];
  ignored_brief_ids: string[];
  saved_weapons: string[];
  alt_directions: string[];
  updated_at: string;
}

export interface SnapshotSummary {
  id: string;
  engine: 'ops-board' | 'sku-margin' | 'return-pxi';
  title: string;
  created_at: string;
  source_updated_at: string;
  executed_at: string;
  data_cutoff_at: string;
  html_file: string;
  has_returns_source?: boolean;
  metrics: Record<string, number | string | null>;
  highlights: string[];
}

export interface BriefItem {
  id: string;
  date: string;
  level: 'ignore' | 'watch' | 'act';
  level_label: string;
  topic: string;
  title: string;
  summary: string;
  action: string;
  related_code?: string;
}

export interface BriefFeed {
  schema_version: string;
  updated_at: string;
  items: BriefItem[];
}

export interface TriTimestamps {
  source_updated_at: string;
  executed_at: string;
  data_cutoff_at: string;
}

export type ParsedRow = Record<string, string>;

export interface ParsedTable {
  headers: string[];
  rows: ParsedRow[];
  file_path: string;
  format: 'csv' | 'xlsx';
}

export interface CodeEntry {
  code: string;
  title: string;
  engine?: 'ops-board' | 'sku-margin' | 'return-pxi';
  status: 'ready' | 'upcoming';
  summary: string;
  expected_inputs: string[];
  sample_note: string;
}

export interface LibraryArticleMeta {
  id: string;
  title: string;
  source_url: string | null;
  source_type: 'clip' | 'file' | 'stdin' | 'note';
  category: string;
  tags: string[];
  excerpt: string;
  char_count: number;
  reading_minutes: number;
  saved_at: string;
  updated_at: string;
  files: {
    meta: string;
    markdown: string;
    html: string;
    pdf?: string | null;
  };
  keywords: string[];
}

export interface LibraryIndex {
  schema_version: string;
  updated_at: string;
  items: LibraryArticleMeta[];
}

export interface ScannedLocalArticle {
  id: string;
  source: 'folder';
  folder_root: string;
  path: string;
  relative_path: string;
  title: string;
  ext: string;
  size_bytes: number;
  mtime_iso: string;
  excerpt: string;
  keywords: string[];
}

export interface PmEvent {
  id: string;
  type:
    | 'article_clipped'
    | 'article_saved'
    | 'note_saved'
    | 'tool_run'
    | 'brief_feedback'
    | 'folder_scanned'
    | 'pm_imported'
    | 'preference_set';
  timestamp: string;
  payload: Record<string, unknown>;
}

export interface PmProject {
  id: string;
  name: string;
  description?: string;
  created_at: string;
}

export interface PmSource {
  id: string;
  type: 'library' | 'folder' | 'tool' | 'brief' | 'import';
  ref: string;
  title?: string;
  created_at: string;
}

export interface PmMemoryItem {
  id: string;
  kind: 'observation' | 'preference';
  privacy: 'private';
  title: string;
  content: string;
  topics: string[];
  project_id?: string | null;
  source_id?: string | null;
  superseded_by?: string | null;
  created_at: string;
  updated_at?: string;
}

export interface PmMemoriesStore {
  schema_version: number;
  format_version: number;
  subset: 'quceku-pm-v1';
  updated_at: string;
  projects: PmProject[];
  sources: PmSource[];
  memories: PmMemoryItem[];
}

export interface GraphNode {
  id: string;
  label: string;
  node_type: 'topic' | 'article' | 'tool';
  weight: number;
  kind?: 'observation' | 'preference' | 'mixed';
  meta?: Record<string, unknown>;
}

export interface GraphEdge {
  source: string;
  target: string;
  weight: number;
  relation: 'mentions' | 'cooccurs' | 'used_tool';
}

export interface WeeklyHabitBucket {
  week: string;
  articles: number;
  tools: number;
  notes: number;
  total: number;
}

export interface GraphAnalysis {
  schema_version: number;
  generated_at: string;
  weeks: number;
  totals: {
    articles: number;
    memories: number;
    observations: number;
    preferences: number;
    events: number;
    tools_run: number;
  };
  accumulated_topics: Array<{
    topic: string;
    weight: number;
    article_count: number;
    memory_count: number;
    kind: 'observation' | 'preference' | 'mixed';
    related_article_ids: string[];
  }>;
  rising_directions: Array<{
    topic: string;
    recent_count: number;
    previous_count: number;
    delta: number;
  }>;
  suggested_extensions: Array<{
    from_topic: string;
    related_topic: string;
    reason: string;
    weight: number;
  }>;
  observations: PmMemoryItem[];
  preferences: PmMemoryItem[];
  weekly_trends: WeeklyHabitBucket[];
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface WhitelistedToolEntry {
  name: string;
  command: string;
  description: string;
  allowedArgsPattern: string;
  confirmedByUser: boolean;
  readOnly: boolean;
  timeoutMs?: number;
  maxOutputBytes?: number;
  added_at: string;
}

export interface ToolsWhitelistStore {
  schema_version: string;
  updated_at: string;
  tools: WhitelistedToolEntry[];
}
