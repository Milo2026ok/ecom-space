const STOPWORDS = new Set<string>([
  // Chinese common & low-information stopwords
  '的', '了', '在', '是', '我', '有', '和', '就', '不', '人', '都', '一', '一个', '上', '也', '很', '到', '说', '要', '去', '你',
  '会', '着', '没有', '看', '好', '自己', '这', '那', '中', '来', '为', '与', '及', '或', '被', '把', '让', '给', '从', '对',
  '向', '于', '而', '但', '但是', '如果', '因为', '所以', '可以', '可能', '需要', '进行', '通过', '使用', '以及', '我们', '他们',
  '它们', '这个', '那个', '这些', '那些', '什么', '怎么', '如何', '为什么', '已经', '还是', '只是', '就是', '然后', '或者', '并且',
  '其中', '这里', '那里', '一些', '所有', '更多', '相关', '文章', '内容', '笔记', '记录', '本地', '文件', '目录', '点击', '查看',
  '阶段', '核对', '结合', '测试', '验证', '方式', '情况', '部分', '方面', '目前', '当前', '主要', '不同', '同时', '直接', '一般',
  '时候', '结果', '问题', '操作', '处理', '整理', '分析', '数据', '信息', '本机', '个人', '默认', '支持', '继续', '保持', '建立',
  '清单', '预算', '方案', '模板', '步骤', '流程', '要点', '核心', '方法', '技巧', '总结', '参考', '说明', '建议', '指标', '工具',
  // English common stopwords & HTML/DOM tag names
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'are', 'was', 'were', 'been', 'will', 'would', 'could', 'should',
  'into', 'about', 'over', 'after', 'before', 'between', 'under', 'above', 'your', 'our', 'their', 'they', 'them', 'then', 'than',
  'when', 'where', 'what', 'which', 'while', 'http', 'https', 'www', 'com', 'org', 'net', 'html', 'htm', 'markdown', 'json', 'pdf',
  'script', 'style', 'div', 'span', 'body', 'head', 'meta', 'link', 'href', 'src', 'class', 'img', 'svg', 'table', 'tbody', 'thead',
  'tr', 'td', 'th', 'button', 'input', 'form', 'section', 'article', 'header', 'footer', 'nav', 'main', 'aside', 'iframe', 'alert',
  'xss', 'console', 'window', 'document', 'function', 'return', 'const', 'var', 'let',
]);

let cachedZhSegmenter: Intl.Segmenter | null | undefined;

function getZhSegmenter(): Intl.Segmenter | null {
  if (cachedZhSegmenter !== undefined) return cachedZhSegmenter;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      cachedZhSegmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
    } else {
      cachedZhSegmenter = null;
    }
  } catch {
    cachedZhSegmenter = null;
  }
  return cachedZhSegmenter;
}

function isValidToken(token: string): boolean {
  if (!token || token.length < 2 || token.length > 24) return false;
  if (/^\d+$/.test(token)) return false;
  if (STOPWORDS.has(token)) return false;
  return /[\u4e00-\u9fa5a-z]/i.test(token);
}

/**
 * Deterministic local Chinese + Latin tokenizer using Intl.Segmenter('zh-CN') with CJK 2-gram fallback.
 * Strips HTML tags and script/style blocks prior to tokenization.
 */
export function tokenizeText(text: string): string[] {
  const cleaned = text
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/?[a-z][a-z0-9:-]*(?:\s[^>]*)?>/gi, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[^\u4e00-\u9fa5A-Za-z0-9_-]+/g, ' ')
    .trim();

  if (!cleaned) return [];

  const tokens: string[] = [];
  const segmenter = getZhSegmenter();

  if (segmenter) {
    for (const part of segmenter.segment(cleaned)) {
      if (!part.isWordLike) continue;
      const t = part.segment.trim().toLowerCase();
      if (isValidToken(t)) {
        tokens.push(t);
      }
    }
  }

  // Fallback / supplement: if Intl.Segmenter unavailable or yielded no CJK multi-char tokens, extract CJK 2-grams
  const hasCjk = /[\u4e00-\u9fa5]{2,}/.test(cleaned);
  const hasCjkTokens = tokens.some((t) => /[\u4e00-\u9fa5]{2,}/.test(t));
  if (!segmenter || (hasCjk && !hasCjkTokens)) {
    const cjkRuns = cleaned.match(/[\u4e00-\u9fa5]{2,}/g) || [];
    for (const run of cjkRuns) {
      for (let i = 0; i < run.length - 1; i += 1) {
        const gram = run.slice(i, i + 2);
        if (isValidToken(gram)) tokens.push(gram);
      }
    }
    const latinWords = cleaned.match(/[A-Za-z][A-Za-z0-9_-]{1,23}/g) || [];
    for (const w of latinWords) {
      const lower = w.toLowerCase();
      if (isValidToken(lower)) tokens.push(lower);
    }
  }

  return tokens;
}

/**
 * Extracts top keywords from a single document using term frequency + position bonus.
 */
export function extractKeywords(text: string, maxKeywords = 8, boostTerms: string[] = []): string[] {
  const scores = new Map<string, number>();

  for (const term of boostTerms) {
    const t = term.trim().toLowerCase();
    if (isValidToken(t)) {
      scores.set(t, (scores.get(t) || 0) + 4);
    }
  }

  const tokens = tokenizeText(text);
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const posWeight = i < 20 ? 1.5 : 1.0;
    scores.set(tok, (scores.get(tok) || 0) + posWeight);
  }

  return Array.from(scores.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxKeywords)
    .map(([term]) => term);
}

/**
 * Computes deterministic TF-IDF scores across multiple documents.
 */
export function computeCorpusTfIdf(
  docs: Array<{ id: string; text: string; boostTerms?: string[] }>,
  topPerDoc = 8,
): {
  perDoc: Map<string, Array<{ term: string; score: number }>>;
  globalWeights: Map<string, number>;
} {
  const docTokens = new Map<string, string[]>();
  const df = new Map<string, number>();
  const n = Math.max(1, docs.length);

  for (const doc of docs) {
    const toks = tokenizeText(doc.text);
    const boosted = [...toks];
    for (const b of doc.boostTerms || []) {
      const clean = b.trim().toLowerCase();
      if (isValidToken(clean)) {
        boosted.push(clean, clean, clean);
      }
    }
    docTokens.set(doc.id, boosted);
    const unique = new Set(boosted);
    for (const term of unique) {
      df.set(term, (df.get(term) || 0) + 1);
    }
  }

  const perDoc = new Map<string, Array<{ term: string; score: number }>>();
  const globalWeights = new Map<string, number>();

  for (const doc of docs) {
    const toks = docTokens.get(doc.id) || [];
    const tf = new Map<string, number>();
    for (const t of toks) {
      tf.set(t, (tf.get(t) || 0) + 1);
    }
    const total = Math.max(1, toks.length);
    const scored: Array<{ term: string; score: number }> = [];
    for (const [term, count] of tf.entries()) {
      const idf = Math.log((n + 1) / ((df.get(term) || 1) + 0.5)) + 1;
      const score = Number(((count / total) * 10 * idf).toFixed(4));
      scored.push({ term, score });
      globalWeights.set(term, Number(((globalWeights.get(term) || 0) + score).toFixed(4)));
    }
    scored.sort((a, b) => b.score - a.score || a.term.localeCompare(b.term));
    perDoc.set(doc.id, scored.slice(0, topPerDoc));
  }

  return { perDoc, globalWeights };
}
