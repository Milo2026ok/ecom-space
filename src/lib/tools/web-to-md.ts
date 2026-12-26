export interface WebToMdResult {
  title: string;
  markdown: string;
  plainText: string;
  headings: string[];
  cjkChars: number;
  readingMinutes: number;
}

export interface CoverSvgOptions {
  title: string;
  source?: string;
  date?: string;
  category?: string;
  wordCount?: number;
}

const ENTITY_MAP: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  middot: '·',
  hellip: '…',
  copy: '©',
  yen: '¥',
};

function decodeEntities(text: string): string {
  return String(text || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&([a-z]+);/gi, (match, name: string) => {
      const key = name.toLowerCase();
      return Object.prototype.hasOwnProperty.call(ENTITY_MAP, key) ? ENTITY_MAP[key] : match;
    });
}

function sanitizeHref(raw: string): string {
  const trimmed = decodeEntities(raw).trim();
  if (!trimmed) return '';
  if (/^(?:https?:|mailto:|\/|#)/i.test(trimmed)) return trimmed;
  return '';
}

function stripTagsInline(html: string): string {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function convertInline(html: string): string {
  let out = html;

  // Code inline
  out = out.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner: string) => {
    const clean = decodeEntities(inner.replace(/<[^>]+>/g, '')).trim();
    return clean ? `\`${clean.replace(/`/g, '\\`')}\`` : '';
  });

  // Images
  out = out.replace(/<img\b([^>]*)>/gi, (_, attrs: string) => {
    const altMatch = attrs.match(/\balt\s*=\s*["']([^"']*)["']/i);
    const srcMatch = attrs.match(/\bsrc\s*=\s*["']([^"']*)["']/i);
    const alt = decodeEntities(altMatch?.[1] || '').trim();
    const src = sanitizeHref(srcMatch?.[1] || '');
    if (src && /^https?:/i.test(src)) return `![${alt}](${src})`;
    return alt ? `[图：${alt}]` : '';
  });

  // Links
  out = out.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_, attrs: string, inner: string) => {
    const label = stripTagsInline(inner);
    if (!label) return '';
    const hrefMatch = attrs.match(/\bhref\s*=\s*["']([^"']*)["']/i);
    const href = sanitizeHref(hrefMatch?.[1] || '');
    return href ? `[${label}](${href})` : label;
  });

  // Bold & italic
  out = out.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_, inner: string) => {
    const text = stripTagsInline(inner);
    return text ? `**${text}**` : '';
  });
  out = out.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_, inner: string) => {
    const text = stripTagsInline(inner);
    return text ? `*${text}*` : '';
  });

  out = out.replace(/<br\s*\/?>/gi, '\n');
  out = out.replace(/<[^>]+>/g, '');
  return decodeEntities(out).replace(/[ \t]+\n/g, '\n').replace(/[ \t]{2,}/g, ' ').trim();
}

function convertHtmlTable(tableHtml: string): string {
  const rows: string[][] = [];
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trRe.exec(tableHtml)) !== null) {
    const cells: string[] = [];
    const cellRe = /<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(trMatch[1])) !== null) {
      cells.push(convertInline(cellMatch[1]).replace(/\|/g, '\\|').replace(/\n+/g, ' '));
    }
    if (cells.length) rows.push(cells);
  }
  if (!rows.length) return '';
  const width = Math.max(...rows.map((r) => r.length));
  const norm = rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ''));
  const head = `| ${norm[0].join(' | ')} |`;
  const sep = `| ${norm[0].map(() => '---').join(' | ')} |`;
  const body = norm.slice(1).map((r) => `| ${r.join(' | ')} |`);
  return `\n\n${[head, sep, ...body].join('\n')}\n\n`;
}

export function htmlToCleanMarkdown(rawInput: string, fallbackTitle = '未命名离线存档'): WebToMdResult {
  const input = String(rawInput || '').trim();
  if (!input) {
    return {
      title: fallbackTitle,
      markdown: '',
      plainText: '',
      headings: [],
      cjkChars: 0,
      readingMinutes: 1,
    };
  }

  const looksLikeHtml = /<[a-z][\s\S]*>/i.test(input);
  let title = '';
  let md = '';

  if (!looksLikeHtml) {
    const lines = input.replace(/\r\n?/g, '\n').split('\n');
    const firstNonEmpty = lines.find((l) => l.trim()) || fallbackTitle;
    title = firstNonEmpty.replace(/^#+\s*/, '').trim().slice(0, 80) || fallbackTitle;
    md = input.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  } else {
    let working = input;

    // Extract <title> before stripping <head>
    const titleTagMatch = working.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    if (titleTagMatch) {
      title = stripTagsInline(titleTagMatch[1]).slice(0, 80);
    }

    // Prefer <article> or <main> if present and substantial
    const articleMatch = working.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
    const mainMatch = working.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
    const bodyMatch = working.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
    if (articleMatch && articleMatch[1].length > 120) {
      working = articleMatch[1];
    } else if (mainMatch && mainMatch[1].length > 120) {
      working = mainMatch[1];
    } else if (bodyMatch) {
      working = bodyMatch[1];
    }

    // Strip HTML comments and noisy structural tags
    working = working
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(
        /<(script|style|noscript|svg|iframe|canvas|form|nav|footer|aside|button)\b[^>]*>[\s\S]*?<\/\1>/gi,
        ''
      )
      .replace(
        /<(div|section|aside)\b[^>]*(?:class|id)\s*=\s*["'][^"']*(?:\bad(?:vert|s|box|banner)?\b|banner|popup|cookie|sidebar|share[-_]?bar|comment[-_]?list|recommend[-_]?list)[^"']*["'][^>]*>[\s\S]*?<\/\1>/gi,
        ''
      );

    // Extract first <h1> as title if better
    const h1Match = working.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    if (h1Match) {
      const h1Text = stripTagsInline(h1Match[1]).slice(0, 80);
      if (h1Text) title = h1Text;
    }

    // Code blocks
    const codeTokens: string[] = [];
    working = working.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner: string) => {
      const code = decodeEntities(inner.replace(/<[^>]+>/g, '')).replace(/\r\n?/g, '\n').trim();
      const idx = codeTokens.length;
      codeTokens.push(`\n\n\`\`\`\n${code}\n\`\`\`\n\n`);
      return `__QUCEKU_CODE_BLOCK_${idx}__`;
    });

    // Tables
    working = working.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (m) => convertHtmlTable(m));

    // Headings
    working = working.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl: string, inner: string) => {
      const text = convertInline(inner);
      if (!text) return '';
      return `\n\n${'#'.repeat(Number(lvl))} ${text}\n\n`;
    });

    // Blockquotes
    working = working.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner: string) => {
      const text = convertInline(inner);
      if (!text) return '';
      const quoted = text
        .split('\n')
        .map((line) => `> ${line.trim()}`)
        .join('\n');
      return `\n\n${quoted}\n\n`;
    });

    // Ordered lists
    working = working.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_, inner: string) => {
      const items: string[] = [];
      const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
      let m: RegExpExecArray | null;
      let n = 1;
      while ((m = liRe.exec(inner)) !== null) {
        const text = convertInline(m[1]).replace(/\n+/g, ' ');
        if (text) {
          items.push(`${n}. ${text}`);
          n += 1;
        }
      }
      return items.length ? `\n\n${items.join('\n')}\n\n` : '';
    });

    // Unordered lists
    working = working.replace(/<ul\b[^>]*>([\s\S]*?)<\/ul>/gi, (_, inner: string) => {
      const items: string[] = [];
      const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
      let m: RegExpExecArray | null;
      while ((m = liRe.exec(inner)) !== null) {
        const text = convertInline(m[1]).replace(/\n+/g, ' ');
        if (text) items.push(`- ${text}`);
      }
      return items.length ? `\n\n${items.join('\n')}\n\n` : '';
    });

    // Horizontal rules
    working = working.replace(/<hr\s*\/?>/gi, '\n\n---\n\n');

    // Paragraphs & block divs
    working = working.replace(/<(?:p|div|section|header)\b[^>]*>([\s\S]*?)<\/(?:p|div|section|header)>/gi, (_, inner: string) => {
      const text = convertInline(inner);
      return text ? `\n\n${text}\n\n` : '';
    });

    // Remaining inline tags
    working = convertInline(working);

    // Restore code blocks
    codeTokens.forEach((block, idx) => {
      working = working.replace(`__QUCEKU_CODE_BLOCK_${idx}__`, block);
    });

    md = working
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  if (!title) title = fallbackTitle;

  const headings: string[] = [];
  for (const line of md.split('\n')) {
    const m = line.match(/^#{1,3}\s+(.+)$/);
    if (m) headings.push(m[1].trim());
  }

  const plainText = md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[#>*\-\d.]+\s+/gm, '')
    .replace(/[*_`~]/g, '')
    .trim();

  const cjkChars = (plainText.match(/[\u4e00-\u9fff]/g) || []).length;
  const latinWords = (plainText.match(/[A-Za-z0-9]+/g) || []).length;
  const readingMinutes = Math.max(1, Math.ceil(cjkChars / 450 + latinWords / 220));

  return {
    title,
    markdown: md,
    plainText,
    headings,
    cjkChars,
    readingMinutes,
  };
}

function escapeXml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function wrapTitleLines(title: string, maxCharsPerLine = 16, maxLines = 3): string[] {
  const clean = String(title || '离线存档文档').trim();
  const lines: string[] = [];
  let cur = '';
  let weight = 0;

  for (const ch of clean) {
    const w = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 1 : 0.56;
    if (weight + w > maxCharsPerLine && cur.length > 0) {
      lines.push(cur.trim());
      if (lines.length >= maxLines) break;
      cur = ch;
      weight = w;
    } else {
      cur += ch;
      weight += w;
    }
  }
  if (cur.trim() && lines.length < maxLines) {
    lines.push(cur.trim());
  }
  if (lines.length === maxLines && clean.length > lines.join('').length) {
    lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, -1)}…`;
  }
  return lines.length ? lines : ['离线存档文档'];
}

/**
 * Generates a 0-Token deterministic editorial SVG cover matching Warm Paper + Clay + Ink aesthetic.
 */
export function generateDeterministicCoverSvg(options: CoverSvgOptions): string {
  const title = (options.title || '离线存档文档').trim();
  const source = (options.source || '本机离线存档').trim();
  const date = (options.date || new Date().toISOString().slice(0, 10)).trim();
  const category = (options.category || 'ARCHIVE NOTE').trim();
  const wordCount = options.wordCount ?? 0;

  const seed = hashSeed(`${title}|${source}|${category}`);
  const accentPalette = ['#D97757', '#B84B2A', '#2F6F5B', '#8C6A4A'];
  const accent = accentPalette[seed % accentPalette.length];
  const motif = seed % 3;

  const lines = wrapTitleLines(title, 16, 3);
  const titleSvg = lines
    .map(
      (line, idx) =>
        `<text x="56" y="${178 + idx * 48}" font-family="'Noto Serif SC', 'Songti SC', Georgia, serif" font-size="34" font-weight="500" fill="#141413">${escapeXml(line)}</text>`
    )
    .join('\n  ');

  let motifSvg = '';
  if (motif === 0) {
    motifSvg = `
  <circle cx="716" cy="148" r="92" fill="none" stroke="${accent}" stroke-width="1.5" opacity="0.55" />
  <circle cx="716" cy="148" r="54" fill="${accent}" opacity="0.16" />
  <line x1="600" y1="148" x2="832" y2="148" stroke="#DDD7C9" stroke-width="1" />`;
  } else if (motif === 1) {
    motifSvg = `
  <rect x="646" y="76" width="140" height="140" rx="14" fill="none" stroke="${accent}" stroke-width="1.5" opacity="0.55" />
  <rect x="676" y="106" width="80" height="80" rx="8" fill="${accent}" opacity="0.18" />`;
  } else {
    motifSvg = `
  <path d="M620 220 L716 74 L812 220 Z" fill="none" stroke="${accent}" stroke-width="1.5" opacity="0.55" />
  <circle cx="716" cy="170" r="34" fill="${accent}" opacity="0.18" />`;
  }

  const metaLine = `${escapeXml(source)} · ${escapeXml(date)}${wordCount > 0 ? ` · 约 ${wordCount} 字` : ''}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 880 380" role="img" aria-label="${escapeXml(title)}">
  <rect width="880" height="380" rx="16" fill="#FAF9F5" />
  <rect x="16" y="16" width="848" height="348" rx="12" fill="#F0EDE4" stroke="#DDD7C9" stroke-width="1" />
  <rect x="56" y="54" width="44" height="4" rx="2" fill="${accent}" />
  <text x="114" y="61" font-family="ui-monospace, Menlo, monospace" font-size="12" letter-spacing="1.4" fill="#78756C">${escapeXml(category.toUpperCase())}</text>
  ${motifSvg}
  ${titleSvg}
  <line x1="56" y1="308" x2="824" y2="308" stroke="#DDD7C9" stroke-width="1" />
  <text x="56" y="336" font-family="-apple-system, 'PingFang SC', sans-serif" font-size="13" fill="#57554E">${metaLine}</text>
  <text x="824" y="336" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="12" fill="#78756C">QUCEKU · OFFLINE ARCHIVE</text>
</svg>`;
}
