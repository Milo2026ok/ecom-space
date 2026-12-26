import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureArchive, saveAuth } from '../dist/archive.js';
import { installSkills, runDoctor } from '../dist/installer.js';

function withTempEnv(fn) {
  const tempHome = mkdtempSync(join(tmpdir(), 'quceku-install-'));
  const qucekuHome = join(tempHome, '.quceku');
  const prevHome = process.env.HOME;
  const prevUserProfile = process.env.USERPROFILE;
  const prevQucekuHome = process.env.QUCEKU_HOME;
  process.env.HOME = tempHome;
  process.env.USERPROFILE = tempHome;
  process.env.QUCEKU_HOME = qucekuHome;
  try {
    return fn({ tempHome, qucekuHome });
  } finally {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevUserProfile;
    if (prevQucekuHome === undefined) delete process.env.QUCEKU_HOME;
    else process.env.QUCEKU_HOME = prevQucekuHome;
    rmSync(tempHome, { recursive: true, force: true });
  }
}

test('install writes all 7 skills to workbuddy, doubao, qwen, and claude targets in isolated HOME', () => {
  withTempEnv(({ tempHome, qucekuHome }) => {
    const res = installSkills('all', { homeDir: tempHome, qucekuHome });
    assert.equal(res.results.length, 4);

    const expectedDirs = [
      join(tempHome, '.codebuddy', 'skills'),
      join(tempHome, '.agents', 'skills'),
      join(tempHome, '.qwenworkcn', 'skills'),
      join(tempHome, '.claude', 'skills'),
    ];
    for (const dir of expectedDirs) {
      assert.equal(existsSync(join(dir, 'quceku', 'SKILL.md')), true, `missing quceku in ${dir}`);
      assert.equal(existsSync(join(dir, 'quceku-brief', 'SKILL.md')), true);
      assert.equal(existsSync(join(dir, 'quceku-ops-board', 'SKILL.md')), true);
      assert.equal(existsSync(join(dir, 'quceku-sku-margin', 'SKILL.md')), true);
      assert.equal(existsSync(join(dir, 'quceku-return-pxi', 'SKILL.md')), true);
      assert.equal(existsSync(join(dir, 'quceku-library', 'SKILL.md')), true);
      assert.equal(existsSync(join(dir, 'quceku-graph', 'SKILL.md')), true);
    }

    saveAuth(
      {
        token: 'tok_short_lived_secret',
        token_type: 'Bearer',
        api_base_url: 'http://127.0.0.1:9999',
        tier: 'pro-annual',
        key_tail: '****9A2B',
        expires_at: new Date(Date.now() + 86400000).toISOString(),
      },
      qucekuHome,
    );

    const doctor = runDoctor({ homeDir: tempHome, qucekuHome });
    assert.equal(doctor.archive_healthy, true);
    assert.equal(doctor.node_ok, true);
    assert.equal(doctor.pro_auth.logged_in, true);
    assert.equal(doctor.pro_auth.key_tail, '****9A2B');
    assert.equal(JSON.stringify(doctor).includes('tok_short_lived_secret'), false);
    for (const t of doctor.targets) {
      assert.equal(t.installed_count, 7);
    }
  });
});

test('reinstall/upgrade never overwrites ~/.quceku/profile/, snapshots/, library/, or pm/', () => {
  withTempEnv(({ tempHome, qucekuHome }) => {
    const paths = ensureArchive(qucekuHome);
    const customThreshold = JSON.stringify({
      schema_version: '1.0.0',
      min_margin_rate: 0.28,
      max_return_rate: 0.11,
      min_pxi_score: 4.82,
      sku_min_price: { 'HM-1001': 215 },
      updated_at: '2026-12-25T00:00:00.000Z',
    });
    writeFileSync(paths.thresholdsFile, customThreshold, 'utf8');
    const snapFile = join(paths.snapshotsDir, 'keep-me.html');
    writeFileSync(snapFile, '<html><body>历史快照不可覆盖</body></html>', 'utf8');
    const libIndex = JSON.stringify({ schema_version: '1.0.0', updated_at: '2026-12-26T00:00:00+08:00', items: [{ id: 'keep-art' }] });
    writeFileSync(paths.libraryIndexFile, libIndex, 'utf8');
    const pmEventsFile = join(paths.pmStoreDir, 'events.jsonl');
    writeFileSync(pmEventsFile, '{"id":"evt_keep","type":"note_saved"}\n', 'utf8');

    installSkills('all', { homeDir: tempHome, qucekuHome });
    installSkills('workbuddy', { homeDir: tempHome, qucekuHome });

    assert.equal(readFileSync(paths.thresholdsFile, 'utf8'), customThreshold);
    assert.equal(existsSync(snapFile), true);
    assert.equal(readFileSync(snapFile, 'utf8').includes('历史快照不可覆盖'), true);
    assert.equal(readFileSync(paths.libraryIndexFile, 'utf8'), libIndex);
    assert.equal(readFileSync(pmEventsFile, 'utf8').includes('evt_keep'), true);
  });
});
