import { escapeHtml } from './format';

function isSafeLinkUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function renderInlineMarkdown(escapedLine: string): string {
  // Input is already HTML-escaped; apply safe inline formatting only.
  let out = escapedLine;
  // Inline code: `code`
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  // Bold: **text**
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Links: [label](url)
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, url: string) => {
    const decodedUrl = url.replace(/&amp;/g, '&');
    if (!isSafeLinkUrl(decodedUrl)) return label;
    const isExternal = /^https?:\/\//i.test(decodedUrl);
    const attrs = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
    return `<a href="${escapeHtml(decodedUrl)}"${attrs}>${label}</a>`;
  });
  return out;
}

/**
 * Safely renders a strict subset of Markdown to HTML.
 * All raw input is HTML-escaped first so untrusted HTML/scripts can never execute.
 */
export function renderSafeMarkdown(markdown: string | null | undefined): string {
  const source = String(markdown || '').replace(/\r\n?/g, '\n').trim();
  if (!source) return '';

  const lines = source.split('\n');
  const htmlParts: string[] = [];
  let inUl = false;
  let inOl = false;
  let paraBuf: string[] = [];

  const flushPara = () => {
    if (paraBuf.length === 0) return;
    htmlParts.push(`<p>${paraBuf.join('<br />')}</p>`);
    paraBuf = [];
  };

  const closeLists = () => {
    if (inUl) {
      htmlParts.push('</ul>');
      inUl = false;
    }
    if (inOl) {
      htmlParts.push('</ol>');
      inOl = false;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushPara();
      closeLists();
      continue;
    }

    const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      flushPara();
      closeLists();
      const level = Math.min(4, headingMatch[1].length + 1);
      const text = renderInlineMarkdown(escapeHtml(headingMatch[2]));
      htmlParts.push(`<h${level}>${text}</h${level}>`);
      continue;
    }

    const ulMatch = line.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      flushPara();
      if (inOl) {
        htmlParts.push('</ol>');
        inOl = false;
      }
      if (!inUl) {
        htmlParts.push('<ul>');
        inUl = true;
      }
      htmlParts.push(`<li>${renderInlineMarkdown(escapeHtml(ulMatch[1]))}</li>`);
      continue;
    }

    const olMatch = line.match(/^\d+[.)]\s+(.+)$/);
    if (olMatch) {
      flushPara();
      if (inUl) {
        htmlParts.push('</ul>');
        inUl = false;
      }
      if (!inOl) {
        htmlParts.push('<ol>');
        inOl = true;
      }
      htmlParts.push(`<li>${renderInlineMarkdown(escapeHtml(olMatch[1]))}</li>`);
      continue;
    }

    closeLists();
    paraBuf.push(renderInlineMarkdown(escapeHtml(line)));
  }

  flushPara();
  closeLists();
  return htmlParts.join('\n');
}
