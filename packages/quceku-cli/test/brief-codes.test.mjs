import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatCodeResponse, loadBriefs, resolveCodeEntry } from '../dist/brief.js';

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
