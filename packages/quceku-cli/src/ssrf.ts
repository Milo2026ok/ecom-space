import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const MAX_REDIRECTS = 5;
export const MAX_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MiB
export const FETCH_TIMEOUT_MS = 10_000;

export const COMPLIANCE_GUIDANCE =
  '请用浏览器「网页另存为 HTML」或复制正文后运行 quceku save --file <文件> 导入归档';

export interface LookupAddress {
  address: string;
  family?: number;
}

export interface SafeFetchDeps {
  lookup?: (hostname: string) => Promise<LookupAddress[]>;
  fetchImpl?: typeof fetch;
}

export interface SafeFetchSuccess {
  ok: true;
  finalUrl: string;
  status: number;
  contentType: string;
  body: string;
  bytes: number;
  redirectCount: number;
}

export interface SafeFetchError {
  ok: false;
  code: 'INVALID_URL' | 'SSRF_BLOCKED' | 'TOO_MANY_REDIRECTS' | 'BODY_TOO_LARGE' | 'ACCESS_CONTROL' | 'NETWORK_ERROR';
  status?: number;
  message: string;
  guidance?: string;
}

export type SafeFetchResult = SafeFetchSuccess | SafeFetchError;

export function isBlockedIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a >= 224) return true; // multicast & reserved & broadcast
  return false;
}

function parseIpv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : Number.NaN));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

function parseIpv6Groups(raw: string): number[] | null {
  const ip = raw.split('%')[0].toLowerCase();
  // Convert trailing embedded IPv4 (e.g. ::ffff:127.0.0.1) to two hex groups
  let normalized = ip;
  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const v4 = parseIpv4(ip.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    normalized = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const doubleColonParts = normalized.split('::');
  if (doubleColonParts.length > 2) return null;

  const left = doubleColonParts[0] ? doubleColonParts[0].split(':').filter(Boolean) : [];
  const right =
    doubleColonParts.length === 2 && doubleColonParts[1]
      ? doubleColonParts[1].split(':').filter(Boolean)
      : [];

  let groupsStr: string[];
  if (doubleColonParts.length === 2) {
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groupsStr = [...left, ...Array<string>(missing).fill('0'), ...right];
  } else {
    if (left.length !== 8) return null;
    groupsStr = left;
  }

  const groups: number[] = [];
  for (const g of groupsStr) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    groups.push(Number.parseInt(g, 16));
  }
  return groups.length === 8 ? groups : null;
}

export function isBlockedIp(rawIp: string): boolean {
  const trimmed = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0];
  if (!trimmed) return true;

  const v4 = parseIpv4(trimmed);
  if (v4) {
    return isBlockedIpv4Octets(v4[0], v4[1], v4[2], v4[3]);
  }

  const groups = parseIpv6Groups(trimmed);
  if (!groups) {
    // Fail closed if IP cannot be parsed safely
    return true;
  }

  // :: (unspecified) and ::1 (loopback)
  const firstSevenZero = groups.slice(0, 7).every((g) => g === 0);
  if (firstSevenZero && (groups[7] === 0 || groups[7] === 1)) {
    return true;
  }

  // IPv4-mapped IPv6 (::ffff:0:0/96) or deprecated IPv4-compatible (::/96)
  const firstFiveZero = groups.slice(0, 5).every((g) => g === 0);
  if (firstFiveZero && (groups[5] === 0xffff || groups[5] === 0)) {
    const a = (groups[6] >> 8) & 0xff;
    const b = groups[6] & 0xff;
    const c = (groups[7] >> 8) & 0xff;
    const d = groups[7] & 0xff;
    return isBlockedIpv4Octets(a, b, c, d);
  }

  // NAT64 well-known prefix 64:ff9b::/96
  if (
    groups[0] === 0x0064 &&
    groups[1] === 0xff9b &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0
  ) {
    const a = (groups[6] >> 8) & 0xff;
    const b = groups[6] & 0xff;
    const c = (groups[7] >> 8) & 0xff;
    const d = groups[7] & 0xff;
    return isBlockedIpv4Octets(a, b, c, d);
  }

  // 6to4 2002::/16
  if (groups[0] === 0x2002) {
    const a = (groups[1] >> 8) & 0xff;
    const b = groups[1] & 0xff;
    const c = (groups[2] >> 8) & 0xff;
    const d = groups[2] & 0xff;
    return isBlockedIpv4Octets(a, b, c, d);
  }

  // Unique local addresses fc00::/7
  if ((groups[0] & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10
  if ((groups[0] & 0xffc0) === 0xfe80) return true;
  // Multicast ff00::/8
  if ((groups[0] & 0xff00) === 0xff00) return true;

  return false;
}

export async function validateUrlForSsrf(
  rawUrl: string,
  deps?: SafeFetchDeps,
): Promise<{ ok: true; url: URL } | SafeFetchError> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, code: 'INVALID_URL', message: `无效的网址：${rawUrl}` };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      code: 'SSRF_BLOCKED',
      message: `仅允许抓取 http:// 或 https:// 公开网页，已拒绝协议：${parsed.protocol}`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      code: 'SSRF_BLOCKED',
      message: '已拒绝包含认证凭据的 URL。',
    };
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return {
      ok: false,
      code: 'SSRF_BLOCKED',
      message: `SSRF 防护已拦截本机/内网主机名：${host || '(空)'}`,
    };
  }

  // Direct IP literal check (WHATWG URL normalizes hex/octal/decimal IPv4 into dotted quad)
  if (isIP(host) !== 0 || host.includes(':')) {
    if (isBlockedIp(host)) {
      return {
        ok: false,
        code: 'SSRF_BLOCKED',
        message: `SSRF 防护已拦截内网或保留 IP 地址：${host}`,
      };
    }
    return { ok: true, url: parsed };
  }

  // Resolve DNS fail-closed
  const lookupFn =
    deps?.lookup ||
    (async (hostname: string): Promise<LookupAddress[]> => {
      const records = await dnsLookup(hostname, { all: true, verbatim: true });
      return records.map((r) => ({ address: r.address, family: r.family }));
    });

  let addresses: LookupAddress[];
  try {
    addresses = await lookupFn(host);
  } catch (err) {
    return {
      ok: false,
      code: 'SSRF_BLOCKED',
      message: `DNS 解析失败（Fail-Closed 已中止请求）：${host}（${err instanceof Error ? err.message : String(err)}）`,
    };
  }

  if (!Array.isArray(addresses) || addresses.length === 0) {
    return {
      ok: false,
      code: 'SSRF_BLOCKED',
      message: `DNS 未返回可用地址（Fail-Closed 已中止请求）：${host}`,
    };
  }

  for (const addr of addresses) {
    if (isBlockedIp(addr.address)) {
      return {
        ok: false,
        code: 'SSRF_BLOCKED',
        message: `SSRF 防护已拦截：域名 ${host} 解析到内网或保留地址 ${addr.address}`,
      };
    }
  }

  return { ok: true, url: parsed };
}

const ANTI_SCRAPE_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /challenges\.cloudflare\.com|cf-challenge|cf-turnstile|turnstile/i, label: '人机验证' },
  { re: /hcaptcha|g-recaptcha|recaptcha/i, label: '验证码拦截' },
  { re: /verify\s+you\s+are\s+human|checking\s+your\s+browser|enable\s+javascript\s+and\s+cookies/i, label: '人机校验' },
  { re: /请完成安全验证|滑块验证|人机验证|安全验证中|访问过于频繁|环境异常/i, label: '安全验证/风控页' },
  { re: /请在微信客户端打开|扫码登录|请登录后查看|登录后继续阅读|仅限会员查看/i, label: '登录墙/权限限制' },
];

export function detectAccessControlPage(htmlOrText: string): { blocked: boolean; reason?: string } {
  const stripped = htmlOrText
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Check strong gate signatures when visible content is short (interstitial / challenge page)
  for (const sig of ANTI_SCRAPE_PATTERNS) {
    if (sig.re.test(htmlOrText)) {
      if (stripped.length < 1200) {
        return { blocked: true, reason: sig.label };
      }
      // Even on longer HTML, title/early body gate indicates login wall or challenge
      const headChunk = htmlOrText.slice(0, 2500);
      if (/<title[^>]*>[^<]*(?:验证|登录|Access Denied|Just a moment|Attention Required|Security Check)/i.test(headChunk)) {
        return { blocked: true, reason: sig.label };
      }
    }
  }

  return { blocked: false };
}

async function readResponseWithLimit(res: Response, maxBytes: number): Promise<{ ok: true; text: string; bytes: number } | { ok: false }> {
  const clHeader = res.headers.get('content-length');
  if (clHeader) {
    const declared = Number.parseInt(clHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false };
    }
  }

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return { ok: false };
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    const merged = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
    return { ok: true, text: merged.toString('utf8'), bytes: total };
  }

  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength > maxBytes) return { ok: false };
  return { ok: true, text: buf.toString('utf8'), bytes: buf.byteLength };
}

export async function safeFetchUrl(
  rawUrl: string,
  options?: {
    maxRedirects?: number;
    maxBytes?: number;
    timeoutMs?: number;
    deps?: SafeFetchDeps;
  },
): Promise<SafeFetchResult> {
  const maxRedirects = options?.maxRedirects ?? MAX_REDIRECTS;
  const maxBytes = options?.maxBytes ?? MAX_RESPONSE_BYTES;
  const timeoutMs = options?.timeoutMs ?? FETCH_TIMEOUT_MS;
  const fetchImpl = options?.deps?.fetchImpl || globalThis.fetch;

  let currentUrlStr = rawUrl.trim();
  let redirects = 0;

  while (true) {
    const check = await validateUrlForSsrf(currentUrlStr, options?.deps);
    if (!check.ok) return check;

    let res: Response;
    try {
      res = await fetchImpl(check.url.href, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'user-agent': 'QucekuCLI/2.0 (Local Archiver; +https://quceku.app)',
          accept: 'text/html,application/xhtml+xml,text/plain,text/markdown;q=0.9,*/*;q=0.5',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      return {
        ok: false,
        code: 'NETWORK_ERROR',
        message: `抓取失败：${err instanceof Error ? err.message : String(err)}`,
        guidance: COMPLIANCE_GUIDANCE,
      };
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        return {
          ok: false,
          code: 'NETWORK_ERROR',
          status: res.status,
          message: `收到 HTTP ${res.status} 重定向但缺少 Location 响应头。`,
          guidance: COMPLIANCE_GUIDANCE,
        };
      }
      redirects += 1;
      if (redirects > maxRedirects) {
        return {
          ok: false,
          code: 'TOO_MANY_REDIRECTS',
          status: res.status,
          message: `重定向次数超过上限（最多 ${maxRedirects} 跳），已中止抓取。`,
          guidance: COMPLIANCE_GUIDANCE,
        };
      }
      try {
        currentUrlStr = new URL(location, check.url).href;
      } catch {
        return {
          ok: false,
          code: 'INVALID_URL',
          status: res.status,
          message: `重定向目标地址无效：${location}`,
        };
      }
      continue;
    }

    if (res.status === 401 || res.status === 403 || res.status === 429 || res.status === 451) {
      return {
        ok: false,
        code: 'ACCESS_CONTROL',
        status: res.status,
        message: `该页面受访问限制或登录保护（HTTP ${res.status}），趣策库严格遵守网站规则，不绕过登录墙或反爬限制。${COMPLIANCE_GUIDANCE}`,
        guidance: COMPLIANCE_GUIDANCE,
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        code: 'NETWORK_ERROR',
        status: res.status,
        message: `抓取失败（HTTP ${res.status}）。${COMPLIANCE_GUIDANCE}`,
        guidance: COMPLIANCE_GUIDANCE,
      };
    }

    const readRes = await readResponseWithLimit(res, maxBytes);
    if (!readRes.ok) {
      return {
        ok: false,
        code: 'BODY_TOO_LARGE',
        status: res.status,
        message: `页面体积超过上限（5 MiB），已中止下载。${COMPLIANCE_GUIDANCE}`,
        guidance: COMPLIANCE_GUIDANCE,
      };
    }

    const gate = detectAccessControlPage(readRes.text);
    if (gate.blocked) {
      return {
        ok: false,
        code: 'ACCESS_CONTROL',
        status: res.status,
        message: `检测到目标页面返回「${gate.reason}」，趣策库严禁绕过登录墙或验证码。${COMPLIANCE_GUIDANCE}`,
        guidance: COMPLIANCE_GUIDANCE,
      };
    }

    return {
      ok: true,
      finalUrl: check.url.href,
      status: res.status,
      contentType: res.headers.get('content-type') || 'text/html',
      body: readRes.text,
      bytes: readRes.bytes,
      redirectCount: redirects,
    };
  }
}
