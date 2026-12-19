import { parseAmountToCents } from './catalog.ts';
import { isValidUpstreamUrl } from './sourcing.ts';
import { invalid, object, text, type Source, type Body } from './ai-data.ts';

// Use WHATWG canonical addresses (also normalizes octal, hex and shortened IPv4).
export function publicUrl(value: unknown): string {
  if (!isValidUpstreamUrl(value) || !/^https?:\/\//i.test(String(value)))
    invalid('仅允许无凭据的公网 HTTP(S) 链接');
  const url = new URL(String(value));
  const host = url.hostname.replace(/\.$/, '');
  if (host.startsWith('[')) {
    // Only global unicast, excluding transition, documentation and special use ranges.
    if (
      !/^\[[23][a-f\d]{3}:/.test(host) ||
      /^\[(?:2002:|2001:(?:0|[a-f\d]{1,2}|1[a-f\d]{2}|db8):|3fff:)/.test(host)
    )
      invalid('禁止访问非公网地址');
  } else if (/^[\d.]+$/.test(host)) {
    const [a, b, c] = host.split('.').map(Number);
    if (
      [0, 10, 127].includes(a) ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    )
      invalid('禁止访问非公网地址');
  } else if (
    !host.includes('.') ||
    /(?:^|\.)(?:localhost|local|internal|lan|home|arpa|localhost\.localdomain)$/.test(host) ||
    !host.split('.').every((label) => /^[a-z\d][a-z\d-]{0,62}$/.test(label))
  )
    invalid('禁止访问本地域名');
  return url.href;
}

// Restrict configurable regex to a literal prefix and a numeric capture, without arbitrary backtracking.
function pricePattern(raw: unknown) {
  const pattern = text(raw, 160, true);
  const captures = [
    String.raw`(\d+(?:\.\d{1,2})?)`,
    String.raw`(\d+(?:\.\d+)?)`,
    String.raw`([0-9.]+)`,
    String.raw`([\d.]+)`,
    String.raw`(\d+)`,
  ];
  const capture = captures.find((c) => pattern.endsWith(c));
  if (!capture) invalid('priceRegex 需以数字捕获组结尾');
  const prefix = pattern.slice(0, -capture.length).replaceAll('\\s*', '\\s{0,16}');
  if (!/^(?:[^\\.*+?|^$(){}[\]]|\\[.$]|\\s\{0,16\})*$/.test(prefix))
    invalid('priceRegex 仅支持文字前缀与空格匹配');
  return new RegExp(prefix + capture, 'i');
}
export function monitorConfig(value: unknown, mode: string, url: string): Body {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      invalid('monitorConfig 必须为合法 JSON');
    }
  }
  const config = object(value);
  const fields = [
    'checkUrl',
    'method',
    'priceJsonPath',
    'priceRegex',
    'inStockJsonPath',
    'inStockValues',
    'outOfStockText',
    'headers',
  ];
  if (Object.keys(config).some((k) => !fields.includes(k))) invalid('未知巡检选项');
  if (config.checkUrl !== undefined || mode !== 'manual_feed') publicUrl(config.checkUrl ?? url);
  if (config.method !== undefined && !['GET', 'POST'].includes(String(config.method)))
    invalid('巡检仅支持 GET 或 POST');
  for (const key of ['priceJsonPath', 'inStockJsonPath', 'outOfStockText'])
    if (key in config) text(config[key], 160, true);
  if ('priceRegex' in config) pricePattern(config.priceRegex);
  if (
    'inStockValues' in config &&
    (!Array.isArray(config.inStockValues) ||
      !config.inStockValues.length ||
      config.inStockValues.some((v) => !['boolean', 'number', 'string'].includes(typeof v)))
  )
    invalid('inStockValues 需要非空标量数组');
  if ('headers' in config) {
    for (const [key, v] of Object.entries(object(config.headers))) {
      if (
        !/^(?:accept|content-type|authorization|x-api-key|x-client-id|x-version)$/i.test(key) ||
        /[\r\n]/.test(text(v, 1024))
      )
        invalid('巡检请求头不合法');
    }
  }
  if (JSON.stringify(config).length > 4096) invalid('巡检配置过长');
  return config;
}
function lookup(data: unknown, path: unknown) {
  for (const part of String(path)
    .replace(/^\$\.?/, '')
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')) {
    if (!data || typeof data !== 'object' || !Object.hasOwn(data, part)) throw Error();
    data = (data as Body)[part];
  }
  if (!['boolean', 'number', 'string'].includes(typeof data)) throw Error();
  return String(data);
}
const blocked = () => ({
  lastCheckStatus: 'challenge_blocked',
  lastCheckMessage: '遇到人机验证，巡检已暂停。请改用 manual_feed 或接入正规分销 API。',
});
async function inspect(source: Source, signal: AbortSignal): Promise<Partial<Source>> {
  const config = monitorConfig(source.monitorConfig, source.monitorMode, source.url);
  const response = await fetch(publicUrl(config.checkUrl ?? source.url), {
    method: String(config.method ?? 'GET'),
    signal,
    redirect: 'manual',
    headers: config.headers as Record<string, string> | undefined,
  });
  if (response.headers.has('cf-mitigated')) return blocked();
  const reader = response.body?.getReader();
  if (!reader) throw Error();
  const decoder = new TextDecoder();
  let body = '',
    size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      const part = decoder.decode(value, { stream: true });
      if (/just a moment|challenge-platform|turnstile|captcha/i.test(body.slice(-32) + part))
        return blocked();
      if (size > 512 * 1024) throw Error();
      body += part;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  body += decoder.decode();
  if (!response.ok || !body.trim()) throw Error();
  const data = config.priceJsonPath || config.inStockJsonPath ? JSON.parse(body) : null;
  let stockStatus = source.stockStatus;
  if (config.inStockJsonPath) {
    const value = lookup(data, config.inStockJsonPath).toLowerCase();
    const allowed = config.inStockValues ?? [true, 1, 'in_stock', 'available', 'yes'];
    if ((allowed as unknown[]).some((v) => String(v).toLowerCase() === value)) stockStatus = 'in_stock';
    else if (config.inStockValues || ['false', '0', 'out_of_stock', 'sold_out', 'no'].includes(value))
      stockStatus = 'out_of_stock';
    else throw Error();
  } else if (config.outOfStockText) {
    stockStatus = body.includes(String(config.outOfStockText)) ? 'out_of_stock' : 'in_stock';
  }
  let costCents = source.costCents;
  if (config.priceJsonPath || config.priceRegex) {
    const raw = config.priceJsonPath
      ? lookup(data, config.priceJsonPath)
      : pricePattern(config.priceRegex).exec(body)?.[1];
    const cost = parseAmountToCents(raw);
    if (cost === null) throw Error();
    costCents = cost;
  }
  return {
    costCents,
    stockStatus,
    lastCheckStatus: stockStatus === 'in_stock' ? 'ok' : 'out_of_stock',
    lastCheckMessage: '',
  };
}
export async function checkSource(source: Source): Promise<Partial<Source>> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      inspect(source, controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(Error());
        }, 8000);
      }),
    ]);
  } catch {
    return { lastCheckStatus: 'error', lastCheckMessage: '巡检超时、响应异常或字段不完整，保留原库存与进价' };
  } finally {
    clearTimeout(timer);
  }
}
