import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readPreferences, savePreferences } from './archive.js';
import { CODE_CATALOG, OFFLINE_BRIEFS_FALLBACK } from './fixtures.js';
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
  let sourceUsed = 'builtin-offline-fallback';
  let offlineFallback = true;

  if (options.source) {
    if (/^https?:\/\//i.test(options.source)) {
      try {
        const res = await fetch(options.source, { signal: AbortSignal.timeout(4000) });
        if (res.ok) {
          const json = (await res.json()) as BriefFeed;
          if (Array.isArray(json.items)) {
            feed = json;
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
        const json = JSON.parse(readFileSync(abs, 'utf8')) as BriefFeed;
        if (Array.isArray(json.items)) {
          feed = json;
          sourceUsed = abs;
          offlineFallback = false;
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
          : `（编号 ${entry.code} 属后续上新弹药，可先查看脱敏样板口径）`;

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
