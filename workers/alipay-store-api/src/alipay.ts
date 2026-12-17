/**
 * 支付宝 AI 付（Vibe Pay）RSA2（SHA256withRSA）签名、验签与网关调用
 * ---------------------------------------------------------------------------
 * 纯 Web Crypto API（crypto.subtle）实现，零 Node 原生 crypto 依赖，兼容
 * Cloudflare Workers 运行时。
 *
 * 待签名字符串规则（与支付宝开放平台 RSA2 规范一致，出站与入站必须区分）：
 *   - 出站网关请求签名（page.pay / trade.query / trade.close / trade.refund /
 *     trade.fastpay.refund.query）：仅剔除 sign 与空值，**必须保留 sign_type 参与签名**；
 *   - 入站异步通知验签（POST /api/alipay/notify）：剔除 sign、sign_type 与空值；
 *   其余步骤相同：
 *   1. 按参数名 ASCII 码升序排序；
 *   2. 以 key=value 用 & 拼接，UTF-8 编码后做 RSASSA-PKCS1-v1_5 + SHA-256；
 *   3. 签名结果 Base64 编码。
 */

export const RSA2_SIGN_TYPE = 'RSA2';
export const PAGE_PAY_METHOD = 'alipay.trade.page.pay';
export const PAGE_PAY_PRODUCT_CODE = 'FAST_INSTANT_TRADE_PAY';
export const TRADE_QUERY_METHOD = 'alipay.trade.query';
export const TRADE_REFUND_METHOD = 'alipay.trade.refund';
export const TRADE_REFUND_QUERY_METHOD = 'alipay.trade.fastpay.refund.query';
export const TRADE_CLOSE_METHOD = 'alipay.trade.close';

export const SANDBOX_GATEWAY_URL = 'https://openapi-sandbox.dl.alipaydev.com/gateway.do';
export const PRODUCTION_GATEWAY_URL = 'https://openapi.alipay.com/gateway.do';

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
  if (/-----BEGIN RSA PUBLIC KEY-----/.test(normalized)) {
    throw new Error('公钥为 PKCS#1 格式，请转换为 SPKI（-----BEGIN PUBLIC KEY-----）后使用');
  }
  return crypto.subtle.importKey(
    'spki',
    pemToArrayBuffer(normalized),
    RSA_ALGORITHM,
    false,
    ['verify']
  );
}

type AlipaySignParams = Record<string, string | number | undefined | null>;

function buildSortedSignContent(params: AlipaySignParams, excludedKeys: readonly string[]): string {
  const keys = Object.keys(params)
    .filter((key) => !excludedKeys.includes(key))
    .filter((key) => {
      const value = params[key];
      return value !== undefined && value !== null && String(value) !== '';
    })
    .sort();
  return keys.map((key) => `${key}=${String(params[key])}`).join('&');
}

/**
 * 构造支付宝「出站网关请求」待签名字符串。
 * 按开放平台 RSA2 规范：仅剔除 sign 与空值，必须保留 sign_type 参与签名。
 */
export function buildRequestSignContent(params: AlipaySignParams): string {
  return buildSortedSignContent(params, ['sign']);
}

/**
 * 构造支付宝「入站异步通知」待验签字符串。
 * 按开放平台规范：同时剔除 sign、sign_type 与空值。
 */
export function buildNotifySignContent(params: AlipaySignParams): string {
  return buildSortedSignContent(params, ['sign', 'sign_type']);
}

/** 使用应用私钥对参数进行 RSA2 签名，返回 Base64 字符串 */
export async function signRsa2(content: string, privateKeyPem: string): Promise<string> {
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

/** 给请求参数追加 sign（保留 sign_type=RSA2 并纳入出站待签名串） */
export async function signAlipayParams(
  params: Record<string, string>,
  privateKeyPem: string
): Promise<Record<string, string>> {
  const withSignType: Record<string, string> = { ...params, sign_type: RSA2_SIGN_TYPE };
  const content = buildRequestSignContent(withSignType);
  const sign = await signRsa2(content, privateKeyPem);
  return { ...withSignType, sign };
}

/** 验证支付宝异步通知参数（要求 sign_type 为 RSA2；待验签串剔除 sign 与 sign_type） */
export async function verifyAlipayNotify(
  params: Record<string, string>,
  publicKeyPem: string
): Promise<boolean> {
  const sign = params.sign;
  if (!sign) return false;
  if (!params.sign_type) return false;
  if (params.sign_type !== RSA2_SIGN_TYPE) return false;
  const content = buildNotifySignContent(params);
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

export interface AlipayRequestBaseOptions {
  appId: string;
  privateKeyPem: string;
  timestamp?: string;
  notifyUrl?: string;
  returnUrl?: string;
}

export interface AlipayApiRequestOptions extends AlipayRequestBaseOptions {
  method: string;
  bizContent: Record<string, unknown>;
}

/** 构造并签名通用支付宝 OpenAPI 请求参数（公共参数 + biz_content） */
export async function buildAlipayRequestParams(
  options: AlipayApiRequestOptions
): Promise<Record<string, string>> {
  const params: Record<string, string> = {
    app_id: options.appId,
    method: options.method,
    format: 'JSON',
    charset: 'utf-8',
    sign_type: RSA2_SIGN_TYPE,
    timestamp: options.timestamp || formatAlipayTimestamp(),
    version: '1.0',
    biz_content: JSON.stringify(options.bizContent),
  };
  if (options.notifyUrl) params.notify_url = options.notifyUrl;
  if (options.returnUrl) params.return_url = options.returnUrl;
  return signAlipayParams(params, options.privateKeyPem);
}

// ===================== alipay.trade.page.pay（电脑网站 / 手机浏览器 H5 统一收银台） =====================

export interface PagePayRequestOptions {
  appId: string;
  privateKeyPem: string;
  outTradeNo: string;
  /** 两位小数金额字符串，例如 "199.00" */
  amount: string;
  subject: string;
  /** 支付完成后回跳地址（必须经过服务端 Origin 白名单校验） */
  returnUrl: string;
  /** 异步通知地址（未配置公网地址时省略，改由服务端主动查单兜底） */
  notifyUrl?: string;
  /** 订单超时关单时间，例如 "15m" */
  timeoutExpress?: string;
  timestamp?: string;
}

/** 构造并签名 alipay.trade.page.pay 参数（product_code=FAST_INSTANT_TRADE_PAY） */
export async function buildPagePayParams(options: PagePayRequestOptions): Promise<Record<string, string>> {
  const bizContent: Record<string, string> = {
    out_trade_no: options.outTradeNo,
    total_amount: options.amount,
    subject: options.subject,
    product_code: PAGE_PAY_PRODUCT_CODE,
  };
  if (options.timeoutExpress) bizContent.timeout_express = options.timeoutExpress;
  return buildAlipayRequestParams({
    appId: options.appId,
    privateKeyPem: options.privateKeyPem,
    method: PAGE_PAY_METHOD,
    bizContent,
    returnUrl: options.returnUrl,
    notifyUrl: options.notifyUrl,
    timestamp: options.timestamp,
  });
}

/** 旧版当面付预下单参数（向后兼容保留，新链路不再使用） */
export interface PrecreateRequestOptions {
  appId: string;
  privateKeyPem: string;
  outTradeNo: string;
  amount: string;
  subject: string;
  notifyUrl: string;
  timestamp?: string;
}

export async function buildPrecreateParams(
  options: PrecreateRequestOptions
): Promise<Record<string, string>> {
  return buildAlipayRequestParams({
    appId: options.appId,
    privateKeyPem: options.privateKeyPem,
    method: 'alipay.trade.precreate',
    notifyUrl: options.notifyUrl,
    timestamp: options.timestamp,
    bizContent: {
      out_trade_no: options.outTradeNo,
      total_amount: options.amount,
      subject: options.subject,
    },
  });
}

// ===================== 服务端主动查单 / 退款 / 退款查询 / 关单 =====================

export interface TradeQueryOptions {
  appId: string;
  privateKeyPem: string;
  outTradeNo: string;
  timestamp?: string;
}

export async function buildTradeQueryParams(options: TradeQueryOptions): Promise<Record<string, string>> {
  return buildAlipayRequestParams({
    appId: options.appId,
    privateKeyPem: options.privateKeyPem,
    method: TRADE_QUERY_METHOD,
    timestamp: options.timestamp,
    bizContent: { out_trade_no: options.outTradeNo },
  });
}

export interface RefundOptions {
  appId: string;
  privateKeyPem: string;
  outTradeNo: string;
  /** 退款金额，两位小数字符串 */
  refundAmount: string;
  /** 商户退款请求号（同一订单多次部分退款必须唯一） */
  outRequestNo: string;
  reason?: string;
  timestamp?: string;
}

export async function buildRefundParams(options: RefundOptions): Promise<Record<string, string>> {
  const bizContent: Record<string, string> = {
    out_trade_no: options.outTradeNo,
    refund_amount: options.refundAmount,
    out_request_no: options.outRequestNo,
  };
  if (options.reason) bizContent.refund_reason = options.reason;
  return buildAlipayRequestParams({
    appId: options.appId,
    privateKeyPem: options.privateKeyPem,
    method: TRADE_REFUND_METHOD,
    timestamp: options.timestamp,
    bizContent,
  });
}

export interface RefundQueryOptions {
  appId: string;
  privateKeyPem: string;
  outTradeNo: string;
  outRequestNo: string;
  timestamp?: string;
}

export async function buildRefundQueryParams(options: RefundQueryOptions): Promise<Record<string, string>> {
  return buildAlipayRequestParams({
    appId: options.appId,
    privateKeyPem: options.privateKeyPem,
    method: TRADE_REFUND_QUERY_METHOD,
    timestamp: options.timestamp,
    bizContent: {
      out_trade_no: options.outTradeNo,
      out_request_no: options.outRequestNo,
    },
  });
}

export interface CloseOptions {
  appId: string;
  privateKeyPem: string;
  outTradeNo: string;
  timestamp?: string;
}

export async function buildCloseParams(options: CloseOptions): Promise<Record<string, string>> {
  return buildAlipayRequestParams({
    appId: options.appId,
    privateKeyPem: options.privateKeyPem,
    method: TRADE_CLOSE_METHOD,
    timestamp: options.timestamp,
    bizContent: { out_trade_no: options.outTradeNo },
  });
}

// ===================== 网关地址 =====================

/** 按环境返回默认网关；兼容旧调用方式（boolean sandbox） */
export function getAlipayGatewayUrl(mode: boolean | string): string {
  const sandbox = typeof mode === 'boolean' ? mode : mode === 'sandbox';
  return sandbox ? SANDBOX_GATEWAY_URL : PRODUCTION_GATEWAY_URL;
}

/** 解析最终网关：自定义 ALIPAY_GATEWAY_URL 优先，否则按 sandbox / production 取默认网关 */
export function resolveAlipayGatewayUrl(
  customGatewayUrl: string | undefined,
  mode: 'sandbox' | 'production'
): string {
  const custom = String(customGatewayUrl ?? '').trim();
  if (custom) return custom;
  return getAlipayGatewayUrl(mode);
}

// ===================== 收银台自动提交表单 HTML =====================

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 生成支付宝官方 pageExecute 风格的 POST 自动跳转表单：
 * <form method="POST" action="<gateway>?charset=utf-8"> 隐藏域为全部已签名参数。
 */
export function buildAutoSubmitFormHtml(gatewayUrl: string, params: Record<string, string>): string {
  const action = `${gatewayUrl}${gatewayUrl.includes('?') ? '&' : '?'}charset=utf-8`;
  const inputs = Object.keys(params)
    .sort()
    .map(
      (key) =>
        `      <input type="hidden" name="${escapeHtml(key)}" value="${escapeHtml(params[key])}" />`
    )
    .join('\n');
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex,nofollow" />
  <title>正在前往支付宝收银台…</title>
</head>
<body>
  <p style="font-family: system-ui, sans-serif; text-align: center; margin-top: 48px;">
    正在安全跳转到支付宝收银台，请稍候…
  </p>
  <form id="alipaysubmit" name="alipaysubmit" method="POST" action="${escapeHtml(action)}" accept-charset="utf-8">
${inputs}
    <noscript>
      <button type="submit" style="margin: 24px auto; display: block;">继续前往支付宝收银台</button>
    </noscript>
  </form>
  <script>document.forms['alipaysubmit'].submit();</script>
</body>
</html>`;
}

// ===================== 网关调用与响应验签 =====================

export interface AlipayGatewayResponse {
  httpStatus: number;
  rawText: string;
  nodeKey: string;
  node: Record<string, unknown> | null;
  sign: string;
}

/** 以 application/x-www-form-urlencoded POST 调用支付宝网关并解析响应节点（不在此处验签） */
export async function postAlipayGateway(
  gatewayUrl: string,
  params: Record<string, string>,
  method: string
): Promise<AlipayGatewayResponse> {
  const body = new URLSearchParams(params).toString();
  const response = await fetch(gatewayUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8',
    },
    body,
  });
  const rawText = await response.text();
  const nodeKey = `${method.replace(/\./g, '_')}_response`;
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    parsed = null;
  }
  let node: Record<string, unknown> | null = null;
  let sign = '';
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const root = parsed as Record<string, unknown>;
    const candidate = root[nodeKey];
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      node = candidate as Record<string, unknown>;
    }
    if (typeof root.sign === 'string') sign = root.sign;
  }
  return { httpStatus: response.status, rawText, nodeKey, node, sign };
}

/**
 * 从支付宝原始 JSON 响应文本中提取 `<nodeKey>` 对应的原始 JSON 对象子串。
 * 支付宝响应验签内容为响应节点的原样 JSON 文本（不做重新序列化）。
 */
export function extractJsonNodeRaw(rawText: string, key: string): string | null {
  const text = String(rawText || '');
  const marker = `"${key}"`;
  let searchFrom = 0;
  while (searchFrom < text.length) {
    const idx = text.indexOf(marker, searchFrom);
    if (idx < 0) return null;
    let i = idx + marker.length;
    while (i < text.length && /\s/.test(text[i])) i += 1;
    if (text[i] === ':') {
      i += 1;
      while (i < text.length && /\s/.test(text[i])) i += 1;
      if (text[i] === '{') {
        const start = i;
        let depth = 0;
        let inString = false;
        let escape = false;
        for (let j = start; j < text.length; j += 1) {
          const ch = text[j];
          if (inString) {
            if (escape) escape = false;
            else if (ch === '\\') escape = true;
            else if (ch === '"') inString = false;
          } else if (ch === '"') {
            inString = true;
          } else if (ch === '{') {
            depth += 1;
          } else if (ch === '}') {
            depth -= 1;
            if (depth === 0) return text.slice(start, j + 1);
          }
        }
        return null;
      }
    }
    searchFrom = idx + marker.length;
  }
  return null;
}

/** 校验支付宝同步响应签名：验签内容为响应节点原始 JSON 文本 */
export async function verifyAlipayResponseSign(
  rawText: string,
  nodeKey: string,
  sign: string,
  publicKeyPem: string
): Promise<boolean> {
  if (!sign || !publicKeyPem) return false;
  const nodeRaw = extractJsonNodeRaw(rawText, nodeKey);
  if (!nodeRaw) return false;
  return verifyRsa2(nodeRaw, sign, publicKeyPem);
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
