import { createHash, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  ensureArchive,
  readJsonFileStrictChecked,
  readPreferences,
  withFileLock,
  writeFileAtomic,
  writeJsonFile,
} from './archive.js';
import { computeCorpusTfIdf } from './text-analyze.js';
import { formatBeijingIso } from './time.js';
import type {
  GraphAnalysis,
  GraphEdge,
  GraphNode,
  LibraryIndex,
  PmEvent,
  PmMemoriesStore,
  PmMemoryItem,
  PmProject,
  PmSource,
  WeeklyHabitBucket,
} from './types.js';

export const CURRENT_PM_SCHEMA_VERSION = 1;
export const PM_SUBSET_NAME = 'quceku-pm-v1' as const;
export const MAX_PM_IMPORT_BYTES = 10 * 1024 * 1024; // 10 MiB
const FORBIDDEN_BRIDGE_PORT = '8765';
const FORBIDDEN_BRIDGE_PATTERNS = [/PersonalMemoryData/i, /PersonalMemoryShare/i];

export interface PmStorePaths {
  storeDir: string;
  eventsFile: string;
  memoriesFile: string;
  graphIndexFile: string;
  lockFile: string;
}

export function getPmStorePaths(qucekuHome?: string): PmStorePaths {
  const archive = ensureArchive(qucekuHome);
  const storeDir = archive.pmStoreDir;
  mkdirSync(storeDir, { recursive: true });
  return {
    storeDir,
    eventsFile: join(storeDir, 'events.jsonl'),
    memoriesFile: join(storeDir, 'memories.json'),
    graphIndexFile: join(storeDir, 'graph-index.json'),
    lockFile: join(storeDir, '.lock'),
  };
}

function defaultMemoriesStore(): PmMemoriesStore {
  return {
    schema_version: CURRENT_PM_SCHEMA_VERSION,
    format_version: CURRENT_PM_SCHEMA_VERSION,
    subset: PM_SUBSET_NAME,
    updated_at: formatBeijingIso(),
    projects: [],
    sources: [],
    memories: [],
  };
}

function assertValidVersionField(value: unknown, fieldName: string, filePath: string): void {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new Error(
      `检测到未知或无效的记忆库版本号（${fieldName}=${String(value)}），已拒绝读写以防破坏数据：${filePath}`,
    );
  }
  if (value > CURRENT_PM_SCHEMA_VERSION) {
    throw new Error(
      `检测到更高版本的记忆库格式（${fieldName}=${value}），当前客户端仅支持 v${CURRENT_PM_SCHEMA_VERSION}，已拒绝覆盖写入：${filePath}`,
    );
  }
}

function assertCompatibleSchemaVersion(filePath: string): void {
  const res = readJsonFileStrictChecked<unknown>(filePath);
  if (!res.exists) return;
  const raw = res.data;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`记忆库存储文件格式已损坏（顶层非 JSON 对象），已拒绝覆盖：${filePath}`);
  }
  const rec = raw as Record<string, unknown>;
  assertValidVersionField(rec.schema_version, 'schema_version', filePath);
  assertValidVersionField(rec.format_version, 'format_version', filePath);
  if (rec.schema_version === undefined && rec.format_version === undefined) {
    throw new Error(`记忆库存储文件缺少 schema_version / format_version，已拒绝读写：${filePath}`);
  }
}

function withStoreLock<T>(storePaths: PmStorePaths, fn: () => T): T {
  mkdirSync(storePaths.storeDir, { recursive: true });
  return withFileLock(storePaths.lockFile, fn);
}

export function readPmEvents(qucekuHome?: string): PmEvent[] {
  const paths = getPmStorePaths(qucekuHome);
  if (!existsSync(paths.eventsFile)) return [];
  const lines = readFileSync(paths.eventsFile, 'utf8').split(/\r?\n/).filter((l) => l.trim().length > 0);
  const events: PmEvent[] = [];
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as PmEvent;
      if (parsed && typeof parsed.id === 'string' && typeof parsed.type === 'string') {
        events.push(parsed);
      }
    } catch {
      // skip corrupted line safely
    }
  }
  return events;
}

export function appendPmEvent(
  type: PmEvent['type'],
  payload: Record<string, unknown>,
  qucekuHome?: string,
  timestamp?: string,
): PmEvent {
  const paths = getPmStorePaths(qucekuHome);
  const event: PmEvent = {
    id: `evt_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`,
    type,
    timestamp: timestamp || formatBeijingIso(),
    payload,
  };
  return withStoreLock(paths, () => {
    appendFileSync(paths.eventsFile, `${JSON.stringify(event)}\n`, 'utf8');
    return event;
  });
}

export function readPmMemories(qucekuHome?: string): PmMemoriesStore {
  const paths = getPmStorePaths(qucekuHome);
  const res = readJsonFileStrictChecked<unknown>(paths.memoriesFile);
  if (!res.exists) return defaultMemoriesStore();
  assertCompatibleSchemaVersion(paths.memoriesFile);
  const raw = res.data as Partial<PmMemoriesStore> | null;
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    !Array.isArray(raw.projects) ||
    !Array.isArray(raw.sources) ||
    !Array.isArray(raw.memories)
  ) {
    throw new Error(`本机记忆存储结构异常（projects/sources/memories 必须为数组），已拒绝读取与覆盖：${paths.memoriesFile}`);
  }
  return {
    schema_version: CURRENT_PM_SCHEMA_VERSION,
    format_version: CURRENT_PM_SCHEMA_VERSION,
    subset: PM_SUBSET_NAME,
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : formatBeijingIso(),
    projects: raw.projects,
    sources: raw.sources,
    memories: raw.memories,
  };
}

export function savePmMemories(store: PmMemoriesStore, qucekuHome?: string): PmMemoriesStore {
  const paths = getPmStorePaths(qucekuHome);
  return withStoreLock(paths, () => {
    // Strictly validate existing on-disk store (ENOENT allowed; null / non-object / non-array fields fail-closed)
    readPmMemories(qucekuHome);
    if (
      !store ||
      typeof store !== 'object' ||
      !Array.isArray(store.projects) ||
      !Array.isArray(store.sources) ||
      !Array.isArray(store.memories)
    ) {
      throw new Error(`待写入的本机记忆存储结构异常（projects/sources/memories 必须为数组），已拒绝写入：${paths.memoriesFile}`);
    }
    const next: PmMemoriesStore = {
      ...store,
      schema_version: CURRENT_PM_SCHEMA_VERSION,
      format_version: CURRENT_PM_SCHEMA_VERSION,
      subset: PM_SUBSET_NAME,
      updated_at: formatBeijingIso(),
    };
    writeJsonFile(paths.memoriesFile, next);
    return next;
  });
}

export function recordPmMemoryItem(
  item: {
    id?: string;
    kind: 'observation' | 'preference';
    title: string;
    content: string;
    topics: string[];
    sourceType?: PmSource['type'];
    sourceRef?: string;
    projectName?: string;
    createdAt?: string;
  },
  qucekuHome?: string,
): PmMemoryItem {
  const paths = getPmStorePaths(qucekuHome);
  return withStoreLock(paths, () => {
    assertCompatibleSchemaVersion(paths.memoriesFile);
    const store = readPmMemories(qucekuHome);
    const now = item.createdAt || formatBeijingIso();

    let projectId: string | null = null;
    if (item.projectName?.trim()) {
      const pName = item.projectName.trim();
      let existingProj = store.projects.find((p) => p.name === pName);
      if (!existingProj) {
        existingProj = {
          id: `proj_${createHash('sha1').update(pName).digest('hex').slice(0, 8)}`,
          name: pName,
          created_at: now,
        };
        store.projects.push(existingProj);
      }
      projectId = existingProj.id;
    }

    let sourceId: string | null = null;
    if (item.sourceRef?.trim()) {
      const ref = item.sourceRef.trim();
      let existingSrc = store.sources.find((s) => s.ref === ref);
      if (!existingSrc) {
        existingSrc = {
          id: `src_${createHash('sha1').update(ref).digest('hex').slice(0, 8)}`,
          type: item.sourceType || 'library',
          ref,
          title: item.title,
          created_at: now,
        };
        store.sources.push(existingSrc);
      }
      sourceId = existingSrc.id;
    }

    const memId = item.id || `mem_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
    const record: PmMemoryItem = {
      id: memId,
      kind: item.kind,
      privacy: 'private',
      title: item.title.trim(),
      content: item.content.trim(),
      topics: Array.from(new Set(item.topics.map((t) => t.trim()).filter(Boolean))),
      project_id: projectId,
      source_id: sourceId,
      superseded_by: null,
      created_at: now,
      updated_at: now,
    };

    const existingIdx = store.memories.findIndex((m) => m.id === memId);
    if (existingIdx >= 0) {
      store.memories[existingIdx] = record;
    } else {
      store.memories.push(record);
    }

    store.updated_at = formatBeijingIso();
    writeJsonFile(paths.memoriesFile, store);
    return record;
  });
}

function getIsoWeekKey(dateInput: Date): string {
  // Shift to Beijing UTC+8
  const d = new Date(dateInput.getTime() + 8 * 60 * 60 * 1000);
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNr = (target.getUTCDay() + 6) % 7;
  target.setUTCDate(target.getUTCDate() - dayNr + 3);
  const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4));
  const diffDays = (target.getTime() - firstThursday.getTime()) / 86_400_000;
  const weekNo = 1 + Math.round((diffDays - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${target.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function buildRecentWeekKeys(weeks: number, now: Date = new Date()): string[] {
  const clamped = Math.max(2, Math.min(52, Math.floor(weeks)));
  const keys: string[] = [];
  const seen = new Set<string>();
  for (let i = clamped - 1; i >= 0; i -= 1) {
    const dt = new Date(now.getTime() - i * 7 * 86_400_000);
    const key = getIsoWeekKey(dt);
    if (!seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }
  return keys;
}

export function rebuildGraphAnalysis(options?: {
  weeks?: number;
  topic?: string;
  qucekuHome?: string;
  now?: Date;
}): GraphAnalysis {
  const weeks = Math.max(2, Math.min(52, options?.weeks ?? 12));
  const now = options?.now || new Date();
  const archive = ensureArchive(options?.qucekuHome);
  const paths = getPmStorePaths(options?.qucekuHome);

  const events = readPmEvents(options?.qucekuHome);
  const memStore = readPmMemories(options?.qucekuHome);
  const prefs = readPreferences(options?.qucekuHome);
  const libIndexRes = readJsonFileStrictChecked<unknown>(archive.libraryIndexFile);
  if (libIndexRes.exists) {
    const rawLib = libIndexRes.data as Partial<LibraryIndex> | null;
    if (!rawLib || typeof rawLib !== 'object' || Array.isArray(rawLib) || !Array.isArray(rawLib.items)) {
      throw new Error(`本机知识库索引已损坏，已拒绝重建图谱：${archive.libraryIndexFile}`);
    }
  }
  const rawLibIndex = libIndexRes.exists ? (libIndexRes.data as Partial<LibraryIndex>) : null;
  const libIndex: LibraryIndex = rawLibIndex
    ? {
        schema_version: typeof rawLibIndex.schema_version === 'string' ? rawLibIndex.schema_version : '1.0.0',
        updated_at: typeof rawLibIndex.updated_at === 'string' ? rawLibIndex.updated_at : formatBeijingIso(),
        items: rawLibIndex.items!,
      }
    : {
        schema_version: '1.0.0',
        updated_at: formatBeijingIso(),
        items: [],
      };

  // Combine corpus documents from library articles + PM memories for TF-IDF
  const corpusDocs: Array<{ id: string; text: string; boostTerms?: string[] }> = [];
  for (const art of libIndex.items) {
    corpusDocs.push({
      id: `article:${art.id}`,
      text: `${art.title} ${art.excerpt} ${art.tags.join(' ')} ${art.category}`,
      boostTerms: [...art.tags, art.category, ...(art.keywords || [])],
    });
  }
  for (const mem of memStore.memories) {
    if (mem.superseded_by) continue;
    corpusDocs.push({
      id: `memory:${mem.id}`,
      text: `${mem.title} ${mem.content} ${mem.topics.join(' ')}`,
      boostTerms: mem.topics,
    });
  }

  const tfidf = computeCorpusTfIdf(corpusDocs, 8);

  // Track topic stats, kinds, related articles, co-occurrence, and recency (case-insensitive & sub-term dedup)
  const canonicalTopicLabel = new Map<string, string>();
  const explicitTopicKeys = new Set<string>();
  const registerExplicit = (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length < 2 || trimmed === '未分类') return '';
    const key = trimmed.toLowerCase();
    explicitTopicKeys.add(key);
    if (!canonicalTopicLabel.has(key)) {
      canonicalTopicLabel.set(key, trimmed);
    }
    return canonicalTopicLabel.get(key)!;
  };

  // Pre-register true explicit tags, categories, standalone memory topics, and preferences
  // (auto-generated mem_art_* topics contain extracted keywords and should resolve against explicit tags)
  for (const art of libIndex.items) {
    for (const tag of art.tags) registerExplicit(tag);
    registerExplicit(art.category);
  }
  for (const mem of memStore.memories) {
    if (mem.superseded_by) continue;
    if (mem.id.startsWith('mem_art_')) continue;
    for (const t of mem.topics) registerExplicit(t);
  }
  for (const t of prefs.useful_topics) registerExplicit(t);
  for (const d of prefs.alt_directions) registerExplicit(d);

  const explicitLabelsList = Array.from(canonicalTopicLabel.values()).sort((a, b) => b.length - a.length);

  const resolveTopic = (raw: string, preferredContainers?: string[]): string => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length < 2 || trimmed === '未分类') return '';
    const key = trimmed.toLowerCase();
    const existing = canonicalTopicLabel.get(key);
    if (existing) return existing;

    // Merge weaker sub-tokens (e.g. "roi" -> "保本ROI", "毛利" -> "毛利底线") into an explicit compound topic
    const containers = preferredContainers && preferredContainers.length > 0 ? preferredContainers : explicitLabelsList;
    const containerMatch = containers.find(
      (label) => label.length > trimmed.length && label.toLowerCase().includes(key),
    );
    if (containerMatch) {
      return containerMatch;
    }

    canonicalTopicLabel.set(key, trimmed);
    return trimmed;
  };

  const topicWeight = new Map<string, number>();
  const topicArticles = new Map<string, Set<string>>();
  const topicMemCount = new Map<string, number>();
  const topicKinds = new Map<string, Set<'observation' | 'preference'>>();
  const topicRecency = new Map<string, { recent: number; previous: number }>();
  const topicDocUnits = new Map<string, Set<string>>();
  const cooccurrence = new Map<string, number>();
  const edges: GraphEdge[] = [];
  const edgeMap = new Map<string, GraphEdge>();

  const addEdge = (source: string, target: string, weight: number, relation: GraphEdge['relation']) => {
    const key = `${source}-->${target}::${relation}`;
    const existing = edgeMap.get(key);
    if (existing) {
      existing.weight = Number((existing.weight + weight).toFixed(2));
    } else {
      const e: GraphEdge = { source, target, weight: Number(weight.toFixed(2)), relation };
      edgeMap.set(key, e);
      edges.push(e);
    }
  };

  const windowMs = weeks * 7 * 86_400_000;
  const halfWindowMs = windowMs / 2;
  const nowMs = now.getTime();
  const seenRecencyKeys = new Set<string>();

  const bumpTopic = (
    rawTopic: string,
    weightDelta: number,
    kind: 'observation' | 'preference',
    tsIso?: string,
    articleId?: string,
    isMemory = false,
    recencyDedupKey?: string,
    docUnitKey?: string,
  ): string => {
    const t = resolveTopic(rawTopic);
    if (!t) return '';
    topicWeight.set(t, Number(((topicWeight.get(t) || 0) + weightDelta).toFixed(2)));
    if (!topicKinds.has(t)) topicKinds.set(t, new Set());
    topicKinds.get(t)!.add(kind);
    if (articleId) {
      if (!topicArticles.has(t)) topicArticles.set(t, new Set());
      topicArticles.get(t)!.add(articleId);
    }
    if (docUnitKey) {
      if (!topicDocUnits.has(t)) topicDocUnits.set(t, new Set());
      topicDocUnits.get(t)!.add(docUnitKey);
    }
    if (isMemory) {
      topicMemCount.set(t, (topicMemCount.get(t) || 0) + 1);
    }
    if (tsIso) {
      const dedupKey = recencyDedupKey ? `${t.toLowerCase()}::${recencyDedupKey}` : undefined;
      if (dedupKey && seenRecencyKeys.has(dedupKey)) return t;
      if (dedupKey) seenRecencyKeys.add(dedupKey);
      const ms = Date.parse(tsIso);
      if (Number.isFinite(ms)) {
        const age = nowMs - ms;
        if (age >= 0 && age <= windowMs) {
          const rec = topicRecency.get(t) || { recent: 0, previous: 0 };
          if (age <= halfWindowMs) rec.recent += 1;
          else rec.previous += 1;
          topicRecency.set(t, rec);
        }
      }
    }
    return t;
  };

  const bumpCooccurrence = (topics: string[]) => {
    const uniq = Array.from(new Set(topics.map((x) => resolveTopic(x)).filter(Boolean))).slice(0, 8);
    for (let i = 0; i < uniq.length; i += 1) {
      for (let j = i + 1; j < uniq.length; j += 1) {
        const [a, b] = uniq[i] < uniq[j] ? [uniq[i], uniq[j]] : [uniq[j], uniq[i]];
        const key = `${a}|||${b}`;
        cooccurrence.set(key, (cooccurrence.get(key) || 0) + 1);
      }
    }
  };

  // Deduplicate co-occurrence by unique document unit (article:<id> or standalone memory:<id>)
  const unitTopicsMap = new Map<string, Set<string>>();
  const recordUnitTopics = (unitKey: string, topics: string[]) => {
    let bucket = unitTopicsMap.get(unitKey);
    if (!bucket) {
      bucket = new Set<string>();
      unitTopicsMap.set(unitKey, bucket);
    }
    for (const t of topics) {
      if (t) bucket.add(t);
    }
  };

  const sourceById = new Map(memStore.sources.map((s) => [s.id, s]));
  const libArticleIdSet = new Set(libIndex.items.map((a) => a.id));

  // Library articles -> objective observations
  for (const art of libIndex.items) {
    const docKey = `article:${art.id}`;
    const explicitOnDoc = Array.from(
      new Set([...art.tags, art.category].map((t) => registerExplicit(t)).filter(Boolean)),
    );
    const extracted = (tfidf.perDoc.get(docKey) || []).slice(0, 5).map((x) => x.term);
    const artTopics = Array.from(
      new Set([
        ...explicitOnDoc,
        ...extracted.map((t) => resolveTopic(t, explicitOnDoc)).filter(Boolean),
      ]),
    );
    const tagLowerSet = new Set(art.tags.map((x) => x.trim().toLowerCase()));
    const catLower = art.category.trim().toLowerCase();
    for (const t of artTopics) {
      const boost = tagLowerSet.has(t.toLowerCase()) ? 2.2 : catLower === t.toLowerCase() ? 1.6 : 1.0;
      const canonical = bumpTopic(t, boost, 'observation', art.saved_at, art.id, false, docKey, docKey);
      if (canonical) addEdge(docKey, `topic:${canonical}`, boost, 'mentions');
    }
    recordUnitTopics(docKey, artTopics);
  }

  // Active PM memories (back-link source_id -> library article & deduplicate recency + co-occurrence unit)
  const observations: PmMemoryItem[] = [];
  const preferences: PmMemoryItem[] = [];

  for (const mem of memStore.memories) {
    if (mem.superseded_by) continue;
    if (mem.kind === 'preference') preferences.push(mem);
    else observations.push(mem);

    const linkedSource = mem.source_id ? sourceById.get(mem.source_id) : undefined;
    const linkedArticleId =
      linkedSource && linkedSource.type === 'library' && linkedSource.ref
        ? linkedSource.ref
        : undefined;
    const isRealLibraryArticle = Boolean(linkedArticleId && libArticleIdSet.has(linkedArticleId));
    const unitKey = linkedArticleId ? `article:${linkedArticleId}` : `memory:${mem.id}`;

    const docKey = `memory:${mem.id}`;
    const isAutoArtMem = mem.id.startsWith('mem_art_');
    const explicitOnMem = isAutoArtMem
      ? []
      : Array.from(new Set(mem.topics.map((t) => registerExplicit(t)).filter(Boolean)));
    const memContainers = isAutoArtMem
      ? Array.from(unitTopicsMap.get(unitKey) || []).sort((a, b) => b.length - a.length)
      : explicitOnMem;
    const extracted = (tfidf.perDoc.get(docKey) || []).slice(0, 4).map((x) => x.term);
    const memTopics = Array.from(
      new Set([
        ...explicitOnMem,
        ...(isAutoArtMem ? mem.topics : []).map((t) => resolveTopic(t, memContainers)).filter(Boolean),
        ...extracted.map((t) => resolveTopic(t, memContainers)).filter(Boolean),
      ]),
    );
    for (const t of memTopics) {
      const w = mem.kind === 'preference' ? 2.5 : 1.4;
      const canonical = bumpTopic(t, w, mem.kind, mem.created_at, linkedArticleId, true, unitKey, unitKey);
      if (isRealLibraryArticle && linkedArticleId && canonical) {
        addEdge(`article:${linkedArticleId}`, `topic:${canonical}`, 0.8, 'mentions');
      }
    }
    recordUnitTopics(unitKey, memTopics);
  }

  // Compute co-occurrence strictly once per unique document unit (article or standalone note)
  for (const unitTopics of unitTopicsMap.values()) {
    bumpCooccurrence(Array.from(unitTopics));
  }

  // Explicit preferences from profile/preferences.json
  for (const topic of prefs.useful_topics) {
    bumpTopic(topic, 2.5, 'preference', prefs.updated_at, undefined, true, `pref:${topic}`);
    if (!preferences.some((p) => p.topics.includes(topic))) {
      preferences.push({
        id: `pref_topic_${createHash('sha1').update(topic).digest('hex').slice(0, 8)}`,
        kind: 'preference',
        privacy: 'private',
        title: `显式关注主题：${topic}`,
        content: `你在偏好记录或设置中将「${topic}」标记为重点关注。`,
        topics: [topic],
        created_at: prefs.updated_at,
      });
    }
  }
  for (const dir of prefs.alt_directions) {
    bumpTopic(dir, 2.2, 'preference', prefs.updated_at, undefined, true, `alt:${dir}`);
    if (!preferences.some((p) => p.title.includes(dir))) {
      preferences.push({
        id: `pref_dir_${createHash('sha1').update(dir).digest('hex').slice(0, 8)}`,
        kind: 'preference',
        privacy: 'private',
        title: `显式备选方向：${dir}`,
        content: `你主动留存的探索方向：${dir}。`,
        topics: [dir],
        created_at: prefs.updated_at,
      });
    }
  }

  // Events -> weekly trends & tool usage nodes
  const weekKeys = buildRecentWeekKeys(weeks, now);
  const weekMap = new Map<string, WeeklyHabitBucket>();
  for (const wk of weekKeys) {
    weekMap.set(wk, { week: wk, articles: 0, tools: 0, notes: 0, total: 0 });
  }

  const toolCounts = new Map<string, number>();
  let totalToolRuns = 0;

  for (const evt of events) {
    const ms = Date.parse(evt.timestamp);
    if (Number.isFinite(ms)) {
      const wk = getIsoWeekKey(new Date(ms));
      const bucket = weekMap.get(wk);
      if (bucket) {
        if (evt.type === 'article_clipped' || evt.type === 'article_saved') bucket.articles += 1;
        else if (evt.type === 'note_saved') bucket.notes += 1;
        else if (evt.type === 'tool_run') bucket.tools += 1;
        bucket.total = bucket.articles + bucket.notes + bucket.tools;
      }
    }
    if (evt.type === 'tool_run') {
      totalToolRuns += 1;
      const toolName = typeof evt.payload.tool === 'string' ? evt.payload.tool : '';
      if (toolName) {
        toolCounts.set(toolName, (toolCounts.get(toolName) || 0) + 1);
        const toolTopics = Array.isArray(evt.payload.topics)
          ? evt.payload.topics.filter((x): x is string => typeof x === 'string')
          : [];
        for (const t of toolTopics) {
          bumpTopic(t, 1.2, 'observation', evt.timestamp);
          addEdge(`tool:${toolName}`, `topic:${t}`, 1.2, 'used_tool');
        }
      }
    }
  }

  // Build accumulated_topics sorted by weight, filtering weak single-doc auto-extracted noise when explicit topics exist
  const rawAccumulated = Array.from(topicWeight.entries())
    .map(([topic, weight]) => {
      const kinds = topicKinds.get(topic);
      const kind: 'observation' | 'preference' | 'mixed' =
        kinds && kinds.has('observation') && kinds.has('preference')
          ? 'mixed'
          : kinds && kinds.has('preference')
            ? 'preference'
            : 'observation';
      const relIds = Array.from(topicArticles.get(topic) || []);
      const isExplicit = explicitTopicKeys.has(topic.toLowerCase());
      const unitCount = topicDocUnits.get(topic)?.size || relIds.length;
      return {
        topic,
        weight,
        article_count: relIds.length,
        memory_count: topicMemCount.get(topic) || 0,
        kind,
        related_article_ids: relIds,
        _isExplicit: isExplicit,
        _unitCount: unitCount,
      };
    })
    .sort((a, b) => b.weight - a.weight || a.topic.localeCompare(b.topic));

  const strongCount = rawAccumulated.filter((t) => t._isExplicit || t._unitCount >= 2).length;
  let accumulatedTopics = rawAccumulated
    .filter((t) => strongCount < 4 || t._isExplicit || t._unitCount >= 2 || t.weight >= 2.2)
    .map(({ _isExplicit: _e, _unitCount: _u, ...rest }) => rest);

  if (options?.topic?.trim()) {
    const q = options.topic.trim().toLowerCase();
    const matched = accumulatedTopics.filter((t) => t.topic.toLowerCase().includes(q));
    if (matched.length > 0) {
      accumulatedTopics = matched;
    }
  }

  const topTopics = accumulatedTopics.slice(0, 24);
  const topTopicSet = new Set(topTopics.map((t) => t.topic));

  // Add topic-topic cooccurrence edges
  for (const [pair, count] of cooccurrence.entries()) {
    const [a, b] = pair.split('|||');
    if (topTopicSet.has(a) && topTopicSet.has(b)) {
      addEdge(`topic:${a}`, `topic:${b}`, count, 'cooccurs');
    }
  }

  // Rising directions (only include active retained topics)
  const risingDirections = Array.from(topicRecency.entries())
    .filter(([topic]) => topTopicSet.has(topic))
    .map(([topic, r]) => ({
      topic,
      recent_count: r.recent,
      previous_count: r.previous,
      delta: r.recent - r.previous,
    }))
    .filter((r) => r.recent_count > 0 && r.delta >= 0)
    .sort((a, b) => b.delta - a.delta || b.recent_count - a.recent_count || a.topic.localeCompare(b.topic))
    .slice(0, 8);

  // Suggested extensions based on deduplicated co-occurrence features (varied, non-repetitive copy)
  const suggestedExtensions: GraphAnalysis['suggested_extensions'] = [];
  const sortedPairs = Array.from(cooccurrence.entries())
    .filter(([pair]) => {
      const [a, b] = pair.split('|||');
      return topTopicSet.has(a) && topTopicSet.has(b);
    })
    .sort((a, b) => b[1] - a[1]);
  const usedPairs = new Set<string>();
  for (const [pair, count] of sortedPairs) {
    const [a, b] = pair.split('|||');
    if (usedPairs.has(pair)) continue;
    usedPairs.add(pair);
    const wa = topicWeight.get(a) || 0;
    const wb = topicWeight.get(b) || 0;
    const [fromTopic, relatedTopic] = wa >= wb ? [a, b] : [b, a];
    const fromArts = topicArticles.get(fromTopic)?.size || 0;
    const relArts = topicArticles.get(relatedTopic)?.size || 0;
    const hasPref =
      topicKinds.get(fromTopic)?.has('preference') || topicKinds.get(relatedTopic)?.has('preference');
    const idx = suggestedExtensions.length;

    let reason: string;
    if (hasPref) {
      reason = `你重点关注的「${fromTopic}」常与「${relatedTopic}」一并出现（共现 ${count} 次），可围绕两者补齐常见误区与复核步骤。`;
    } else if (count >= 3) {
      reason = `「${fromTopic}」与「${relatedTopic}」高频共振 ${count} 次（覆盖 ${Math.max(fromArts, relArts)} 篇资料），适合沉淀为可复用的检查清单。`;
    } else if (idx % 3 === 0) {
      reason = `在「${fromTopic}」相关资料中多次带出「${relatedTopic}」（${count} 次），下次整理可把两者的决策指标放在同一页对照。`;
    } else if (idx % 3 === 1) {
      reason = `「${fromTopic}」偏主线积累，「${relatedTopic}」偏配套细节（共现 ${count} 次），适合顺手补记 1–2 个反面案例。`;
    } else {
      reason = `「${fromTopic}」与「${relatedTopic}」在本机记录中产生 ${count} 次交集，后续检索时建议合并标签一起回看。`;
    }

    suggestedExtensions.push({
      from_topic: fromTopic,
      related_topic: relatedTopic,
      reason,
      weight: count,
    });
    if (suggestedExtensions.length >= 6) break;
  }

  // Build graph nodes (topics + top related articles + tools)
  const nodes: GraphNode[] = [];
  for (const t of topTopics) {
    nodes.push({
      id: `topic:${t.topic}`,
      label: t.topic,
      node_type: 'topic',
      weight: t.weight,
      kind: t.kind,
      meta: {
        article_count: t.article_count,
        memory_count: t.memory_count,
        related_article_ids: t.related_article_ids,
      },
    });
  }
  for (const art of libIndex.items.slice(0, 20)) {
    nodes.push({
      id: `article:${art.id}`,
      label: art.title.slice(0, 28),
      node_type: 'article',
      weight: 1 + art.tags.length * 0.4,
      kind: 'observation',
      meta: {
        id: art.id,
        title: art.title,
        category: art.category,
        tags: art.tags,
        saved_at: art.saved_at,
        html_path: art.files.html,
      },
    });
  }
  for (const [toolName, count] of toolCounts.entries()) {
    nodes.push({
      id: `tool:${toolName}`,
      label: toolName,
      node_type: 'tool',
      weight: count,
      kind: 'observation',
      meta: { runs: count },
    });
  }

  const nodeIdSet = new Set(nodes.map((n) => n.id));
  const filteredEdges = edges.filter((e) => nodeIdSet.has(e.source) && nodeIdSet.has(e.target));

  const analysis: GraphAnalysis = {
    schema_version: CURRENT_PM_SCHEMA_VERSION,
    generated_at: formatBeijingIso(now),
    weeks,
    totals: {
      articles: libIndex.items.length,
      memories: memStore.memories.filter((m) => !m.superseded_by).length,
      observations: observations.length,
      preferences: preferences.length,
      events: events.length,
      tools_run: totalToolRuns,
    },
    accumulated_topics: topTopics,
    rising_directions: risingDirections,
    suggested_extensions: suggestedExtensions,
    observations: observations.slice(-30),
    preferences: preferences.slice(-30),
    weekly_trends: weekKeys.map((wk) => weekMap.get(wk)!),
    nodes,
    edges: filteredEdges,
  };

  // Persist rebuildable graph-index.json atomically (unless topic-filtered query)
  if (!options?.topic) {
    withStoreLock(paths, () => {
      assertCompatibleSchemaVersion(paths.graphIndexFile);
      writeJsonFile(paths.graphIndexFile, analysis);
    });
  }

  return analysis;
}

export interface PmImportResult {
  imported_projects: number;
  imported_sources: number;
  imported_memories: number;
  remapped_ids: Record<string, string>;
}

function sanitizeString(val: unknown, maxLen = 4000): string {
  return typeof val === 'string' ? val.trim().slice(0, maxLen) : '';
}

function makeUniqueId(
  origId: string,
  existingIds: Set<string>,
  seed: string,
): { id: string; remapped: boolean } {
  const safeBase = origId.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 64) || 'item';
  if (!existingIds.has(safeBase)) {
    existingIds.add(safeBase);
    return { id: safeBase, remapped: safeBase !== origId };
  }
  const hash = createHash('sha256').update(`${seed}:${origId}`).digest('hex').slice(0, 6);
  let candidate = `imp_${hash}_${safeBase}`;
  let counter = 1;
  while (existingIds.has(candidate)) {
    counter += 1;
    candidate = `imp_${hash}_${counter}_${safeBase}`;
  }
  existingIds.add(candidate);
  return { id: candidate, remapped: true };
}

/**
 * Strictly validates format_version === 1, size limit, whitelist fields, remaps conflicting IDs & superseded_by,
 * and marks all imported memories private by default.
 */
export function importPmJsonFile(filePath: string, qucekuHome?: string): PmImportResult {
  const abs = resolve(filePath);
  if (!existsSync(abs)) {
    throw new Error(`未找到待导入的 PM JSON 文件：${abs}`);
  }
  const st = statSync(abs);
  if (st.size > MAX_PM_IMPORT_BYTES) {
    throw new Error(`导入文件超过上限（最大 10 MiB），已拒绝导入：${abs}`);
  }

  const rawText = readFileSync(abs, 'utf8');
  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`PM 导入文件 JSON 解析失败：${err instanceof Error ? err.message : String(err)}`);
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('PM 导入文件顶层必须为 JSON 对象。');
  }
  const rec = raw as Record<string, unknown>;
  if (rec.format_version !== 1) {
    throw new Error(`PM 导入校验失败：仅支持 format_version === 1，当前为 ${String(rec.format_version)}`);
  }

  const paths = getPmStorePaths(qucekuHome);
  const seed = createHash('sha256').update(rawText).digest('hex').slice(0, 8);

  const result = withStoreLock(paths, () => {
    assertCompatibleSchemaVersion(paths.memoriesFile);
    const store = readPmMemories(qucekuHome);

    const existingProjectIds = new Set(store.projects.map((p) => p.id));
    const existingSourceIds = new Set(store.sources.map((s) => s.id));
    const existingMemoryIds = new Set(store.memories.map((m) => m.id));

    const projectIdMap = new Map<string, string>();
    const sourceIdMap = new Map<string, string>();
    const memoryIdMap = new Map<string, string>();
    const remappedIds: Record<string, string> = {};

    const rawProjects = Array.isArray(rec.projects) ? rec.projects : [];
    const newProjects: PmProject[] = [];
    const batchProjectFingerprints = new Map<string, string>();
    for (const item of rawProjects) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const p = item as Record<string, unknown>;
      const origId = sanitizeString(p.id, 128);
      const name = sanitizeString(p.name, 200);
      if (!origId || !name) continue;
      const fp = `${origId}::${name}`;
      if (batchProjectFingerprints.has(fp)) continue; // exact same-batch duplicate -> deduplicate
      const mapped = makeUniqueId(origId, existingProjectIds, seed);
      batchProjectFingerprints.set(fp, mapped.id);
      if (!projectIdMap.has(origId)) {
        projectIdMap.set(origId, mapped.id);
      }
      if (mapped.remapped) {
        const remapKey = Object.prototype.hasOwnProperty.call(remappedIds, origId)
          ? `${origId}#${newProjects.length + 1}`
          : origId;
        remappedIds[remapKey] = mapped.id;
      }
      newProjects.push({
        id: mapped.id,
        name,
        ...(sanitizeString(p.description, 1000) ? { description: sanitizeString(p.description, 1000) } : {}),
        created_at: sanitizeString(p.created_at, 64) || formatBeijingIso(),
      });
    }

    const rawSources = Array.isArray(rec.sources) ? rec.sources : [];
    const newSources: PmSource[] = [];
    const batchSourceFingerprints = new Map<string, string>();
    const allowedSourceTypes = new Set<PmSource['type']>(['library', 'folder', 'tool', 'brief', 'import']);
    for (const item of rawSources) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const s = item as Record<string, unknown>;
      const origId = sanitizeString(s.id, 128);
      const ref = sanitizeString(s.ref, 512);
      if (!origId || !ref) continue;
      const fp = `${origId}::${ref}`;
      if (batchSourceFingerprints.has(fp)) continue; // exact same-batch duplicate -> deduplicate
      const mapped = makeUniqueId(origId, existingSourceIds, seed);
      batchSourceFingerprints.set(fp, mapped.id);
      if (!sourceIdMap.has(origId)) {
        sourceIdMap.set(origId, mapped.id);
      }
      if (mapped.remapped) {
        const remapKey = Object.prototype.hasOwnProperty.call(remappedIds, origId)
          ? `${origId}#${newSources.length + 1}`
          : origId;
        remappedIds[remapKey] = mapped.id;
      }
      const rawType = sanitizeString(s.type, 32) as PmSource['type'];
      newSources.push({
        id: mapped.id,
        type: allowedSourceTypes.has(rawType) ? rawType : 'import',
        ref,
        ...(sanitizeString(s.title, 200) ? { title: sanitizeString(s.title, 200) } : {}),
        created_at: sanitizeString(s.created_at, 64) || formatBeijingIso(),
      });
    }

    // Pass 1: deduplicate exact same-batch duplicates & allocate unique IDs without clobbering first mapping
    const rawMemories = Array.isArray(rec.memories) ? rec.memories : [];
    const validatedRawMemories: Array<{ origId: string; newId: string; rec: Record<string, unknown> }> = [];
    const batchMemoryFingerprints = new Set<string>();
    for (const item of rawMemories) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const m = item as Record<string, unknown>;
      const origId = sanitizeString(m.id, 128);
      const title = sanitizeString(m.title, 300);
      const content = sanitizeString(m.content, 8000);
      if (!origId || (!title && !content)) continue;
      const fp = `${origId}::${title}::${content}`;
      if (batchMemoryFingerprints.has(fp)) continue; // exact same-batch duplicate -> deduplicate
      batchMemoryFingerprints.add(fp);
      const mapped = makeUniqueId(origId, existingMemoryIds, seed);
      if (!memoryIdMap.has(origId)) {
        memoryIdMap.set(origId, mapped.id);
      }
      if (mapped.remapped) {
        const remapKey = Object.prototype.hasOwnProperty.call(remappedIds, origId)
          ? `${origId}#${validatedRawMemories.length + 1}`
          : origId;
        remappedIds[remapKey] = mapped.id;
      }
      validatedRawMemories.push({ origId, newId: mapped.id, rec: m });
    }

    // Pass 2: construct whitelisted memories with remapped project_id, source_id, and superseded_by
    const newMemories: PmMemoryItem[] = [];
    for (const entry of validatedRawMemories) {
      const m = entry.rec;
      const rawKind = sanitizeString(m.kind, 32);
      const kind: 'observation' | 'preference' = rawKind === 'preference' ? 'preference' : 'observation';
      const topics = Array.isArray(m.topics)
        ? m.topics
            .filter((t): t is string => typeof t === 'string')
            .map((t) => t.trim().slice(0, 64))
            .filter(Boolean)
            .slice(0, 16)
        : [];
      const rawProjId = sanitizeString(m.project_id, 128);
      const rawSrcId = sanitizeString(m.source_id, 128);
      const rawSuperseded = sanitizeString(m.superseded_by, 128);

      newMemories.push({
        id: entry.newId,
        kind,
        privacy: 'private', // Always private by default on import
        title: sanitizeString(m.title, 300) || sanitizeString(m.content, 60),
        content: sanitizeString(m.content, 8000),
        topics,
        project_id: rawProjId ? projectIdMap.get(rawProjId) || rawProjId : null,
        source_id: rawSrcId ? sourceIdMap.get(rawSrcId) || rawSrcId : null,
        superseded_by: rawSuperseded ? memoryIdMap.get(rawSuperseded) || rawSuperseded : null,
        created_at: sanitizeString(m.created_at, 64) || formatBeijingIso(),
        updated_at: sanitizeString(m.updated_at, 64) || formatBeijingIso(),
      });
    }

    store.projects.push(...newProjects);
    store.sources.push(...newSources);
    store.memories.push(...newMemories);
    store.updated_at = formatBeijingIso();
    writeJsonFile(paths.memoriesFile, store);

    return {
      imported_projects: newProjects.length,
      imported_sources: newSources.length,
      imported_memories: newMemories.length,
      remapped_ids: remappedIds,
    };
  });

  appendPmEvent(
    'pm_imported',
    {
      imported_projects: result.imported_projects,
      imported_sources: result.imported_sources,
      imported_memories: result.imported_memories,
    },
    qucekuHome,
  );
  rebuildGraphAnalysis({ qucekuHome });

  return result;
}

export function exportPmData(options: {
  format: 'json' | 'md';
  outPath?: string;
  qucekuHome?: string;
}): { format: 'json' | 'md'; content: string; outPath?: string } {
  const store = readPmMemories(options.qucekuHome);
  const analysis = rebuildGraphAnalysis({ qucekuHome: options.qucekuHome });

  let content: string;
  if (options.format === 'json') {
    const payload = {
      format_version: CURRENT_PM_SCHEMA_VERSION,
      schema_version: CURRENT_PM_SCHEMA_VERSION,
      subset: PM_SUBSET_NAME,
      exported_at: formatBeijingIso(),
      projects: store.projects,
      sources: store.sources,
      memories: store.memories,
    };
    content = `${JSON.stringify(payload, null, 2)}\n`;
  } else {
    const lines = [
      '# 趣策库本机记忆与主题沉淀导出（quceku-pm-v1）',
      '',
      `- 导出时间：${formatBeijingIso()}`,
      `- 数据子集：\`${PM_SUBSET_NAME}\`（100% 仅保存在本机）`,
      `- 归档文章：${analysis.totals.articles} 篇｜客观观察：${analysis.totals.observations} 条｜显式偏好：${analysis.totals.preferences} 条`,
      '',
      '## 已沉淀主题',
      ...(analysis.accumulated_topics.length > 0
        ? analysis.accumulated_topics.slice(0, 12).map((t) => `- **${t.topic}**（权重 ${t.weight}｜关联 ${t.article_count} 篇 · ${t.memory_count} 条记录｜性质：${t.kind === 'preference' ? '显式偏好' : t.kind === 'mixed' ? '观察+偏好' : '客观观察'}）`)
        : ['- 暂无已沉淀主题。']),
      '',
      '## 客观观察',
      ...(analysis.observations.length > 0
        ? analysis.observations.map((m) => `- [${m.created_at.slice(0, 10)}] **${m.title}**：${m.content}`)
        : ['- 暂无客观观察记录。']),
      '',
      '## 显式偏好',
      ...(analysis.preferences.length > 0
        ? analysis.preferences.map((m) => `- [${m.created_at.slice(0, 10)}] **${m.title}**：${m.content}`)
        : ['- 暂无显式偏好记录。']),
      '',
    ];
    content = lines.join('\n');
  }

  if (options.outPath) {
    const absOut = resolve(options.outPath);
    writeFileAtomic(absOut, content);
    return { format: options.format, content, outPath: absOut };
  }
  return { format: options.format, content };
}

export interface BridgeProbeResult {
  enabled: boolean;
  rejected: boolean;
  fallbackToLocal: boolean;
  reason: string;
}

/**
 * Optional read-only PM bridge (OFF by default).
 * Strictly rejects default port 8765 or any PersonalMemoryData / PersonalMemoryShare path, falling back to local engine.
 */
export function validateOptInPmBridge(options?: {
  optIn?: boolean;
  bridgeUrl?: string;
}): BridgeProbeResult {
  if (!options?.optIn) {
    return {
      enabled: false,
      rejected: false,
      fallbackToLocal: true,
      reason: '外部记忆桥接默认关闭，使用本机 ~/.quceku/pm/store/ 引擎。',
    };
  }

  const raw = options.bridgeUrl?.trim() || '';
  if (!raw) {
    return {
      enabled: false,
      rejected: true,
      fallbackToLocal: true,
      reason: '开启 --opt-in-pm-bridge 时必须显式指定非 8765 端口专属地址，已回退本机引擎。',
    };
  }

  for (const re of FORBIDDEN_BRIDGE_PATTERNS) {
    if (re.test(raw)) {
      return {
        enabled: false,
        rejected: true,
        fallbackToLocal: true,
        reason: '安全策略禁止连接默认外部记忆数据目录，已拒绝并回退本机引擎。',
      };
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return {
      enabled: false,
      rejected: true,
      fallbackToLocal: true,
      reason: `无效的桥接地址：${raw}，已回退本机引擎。`,
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      enabled: false,
      rejected: true,
      fallbackToLocal: true,
      reason: '仅允许 http/https 只读桥接地址，已回退本机引擎。',
    };
  }

  const effectivePort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  if (effectivePort === FORBIDDEN_BRIDGE_PORT) {
    return {
      enabled: false,
      rejected: true,
      fallbackToLocal: true,
      reason: '安全策略严禁探测或连接默认 8765 端口，已立即拒绝并回退本机引擎。',
    };
  }

  return {
    enabled: true,
    rejected: false,
    fallbackToLocal: false,
    reason: `已通过只读桥接安全校验（${parsed.origin}）。`,
  };
}
