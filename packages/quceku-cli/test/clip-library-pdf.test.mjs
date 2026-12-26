import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  addLocalFolder,
  clipUrl,
  exportLibraryItem,
  getLibraryArticle,
  listLibraryItems,
  removeLocalFolder,
  saveLocalContent,
  scanLocalFolders,
  searchLibraryAndFolders,
} from '../dist/library.js';
import { detectPdfBrowser, hasValidPdfHeader } from '../dist/pdf.js';
import { isBlockedIp, safeFetchUrl } from '../dist/ssrf.js';

function assertZeroExternalAssets(html) {
  assert.equal(/<(?:script|link|img)[^>]+(?:src|href)=["']https?:\/\//i.test(html), false, 'found external http(s) asset');
  assert.equal(/@import\s+url\(["']?https?:\/\//i.test(html), false, 'found external CSS @import');
}

test('SSRF protection blocks localhost, loopback, link-local, RFC1918, CGNAT, IPv4-mapped IPv6, and private redirects', async () => {
  const blockedUrls = [
    'http://127.0.0.1:8080/admin',
    'http://localhost/test',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.1/internal',
    'http://172.16.12.3/internal',
    'http://192.168.1.10/router',
    'http://100.64.0.5/cgnat',
    'http://0.0.0.0/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/secret',
    'http://[::ffff:169.254.169.254]/meta',
    'file:///etc/passwd',
  ];

  for (const url of blockedUrls) {
    const res = await safeFetchUrl(url);
    assert.equal(res.ok, false, `expected SSRF block for ${url}`);
    assert.equal(res.code, 'SSRF_BLOCKED', `unexpected error code for ${url}: ${res.code}`);
  }

  assert.equal(isBlockedIp('93.184.216.34'), false);
  assert.equal(isBlockedIp('fe80::1'), true);
  assert.equal(isBlockedIp('fc00::1'), true);
  assert.equal(isBlockedIp('::ffff:192.168.0.1'), true);

  // Redirect from public domain to private IP must be blocked before fetching second hop
  let fetchedUrls = [];
  const redirectRes = await safeFetchUrl('https://public.example/start', {
    deps: {
      lookup: async (host) => {
        if (host === 'public.example') return [{ address: '93.184.216.34', family: 4 }];
        if (host === 'internal.example') return [{ address: '10.1.2.3', family: 4 }];
        return [];
      },
      fetchImpl: async (url) => {
        fetchedUrls.push(String(url));
        return new Response(null, {
          status: 302,
          headers: { location: 'http://internal.example/secret' },
        });
      },
    },
  });
  assert.equal(redirectRes.ok, false);
  assert.equal(redirectRes.code, 'SSRF_BLOCKED');
  assert.deepEqual(fetchedUrls, ['https://public.example/start']);

  // Direct redirect to 169.254.169.254 metadata endpoint
  const metaRedirect = await safeFetchUrl('https://public.example/meta', {
    deps: {
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchImpl: async () =>
        new Response(null, {
          status: 301,
          headers: { location: 'http://169.254.169.254/latest/meta-data/' },
        }),
    },
  });
  assert.equal(metaRedirect.ok, false);
  assert.equal(metaRedirect.code, 'SSRF_BLOCKED');
});

test('clip degrades cleanly on HTTP 403 / 401 / 429 and CAPTCHA/login-wall pages with clear Chinese guidance', async () => {
  const work = mkdtempSync(join(tmpdir(), 'quceku-clip-gate-'));
  const qucekuHome = join(work, '.quceku');
  try {
    const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

    for (const status of [401, 403, 429, 451]) {
      const res = await clipUrl('https://protected.example/post', {
        qucekuHome,
        deps: {
          lookup: publicLookup,
          fetchImpl: async () => new Response('Forbidden', { status }),
        },
      });
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, 'ACCESS_CONTROL');
      assert.equal(res.message.includes('网页另存为 HTML'), true);
      assert.equal(res.message.includes('quceku save --file'), true);
    }

    const captchaRes = await clipUrl('https://protected.example/captcha', {
      qucekuHome,
      deps: {
        lookup: publicLookup,
        fetchImpl: async () =>
          new Response(
            '<html><head><title>安全验证</title></head><body><div>请完成安全验证后继续访问</div><script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script></body></html>',
            { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
          ),
      },
    });
    assert.equal(captchaRes.ok, false);
    assert.equal(captchaRes.errorCode, 'ACCESS_CONTROL');
    assert.equal(captchaRes.message.includes('quceku save --file'), true);
    assert.equal(listLibraryItems(qucekuHome).length, 0);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('save HTML/MD sanitizes XSS, generates 0-Token warm-paper SVG cover, and handles PDF export or graceful fallback', async () => {
  const work = mkdtempSync(join(tmpdir(), 'quceku-save-'));
  const qucekuHome = join(work, '.quceku');
  try {
    const dirtyHtmlPath = join(work, 'dirty-article.html');
    writeFileSync(
      dirtyHtmlPath,
      `<!doctype html>
      <html>
        <head>
          <title>体验分与退货归因实战 <script>alert("xss-title")</script></title>
          <style>.hidden{display:none}</style>
        </head>
        <body>
          <nav>导航条应被移除</nav>
          <article>
            <h1>体验分与退货归因实战</h1>
            <p>第一段：先拆清仓库物流、图文色差与尺码规格三大退货主因。</p>
            <script>window.__pwned = true;</script>
            <iframe src="https://evil.example/frame"></iframe>
            <img src="https://tracker.example/pixel.gif" alt="复盘流程图" onerror="alert(1)" />
            <p>参考链接：<a href="javascript:alert(2)">恶意链接</a> 与 <a href="https://quceku.app">正常链接</a></p>
            <blockquote>只用本机真实数据核对，绝不盲目猜测。</blockquote>
          </article>
          <footer>页脚版权应被移除</footer>
        </body>
      </html>`,
      'utf8',
    );

    // 1. Test graceful no-browser PDF fallback (main archive MUST still succeed)
    const prevEnvBrowser = process.env.QUCEKU_PDF_BROWSER;
    process.env.QUCEKU_PDF_BROWSER = 'none';
    let savedHtml;
    try {
      savedHtml = await saveLocalContent({
        filePath: dirtyHtmlPath,
        tags: ['体验分', '复盘'],
        category: '电商经营',
        pdf: true,
        qucekuHome,
      });
    } finally {
      if (prevEnvBrowser === undefined) delete process.env.QUCEKU_PDF_BROWSER;
      else process.env.QUCEKU_PDF_BROWSER = prevEnvBrowser;
    }

    assert.equal(existsSync(savedHtml.markdownPath), true);
    assert.equal(existsSync(savedHtml.htmlPath), true);
    assert.equal(savedHtml.pdfResult?.ok, false);
    assert.equal(Boolean(savedHtml.pdfResult?.guidance?.includes('article.html')), true);

    const md = readFileSync(savedHtml.markdownPath, 'utf8');
    const html = readFileSync(savedHtml.htmlPath, 'utf8');
    assert.equal(md.startsWith('---\n'), true);
    assert.equal(md.includes('window.__pwned'), false);
    assert.equal(md.includes('导航条应被移除'), false);
    assert.equal(md.includes('javascript:alert'), false);
    assert.equal(md.includes('第一段：先拆清仓库物流'), true);

    assert.equal(html.includes('<script'), false);
    assert.equal(html.includes('<iframe'), false);
    assert.equal(html.includes('onerror='), false);
    assert.equal(html.includes('javascript:'), false);
    assert.equal(html.includes('<svg xmlns="http://www.w3.org/2000/svg"'), true, 'must include 0-Token SVG cover');
    assert.equal(html.includes('@media print'), true, 'must include print stylesheet');
    assert.equal(html.includes('window.print()'), true, 'must include one-click print button');
    assertZeroExternalAssets(html);

    // 2. Test real PDF export if host has Edge/Chrome installed
    const probe = detectPdfBrowser();
    if (probe.bin) {
      const pdfOut = join(work, 'exported.pdf');
      const expRes = await exportLibraryItem(savedHtml.meta.id, 'pdf', {
        outPath: pdfOut,
        qucekuHome,
      });
      assert.equal(expRes.ok, true, `real PDF export failed with ${probe.bin}: ${expRes.message}`);
      assert.equal(hasValidPdfHeader(pdfOut), true, 'exported PDF must start with %PDF-');
    }

    // 3. Test relative browser-bin rejection
    const badProbe = detectPdfBrowser('relative/msedge.exe');
    assert.equal(badProbe.bin, null);
    assert.equal(Boolean(badProbe.error?.includes('绝对路径')), true);

    // 4. Test stdin Markdown import + library show/export md
    const savedMd = await saveLocalContent({
      stdinContent: '# SKU 核价备忘\n\n满减叠券前一定要复核保底价与达人佣金。',
      tags: 'SKU核价,毛利',
      category: '个人笔记',
      qucekuHome,
    });
    assert.equal(listLibraryItems(qucekuHome).length, 2);
    const shown = getLibraryArticle(savedMd.meta.id, qucekuHome);
    assert.ok(shown);
    assert.equal(shown.meta.title, 'SKU 核价备忘');
    const mdExportPath = join(work, 'out.md');
    const mdExp = await exportLibraryItem(savedMd.meta.id, 'md', { outPath: mdExportPath, qucekuHome });
    assert.equal(mdExp.ok, true);
    assert.equal(existsSync(mdExportPath), true);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('folder mount performs read-only scan without mutating source files and skips escaping symlinks', () => {
  const work = mkdtempSync(join(tmpdir(), 'quceku-folder-'));
  const qucekuHome = join(work, '.quceku');
  const notesDir = join(work, 'my-notes');
  const nestedDir = join(notesDir, 'weekly');
  const outsideDir = join(work, 'outside-secret');
  mkdirSync(nestedDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  try {
    const mdFile = join(notesDir, 'growth-plan.md');
    const txtFile = join(nestedDir, 'ideas.txt');
    const outsideSecret = join(outsideDir, 'secret.md');
    const mdBody = '# 个人沉淀笔记\n\n围绕商品结构与毛利复盘的长期方法论。';
    writeFileSync(mdFile, mdBody, 'utf8');
    writeFileSync(txtFile, '备选方向：跨境独立站与工具型内容。', 'utf8');
    writeFileSync(outsideSecret, '# 机密文件\n\n不应被越界扫描。', 'utf8');

    // Attempt symlink pointing outside mounted folder (may require privilege on Windows; best effort)
    try {
      symlinkSync(outsideSecret, join(notesDir, 'escape-link.md'));
    } catch {
      // Windows non-elevated symlink fallback ignored safely
    }

    const added = addLocalFolder(notesDir, { label: '我的个人笔记', qucekuHome });
    assert.equal(added.label, '我的个人笔记');

    const scanned = scanLocalFolders(qucekuHome);
    assert.equal(scanned.folders_scanned, 1);
    assert.equal(scanned.files.length, 2);
    assert.equal(scanned.files.some((f) => f.title === '个人沉淀笔记'), true);
    assert.equal(scanned.files.some((f) => f.title === '机密文件'), false, 'must never scan outside symlink target');

    // Unified search finds local folder note
    const hits = searchLibraryAndFolders('毛利复盘', { qucekuHome });
    assert.equal(hits.some((h) => h.source === 'folder' && h.title === '个人沉淀笔记'), true);

    // Original file completely untouched
    assert.equal(readFileSync(mdFile, 'utf8'), mdBody);

    // Remove folder
    assert.equal(removeLocalFolder(notesDir, qucekuHome), true);
    assert.equal(scanLocalFolders(qucekuHome).folders_scanned, 0);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
