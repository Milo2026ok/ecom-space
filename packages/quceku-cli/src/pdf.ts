import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface BrowserProbeResult {
  bin: string | null;
  checked: string[];
  error?: string;
}

export interface PdfExportResult {
  ok: boolean;
  pdfPath: string | null;
  fallbackHtmlPath: string;
  browserUsed: string | null;
  reason?: string;
  guidance?: string;
}

export const PDF_FALLBACK_GUIDANCE =
  '主归档（article.md 与暖纸离线排版页 article.html）已安全落盘。如需 PDF，可用浏览器打开 article.html 点击「打印 / 另存为 PDF」，或通过 QUCEKU_PDF_BROWSER / --browser-bin 指定本机 Edge/Chrome 可执行文件绝对路径。';

function validateExplicitBrowserBin(rawBin: string): { ok: true; bin: string } | { ok: false; error: string } {
  const trimmed = rawBin.trim();
  if (!trimmed || trimmed.includes('\0')) {
    return { ok: false, error: '指定的浏览器路径为空或包含非法字符。' };
  }
  if (!isAbsolute(trimmed)) {
    return { ok: false, error: `浏览器路径必须为绝对路径：${trimmed}` };
  }
  if (!existsSync(trimmed)) {
    return { ok: false, error: `指定的浏览器可执行文件不存在：${trimmed}` };
  }
  try {
    if (!statSync(trimmed).isFile()) {
      return { ok: false, error: `指定的浏览器路径不是可执行文件：${trimmed}` };
    }
  } catch {
    return { ok: false, error: `无法访问指定的浏览器路径：${trimmed}` };
  }
  return { ok: true, bin: trimmed };
}

function defaultBrowserCandidates(platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || '';
    const list = [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    ];
    if (localAppData) {
      list.push(
        join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      );
    }
    return list;
  }

  if (platform === 'darwin') {
    return [
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ];
  }

  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
    '/snap/bin/chromium',
  ];
}

export function detectPdfBrowser(overrideBin?: string, envBrowser?: string): BrowserProbeResult {
  const explicit = overrideBin?.trim() || envBrowser?.trim() || process.env.QUCEKU_PDF_BROWSER?.trim();
  if (explicit) {
    // Allow explicit sentinel "none" to simulate/force no-browser fallback cleanly
    if (explicit.toLowerCase() === 'none') {
      return { bin: null, checked: [], error: '已禁用浏览器 PDF 导出（QUCEKU_PDF_BROWSER=none）。' };
    }
    const check = validateExplicitBrowserBin(explicit);
    if (!check.ok) {
      return { bin: null, checked: [explicit], error: check.error };
    }
    return { bin: check.bin, checked: [check.bin] };
  }

  const candidates = defaultBrowserCandidates();
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return { bin: candidate, checked: candidates };
      }
    } catch {
      // keep checking next candidate
    }
  }
  return { bin: null, checked: candidates, error: '本机未探测到可用的 Edge / Chrome / Chromium 浏览器。' };
}

export function hasValidPdfHeader(filePath: string): boolean {
  if (!existsSync(filePath)) return false;
  try {
    const buf = readFileSync(filePath);
    return buf.byteLength >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
  } catch {
    return false;
  }
}

export async function exportHtmlToPdf(
  htmlPath: string,
  pdfPath: string,
  options?: { browserBin?: string; timeoutMs?: number },
): Promise<PdfExportResult> {
  const absHtml = resolve(htmlPath);
  const absPdf = resolve(pdfPath);
  if (!existsSync(absHtml)) {
    return {
      ok: false,
      pdfPath: null,
      fallbackHtmlPath: absHtml,
      browserUsed: null,
      reason: `未找到待转换的 HTML 文件：${absHtml}`,
      guidance: PDF_FALLBACK_GUIDANCE,
    };
  }

  const probe = detectPdfBrowser(options?.browserBin);
  if (!probe.bin) {
    return {
      ok: false,
      pdfPath: null,
      fallbackHtmlPath: absHtml,
      browserUsed: null,
      reason: probe.error || '未找到可用浏览器',
      guidance: PDF_FALLBACK_GUIDANCE,
    };
  }

  mkdirSync(dirname(absPdf), { recursive: true });
  const tmpProfileDir = mkdtempSync(join(tmpdir(), 'quceku-pdf-profile-'));
  const fileUrl = pathToFileURL(absHtml).href;
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--no-pdf-header-footer',
    `--user-data-dir=${tmpProfileDir}`,
    `--print-to-pdf=${absPdf}`,
    fileUrl,
  ];

  try {
    await execFileAsync(probe.bin, args, {
      shell: false,
      timeout: options?.timeoutMs ?? 25_000,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch (err) {
    return {
      ok: false,
      pdfPath: null,
      fallbackHtmlPath: absHtml,
      browserUsed: probe.bin,
      reason: `浏览器 headless 导出失败：${err instanceof Error ? err.message : String(err)}`,
      guidance: PDF_FALLBACK_GUIDANCE,
    };
  } finally {
    try {
      rmSync(tmpProfileDir, { recursive: true, force: true });
    } catch {
      // ignore temp profile cleanup error on Windows if browser exited lazily
    }
  }

  if (!hasValidPdfHeader(absPdf)) {
    return {
      ok: false,
      pdfPath: null,
      fallbackHtmlPath: absHtml,
      browserUsed: probe.bin,
      reason: 'PDF 文件未生成或文件头校验（%PDF-）未通过。',
      guidance: PDF_FALLBACK_GUIDANCE,
    };
  }

  return {
    ok: true,
    pdfPath: absPdf,
    fallbackHtmlPath: absHtml,
    browserUsed: probe.bin,
  };
}
