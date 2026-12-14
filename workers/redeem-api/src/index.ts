/**
 * ecom-space Redeem & Signed Download Worker (Cloudflare Workers + KV + R2)
 * -------------------------------------------------------------------------
 * Endpoints:
 *   GET  /api/health          -> health check
 *   POST /api/redeem          -> validate redeem code in KV, return HMAC-signed download URLs
 *   GET  /api/download?token= -> verify HMAC signature & expiry, stream private R2 file
 */

export interface Env {
  /** KV namespace storing redeem codes keyed by uppercase code string */
  REDEEM_CODES: KVNamespace;
  /** R2 bucket storing private Pro release archives */
  FILES_BUCKET: R2Bucket;
  /** Secret set via `wrangler secret put DOWNLOAD_SIGNING_SECRET` */
  DOWNLOAD_SIGNING_SECRET: string;
  /** Comma-separated CORS origin whitelist, e.g. "https://milo2026ok.github.io" */
  ALLOWED_ORIGINS?: string;
  /** Signed download token TTL in seconds (default 900 = 15 min) */
  TOKEN_TTL_SECONDS?: string;
  /** Max failed/total redeem attempts per IP per 10-minute window (default 20) */
  RATE_LIMIT_MAX?: string;
}

interface StoredFileMeta {
  id: string;
  title: string;
  version: string;
  roleLabel: string;
  filename: string;
  objectKey: string;
  sizeLabel?: string;
  note?: string;
}

interface RedeemRecord {
  plan: 'early-bird' | 'yearly' | string;
  planLabel: string;
  maxRedeems: number;
  redeemCount: number;
  expiresAt: string | null; // ISO date string or null for lifetime
  revoked?: boolean;
  files: StoredFileMeta[];
  createdAt?: string;
  lastRedeemedAt?: string;
}

interface SignedPayload {
  key: string;
  fn: string;
  exp: number;
  code: string;
}

// In-memory isolate sliding-window limiter (supplemented by KV bucket for cross-isolate bursts)
const memoryHits = new Map<string, { count: number; resetAt: number }>();

const DEFAULT_ORIGINS = ['https://milo2026ok.github.io'];

function parseAllowedOrigins(env: Env): string[] {
  if (!env.ALLOWED_ORIGINS) return DEFAULT_ORIGINS;
  return env.ALLOWED_ORIGINS.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin') || '';
  const allowed = parseAllowedOrigins(env);
  const matchedOrigin = allowed.includes(origin) ? origin : allowed[0] || 'https://milo2026ok.github.io';

  return {
    'Access-Control-Allow-Origin': matchedOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function jsonResponse(
  body: unknown,
  status: number,
  request: Request,
  env: Env
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders(request, env),
    },
  });
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function hmacSign(data: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return toBase64Url(new Uint8Array(sig));
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function createDownloadToken(payload: SignedPayload, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const body = toBase64Url(enc.encode(JSON.stringify(payload)));
  const sig = await hmacSign(body, secret);
  return `${body}.${sig}`;
}

async function verifyDownloadToken(token: string, secret: string): Promise<SignedPayload | null> {
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx === token.length - 1) return null;

  const body = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  const expectedSig = await hmacSign(body, secret);
  if (!timingSafeEqual(providedSig, expectedSig)) return null;

  try {
    const raw = new TextDecoder().decode(fromBase64Url(body));
    const parsed = JSON.parse(raw) as SignedPayload;
    if (!parsed.key || !parsed.fn || typeof parsed.exp !== 'number') return null;
    if (Date.now() > parsed.exp * 1000) return null;
    return parsed;
  } catch {
    return null;
  }
}

function maskCode(code: string): string {
  if (code.length <= 8) return `${code.slice(0, 2)}****`;
  return `${code.slice(0, 5)}****${code.slice(-4)}`;
}

async function checkRateLimit(request: Request, env: Env): Promise<boolean> {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const maxAttempts = Number(env.RATE_LIMIT_MAX || '20');
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;

  // 1. Fast isolate check
  const local = memoryHits.get(ip);
  if (local && now < local.resetAt) {
    if (local.count >= maxAttempts) return false;
    local.count += 1;
  } else {
    memoryHits.set(ip, { count: 1, resetAt: now + windowMs });
  }

  // 2. Durable KV window check (10-minute bucket)
  const bucket = Math.floor(now / windowMs);
  const rlKey = `__rl__:${ip}:${bucket}`;
  const currentRaw = await env.REDEEM_CODES.get(rlKey);
  const current = currentRaw ? Number(currentRaw) : 0;
  if (current >= maxAttempts) return false;
  await env.REDEEM_CODES.put(rlKey, String(current + 1), { expirationTtl: 660 });
  return true;
}

async function handleRedeem(request: Request, env: Env): Promise<Response> {
  if (!env.DOWNLOAD_SIGNING_SECRET) {
    return jsonResponse(
      { ok: false, error: '服务端未配置 DOWNLOAD_SIGNING_SECRET，请联系站点维护者。' },
      500,
      request,
      env
    );
  }

  const allowed = await checkRateLimit(request, env);
  if (!allowed) {
    return jsonResponse(
      { ok: false, error: '尝试次数过于频繁，请 10 分钟后再试。' },
      429,
      request,
      env
    );
  }

  let body: { code?: unknown };
  try {
    body = (await request.json()) as { code?: unknown };
  } catch {
    return jsonResponse({ ok: false, error: '请求体必须为合法 JSON。' }, 400, request, env);
  }

  const rawCode = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
  if (!rawCode || rawCode.length < 6 || rawCode.length > 64 || !/^[A-Z0-9-]+$/.test(rawCode)) {
    return jsonResponse({ ok: false, error: '卡密格式不正确，请核对后重新输入。' }, 400, request, env);
  }

  const recordRaw = await env.REDEEM_CODES.get(`code:${rawCode}`);
  if (!recordRaw) {
    return jsonResponse({ ok: false, error: '未找到该卡密，请检查是否输入有误。' }, 404, request, env);
  }

  let record: RedeemRecord;
  try {
    record = JSON.parse(recordRaw) as RedeemRecord;
  } catch {
    return jsonResponse({ ok: false, error: '卡密数据异常，请联系维护者核查。' }, 500, request, env);
  }

  if (record.revoked) {
    return jsonResponse({ ok: false, error: '该卡密已作废停用。' }, 403, request, env);
  }

  if (record.expiresAt && Date.now() > Date.parse(record.expiresAt)) {
    return jsonResponse({ ok: false, error: '该卡密已超过有效期限。' }, 403, request, env);
  }

  const maxRedeems = typeof record.maxRedeems === 'number' ? record.maxRedeems : 10;
  const currentCount = typeof record.redeemCount === 'number' ? record.redeemCount : 0;
  if (currentCount >= maxRedeems) {
    return jsonResponse(
      { ok: false, error: '该卡密已达到最大校验次数上限，如需重置请联系维护者。' },
      403,
      request,
      env
    );
  }

  // Update redeem counter in KV
  const nextRecord: RedeemRecord = {
    ...record,
    redeemCount: currentCount + 1,
    lastRedeemedAt: new Date().toISOString(),
  };
  await env.REDEEM_CODES.put(`code:${rawCode}`, JSON.stringify(nextRecord));

  const ttlSeconds = Math.max(60, Math.min(3600, Number(env.TOKEN_TTL_SECONDS || '900')));
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const workerOrigin = new URL(request.url).origin;

  const downloads = await Promise.all(
    (record.files || []).map(async (f) => {
      const token = await createDownloadToken(
        {
          key: f.objectKey,
          fn: f.filename,
          exp,
          code: maskCode(rawCode),
        },
        env.DOWNLOAD_SIGNING_SECRET
      );
      return {
        id: f.id,
        title: f.title,
        version: f.version,
        roleLabel: f.roleLabel,
        filename: f.filename,
        sizeLabel: f.sizeLabel || 'R2 私有受控包',
        note: f.note || '',
        downloadUrl: `${workerOrigin}/api/download?token=${encodeURIComponent(token)}`,
      };
    })
  );

  return jsonResponse(
    {
      ok: true,
      plan: record.plan,
      planLabel: record.planLabel,
      maskedCode: maskCode(rawCode),
      expiresAt: record.expiresAt ? record.expiresAt.slice(0, 10) : '永久有效',
      remainingRedeems: Math.max(0, maxRedeems - nextRecord.redeemCount),
      tokenExpiresInSec: ttlSeconds,
      downloads,
    },
    200,
    request,
    env
  );
}

async function handleDownload(request: Request, env: Env): Promise<Response> {
  if (!env.DOWNLOAD_SIGNING_SECRET) {
    return new Response('Server secret not configured', { status: 500 });
  }

  const url = new URL(request.url);
  const token = url.searchParams.get('token') || '';
  if (!token) {
    return new Response('Missing download token', { status: 400 });
  }

  const payload = await verifyDownloadToken(token, env.DOWNLOAD_SIGNING_SECRET);
  if (!payload) {
    return new Response('Invalid or expired download token. Please redeem your key again.', {
      status: 403,
    });
  }

  const object = await env.FILES_BUCKET.get(payload.key);
  if (!object) {
    return new Response('Requested release file not found in R2 bucket.', { status: 404 });
  }

  const safeFilename = payload.fn.replace(/["\\\r\n]/g, '_');
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);
  headers.set('Content-Disposition', `attachment; filename="${safeFilename}"`);
  headers.set('Cache-Control', 'private, no-store');
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/octet-stream');
  }

  return new Response(object.body, { status: 200, headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    if (url.pathname === '/api/health' && request.method === 'GET') {
      return jsonResponse(
        { ok: true, service: 'ecom-space-redeem-api', timestamp: new Date().toISOString() },
        200,
        request,
        env
      );
    }

    if (url.pathname === '/api/redeem' && request.method === 'POST') {
      return handleRedeem(request, env);
    }

    if (url.pathname === '/api/download' && request.method === 'GET') {
      return handleDownload(request, env);
    }

    return jsonResponse({ ok: false, error: 'Not Found' }, 404, request, env);
  },
};
