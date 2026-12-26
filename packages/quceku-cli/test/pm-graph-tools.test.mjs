import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureArchive, saveConfig, savePreferences, withFileLock } from '../dist/archive.js';
import { generateOfflineGraph } from '../dist/graph.js';
import { saveLocalContent } from '../dist/library.js';
import {
  exportPmData,
  getPmStorePaths,
  importPmJsonFile,
  readPmMemories,
  rebuildGraphAnalysis,
  recordPmMemoryItem,
  savePmMemories,
  validateOptInPmBridge,
} from '../dist/pm.js';
import { allowLocalTool, runDeclaredTool } from '../dist/tools.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const distDir = resolve(__dirname, '..', 'dist');

function assertZeroExternalAssets(html) {
  assert.equal(/<(?:script|link|img)[^>]+(?:src|href)=["']https?:\/\//i.test(html), false, 'found external http(s) asset');
  assert.equal(/@import\s+url\(["']?https?:\/\//i.test(html), false, 'found external CSS @import');
}

test('PM engine rebuilds graph from events, distinguishes observations vs preferences, and generates safe 0-CDN offline HTML graph', async () => {
  const work = mkdtempSync(join(tmpdir(), 'quceku-pm-graph-'));
  const qucekuHome = join(work, '.quceku');
  try {
    // Save two articles including XSS payload in title to verify safe escaping in HTML graph
    await saveLocalContent({
      stdinContent: '围绕体验分与退货归因建立每周复盘机制，先排查仓库破损和色差。',
      title: '退货归因方法 </script><script>alert("xss")</script>',
      tags: ['体验分', '退货归因'],
      category: '电商复盘',
      qucekuHome,
    });
    await saveLocalContent({
      stdinContent: '大促报品前先核对 SKU 毛利底线与体验分拖分项。',
      title: '大促报品核价清单',
      tags: ['体验分', 'SKU核价'],
      category: '电商复盘',
      qucekuHome,
    });

    // Add explicit preference
    savePreferences(
      {
        schema_version: '1.0.0',
        useful_topics: ['跨境独立站'],
        ignored_topics: ['批量混剪'],
        useful_brief_ids: [],
        ignored_brief_ids: [],
        saved_weapons: [],
        alt_directions: ['工具型内容'],
        updated_at: '2026-12-26T09:00:00+08:00',
      },
      qucekuHome,
    );

    // Run a built-in tool to generate a tool_run event
    await runDeclaredTool('roi-calculator', {
      input: { price: 120, cost: 45, feeRate: 0.05 },
      qucekuHome,
    });

    const graphRes = generateOfflineGraph({
      weeks: 12,
      outPath: join(work, 'my-graph.html'),
      qucekuHome,
    });

    assert.equal(graphRes.analysis.totals.articles, 2);
    assert.ok(graphRes.analysis.totals.observations >= 2);
    assert.ok(graphRes.analysis.totals.preferences >= 2);
    assert.equal(graphRes.analysis.totals.tools_run, 1);
    assert.ok(graphRes.analysis.accumulated_topics.some((t) => t.topic === '体验分'));
    assert.ok(graphRes.analysis.weekly_trends.length >= 2);

    assert.equal(existsSync(graphRes.archiveHtmlPath), true);
    assert.equal(existsSync(graphRes.outHtmlPath), true);

    const html = readFileSync(graphRes.outHtmlPath, 'utf8');
    assertZeroExternalAssets(html);
    assert.equal(html.includes('<svg viewBox="0 0 880 460"'), true);
    assert.equal(html.includes('alert("xss")'), false, 'raw XSS script must be escaped');
    assert.equal(html.includes('\\u003c/script\\u003e'), true, 'safeJsonForScript must escape closing script tag');
    assert.equal(html.includes('客观观察'), true);
    assert.equal(html.includes('显式偏好'), true);
    assert.equal(html.includes('仅作参考'), false, 'subtitle must not contain 仅作参考');
    assert.equal(html.includes('零外部 CDN'), false, 'footer must not contain 零外部 CDN');
    assert.equal(html.includes('paint-order: stroke'), true, 'SVG labels must use warm paper stroke halo');
    assert.equal(html.includes('.g-node:focus { outline: none; }'), true, 'SVG node focus must not draw rectangular outline');
    assert.equal(html.includes('.g-node:focus-visible circle'), true, 'keyboard focus must use circular ring');
    assert.equal(html.includes('条记录'), true, 'topic pills must display article + record counts');
    assert.equal(graphRes.analysis.accumulated_topics.some((t) => t.topic === 'script'), false, 'HTML tag names must be stripped from topics');
    const tiyanTopic = graphRes.analysis.accumulated_topics.find((t) => t.topic === '体验分');
    assert.ok(tiyanTopic && tiyanTopic.article_count >= 2, 'topic backed by articles must report accurate article_count >= 2');

    // Co-occurrence must be deduplicated per unique article (2 articles sharing 体验分 + 电商复盘 => weight 2, NOT 4!)
    const pairExt = graphRes.analysis.suggested_extensions.find(
      (s) =>
        (s.from_topic === '体验分' && s.related_topic === '电商复盘') ||
        (s.from_topic === '电商复盘' && s.related_topic === '体验分'),
    );
    assert.ok(pairExt, 'expected co-occurrence between 体验分 and 电商复盘');
    assert.equal(pairExt.weight, 2, `co-occurrence across 2 articles must be 2, not doubled: got ${pairExt.weight}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('PM v1 JSON import validates version, remaps conflicting IDs & superseded_by, marks private, and guards future schemaVersion', () => {
  const work = mkdtempSync(join(tmpdir(), 'quceku-pm-import-'));
  const qucekuHome = join(work, '.quceku');
  try {
    // Seed existing memory with id "m1" to trigger conflict remapping
    recordPmMemoryItem(
      {
        id: 'm1',
        kind: 'observation',
        title: '原有本地观察',
        content: '这是原本已存在的记录。',
        topics: ['原有主题'],
      },
      qucekuHome,
    );

    // Reject invalid format_version
    const badFile = join(work, 'bad-pm.json');
    writeFileSync(badFile, JSON.stringify({ format_version: 2, memories: [] }), 'utf8');
    assert.throws(() => importPmJsonFile(badFile, qucekuHome), /format_version === 1/);

    // Valid import with conflicting id m1 and superseded_by pointing to m2 -> m1
    const importFile = join(work, 'import-pm.json');
    writeFileSync(
      importFile,
      JSON.stringify({
        format_version: 1,
        projects: [{ id: 'p1', name: '知识整理', evilField: 'strip-me' }],
        sources: [{ id: 's1', type: 'library', ref: 'art_demo', title: '参考来源' }],
        memories: [
          {
            id: 'm1',
            kind: 'observation',
            privacy: 'public', // must be forced to private!
            title: '导入的新版记录',
            content: '取代旧记录的新结论。',
            topics: ['增长方法'],
            project_id: 'p1',
            source_id: 's1',
            __proto__: { polluted: true },
          },
          {
            id: 'm2',
            kind: 'preference',
            privacy: 'public',
            title: '导入的旧版偏好',
            content: '旧偏好被 m1 取代。',
            topics: ['增长方法'],
            project_id: 'p1',
            superseded_by: 'm1',
          },
        ],
      }),
      'utf8',
    );

    const imp = importPmJsonFile(importFile, qucekuHome);
    assert.equal(imp.imported_projects, 1);
    assert.equal(imp.imported_sources, 1);
    assert.equal(imp.imported_memories, 2);
    assert.ok(imp.remapped_ids.m1, 'conflicting ID m1 must be remapped');
    assert.notEqual(imp.remapped_ids.m1, 'm1');

    const store = readPmMemories(qucekuHome);
    const importedM2 = store.memories.find((m) => m.id === 'm2');
    assert.ok(importedM2);
    assert.equal(importedM2.superseded_by, imp.remapped_ids.m1, 'superseded_by must follow remapped ID');
    assert.equal(importedM2.privacy, 'private', 'imported memories must default to private');
    const remappedM1 = store.memories.find((m) => m.id === imp.remapped_ids.m1);
    assert.ok(remappedM1);
    assert.equal(remappedM1.privacy, 'private');

    // Export JSON & MD
    const expJson = exportPmData({ format: 'json', qucekuHome });
    const parsedExp = JSON.parse(expJson.content);
    assert.equal(parsedExp.subset, 'quceku-pm-v1');
    assert.equal(parsedExp.format_version, 1);

    const expMd = exportPmData({ format: 'md', qucekuHome });
    assert.equal(expMd.content.includes('quceku-pm-v1'), true);

    // Future schemaVersion guard: refuse overwrite if memories.json has schema_version > 1
    const pmPaths = getPmStorePaths(qucekuHome);
    const futurePayload = JSON.stringify({
      schema_version: 99,
      format_version: 99,
      subset: 'quceku-pm-v1',
      updated_at: '2026-12-26T00:00:00+08:00',
      projects: [],
      sources: [],
      memories: [],
    });
    writeFileSync(pmPaths.memoriesFile, futurePayload, 'utf8');
    assert.throws(
      () =>
        recordPmMemoryItem(
          { kind: 'observation', title: '不应覆盖', content: 'x', topics: ['t'] },
          qucekuHome,
        ),
      /更高版本/,
    );
    assert.equal(readFileSync(pmPaths.memoriesFile, 'utf8'), futurePayload);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('sentinel checks: opt-in PM bridge refuses port 8765 and PersonalMemoryData, and dist has zero active access to them', () => {
  // Default OFF
  const off = validateOptInPmBridge({});
  assert.equal(off.enabled, false);
  assert.equal(off.fallbackToLocal, true);

  // Explicit opt-in targeting 8765 -> immediately refused
  const port8765 = validateOptInPmBridge({ optIn: true, bridgeUrl: 'http://127.0.0.1:8765/api' });
  assert.equal(port8765.enabled, false);
  assert.equal(port8765.rejected, true);
  assert.equal(port8765.fallbackToLocal, true);

  // Explicit opt-in referencing PersonalMemoryData or PersonalMemoryShare -> immediately refused
  const pmData = validateOptInPmBridge({ optIn: true, bridgeUrl: 'file:///D:/document/codex/PersonalMemoryData' });
  assert.equal(pmData.rejected, true);
  const pmShare = validateOptInPmBridge({ optIn: true, bridgeUrl: 'http://127.0.0.1:9123/PersonalMemoryShare/Data' });
  assert.equal(pmShare.rejected, true);

  // Non-8765 explicit endpoint passes validation
  const customOk = validateOptInPmBridge({ optIn: true, bridgeUrl: 'http://127.0.0.1:9444/readonly' });
  assert.equal(customOk.enabled, true);
  assert.equal(customOk.rejected, false);

  // Static sentinel check over compiled dist/ files: no hardcoded 127.0.0.1:8765 connection anywhere
  const jsFiles = [];
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) jsFiles.push(full);
    }
  };
  walk(distDir);
  for (const f of jsFiles) {
    const code = readFileSync(f, 'utf8');
    assert.equal(code.includes('127.0.0.1:8765'), false, `dist file must not reference 127.0.0.1:8765: ${f}`);
    assert.equal(code.includes('localhost:8765'), false, `dist file must not reference localhost:8765: ${f}`);
    assert.equal(code.includes('D:/document/codex/PersonalMemoryData'), false, `dist file must not reference external PM path: ${f}`);
  }
});

test('tools-whitelist runs all 5 built-in tools, rejects unconfirmed tools, and blocks shell injection', async () => {
  const work = mkdtempSync(join(tmpdir(), 'quceku-tools-'));
  const qucekuHome = join(work, '.quceku');
  try {
    // Built-in 5 pure-compute tools
    const roi = await runDeclaredTool('roi-calculator', {
      input: { price: 100, cost: 40, feeRate: 0.05, commissionRate: 0.1, shipping: 5 },
      qucekuHome,
    });
    assert.equal(roi.ok, true);
    assert.equal(roi.result.unit_net_margin, 40);

    const margin = await runDeclaredTool('sku-margin', {
      input: { sku: 'S1', price: 48, cost: 35, feeRate: 0.05, commissionRate: 0.15, freightInsurance: 3, returnLoss: 4, packaging: 3, minPrice: 52 },
      qucekuHome,
    });
    assert.equal(margin.ok, true);
    assert.equal(margin.result.price_break, true);
    assert.equal(margin.result.loss_making, true);

    const clear = await runDeclaredTool('clearance', {
      input: { stock: 200, unitCost: 25, retailPrice: 60 },
      qucekuHome,
    });
    assert.equal(clear.ok, true);
    assert.equal(clear.result.plans.length, 3);

    const cleaned = await runDeclaredTool('table-cleaner', {
      input: { text: 'SKU，价格\nA1，１００\nA1，１００\n\nB2，２００' },
      qucekuHome,
    });
    assert.equal(cleaned.ok, true);
    assert.equal(cleaned.result.duplicates_removed, 1);
    assert.equal(cleaned.result.output_rows, 3);

    const inspected = await runDeclaredTool('text-inspector', {
      input: { text: '这是一段电商复盘笔记，联系人电话 13800138000 请注意脱敏。' },
      qucekuHome,
    });
    assert.equal(inspected.ok, true);
    assert.equal(inspected.result.has_pii_warning, true);

    // Unconfirmed external tool -> MUST be refused
    allowLocalTool({
      name: 'node-unconfirmed',
      command: process.execPath,
      allowedArgsPattern: '^--version$',
      confirm: false,
      qucekuHome,
    });
    const unconfRes = await runDeclaredTool('node-unconfirmed', { args: ['--version'], qucekuHome });
    assert.equal(unconfRes.ok, false);
    assert.equal(unconfRes.error.includes('confirmedByUser'), true);

    // Confirmed external tool -> succeeds on valid arg, rejects shell injection & mismatched args
    allowLocalTool({
      name: 'node-ver',
      command: process.execPath,
      allowedArgsPattern: '^--version$',
      confirm: true,
      readOnly: true,
      qucekuHome,
    });
    const okRun = await runDeclaredTool('node-ver', { args: ['--version'], qucekuHome });
    assert.equal(okRun.ok, true);
    assert.equal(okRun.stdout.trim().startsWith('v'), true);

    const inject1 = await runDeclaredTool('node-ver', { args: ['--version; echo pwned'], qucekuHome });
    assert.equal(inject1.ok, false);
    assert.equal(inject1.error.includes('Shell 注入'), true);

    const inject2 = await runDeclaredTool('node-ver', { args: ['-e', 'console.log(1)'], qucekuHome });
    assert.equal(inject2.ok, false);

    // Rebuild graph to ensure tool_run events are recorded
    const analysis = rebuildGraphAnalysis({ qucekuHome });
    assert.ok(analysis.totals.tools_run >= 6);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('Security P0-4/P0-5/P1-1: corrupt PM fail-closed, invalid schema version, batch duplicate import, lock owner check, and tampered whitelist runtime validation', async () => {
  const work = mkdtempSync(join(tmpdir(), 'quceku-pm-sec-'));
  const qucekuHome = join(work, '.quceku');
  try {
    const archive = ensureArchive(qucekuHome);
    const pmPaths = getPmStorePaths(qucekuHome);

    // P1-1: Same-batch duplicate IDs in pm import deduplicate exact duplicates and remap conflicting duplicates cleanly
    const dupImportFile = join(work, 'dup-batch.json');
    writeFileSync(
      dupImportFile,
      JSON.stringify({
        format_version: 1,
        sources: [
          { id: 's1', type: 'library', ref: 'art_20261226_aaaa1111', title: '关联文章A' },
          { id: 's1', type: 'library', ref: 'art_20261226_aaaa1111', title: '关联文章A' },
        ],
        memories: [
          { id: 'dup1', kind: 'observation', title: '记录一', content: '同批重复内容', topics: ['货盘优化'], source_id: 's1' },
          { id: 'dup1', kind: 'observation', title: '记录一', content: '同批重复内容', topics: ['货盘优化'], source_id: 's1' },
          { id: 'dup1', kind: 'observation', title: '记录二', content: '同批同ID不同内容', topics: ['货盘优化'], source_id: 's1' },
        ],
      }),
      'utf8',
    );
    const dupRes = importPmJsonFile(dupImportFile, qucekuHome);
    assert.equal(dupRes.imported_sources, 1, 'exact duplicate source in same batch must be deduplicated');
    assert.equal(dupRes.imported_memories, 2, 'exact duplicate memory deduplicated while distinct content remapped');
    const graphAfterDup = rebuildGraphAnalysis({ qucekuHome });
    const huopan = graphAfterDup.accumulated_topics.find((t) => t.topic === '货盘优化');
    assert.ok(huopan && huopan.article_count === 1 && huopan.memory_count === 2, 'source_id backlink must map library ref to article_count=1 without contradiction');

    // P1-1: Lock ownership & live-PID check — expired lock held by live PID MUST NOT be deleted; dead PID lock IS reclaimed
    const testLockPath = join(work, 'owner-test.lock');
    withFileLock(testLockPath, () => {
      writeFileSync(testLockPath, 'other-process:foreign-token', 'utf8');
    });
    assert.equal(existsSync(testLockPath), true, 'must not delete lock owned by another token');
    rmSync(testLockPath, { force: true });

    const liveLockPath = join(work, 'live-pid.lock');
    writeFileSync(liveLockPath, `${process.pid}:1000:live-token`, 'utf8');
    const oldDate = new Date(Date.now() - 60_000);
    utimesSync(liveLockPath, oldDate, oldDate);
    assert.throws(
      () => withFileLock(liveLockPath, () => 'should-not-run', { staleMs: 1000, maxAttempts: 2, retryDelayMs: 5 }),
      /无法获取本机文件写锁/,
    );
    assert.equal(existsSync(liveLockPath), true, 'expired lock held by live PID must remain untouched');
    rmSync(liveLockPath, { force: true });

    const deadLockPath = join(work, 'dead-pid.lock');
    writeFileSync(deadLockPath, '99999999:1000:dead-token', 'utf8');
    utimesSync(deadLockPath, oldDate, oldDate);
    const reclaimed = withFileLock(deadLockPath, () => 'reclaimed-ok', { staleMs: 1000, maxAttempts: 3, retryDelayMs: 5 });
    assert.equal(reclaimed, 'reclaimed-ok');

    // P1-1: Non-numeric / unknown schema_version MUST be rejected
    writeFileSync(pmPaths.memoriesFile, JSON.stringify({ schema_version: '1', format_version: 1, projects: [], sources: [], memories: [] }), 'utf8');
    assert.throws(() => readPmMemories(qucekuHome), /版本号/);

    // P0-2 (round 2 & 3): JSON null root & non-array memories MUST fail closed across read, record, AND savePmMemories
    const validEmptyStore = {
      schema_version: 1,
      format_version: 1,
      subset: 'quceku-pm-v1',
      updated_at: '2026-12-26T00:00:00+08:00',
      projects: [],
      sources: [],
      memories: [],
    };
    writeFileSync(pmPaths.memoriesFile, 'null', 'utf8');
    assert.throws(() => readPmMemories(qucekuHome), /格式已损坏|结构异常/);
    assert.throws(() => recordPmMemoryItem({ kind: 'observation', title: 'x', content: 'y', topics: ['z'] }, qucekuHome), /格式已损坏|结构异常/);
    assert.throws(() => savePmMemories(validEmptyStore, qucekuHome), /格式已损坏|结构异常/);
    assert.equal(readFileSync(pmPaths.memoriesFile, 'utf8'), 'null');

    const badMemStruct = JSON.stringify({ schema_version: 1, format_version: 1, projects: [], sources: [], memories: 'not-an-array' });
    writeFileSync(pmPaths.memoriesFile, badMemStruct, 'utf8');
    assert.throws(() => readPmMemories(qucekuHome), /结构异常/);
    assert.throws(() => recordPmMemoryItem({ kind: 'observation', title: 'x', content: 'y', topics: ['z'] }, qucekuHome), /结构异常/);
    assert.throws(() => savePmMemories(validEmptyStore, qucekuHome), /结构异常/);
    assert.equal(readFileSync(pmPaths.memoriesFile, 'utf8'), badMemStruct);

    // P0-2 (round 3): saveConfig MUST fail closed on null root and non-array local_folders without overwriting
    const origConfigText = readFileSync(archive.configFile, 'utf8');
    writeFileSync(archive.configFile, 'null', 'utf8');
    assert.throws(() => saveConfig({ default_view: '测试视图' }, qucekuHome), /结构异常/);
    assert.equal(readFileSync(archive.configFile, 'utf8'), 'null', 'null config.json must not be overwritten');

    const badConfigStruct = JSON.stringify({ schema_version: '1.0.0', local_folders: 'not-an-array' });
    writeFileSync(archive.configFile, badConfigStruct, 'utf8');
    assert.throws(() => saveConfig({ default_view: '测试视图' }, qucekuHome), /local_folders 必须为数组/);
    assert.equal(readFileSync(archive.configFile, 'utf8'), badConfigStruct, 'invalid local_folders config.json must not be overwritten');
    writeFileSync(archive.configFile, origConfigText, 'utf8');

    // Round 4: saveConfig & ensureArchive MUST NOT write default config.json before acquiring .config.lock
    const freshHome = join(work, '.quceku-fresh-lock-test');
    const freshConfigFile = join(freshHome, 'config.json');
    const freshConfigLock = join(freshHome, '.config.lock');
    mkdirSync(freshHome, { recursive: true });
    writeFileSync(freshConfigLock, `${process.pid}:${Date.now()}:held-lock`, 'utf8');
    assert.throws(() => saveConfig({ default_view: '锁定中不应写入' }, freshHome), /无法获取本机文件写锁/);
    assert.equal(existsSync(freshConfigFile), false, 'saveConfig must not create config.json while .config.lock is held');
    assert.throws(() => ensureArchive(freshHome), /无法获取本机文件写锁/);
    assert.equal(existsSync(freshConfigFile), false, 'ensureArchive must not create config.json while .config.lock is held');
    rmSync(freshConfigLock, { force: true });
    const initializedCfg = saveConfig({ default_view: '首次锁内初始化视图' }, freshHome);
    assert.equal(initializedCfg.default_view, '首次锁内初始化视图');
    assert.equal(JSON.parse(readFileSync(freshConfigFile, 'utf8')).default_view, '首次锁内初始化视图');

    // P0-4: Corrupted memories.json MUST fail closed and NEVER be overwritten
    writeFileSync(pmPaths.memoriesFile, '{broken-json', 'utf8');
    assert.throws(() => readPmMemories(qucekuHome), /JSON 已损坏/);
    assert.throws(() => recordPmMemoryItem({ kind: 'observation', title: 'x', content: 'y', topics: ['z'] }, qucekuHome), /JSON 已损坏/);
    assert.equal(readFileSync(pmPaths.memoriesFile, 'utf8'), '{broken-json');

    // P0-5 & P0-3 (round 2): Tampered tools-whitelist.json runtime checks + failure-branch stderr/error byte cap
    const noisyScript = join(work, 'noisy-fail.mjs');
    writeFileSync(noisyScript, "process.stderr.write('X'.repeat(20000)); process.exit(1);\n", 'utf8');
    writeFileSync(
      archive.toolsWhitelistFile,
      JSON.stringify({
        schema_version: '1.0.0',
        updated_at: '2026-12-26T00:00:00+08:00',
        tools: [
          { name: 'no-pat', command: process.execPath, confirmedByUser: true, readOnly: true },
          { name: 'unc-tool', command: '\\\\evil-host\\share\\tool.exe', allowedArgsPattern: '^--ok$', confirmedByUser: true, readOnly: true },
          { name: 'unanchored', command: process.execPath, allowedArgsPattern: '--version', confirmedByUser: true, readOnly: true },
          { name: 'noisy-fail', command: process.execPath, allowedArgsPattern: '^.+noisy-fail\\.mjs$', confirmedByUser: true, readOnly: true, maxOutputBytes: 4096 },
        ],
      }),
      'utf8',
    );
    const noPat = await runDeclaredTool('no-pat', { args: ['--version'], qucekuHome });
    assert.equal(noPat.ok, false);
    assert.equal(Boolean(noPat.error?.includes('allowedArgsPattern')), true);

    const uncTool = await runDeclaredTool('unc-tool', { args: ['--ok'], qucekuHome });
    assert.equal(uncTool.ok, false);
    assert.equal(Boolean(uncTool.error?.includes('UNC')), true);

    // Per-argument full-string match must reject smuggled extra arg even when pattern lacks ^...$
    const smuggled1 = await runDeclaredTool('unanchored', { args: ['--version', '-e', 'console.log(1)'], qucekuHome });
    assert.equal(smuggled1.ok, false);
    const smuggled2 = await runDeclaredTool('unanchored', { args: ['--version -e 1'], qucekuHome });
    assert.equal(smuggled2.ok, false);

    // Failure branch MUST cap error & stderr bytes strictly within maxStderrBytes (<= 4096)
    const noisyFailRes = await runDeclaredTool('noisy-fail', { args: [noisyScript], qucekuHome });
    assert.equal(noisyFailRes.ok, false);
    assert.equal(noisyFailRes.truncated, true);
    assert.ok(Buffer.byteLength(noisyFailRes.error || '', 'utf8') <= 4096, `error exceeded cap: ${Buffer.byteLength(noisyFailRes.error || '', 'utf8')}`);
    assert.ok(Buffer.byteLength(noisyFailRes.stderr || '', 'utf8') <= 4096, `stderr exceeded cap: ${Buffer.byteLength(noisyFailRes.stderr || '', 'utf8')}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
