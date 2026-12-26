import { createHash } from 'node:crypto';
import { escapeHtml } from './html-template.js';
import type { LibraryArticleMeta } from './types.js';

export interface CleanedArticle {
  title: string;
  markdown: string;
  excerpt: string;
  charCount: number;
  readingMinutes: number;
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

export function sanitizeHttpUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function extractTitleFromHtml(html: string, fallbackTitle?: string): string {
  const ogMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
    || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
  if (ogMatch?.[1]?.trim()) {
    return decodeHtmlEntities(ogMatch[1].trim()).replace(/\s+/g, ' ');
  }
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch?.[1]?.trim()) {
    return decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, '').trim()).replace(/\s+/g, ' ');
  }
  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1Match?.[1]?.trim()) {
    return decodeHtmlEntities(h1Match[1].replace(/<[^>]+>/g, '').trim()).replace(/\s+/g, ' ');
  }
  return fallbackTitle?.trim() || '未命名文章';
}

function extractMainHtmlFragment(html: string): string {
  const articleMatch = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  if (articleMatch?.[1] && articleMatch[1].replace(/<[^>]+>/g, '').trim().length >= 80) {
    return articleMatch[1];
  }
  const mainMatch = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  if (mainMatch?.[1] && mainMatch[1].replace(/<[^>]+>/g, '').trim().length >= 80) {
    return mainMatch[1];
  }
  const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  if (bodyMatch?.[1]) {
    return bodyMatch[1];
  }
  return html;
}

function stripDangerousTags(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|iframe|nav|footer|aside|svg|form|button|object|embed|canvas)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|style|noscript|iframe|nav|footer|aside|svg|form|button|object|embed|canvas)\b[^>]*\/?>/gi, '');
}

export function cleanHtmlToArticle(html: string, fallbackTitle?: string): CleanedArticle {
  const title = extractTitleFromHtml(html, fallbackTitle);
  let frag = extractMainHtmlFragment(html);
  frag = stripDangerousTags(frag);

  // Code blocks first
  const codeBlocks: string[] = [];
  frag = frag.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner: string) => {
    const clean = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).trim();
    const token = `__QUCEKU_CODE_BLOCK_${codeBlocks.length}__`;
    codeBlocks.push(`\n\`\`\`\n${clean}\n\`\`\`\n`);
    return token;
  });

  // Inline code
  frag = frag.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner: string) => {
    const clean = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).trim();
    return clean ? `\`${clean.replace(/`/g, '')}\`` : '';
  });

  // Headings
  for (let level = 1; level <= 6; level += 1) {
    const re = new RegExp(`<h${level}\\b[^>]*>([\\s\\S]*?)<\\/h${level}>`, 'gi');
    frag = frag.replace(re, (_m, inner: string) => {
      const text = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
      return text ? `\n\n${'#'.repeat(level)} ${text}\n\n` : '\n';
    });
  }

  // Blockquotes
  frag = frag.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => {
    const text = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    return text ? `\n\n> ${text}\n\n` : '\n';
  });

  // Links (strictly http/https only)
  frag = frag.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => {
    const label = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    const safe = sanitizeHttpUrl(decodeHtmlEntities(href));
    if (!label) return '';
    return safe ? `[${label}](${safe})` : label;
  });

  // Images -> offline alt placeholder (never embed remote image URLs)
  frag = frag.replace(/<img\b[^>]*>/gi, (tag: string) => {
    const altMatch = tag.match(/alt=["']([^"']*)["']/i);
    const alt = altMatch?.[1] ? decodeHtmlEntities(altMatch[1]).trim() : '';
    return alt ? `\n[图片：${alt}]\n` : '';
  });

  // Emphasis & strong
  frag = frag.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t: string, inner: string) => {
    const text = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    return text ? `**${text}**` : '';
  });
  frag = frag.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t: string, inner: string) => {
    const text = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    return text ? `*${text}*` : '';
  });

  // Lists & line breaks & block separators
  frag = frag.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner: string) => {
    const text = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    return text ? `\n- ${text}` : '';
  });
  frag = frag.replace(/<br\s*\/?>/gi, '\n');
  frag = frag.replace(/<\/(p|div|section|article|header|ul|ol|table|tr|hr)>/gi, '\n\n');
  frag = frag.replace(/<(p|div|section|hr)\b[^>]*>/gi, '\n');

  // Strip any remaining HTML tags completely
  frag = frag.replace(/<[^>]+>/g, '');
  frag = decodeHtmlEntities(frag);

  // Restore code blocks
  for (let i = 0; i < codeBlocks.length; i += 1) {
    frag = frag.replace(`__QUCEKU_CODE_BLOCK_${i}__`, codeBlocks[i]);
  }

  const markdown = frag
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return buildArticleStats(title, markdown);
}

export function cleanPlainOrMarkdownToArticle(rawText: string, fallbackTitle?: string): CleanedArticle {
  // Strip YAML frontmatter if already present
  let body = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  let title = '';

  const fmMatch = body.match(/^---\n([\s\S]*?)\n---\n?/);
  if (fmMatch) {
    const titleLine = fmMatch[1].match(/^title:\s*(.+)$/m);
    if (titleLine?.[1]) {
      title = titleLine[1].trim().replace(/^["']|["']$/g, '');
    }
    body = body.slice(fmMatch[0].length);
  }

  if (!title) {
    const h1 = body.match(/^#\s+(.+)$/m);
    if (h1?.[1]) {
      title = h1[1].trim();
    } else if (fallbackTitle?.trim()) {
      title = fallbackTitle.trim();
    } else {
      const firstLine = body
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.length > 0);
      title = firstLine ? firstLine.slice(0, 60) : '未命名笔记';
    }
  }

  const markdown = body.trim();
  return buildArticleStats(title, markdown);
}

function buildArticleStats(title: string, markdown: string): CleanedArticle {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*`_\[\]\(\)]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const charCount = plain.length;
  const readingMinutes = Math.max(1, Math.ceil(charCount / 350));
  const excerpt = plain.slice(0, 160) + (plain.length > 160 ? '…' : '');
  return {
    title,
    markdown,
    excerpt,
    charCount,
    readingMinutes,
  };
}

function escapeYamlScalar(value: string): string {
  return JSON.stringify(value);
}

export function buildArticleMarkdownWithFrontmatter(meta: {
  id: string;
  title: string;
  source_url: string | null;
  source_type: string;
  category: string;
  tags: string[];
  saved_at: string;
}, bodyMarkdown: string): string {
  const tagsYaml = meta.tags.length > 0 ? `[${meta.tags.map((t) => escapeYamlScalar(t)).join(', ')}]` : '[]';
  const lines = [
    '---',
    `id: ${escapeYamlScalar(meta.id)}`,
    `title: ${escapeYamlScalar(meta.title)}`,
    `source_url: ${meta.source_url ? escapeYamlScalar(meta.source_url) : 'null'}`,
    `source_type: ${escapeYamlScalar(meta.source_type)}`,
    `category: ${escapeYamlScalar(meta.category)}`,
    `tags: ${tagsYaml}`,
    `saved_at: ${escapeYamlScalar(meta.saved_at)}`,
    '---',
    '',
    bodyMarkdown,
    '',
  ];
  return lines.join('\n');
}

function renderInlineMarkdownSafe(raw: string): string {
  // Always escape HTML first so zero raw HTML/XSS can ever survive.
  let safe = escapeHtml(raw);
  // Inline code
  safe = safe.replace(/`([^`]+)`/g, '<code>$1</code>');
  // Bold
  safe = safe.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Italic
  safe = safe.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  // Safe http/https links only
  safe = safe.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, label: string, url: string) => {
    const unescaped = url.replace(/&amp;/g, '&');
    const checked = sanitizeHttpUrl(unescaped);
    if (!checked) return label;
    return `<a href="${escapeHtml(checked)}" rel="noopener noreferrer" target="_blank">${label}</a>`;
  });
  return safe;
}

export function renderMarkdownToSafeHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let inCode = false;
  let codeLines: string[] = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
  };

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      closeList();
      if (!inCode) {
        inCode = true;
        codeLines = [];
      } else {
        out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        inCode = false;
        codeLines = [];
      }
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      closeList();
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      closeList();
      const level = headingMatch[1].length;
      out.push(`<h${level}>${renderInlineMarkdownSafe(headingMatch[2])}</h${level}>`);
      continue;
    }

    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      closeList();
      out.push('<hr>');
      continue;
    }

    if (trimmed.startsWith('> ')) {
      closeList();
      out.push(`<blockquote>${renderInlineMarkdownSafe(trimmed.slice(2))}</blockquote>`);
      continue;
    }

    const listMatch = trimmed.match(/^[-*+]\s+(.+)$/);
    if (listMatch) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${renderInlineMarkdownSafe(listMatch[1])}</li>`);
      continue;
    }

    closeList();
    out.push(`<p>${renderInlineMarkdownSafe(trimmed)}</p>`);
  }

  if (inCode) {
    out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
  }
  closeList();
  return out.join('\n');
}

function wrapCoverTitle(title: string, maxCharsPerLine: number, maxLines: number): string[] {
  const clean = title.replace(/\s+/g, ' ').trim() || '本地归档文章';
  const lines: string[] = [];
  let cur = '';
  for (const ch of clean) {
    cur += ch;
    if (cur.length >= maxCharsPerLine) {
      lines.push(cur);
      cur = '';
      if (lines.length >= maxLines) break;
    }
  }
  if (cur && lines.length < maxLines) {
    lines.push(cur);
  }
  if (lines.length === maxLines && clean.length > maxCharsPerLine * maxLines) {
    lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, Math.max(1, maxCharsPerLine - 1))}…`;
  }
  return lines;
}

/**
 * Generates a deterministic 0-Token warm-paper / terracotta SVG cover card from title hash.
 * Zero network calls, zero AI image tokens, 100% inline safe SVG.
 */
export function generateZeroTokenCoverSvg(title: string, category: string, id: string): string {
  const digest = createHash('sha256').update(`${title}|${id}`).digest();
  const variant = digest[0] % 4;
  const palettes = [
    { bg: '#F0EDE4', accent: '#D97757', soft: '#E6DFD3', shape: '#C8D3C2' },
    { bg: '#F3EFE6', accent: '#B84B2A', soft: '#E8DDD0', shape: '#D8C9B8' },
    { bg: '#EFECE3', accent: '#C96846', soft: '#DDE3D7', shape: '#E6D6C5' },
    { bg: '#F2EEE5', accent: '#A64D32', soft: '#E4DFD4', shape: '#CBD5C6' },
  ];
  const p = palettes[variant];
  const cx = 620 + (digest[1] % 90);
  const cy = 68 + (digest[2] % 60);
  const r1 = 66 + (digest[3] % 28);
  const rx = 540 + (digest[4] % 70);
  const titleLines = wrapCoverTitle(title, 20, 3);
  const titleSpans = titleLines
    .map(
      (line, idx) =>
        `<text x="44" y="${108 + idx * 34}" fill="#141413" font-size="24" font-weight="700" font-family="Georgia, serif">${escapeHtml(line)}</text>`,
    )
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 240" role="img" aria-label="${escapeHtml(title)} 离线封面">
  <rect width="800" height="240" rx="16" fill="${p.bg}" stroke="#DDD7C9" stroke-width="1.5"/>
  <circle cx="${cx}" cy="${cy}" r="${r1}" fill="${p.shape}" opacity="0.65"/>
  <rect x="${rx}" y="118" width="176" height="84" rx="12" fill="${p.soft}" opacity="0.85"/>
  <line x1="44" y1="204" x2="260" y2="204" stroke="${p.accent}" stroke-width="3" stroke-linecap="round"/>
  <rect x="44" y="34" width="132" height="26" rx="13" fill="${p.accent}"/>
  <text x="110" y="51" text-anchor="middle" fill="#FAF9F5" font-size="12" font-weight="600" font-family="sans-serif">${escapeHtml(category.slice(0, 12))}</text>
  ${titleSpans}
  <text x="276" y="208" fill="#78756C" font-size="11" font-family="monospace">QUCEKU LOCAL · ${escapeHtml(id)}</text>
</svg>`;
}

export function renderArticleOfflineHtml(meta: LibraryArticleMeta, bodyMarkdown: string): string {
  const coverSvg = generateZeroTokenCoverSvg(meta.title, meta.category, meta.id);
  const articleBodyHtml = renderMarkdownToSafeHtml(bodyMarkdown);
  const safeSourceUrl = meta.source_url ? sanitizeHttpUrl(meta.source_url) : null;
  const tagChips = meta.tags
    .map((t) => `<span class="tag">${escapeHtml(t)}</span>`)
    .join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(meta.title)} · 趣策库本地归档</title>
<style>
  :root {
    --bg: #FAF9F5;
    --surface: #F0EDE4;
    --card: #FFFFFF;
    --line: #DDD7C9;
    --ink: #141413;
    --ink-2: #57554E;
    --ink-3: #78756C;
    --clay: #D97757;
    --clay-deep: #B84B2A;
    --font-serif: "Noto Serif SC", "Source Han Serif SC", "Songti SC", Georgia, serif;
    --font-sans: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
    --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font-family: var(--font-sans);
    line-height: 1.8;
    padding: 28px 18px 64px;
  }
  .reader {
    max-width: 780px;
    margin: 0 auto;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 16px;
    padding: 28px 34px 38px;
  }
  .topbar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    margin-bottom: 18px;
  }
  .brand { font-size: 12px; color: var(--ink-3); letter-spacing: 0.04em; }
  .print-btn {
    border: 1px solid var(--clay-deep);
    background: var(--clay);
    color: #141413;
    font-weight: 600;
    font-size: 13px;
    padding: 7px 14px;
    border-radius: 8px;
    cursor: pointer;
    font-family: inherit;
  }
  .cover { margin-bottom: 20px; }
  .cover svg { width: 100%; height: auto; display: block; border-radius: 14px; }
  h1.doc-title {
    font-family: var(--font-serif);
    font-size: 28px;
    line-height: 1.35;
    margin: 0 0 12px;
  }
  .meta-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 10px 16px;
    font-size: 12px;
    color: var(--ink-2);
    padding-bottom: 16px;
    border-bottom: 1px solid var(--line);
    margin-bottom: 22px;
  }
  .tags { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 18px; }
  .tag {
    background: var(--surface);
    border: 1px solid var(--line);
    color: var(--ink-2);
    font-size: 12px;
    padding: 2px 9px;
    border-radius: 999px;
  }
  .content h1, .content h2, .content h3, .content h4 {
    font-family: var(--font-serif);
    margin: 1.5em 0 0.6em;
    line-height: 1.4;
  }
  .content p { margin: 0 0 1.05em; font-size: 16px; }
  .content blockquote {
    margin: 1.2em 0;
    padding: 10px 16px;
    border-left: 3px solid var(--clay);
    background: var(--bg);
    color: var(--ink-2);
    border-radius: 0 8px 8px 0;
  }
  .content pre {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 12px 14px;
    overflow-x: auto;
    font-family: var(--font-mono);
    font-size: 13px;
    line-height: 1.55;
  }
  .content code {
    background: var(--surface);
    padding: 1px 5px;
    border-radius: 4px;
    font-family: var(--font-mono);
    font-size: 0.9em;
  }
  .content pre code { background: transparent; padding: 0; }
  .content ul { padding-left: 22px; margin: 0 0 1.1em; }
  .content li { margin-bottom: 6px; }
  .content a { color: var(--clay-deep); word-break: break-all; }
  .footer {
    margin-top: 28px;
    padding-top: 14px;
    border-top: 1px solid var(--line);
    font-size: 12px;
    color: var(--ink-3);
  }
  @page { margin: 16mm 14mm; }
  @media print {
    .no-print { display: none !important; }
    body { background: #FFFFFF; padding: 0; }
    .reader { border: none; padding: 0; max-width: none; border-radius: 0; }
    .content pre, .content blockquote, .cover { break-inside: avoid; }
  }
</style>
</head>
<body>
<article class="reader">
  <div class="topbar no-print">
    <span class="brand">趣策库 · 本机离线阅读存档</span>
    <button class="print-btn" type="button" onclick="window.print()">打印 / 另存为 PDF</button>
  </div>
  <div class="cover">${coverSvg}</div>
  <h1 class="doc-title">${escapeHtml(meta.title)}</h1>
  <div class="meta-bar">
    <span>分类：${escapeHtml(meta.category)}</span>
    <span>归档时间：${escapeHtml(meta.saved_at)}</span>
    <span>约 ${meta.char_count} 字 · ${meta.reading_minutes} 分钟阅读</span>
    ${safeSourceUrl ? `<span>来源：<a href="${escapeHtml(safeSourceUrl)}" rel="noopener noreferrer" target="_blank">${escapeHtml(safeSourceUrl)}</a></span>` : '<span>来源：本机导入</span>'}
  </div>
  ${tagChips ? `<div class="tags">${tagChips}</div>` : ''}
  <section class="content">
    ${articleBodyHtml}
  </section>
  <footer class="footer">本页由 quceku-cli 本机离线生成 · 断网可开的单文件页面 · 文档保存在 ~/.quceku/library/</footer>
</article>
</body>
</html>`;
}
