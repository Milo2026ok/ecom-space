import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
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
  requestImpl?: (options: {
    url: URL;
    pinnedAddress: string;
    pinnedFamily: 4 | 6;
    headers: Record<string, string>;
    deadlineMs: number;
    maxBytes: number;
  }) => Promise<PinnedHttpResponse>;
}

export interface PinnedHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  bytes: number;
  bodyTooLarge?: boolean;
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

async function runWithDeadline<T>(promise: Promise<T>, deadlineMs?: number, label = '请求'): Promise<T> {
  if (deadlineMs === undefined) return promise;
  const remaining = deadlineMs - Date.now();
  if (remaining <= 0) {
    throw new Error(`${label}超时（超过总超时限制）`);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label}超时（超过总超时限制）`));
        }, remaining);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function validateUrlForSsrf(
  rawUrl: string,
  deps?: SafeFetchDeps,
  deadlineMs?: number,
): Promise<{ ok: true; url: URL; pinnedAddress: string; pinnedFamily: 4 | 6 } | SafeFetchError> {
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
  const ipKind = isIP(host);
  if (ipKind !== 0 || host.includes(':')) {
    if (isBlockedIp(host)) {
      return {
        ok: false,
        code: 'SSRF_BLOCKED',
        message: `SSRF 防护已拦截内网或保留 IP 地址：${host}`,
      };
    }
    return {
      ok: true,
      url: parsed,
      pinnedAddress: host,
      pinnedFamily: ipKind === 6 ? 6 : 4,
    };
  }

  // Resolve DNS fail-closed within shared deadline
  const lookupFn =
    deps?.lookup ||
    (async (hostname: string): Promise<LookupAddress[]> => {
      const records = await dnsLookup(hostname, { all: true, verbatim: true });
      return records.map((r) => ({ address: r.address, family: r.family }));
    });

  let addresses: LookupAddress[];
  try {
    addresses = await runWithDeadline(lookupFn(host), deadlineMs, 'DNS 解析');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('超时')) {
      return {
        ok: false,
        code: 'NETWORK_ERROR',
        message: `抓取超时：DNS 解析耗时超过总超时限制（${host}）`,
        guidance: COMPLIANCE_GUIDANCE,
      };
    }
    return {
      ok: false,
      code: 'SSRF_BLOCKED',
      message: `DNS 解析失败（Fail-Closed 已中止请求）：${host}（${msg}）`,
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

  const primary = addresses[0];
  const pinnedFamily: 4 | 6 =
    primary.family === 6 || isIP(primary.address) === 6 ? 6 : 4;

  return {
    ok: true,
    url: parsed,
    pinnedAddress: primary.address,
    pinnedFamily,
  };
}

const INDEPENDENT_ACCESS_CONTROL_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /challenges\.cloudflare\.com|cf-challenge|cf-turnstile|turnstile/i, label: '人机验证' },
  { re: /hcaptcha|g-recaptcha|recaptcha/i, label: '验证码拦截' },
  {
    re: /verify\s+you\s+are\s+human|checking\s+your\s+browser|enable\s+javascript\s+and\s+cookies|attention\s+required|just\s+a\s+moment/i,
    label: '人机校验',
  },
  {
    re: /请完成安全验证|请完成验证|滑块验证|滑动验证|滑动验证码|拖动滑块|滑动拼图|人机验证|人机校验|安全验证中|安全检测中|访问过于频繁|环境异常|请输入短信验证码|短信验证码|手机验证码|邮箱验证码|动态验证码|请输入验证码|输入图形验证码|图形验证码|点击刷新验证码|验证码校验|验证后继续|行为验证|点选验证码|安全验证已拦截|验证身份以继续|enter\s+(?:the\s+)?captcha|complete\s+(?:the\s+)?captcha|solve\s+(?:the\s+)?captcha/i,
    label: '安全验证/验证码页',
  },
  {
    re: /请在微信客户端打开|微信扫码登录|扫码登录|请登录后查看|登录后继续阅读|登录后查看全文|登录后可见|请先登录|需要登录才能|仅限会员查看|开通会员阅读全文|付费后阅读全文|购买后查看全文|登录\/注册以继续|立即登录查看|立即登录阅读|sign\s+in\s+to\s+continue|log\s+in\s+to\s+continue|please\s+sign\s+in\s+to|please\s+log\s+in\s+to|login\s+required|sign\s+in\s+required/i,
    label: '登录墙/权限限制',
  },
];

const SHORT_INTERSTITIAL_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\bcaptcha\b|验证码|安全验证|access\s+denied/i, label: '验证码/访问限制' },
  { re: /请登录|立即登录|会员专享/i, label: '登录墙/权限限制' },
];

export function detectAccessControlPage(htmlOrText: string): { blocked: boolean; reason?: string } {
  const stripped = htmlOrText
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Strong login walls and common Chinese/English CAPTCHA / security checks block independently of body length
  for (const sig of INDEPENDENT_ACCESS_CONTROL_PATTERNS) {
    if (sig.re.test(htmlOrText) || sig.re.test(stripped)) {
      return { blocked: true, reason: sig.label };
    }
  }

  // Title gate check regardless of length
  const headChunk = htmlOrText.slice(0, 3000);
  if (/<title[^>]*>[^<]*(?:安全验证|人机验证|验证码|请登录|扫码登录|Access Denied|Just a moment|Attention Required|Security Check|CAPTCHA)/i.test(headChunk)) {
    return { blocked: true, reason: '安全验证/登录拦截页' };
  }

  // Secondary short-page interstitial check
  if (stripped.length < 1200) {
    for (const sig of SHORT_INTERSTITIAL_PATTERNS) {
      if (sig.re.test(stripped) || sig.re.test(htmlOrText)) {
        return { blocked: true, reason: sig.label };
      }
    }
  }

  return { blocked: false };
}

async function readResponseWithLimit(
  res: Response,
  maxBytes: number,
  deadlineMs: number,
): Promise<{ ok: true; text: string; bytes: number } | { ok: false; reason: 'too_large' | 'timeout' }> {
  const clHeader = res.headers.get('content-length');
  if (clHeader) {
    const declared = Number.parseInt(clHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, reason: 'too_large' };
    }
  }

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        if (Date.now() >= deadlineMs) {
          await reader.cancel().catch(() => undefined);
          return { ok: false, reason: 'timeout' };
        }
        const readStep = await runWithDeadline(reader.read(), deadlineMs, '正文读取');
        if (readStep.done) break;
        if (readStep.value) {
          total += readStep.value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return { ok: false, reason: 'too_large' };
          }
          chunks.push(readStep.value);
        }
      }
    } catch (err) {
      await reader.cancel().catch(() => undefined);
      if (err instanceof Error && err.message.includes('超时')) {
        return { ok: false, reason: 'timeout' };
      }
      throw err;
    } finally {
      reader.releaseLock();
    }
    const merged = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
    return { ok: true, text: merged.toString('utf8'), bytes: total };
  }

  const buf = Buffer.from(await runWithDeadline(res.arrayBuffer(), deadlineMs, '正文读取'));
  if (buf.byteLength > maxBytes) return { ok: false, reason: 'too_large' };
  return { ok: true, text: buf.toString('utf8'), bytes: buf.byteLength };
}

function requestWithPinnedIp(options: {
  url: URL;
  pinnedAddress: string;
  pinnedFamily: 4 | 6;
  headers: Record<string, string>;
  deadlineMs: number;
  maxBytes: number;
}): Promise<PinnedHttpResponse> {
  return new Promise((resolvePromise, rejectPromise) => {
    const remaining = options.deadlineMs - Date.now();
    if (remaining <= 0) {
      rejectPromise(new Error('请求超时（超过总超时限制）'));
      return;
    }

    const isHttps = options.url.protocol === 'https:';
    const cleanHost = options.url.hostname.replace(/^\[|\]$/g, '');
    const pinnedLookup = (
      _hostname: string,
      lookupOpts: unknown,
      cb: (...args: unknown[]) => void,
    ) => {
      const callback = typeof lookupOpts === 'function' ? (lookupOpts as (...args: unknown[]) => void) : cb;
      const wantAll =
        typeof lookupOpts === 'object' &&
        lookupOpts !== null &&
        Boolean((lookupOpts as { all?: boolean }).all);
      if (wantAll) {
        callback(null, [{ address: options.pinnedAddress, family: options.pinnedFamily }]);
      } else {
        callback(null, options.pinnedAddress, options.pinnedFamily);
      }
    };

    const reqOptions: https.RequestOptions = {
      protocol: options.url.protocol,
      hostname: cleanHost,
      port: options.url.port ? Number(options.url.port) : isHttps ? 443 : 80,
      path: `${options.url.pathname || '/'}${options.url.search || ''}`,
      method: 'GET',
      headers: {
        ...options.headers,
        host: options.url.host,
      },
      lookup: pinnedLookup as unknown as http.RequestOptions['lookup'],
      ...(isHttps && isIP(cleanHost) === 0 ? { servername: cleanHost } : {}),
    };

    let settled = false;
    let activeRes: http.IncomingMessage | null = null;
    const finishOk = (val: PinnedHttpResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(val);
    };
    const finishErr = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(err);
    };

    const req = (isHttps ? https : http).request(reqOptions, (res) => {
      activeRes = res;
      const status = res.statusCode ?? 0;
      const normalizedHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.headers)) {
        if (typeof v === 'string') normalizedHeaders[k.toLowerCase()] = v;
        else if (Array.isArray(v)) normalizedHeaders[k.toLowerCase()] = v.join(', ');
      }

      // Discard body and release socket cleanly on redirects or non-2xx responses
      if ((status >= 300 && status < 400) || status < 200 || status >= 400) {
        res.resume();
        res.destroy();
        finishOk({ status, headers: normalizedHeaders, body: '', bytes: 0 });
        return;
      }

      const declaredLen = normalizedHeaders['content-length']
        ? Number.parseInt(normalizedHeaders['content-length'], 10)
        : Number.NaN;
      if (Number.isFinite(declaredLen) && declaredLen > options.maxBytes) {
        res.resume();
        res.destroy();
        req.destroy();
        finishOk({ status, headers: normalizedHeaders, body: '', bytes: declaredLen, bodyTooLarge: true });
        return;
      }

      const chunks: Buffer[] = [];
      let total = 0;

      res.on('data', (chunk: Buffer | string) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.byteLength;
        if (total > options.maxBytes) {
          res.resume();
          res.destroy();
          req.destroy();
          finishOk({ status, headers: normalizedHeaders, body: '', bytes: total, bodyTooLarge: true });
          return;
        }
        chunks.push(buf);
      });

      res.on('end', () => {
        if (settled) return;
        const merged = Buffer.concat(chunks);
        finishOk({
          status,
          headers: normalizedHeaders,
          body: merged.toString('utf8'),
          bytes: total,
        });
      });

      res.on('error', (err) => {
        if (settled) return;
        finishErr(err instanceof Error ? err : new Error(String(err)));
      });
    });

    const timer = setTimeout(() => {
      if (activeRes) {
        activeRes.resume();
        activeRes.destroy();
      }
      req.destroy(new Error('请求超时（超过总超时限制）'));
      finishErr(new Error('请求超时（超过总超时限制）'));
    }, remaining);

    req.on('error', (err) => {
      finishErr(err instanceof Error ? err : new Error(String(err)));
    });

    req.end();
  });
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
  const deadlineMs = Date.now() + timeoutMs;
  const customFetchImpl = options?.deps?.fetchImpl;
  const requestImpl = options?.deps?.requestImpl || requestWithPinnedIp;

  let currentUrlStr = rawUrl.trim();
  let redirects = 0;

  while (true) {
    if (Date.now() >= deadlineMs) {
      return {
        ok: false,
        code: 'NETWORK_ERROR',
        message: `抓取失败：总耗时超过上限（${timeoutMs}ms）。`,
        guidance: COMPLIANCE_GUIDANCE,
      };
    }

    const check = await validateUrlForSsrf(currentUrlStr, options?.deps, deadlineMs);
    if (!check.ok) return check;

    const reqHeaders = {
      'user-agent': 'QucekuCLI/2.0 (Local Archiver; +https://quceku.app)',
      accept: 'text/html,application/xhtml+xml,text/plain,text/markdown;q=0.9,*/*;q=0.5',
    };

    let status = 0;
    let locationHeader: string | null = null;
    let contentType = 'text/html';
    let bodyText = '';
    let bodyBytes = 0;
    let bodyTooLarge = false;

    if (customFetchImpl) {
      const remaining = deadlineMs - Date.now();
      if (remaining <= 0) {
        return {
          ok: false,
          code: 'NETWORK_ERROR',
          message: `抓取失败：总耗时超过上限（${timeoutMs}ms）。`,
          guidance: COMPLIANCE_GUIDANCE,
        };
      }
      const controller = new AbortController();
      const abortTimer = setTimeout(() => controller.abort(new Error('请求超时（超过总超时限制）')), remaining);
      let res: Response;
      try {
        res = await runWithDeadline(
          customFetchImpl(check.url.href, {
            method: 'GET',
            redirect: 'manual',
            headers: reqHeaders,
            signal: controller.signal,
          }),
          deadlineMs,
          '网页请求',
        );
      } catch (err) {
        clearTimeout(abortTimer);
        return {
          ok: false,
          code: 'NETWORK_ERROR',
          message: `抓取失败：${err instanceof Error ? err.message : String(err)}`,
          guidance: COMPLIANCE_GUIDANCE,
        };
      }

      status = res.status;
      locationHeader = res.headers.get('location');
      contentType = res.headers.get('content-type') || 'text/html';

      if (status >= 300 && status < 400) {
        clearTimeout(abortTimer);
        await res.body?.cancel().catch(() => undefined);
      } else if (status >= 200 && status < 300) {
        try {
          const readRes = await readResponseWithLimit(res, maxBytes, deadlineMs);
          if (!readRes.ok) {
            if (readRes.reason === 'timeout') {
              return {
                ok: false,
                code: 'NETWORK_ERROR',
                status,
                message: `抓取失败：正文读取超过总超时上限（${timeoutMs}ms）。`,
                guidance: COMPLIANCE_GUIDANCE,
              };
            }
            bodyTooLarge = true;
          } else {
            bodyText = readRes.text;
            bodyBytes = readRes.bytes;
          }
        } catch (err) {
          return {
            ok: false,
            code: 'NETWORK_ERROR',
            status,
            message: `抓取失败：${err instanceof Error ? err.message : String(err)}`,
            guidance: COMPLIANCE_GUIDANCE,
          };
        } finally {
          clearTimeout(abortTimer);
        }
      } else {
        clearTimeout(abortTimer);
        await res.body?.cancel().catch(() => undefined);
      }
    } else {
      try {
        const res = await requestImpl({
          url: check.url,
          pinnedAddress: check.pinnedAddress,
          pinnedFamily: check.pinnedFamily,
          headers: reqHeaders,
          deadlineMs,
          maxBytes,
        });
        status = res.status;
        locationHeader = res.headers.location || null;
        contentType = res.headers['content-type'] || 'text/html';
        bodyText = res.body;
        bodyBytes = res.bytes;
        bodyTooLarge = Boolean(res.bodyTooLarge);
      } catch (err) {
        return {
          ok: false,
          code: 'NETWORK_ERROR',
          message: `抓取失败：${err instanceof Error ? err.message : String(err)}`,
          guidance: COMPLIANCE_GUIDANCE,
        };
      }
    }

    if (status >= 300 && status < 400) {
      if (!locationHeader) {
        return {
          ok: false,
          code: 'NETWORK_ERROR',
          status,
          message: `收到 HTTP ${status} 重定向但缺少 Location 响应头。`,
          guidance: COMPLIANCE_GUIDANCE,
        };
      }
      redirects += 1;
      if (redirects > maxRedirects) {
        return {
          ok: false,
          code: 'TOO_MANY_REDIRECTS',
          status,
          message: `重定向次数超过上限（最多 ${maxRedirects} 跳），已中止抓取。`,
          guidance: COMPLIANCE_GUIDANCE,
        };
      }
      try {
        currentUrlStr = new URL(locationHeader, check.url).href;
      } catch {
        return {
          ok: false,
          code: 'INVALID_URL',
          status,
          message: `重定向目标地址无效：${locationHeader}`,
        };
      }
      continue;
    }

    if (status === 401 || status === 403 || status === 429 || status === 451) {
      return {
        ok: false,
        code: 'ACCESS_CONTROL',
        status,
        message: `该页面受访问限制或登录保护（HTTP ${status}），趣策库严格遵守网站规则，不绕过登录墙或反爬限制。${COMPLIANCE_GUIDANCE}`,
        guidance: COMPLIANCE_GUIDANCE,
      };
    }

    if (status < 200 || status >= 300) {
      return {
        ok: false,
        code: 'NETWORK_ERROR',
        status,
        message: `抓取失败（HTTP ${status}）。${COMPLIANCE_GUIDANCE}`,
        guidance: COMPLIANCE_GUIDANCE,
      };
    }

    if (bodyTooLarge) {
      return {
        ok: false,
        code: 'BODY_TOO_LARGE',
        status,
        message: `页面体积超过上限（5 MiB），已中止下载。${COMPLIANCE_GUIDANCE}`,
        guidance: COMPLIANCE_GUIDANCE,
      };
    }

    const gate = detectAccessControlPage(bodyText);
    if (gate.blocked) {
      return {
        ok: false,
        code: 'ACCESS_CONTROL',
        status,
        message: `检测到目标页面返回「${gate.reason}」，趣策库严禁绕过登录墙或验证码。${COMPLIANCE_GUIDANCE}`,
        guidance: COMPLIANCE_GUIDANCE,
      };
    }

    return {
      ok: true,
      finalUrl: check.url.href,
      status,
      contentType,
      body: bodyText,
      bytes: bodyBytes,
      redirectCount: redirects,
    };
  }
}
