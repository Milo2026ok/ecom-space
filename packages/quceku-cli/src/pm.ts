import { createHash, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  ensureArchive,
  readJsonFile,
  readPreferences,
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

function assertCompatibleSchemaVersion(filePath: string): void {
  if (!existsSync(filePath)) return;
  const raw = readJsonFile<Record<string, unknown>>(filePath);
  if (!raw) return;
  const schemaVer = typeof raw.schema_version === 'number' ? raw.schema_version : 1;
  const formatVer = typeof raw.format_version === 'number' ? raw.format_version : 1;
  const highest = Math.max(schemaVer, formatVer);
  if (highest > CURRENT_PM_SCHEMA_VERSION) {
    throw new Error(
      `检测到更高版本的记忆库格式（schema_version=${highest}），当前客户端仅支持 v${CURRENT_PM_SCHEMA_VERSION}，已拒绝覆盖写入：${filePath}`,
    );
  }
}

function withStoreLock<T>(storePaths: PmStorePaths, fn: () => T): T {
  mkdirSync(storePaths.storeDir, { recursive: true });
  let fd: number | null = null;
  for (let attempt = 0; attempt < 25; attempt += 1) {
    try {
      fd = openSync(storePaths.lockFile, 'wx');
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EEXIST') throw err;
      // Clean stale lock older than 15 seconds
      try {
        const st = statSync(storePaths.lockFile);
        if (Date.now() - st.mtimeMs > 15_000) {
          unlinkSync(storePaths.lockFile);
          continue;
        }
      } catch {
        continue;
      }
      // Brief synchronous wait
      const end = Date.now() + 12;
      while (Date.now() < end) {
        // spin briefly
      }
    }
  }
  if (fd === null) {
    throw new Error(`无法获取本机记忆库写锁（${storePaths.lockFile}），请稍后重试。`);
  }
  try {
    closeSync(fd);
    return fn();
  } finally {
    try {
      if (existsSync(storePaths.lockFile)) unlinkSync(storePaths.lockFile);
    } catch {
      // ignore
    }
  }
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
  if (!existsSync(paths.memoriesFile)) return defaultMemoriesStore();
  const raw = readJsonFile<Partial<PmMemoriesStore>>(paths.memoriesFile);
  if (!raw) return defaultMemoriesStore();
  return {
    schema_version: typeof raw.schema_version === 'number' ? raw.schema_version : CURRENT_PM_SCHEMA_VERSION,
    format_version: typeof raw.format_version === 'number' ? raw.format_version : CURRENT_PM_SCHEMA_VERSION,
    subset: PM_SUBSET_NAME,
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : formatBeijingIso(),
    projects: Array.isArray(raw.projects) ? raw.projects : [],
    sources: Array.isArray(raw.sources) ? raw.sources : [],
    memories: Array.isArray(raw.memories) ? raw.memories : [],
  };
}

export function savePmMemories(store: PmMemoriesStore, qucekuHome?: string): PmMemoriesStore {
  const paths = getPmStorePaths(qucekuHome);
  return withStoreLock(paths, () => {
    assertCompatibleSchemaVersion(paths.memoriesFile);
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
  const libIndex = readJsonFile<LibraryIndex>(archive.libraryIndexFile) || {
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

  // Track topic stats, kinds, related articles, co-occurrence, and recency
  const topicWeight = new Map<string, number>();
  const topicArticles = new Map<string, Set<string>>();
  const topicMemCount = new Map<string, number>();
  const topicKinds = new Map<string, Set<'observation' | 'preference'>>();
  const topicRecency = new Map<string, { recent: number; previous: number }>();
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

  const bumpTopic = (
    rawTopic: string,
    weightDelta: number,
    kind: 'observation' | 'preference',
    tsIso?: string,
    articleId?: string,
    isMemory = false,
  ) => {
    const t = rawTopic.trim();
    if (!t || t.length < 2) return;
    topicWeight.set(t, Number(((topicWeight.get(t) || 0) + weightDelta).toFixed(2)));
    if (!topicKinds.has(t)) topicKinds.set(t, new Set());
    topicKinds.get(t)!.add(kind);
    if (articleId) {
      if (!topicArticles.has(t)) topicArticles.set(t, new Set());
      topicArticles.get(t)!.add(articleId);
    }
    if (isMemory) {
      topicMemCount.set(t, (topicMemCount.get(t) || 0) + 1);
    }
    if (tsIso) {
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
  };

  const bumpCooccurrence = (topics: string[]) => {
    const uniq = Array.from(new Set(topics.map((x) => x.trim()).filter((x) => x.length >= 2))).slice(0, 8);
    for (let i = 0; i < uniq.length; i += 1) {
      for (let j = i + 1; j < uniq.length; j += 1) {
        const [a, b] = uniq[i] < uniq[j] ? [uniq[i], uniq[j]] : [uniq[j], uniq[i]];
        const key = `${a}|||${b}`;
        cooccurrence.set(key, (cooccurrence.get(key) || 0) + 1);
      }
    }
  };

  // Library articles -> objective observations
  for (const art of libIndex.items) {
    const docKey = `article:${art.id}`;
    const extracted = (tfidf.perDoc.get(docKey) || []).slice(0, 5).map((x) => x.term);
    const artTopics = Array.from(new Set([...art.tags, art.category, ...extracted])).filter(
      (t) => t && t !== '未分类',
    );
    for (const t of artTopics) {
      const boost = art.tags.includes(t) ? 2.2 : art.category === t ? 1.6 : 1.0;
      bumpTopic(t, boost, 'observation', art.saved_at, art.id, false);
      addEdge(`article:${art.id}`, `topic:${t}`, boost, 'mentions');
    }
    bumpCooccurrence(artTopics);
  }

  // Active PM memories
  const observations: PmMemoryItem[] = [];
  const preferences: PmMemoryItem[] = [];

  for (const mem of memStore.memories) {
    if (mem.superseded_by) continue;
    if (mem.kind === 'preference') preferences.push(mem);
    else observations.push(mem);

    const docKey = `memory:${mem.id}`;
    const extracted = (tfidf.perDoc.get(docKey) || []).slice(0, 4).map((x) => x.term);
    const memTopics = Array.from(new Set([...mem.topics, ...extracted]));
    for (const t of memTopics) {
      const w = mem.kind === 'preference' ? 2.5 : 1.4;
      bumpTopic(t, w, mem.kind, mem.created_at, undefined, true);
    }
    bumpCooccurrence(memTopics);
  }

  // Explicit preferences from profile/preferences.json
  for (const topic of prefs.useful_topics) {
    bumpTopic(topic, 2.5, 'preference', prefs.updated_at);
    if (!preferences.some((p) => p.topics.includes(topic))) {
      preferences.push({
        id: `pref_topic_${createHash('sha1').update(topic).digest('hex').slice(0, 8)}`,
        kind: 'preference',
        privacy: 'private',
        title: `显式关注主题：${topic}`,
        content: `你在降噪内参或设置中将「${topic}」标记为跟我有关。`,
        topics: [topic],
        created_at: prefs.updated_at,
      });
    }
  }
  for (const dir of prefs.alt_directions) {
    bumpTopic(dir, 2.2, 'preference', prefs.updated_at);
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

  // Build accumulated_topics sorted by weight
  let accumulatedTopics = Array.from(topicWeight.entries())
    .map(([topic, weight]) => {
      const kinds = topicKinds.get(topic);
      const kind: 'observation' | 'preference' | 'mixed' =
        kinds && kinds.has('observation') && kinds.has('preference')
          ? 'mixed'
          : kinds && kinds.has('preference')
            ? 'preference'
            : 'observation';
      const relIds = Array.from(topicArticles.get(topic) || []);
      return {
        topic,
        weight,
        article_count: relIds.length,
        memory_count: topicMemCount.get(topic) || 0,
        kind,
        related_article_ids: relIds,
      };
    })
    .sort((a, b) => b.weight - a.weight || a.topic.localeCompare(b.topic));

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

  // Rising directions
  const risingDirections = Array.from(topicRecency.entries())
    .map(([topic, r]) => ({
      topic,
      recent_count: r.recent,
      previous_count: r.previous,
      delta: r.recent - r.previous,
    }))
    .filter((r) => r.recent_count > 0 && r.delta >= 0)
    .sort((a, b) => b.delta - a.delta || b.recent_count - a.recent_count || a.topic.localeCompare(b.topic))
    .slice(0, 8);

  // Suggested extensions based on co-occurrence bridges
  const suggestedExtensions: GraphAnalysis['suggested_extensions'] = [];
  const sortedPairs = Array.from(cooccurrence.entries()).sort((a, b) => b[1] - a[1]);
  for (const [pair, count] of sortedPairs) {
    const [a, b] = pair.split('|||');
    const wa = topicWeight.get(a) || 0;
    const wb = topicWeight.get(b) || 0;
    const [fromTopic, relatedTopic] = wa >= wb ? [a, b] : [b, a];
    suggestedExtensions.push({
      from_topic: fromTopic,
      related_topic: relatedTopic,
      reason: `你沉淀的「${fromTopic}」与「${relatedTopic}」在本机资料中共同出现 ${count} 次，适合顺手串联成一份实操清单。`,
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
    for (const item of rawProjects) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const p = item as Record<string, unknown>;
      const origId = sanitizeString(p.id, 128);
      const name = sanitizeString(p.name, 200);
      if (!origId || !name) continue;
      const mapped = makeUniqueId(origId, existingProjectIds, seed);
      projectIdMap.set(origId, mapped.id);
      if (mapped.remapped) remappedIds[origId] = mapped.id;
      newProjects.push({
        id: mapped.id,
        name,
        ...(sanitizeString(p.description, 1000) ? { description: sanitizeString(p.description, 1000) } : {}),
        created_at: sanitizeString(p.created_at, 64) || formatBeijingIso(),
      });
    }

    const rawSources = Array.isArray(rec.sources) ? rec.sources : [];
    const newSources: PmSource[] = [];
    const allowedSourceTypes = new Set<PmSource['type']>(['library', 'folder', 'tool', 'brief', 'import']);
    for (const item of rawSources) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const s = item as Record<string, unknown>;
      const origId = sanitizeString(s.id, 128);
      const ref = sanitizeString(s.ref, 512);
      if (!origId || !ref) continue;
      const mapped = makeUniqueId(origId, existingSourceIds, seed);
      sourceIdMap.set(origId, mapped.id);
      if (mapped.remapped) remappedIds[origId] = mapped.id;
      const rawType = sanitizeString(s.type, 32) as PmSource['type'];
      newSources.push({
        id: mapped.id,
        type: allowedSourceTypes.has(rawType) ? rawType : 'import',
        ref,
        ...(sanitizeString(s.title, 200) ? { title: sanitizeString(s.title, 200) } : {}),
        created_at: sanitizeString(s.created_at, 64) || formatBeijingIso(),
      });
    }

    // Pass 1: allocate remapped memory IDs first so forward superseded_by references also remap cleanly
    const rawMemories = Array.isArray(rec.memories) ? rec.memories : [];
    const validatedRawMemories: Array<{ origId: string; newId: string; rec: Record<string, unknown> }> = [];
    for (const item of rawMemories) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const m = item as Record<string, unknown>;
      const origId = sanitizeString(m.id, 128);
      const title = sanitizeString(m.title, 300);
      const content = sanitizeString(m.content, 8000);
      if (!origId || (!title && !content)) continue;
      const mapped = makeUniqueId(origId, existingMemoryIds, seed);
      memoryIdMap.set(origId, mapped.id);
      if (mapped.remapped) remappedIds[origId] = mapped.id;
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
        ? analysis.accumulated_topics.slice(0, 12).map((t) => `- **${t.topic}**（权重 ${t.weight}｜关联文章 ${t.article_count} 篇｜性质：${t.kind === 'preference' ? '显式偏好' : t.kind === 'mixed' ? '观察+偏好' : '客观观察'}）`)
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
