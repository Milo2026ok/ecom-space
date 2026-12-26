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
  readAuthorizedArticle,
  removeLocalFolder,
  saveLocalContent,
  scanLocalFolders,
  searchLibraryAndFolders,
} from '../dist/library.js';
import { ensureArchive, saveAuth, writeFileAtomic } from '../dist/archive.js';
import { detectPdfBrowser, exportHtmlToPdf, hasValidPdfHeader } from '../dist/pdf.js';
import { detectAccessControlPage, isBlockedIp, safeFetchUrl } from '../dist/ssrf.js';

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

test('Security P0-1/P0-2: pinned IP request, shared deadline across redirects, and length-independent login/CAPTCHA rejection', async () => {
  // 1. Pinned IP is passed to requestImpl (preventing DNS rebinding) and redirects share a single deadline
  const seenPins = [];
  const pinRes = await safeFetchUrl('https://public.example/a', {
    timeoutMs: 2000,
    deps: {
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      requestImpl: async ({ url, pinnedAddress, pinnedFamily, deadlineMs }) => {
        seenPins.push({ host: url.host, pinnedAddress, pinnedFamily, deadlineMs });
        if (url.pathname === '/a') {
          return { status: 302, headers: { location: '/b' }, body: '', bytes: 0 };
        }
        return { status: 200, headers: { 'content-type': 'text/html' }, body: '<html><body><p>正文内容</p></body></html>', bytes: 42 };
      },
    },
  });
  assert.equal(pinRes.ok, true);
  assert.equal(seenPins.length, 2);
  assert.equal(seenPins[0].pinnedAddress, '93.184.216.34');
  assert.equal(seenPins[0].deadlineMs, seenPins[1].deadlineMs, 'redirects must share the exact same absolute deadline');

  // 2. Shared total timeout expires across slow multi-hop redirects instead of resetting per hop
  const slowTimeoutRes = await safeFetchUrl('https://public.example/hop1', {
    timeoutMs: 120,
    deps: {
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchImpl: async (url) => {
        await new Promise((r) => setTimeout(r, 75));
        const hop = String(url).endsWith('hop1') ? '/hop2' : '/hop3';
        return new Response('redirect body', { status: 302, headers: { location: hop } });
      },
    },
  });
  assert.equal(slowTimeoutRes.ok, false);
  assert.equal(slowTimeoutRes.code, 'NETWORK_ERROR');

  // 3. P0-2: Long page (>2000 chars) with strong login wall or ordinary Chinese/English CAPTCHA MUST be blocked regardless of length
  const padding = '这是一段很长的背景文案用于填充页面正文长度。'.repeat(120);
  const longLoginHtml = `<html><head><title>普通标题</title></head><body><p>${padding}</p><div>请登录后查看全文，扫码登录继续</div></body></html>`;
  const longCaptchaHtml = `<html><head><title>普通标题</title></head><body><p>${padding}</p><div>请输入验证码或拖动滑块完成验证</div></body></html>`;
  const longSignInHtml = `<html><head><title>Article Preview</title></head><body><p>${padding}</p><div>Sign in to continue reading this member post.</div></body></html>`;
  const longSmsCaptchaHtml = `<html><head><title>普通标题</title></head><body><p>${padding}</p><div>请输入短信验证码以验证您的身份</div></body></html>`;
  assert.equal(detectAccessControlPage(longLoginHtml).blocked, true);
  assert.equal(detectAccessControlPage(longCaptchaHtml).blocked, true);
  assert.equal(detectAccessControlPage(longSignInHtml).blocked, true);
  assert.equal(detectAccessControlPage(longSmsCaptchaHtml).blocked, true);

  for (const gateBody of [longCaptchaHtml, longSignInHtml, longSmsCaptchaHtml]) {
    const blockedLong = await safeFetchUrl('https://public.example/long-gate', {
      deps: {
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        requestImpl: async () => ({
          status: 200,
          headers: { 'content-type': 'text/html' },
          body: gateBody,
          bytes: Buffer.byteLength(gateBody),
        }),
      },
    });
    assert.equal(blockedLong.ok, false);
    assert.equal(blockedLong.code, 'ACCESS_CONTROL');
    assert.equal(blockedLong.message.includes('quceku save --file'), true);
  }
});

test('Security P0-3/P0-4/P1-2: UNC rejection, tampered index safety, atomic rename fail-closed, corrupt index guard, and PDF browser/tempdir hardening', async () => {
  const work = mkdtempSync(join(tmpdir(), 'quceku-sec-hardening-'));
  const qucekuHome = join(work, '.quceku');
  try {
    const paths = ensureArchive(qucekuHome);
    saveAuth(
      {
        token: 'tok_secret_unc_test_123',
        token_type: 'Bearer',
        api_base_url: 'https://cli.quceku.app',
        tier: 'pro',
        tail: '****9999',
        expires_at: null,
      },
      qucekuHome,
    );

    // P0-3: UNC paths rejected across all library entry points
    assert.equal(readAuthorizedArticle({ filePath: '\\\\evil-host\\share\\note.md', qucekuHome }).ok, false);
    assert.equal(readAuthorizedArticle({ filePath: '//evil-host/share/note.md', qucekuHome }).ok, false);
    assert.equal(readAuthorizedArticle({ id: '\\\\evil-host\\share', qucekuHome }).ok, false);
    assert.throws(() => addLocalFolder('\\\\evil-host\\share', { qucekuHome }), /UNC/);
    await assert.rejects(() => saveLocalContent({ filePath: '\\\\evil-host\\share\\a.md', qucekuHome }), /UNC/);

    // P0-3: Tampered library index files.markdown pointing to auth.json must NEVER be read during search
    const saved = await saveLocalContent({
      stdinContent: '# 正常文章\n\n这是正常内容。',
      title: '正常文章',
      qucekuHome,
    });
    const idx = JSON.parse(readFileSync(paths.libraryIndexFile, 'utf8'));
    idx.items[0].files.markdown = paths.authFile;
    writeFileSync(paths.libraryIndexFile, JSON.stringify(idx, null, 2), 'utf8');
    const secretHits = searchLibraryAndFolders('tok_secret_unc_test_123', { qucekuHome });
    assert.equal(secretHits.length, 0, 'search must never follow untrusted files.markdown path to auth.json');

    // P0-4: writeFileAtomic MUST NOT fall back to truncating target when rename fails
    const targetFile = join(work, 'keep-original.json');
    writeFileSync(targetFile, '{"keep":true}\n', 'utf8');
    assert.throws(
      () =>
        writeFileAtomic(targetFile, '{"corrupted":false}\n', undefined, {
          renameImpl: () => {
            const err = new Error('Simulated EACCES rename failure');
            err.code = 'EACCES';
            throw err;
          },
        }),
      /原子替换文件失败/,
    );
    assert.equal(readFileSync(targetFile, 'utf8'), '{"keep":true}\n', 'original file must remain untouched on rename failure');

    // P0-4: Corrupted or invalid-root (null) library/index.json MUST fail closed instead of overwriting with empty array
    writeFileSync(paths.libraryIndexFile, 'null', 'utf8');
    assert.throws(() => listLibraryItems(qucekuHome), /索引结构已损坏/);
    await assert.rejects(
      () => saveLocalContent({ stdinContent: '# 新文章\n\n不应覆盖 null 索引', qucekuHome }),
      /索引结构已损坏/,
    );
    assert.equal(readFileSync(paths.libraryIndexFile, 'utf8'), 'null', 'null index must not be overwritten');

    writeFileSync(paths.libraryIndexFile, '{corrupted json!!!', 'utf8');
    assert.throws(() => listLibraryItems(qucekuHome), /JSON 已损坏/);
    await assert.rejects(
      () => saveLocalContent({ stdinContent: '# 新文章\n\n不应覆盖损坏索引', qucekuHome }),
      /JSON 已损坏/,
    );
    assert.equal(readFileSync(paths.libraryIndexFile, 'utf8'), '{corrupted json!!!', 'corrupted index must not be overwritten');

    // P1-2: PDF browser validation rejects UNC and non-browser executables (e.g. node.exe), and temp-dir errors degrade cleanly
    const uncBrowser = detectPdfBrowser('\\\\evil-host\\share\\msedge.exe');
    assert.equal(uncBrowser.bin, null);
    assert.equal(Boolean(uncBrowser.error?.includes('UNC')), true);

    const nonBrowser = detectPdfBrowser(process.execPath);
    assert.equal(nonBrowser.bin, null);
    assert.equal(Boolean(nonBrowser.error?.includes('浏览器可执行文件')), true);

    const probe = detectPdfBrowser();
    if (probe.bin) {
      const badTmpPdf = await exportHtmlToPdf(saved.htmlPath, join(work, 'out.pdf'), {
        browserBin: probe.bin,
        tempBaseDir: join(work, 'non-existent-temp-root', 'nested'),
      });
      assert.equal(badTmpPdf.ok, false);
      assert.equal(Boolean(badTmpPdf.guidance?.includes('article.html')), true);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
