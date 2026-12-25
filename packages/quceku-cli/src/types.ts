export type InstallTarget = 'workbuddy' | 'doubao' | 'qwen' | 'claude' | 'all';

export interface QucekuConfig {
  schema_version: string;
  default_view: string;
  brief_source_url: string;
  api_base_url: string;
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
