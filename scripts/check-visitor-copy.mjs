#!/usr/bin/env node
/**
 * Post-build HTML visitor copy & undelivered-resource gate.
 *
 * Parses all generated HTML files in dist/, extracts visitor-facing text nodes,
 * <title>, SEO <meta> descriptions/titles, and visible/accessibility attributes
 * while excluding <script>, <style>, <noscript>, <template>, and HTML comments.
 * Fails with non-zero exit code and exact file/line/rule diagnostics on match.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const FORBIDDEN_RULES = [
  {
    id: 'screenshot-progress-count',
    desc: 'Internal rollout count (e.g. X 项工具已上线)',
    pattern: /\d+\s*项(?:工具)?已上线/,
  },
  {
    id: 'screenshot-blueprint-count',
    desc: 'Internal blueprint count (e.g. X 项框架参考)',
    pattern: /\d+\s*项框架参考/,
  },
  {
    id: 'screenshot-dev-original',
    desc: 'Undelivered workbook progress label',
    pattern: /实盘原件开发中/,
  },
  {
    id: 'screenshot-hero-running',
    desc: 'Internal rollout explanation in hero',
    pattern: /已上线的工具可直接运行/,
  },
  {
    id: 'screenshot-hero-honest',
    desc: 'Internal rollout explanation in hero',
    pattern: /开发中的条目如实标注/,
  },
  {
    id: 'internal-release-tag',
    desc: 'Internal site version tag (e.g. V2026.12)',
    pattern: /\bv20\d{2}\.\d{1,2}(?!\.\d)\b/i,
  },
  {
    id: 'dev-progress-phrase',
    desc: 'Development progress or rollout state copy',
    pattern: /(?:正在开发中|专岗开发中|开发中|待实现|待上线|未上线|已上线|已下线|尚未上线|历史路由)/,
  },
  {
    id: 'framework-reference',
    desc: 'Draft/framework reference label',
    pattern: /(?:框架参考|框架可读|查看参考仓库|参考出处|常规参考价)/,
  },
  {
    id: 'placeholder-copy',
    desc: 'Placeholder or unconfigured label',
    pattern: /(?:占位|配置后启用)/,
  },
  {
    id: 'backend-config-leak',
    desc: 'Backend configuration or static-preview meta copy',
    pattern:
      /(?:待后端|后端[^。；\n]{0,16}接口|后端接通|尚未接入|未接入线上|没有接入线上|未配置线上|尚未配置线上|静态预览态|体验通道|体验态|演示发码模式)/,
  },
  {
    id: 'internal-acceptance',
    desc: 'Internal QA/acceptance or target-capability phrasing',
    pattern: /(?:按验收节奏|未通过验收|通过验收后|演示验收|验收阶段|目标能力：)/,
  },
  {
    id: 'internal-jargon-or-code',
    desc: 'Internal architecture jargon or source identifier',
    pattern:
      /(?:六公理|平权分仓|沉默公理|武器库|救命包|真货已上线|口径示范|site-config\.ts|roles\.ts|catalog\.ts|unlockApiUrl|PAYMENT_API_BASE|readinessSchema)/i,
  },
  {
    id: 'unfinished-markers',
    desc: 'Unfinished draft marker',
    pattern: /\b(?:TODO|FIXME|WIP|TBD)\b/,
  },
];

export const UNDELIVERED_SLUGS = [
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
  'data-promo-fallback',
  'data-locked-label',
]);

const SKIP_TEXT_ELEMENTS = new Set(['script', 'style', 'noscript', 'template']);
const RAW_TEXT_ELEMENTS = new Set(['script', 'style']);

const META_NAME_KEYS = new Set(['description', 'keywords', 'twitter:title', 'twitter:description']);
const META_PROP_KEYS = new Set(['og:title', 'og:description', 'og:site_name']);

export function decodeHtmlEntities(input) {
  return String(input || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'");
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
 * Extracts visitor-facing segments `{ kind, line, value }` from an HTML string,
 * skipping <script>, <style>, <noscript>, <template>, and <!-- comments -->.
 */
export function extractVisitorSegments(html) {
  const segments = [];
  const stack = [];
  let i = 0;
  const len = html.length;

  const isSkippingText = () => stack.some((tag) => SKIP_TEXT_ELEMENTS.has(tag));

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      if (!isSkippingText()) {
        const text = decodeHtmlEntities(html.slice(i)).trim();
        if (text) {
          segments.push({ kind: 'text', line: countLinesUpTo(html, i), value: text });
        }
      }
      break;
    }

    if (lt > i && !isSkippingText()) {
      const rawText = html.slice(i, lt);
      const text = decodeHtmlEntities(rawText).trim();
      if (text) {
        segments.push({ kind: 'text', line: countLinesUpTo(html, i), value: text });
      }
    }

    // HTML comment
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }

    // Doctype / declaration / processing instruction
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const gt = html.indexOf('>', lt + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    // Closing tag
    if (html[lt + 1] === '/') {
      const gt = html.indexOf('>', lt + 2);
      if (gt === -1) break;
      const closeName = html
        .slice(lt + 2, gt)
        .trim()
        .toLowerCase();
      const idx = stack.lastIndexOf(closeName);
      if (idx !== -1) {
        stack.splice(idx);
      }
      i = gt + 1;
      continue;
    }

    // Opening tag: scan carefully respecting quoted attributes
    let cursor = lt + 1;
    while (cursor < len && !/[\s/>]/.test(html[cursor])) cursor += 1;
    const tagName = html.slice(lt + 1, cursor).toLowerCase();
    if (!tagName || !/^[a-z][a-z0-9:-]*$/i.test(tagName)) {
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

    if (cursor >= len) break;

    const rawTagInner = html.slice(lt + 1 + tagName.length, cursor);
    const selfClosing =
      rawTagInner.trimEnd().endsWith('/') ||
      tagName === 'meta' ||
      tagName === 'link' ||
      tagName === 'img' ||
      tagName === 'input' ||
      tagName === 'br' ||
      tagName === 'hr';

    const line = countLinesUpTo(html, lt);
    const attrs = parseAttributes(rawTagInner);
    const attrMap = new Map(attrs.map((a) => [a.name, a.value]));

    if (!SKIP_TEXT_ELEMENTS.has(tagName) && !isSkippingText()) {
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
        if (val && (inputType === 'button' || inputType === 'submit' || inputType === 'reset')) {
          segments.push({ kind: 'attr:value', line, value: val });
        }
      }

      if (tagName === 'a') {
        const href = (attrMap.get('href') || '').trim();
        if (href) {
          for (const slug of UNDELIVERED_SLUGS) {
            if (href.includes(`/${slug}`)) {
              segments.push({
                kind: 'attr:href',
                line,
                value: href,
                undeliveredSlug: slug,
              });
            }
          }
        }
      }
    }

    if (RAW_TEXT_ELEMENTS.has(tagName) && !selfClosing) {
      const closeRe = new RegExp(`</${tagName}\\s*>`, 'i');
      const rest = html.slice(cursor + 1);
      const match = closeRe.exec(rest);
      i = match ? cursor + 1 + match.index + match[0].length : len;
      continue;
    }

    if (!selfClosing) {
      stack.push(tagName);
    }
    i = cursor + 1;
  }

  return segments;
}

export function scanHtmlString(html, filePath = '<inline>') {
  const segments = extractVisitorSegments(html);
  const violations = [];

  for (const seg of segments) {
    if (seg.undeliveredSlug) {
      violations.push({
        file: filePath,
        line: seg.line,
        source: seg.kind,
        ruleId: 'undelivered-link',
        match: seg.undeliveredSlug,
        excerpt: seg.value.slice(0, 140),
      });
      continue;
    }

    for (const rule of FORBIDDEN_RULES) {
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

  return { segments, violations };
}

function collectHtmlFiles(dir) {
  const results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectHtmlFiles(full));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.html')) {
      results.push(full);
    }
  }
  return results.sort();
}

export function scanDistDirectory(distDir) {
  if (!fs.existsSync(distDir)) {
    throw new Error(`Build output directory not found: ${distDir}`);
  }
  const files = collectHtmlFiles(distDir);
  const allViolations = [];
  const perFile = [];

  for (const absPath of files) {
    const relPath = path.relative(distDir, absPath).replace(/\\/g, '/');
    const html = fs.readFileSync(absPath, 'utf8');
    const { segments, violations } = scanHtmlString(html, relPath);
    allViolations.push(...violations);
    perFile.push({
      path: relPath,
      segmentCount: segments.length,
      violationCount: violations.length,
    });
  }

  // Also ensure no HTML files exist for undelivered slugs
  for (const rel of files.map((f) => path.relative(distDir, f).replace(/\\/g, '/'))) {
    for (const slug of UNDELIVERED_SLUGS) {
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

  return { files: perFile, violations: allViolations };
}

function main() {
  const targetDir = path.resolve(process.argv[2] || 'dist');
  const { files, violations } = scanDistDirectory(targetDir);

  if (files.length === 0) {
    console.error(`[check-visitor-copy] FAIL: No HTML files found in ${targetDir}`);
    process.exit(1);
  }

  if (violations.length > 0) {
    console.error(
      `[check-visitor-copy] FAIL: ${violations.length} violation(s) across ${files.length} HTML file(s) in ${targetDir}:`
    );
    for (const v of violations) {
      console.error(
        `  - ${v.file}:${v.line} [${v.ruleId}] (${v.source}) matched "${v.match}" -> ${v.excerpt}`
      );
    }
    process.exit(1);
  }

  console.log(
    `[check-visitor-copy] PASS: ${files.length} HTML file(s) checked, 0 visitor-copy violations.`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
