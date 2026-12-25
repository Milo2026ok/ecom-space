import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureArchive, readAuth } from '../dist/archive.js';
import { fetchProStatus, loginWithCode, pullProWeapon, syncProManifest } from '../dist/pro-client.js';

function startMockServer() {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const authHeader = req.headers.authorization || '';
      if (req.method === 'POST' && req.url === '/v1/auth/login') {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
          const body = JSON.parse(raw || '{}');
          if (body.code === 'VALID-PRO-KEY-8899') {
            res.writeHead(200);
            res.end(
              JSON.stringify({
                token: 'bearer_short_token_ok',
                tier: 'pro-annual',
                key_tail: '****8899',
                expires_at: '2027-12-25T00:00:00.000Z',
              }),
            );
          } else {
            res.writeHead(401);
            res.end(JSON.stringify({ error: '卡密已过期或已撤销' }));
          }
        });
        return;
      }

      if (authHeader !== 'Bearer bearer_short_token_ok') {
        res.writeHead(401);
        res.end(JSON.stringify({ error: 'token expired or revoked' }));
        return;
      }

      if (req.method === 'GET' && req.url === '/v1/auth/status') {
        res.writeHead(200);
        res.end(JSON.stringify({ tier: 'pro-annual', expires_at: '2027-12-25T00:00:00.000Z', active: true }));
        return;
      }
      if (req.method === 'GET' && req.url === '/v1/pro/manifest') {
        res.writeHead(200);
        res.end(JSON.stringify({ weapons: [{ id: 'ops-board-pro', version: '1.1.0' }] }));
        return;
      }
      if (req.method === 'GET' && req.url === '/v1/pro/download/ops-board-pro') {
        res.writeHead(200, { 'content-type': 'text/markdown' });
        res.end('# ops-board-pro\n已鉴权下载内容\n');
        return;
      }
      res.writeHead(404);
      res.end(JSON.stringify({ error: 'not found' }));
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

test('pro-client login/status/sync/pull works and 401/403 never deletes ~/.quceku/ profile or snapshots', async () => {
  const work = mkdtempSync(join(tmpdir(), 'quceku-pro-'));
  const qucekuHome = join(work, '.quceku');
  const { server, url } = await startMockServer();
  try {
    const paths = ensureArchive(qucekuHome);
    const snapPath = join(paths.snapshotsDir, 'existing-snapshot.html');
    writeFileSync(snapPath, '<html>important</html>', 'utf8');
    const customProfile = JSON.stringify({
      schema_version: '1.0.0',
      min_margin_rate: 0.3,
      max_return_rate: 0.12,
      min_pxi_score: 4.8,
      sku_min_price: {},
      updated_at: '2026-12-25T00:00:00.000Z',
    });
    writeFileSync(paths.thresholdsFile, customProfile, 'utf8');

    // Valid login + sync + pull
    const loginOk = await loginWithCode({
      code: 'VALID-PRO-KEY-8899',
      fromPositional: true,
      apiBaseUrl: url,
      qucekuHome,
    });
    assert.equal(loginOk.ok, true);
    assert.ok(loginOk.data.warning);
    const authRaw = readFileSync(paths.authFile, 'utf8');
    assert.equal(authRaw.includes('VALID-PRO-KEY-8899'), false, 'must never persist plaintext card key');
    assert.equal(readAuth(qucekuHome).key_tail, '****8899');

    const statusOk = await fetchProStatus({ apiBaseUrl: url, qucekuHome });
    assert.equal(statusOk.ok, true);

    const syncOk = await syncProManifest({ apiBaseUrl: url, qucekuHome });
    assert.equal(syncOk.ok, true);
    assert.equal(syncOk.data.weapons[0].id, 'ops-board-pro');

    const pullOk = await pullProWeapon('ops-board-pro', { apiBaseUrl: url, qucekuHome });
    assert.equal(pullOk.ok, true);
    assert.equal(existsSync(pullOk.data.savedPath), true);

    // Invalid/expired login rejected, archive preserved
    const loginBad = await loginWithCode({
      code: 'EXPIRED-KEY-0000',
      apiBaseUrl: url,
      qucekuHome,
    });
    assert.equal(loginBad.ok, false);
    assert.equal(loginBad.unauthorized, true);

    // Overwrite auth with expired token and verify status/sync/pull refuse WITHOUT deleting user archive
    writeFileSync(
      paths.authFile,
      JSON.stringify({
        schema_version: '1.0.0',
        token: 'revoked_token',
        token_type: 'Bearer',
        api_base_url: url,
        tier: 'pro-annual',
        key_tail: '****8899',
        expires_at: '2026-01-01T00:00:00.000Z',
        saved_at: '2026-01-01T00:00:00.000Z',
      }),
    );
    const statusDenied = await fetchProStatus({ apiBaseUrl: url, qucekuHome });
    assert.equal(statusDenied.ok, false);
    assert.equal(statusDenied.unauthorized, true);
    assert.equal(statusDenied.message.includes('完好保留'), true);

    const syncDenied = await syncProManifest({ apiBaseUrl: url, qucekuHome });
    assert.equal(syncDenied.ok, false);
    assert.equal(syncDenied.unauthorized, true);

    const pullDenied = await pullProWeapon('ops-board-pro', { apiBaseUrl: url, qucekuHome });
    assert.equal(pullDenied.ok, false);
    assert.equal(pullDenied.unauthorized, true);

    assert.equal(existsSync(snapPath), true);
    assert.equal(readFileSync(paths.thresholdsFile, 'utf8'), customProfile);
  } finally {
    server.close();
    rmSync(work, { recursive: true, force: true });
  }
});
