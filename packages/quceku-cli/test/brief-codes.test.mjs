import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatCodeResponse, loadBriefs, parseBriefFeedPayload, resolveCodeEntry } from '../dist/brief.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoPublicBriefs = resolve(__dirname, '..', '..', '..', 'public', 'data', 'briefs.json');

test('brief loads offline fallback and filters ignored topics persistently', async () => {
  const work = mkdtempSync(join(tmpdir(), 'quceku-brief-'));
  const qucekuHome = join(work, '.quceku');
  try {
    const initial = await loadBriefs({ qucekuHome });
    assert.equal(initial.offline_fallback, true);
    assert.ok(initial.items.length >= 3);

    const afterIgnore = await loadBriefs({ ignore: '批量混剪', qucekuHome });
    assert.equal(afterIgnore.filtered_out_count, 1);
    assert.equal(afterIgnore.items.some((i) => i.topic === '批量混剪'), false);

    const afterUseful = await loadBriefs({ useful: '体验分PXI', qucekuHome });
    assert.ok(afterUseful.feedback_saved.includes('体验分PXI'));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('3-digit codes 108-114 resolve with two zero-friction options', () => {
  for (const code of ['108', '109', '110', '111', '112', '113', '114']) {
    const entry = resolveCodeEntry(code);
    assert.ok(entry, `missing code ${code}`);
    const text = formatCodeResponse(entry);
    assert.equal(text.includes(`收到暗号 ${code}`), true);
    assert.equal(text.includes('1)'), true);
    assert.equal(text.includes('2)'), true);
  }
});

test('brief parses both top-level JSON array (public/data/briefs.json) and { items: [...] } object formats', async () => {
  const work = mkdtempSync(join(tmpdir(), 'quceku-brief-dual-'));
  const qucekuHome = join(work, '.quceku');
  try {
    // 1. Top-level array format (real public/data/briefs.json)
    const fromArray = await loadBriefs({ source: repoPublicBriefs, qucekuHome });
    assert.equal(fromArray.offline_fallback, false);
    assert.ok(fromArray.items.length >= 3);
    assert.equal(fromArray.items.some((i) => i.level === 'act'), true);
    assert.equal(fromArray.items.every((i) => Boolean(i.id && i.title && i.topic && i.action)), true);

    // 2. Object { items: [...] } format
    const objFile = join(work, 'briefs-object.json');
    writeFileSync(
      objFile,
      JSON.stringify({
        schema_version: '2.0.0',
        updated_at: '2026-12-26T09:00:00+08:00',
        items: [
          {
            id: 'b-obj-1',
            date: '2026-12-26',
            level: 'act',
            level_label: '🔴 立刻可用',
            topic: '毛利核查',
            title: '对象格式内参测试条',
            summary: '用于验证对象格式向后兼容。',
            action: '检查核心 SKU 毛利。',
          },
        ],
      }),
      'utf8',
    );
    const fromObj = await loadBriefs({ source: objFile, qucekuHome });
    assert.equal(fromObj.offline_fallback, false);
    assert.equal(fromObj.items.length, 1);
    assert.equal(fromObj.items[0].id, 'b-obj-1');
    assert.equal(parseBriefFeedPayload({ bad: true }), null);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
