import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureArchive, maskSecretTail, readAuth, readConfig, saveAuth } from './archive.js';

export interface ProLoginResult {
  tier: string;
  key_tail: string;
  expires_at: string;
  api_base_url: string;
  warning?: string;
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

  const token = String(body.token || body.access_token || '');
  if (!token) {
    return { ok: false, status: 502, message: '鉴权服务未返回有效短期令牌。' };
  }
  const tier = String(body.tier || 'pro');
  const expiresAt = String(body.expires_at || new Date(Date.now() + 24 * 3600 * 1000).toISOString());
  const keyTail = String(body.key_tail || maskSecretTail(code));

  saveAuth(
    {
      token,
      token_type: 'Bearer',
      api_base_url: apiBaseUrl,
      tier,
      key_tail: keyTail,
      expires_at: expiresAt,
    },
    options.qucekuHome,
  );

  return {
    ok: true,
    status: res.status,
    message: `Pro 登录成功（档位：${tier}｜尾号：${keyTail}｜到期：${expiresAt}）。`,
    data: { tier, key_tail: keyTail, expires_at: expiresAt, api_base_url: apiBaseUrl, warning },
  };
}

function expirationMessage(status: number, reason?: string): string {
  return `Pro 鉴权已失效（HTTP ${status}${reason ? `：${reason}` : ''}）。请重新运行 \`quceku login\` 或前往续费；已停止同步 Pro 更新，本机 ~/.quceku/ 档案、红线与历史快照均完好保留。`;
}

export async function fetchProStatus(options?: {
  apiBaseUrl?: string;
  qucekuHome?: string;
}): Promise<ProApiResult> {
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
  return {
    ok: true,
    status: res.status,
    message: `Pro 状态正常（尾号：${auth.key_tail}｜档位：${String(body.tier || auth.tier)}｜到期：${String(body.expires_at || auth.expires_at)}）。`,
    data: { ...body, key_tail: auth.key_tail },
  };
}

export async function syncProManifest(options?: {
  apiBaseUrl?: string;
  qucekuHome?: string;
}): Promise<ProApiResult> {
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
  return {
    ok: true,
    status: res.status,
    message: 'Pro 清单同步成功。',
    data: body,
  };
}

export async function pullProWeapon(
  weaponId: string,
  options?: { apiBaseUrl?: string; qucekuHome?: string },
): Promise<ProApiResult<{ savedPath: string; weaponId: string }>> {
  const cleanId = weaponId.trim();
  if (!cleanId || /[\\/]|(\.\.)/.test(cleanId)) {
    return { ok: false, status: 400, message: `无效的武器编号：${weaponId}` };
  }
  const auth = readAuth(options?.qucekuHome);
  if (!auth) {
    return {
      ok: false,
      status: 401,
      unauthorized: true,
      message: '当前未登录 Pro，无法下载 Pro 武器包。本机 ~/.quceku/ 档案未做任何改动。',
    };
  }
  const apiBaseUrl = normalizeBaseUrl(options?.apiBaseUrl || auth.api_base_url);
  const res = await fetch(`${apiBaseUrl}/v1/pro/download/${encodeURIComponent(cleanId)}`, {
    headers: { authorization: `Bearer ${auth.token}` },
    signal: AbortSignal.timeout(12000),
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
    return { ok: false, status: res.status, message: `下载武器包 ${cleanId} 失败（HTTP ${res.status}）。` };
  }

  const content = await res.text();
  const paths = ensureArchive(options?.qucekuHome);
  const pkgDir = join(paths.proPackagesDir, cleanId);
  mkdirSync(pkgDir, { recursive: true });
  const ext = (res.headers.get('content-type') || '').includes('json') ? 'json' : 'md';
  const savedPath = join(pkgDir, `${cleanId}.${ext}`);
  writeFileSync(savedPath, content, 'utf8');

  return {
    ok: true,
    status: res.status,
    message: `已拉取 Pro 武器包「${cleanId}」至 ${savedPath}`,
    data: { savedPath, weaponId: cleanId },
  };
}
