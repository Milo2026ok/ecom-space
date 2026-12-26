import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureArchive, saveAuth } from '../dist/archive.js';
import { addLocalFolder } from '../dist/library.js';
import { buildMcpConfigSnippet } from '../dist/mcp.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const cliBin = resolve(__dirname, '..', 'bin', 'quceku.mjs');

function runMcpSession(requests, envOverrides) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [cliBin, 'mcp'], {
      env: { ...process.env, ...envOverrides },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdoutRaw = '';
    let stderrRaw = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdoutRaw += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderrRaw += chunk;
    });
    child.on('error', rejectPromise);
    child.on('close', (code) => {
      resolvePromise({ code, stdoutRaw, stderrRaw });
    });

    for (const req of requests) {
      child.stdin.write(`${JSON.stringify(req)}\n`);
    }
    child.stdin.end();
  });
}

test('quceku mcp stdio server handles full JSON-RPC lifecycle, all 6 tools, boundary guards, and zero stdout pollution', async () => {
  const work = mkdtempSync(join(tmpdir(), 'quceku-mcp-e2e-'));
  const qucekuHome = join(work, '.quceku');
  const notesDir = join(work, 'authorized-notes');
  const outsideDir = join(work, 'outside');
  mkdirSync(notesDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  try {
    const paths = ensureArchive(qucekuHome);
    saveAuth(
      {
        token: 'tok_super_secret_do_not_expose',
        token_type: 'Bearer',
        api_base_url: 'https://cli.quceku.app',
        tier: 'pro',
        tail: '****7788',
        expires_at: null,
      },
      qucekuHome,
    );

    const authNotePath = join(notesDir, 'ops-method.md');
    writeFileSync(authNotePath, '# 授权目录复盘\n\n这是一篇放在本机授权目录中的深度方法笔记。', 'utf8');

    const outsideSecretPath = join(outsideDir, 'outside-secret.md');
    writeFileSync(outsideSecretPath, '# 越界机密\n\n绝不能被 MCP 读取。', 'utf8');

    let symlinkPath = null;
    try {
      const candidate = join(notesDir, 'symlink-escape.md');
      symlinkSync(outsideSecretPath, candidate);
      symlinkPath = candidate;
    } catch {
      // Non-elevated Windows may disallow symlinks; we still test traversal + outside path + auth.json
    }

    addLocalFolder(notesDir, { label: '授权笔记', qucekuHome });

    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: { name: 'test' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'ping' },
      { jsonrpc: '2.0', id: 3, method: 'tools/list' },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'quceku_save_local_note',
          arguments: {
            title: '推广核账与毛利沉淀',
            content: '## 核心要点\n\n推广投产核账要区分实时花费和退费返还，先保毛利底线。',
            tags: ['推广核账', '毛利'],
            category: '实战笔记',
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'quceku_search_library',
          arguments: { query: '复盘', source: 'all' },
        },
      },
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'quceku_read_article',
          arguments: { path: authNotePath, offset: 0, limit: 500 },
        },
      },
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'quceku_read_article',
          arguments: { path: join(notesDir, '..', '.quceku', 'auth.json') },
        },
      },
      {
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: {
          name: 'quceku_read_article',
          arguments: { path: paths.authFile },
        },
      },
      {
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: {
          name: 'quceku_read_article',
          arguments: { path: outsideSecretPath },
        },
      },
      {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'quceku_query_graph',
          arguments: { weeks: 12 },
        },
      },
      {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: {
          name: 'quceku_list_tools',
          arguments: {},
        },
      },
      {
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: {
          name: 'quceku_run_tool',
          arguments: {
            name: 'roi-calculator',
            input: { price: 100, cost: 40, feeRate: 0.05, commissionRate: 0.1, shipping: 5 },
          },
        },
      },
      { jsonrpc: '2.0', id: 13, method: 'resources/list' },
      { jsonrpc: '2.0', id: 14, method: 'resources/read', params: { uri: 'quceku://library/index' } },
      {
        jsonrpc: '2.0',
        id: 16,
        method: 'tools/call',
        params: { name: 'quceku_read_article', arguments: { path: '\\\\evil-host\\share\\secret.md' } },
      },
      {
        jsonrpc: '2.0',
        id: 17,
        method: 'resources/read',
        params: { uri: 'quceku://library/../../auth.json' },
      },
      {
        jsonrpc: '2.0',
        id: 18,
        method: 'resources/read',
        params: { uri: 'quceku://library/\\\\evil-host\\share\\x' },
      },
      ...(symlinkPath
        ? [
            {
              jsonrpc: '2.0',
              id: 15,
              method: 'tools/call',
              params: { name: 'quceku_read_article', arguments: { path: symlinkPath } },
            },
          ]
        : []),
    ];

    const session = await runMcpSession(requests, {
      HOME: work,
      USERPROFILE: work,
      QUCEKU_HOME: qucekuHome,
    });

    assert.equal(session.code, 0, `mcp process exited with ${session.code}, stderr: ${session.stderrRaw}`);
    // Diagnostics go strictly to stderr, never stdout
    assert.equal(session.stderrRaw.includes('[quceku-mcp]'), true);

    const lines = session.stdoutRaw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const expectedCount = symlinkPath ? 18 : 17;
    assert.equal(lines.length, expectedCount, `expected ${expectedCount} JSON-RPC lines, got ${lines.length}`);

    // Zero stdout pollution: every line MUST parse as valid JSON-RPC 2.0
    const byId = new Map();
    for (const line of lines) {
      const obj = JSON.parse(line);
      assert.equal(obj.jsonrpc, '2.0');
      byId.set(obj.id, obj);
    }

    // 1. initialize
    assert.equal(byId.get(1).result.serverInfo.name, 'quceku-mcp');
    // 2. ping
    assert.deepEqual(byId.get(2).result, {});
    // 3. tools/list -> exact 6 tools
    const toolNames = byId.get(3).result.tools.map((t) => t.name);
    assert.deepEqual(toolNames, [
      'quceku_search_library',
      'quceku_read_article',
      'quceku_save_local_note',
      'quceku_query_graph',
      'quceku_list_tools',
      'quceku_run_tool',
    ]);

    // 4. save_local_note
    const savedNote = JSON.parse(byId.get(4).result.content[0].text);
    assert.ok(savedNote.id.startsWith('art_'));

    // 5. search_library finds authorized folder doc
    const searchRes = JSON.parse(byId.get(5).result.content[0].text);
    assert.ok(searchRes.count >= 1);
    assert.equal(searchRes.hits.some((h) => h.title === '授权目录复盘'), true);

    // 6. read_article authorized folder succeeds
    const readOk = JSON.parse(byId.get(6).result.content[0].text);
    assert.equal(readOk.ok, true);
    assert.equal(readOk.content.includes('深度方法笔记'), true);

    // 7, 8, 9. Path traversal, auth.json, and outside path MUST be rejected
    assert.equal(byId.get(7).result.isError, true);
    assert.equal(byId.get(8).result.isError, true);
    assert.equal(byId.get(9).result.isError, true);
    assert.equal(session.stdoutRaw.includes('tok_super_secret_do_not_expose'), false);
    assert.equal(session.stdoutRaw.includes('绝不能被 MCP 读取'), false);

    if (symlinkPath) {
      assert.equal(byId.get(15).result.isError, true);
    }

    // 10. query_graph
    const graphRes = JSON.parse(byId.get(10).result.content[0].text);
    assert.equal(graphRes.totals.articles, 1);
    assert.ok(graphRes.accumulated_topics.length >= 1);

    // 11. list_tools
    const listToolsRes = JSON.parse(byId.get(11).result.content[0].text);
    assert.equal(listToolsRes.builtin.length, 5);

    // 12. run_tool roi-calculator (100 - 40 - 5 - 10 - 5 = 40 -> 40% margin -> breakeven ROI 2.5)
    const runToolRes = JSON.parse(byId.get(12).result.content[0].text);
    assert.equal(runToolRes.ok, true);
    assert.equal(runToolRes.result.unit_net_margin, 40);
    assert.equal(runToolRes.result.breakeven_roi, 2.5);

    // 13 & 14. resources
    assert.ok(byId.get(13).result.resources.some((r) => r.uri === 'quceku://library/index'));
    const resRead = JSON.parse(byId.get(14).result.contents[0].text);
    assert.equal(resRead.count, 1);

    // 16, 17, 18. Security P0-3: UNC path & traversal URIs rejected across tools/call and resources/read
    assert.equal(byId.get(16).result.isError, true);
    assert.ok(byId.get(17).error && byId.get(17).error.code === -32002);
    assert.ok(byId.get(18).error && byId.get(18).error.code === -32002);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('quceku mcp --print-config builds valid configs for all 5 targets', () => {
  for (const target of ['workbuddy', 'doubao', 'qwen', 'claude', 'codex']) {
    const cfg = buildMcpConfigSnippet(target);
    assert.equal(cfg.target, target);
    const json = JSON.stringify(cfg);
    assert.equal(json.includes('quceku'), true);
    assert.equal(json.includes('mcp'), true);
  }
});
