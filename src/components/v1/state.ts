export type PerspectiveKey = 'taotian' | 'doudian' | 'pdd' | 'xhs';

export interface Qv1State {
  perspective: PerspectiveKey;
  ignoredBriefIds: string[];
  usefulBriefIds: string[];
  savedWeaponIds: string[];
  savedCaseIds: string[];
  savedArticleIds: string[];
  savedToolIds: string[];
  [key: string]: unknown;
}

export const V1_STATE_KEY = 'quceku_v1_state';
export const BASE_FILTERED_NOISE = 14;

export const PERSPECTIVE_OPTIONS: { key: PerspectiveKey; label: string; note: string }[] = [
  {
    key: 'taotian',
    label: '淘天日常经营',
    note: '优先聚焦生意参谋、万相台全站推广、大促叠券毛利与体验分 PXI',
  },
  {
    key: 'doudian',
    label: '抖店日常经营',
    note: '优先聚焦罗盘异常归因、达人佣金破价体检与直播手卡避坑',
  },
  {
    key: 'pdd',
    label: '拼多多日常经营',
    note: '优先聚焦低客单毛利红线、仅退款退货归因与临期清仓回笼',
  },
  {
    key: 'xhs',
    label: '小红书日常经营',
    note: '优先聚焦主图卖点重排、达人分销净毛利与多平台周报拼表',
  },
];

const VALID_PERSPECTIVES = new Set<string>(['taotian', 'doudian', 'pdd', 'xhs']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim() && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function readRawRecord(): Record<string, unknown> {
  try {
    const raw = window.localStorage.getItem(V1_STATE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return isPlainRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function readV1State(): Qv1State {
  const raw = readRawRecord();
  const perspective: PerspectiveKey =
    typeof raw.perspective === 'string' && VALID_PERSPECTIVES.has(raw.perspective)
      ? (raw.perspective as PerspectiveKey)
      : 'taotian';

  return {
    ...raw,
    perspective,
    ignoredBriefIds: normalizeIdList(raw.ignoredBriefIds),
    usefulBriefIds: normalizeIdList(raw.usefulBriefIds),
    savedWeaponIds: normalizeIdList(raw.savedWeaponIds),
    savedCaseIds: normalizeIdList(raw.savedCaseIds),
    savedArticleIds: normalizeIdList(raw.savedArticleIds),
    savedToolIds: normalizeIdList(raw.savedToolIds),
  };
}

export function writeV1State(next: Qv1State): Qv1State {
  const existingRaw = readRawRecord();
  const merged: Qv1State = {
    ...existingRaw,
    ...next,
    perspective: VALID_PERSPECTIVES.has(next.perspective) ? next.perspective : 'taotian',
    ignoredBriefIds: normalizeIdList(next.ignoredBriefIds),
    usefulBriefIds: normalizeIdList(next.usefulBriefIds),
    savedWeaponIds: normalizeIdList(next.savedWeaponIds),
    savedCaseIds: normalizeIdList(next.savedCaseIds),
    savedArticleIds: normalizeIdList(next.savedArticleIds),
    savedToolIds: normalizeIdList(next.savedToolIds),
  };

  try {
    window.localStorage.setItem(V1_STATE_KEY, JSON.stringify(merged));
  } catch {
    // ignore storage quota / private mode failures
  }
  window.dispatchEvent(new CustomEvent<Qv1State>('quceku:state-change', { detail: merged }));
  return merged;
}

export function updateV1State(updater: (prev: Qv1State) => Qv1State): Qv1State {
  const prev = readV1State();
  return writeV1State(updater(prev));
}

export function toggleArticleSaved(articleId: string): { state: Qv1State; saved: boolean } {
  let saved = false;
  const state = updateV1State((prev) => {
    const exists = prev.savedArticleIds.includes(articleId);
    saved = !exists;
    return {
      ...prev,
      savedArticleIds: exists
        ? prev.savedArticleIds.filter((id) => id !== articleId)
        : [...prev.savedArticleIds, articleId],
    };
  });
  return { state, saved };
}

export function toggleToolSaved(toolId: string): { state: Qv1State; saved: boolean } {
  let saved = false;
  const state = updateV1State((prev) => {
    const exists = prev.savedToolIds.includes(toolId);
    saved = !exists;
    return {
      ...prev,
      savedToolIds: exists
        ? prev.savedToolIds.filter((id) => id !== toolId)
        : [...prev.savedToolIds, toolId],
    };
  });
  return { state, saved };
}

export function toggleWeaponSaved(weaponId: string): { state: Qv1State; saved: boolean } {
  let saved = false;
  const state = updateV1State((prev) => {
    const exists = prev.savedWeaponIds.includes(weaponId);
    saved = !exists;
    return {
      ...prev,
      savedWeaponIds: exists
        ? prev.savedWeaponIds.filter((id) => id !== weaponId)
        : [...prev.savedWeaponIds, weaponId],
    };
  });
  return { state, saved };
}

export function toggleCaseSaved(caseId: string): { state: Qv1State; saved: boolean } {
  let saved = false;
  const state = updateV1State((prev) => {
    const exists = prev.savedCaseIds.includes(caseId);
    saved = !exists;
    return {
      ...prev,
      savedCaseIds: exists
        ? prev.savedCaseIds.filter((id) => id !== caseId)
        : [...prev.savedCaseIds, caseId],
    };
  });
  return { state, saved };
}

export function getVaultCount(state: Qv1State): number {
  return (
    state.savedArticleIds.length +
    state.savedToolIds.length +
    state.savedWeaponIds.length
  );
}

export function getFilteredNoiseCount(state: Qv1State): number {
  return BASE_FILTERED_NOISE + state.ignoredBriefIds.length;
}
