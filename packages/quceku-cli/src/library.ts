import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  ensureArchive,
  readConfig,
  readJsonFileStrictChecked,
  saveConfig,
  withFileLock,
  writeFileAtomic,
  writeJsonFile,
} from './archive.js';
import {
  buildArticleMarkdownWithFrontmatter,
  cleanHtmlToArticle,
  cleanPlainOrMarkdownToArticle,
  renderArticleOfflineHtml,
  sanitizeHttpUrl,
} from './html-clean.js';
import { exportHtmlToPdf, PDF_FALLBACK_GUIDANCE, type PdfExportResult } from './pdf.js';
import { appendPmEvent, rebuildGraphAnalysis, recordPmMemoryItem } from './pm.js';
import { safeFetchUrl, type SafeFetchDeps } from './ssrf.js';
import { extractKeywords } from './text-analyze.js';
import { formatBeijingIso } from './time.js';
import type {
  LibraryArticleMeta,
  LibraryIndex,
  LocalFolderEntry,
  ScannedLocalArticle,
} from './types.js';

const MAX_SCAN_DEPTH = 5;
const MAX_SCAN_FILES = 2000;
const ALLOWED_SCAN_EXTS = new Set(['.md', '.markdown', '.txt', '.html', '.htm']);
const SKIP_DIR_NAMES = new Set(['node_modules', '.git', '.svn', '.hg', '.obsidian', '.trash', 'dist', 'build']);
const SENSITIVE_FILENAMES = new Set(['auth.json', '.env', 'id_rsa', 'id_ed25519', 'credentials', '.npmrc', '.netrc']);
const SENSITIVE_DIR_FRAGMENTS = [
  /[\\/]\.ssh(?:[\\/]|$)/i,
  /[\\/]\.aws(?:[\\/]|$)/i,
  /[\\/]\.gnupg(?:[\\/]|$)/i,
  /^\/etc(?:\/|$)/i,
  /^\/proc(?:\/|$)/i,
  /^\/sys(?:\/|$)/i,
  /^[A-Za-z]:\\Windows(?:\\|$)/i,
];

export function isUncPath(rawPath: string): boolean {
  const s = rawPath.trim();
  return s.startsWith('\\\\') || s.startsWith('//') || /^\\\\\?\\UNC\\/i.test(s);
}

function normalizeForCompare(p: string): string {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

function isPathInsideRoot(rootReal: string, candidateReal: string): boolean {
  const rel = relative(normalizeForCompare(rootReal), normalizeForCompare(candidateReal));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function hasSensitiveSegment(rawOrRealPath: string): boolean {
  const base = basename(rawOrRealPath).toLowerCase();
  if (SENSITIVE_FILENAMES.has(base)) return true;
  for (const re of SENSITIVE_DIR_FRAGMENTS) {
    if (re.test(rawOrRealPath)) return true;
  }
  const segments = rawOrRealPath.split(/[\\/]+/).map((s) => s.toLowerCase());
  if (segments.some((seg) => seg === '.ssh' || seg === '.aws' || seg === '.gnupg' || SENSITIVE_FILENAMES.has(seg))) {
    return true;
  }
  return false;
}

export interface SafeOpenResult {
  ok: true;
  realPath: string;
  matchedRootType: 'library' | 'folder';
  matchedRoot: string;
  ext: string;
  content: string;
}

export interface SafeOpenError {
  ok: false;
  error: string;
}

/**
 * Unified fail-closed safe file reader for all Library & MCP entry points.
 * Pre-rejects UNC network paths, explicit `..` traversal, sensitive segments/files,
 * non-whitelisted extensions, non-regular files, and symlinks escaping canonical roots.
 */
export function openAuthorizedFileSafe(
  rawPath: string,
  options: {
    allowedRoots: Array<{ type: 'library' | 'folder'; root: string }>;
    allowedExts?: Set<string>;
    maxBytes?: number;
  },
): SafeOpenResult | SafeOpenError {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    return { ok: false, error: '路径为空或包含非法字符。' };
  }
  if (isUncPath(trimmed)) {
    return { ok: false, error: '安全边界拒绝：禁止访问 UNC 网络共享路径。' };
  }
  const rawSegments = trimmed.split(/[\\/]+/);
  if (rawSegments.includes('..')) {
    return { ok: false, error: '安全边界拒绝：路径禁止包含 `..` 穿越片段。' };
  }
  if (hasSensitiveSegment(trimmed)) {
    return { ok: false, error: '安全边界拒绝：禁止读取敏感凭据或系统目录文件。' };
  }

  const canonicalRoots: Array<{ type: 'library' | 'folder'; root: string }> = [];
  for (const entry of options.allowedRoots) {
    if (!entry.root || isUncPath(entry.root)) continue;
    try {
      if (existsSync(entry.root)) {
        const realRoot = realpathSync(entry.root);
        if (!isUncPath(realRoot)) {
          canonicalRoots.push({ type: entry.type, root: realRoot });
        }
      }
    } catch {
      // skip invalid root
    }
  }
  if (canonicalRoots.length === 0) {
    return { ok: false, error: '安全边界拒绝：未找到可用的已授权根目录。' };
  }

  const absTarget = resolve(trimmed);
  if (isUncPath(absTarget)) {
    return { ok: false, error: '安全边界拒绝：解析后命中 UNC 网络共享路径。' };
  }
  if (!existsSync(absTarget)) {
    return { ok: false, error: `未找到目标文件：${absTarget}` };
  }

  let realTarget: string;
  try {
    realTarget = realpathSync(absTarget);
  } catch {
    return { ok: false, error: `无法解析目标文件真实路径：${absTarget}` };
  }
  if (isUncPath(realTarget)) {
    return { ok: false, error: '安全边界拒绝：真实路径指向 UNC 网络共享。' };
  }
  if (hasSensitiveSegment(realTarget)) {
    return { ok: false, error: '安全边界拒绝：禁止读取敏感凭据或系统敏感目录文件。' };
  }

  const matchedRoot = canonicalRoots.find((r) => isPathInsideRoot(r.root, realTarget));
  if (!matchedRoot) {
    return {
      ok: false,
      error: '安全边界拒绝：目标文件不在 ~/.quceku/library/ 或已授权的本机文章目录内（含符号链接越界拦截）。',
    };
  }

  let st;
  try {
    st = statSync(realTarget);
  } catch {
    return { ok: false, error: `无法读取文件元信息：${realTarget}` };
  }
  if (!st.isFile()) {
    return { ok: false, error: '目标路径不是普通文件。' };
  }

  const allowedExts = options.allowedExts ?? ALLOWED_SCAN_EXTS;
  const ext = extname(realTarget).toLowerCase();
  if (!allowedExts.has(ext)) {
    return { ok: false, error: `仅允许读取受支持的文本文章格式，已拒绝：${ext || '(无扩展名)'}` };
  }

  if (options.maxBytes !== undefined && st.size > options.maxBytes) {
    return { ok: false, error: `文件体积超过读取上限（${options.maxBytes} B），已拒绝读取。` };
  }

  try {
    const content = readFileSync(realTarget, 'utf8');
    return {
      ok: true,
      realPath: realTarget,
      matchedRootType: matchedRoot.type,
      matchedRoot: matchedRoot.root,
      ext,
      content,
    };
  } catch (err) {
    return { ok: false, error: `读取文件失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

function getAuthorizedRoots(qucekuHome?: string): Array<{ type: 'library' | 'folder'; root: string }> {
  const archive = ensureArchive(qucekuHome);
  const roots: Array<{ type: 'library' | 'folder'; root: string }> = [
    { type: 'library', root: archive.libraryDir },
  ];
  for (const folder of listLocalFolders(qucekuHome)) {
    if (folder.path && !isUncPath(folder.path)) {
      roots.push({ type: 'folder', root: folder.path });
    }
  }
  return roots;
}

function createArticleId(title: string, seed: string): string {
  const datePart = formatBeijingIso().slice(0, 10).replace(/-/g, '');
  const hash = createHash('sha256')
    .update(`${datePart}|${title}|${seed}|${Date.now()}|${Math.random()}`)
    .digest('hex')
    .slice(0, 8);
  return `art_${datePart}_${hash}`;
}

export function parseTagsFlag(raw?: string | string[]): string[] {
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : raw.split(/[,，]/);
  return Array.from(
    new Set(
      items
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
        .slice(0, 12),
    ),
  );
}

export function readLibraryIndex(qucekuHome?: string): LibraryIndex {
  const paths = ensureArchive(qucekuHome);
  const res = readJsonFileStrictChecked<unknown>(paths.libraryIndexFile);
  if (!res.exists) {
    return {
      schema_version: '1.0.0',
      updated_at: formatBeijingIso(),
      items: [],
    };
  }
  const raw = res.data as Partial<LibraryIndex> | null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.items)) {
    throw new Error(`本机知识库索引结构已损坏（非合法对象或缺少 items 数组），已停止读写并保留原件：${paths.libraryIndexFile}`);
  }
  return {
    schema_version: typeof raw.schema_version === 'string' ? raw.schema_version : '1.0.0',
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : formatBeijingIso(),
    items: raw.items,
  };
}

function writeLibraryIndexAtomic(index: LibraryIndex, qucekuHome?: string): void {
  const paths = ensureArchive(qucekuHome);
  writeJsonFile(paths.libraryIndexFile, {
    ...index,
    schema_version: '1.0.0',
    updated_at: formatBeijingIso(),
  });
}

export interface SaveArticleResult {
  meta: LibraryArticleMeta;
  articleDir: string;
  markdownPath: string;
  htmlPath: string;
  pdfResult?: PdfExportResult;
  copiedOutputs: string[];
}

export async function saveArticleRecord(options: {
  title: string;
  bodyMarkdown: string;
  excerpt: string;
  charCount: number;
  readingMinutes: number;
  sourceUrl?: string | null;
  sourceType: LibraryArticleMeta['source_type'];
  tags?: string[];
  category?: string;
  pdf?: boolean;
  outDir?: string;
  browserBin?: string;
  qucekuHome?: string;
}): Promise<SaveArticleResult> {
  const paths = ensureArchive(options.qucekuHome);
  const now = formatBeijingIso();
  const cleanTitle = options.title.trim() || '未命名文章';
  const category = options.category?.trim() || '未分类';
  const tags = parseTagsFlag(options.tags);
  const safeSourceUrl = options.sourceUrl ? sanitizeHttpUrl(options.sourceUrl) : null;
  const id = createArticleId(cleanTitle, safeSourceUrl || options.sourceType);
  const articleDir = join(paths.libraryDir, id);
  mkdirSync(articleDir, { recursive: true });

  const metaPath = join(articleDir, 'meta.json');
  const markdownPath = join(articleDir, 'article.md');
  const htmlPath = join(articleDir, 'article.html');
  const pdfPath = join(articleDir, 'article.pdf');

  const keywords = extractKeywords(
    `${cleanTitle}\n${options.bodyMarkdown}`,
    8,
    [...tags, category !== '未分类' ? category : ''],
  );

  const meta: LibraryArticleMeta = {
    id,
    title: cleanTitle,
    source_url: safeSourceUrl,
    source_type: options.sourceType,
    category,
    tags,
    excerpt: options.excerpt,
    char_count: options.charCount,
    reading_minutes: options.readingMinutes,
    saved_at: now,
    updated_at: now,
    files: {
      meta: metaPath,
      markdown: markdownPath,
      html: htmlPath,
      pdf: null,
    },
    keywords,
  };

  const mdWithFrontmatter = buildArticleMarkdownWithFrontmatter(meta, options.bodyMarkdown);
  const htmlContent = renderArticleOfflineHtml(meta, options.bodyMarkdown);

  writeFileAtomic(markdownPath, mdWithFrontmatter);
  writeFileAtomic(htmlPath, htmlContent);

  let pdfResult: PdfExportResult | undefined;
  if (options.pdf) {
    try {
      pdfResult = await exportHtmlToPdf(htmlPath, pdfPath, { browserBin: options.browserBin });
      if (pdfResult.ok && pdfResult.pdfPath) {
        meta.files.pdf = pdfResult.pdfPath;
      }
    } catch (err) {
      pdfResult = {
        ok: false,
        pdfPath: null,
        fallbackHtmlPath: htmlPath,
        browserUsed: null,
        reason: `PDF 导出异常降级：${err instanceof Error ? err.message : String(err)}`,
        guidance: PDF_FALLBACK_GUIDANCE,
      };
    }
  }

  writeJsonFile(metaPath, meta);

  // Atomically update library/index.json under file lock (fail-closed on corrupt index)
  const indexLockPath = join(paths.libraryDir, '.index.lock');
  withFileLock(indexLockPath, () => {
    const index = readLibraryIndex(options.qucekuHome);
    index.items = [meta, ...index.items.filter((i) => i.id !== meta.id)];
    writeLibraryIndexAtomic(index, options.qucekuHome);
  });

  // Copy outputs to --out directory if requested
  const copiedOutputs: string[] = [];
  if (options.outDir) {
    const outAbs = resolve(options.outDir);
    mkdirSync(outAbs, { recursive: true });
    const outMd = join(outAbs, `${id}.md`);
    const outHtml = join(outAbs, `${id}.html`);
    copyFileSync(markdownPath, outMd);
    copyFileSync(htmlPath, outHtml);
    copiedOutputs.push(outMd, outHtml);
    if (meta.files.pdf && existsSync(meta.files.pdf)) {
      const outPdf = join(outAbs, `${id}.pdf`);
      copyFileSync(meta.files.pdf, outPdf);
      copiedOutputs.push(outPdf);
    }
  }

  // Record into PM event stream & objective observation memory
  const eventType =
    options.sourceType === 'clip'
      ? 'article_clipped'
      : options.sourceType === 'note'
        ? 'note_saved'
        : 'article_saved';
  appendPmEvent(
    eventType,
    {
      article_id: meta.id,
      title: meta.title,
      category: meta.category,
      tags: meta.tags,
      keywords: meta.keywords,
      source_type: meta.source_type,
      pdf_generated: Boolean(meta.files.pdf),
    },
    options.qucekuHome,
    now,
  );
  recordPmMemoryItem(
    {
      id: `mem_art_${meta.id}`,
      kind: 'observation',
      title: meta.title,
      content: meta.excerpt || meta.title,
      topics: Array.from(new Set([...meta.tags, ...meta.keywords.slice(0, 5)])),
      sourceType: 'library',
      sourceRef: meta.id,
      projectName: meta.category !== '未分类' ? meta.category : undefined,
      createdAt: now,
    },
    options.qucekuHome,
  );
  rebuildGraphAnalysis({ qucekuHome: options.qucekuHome });

  return {
    meta,
    articleDir,
    markdownPath,
    htmlPath,
    pdfResult,
    copiedOutputs,
  };
}

export interface ClipUrlResult {
  ok: boolean;
  errorCode?: string;
  message: string;
  guidance?: string;
  saved?: SaveArticleResult;
}

export async function clipUrl(
  url: string,
  options?: {
    tags?: string | string[];
    category?: string;
    pdf?: boolean;
    outDir?: string;
    browserBin?: string;
    qucekuHome?: string;
    deps?: SafeFetchDeps;
  },
): Promise<ClipUrlResult> {
  const fetched = await safeFetchUrl(url, { deps: options?.deps });
  if (!fetched.ok) {
    return {
      ok: false,
      errorCode: fetched.code,
      message: fetched.message,
      guidance: fetched.guidance,
    };
  }

  const isHtml =
    /html|xml/i.test(fetched.contentType) || /<(?:html|body|article|div|p|h1)\b/i.test(fetched.body);
  const cleaned = isHtml
    ? cleanHtmlToArticle(fetched.body, fetched.finalUrl)
    : cleanPlainOrMarkdownToArticle(fetched.body, fetched.finalUrl);

  const saved = await saveArticleRecord({
    title: cleaned.title,
    bodyMarkdown: cleaned.markdown,
    excerpt: cleaned.excerpt,
    charCount: cleaned.charCount,
    readingMinutes: cleaned.readingMinutes,
    sourceUrl: fetched.finalUrl,
    sourceType: 'clip',
    tags: parseTagsFlag(options?.tags),
    category: options?.category,
    pdf: options?.pdf,
    outDir: options?.outDir,
    browserBin: options?.browserBin,
    qucekuHome: options?.qucekuHome,
  });

  return {
    ok: true,
    message: `已归档公开网页「${saved.meta.title}」（ID: ${saved.meta.id}）`,
    saved,
  };
}

export async function saveLocalContent(options: {
  filePath?: string;
  stdinContent?: string;
  title?: string;
  sourceUrl?: string;
  sourceType?: LibraryArticleMeta['source_type'];
  tags?: string | string[];
  category?: string;
  pdf?: boolean;
  outDir?: string;
  browserBin?: string;
  qucekuHome?: string;
}): Promise<SaveArticleResult> {
  let raw = '';
  let isHtml = false;
  let fallbackTitle = options.title?.trim() || '';

  if (options.filePath) {
    if (isUncPath(options.filePath)) {
      throw new Error(`安全边界拒绝：禁止从 UNC 网络共享路径导入文件：${options.filePath}`);
    }
    const abs = resolve(options.filePath);
    if (!existsSync(abs)) {
      throw new Error(`未找到待导入的文件：${abs}`);
    }
    raw = readFileSync(abs, 'utf8');
    const ext = extname(abs).toLowerCase();
    isHtml = ext === '.html' || ext === '.htm';
    if (!fallbackTitle) {
      fallbackTitle = basename(abs, ext);
    }
  } else if (typeof options.stdinContent === 'string') {
    raw = options.stdinContent;
    isHtml = /<!doctype\s+html|<html\b|<body\b|<article\b/i.test(raw);
  } else {
    throw new Error('请指定 --file <html|md|txt> 或通过 --stdin 传入正文内容。');
  }

  if (!raw.trim()) {
    throw new Error('输入内容为空，已取消归档。');
  }

  const cleaned = isHtml
    ? cleanHtmlToArticle(raw, fallbackTitle || undefined)
    : cleanPlainOrMarkdownToArticle(raw, fallbackTitle || undefined);

  const finalTitle = options.title?.trim() || cleaned.title;

  return saveArticleRecord({
    title: finalTitle,
    bodyMarkdown: cleaned.markdown,
    excerpt: cleaned.excerpt,
    charCount: cleaned.charCount,
    readingMinutes: cleaned.readingMinutes,
    sourceUrl: options.sourceUrl || null,
    sourceType: options.sourceType || (options.filePath ? 'file' : 'stdin'),
    tags: parseTagsFlag(options.tags),
    category: options.category,
    pdf: options.pdf,
    outDir: options.outDir,
    browserBin: options.browserBin,
    qucekuHome: options.qucekuHome,
  });
}

export function listLibraryItems(qucekuHome?: string): LibraryArticleMeta[] {
  return readLibraryIndex(qucekuHome).items;
}

export function getLibraryArticle(
  id: string,
  qucekuHome?: string,
): { meta: LibraryArticleMeta; markdown: string; htmlPath: string } | null {
  const cleanId = id.trim();
  if (!cleanId || cleanId.includes('\0') || isUncPath(cleanId) || /[\\/]|\.\./.test(cleanId)) {
    return null;
  }
  const index = readLibraryIndex(qucekuHome);
  const meta = index.items.find((i) => i.id === cleanId);
  if (!meta) return null;
  const paths = ensureArchive(qucekuHome);
  const mdPath = join(paths.libraryDir, cleanId, 'article.md');
  const htmlPath = join(paths.libraryDir, cleanId, 'article.html');
  const opened = openAuthorizedFileSafe(mdPath, {
    allowedRoots: [{ type: 'library', root: paths.libraryDir }],
    allowedExts: new Set(['.md']),
  });
  if (!opened.ok) return null;
  return {
    meta,
    markdown: opened.content,
    htmlPath,
  };
}

export async function exportLibraryItem(
  id: string,
  format: 'md' | 'html' | 'pdf',
  options?: { outPath?: string; browserBin?: string; qucekuHome?: string },
): Promise<{ ok: boolean; outPath: string | null; pdfResult?: PdfExportResult; message: string }> {
  const article = getLibraryArticle(id, options?.qucekuHome);
  if (!article) {
    return { ok: false, outPath: null, message: `未找到归档文章：${id}` };
  }
  const paths = ensureArchive(options?.qucekuHome);
  const srcMd = join(paths.libraryDir, article.meta.id, 'article.md');
  const srcHtml = join(paths.libraryDir, article.meta.id, 'article.html');

  if (format === 'md') {
    const dest = options?.outPath ? resolve(options.outPath) : srcMd;
    if (dest !== srcMd) {
      mkdirSync(resolve(dest, '..'), { recursive: true });
      copyFileSync(srcMd, dest);
    }
    return { ok: true, outPath: dest, message: `已导出 Markdown：${dest}` };
  }

  if (format === 'html') {
    const dest = options?.outPath ? resolve(options.outPath) : srcHtml;
    if (dest !== srcHtml) {
      mkdirSync(resolve(dest, '..'), { recursive: true });
      copyFileSync(srcHtml, dest);
    }
    return { ok: true, outPath: dest, message: `已导出离线暖纸 HTML：${dest}` };
  }

  const destPdf = options?.outPath
    ? resolve(options.outPath)
    : join(paths.libraryDir, article.meta.id, 'article.pdf');
  const pdfResult = await exportHtmlToPdf(srcHtml, destPdf, { browserBin: options?.browserBin });
  if (!pdfResult.ok) {
    return {
      ok: false,
      outPath: null,
      pdfResult,
      message: `${pdfResult.reason || 'PDF 导出失败'}。${pdfResult.guidance || ''}`,
    };
  }
  return {
    ok: true,
    outPath: pdfResult.pdfPath,
    pdfResult,
    message: `已导出离线 PDF：${pdfResult.pdfPath}`,
  };
}

// === Personal Local Folders (Read-Only Mounts) ===

function isForbiddenFolderPath(realPath: string, qucekuRootReal: string): boolean {
  if (realPath === qucekuRootReal) return true;
  const relToQ = relative(qucekuRootReal, realPath);
  if (relToQ && !relToQ.startsWith('..') && !isAbsolute(relToQ)) {
    return true;
  }
  for (const re of SENSITIVE_DIR_FRAGMENTS) {
    if (re.test(realPath)) return true;
  }
  return false;
}

export function listLocalFolders(qucekuHome?: string): LocalFolderEntry[] {
  return readConfig(qucekuHome).local_folders || [];
}

export function addLocalFolder(
  dirPath: string,
  options?: { label?: string; qucekuHome?: string },
): LocalFolderEntry {
  if (isUncPath(dirPath)) {
    throw new Error(`出于安全边界保护，禁止挂载 UNC 网络共享目录：${dirPath}`);
  }
  const archive = ensureArchive(options?.qucekuHome);
  const abs = resolve(dirPath);
  if (!existsSync(abs)) {
    throw new Error(`目录不存在：${abs}`);
  }
  const realDir = realpathSync(abs);
  if (isUncPath(realDir) || !statSync(realDir).isDirectory()) {
    throw new Error(`指定路径不是有效的本机目录：${realDir}`);
  }
  const qucekuRootReal = realpathSync(archive.root);
  if (isForbiddenFolderPath(realDir, qucekuRootReal)) {
    throw new Error(`出于安全边界保护，禁止挂载系统敏感目录或 ~/.quceku 内部目录：${realDir}`);
  }

  const config = readConfig(options?.qucekuHome);
  const existing = config.local_folders || [];
  const found = existing.find((f) => {
    try {
      return realpathSync(f.path) === realDir;
    } catch {
      return resolve(f.path) === realDir;
    }
  });
  if (found) return found;

  const entry: LocalFolderEntry = {
    path: realDir,
    label: options?.label?.trim() || basename(realDir),
    added_at: formatBeijingIso(),
  };
  saveConfig({ local_folders: [...existing, entry] }, options?.qucekuHome);
  return entry;
}

export function removeLocalFolder(dirPath: string, qucekuHome?: string): boolean {
  if (isUncPath(dirPath)) {
    throw new Error(`禁止操作 UNC 网络共享路径：${dirPath}`);
  }
  const targetAbs = resolve(dirPath);
  let targetReal = targetAbs;
  try {
    targetReal = realpathSync(targetAbs);
  } catch {
    // directory may already be deleted
  }
  const config = readConfig(qucekuHome);
  const existing = config.local_folders || [];
  const next = existing.filter((f) => {
    if (resolve(f.path) === targetAbs) return false;
    try {
      return realpathSync(f.path) !== targetReal;
    } catch {
      return true;
    }
  });
  if (next.length === existing.length) return false;
  saveConfig({ local_folders: next }, qucekuHome);
  return true;
}

/**
 * Read-only scan of all authorized local folders (.md / .txt / .html).
 * Strictly enforces realpath containment, UNC rejection, and sensitive path filtering.
 */
export function scanLocalFolders(qucekuHome?: string): {
  folders_scanned: number;
  files: ScannedLocalArticle[];
} {
  const folders = listLocalFolders(qucekuHome);
  const files: ScannedLocalArticle[] = [];
  let foldersScanned = 0;

  for (const folder of folders) {
    if (!folder.path || isUncPath(folder.path) || !existsSync(folder.path)) continue;
    let rootReal: string;
    try {
      rootReal = realpathSync(folder.path);
      if (isUncPath(rootReal) || hasSensitiveSegment(rootReal) || !statSync(rootReal).isDirectory()) continue;
    } catch {
      continue;
    }
    foldersScanned += 1;

    const walk = (dir: string, depth: number) => {
      if (depth > MAX_SCAN_DEPTH || files.length >= MAX_SCAN_FILES) return;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (files.length >= MAX_SCAN_FILES) break;
        if (entry.name.startsWith('.') || SKIP_DIR_NAMES.has(entry.name)) continue;
        const full = join(dir, entry.name);
        let realFull: string;
        try {
          realFull = realpathSync(full);
        } catch {
          continue;
        }
        // Reject UNC, sensitive paths, or symlink escaping mounted folder
        if (isUncPath(realFull) || hasSensitiveSegment(realFull) || !isPathInsideRoot(rootReal, realFull)) continue;

        let st;
        try {
          st = statSync(realFull);
        } catch {
          continue;
        }
        if (st.isDirectory()) {
          walk(realFull, depth + 1);
          continue;
        }
        if (!st.isFile()) continue;

        const opened = openAuthorizedFileSafe(full, {
          allowedRoots: [{ type: 'folder', root: rootReal }],
          allowedExts: ALLOWED_SCAN_EXTS,
          maxBytes: 2 * 1024 * 1024,
        });
        if (!opened.ok) continue;

        const ext = opened.ext;
        const raw = opened.content;
        const cleaned =
          ext === '.html' || ext === '.htm'
            ? cleanHtmlToArticle(raw, basename(entry.name, ext))
            : cleanPlainOrMarkdownToArticle(raw, basename(entry.name, ext));

        const relPath = relative(rootReal, opened.realPath).replace(/\\/g, '/');
        const id = `loc_${createHash('sha1').update(opened.realPath).digest('hex').slice(0, 10)}`;
        files.push({
          id,
          source: 'folder',
          folder_root: rootReal,
          path: opened.realPath,
          relative_path: relPath,
          title: cleaned.title,
          ext,
          size_bytes: st.size,
          mtime_iso: st.mtime.toISOString(),
          excerpt: cleaned.excerpt,
          keywords: extractKeywords(`${cleaned.title}\n${cleaned.markdown.slice(0, 2000)}`, 6),
        });
      }
    };

    walk(rootReal, 0);
  }

  return { folders_scanned: foldersScanned, files };
}

export interface UnifiedSearchHit {
  source: 'library' | 'folder';
  id: string;
  title: string;
  path?: string;
  category?: string;
  tags?: string[];
  excerpt: string;
  saved_at?: string;
  score: number;
}

export function searchLibraryAndFolders(
  query: string,
  options?: { source?: 'all' | 'library' | 'folders'; limit?: number; qucekuHome?: string },
): UnifiedSearchHit[] {
  const q = query.trim().toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  const limit = Math.max(1, Math.min(50, options?.limit ?? 15));
  const sourceScope = options?.source || 'all';
  const hits: UnifiedSearchHit[] = [];

  const scoreText = (title: string, body: string, tags: string[]): number => {
    if (terms.length === 0) return 1;
    const tLow = title.toLowerCase();
    const bLow = body.toLowerCase();
    const tagLow = tags.join(' ').toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (tLow.includes(term)) score += 5;
      if (tagLow.includes(term)) score += 4;
      if (bLow.includes(term)) score += 2;
    }
    return score;
  };

  if (sourceScope === 'all' || sourceScope === 'library') {
    const archive = ensureArchive(options?.qucekuHome);
    const items = listLibraryItems(options?.qucekuHome);
    for (const item of items) {
      let bodySnippet = item.excerpt;
      const cleanId = typeof item.id === 'string' ? item.id.trim() : '';
      if (cleanId && !cleanId.includes('\0') && !isUncPath(cleanId) && !/[\\/]|\.\./.test(cleanId)) {
        const safeMdPath = join(archive.libraryDir, cleanId, 'article.md');
        const opened = openAuthorizedFileSafe(safeMdPath, {
          allowedRoots: [{ type: 'library', root: archive.libraryDir }],
          allowedExts: new Set(['.md']),
          maxBytes: 4 * 1024 * 1024,
        });
        if (opened.ok) {
          bodySnippet = opened.content.slice(0, 6000);
        }
      }
      const s = scoreText(item.title, bodySnippet, [...item.tags, item.category, ...(item.keywords || [])]);
      if (s > 0) {
        hits.push({
          source: 'library',
          id: item.id,
          title: item.title,
          category: item.category,
          tags: item.tags,
          excerpt: item.excerpt,
          saved_at: item.saved_at,
          score: s,
        });
      }
    }
  }

  if (sourceScope === 'all' || sourceScope === 'folders') {
    const scanned = scanLocalFolders(options?.qucekuHome);
    for (const f of scanned.files) {
      let bodySnippet = f.excerpt;
      const opened = openAuthorizedFileSafe(f.path, {
        allowedRoots: [{ type: 'folder', root: f.folder_root }],
        allowedExts: ALLOWED_SCAN_EXTS,
        maxBytes: 2 * 1024 * 1024,
      });
      if (opened.ok) {
        bodySnippet = opened.content.slice(0, 6000);
      }
      const s = scoreText(f.title, bodySnippet, f.keywords);
      if (s > 0) {
        hits.push({
          source: 'folder',
          id: f.id,
          title: f.title,
          path: f.path,
          excerpt: f.excerpt,
          saved_at: f.mtime_iso,
          score: s,
        });
      }
    }
  }

  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * Strict boundary-checked article reader for MCP & CLI.
 * Enforces realpath containment inside ~/.quceku/library/ or authorized local_folders;
 * blocks path traversal (`..`), symlinks escaping roots, auth.json, and sensitive paths.
 */
export function readAuthorizedArticle(options: {
  id?: string;
  filePath?: string;
  offset?: number;
  limit?: number;
  qucekuHome?: string;
}): {
  ok: true;
  title: string;
  source: 'library' | 'folder';
  ref: string;
  total_chars: number;
  offset: number;
  returned_chars: number;
  has_more: boolean;
  content: string;
} | {
  ok: false;
  error: string;
} {
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const limit = Math.max(100, Math.min(32_000, Math.floor(options.limit ?? 8000)));
  const archive = ensureArchive(options.qucekuHome);

  if (options.id) {
    const cleanId = options.id.trim();
    if (!cleanId || cleanId.includes('\0') || isUncPath(cleanId) || /[\\/]|\.\./.test(cleanId)) {
      return { ok: false, error: '无效的文章 ID（禁止路径穿越与 UNC 字符）。' };
    }
    const mdCandidate = join(archive.libraryDir, cleanId, 'article.md');
    const opened = openAuthorizedFileSafe(mdCandidate, {
      allowedRoots: [{ type: 'library', root: archive.libraryDir }],
      allowedExts: new Set(['.md']),
    });
    if (!opened.ok) {
      return { ok: false, error: opened.error.includes('未找到目标文件') ? `未找到本机知识库文章：${cleanId}` : opened.error };
    }
    const content = opened.content;
    const slice = content.slice(offset, offset + limit);
    const art = getLibraryArticle(cleanId, options.qucekuHome);
    return {
      ok: true,
      title: art?.meta.title || cleanId,
      source: 'library',
      ref: cleanId,
      total_chars: content.length,
      offset,
      returned_chars: slice.length,
      has_more: offset + slice.length < content.length,
      content: slice,
    };
  }

  if (options.filePath) {
    const opened = openAuthorizedFileSafe(options.filePath, {
      allowedRoots: getAuthorizedRoots(options.qucekuHome),
      allowedExts: ALLOWED_SCAN_EXTS,
    });
    if (!opened.ok) {
      return { ok: false, error: opened.error };
    }

    const { realPath, matchedRootType, ext, content: rawContent } = opened;
    const cleaned =
      ext === '.html' || ext === '.htm'
        ? cleanHtmlToArticle(rawContent, basename(realPath, ext))
        : cleanPlainOrMarkdownToArticle(rawContent, basename(realPath, ext));
    const text = ext === '.html' || ext === '.htm' ? cleaned.markdown : rawContent;
    const slice = text.slice(offset, offset + limit);

    return {
      ok: true,
      title: cleaned.title,
      source: matchedRootType,
      ref: realPath,
      total_chars: text.length,
      offset,
      returned_chars: slice.length,
      has_more: offset + slice.length < text.length,
      content: slice,
    };
  }

  return { ok: false, error: '请提供文章 id 或已授权目录内的 filePath。' };
}
