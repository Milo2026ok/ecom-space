/**
 * 支付宝当面付 RSA2（SHA256withRSA）签名与验签
 * ---------------------------------------------------------------------------
 * 纯 Web Crypto API（crypto.subtle）实现，零 Node 原生 crypto 依赖，兼容
 * Cloudflare Workers 运行时。
 *
 * 待签名字符串规则（与支付宝开放平台一致）：
 *   1. 剔除 sign 与 sign_type 字段，剔除值为空的参数；
 *   2. 按参数名 ASCII 码升序排序；
 *   3. 以 key=value 用 & 拼接，UTF-8 编码后做 RSASSA-PKCS1-v1_5 + SHA-256；
 *   4. 签名结果 Base64 编码。
 */

export const RSA2_SIGN_TYPE = 'RSA2';

const textEncoder = new TextEncoder();

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const cleaned = String(base64 || '').replace(/\s+/g, '');
  if (!cleaned) return new Uint8Array(0);
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** 将环境变量里的密钥规范化为 PEM；支持完整 PEM、转义 \n 与纯 Base64 */
export function normalizePem(raw: string, kind: 'private' | 'public'): string {
  let text = String(raw ?? '').trim();
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    text = text.slice(1, -1);
  }
  text = text.replace(/\\n/g, '\n').trim();
  if (text.includes('-----BEGIN')) {
    return text;
  }
  const body = text.replace(/\s+/g, '');
  if (!body) {
    throw new Error(`缺少${kind === 'private' ? '私钥' : '公钥'}`);
  }
  const label = kind === 'private' ? 'PRIVATE KEY' : 'PUBLIC KEY';
  const lines = body.match(/.{1,64}/g) || [body];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----`;
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const body = pem
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  const bytes = base64ToBytes(body);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

const RSA_ALGORITHM = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const;

async function importPrivateKey(privateKeyPem: string): Promise<CryptoKey> {
  const normalized = normalizePem(privateKeyPem, 'private');
  if (/-----BEGIN RSA PRIVATE KEY-----/.test(normalized)) {
    throw new Error('私钥为 PKCS#1 格式，请转换为 PKCS#8（-----BEGIN PRIVATE KEY-----）后使用');
  }
  return crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(normalized),
    RSA_ALGORITHM,
    false,
    ['sign']
  );
}

async function importPublicKey(publicKeyPem: string): Promise<CryptoKey> {
  const normalized = normalizePem(publicKeyPem, 'public');
  return crypto.subtle.importKey(
    'spki',
    pemToArrayBuffer(normalized),
    RSA_ALGORITHM,
    false,
    ['verify']
  );
}

/**
 * 构造支付宝待签名字符串。
 * 说明：sign 与 sign_type 均不参与签名（与支付宝开放平台规则一致）。
 */
export function buildSignContent(params: Record<string, string | number | undefined | null>): string {
  const keys = Object.keys(params)
    .filter((key) => key !== 'sign' && key !== 'sign_type')
    .filter((key) => {
      const value = params[key];
      return value !== undefined && value !== null && String(value) !== '';
    })
    .sort();
  return keys.map((key) => `${key}=${String(params[key])}`).join('&');
}

/** 使用应用私钥对参数进行 RSA2 签名，返回 Base64 字符串 */
export async function signRsa2(
  content: string,
  privateKeyPem: string
): Promise<string> {
  const key = await importPrivateKey(privateKeyPem);
  const signature = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    key,
    textEncoder.encode(content)
  );
  return bytesToBase64(new Uint8Array(signature));
}

/** 使用支付宝公钥验证 RSA2 签名；任何异常均返回 false */
export async function verifyRsa2(
  content: string,
  signatureBase64: string,
  publicKeyPem: string
): Promise<boolean> {
  try {
    if (!signatureBase64) return false;
    const key = await importPublicKey(publicKeyPem);
    const signature = base64ToBytes(signatureBase64);
    if (signature.length === 0) return false;
    const data = signature.buffer.slice(
      signature.byteOffset,
      signature.byteOffset + signature.byteLength
    ) as ArrayBuffer;
    return await crypto.subtle.verify(
      { name: 'RSASSA-PKCS1-v1_5' },
      key,
      data,
      textEncoder.encode(content)
    );
  } catch {
    return false;
  }
}

/** 给请求参数追加 sign（保留已有 sign_type=RSA2） */
export async function signAlipayParams(
  params: Record<string, string>,
  privateKeyPem: string
): Promise<Record<string, string>> {
  const withSignType: Record<string, string> = { ...params, sign_type: RSA2_SIGN_TYPE };
  const content = buildSignContent(withSignType);
  const sign = await signRsa2(content, privateKeyPem);
  return { ...withSignType, sign };
}

/** 验证支付宝异步通知参数（要求 sign_type 为 RSA2） */
export async function verifyAlipayNotify(
  params: Record<string, string>,
  publicKeyPem: string
): Promise<boolean> {
  const sign = params.sign;
  if (!sign) return false;
  if (params.sign_type && params.sign_type !== RSA2_SIGN_TYPE) return false;
  if (!params.sign_type) return false;
  const content = buildSignContent(params);
  return verifyRsa2(content, sign, publicKeyPem);
}

/** 生成支付宝要求的北京时间：yyyy-MM-dd HH:mm:ss（UTC+8） */
export function formatAlipayTimestamp(date: Date = new Date()): string {
  const beijing = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${beijing.getUTCFullYear()}-${pad(beijing.getUTCMonth() + 1)}-${pad(
    beijing.getUTCDate()
  )} ${pad(beijing.getUTCHours())}:${pad(beijing.getUTCMinutes())}:${pad(beijing.getUTCSeconds())}`;
}

export interface PrecreateRequestOptions {
  appId: string;
  privateKeyPem: string;
  outTradeNo: string;
  amount: string;
  subject: string;
  notifyUrl: string;
  timestamp?: string;
}

/** 构造并签名 alipay.trade.precreate 请求参数 */
export async function buildPrecreateParams(
  options: PrecreateRequestOptions
): Promise<Record<string, string>> {
  const params: Record<string, string> = {
    app_id: options.appId,
    method: 'alipay.trade.precreate',
    format: 'JSON',
    charset: 'utf-8',
    sign_type: RSA2_SIGN_TYPE,
    timestamp: options.timestamp || formatAlipayTimestamp(),
    version: '1.0',
    notify_url: options.notifyUrl,
    biz_content: JSON.stringify({
      out_trade_no: options.outTradeNo,
      total_amount: options.amount,
      subject: options.subject,
    }),
  };
  return signAlipayParams(params, options.privateKeyPem);
}

export function getAlipayGatewayUrl(sandbox: boolean): string {
  return sandbox
    ? 'https://openapi-sandbox.dl.alipaydev.com/gateway.do'
    : 'https://openapi.alipay.com/gateway.do';
}

/** 解析支付宝异步通知的 application/x-www-form-urlencoded 请求体 */
export function parseNotifyForm(body: string): Record<string, string> {
  const params: Record<string, string> = {};
  const search = new URLSearchParams(String(body || ''));
  search.forEach((value, key) => {
    params[key] = value;
  });
  return params;
}
