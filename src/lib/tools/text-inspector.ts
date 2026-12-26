export interface TextStats {
  cjkChars: number;
  latinWords: number;
  digits: number;
  totalChars: number;
  totalCharsNoSpaces: number;
  paragraphs: number;
  lines: number;
  sentences: number;
  readingMinutes: number;
}

export interface InspectMatch {
  term: string;
  kind: 'banned' | 'cliche' | 'replace';
  index: number;
  length: number;
  line: number;
  replacement?: string;
}

export interface ReplacementRule {
  find: string;
  replace: string;
}

export interface InspectResult {
  matches: InspectMatch[];
  countsByTerm: Array<{ term: string; kind: 'banned' | 'cliche' | 'replace'; count: number; replacement?: string }>;
  bannedHits: number;
  clicheHits: number;
  replaceHits: number;
}

export interface DiffLine {
  type: 'equal' | 'add' | 'remove';
  text: string;
  oldLine: number | null;
  newLine: number | null;
}

export interface DiffResult {
  lines: DiffLine[];
  addedCount: number;
  removedCount: number;
  unchangedCount: number;
}

export const DEFAULT_BANNED_TERMS: string[] = [
  '全网最低',
  '绝对',
  '第一',
  '国家级',
  '百分百',
  '包治',
  '无敌',
  '必赚',
];

export const DEFAULT_CLICHE_TERMS: string[] = [
  '赋能',
  '抓手',
  '闭环思维',
  '降维打击',
  '底层逻辑',
  '组合拳',
  '心智占领',
  '重塑格局',
];

export function analyzeTextStats(text: string): TextStats {
  const source = String(text ?? '');
  const normalized = source.replace(/\r\n?/g, '\n');

  const cjkChars = (normalized.match(/[\u4e00-\u9fff]/g) || []).length;
  const latinWords = (normalized.match(/[A-Za-z]+(?:[-'][A-Za-z]+)*/g) || []).length;
  const digits = (normalized.match(/[0-9]/g) || []).length;
  const totalChars = normalized.length;
  const totalCharsNoSpaces = normalized.replace(/\s/g, '').length;
  const lines = normalized.length ? normalized.split('\n').length : 0;
  const paragraphs = normalized
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter(Boolean).length;
  const sentences = normalized
    .split(/[。！？!?；;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean).length;

  const readingMinutes =
    cjkChars === 0 && latinWords === 0
      ? 0
      : Math.max(1, Math.ceil(cjkChars / 450 + latinWords / 220));

  return {
    cjkChars,
    latinWords,
    digits,
    totalChars,
    totalCharsNoSpaces,
    paragraphs,
    lines,
    sentences,
    readingMinutes,
  };
}

export function parseTermList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of String(raw || '').split(/[\n,，、;；]+/)) {
    const clean = part.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function parseReplacementRules(raw: string): ReplacementRule[] {
  const rules: ReplacementRule[] = [];
  const seen = new Set<string>();
  for (const line of String(raw || '').replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const arrowMatch = trimmed.match(/^(.+?)\s*(?:=>|->|→|=)\s*(.*)$/);
    if (!arrowMatch) continue;
    const find = arrowMatch[1].trim();
    const replace = arrowMatch[2].trim();
    if (find && !seen.has(find)) {
      seen.add(find);
      rules.push({ find, replace });
    }
  }
  return rules;
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

export function inspectTextRules(
  text: string,
  options: {
    bannedTerms?: string[];
    clicheTerms?: string[];
    replacements?: ReplacementRule[];
  } = {}
): InspectResult {
  const source = String(text ?? '');
  const bannedTerms = options.bannedTerms ?? DEFAULT_BANNED_TERMS;
  const clicheTerms = options.clicheTerms ?? DEFAULT_CLICHE_TERMS;
  const replacements = options.replacements ?? [];

  const matches: InspectMatch[] = [];
  const countMap = new Map<
    string,
    { term: string; kind: 'banned' | 'cliche' | 'replace'; count: number; replacement?: string }
  >();

  const scan = (term: string, kind: 'banned' | 'cliche' | 'replace', replacement?: string) => {
    if (!term) return;
    let pos = 0;
    let hits = 0;
    while (pos <= source.length - term.length) {
      const idx = source.indexOf(term, pos);
      if (idx === -1) break;
      matches.push({
        term,
        kind,
        index: idx,
        length: term.length,
        line: lineNumberAt(source, idx),
        replacement,
      });
      hits += 1;
      pos = idx + term.length;
    }
    if (hits > 0) {
      const key = `${kind}:${term}`;
      countMap.set(key, { term, kind, count: hits, replacement });
    }
  };

  for (const term of bannedTerms) scan(term, 'banned');
  for (const term of clicheTerms) scan(term, 'cliche');
  for (const rule of replacements) scan(rule.find, 'replace', rule.replace);

  matches.sort((a, b) => a.index - b.index || b.length - a.length);

  let bannedHits = 0;
  let clicheHits = 0;
  let replaceHits = 0;
  for (const m of matches) {
    if (m.kind === 'banned') bannedHits += 1;
    else if (m.kind === 'cliche') clicheHits += 1;
    else replaceHits += 1;
  }

  return {
    matches,
    countsByTerm: Array.from(countMap.values()).sort((a, b) => b.count - a.count),
    bannedHits,
    clicheHits,
    replaceHits,
  };
}

export function applyTextReplacements(text: string, replacements: ReplacementRule[]): string {
  let out = String(text ?? '');
  for (const rule of replacements) {
    if (!rule.find) continue;
    out = out.split(rule.find).join(rule.replace);
  }
  return out;
}

/**
 * Line-level LCS diff between two versions of text.
 */
export function diffTextLines(oldText: string, newText: string): DiffResult {
  const a = String(oldText ?? '').replace(/\r\n?/g, '\n').split('\n');
  const b = String(newText ?? '').replace(/\r\n?/g, '\n').split('\n');

  const n = a.length;
  const m = b.length;

  // Guard against extreme line counts to stay fast in browser
  if (n * m > 250000) {
    const lines: DiffLine[] = [];
    const max = Math.max(n, m);
    let addedCount = 0;
    let removedCount = 0;
    let unchangedCount = 0;
    for (let i = 0; i < max; i += 1) {
      if (i < n && i < m && a[i] === b[i]) {
        lines.push({ type: 'equal', text: a[i], oldLine: i + 1, newLine: i + 1 });
        unchangedCount += 1;
      } else {
        if (i < n) {
          lines.push({ type: 'remove', text: a[i], oldLine: i + 1, newLine: null });
          removedCount += 1;
        }
        if (i < m) {
          lines.push({ type: 'add', text: b[i], oldLine: null, newLine: i + 1 });
          addedCount += 1;
        }
      }
    }
    return { lines, addedCount, removedCount, unchangedCount };
  }

  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  let addedCount = 0;
  let removedCount = 0;
  let unchangedCount = 0;

  while (i < n && j < m) {
    if (a[i] === b[j]) {
      lines.push({ type: 'equal', text: a[i], oldLine: i + 1, newLine: j + 1 });
      unchangedCount += 1;
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ type: 'remove', text: a[i], oldLine: i + 1, newLine: null });
      removedCount += 1;
      i += 1;
    } else {
      lines.push({ type: 'add', text: b[j], oldLine: null, newLine: j + 1 });
      addedCount += 1;
      j += 1;
    }
  }

  while (i < n) {
    lines.push({ type: 'remove', text: a[i], oldLine: i + 1, newLine: null });
    removedCount += 1;
    i += 1;
  }
  while (j < m) {
    lines.push({ type: 'add', text: b[j], oldLine: null, newLine: j + 1 });
    addedCount += 1;
    j += 1;
  }

  return { lines, addedCount, removedCount, unchangedCount };
}
