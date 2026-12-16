#!/usr/bin/env node
/**
 * Post-build HTML & client-script visitor copy + undelivered-resource gate.
 *
 * Parses all generated HTML files (and built JS chunks) in dist/:
 * - Merges visible text across inline elements (<strong>, <span>, <b>, etc.)
 *   within the same container/block element;
 * - Decodes HTML named & numeric entities (including &period;, &#46;, &#x2e;);
 * - Scans visible text, <noscript>, <title>, SEO <meta>, visible/accessibility
 *   attributes, <input value="..."> (non-hidden), data-search, data-copy-text,
 *   display fields inside #catalog-data / JSON data scripts, and visitor-facing
 *   string literals in inline/bundled client scripts (skipping comments and
 *   pure technical identifiers);
 * - Dynamically resolves undelivered (non-live) content slugs from src/content/.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

export const FORBIDDEN_RULES = [
  {
    id: 'unsupported-delivery',
    desc: 'Unconditional delivery, verification or cross-device promises',
    pattern: /(?:立刻下载[：:]\s*job-hunter-ops|未识别到该卡密|卡密解锁工具与资料|会员卡密解锁|支付成功后即时发放商店会员激活码|已有商店会员码可直接输入激活|TOKEN MISMATCH|自动跳转至本页展示专属卡密)/,
    checkJsString: true,
  },
  {
    id: 'scope-or-privacy',
    desc: 'Overbroad resource, warranty or privacy claims',
    pattern: /(?:全留本机不传云端|随时调用不泄密|每项工具的\s*6\s*项交付标准|全店支持下单延长质保|新增一份 Markdown 文件即自动出现在首页索引)/,
    checkJsString: true,
  },
  {
    id: 'screenshot-progress-count',
    desc: 'Internal rollout count (e.g. X 项工具已上线)',
    pattern: /\d+\s*项(?:工具)?已上线/,
    checkJsString: true,
  },
  {
    id: 'screenshot-blueprint-count',
    desc: 'Internal blueprint count (e.g. X 项框架参考)',
    pattern: /\d+\s*项框架参考/,
    checkJsString: true,
  },
  {
    id: 'screenshot-dev-original',
    desc: 'Undelivered workbook progress label',
    pattern: /实盘原件开发中/,
    checkJsString: true,
  },
  {
    id: 'screenshot-hero-running',
    desc: 'Internal rollout explanation in hero',
    pattern: /已上线的工具可直接运行/,
    checkJsString: true,
  },
  {
    id: 'screenshot-hero-honest',
    desc: 'Internal rollout explanation in hero',
    pattern: /开发中的条目如实标注/,
    checkJsString: true,
  },
  {
    id: 'internal-release-tag',
    desc: 'Internal site version tag (e.g. V2026.12)',
    pattern: /\bv20\d{2}\.\d{1,2}(?!\.\d)\b/i,
    checkJsString: true,
  },
  {
    id: 'dev-progress-phrase',
    desc: 'Development progress or rollout state copy',
    pattern:
      /(?:正在开发中|专岗开发中|开发中|待实现|待上线|即将上线|未上线|已上线|已下线|尚未上线|历史路由|未交付（仅配置保留）|后续\s*4\s*岗上线)/,
    checkJsString: true,
  },
  {
    id: 'framework-reference',
    desc: 'Draft/framework reference label',
    pattern: /(?:框架参考|框架可读|查看参考仓库|参考出处|常规参考价)/,
    checkJsString: true,
  },
  {
    id: 'placeholder-copy',
    desc: 'Placeholder or unconfigured label',
    pattern: /(?:占位|配置后启用|尚未配置)/,
    checkJsString: true,
  },
  {
    id: 'backend-config-leak',
    desc: 'Backend configuration, sandbox, mock or static-preview copy',
    pattern:
      /(?:待后端|后端[^。；\n]{0,16}接口|后端接通|尚未接入|未接入线上|没有接入线上|未配置线上|尚未配置线上|静态预览态|体验通道|体验态|演示发码模式|暂未启用在线自动收银|沙箱测试环境|演示模式\s*·\s*非真实扣款|模拟核验模式|模拟凭证已生成|模拟体验订单|STORE-PRO-29)/,
    checkJsString: true,
  },
  {
    id: 'internal-acceptance',
    desc: 'Internal QA/acceptance or neutral-state dev phrasing',
    pattern:
      /(?:按验收节奏|未通过验收|通过验收后|演示验收|验收阶段|目标能力：|保持中性状态|中性查询视图)/,
    checkJsString: true,
  },
  {
    id: 'store-forbidden-claims',
    desc: 'Prohibited promotional or warranty claims for store',
    pattern: /(?:百亿补贴|全年延保|异常全额退)/,
    checkJsString: true,
  },
  {
    id: 'internal-jargon-or-code',
    desc: 'Internal architecture jargon, deprecated section names, or source identifiers',
    pattern:
      /(?:六公理|平权分仓|沉默公理|武器库|救命包|真货已上线|口径示范|配套服务专区|Astro Content Collections|site-config\.ts|roles\.ts|catalog\.ts|\bunlockApiUrl\b|\bPAYMENT_API_BASE\b|\breadinessSchema\b)/,
    checkJsString: true,
  },
  {
    id: 'api-field-leak',
    desc: 'Raw API parameter name leaked to visitor UI (orderNo / queryToken)',
    pattern: /\b(?:orderNo|queryToken)\b/,
    checkJsString: 'cjk-only',
  },
  {
    id: 'unfinished-markers',
    desc: 'Unfinished draft marker',
    pattern: /\b(?:TODO|FIXME|WIP|TBD)\b/,
    checkJsString: false,
  },
];

const FALLBACK_UNDELIVERED_SLUGS = [
  'multi-sku-restock-alert',
  'new-sku-launch-scout',
  'pdp-conversion-rewrite',
  'qianchuan-daily-diagnose',
  'sku-profit-bleed-audit',
  'wechat-private-repurchase',
  'breakeven-roi-calculator',
  'high-return-hidden-loss',
  'multi-sku-safety-stock',
  'promo-schedule-pit-output',
  'qianchuan-daily-dashboard',
  'xhs-kol-roi-tracker',
];

/**
 * Dynamically inspects src/content/{skills,sheets,articles}/*.md so every
 * non-live content slug is enforced automatically without manual list drift.
 */
export function resolveUndeliveredSlugs(projectRoot = PROJECT_ROOT) {
  const collections = ['skills', 'sheets', 'articles'];
  const found = new Set();
  let scannedAny = false;

  for (const col of collections) {
    const dir = path.join(projectRoot, 'src', 'content', col);
    if (!fs.existsSync(dir)) continue;
    scannedAny = true;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
      const slug = entry.name.replace(/\.md$/i, '');
      const raw = fs.readFileSync(path.join(dir, entry.name), 'utf8');
      const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      const frontmatter = fmMatch ? fmMatch[1] : '';
      const readinessMatch = frontmatter.match(/^\s*readiness\s*:\s*["']?([a-z0-9_-]+)["']?/im);
      const readiness = readinessMatch ? readinessMatch[1].toLowerCase() : 'live';
      if (readiness !== 'live') {
        found.add(slug);
      }
    }
  }

  if (!scannedAny) {
    return [...FALLBACK_UNDELIVERED_SLUGS];
  }
  return Array.from(found).sort();
}

export const UNDELIVERED_SLUGS = resolveUndeliveredSlugs();

const VISIBLE_ATTRS = new Set([
  'alt',
  'title',
  'placeholder',
  'aria-label',
  'aria-placeholder',
  'aria-valuetext',
  'label',
  'data-pro-item',
  'data-copy-msg',
  'data-copy-text',
  'data-promo-fallback',
  'data-locked-label',
  'data-search',
]);

const SKIP_ELEMENTS = new Set(['style', 'template']);
const RAW_TEXT_ELEMENTS = new Set(['script', 'style']);

/** Inline formatting elements whose text merges with surrounding text in the same block */
const INLINE_ELEMENTS = new Set([
  'a',
  'abbr',
  'b',
  'bdi',
  'bdo',
  'cite',
  'code',
  'data',
  'del',
  'dfn',
  'em',
  'i',
  'ins',
  'kbd',
  'mark',
  'q',
  's',
  'samp',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'time',
  'u',
  'var',
  'wbr',
]);

const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const META_NAME_KEYS = new Set(['description', 'keywords', 'twitter:title', 'twitter:description']);
const META_PROP_KEYS = new Set(['og:title', 'og:description', 'og:site_name']);

/**
 * Non-display internal enum keys inside JSON data blocks that are never shown
 * directly as visitor prose (all other string fields—including typeKicker,
 * scene, platforms, title, summary, goodFit, notFor, tags, ctaLabel, badges,
 * href, etc.—are scanned recursively).
 */
const JSON_NON_DISPLAY_KEYS = new Set(['status', 'readiness', 'tier', 'type', 'roles']);

const JSON_LINK_KEYS = new Set(['href', 'slug', 'key', 'id']);

const NAMED_ENTITIES = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  period: '.',
  comma: ',',
  colon: ':',
  semi: ';',
  excl: '!',
  quest: '?',
  sol: '/',
  bsol: '\\',
  num: '#',
  percnt: '%',
  dollar: '$',
  ast: '*',
  plus: '+',
  equals: '=',
  lowbar: '_',
  hyphen: '-',
  dash: '-',
  ndash: '–',
  mdash: '—',
  middot: '·',
  bull: '•',
  hellip: '…',
  lpar: '(',
  rpar: ')',
  lsqb: '[',
  rsqb: ']',
  lcub: '{',
  rcub: '}',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  copy: '©',
  reg: '®',
  trade: '™',
  times: '×',
  divide: '÷',
  yen: '¥',
  rarr: '→',
  larr: '←',
  uarr: '↑',
  darr: '↓',
  nearr: '↗',
  check: '✓',
  cross: '✗',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  zwnj: '',
  zwj: '',
};

export function decodeHtmlEntities(input) {
  return String(input || '')
    .replace(/&#x([0-9a-f]+);/gi, (match, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    })
    .replace(/&#(\d+);/g, (match, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    })
    .replace(/&([a-z][a-z0-9]+);/gi, (match, name) => {
      const lower = name.toLowerCase();
      return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower)
        ? NAMED_ENTITIES[lower]
        : match;
    });
}

function countLinesUpTo(str, index) {
  let lines = 1;
  for (let i = 0; i < index; i += 1) {
    if (str.charCodeAt(i) === 10) lines += 1;
  }
  return lines;
}

function parseAttributes(rawAttrs) {
  const attrs = [];
  let i = 0;
  const len = rawAttrs.length;
  while (i < len) {
    while (i < len && /\s/.test(rawAttrs[i])) i += 1;
    if (i >= len) break;
    if (rawAttrs[i] === '/' || rawAttrs[i] === '>') {
      i += 1;
      continue;
    }
    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(rawAttrs[i])) i += 1;
    const name = rawAttrs.slice(nameStart, i).toLowerCase();
    while (i < len && /\s/.test(rawAttrs[i])) i += 1;
    let value = '';
    if (rawAttrs[i] === '=') {
      i += 1;
      while (i < len && /\s/.test(rawAttrs[i])) i += 1;
      if (rawAttrs[i] === '"' || rawAttrs[i] === "'") {
        const quote = rawAttrs[i];
        i += 1;
        const valStart = i;
        while (i < len && rawAttrs[i] !== quote) i += 1;
        value = rawAttrs.slice(valStart, i);
        if (rawAttrs[i] === quote) i += 1;
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(rawAttrs[i])) i += 1;
        value = rawAttrs.slice(valStart, i);
      }
    }
    if (name) {
      attrs.push({ name, value: decodeHtmlEntities(value) });
    }
  }
  return attrs;
}

/**
 * Extracts string literals (single, double, and static template chunks) from JS
 * source while properly skipping line comments, block comments, and regexes.
 */
export function extractJsStringLiterals(jsCode, baseLine = 1) {
  const results = [];
  const len = jsCode.length;
  let i = 0;
  let line = baseLine;

  const decodeEscapes = (raw) =>
    raw
      .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => {
        const cp = Number.parseInt(hex, 16);
        return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
      })
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
      .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\(['"`\\])/g, '$1');

  let prevTokenType = 'start'; // 'expr-end' | 'other' | 'start'

  const isRegexStart = () => prevTokenType !== 'expr-end';

  while (i < len) {
    const ch = jsCode[i];
    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Line comment
    if (ch === '/' && jsCode[i + 1] === '/') {
      i += 2;
      while (i < len && jsCode[i] !== '\n') i += 1;
      continue;
    }

    // Block comment
    if (ch === '/' && jsCode[i + 1] === '*') {
      i += 2;
      while (i < len && !(jsCode[i] === '*' && jsCode[i + 1] === '/')) {
        if (jsCode[i] === '\n') line += 1;
        i += 1;
      }
      i += 2;
      continue;
    }

    // RegExp literal (e.g. /"/g, /</g) so quotes inside regexes never desync string parsing
    if (ch === '/' && isRegexStart()) {
      i += 1;
      let inClass = false;
      while (i < len) {
        const c = jsCode[i];
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          i += 1;
          while (i < len && /[a-z]/i.test(jsCode[i])) i += 1;
          break;
        } else if (c === '\n') {
          line += 1;
          i += 1;
          break;
        }
        i += 1;
      }
      prevTokenType = 'expr-end';
      continue;
    }

    // Single or double quoted string
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const startLine = line;
      i += 1;
      let buf = '';
      while (i < len) {
        const c = jsCode[i];
        if (c === '\\') {
          if (i + 1 < len) {
            if (jsCode[i + 1] === '\n') line += 1;
            buf += c + jsCode[i + 1];
            i += 2;
            continue;
          }
        }
        if (c === quote) {
          i += 1;
          break;
        }
        if (c === '\n') {
          line += 1;
          break;
        }
        buf += c;
        i += 1;
      }
      const decoded = decodeEscapes(buf).trim();
      if (decoded) {
        results.push({ line: startLine, value: decoded });
      }
      prevTokenType = 'expr-end';
      continue;
    }

    // Template literal static chunks
    if (ch === '`') {
      const startLine = line;
      i += 1;
      let buf = '';
      while (i < len) {
        const c = jsCode[i];
        if (c === '\\') {
          if (i + 1 < len) {
            if (jsCode[i + 1] === '\n') line += 1;
            buf += c + jsCode[i + 1];
            i += 2;
            continue;
          }
        }
        if (c === '`') {
          i += 1;
          break;
        }
        if (c === '$' && jsCode[i + 1] === '{') {
          const decodedChunk = decodeEscapes(buf).trim();
          if (decodedChunk) {
            results.push({ line: startLine, value: decodedChunk });
          }
          buf = '';
          // Advance past balanced ${ ... } while skipping nested strings/templates
          i += 2;
          let depth = 1;
          while (i < len && depth > 0) {
            const inner = jsCode[i];
            if (inner === '\n') line += 1;
            else if (inner === '{') depth += 1;
            else if (inner === '}') depth -= 1;
            else if (inner === '"' || inner === "'") {
              const q = inner;
              i += 1;
              while (i < len && jsCode[i] !== q) {
                if (jsCode[i] === '\\') i += 1;
                else if (jsCode[i] === '\n') line += 1;
                i += 1;
              }
            } else if (inner === '`') {
              i += 1;
              while (i < len && jsCode[i] !== '`') {
                if (jsCode[i] === '\\') i += 1;
                else if (jsCode[i] === '\n') line += 1;
                i += 1;
              }
            }
            i += 1;
          }
          continue;
        }
        if (c === '\n') line += 1;
        buf += c;
        i += 1;
      }
      const decoded = decodeEscapes(buf).trim();
      if (decoded) {
        results.push({ line: startLine, value: decoded });
      }
      prevTokenType = 'expr-end';
      continue;
    }

    // Identifier or keyword
    if (/[a-zA-Z_$]/.test(ch)) {
      const idStart = i;
      while (i < len && /[a-zA-Z0-9_$]/.test(jsCode[i])) i += 1;
      const word = jsCode.slice(idStart, i);
      if (
        word === 'return' ||
        word === 'case' ||
        word === 'throw' ||
        word === 'typeof' ||
        word === 'void' ||
        word === 'delete' ||
        word === 'in' ||
        word === 'instanceof' ||
        word === 'of' ||
        word === 'new' ||
        word === 'else' ||
        word === 'do'
      ) {
        prevTokenType = 'other';
      } else {
        prevTokenType = 'expr-end';
      }
      continue;
    }

    // Number literal
    if (/[0-9]/.test(ch)) {
      while (i < len && /[0-9a-fA-FxXoObBn._]/.test(jsCode[i])) i += 1;
      prevTokenType = 'expr-end';
      continue;
    }

    // Punctuation
    if (ch === ')' || ch === ']' || ch === '}') {
      prevTokenType = 'expr-end';
    } else {
      prevTokenType = 'other';
    }
    i += 1;
  }

  return results;
}

function collectJsonDisplaySegments(node, line, sourceId, segments, slugs, parentKey = '') {
  if (node == null) return;
  if (typeof node === 'string') {
    const trimmed = decodeHtmlEntities(node).trim();
    if (trimmed) {
      segments.push({
        kind: parentKey ? `json:${sourceId}.${parentKey}` : `json:${sourceId}`,
        line,
        value: trimmed,
      });
    }
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectJsonDisplaySegments(item, line, sourceId, segments, slugs, parentKey);
    }
    return;
  }
  if (typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (JSON_LINK_KEYS.has(k) && typeof v === 'string') {
        const matchedSlug = findUndeliveredSlugInText(v, slugs);
        if (matchedSlug) {
          segments.push({
            kind: `json:${sourceId}.${k}`,
            line,
            value: v,
            undeliveredSlug: matchedSlug,
          });
        }
      }
      if (JSON_NON_DISPLAY_KEYS.has(k)) {
        continue;
      }
      if (typeof v === 'string') {
        const trimmed = decodeHtmlEntities(v).trim();
        if (trimmed) {
          segments.push({
            kind: `json:${sourceId}.${k}`,
            line,
            value: trimmed,
          });
        }
      } else if (v && typeof v === 'object') {
        collectJsonDisplaySegments(v, line, sourceId, segments, slugs, k);
      }
    }
  }
}

export function findUndeliveredSlugInText(text, slugs = UNDELIVERED_SLUGS) {
  if (!text) return null;
  for (const slug of slugs) {
    const re = new RegExp(`(^|[^a-z0-9-])${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9-]|$)`, 'i');
    if (re.test(text)) {
      return slug;
    }
  }
  return null;
}

/**
 * Extracts visitor-facing segments `{ kind, line, value, isJsString? }` from HTML:
 * - Merges text across inline tags (<strong>, <span>, <b>, etc.) into coherent
 *   block-level text runs so split phrases like `3 项工具已<strong>上线</strong>`
 *   are inspected as `3 项工具已上线`;
 * - Scans <noscript>, <title>, SEO <meta>, visible attrs, non-hidden <input value>,
 *   data-search, data-copy-text, JSON data script display fields, and inline JS
 *   display strings;
 * - Excludes <style>, <template>, and HTML comments.
 */
export function extractVisitorSegments(html, slugs = UNDELIVERED_SLUGS) {
  const segments = [];
  const stack = [];
  let i = 0;
  const len = html.length;

  let textBuf = '';
  let textStartLine = 1;

  const isSkipping = () => stack.some((tag) => SKIP_ELEMENTS.has(tag));

  const flushText = () => {
    const collapsed = textBuf.replace(/\s+/g, ' ').trim();
    if (collapsed) {
      const kind = stack.includes('noscript') ? 'noscript' : 'text';
      segments.push({ kind, line: textStartLine, value: collapsed });
    }
    textBuf = '';
  };

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      if (!isSkipping()) {
        const chunk = decodeHtmlEntities(html.slice(i));
        if (chunk.trim() && !textBuf) {
          textStartLine = countLinesUpTo(html, i);
        }
        textBuf += chunk;
      }
      flushText();
      break;
    }

    if (lt > i && !isSkipping()) {
      const rawChunk = html.slice(i, lt);
      const chunk = decodeHtmlEntities(rawChunk);
      if (chunk.trim() && !textBuf) {
        textStartLine = countLinesUpTo(html, i);
      }
      textBuf += chunk;
    }

    // HTML comment (ignored, does not break inline merge)
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }

    // Doctype / declaration / processing instruction
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      flushText();
      const gt = html.indexOf('>', lt + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    // Closing tag
    if (html[lt + 1] === '/') {
      const gt = html.indexOf('>', lt + 2);
      if (gt === -1) break;
      const closeName = html.slice(lt + 2, gt).trim().toLowerCase();
      if (!INLINE_ELEMENTS.has(closeName)) {
        flushText();
      }
      const idx = stack.lastIndexOf(closeName);
      if (idx !== -1) {
        stack.splice(idx);
      }
      i = gt + 1;
      continue;
    }

    // Opening tag: scan respecting quoted attributes
    let cursor = lt + 1;
    while (cursor < len && !/[\s/>]/.test(html[cursor])) cursor += 1;
    const tagName = html.slice(lt + 1, cursor).toLowerCase();
    if (!tagName || !/^[a-z][a-z0-9:-]*$/i.test(tagName)) {
      if (!isSkipping()) textBuf += '<';
      i = lt + 1;
      continue;
    }

    let quote = '';
    while (cursor < len) {
      const ch = html[cursor];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      cursor += 1;
    }

    if (cursor >= len) {
      flushText();
      break;
    }

    if (!INLINE_ELEMENTS.has(tagName)) {
      flushText();
    }

    const rawTagInner = html.slice(lt + 1 + tagName.length, cursor);
    const selfClosing = rawTagInner.trimEnd().endsWith('/') || VOID_ELEMENTS.has(tagName);
    const line = countLinesUpTo(html, lt);
    const attrs = parseAttributes(rawTagInner);
    const attrMap = new Map(attrs.map((a) => [a.name, a.value]));

    if (!SKIP_ELEMENTS.has(tagName) && !isSkipping() && tagName !== 'script') {
      for (const attr of attrs) {
        if (VISIBLE_ATTRS.has(attr.name) && attr.value.trim()) {
          segments.push({
            kind: `attr:${attr.name}`,
            line,
            value: attr.value.trim(),
          });
        }
      }

      if (tagName === 'meta') {
        const metaName = (attrMap.get('name') || '').toLowerCase();
        const metaProp = (attrMap.get('property') || '').toLowerCase();
        const content = (attrMap.get('content') || '').trim();
        if (content && (META_NAME_KEYS.has(metaName) || META_PROP_KEYS.has(metaProp))) {
          segments.push({
            kind: `meta:${metaName || metaProp}`,
            line,
            value: content,
          });
        }
      }

      if (tagName === 'input') {
        const inputType = (attrMap.get('type') || 'text').toLowerCase();
        const val = (attrMap.get('value') || '').trim();
        if (val && inputType !== 'hidden') {
          segments.push({ kind: 'attr:value', line, value: val });
        }
      }

      if (tagName === 'a' || tagName === 'form') {
        const href = (attrMap.get('href') || attrMap.get('action') || '').trim();
        if (href) {
          const matchedSlug = findUndeliveredSlugInText(href, slugs);
          if (matchedSlug) {
            segments.push({
              kind: 'attr:href',
              line,
              value: href,
              undeliveredSlug: matchedSlug,
            });
          }
        }
      }
    }

    if (RAW_TEXT_ELEMENTS.has(tagName) && !selfClosing) {
      const closeRe = new RegExp(`</${tagName}\\s*>`, 'i');
      const rest = html.slice(cursor + 1);
      const match = closeRe.exec(rest);
      const rawBody = match ? rest.slice(0, match.index) : rest;
      const bodyStartLine = countLinesUpTo(html, cursor + 1);

      if (tagName === 'script' && !isSkipping()) {
        const scriptType = (attrMap.get('type') || '').toLowerCase();
        const scriptId = attrMap.get('id') || 'inline-json';
        if (scriptType === 'application/json' || scriptType === 'application/ld+json') {
          try {
            const parsed = JSON.parse(rawBody);
            collectJsonDisplaySegments(parsed, bodyStartLine, scriptId, segments, slugs);
          } catch {
            // ignore malformed JSON
          }
        } else if (!attrMap.get('src') && rawBody.trim()) {
          const literals = extractJsStringLiterals(rawBody, bodyStartLine);
          for (const lit of literals) {
            segments.push({
              kind: 'script:string',
              line: lit.line,
              value: lit.value,
              isJsString: true,
            });
          }
        }
      }

      i = match ? cursor + 1 + match.index + match[0].length : len;
      continue;
    }

    if (!selfClosing) {
      stack.push(tagName);
    }
    i = cursor + 1;
  }

  // Always flush remaining inline text buffer at EOF (e.g. omitted </body></html>)
  flushText();

  return segments;
}

const CJK_RE = /[\u4e00-\u9fff]/;

function checkSegmentViolations(seg, filePath, violations, slugs) {
  if (seg.undeliveredSlug) {
    violations.push({
      file: filePath,
      line: seg.line,
      source: seg.kind,
      ruleId: 'undelivered-link',
      match: seg.undeliveredSlug,
      excerpt: seg.value.slice(0, 140),
    });
    return;
  }

  // Check undelivered slugs in visible text, data-copy-text, data-search, etc.
  if (!seg.isJsString) {
    const matchedSlug = findUndeliveredSlugInText(seg.value, slugs);
    if (matchedSlug) {
      violations.push({
        file: filePath,
        line: seg.line,
        source: seg.kind,
        ruleId: 'undelivered-slug',
        match: matchedSlug,
        excerpt: seg.value.slice(0, 140).replace(/\s+/g, ' '),
      });
    }
  }

  for (const rule of FORBIDDEN_RULES) {
    if (seg.isJsString) {
      if (!rule.checkJsString) continue;
      if (rule.checkJsString === 'cjk-only' && !CJK_RE.test(seg.value)) continue;
    }
    const m = seg.value.match(rule.pattern);
    if (m) {
      const idx = m.index ?? 0;
      const start = Math.max(0, idx - 24);
      const end = Math.min(seg.value.length, idx + m[0].length + 36);
      violations.push({
        file: filePath,
        line: seg.line,
        source: seg.kind,
        ruleId: rule.id,
        match: m[0],
        excerpt: seg.value.slice(start, end).replace(/\s+/g, ' '),
      });
    }
  }
}

export function scanHtmlString(html, filePath = '<inline>', slugs = UNDELIVERED_SLUGS) {
  const segments = extractVisitorSegments(html, slugs);
  const violations = [];

  for (const seg of segments) {
    checkSegmentViolations(seg, filePath, violations, slugs);
  }

  return { segments, violations };
}

export function scanJsString(jsCode, filePath = '<inline.js>', slugs = UNDELIVERED_SLUGS) {
  const literals = extractJsStringLiterals(jsCode, 1);
  const segments = literals.map((lit) => ({
    kind: 'bundle:string',
    line: lit.line,
    value: lit.value,
    isJsString: true,
  }));
  const violations = [];
  for (const seg of segments) {
    checkSegmentViolations(seg, filePath, violations, slugs);
  }
  return { segments, violations };
}

function collectFilesByExt(dir, ext) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesByExt(full, ext));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(ext)) {
      results.push(full);
    }
  }
  return results.sort();
}

function collectReferencedLocalScripts(html, htmlAbsPath, distDir) {
  const results = [];
  const scriptSrcRe = /<script\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;
  let m;
  while ((m = scriptSrcRe.exec(html)) !== null) {
    const rawSrc = (m[1] || m[2] || m[3] || '').trim();
    if (!rawSrc || /^(?:https?:|\/\/|data:|blob:)/i.test(rawSrc)) continue;
    const cleanPath = rawSrc.split('?')[0].split('#')[0];
    if (!cleanPath) continue;
    const candidates = [];
    if (cleanPath.startsWith('/')) {
      const stripped = cleanPath.replace(/^\/+/, '');
      candidates.push(path.resolve(distDir, stripped));
      // Also support subpath base prefix like /ecom-space/site.js -> dist/site.js
      const firstSlash = stripped.indexOf('/');
      if (firstSlash !== -1) {
        candidates.push(path.resolve(distDir, stripped.slice(firstSlash + 1)));
      }
    } else {
      candidates.push(path.resolve(path.dirname(htmlAbsPath), cleanPath));
    }
    const resolvedDist = path.resolve(distDir);
    for (const candidate of candidates) {
      if (
        (candidate === resolvedDist || candidate.startsWith(resolvedDist + path.sep)) &&
        fs.existsSync(candidate) &&
        fs.statSync(candidate).isFile()
      ) {
        results.push(candidate);
        break;
      }
    }
  }
  return results;
}

export function scanDistDirectory(distDir, slugs = UNDELIVERED_SLUGS) {
  if (!fs.existsSync(distDir)) {
    throw new Error(`Build output directory not found: ${distDir}`);
  }
  const htmlFiles = collectFilesByExt(distDir, '.html');
  const jsFileSet = new Set([
    ...collectFilesByExt(distDir, '.js'),
    ...collectFilesByExt(distDir, '.mjs'),
  ]);
  const allViolations = [];
  const perFile = [];

  for (const absPath of htmlFiles) {
    const relPath = path.relative(distDir, absPath).replace(/\\/g, '/');
    const html = fs.readFileSync(absPath, 'utf8');
    for (const refJs of collectReferencedLocalScripts(html, absPath, distDir)) {
      jsFileSet.add(refJs);
    }
    const { segments, violations } = scanHtmlString(html, relPath, slugs);
    allViolations.push(...violations);
    perFile.push({
      path: relPath,
      segmentCount: segments.length,
      violationCount: violations.length,
    });
  }

  const jsFiles = Array.from(jsFileSet).sort();
  for (const absPath of jsFiles) {
    const relPath = path.relative(distDir, absPath).replace(/\\/g, '/');
    const js = fs.readFileSync(absPath, 'utf8');
    const { segments, violations } = scanJsString(js, relPath, slugs);
    allViolations.push(...violations);
    perFile.push({
      path: relPath,
      segmentCount: segments.length,
      violationCount: violations.length,
    });
  }

  // Ensure no HTML routes exist for undelivered slugs
  for (const rel of htmlFiles.map((f) => path.relative(distDir, f).replace(/\\/g, '/'))) {
    for (const slug of slugs) {
      if (rel.includes(`/${slug}/`) || rel.startsWith(`${slug}/`)) {
        allViolations.push({
          file: rel,
          line: 1,
          source: 'route',
          ruleId: 'undelivered-route-generated',
          match: slug,
          excerpt: rel,
        });
      }
    }
  }

  return { files: perFile, htmlCount: htmlFiles.length, jsCount: jsFiles.length, violations: allViolations };
}

function main() {
  const targetDir = path.resolve(process.argv[2] || 'dist');
  const { htmlCount, jsCount, violations } = scanDistDirectory(targetDir);

  if (htmlCount === 0) {
    console.error(`[check-visitor-copy] FAIL: No HTML files found in ${targetDir}`);
    process.exit(1);
  }

  if (violations.length > 0) {
    console.error(
      `[check-visitor-copy] FAIL: ${violations.length} violation(s) across ${htmlCount} HTML + ${jsCount} JS file(s) in ${targetDir}:`
    );
    for (const v of violations) {
      console.error(
        `  - ${v.file}:${v.line} [${v.ruleId}] (${v.source}) matched "${v.match}" -> ${v.excerpt}`
      );
    }
    process.exit(1);
  }

  console.log(
    `[check-visitor-copy] PASS: ${htmlCount} HTML + ${jsCount} JS file(s) checked (${UNDELIVERED_SLUGS.length} dynamic undelivered slugs enforced), 0 visitor-copy violations.`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
