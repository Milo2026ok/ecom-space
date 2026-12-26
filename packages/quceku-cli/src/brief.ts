import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readPreferences, savePreferences } from './archive.js';
import { CODE_CATALOG, OFFLINE_BRIEFS_FALLBACK } from './fixtures.js';
import { formatBeijingIso } from './time.js';
import type { BriefFeed, BriefItem, CodeEntry } from './types.js';

export interface BriefOptions {
  source?: string;
  useful?: string;
  ignore?: string;
  qucekuHome?: string;
}

export interface BriefResult {
  source_used: string;
  offline_fallback: boolean;
  total_count: number;
  filtered_out_count: number;
  items: BriefItem[];
  feedback_saved?: string;
}

function addUnique(list: string[], value: string): string[] {
  const trimmed = value.trim();
  if (!trimmed) return list;
  return list.includes(trimmed) ? list : [...list, trimmed];
}

function normalizeLevel(raw: unknown): BriefItem['level'] {
  const val = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (val === 'ignore') return 'ignore';
  if (val === 'watch') return 'watch';
  if (val === 'act' || val === 'action') return 'act';
  return 'watch';
}

function defaultLevelLabel(level: BriefItem['level']): string {
  if (level === 'ignore') return '🟢 放心忽略';
  if (level === 'act') return '🔴 立刻可用';
  return '🟡 先留个眼';
}

function normalizeBriefItem(raw: unknown, idx: number): BriefItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const title = typeof rec.title === 'string' ? rec.title.trim() : '';
  if (!title) return null;

  const level = normalizeLevel(rec.level);
  const levelLabel =
    typeof rec.level_label === 'string' && rec.level_label.trim()
      ? rec.level_label.trim()
      : typeof rec.label === 'string' && rec.label.trim()
        ? rec.label.trim()
        : defaultLevelLabel(level);

  const tags = Array.isArray(rec.tags)
    ? rec.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    : [];
  const topic =
    typeof rec.topic === 'string' && rec.topic.trim()
      ? rec.topic.trim()
      : tags[0] || '经营参考';

  const date =
    typeof rec.date === 'string' && rec.date.trim()
      ? rec.date.trim()
      : typeof rec.publishedAt === 'string' && rec.publishedAt.trim().length >= 10
        ? rec.publishedAt.trim().slice(0, 10)
        : formatBeijingIso().slice(0, 10);

  const summary =
    typeof rec.summary === 'string' && rec.summary.trim()
      ? rec.summary.trim()
      : typeof rec.reason === 'string' && rec.reason.trim()
        ? rec.reason.trim()
        : '';

  const action =
    typeof rec.action === 'string' && rec.action.trim()
      ? rec.action.trim()
      : typeof rec.verdict === 'string' && rec.verdict.trim()
        ? rec.verdict.trim()
        : '';

  const id =
    typeof rec.id === 'string' && rec.id.trim()
      ? rec.id.trim()
      : `b-item-${idx + 1}`;

  const relatedCode =
    typeof rec.related_code === 'string' && rec.related_code.trim()
      ? rec.related_code.trim()
      : typeof rec.relatedCode === 'string' && rec.relatedCode.trim()
        ? rec.relatedCode.trim()
        : undefined;

  return {
    id,
    date,
    level,
    level_label: levelLabel,
    topic,
    title,
    summary,
    action,
    ...(relatedCode ? { related_code: relatedCode } : {}),
  };
}

/**
 * Supports both top-level JSON array (public/data/briefs.json format) and `{ items: [...] }` object format.
 */
export function parseBriefFeedPayload(raw: unknown): BriefFeed | null {
  let rawItems: unknown[] | null = null;
  let schemaVersion = '1.0.0';
  let updatedAt = formatBeijingIso();

  if (Array.isArray(raw)) {
    rawItems = raw;
    const first = raw[0];
    if (first && typeof first === 'object') {
      const rec = first as Record<string, unknown>;
      if (typeof rec.version === 'string' && rec.version.trim()) {
        schemaVersion = rec.version.trim();
      }
      if (typeof rec.executedAt === 'string' && rec.executedAt.trim()) {
        updatedAt = rec.executedAt.trim();
      } else if (typeof rec.publishedAt === 'string' && rec.publishedAt.trim()) {
        updatedAt = rec.publishedAt.trim();
      }
    }
  } else if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    if (Array.isArray(rec.items)) {
      rawItems = rec.items;
      if (typeof rec.schema_version === 'string' && rec.schema_version.trim()) {
        schemaVersion = rec.schema_version.trim();
      }
      if (typeof rec.updated_at === 'string' && rec.updated_at.trim()) {
        updatedAt = rec.updated_at.trim();
      }
    }
  }

  if (!rawItems) return null;

  const items: BriefItem[] = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const normalized = normalizeBriefItem(rawItems[i], i);
    if (normalized) items.push(normalized);
  }

  return {
    schema_version: schemaVersion,
    updated_at: updatedAt,
    items,
  };
}

export async function loadBriefs(options: BriefOptions): Promise<BriefResult> {
  const prefs = readPreferences(options.qucekuHome);
  let feedbackSaved: string | undefined;

  if (options.useful) {
    const val = options.useful.trim();
    if (/^b-/i.test(val)) {
      prefs.useful_brief_ids = addUnique(prefs.useful_brief_ids, val);
    } else {
      prefs.useful_topics = addUnique(prefs.useful_topics, val);
      prefs.ignored_topics = prefs.ignored_topics.filter((t) => t !== val);
    }
    savePreferences(prefs, options.qucekuHome);
    feedbackSaved = `已标记「${val}」为跟我有关，写入 ~/.quceku/profile/preferences.json`;
  }

  if (options.ignore) {
    const val = options.ignore.trim();
    if (/^b-/i.test(val)) {
      prefs.ignored_brief_ids = addUnique(prefs.ignored_brief_ids, val);
    } else {
      prefs.ignored_topics = addUnique(prefs.ignored_topics, val);
      prefs.useful_topics = prefs.useful_topics.filter((t) => t !== val);
    }
    savePreferences(prefs, options.qucekuHome);
    feedbackSaved = `已标记「${val}」为对我没用，后续拉取自动降噪过滤`;
  }

  let feed: BriefFeed = OFFLINE_BRIEFS_FALLBACK;
  let sourceUsed = '本机离线内参（无网兜底）';
  let offlineFallback = true;

  if (options.source) {
    if (/^https?:\/\//i.test(options.source)) {
      try {
        const res = await fetch(options.source, { signal: AbortSignal.timeout(4000) });
        if (res.ok) {
          const parsed = parseBriefFeedPayload(await res.json());
          if (parsed) {
            feed = parsed;
            sourceUsed = options.source;
            offlineFallback = false;
          }
        }
      } catch {
        // Fallback silently to built-in offline feed
      }
    } else {
      const abs = resolve(options.source);
      if (existsSync(abs)) {
        try {
          const parsed = parseBriefFeedPayload(JSON.parse(readFileSync(abs, 'utf8')));
          if (parsed) {
            feed = parsed;
            sourceUsed = abs;
            offlineFallback = false;
          }
        } catch {
          // Fallback silently to built-in offline feed
        }
      }
    }
  }

  const filteredItems = feed.items.filter(
    (item) =>
      !prefs.ignored_brief_ids.includes(item.id) && !prefs.ignored_topics.includes(item.topic),
  );

  return {
    source_used: sourceUsed,
    offline_fallback: offlineFallback,
    total_count: feed.items.length,
    filtered_out_count: feed.items.length - filteredItems.length,
    items: filteredItems,
    feedback_saved: feedbackSaved,
  };
}

export function resolveCodeEntry(code: string): CodeEntry | null {
  const normalized = code.trim();
  return CODE_CATALOG[normalized] || null;
}

export function formatCodeResponse(entry: CodeEntry): string {
  const runCmd =
    entry.engine === 'ops-board'
      ? 'quceku run ops-board --sycm <商品日报> --wxt <万相台报表> [--returns <退货明细>]'
      : entry.engine === 'sku-margin'
        ? 'quceku run sku-margin --input <SKU核价表>'
        : entry.engine === 'return-pxi'
          ? 'quceku run return-pxi --input <退货明细表>'
          : `（编号 ${entry.code} 属后续上新工具，可先查看脱敏样板口径）`;

  const sampleCmd = entry.engine
    ? `quceku run ${entry.engine} --sample`
    : `quceku try ${entry.code} --sample`;

  return [
    `收到暗号 ${entry.code}「${entry.title}」`,
    entry.summary,
    '',
    '请选择零负担方式开始：',
    `  1) 零数据先看脱敏样板（${entry.sample_note}）：${sampleCmd}`,
    `  2) 传入本机表格直接运行（数据留本机绝不上传）：${runCmd}`,
    '',
    `需要输入：${entry.expected_inputs.join(' / ')}`,
  ].join('\n');
}
