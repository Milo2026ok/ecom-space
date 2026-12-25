import { createHash, timingSafeEqual } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureArchive, readAuth, readConfig, saveAuth } from './archive.js';

export interface ProLoginResult {
  tier: string;
  tail: string;
  tokenExpiresAt: string;
  expiresAt: string | null;
  api_base_url: string;
  warning?: string;
}

export interface ProManifestPackage {
  weaponId: string;
  version: string;
  sha256: string;
  cliSkill: number | null;
}

export interface ProManifestResponse {
  packages: ProManifestPackage[];
}

export interface ProStatusResult {
  active: boolean;
  tier: string;
  tail: string;
  expiresAt: string | null;
  tokenExpiresAt: string;
}

export interface ProApiResult<T = unknown> {
  ok: boolean;
  status: number;
  unauthorized?: boolean;
  message: string;
  data?: T;
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function isIsoDateString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0 && Number.isFinite(Date.parse(val));
}

function formatExpiryLabel(expiresAt: string | null): string {
  return expiresAt ? expiresAt : '长期有效';
}

async function readCodeFromStdinHidden(): Promise<string> {
  if (!process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    return Buffer.concat(chunks).toString('utf8').trim();
  }

  return await new Promise<string>((resolvePromise, rejectPromise) => {
    process.stdout.write('请输入 Pro 卡密（输入已隐藏，回车确认）：');
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const onData = (ch: string) => {
      if (ch === '\n' || ch === '\r' || ch === '\u0004') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        process.stdout.write('\n');
        resolvePromise(value.trim());
      } else if (ch === '\u0003') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        process.stdout.write('\n');
        rejectPromise(new Error('已取消输入'));
      } else if (ch === '\u007f' || ch === '\b') {
        if (value.length > 0) value = value.slice(0, -1);
      } else {
        value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

export async function loginWithCode(options: {
  code?: string;
  fromPositional?: boolean;
  apiBaseUrl?: string;
  qucekuHome?: string;
}): Promise<ProApiResult<ProLoginResult>> {
  const config = readConfig(options.qucekuHome);
  const apiBaseUrl = normalizeBaseUrl(options.apiBaseUrl || config.api_base_url);
  let code = options.code?.trim() || '';
  let warning: string | undefined;

  if (options.fromPositional && code) {
    warning = '安全提示：命令行参数传入卡密可能留在终端历史中，后续建议直接运行 `quceku login` 使用隐藏输入或 stdin。';
  }
  if (!code) {
    code = await readCodeFromStdinHidden();
  }
  if (!code) {
    return { ok: false, status: 400, message: '未提供 Pro 卡密，已取消登录。' };
  }

  let res: Response;
  try {
    res = await fetch(`${apiBaseUrl}/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    return {
      ok: false,
      status: 0,
      message: `无法连接鉴权服务（${apiBaseUrl}）：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const unauthorized = res.status === 401 || res.status === 403;
    return {
      ok: false,
      status: res.status,
      unauthorized,
      message: unauthorized
        ? `登录被拒绝（${String(body.error || body.message || '卡密无效、已过期或已撤销')}）。本机 ~/.quceku/ 档案未做任何改动。`
        : `登录失败（HTTP ${res.status}）：${String(body.error || body.message || '未知错误')}`,
    };
  }

  const token = typeof body.token === 'string' ? body.token.trim() : '';
  const tail = typeof body.tail === 'string' ? body.tail.trim() : '';
  const tier = typeof body.tier === 'string' ? body.tier.trim() : '';
  const tokenExpiresAt = isIsoDateString(body.tokenExpiresAt) ? body.tokenExpiresAt.trim() : '';
  const expiresAt =
    body.expiresAt === null
      ? null
      : isIsoDateString(body.expiresAt)
        ? body.expiresAt.trim()
        : undefined;

  if (!token || !tail || !tier || !tokenExpiresAt || expiresAt === undefined) {
    return {
      ok: false,
      status: 502,
      message: '鉴权服务返回字段不完整（缺少 token / tail / tier / tokenExpiresAt / expiresAt），已拒绝保存凭据。',
    };
  }

  saveAuth(
    {
      token,
      token_type: 'Bearer',
      api_base_url: apiBaseUrl,
      tier,
      tail,
      key_tail: tail,
      token_expires_at: tokenExpiresAt,
      expires_at: expiresAt,
    },
    options.qucekuHome,
  );

  return {
    ok: true,
    status: res.status,
    message: `Pro 登录成功（档位：${tier}｜尾号：${tail}｜会员到期：${formatExpiryLabel(expiresAt)}｜会话到期：${tokenExpiresAt}）。`,
    data: { tier, tail, tokenExpiresAt, expiresAt, api_base_url: apiBaseUrl, warning },
  };
}

function expirationMessage(status: number, reason?: string): string {
  return `Pro 鉴权已失效（HTTP ${status}${reason ? `：${reason}` : ''}）。请重新运行 \`quceku login\` 或前往续费；已停止同步 Pro 更新，本机 ~/.quceku/ 档案、红线与历史快照均完好保留。`;
}

export async function fetchProStatus(options?: {
  apiBaseUrl?: string;
  qucekuHome?: string;
}): Promise<ProApiResult<ProStatusResult>> {
  const auth = readAuth(options?.qucekuHome);
  if (!auth) {
    return {
      ok: false,
      status: 401,
      unauthorized: true,
      message: '当前未登录 Pro 会员。请运行 `quceku login`；本机免费离线引擎与 ~/.quceku/ 档案可继续使用。',
    };
  }
  const apiBaseUrl = normalizeBaseUrl(options?.apiBaseUrl || auth.api_base_url);
  const res = await fetch(`${apiBaseUrl}/v1/auth/status`, {
    headers: { authorization: `Bearer ${auth.token}` },
    signal: AbortSignal.timeout(8000),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      status: res.status,
      unauthorized: true,
      message: expirationMessage(res.status, String(body.error || body.message || '')),
    };
  }
  if (!res.ok) {
    return { ok: false, status: res.status, message: `查询状态失败（HTTP ${res.status}）。` };
  }

  const tail = typeof body.tail === 'string' && body.tail.trim() ? body.tail.trim() : auth.tail || auth.key_tail;
  const tier = typeof body.tier === 'string' && body.tier.trim() ? body.tier.trim() : auth.tier;
  const tokenExpiresAt = isIsoDateString(body.tokenExpiresAt)
    ? body.tokenExpiresAt.trim()
    : auth.token_expires_at;
  const expiresAt =
    body.expiresAt === null
      ? null
      : isIsoDateString(body.expiresAt)
        ? body.expiresAt.trim()
        : auth.expires_at;

  const statusData: ProStatusResult = {
    active: Boolean(body.active),
    tier,
    tail,
    expiresAt,
    tokenExpiresAt,
  };

  return {
    ok: true,
    status: res.status,
    message: `Pro 状态正常（尾号：${tail}｜档位：${tier}｜会员到期：${formatExpiryLabel(expiresAt)}｜会话到期：${tokenExpiresAt}）。`,
    data: statusData,
  };
}

export async function syncProManifest(options?: {
  apiBaseUrl?: string;
  qucekuHome?: string;
}): Promise<ProApiResult<ProManifestResponse>> {
  const auth = readAuth(options?.qucekuHome);
  if (!auth) {
    return {
      ok: false,
      status: 401,
      unauthorized: true,
      message: '当前未登录 Pro，无法同步 Pro 清单。本机 ~/.quceku/ 档案未做任何改动。',
    };
  }
  const apiBaseUrl = normalizeBaseUrl(options?.apiBaseUrl || auth.api_base_url);
  const res = await fetch(`${apiBaseUrl}/v1/pro/manifest`, {
    headers: { authorization: `Bearer ${auth.token}` },
    signal: AbortSignal.timeout(8000),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      status: res.status,
      unauthorized: true,
      message: expirationMessage(res.status, String(body.error || body.message || '')),
    };
  }
  if (!res.ok) {
    return { ok: false, status: res.status, message: `同步清单失败（HTTP ${res.status}）。` };
  }
  if (!Array.isArray(body.packages)) {
    return { ok: false, status: 502, message: 'Pro 清单响应格式异常（缺少 packages 数组）。' };
  }
  const packages: ProManifestPackage[] = [];
  for (const item of body.packages) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.weaponId === 'string' &&
      typeof rec.version === 'string' &&
      typeof rec.sha256 === 'string' &&
      /^[a-f0-9]{64}$/i.test(rec.sha256)
    ) {
      packages.push({
        weaponId: rec.weaponId,
        version: rec.version,
        sha256: rec.sha256.toLowerCase(),
        cliSkill: typeof rec.cliSkill === 'number' ? rec.cliSkill : null,
      });
    }
  }
  return {
    ok: true,
    status: res.status,
    message: 'Pro 清单同步成功。',
    data: { packages },
  };
}

export async function pullProWeapon(
  weaponId: string,
  options?: { apiBaseUrl?: string; qucekuHome?: string },
): Promise<ProApiResult<{ savedPath: string; weaponId: string; version: string; sha256: string; bytes: number }>> {
  const cleanId = weaponId.trim();
  if (!cleanId || !/^\d{3}$/.test(cleanId)) {
    return { ok: false, status: 400, message: `无效的工具编号：${weaponId}（仅支持三位暗号编号，如 108）` };
  }
  const auth = readAuth(options?.qucekuHome);
  if (!auth) {
    return {
      ok: false,
      status: 401,
      unauthorized: true,
      message: '当前未登录 Pro，无法下载 Pro 工具包。本机 ~/.quceku/ 档案未做任何改动。',
    };
  }

  // Fail-closed: fetch authoritative manifest first to obtain expected SHA-256
  const manifestRes = await syncProManifest(options);
  if (!manifestRes.ok || !manifestRes.data) {
    return {
      ok: false,
      status: manifestRes.status,
      unauthorized: manifestRes.unauthorized,
      message: manifestRes.message,
    };
  }
  const pkgMeta = manifestRes.data.packages.find((p) => p.weaponId === cleanId);
  if (!pkgMeta || !/^[a-f0-9]{64}$/i.test(pkgMeta.sha256)) {
    return {
      ok: false,
      status: 404,
      message: `Pro 清单中未找到工具包 ${cleanId} 或缺少有效 SHA-256 校验值，已拒绝下载。`,
    };
  }

  const apiBaseUrl = normalizeBaseUrl(options?.apiBaseUrl || auth.api_base_url);
  const res = await fetch(`${apiBaseUrl}/v1/pro/download/${encodeURIComponent(cleanId)}`, {
    headers: { authorization: `Bearer ${auth.token}` },
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 401 || res.status === 403) {
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return {
      ok: false,
      status: res.status,
      unauthorized: true,
      message: expirationMessage(res.status, String(body.error || body.message || '')),
    };
  }
  if (!res.ok) {
    return { ok: false, status: res.status, message: `下载工具包 ${cleanId} 失败（HTTP ${res.status}）。` };
  }

  const bytesBuf = Buffer.from(await res.arrayBuffer());
  if (bytesBuf.byteLength === 0) {
    return { ok: false, status: 502, message: `工具包 ${cleanId} 响应为空，已拒绝落盘。` };
  }

  const actualSha256 = createHash('sha256').update(bytesBuf).digest('hex').toLowerCase();
  const expectedBuf = Buffer.from(pkgMeta.sha256.toLowerCase(), 'utf8');
  const actualBuf = Buffer.from(actualSha256, 'utf8');
  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    return {
      ok: false,
      status: 502,
      message: `下载校验失败：工具包 ${cleanId} 的 SHA-256（${actualSha256.slice(0, 12)}…）与清单不一致，已拒绝落盘。`,
    };
  }

  const paths = ensureArchive(options?.qucekuHome);
  const pkgDir = join(paths.proPackagesDir, cleanId);
  mkdirSync(pkgDir, { recursive: true });
  const savedPath = join(pkgDir, `quceku-${cleanId}.zip`);
  writeFileSync(savedPath, bytesBuf);

  return {
    ok: true,
    status: res.status,
    message: `已校验 SHA-256 并拉取 Pro 工具包「${cleanId}」（v${pkgMeta.version}）至 ${savedPath}`,
    data: {
      savedPath,
      weaponId: cleanId,
      version: pkgMeta.version,
      sha256: actualSha256,
      bytes: bytesBuf.byteLength,
    },
  };
}
