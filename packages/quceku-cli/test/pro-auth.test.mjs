import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureArchive, readAuth } from '../dist/archive.js';
import { fetchProStatus, loginWithCode, pullProWeapon, syncProManifest } from '../dist/pro-client.js';

const ZIP_108_BYTES = Buffer.from([
  0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xfe, 0x80, 0x7f, 0xde, 0xad, 0xbe, 0xef,
]);
const ZIP_108_SHA256 = createHash('sha256').update(ZIP_108_BYTES).digest('hex');

const ZIP_109_BYTES = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xaa, 0xbb, 0xcc, 0xdd]);
const ZIP_109_WRONG_SHA256 = '0'.repeat(64);

const SESSION_TOKEN = 'a'.repeat(64);
const TOKEN_EXPIRES_AT = '2026-12-26T08:00:00.000Z';
const MEMBER_EXPIRES_AT = '2027-12-25T00:00:00.000Z';

function startMockServer() {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const authHeader = req.headers.authorization || '';
      if (req.method === 'POST' && req.url === '/v1/auth/login') {
        res.setHeader('content-type', 'application/json');
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
          const body = JSON.parse(raw || '{}');
          if (body.code === 'VALID-PRO-KEY-8899') {
            res.writeHead(200);
            res.end(
              JSON.stringify({
                token: SESSION_TOKEN,
                tokenExpiresAt: TOKEN_EXPIRES_AT,
                tail: '****8899',
                tier: 'pro-annual',
                expiresAt: MEMBER_EXPIRES_AT,
              }),
            );
          } else {
            res.writeHead(401);
            res.end(JSON.stringify({ error: 'invalid_credentials' }));
          }
        });
        return;
      }

      if (authHeader !== `Bearer ${SESSION_TOKEN}`) {
        res.setHeader('content-type', 'application/json');
        res.writeHead(401);
        res.end(JSON.stringify({ error: 'invalid_token' }));
        return;
      }

      if (req.method === 'GET' && req.url === '/v1/auth/status') {
        res.setHeader('content-type', 'application/json');
        res.writeHead(200);
        res.end(
          JSON.stringify({
            active: true,
            tier: 'pro-annual',
            expiresAt: MEMBER_EXPIRES_AT,
            tail: '****8899',
            tokenExpiresAt: TOKEN_EXPIRES_AT,
          }),
        );
        return;
      }

      if (req.method === 'GET' && req.url === '/v1/pro/manifest') {
        res.setHeader('content-type', 'application/json');
        res.writeHead(200);
        res.end(
          JSON.stringify({
            packages: [
              { weaponId: '108', version: '1.0.0', sha256: ZIP_108_SHA256, cliSkill: 1 },
              { weaponId: '109', version: '1.0.0', sha256: ZIP_109_WRONG_SHA256, cliSkill: 2 },
            ],
          }),
        );
        return;
      }

      if (req.method === 'GET' && req.url === '/v1/pro/download/108') {
        res.writeHead(200, {
          'content-type': 'application/zip',
          'content-disposition': 'attachment; filename="quceku-108.zip"',
        });
        res.end(ZIP_108_BYTES);
        return;
      }

      if (req.method === 'GET' && req.url === '/v1/pro/download/109') {
        res.writeHead(200, {
          'content-type': 'application/zip',
          'content-disposition': 'attachment; filename="quceku-109.zip"',
        });
        res.end(ZIP_109_BYTES);
        return;
      }

      res.setHeader('content-type', 'application/json');
      res.writeHead(404);
      res.end(JSON.stringify({ error: 'not_found' }));
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

test('pro-client matches Worker contract, verifies binary ZIP SHA-256 fail-closed, and preserves ~/.quceku/ on 401/403', async () => {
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
      updated_at: '2026-12-25T00:00:00+08:00',
    });
    writeFileSync(paths.thresholdsFile, customProfile, 'utf8');

    // Valid login matches Worker fields: tail, tokenExpiresAt, expiresAt
    const loginOk = await loginWithCode({
      code: 'VALID-PRO-KEY-8899',
      fromPositional: true,
      apiBaseUrl: url,
      qucekuHome,
    });
    assert.equal(loginOk.ok, true);
    assert.ok(loginOk.data.warning);
    assert.equal(loginOk.data.tail, '****8899');
    assert.equal(loginOk.data.tokenExpiresAt, TOKEN_EXPIRES_AT);
    assert.equal(loginOk.data.expiresAt, MEMBER_EXPIRES_AT);

    const authRaw = readFileSync(paths.authFile, 'utf8');
    assert.equal(authRaw.includes('VALID-PRO-KEY-8899'), false, 'must never persist plaintext card key');
    const savedAuth = readAuth(qucekuHome);
    assert.equal(savedAuth.tail, '****8899');
    assert.equal(savedAuth.token_expires_at, TOKEN_EXPIRES_AT);
    assert.equal(savedAuth.expires_at, MEMBER_EXPIRES_AT);

    // Status aligns with Worker fields
    const statusOk = await fetchProStatus({ apiBaseUrl: url, qucekuHome });
    assert.equal(statusOk.ok, true);
    assert.equal(statusOk.data.tail, '****8899');
    assert.equal(statusOk.data.tokenExpiresAt, TOKEN_EXPIRES_AT);
    assert.equal(statusOk.data.expiresAt, MEMBER_EXPIRES_AT);

    // Manifest aligns with Worker packages[]
    const syncOk = await syncProManifest({ apiBaseUrl: url, qucekuHome });
    assert.equal(syncOk.ok, true);
    assert.equal(syncOk.data.packages[0].weaponId, '108');
    assert.equal(syncOk.data.packages[0].sha256, ZIP_108_SHA256);

    // Pull 108: binary ZIP verified by SHA-256 and saved byte-for-byte
    const pullOk = await pullProWeapon('108', { apiBaseUrl: url, qucekuHome });
    assert.equal(pullOk.ok, true);
    assert.equal(pullOk.data.savedPath.endsWith('.zip'), true);
    assert.equal(existsSync(pullOk.data.savedPath), true);
    assert.deepEqual(readFileSync(pullOk.data.savedPath), ZIP_108_BYTES);

    // Pull 109: SHA-256 mismatch -> fail closed and MUST NOT write file to disk
    const pullBadHash = await pullProWeapon('109', { apiBaseUrl: url, qucekuHome });
    assert.equal(pullBadHash.ok, false);
    assert.equal(pullBadHash.status, 502);
    assert.equal(existsSync(join(paths.proPackagesDir, '109', 'quceku-109.zip')), false);

    // Invalid/expired login rejected, archive preserved
    const loginBad = await loginWithCode({
      code: 'EXPIRED-KEY-0000',
      apiBaseUrl: url,
      qucekuHome,
    });
    assert.equal(loginBad.ok, false);
    assert.equal(loginBad.unauthorized, true);

    // Overwrite auth with revoked token and verify status/sync/pull refuse WITHOUT deleting user archive
    writeFileSync(
      paths.authFile,
      JSON.stringify({
        schema_version: '1.0.0',
        token: 'b'.repeat(64),
        token_type: 'Bearer',
        api_base_url: url,
        tier: 'pro-annual',
        tail: '****8899',
        key_tail: '****8899',
        token_expires_at: '2026-01-01T00:00:00.000Z',
        expires_at: '2026-01-01T00:00:00.000Z',
        saved_at: '2026-01-01T00:00:00+08:00',
      }),
    );
    const statusDenied = await fetchProStatus({ apiBaseUrl: url, qucekuHome });
    assert.equal(statusDenied.ok, false);
    assert.equal(statusDenied.unauthorized, true);
    assert.equal(statusDenied.message.includes('完好保留'), true);

    const syncDenied = await syncProManifest({ apiBaseUrl: url, qucekuHome });
    assert.equal(syncDenied.ok, false);
    assert.equal(syncDenied.unauthorized, true);

    const pullDenied = await pullProWeapon('108', { apiBaseUrl: url, qucekuHome });
    assert.equal(pullDenied.ok, false);
    assert.equal(pullDenied.unauthorized, true);

    assert.equal(existsSync(snapPath), true);
    assert.equal(readFileSync(paths.thresholdsFile, 'utf8'), customProfile);
  } finally {
    server.close();
    rmSync(work, { recursive: true, force: true });
  }
});
