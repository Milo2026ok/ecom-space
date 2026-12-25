export type PerspectiveKey = 'taotian' | 'doudian' | 'pdd' | 'xhs';

export interface Qv1State {
  perspective: PerspectiveKey;
  ignoredBriefIds: string[];
  usefulBriefIds: string[];
  savedWeaponIds: string[];
  savedCaseIds: string[];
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

const DEFAULT_STATE: Qv1State = {
  perspective: 'taotian',
  ignoredBriefIds: [],
  usefulBriefIds: [],
  savedWeaponIds: [],
  savedCaseIds: [],
};

const VALID_PERSPECTIVES = new Set<string>(['taotian', 'doudian', 'pdd', 'xhs']);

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

export function readV1State(): Qv1State {
  try {
    const raw = window.localStorage.getItem(V1_STATE_KEY);
    if (!raw) return { ...DEFAULT_STATE };
    const parsed = JSON.parse(raw) as Partial<Qv1State>;
    const perspective: PerspectiveKey =
      typeof parsed.perspective === 'string' && VALID_PERSPECTIVES.has(parsed.perspective)
        ? (parsed.perspective as PerspectiveKey)
        : 'taotian';
    return {
      perspective,
      ignoredBriefIds: normalizeIdList(parsed.ignoredBriefIds),
      usefulBriefIds: normalizeIdList(parsed.usefulBriefIds),
      savedWeaponIds: normalizeIdList(parsed.savedWeaponIds),
      savedCaseIds: normalizeIdList(parsed.savedCaseIds),
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

export function writeV1State(next: Qv1State): Qv1State {
  const clean: Qv1State = {
    perspective: VALID_PERSPECTIVES.has(next.perspective) ? next.perspective : 'taotian',
    ignoredBriefIds: normalizeIdList(next.ignoredBriefIds),
    usefulBriefIds: normalizeIdList(next.usefulBriefIds),
    savedWeaponIds: normalizeIdList(next.savedWeaponIds),
    savedCaseIds: normalizeIdList(next.savedCaseIds),
  };
  try {
    window.localStorage.setItem(V1_STATE_KEY, JSON.stringify(clean));
  } catch {
    // ignore storage quota / private mode failures
  }
  window.dispatchEvent(new CustomEvent<Qv1State>('quceku:state-change', { detail: clean }));
  return clean;
}

export function updateV1State(updater: (prev: Qv1State) => Qv1State): Qv1State {
  const prev = readV1State();
  return writeV1State(updater(prev));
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
  return state.savedWeaponIds.length + state.savedCaseIds.length;
}

export function getFilteredNoiseCount(state: Qv1State): number {
  return BASE_FILTERED_NOISE + state.ignoredBriefIds.length;
}
