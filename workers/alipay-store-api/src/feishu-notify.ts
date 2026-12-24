/**
 * 飞书自定义机器人推送模块（0008_upstream_sourcing_and_feishu_notify.sql）
 * ---------------------------------------------------------------------------
 * 能力：
 *  - 飞书 Webhook 配置读写：store_settings.key = 'feishu_notify_config'，
 *    未配置 webhookUrl 时回退 Worker Env：FEISHU_BOT_WEBHOOK_URL / FEISHU_BOT_SIGNING_SECRET；
 *  - 严防 SSRF：Webhook 仅允许 https://open.feishu.cn/open-apis/bot/v2/hook/<token>
 *    或 https://open.larksuite.com/open-apis/bot/v2/hook/<token>，拒绝其它域名 / HTTP / 内网 IP /
 *    带账号密码 / 带端口或查询串的地址；
 *  - 管理端读取严格脱敏：绝不返回完整 Webhook 或签名密钥，仅返回掩码与 hasSigningSecret；
 *  - 飞书签名：HMAC-SHA256(key = "<timestamp>\n<signingSecret>", data = "") -> Base64，
 *    timestamp / sign 置于请求 JSON 顶层；
 *  - 三类交互卡片：新订单已付款（绿）、人工接单待核款（蓝）、低库存/缺货预警（橙/红），
 *    以及连通测试卡片；
 *  - 幂等去重：store_notify_logs.dedup_key 唯一；重放支付回调绝不重复推送；
 *  - 绝不阻塞收款主流程：所有推送通过 scheduleTask 以非阻塞方式触发（优先 ctx.waitUntil），
 *    内部捕获全部异常，5 秒超时，失败仅写日志。
 *
 * 注意：本模块不 import store.ts / catalog-promo.ts，避免循环依赖。
 */

import type { Env } from './types.ts';
import { formatCents } from './catalog.ts';
import { ApiError } from './errors.ts';
import { withKeyLock } from './locks.ts';
import {
  computeOrderSourcingMetrics,
  getSourcingForSku,
  isSourcingSchemaReady,
  type SkuSourcing,
} from './sourcing.ts';

/* -------------------------------------------------------------------------- */
/* 常量与类型                                                                  */
/* -------------------------------------------------------------------------- */

export const FEISHU_SETTINGS_KEY = 'feishu_notify_config';
export const FEISHU_REQUEST_TIMEOUT_MS = 5000;

const FEISHU_ALLOWED_HOSTS = new Set(['open.feishu.cn', 'open.larksuite.com']);
const FEISHU_WEBHOOK_PATH_PREFIX = '/open-apis/bot/v2/hook/';
const MAX_WEBHOOK_URL_LENGTH = 500;
const MAX_SIGNING_SECRET_LENGTH = 256;

export type FeishuConfigSource = 'settings' | 'env' | 'none';
export type SourceEvent = 'source_switched' | 'sku_auto_offline' | 'challenge_blocked' | 'low_margin';
export type FeishuEventType =
  | 'order_paid'
  | 'order_manual'
  | 'low_stock'
  | 'test'
  | 'ai_heartbeat_offline'
  | 'ai_heartbeat_recovered'
  | 'ai_write_receipt'
  | 'ai_approval_pending'
  | SourceEvent;

export function scheduleSourceNotify(
  env: Env, ctx: WaitUntilLike | undefined, eventType: SourceEvent,
  auditId: string, skuId: string, name: string, message: string
): void {
  const titles = {
    source_switched: '已切换主货源', sku_auto_offline: '全部货源断货，已自动下架',
    challenge_blocked: '巡检遇到人机验证', low_margin: '会员毛利率低于 15%',
  };
  const summary = `${titles[eventType]}｜${name}`;
  scheduleTask(ctx, () => dispatchFeishuEvent(env, {
    eventType, dedupKey: `${eventType}:${auditId}`, orderId: '', skuId,
    switchKey: 'notifyOnLowStock', summary,
    buildCard: () => buildInteractiveCard(eventType === 'sku_auto_offline' ? 'red' : 'orange',
      summary, [`商品 ${name}（${skuId}）`, message]),
  }));
}
export type FeishuSwitchKey =
  | 'notifyOnPaid'
  | 'notifyOnManualOrder'
  | 'notifyOnLowStock'
  | 'notifyOnAiHeartbeat';

/** 与 Cloudflare Workers ExecutionContext 结构兼容的最小接口 */
export interface WaitUntilLike {
  waitUntil?: (promise: Promise<unknown>) => void;
}

export interface FeishuNotifyConfig {
  enabled: boolean;
  notifyOnPaid: boolean;
  notifyOnManualOrder: boolean;
  notifyOnLowStock: boolean;
  notifyOnAiHeartbeat: boolean;
  webhookUrl: string;
  signingSecret: string;
  source: FeishuConfigSource;
}

export interface FeishuPublicConfig {
  enabled: boolean;
  notifyOnPaid: boolean;
  notifyOnManualOrder: boolean;
  notifyOnLowStock: boolean;
  notifyOnAiHeartbeat: boolean;
  webhookConfigured: boolean;
  webhookMasked: string;
  hasSigningSecret: boolean;
  source: FeishuConfigSource;
}

export interface FeishuSendResult {
  ok: boolean;
  httpStatus: number;
  latencyMs: number;
  feishuCode: number | null;
  feishuMsg: string;
  error: string;
}

export interface NotifyEventOutcome {
  status: 'sent' | 'failed' | 'skipped';
  duplicate?: boolean;
  reason?: string;
  httpStatus?: number;
  latencyMs?: number;
  feishuCode?: number | null;
  feishuMsg?: string;
  error?: string;
}

interface StoredFeishuConfig {
  enabled?: boolean;
  webhookUrl?: string;
  signingSecret?: string;
  notifyOnPaid?: boolean;
  notifyOnManualOrder?: boolean;
  notifyOnLowStock?: boolean;
  notifyOnAiHeartbeat?: boolean;
}

/* -------------------------------------------------------------------------- */
/* 基础工具                                                                    */
/* -------------------------------------------------------------------------- */

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function getStoreDb(env: Env): Env['STORE_DB'] | null {
  const db = env && env.STORE_DB;
  if (!db || typeof db.prepare !== 'function') return null;
  return db;
}

function randomHexLocal(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function formatYuanSigned(cents: number): string {
  const n = Number.isFinite(cents) ? Math.trunc(cents) : 0;
  return n < 0 ? `-¥${formatCents(-n)}` : `¥${formatCents(n)}`;
}

function parseTimeSafe(value: unknown): Date {
  if (typeof value === 'string' && value) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return new Date(ms);
  }
  return new Date();
}

function shanghaiParts(date: Date): {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
} {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    const map: Record<string, string> = {};
    for (const part of fmt.formatToParts(date)) {
      if (part.type !== 'literal') map[part.type] = part.value;
    }
    return {
      year: map.year || '1970',
      month: map.month || '01',
      day: map.day || '01',
      hour: map.hour || '00',
      minute: map.minute || '00',
      second: map.second || '00',
    };
  } catch {
    const iso = date.toISOString();
    return {
      year: iso.slice(0, 4),
      month: iso.slice(5, 7),
      day: iso.slice(8, 10),
      hour: iso.slice(11, 13),
      minute: iso.slice(14, 16),
      second: iso.slice(17, 19),
    };
  }
}

/** 格式化为 Asia/Shanghai 的 YYYY-MM-DD HH:mm:ss */
export function formatShanghaiTime(date: Date = new Date()): string {
  const p = shanghaiParts(date);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

/** Asia/Shanghai 小时桶：yyyyMMddHH（低库存去重键用） */
export function shanghaiHourBucket(date: Date = new Date()): string {
  const p = shanghaiParts(date);
  return `${p.year}${p.month}${p.day}${p.hour}`;
}

/* -------------------------------------------------------------------------- */
/* SSRF 白名单与脱敏                                                           */
/* -------------------------------------------------------------------------- */

/**
 * 严格校验飞书/Lark 自定义机器人 Webhook 地址：
 * 仅允许 https 协议 + 精确域名（open.feishu.cn / open.larksuite.com）+
 * 路径前缀 /open-apis/bot/v2/hook/ + 单段 token（[A-Za-z0-9_-]{1,256}）；
 * 拒绝其它域名、内网 IP、HTTP、带账号密码、显式端口、查询串、片段或空白字符。
 * 返回规范化后的 URL 字符串；非法返回 null。
 */
export function normalizeFeishuWebhookUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text || text.length > MAX_WEBHOOK_URL_LENGTH) return null;
  if (/[\s\u0000-\u001f\u007f]/.test(text)) return null;
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (!FEISHU_ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port) return null;
  if (parsed.search || parsed.hash) return null;
  if (!parsed.pathname.startsWith(FEISHU_WEBHOOK_PATH_PREFIX)) return null;
  const token = parsed.pathname.slice(FEISHU_WEBHOOK_PATH_PREFIX.length);
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(token)) return null;
  return `${parsed.origin}${parsed.pathname}`;
}

export function isValidFeishuWebhookUrl(raw: unknown): boolean {
  return normalizeFeishuWebhookUrl(raw) !== null;
}

/** 脱敏展示：https://open.feishu.cn/open-apis/bot/v2/hook/****abcd */
export function maskFeishuWebhook(webhookUrl: string): string {
  const normalized = normalizeFeishuWebhookUrl(webhookUrl);
  if (!normalized) return '';
  const parsed = new URL(normalized);
  const token = parsed.pathname.slice(FEISHU_WEBHOOK_PATH_PREFIX.length);
  const tail = token.length > 4 ? token.slice(-4) : '';
  return `${parsed.origin}${FEISHU_WEBHOOK_PATH_PREFIX}****${tail}`;
}

/** 日志脱敏：替换 Webhook 完整地址、hook token、签名密钥与控制字符，并截断 */
function sanitizeLogText(raw: unknown, maxLength: number, secrets: string[]): string {
  let text = typeof raw === 'string' ? raw : '';
  for (const secret of secrets) {
    if (secret && secret.length >= 4) text = text.split(secret).join('***');
  }
  text = text.replace(/(\/open-apis\/bot\/v2\/hook\/)[A-Za-z0-9_-]+/g, '$1****');
  text = text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, maxLength);
}

/* -------------------------------------------------------------------------- */
/* 配置读写                                                                    */
/* -------------------------------------------------------------------------- */

async function readStoredFeishuConfig(env: Env): Promise<StoredFeishuConfig | null> {
  const db = getStoreDb(env);
  if (!db) return null;
  try {
    const row = await db
      .prepare('SELECT value_json FROM store_settings WHERE key = ? LIMIT 1')
      .bind(FEISHU_SETTINGS_KEY)
      .first<{ value_json?: unknown }>();
    if (!row || typeof row.value_json !== 'string') return null;
    const parsed = JSON.parse(row.value_json) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as StoredFeishuConfig;
  } catch {
    return null;
  }
}

async function writeStoredFeishuConfig(
  env: Env,
  config: {
    enabled: boolean;
    webhookUrl: string;
    signingSecret: string;
    notifyOnPaid: boolean;
    notifyOnManualOrder: boolean;
    notifyOnLowStock: boolean;
    notifyOnAiHeartbeat?: boolean;
  },
  nowIso: string
): Promise<void> {
  const db = getStoreDb(env);
  if (!db) {
    throw new ApiError(500, 'STORE_NOT_CONFIGURED', '服务端未绑定 D1 数据库 STORE_DB');
  }
  let settingsReady = false;
  try {
    const row = await db
      .prepare("SELECT COUNT(*) AS total FROM sqlite_master WHERE type = 'table' AND name = 'store_settings'")
      .bind()
      .first<{ total: number }>();
    settingsReady = Number(row?.total ?? 0) >= 1;
  } catch {
    settingsReady = false;
  }
  if (!settingsReady) {
    throw new ApiError(
      503,
      'STORE_SCHEMA_NOT_READY',
      '商店设置表尚未迁移（请先应用 0004_store_catalog_promo.sql）'
    );
  }
  await db
    .prepare(
      `INSERT INTO store_settings (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    )
    .bind(FEISHU_SETTINGS_KEY, JSON.stringify(config), nowIso)
    .run();
}

/**
 * 读取生效中的飞书配置：
 *  - settings 中存在合法 webhookUrl → source='settings'（签名密钥只取 settings）；
 *  - 否则回退 Env FEISHU_BOT_WEBHOOK_URL / FEISHU_BOT_SIGNING_SECRET → source='env'；
 *  - 否则 source='none'。
 * enabled：显式存储的布尔值优先；否则配置了合法 webhook 时自动启用，否则 false。
 */
export async function loadFeishuConfig(env: Env): Promise<FeishuNotifyConfig> {
  const stored = await readStoredFeishuConfig(env);
  const storedUrl = normalizeFeishuWebhookUrl(stored?.webhookUrl ?? '');
  let webhookUrl = '';
  let signingSecret = '';
  let source: FeishuConfigSource = 'none';
  if (storedUrl) {
    webhookUrl = storedUrl;
    source = 'settings';
    if (typeof stored?.signingSecret === 'string' && stored.signingSecret.trim()) {
      signingSecret = stored.signingSecret.trim().slice(0, MAX_SIGNING_SECRET_LENGTH);
    }
  } else {
    const envUrl = normalizeFeishuWebhookUrl(env?.FEISHU_BOT_WEBHOOK_URL ?? '');
    if (envUrl) {
      webhookUrl = envUrl;
      source = 'env';
      if (typeof env?.FEISHU_BOT_SIGNING_SECRET === 'string' && env.FEISHU_BOT_SIGNING_SECRET.trim()) {
        signingSecret = env.FEISHU_BOT_SIGNING_SECRET.trim().slice(0, MAX_SIGNING_SECRET_LENGTH);
      }
    }
  }
  const notifyOnPaid = typeof stored?.notifyOnPaid === 'boolean' ? stored.notifyOnPaid : true;
  const notifyOnManualOrder =
    typeof stored?.notifyOnManualOrder === 'boolean' ? stored.notifyOnManualOrder : true;
  const notifyOnLowStock = typeof stored?.notifyOnLowStock === 'boolean' ? stored.notifyOnLowStock : true;
  const notifyOnAiHeartbeat =
    typeof stored?.notifyOnAiHeartbeat === 'boolean' ? stored.notifyOnAiHeartbeat : true;
  const enabled = typeof stored?.enabled === 'boolean' ? stored.enabled : Boolean(webhookUrl);
  return {
    enabled,
    notifyOnPaid,
    notifyOnManualOrder,
    notifyOnLowStock,
    notifyOnAiHeartbeat,
    webhookUrl,
    signingSecret,
    source,
  };
}

/** 管理端脱敏视图：绝不包含完整 webhookUrl / signingSecret */
export function toPublicFeishuConfig(config: FeishuNotifyConfig): FeishuPublicConfig {
  return {
    enabled: Boolean(config.webhookUrl) && config.enabled,
    notifyOnPaid: config.notifyOnPaid,
    notifyOnManualOrder: config.notifyOnManualOrder,
    notifyOnLowStock: config.notifyOnLowStock,
    notifyOnAiHeartbeat: config.notifyOnAiHeartbeat,
    webhookConfigured: Boolean(config.webhookUrl),
    webhookMasked: config.webhookUrl ? maskFeishuWebhook(config.webhookUrl) : '',
    hasSigningSecret: Boolean(config.signingSecret),
    source: config.source,
  };
}

/* -------------------------------------------------------------------------- */
/* 飞书签名与 HTTP 发送                                                        */
/* -------------------------------------------------------------------------- */

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

/**
 * 飞书自定义机器人签名：
 * key = `${timestamp}\n${signingSecret}`，message = 空字符串，HMAC-SHA256 后 Base64。
 */
export async function computeFeishuSign(timestamp: string, signingSecret: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(`${timestamp}\n${signingSecret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(''));
  return bytesToBase64(new Uint8Array(signature));
}

async function postFeishuWebhook(
  webhookUrl: string,
  signingSecret: string,
  payload: Record<string, unknown>
): Promise<FeishuSendResult> {
  const startedAt = Date.now();
  const body: Record<string, unknown> = { ...payload };
  if (signingSecret) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    body.timestamp = timestamp;
    body.sign = await computeFeishuSign(timestamp, signingSecret);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try {
      controller.abort();
    } catch {
      // ignore
    }
  }, FEISHU_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const latencyMs = Date.now() - startedAt;
    const httpStatus = Number(response.status) || 0;
    let data: Record<string, unknown> | null = null;
    try {
      const parsed = (await response.json()) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      data = null;
    }
    // 响应体读取阶段也可能触发 5s 超时中止；此时绝不能把中止吞掉并误判为发送成功
    if (controller.signal.aborted) {
      return {
        ok: false,
        httpStatus,
        latencyMs: Date.now() - startedAt,
        feishuCode: null,
        feishuMsg: '',
        error: `飞书推送超时（${FEISHU_REQUEST_TIMEOUT_MS / 1000}s）`,
      };
    }
    const feishuCode =
      data && typeof data.code === 'number'
        ? data.code
        : data && typeof data.StatusCode === 'number'
          ? data.StatusCode
          : null;
    const feishuMsg =
      data && typeof data.msg === 'string'
        ? data.msg
        : data && typeof data.StatusMessage === 'string'
          ? data.StatusMessage
          : '';
    if (!response.ok) {
      return {
        ok: false,
        httpStatus,
        latencyMs,
        feishuCode,
        feishuMsg,
        error: `飞书 Webhook HTTP ${httpStatus}${feishuMsg ? `：${feishuMsg}` : ''}`,
      };
    }
    if (feishuCode !== null && feishuCode !== 0) {
      return {
        ok: false,
        httpStatus,
        latencyMs,
        feishuCode,
        feishuMsg,
        error: `飞书返回错误（code ${feishuCode}）${feishuMsg ? `：${feishuMsg}` : ''}`,
      };
    }
    return { ok: true, httpStatus, latencyMs, feishuCode, feishuMsg, error: '' };
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    const errName =
      error && typeof error === 'object' && 'name' in error
        ? String((error as { name?: unknown }).name ?? '')
        : '';
    const message = error instanceof Error ? error.message : String(error ?? 'unknown error');
    const isAbort = errName === 'AbortError' || /abort/i.test(message);
    return {
      ok: false,
      httpStatus: 0,
      latencyMs,
      feishuCode: null,
      feishuMsg: '',
      error: isAbort
        ? `飞书推送超时（${FEISHU_REQUEST_TIMEOUT_MS / 1000}s）`
        : `飞书推送网络错误：${message}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/* -------------------------------------------------------------------------- */
/* 交互卡片构造                                                                */
/* -------------------------------------------------------------------------- */

function buildInteractiveCard(
  headerTemplate: string,
  title: string,
  lines: string[],
  button?: { text: string; url: string } | null
): Record<string, unknown> {
  const elements: Record<string, unknown>[] = [];
  if (lines.length > 0) {
    elements.push({ tag: 'div', text: { tag: 'lark_md', content: lines.join('\n') } });
  }
  if (button && button.url) {
    elements.push({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          text: { tag: 'plain_text', content: button.text },
          type: 'primary',
          url: button.url,
        },
      ],
    });
  }
  return {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: {
        template: headerTemplate,
        title: { tag: 'plain_text', content: title },
      },
      elements,
    },
  };
}

export interface OrderPaidCardInput {
  orderId: string;
  skuName: string;
  specLabel?: string;
  quantity: number;
  items?: Array<{ name?: string; skuName?: string; specLabel?: string; quantity: number }>;
  paidCents: number;
  priceLabel: string;
  estimatedCostCents: number | null;
  estimatedProfitCents: number | null;
  contact: string;
  accountInfo: string;
  fulfillmentLabel: string;
  timeIso: string;
  upstreamUrl: string;
}

/** 卡片①：新订单已付款（绿色 header；含上游采购按钮） */
export function buildOrderPaidCard(input: OrderPaidCardInput): Record<string, unknown> {
  const title = `新订单已付款｜${input.skuName} ${formatYuanSigned(input.paidCents)}`;
  const lines: string[] = [];
  lines.push(`**订单号**：${input.orderId}`);
  const cardItems = (input.items || []).filter((it) => Number(it.quantity) > 0);
  if (cardItems.length > 1) {
    const preview = cardItems
      .slice(0, 3)
      .map(
        (it) =>
          `${it.name || it.skuName || '商品'}${it.specLabel ? `（${it.specLabel}）` : ''} × ${it.quantity}`
      )
      .join('、');
    lines.push(
      `**商品规格**：${preview}${cardItems.length > 3 ? ` 等 ${cardItems.length} 件` : ` 共 ${cardItems.length} 件`}`
    );
  } else {
    lines.push(
      `**商品规格**：${input.skuName}${input.specLabel ? `（${input.specLabel}）` : ''} × ${input.quantity}`
    );
  }
  lines.push(`**实付金额**：${formatYuanSigned(input.paidCents)}（${input.priceLabel}）`);
  if (input.estimatedCostCents !== null && input.estimatedProfitCents !== null) {
    const productPaid = input.estimatedCostCents + input.estimatedProfitCents;
    const marginPct =
      productPaid > 0
        ? Math.round((input.estimatedProfitCents / productPaid) * 1000) / 10
        : null;
    lines.push(
      `**预估成本 / 毛利**：${formatYuanSigned(input.estimatedCostCents)} / ${formatYuanSigned(input.estimatedProfitCents)}${marginPct !== null ? `（毛利率 ${marginPct}%）` : ''}`
    );
  }
  lines.push(`**买家联系方式**：${input.contact || '（未填写）'}`);
  if (input.accountInfo) lines.push(`**买家账号/备注**：${input.accountInfo}`);
  lines.push(`**履约状态**：${input.fulfillmentLabel}`);
  lines.push(`**时间**：${formatShanghaiTime(parseTimeSafe(input.timeIso))}（Asia/Shanghai）`);
  return buildInteractiveCard(
    'green',
    title,
    lines,
    input.upstreamUrl ? { text: '前往上游采购', url: input.upstreamUrl } : null
  );
}

export interface ManualOrderCardInput {
  orderId: string;
  skuName: string;
  specLabel?: string;
  quantity: number;
  amountCents: number;
  priceLabel: string;
  contact: string;
  accountInfo: string;
  timeIso: string;
}

/** 卡片②：人工接单待核款（蓝色 header） */
export function buildManualOrderCard(input: ManualOrderCardInput): Record<string, unknown> {
  const title = `新人工订单待核款｜${input.skuName} ${formatYuanSigned(input.amountCents)}`;
  const lines: string[] = [];
  lines.push(`**订单号**：${input.orderId}`);
  lines.push(
    `**商品**：${input.skuName}${input.specLabel ? `（${input.specLabel}）` : ''} × ${input.quantity}`
  );
  lines.push(`**金额**：${formatYuanSigned(input.amountCents)}（${input.priceLabel}）`);
  lines.push(`**联系方式**：${input.contact || '（未填写）'}`);
  if (input.accountInfo) lines.push(`**账号/备注**：${input.accountInfo}`);
  lines.push(`**时间**：${formatShanghaiTime(parseTimeSafe(input.timeIso))}（Asia/Shanghai）`);
  return buildInteractiveCard('blue', title, lines, null);
}

export interface LowStockCardInput {
  skuId: string;
  skuName: string;
  stockRemaining: number;
  stockThreshold: number;
  shortage: boolean;
  upstreamUrl: string;
  timeIso: string;
}

/** 卡片③：低库存/缺货预警（橙/红 header；含上游补货按钮） */
export function buildLowStockCard(input: LowStockCardInput): Record<string, unknown> {
  const title = input.shortage
    ? `库存不足待补发｜${input.skuName} 剩余 ${input.stockRemaining} 件`
    : `库存预警｜${input.skuName} 仅剩 ${input.stockRemaining} 件`;
  const template = input.shortage || input.stockRemaining <= 0 ? 'red' : 'orange';
  const lines: string[] = [];
  lines.push(`**商品**：${input.skuName}（${input.skuId}）`);
  lines.push(`**剩余库存**：${input.stockRemaining}`);
  lines.push(`**预警阈值**：${input.stockThreshold}`);
  if (input.shortage) {
    lines.push('**状态**：缺货，已有订单转入待补发（WAIT_RESTOCK）');
  }
  lines.push(`**时间**：${formatShanghaiTime(parseTimeSafe(input.timeIso))}（Asia/Shanghai）`);
  return buildInteractiveCard(
    template,
    title,
    lines,
    input.upstreamUrl ? { text: '前往上游补货', url: input.upstreamUrl } : null
  );
}

/** 连通测试卡片 */
export function buildTestCard(timeIso: string): Record<string, unknown> {
  const lines = [
    `**测试时间**：${formatShanghaiTime(parseTimeSafe(timeIso))}（Asia/Shanghai）`,
    '**说明**：飞书机器人 Webhook 与签名校验正常，新订单已付款、人工接单与低库存预警推送已就绪。',
  ];
  return buildInteractiveCard('green', '独立商店飞书推送连通测试成功', lines, null);
}

/* -------------------------------------------------------------------------- */
/* 推送日志（store_notify_logs）                                               */
/* -------------------------------------------------------------------------- */

interface NotifyLogRow {
  id?: unknown;
  dedup_key?: unknown;
  event_type?: unknown;
  order_id?: unknown;
  sku_id?: unknown;
  status?: unknown;
  http_status?: unknown;
  summary?: unknown;
  error_message?: unknown;
  created_at?: unknown;
}

interface NotifyLogEntry {
  dedupKey: string;
  eventType: FeishuEventType;
  orderId: string;
  skuId: string;
  status: 'sent' | 'failed' | 'skipped';
  httpStatus: number;
  summary: string;
  errorMessage: string;
  createdAt: string;
}

async function findNotifyLog(env: Env, dedupKey: string): Promise<NotifyLogRow | null> {
  if (!(await isSourcingSchemaReady(env))) return null;
  const db = getStoreDb(env);
  if (!db) return null;
  try {
    return await db
      .prepare('SELECT * FROM store_notify_logs WHERE dedup_key = ? LIMIT 1')
      .bind(dedupKey)
      .first<NotifyLogRow>();
  } catch {
    return null;
  }
}

async function insertNotifyLog(env: Env, entry: NotifyLogEntry): Promise<void> {
  if (!(await isSourcingSchemaReady(env))) return;
  const db = getStoreDb(env);
  if (!db) return;
  try {
    await db
      .prepare(
        `INSERT OR IGNORE INTO store_notify_logs
           (dedup_key, event_type, order_id, sku_id, status, http_status, summary, error_message, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        entry.dedupKey,
        entry.eventType,
        entry.orderId,
        entry.skuId,
        entry.status,
        entry.httpStatus,
        entry.summary,
        entry.errorMessage,
        entry.createdAt
      )
      .run();
  } catch {
    // 日志失败绝不影响主流程
  }
}

async function updateNotifyLog(
  env: Env,
  dedupKey: string,
  patch: { status: 'sent' | 'failed'; httpStatus: number; summary: string; errorMessage: string; createdAt: string }
): Promise<void> {
  if (!(await isSourcingSchemaReady(env))) return;
  const db = getStoreDb(env);
  if (!db) return;
  try {
    await db
      .prepare(
        `UPDATE store_notify_logs
         SET status = ?, http_status = ?, summary = ?, error_message = ?, created_at = ?
         WHERE dedup_key = ?`
      )
      .bind(patch.status, patch.httpStatus, patch.summary, patch.errorMessage, patch.createdAt, dedupKey)
      .run();
  } catch {
    // ignore
  }
}

async function loadRecentNotifyLogs(env: Env, limit: number): Promise<Record<string, unknown>[]> {
  if (!(await isSourcingSchemaReady(env))) return [];
  const db = getStoreDb(env);
  if (!db) return [];
  try {
    const res = await db
      .prepare('SELECT * FROM store_notify_logs ORDER BY created_at DESC, id DESC LIMIT ?')
      .bind(limit)
      .all<NotifyLogRow>();
    const rows = Array.isArray(res?.results) ? res.results : [];
    return rows.map((row) => ({
      id: Number(row.id ?? 0),
      dedupKey: String(row.dedup_key ?? ''),
      eventType: String(row.event_type ?? ''),
      orderId: String(row.order_id ?? ''),
      skuId: String(row.sku_id ?? ''),
      status: String(row.status ?? ''),
      httpStatus: Number(row.http_status ?? 0),
      summary: String(row.summary ?? ''),
      errorMessage: String(row.error_message ?? ''),
      createdAt: String(row.created_at ?? ''),
    }));
  } catch {
    return [];
  }
}

/* -------------------------------------------------------------------------- */
/* 统一事件分发（开关判断 + 幂等去重 + 发送 + 日志）                              */
/* -------------------------------------------------------------------------- */

interface FeishuEventRequest {
  eventType: FeishuEventType;
  dedupKey: string;
  orderId: string;
  skuId: string;
  /** 事件级开关；test 为 null */
  switchKey: FeishuSwitchKey | null;
  /** 仅连通测试使用：忽略 enabled 总开关与事件开关，只要配置了 webhook 即发送 */
  ignoreEnabled?: boolean;
  summary: string;
  buildCard: () => Record<string, unknown>;
}

async function dispatchFeishuEvent(env: Env, req: FeishuEventRequest): Promise<NotifyEventOutcome> {
  const nowIso = new Date().toISOString();
  const config = await loadFeishuConfig(env);
  const switchOn = req.switchKey ? config[req.switchKey] : true;
  const allowed =
    Boolean(config.webhookUrl) &&
    (req.ignoreEnabled ? true : config.enabled && switchOn);
  const secrets = [config.webhookUrl, config.signingSecret];

  return withKeyLock(`feishu-notify:${req.dedupKey}`, async () => {
    const existing = await findNotifyLog(env, req.dedupKey);
    if (existing && (existing.status === 'sent' || existing.status === 'failed')) {
      return {
        status: 'skipped',
        duplicate: true,
        reason: `重复事件（已${existing.status === 'sent' ? '发送' : '尝试发送'}），已跳过`,
      };
    }
    if (!allowed) {
      const reason = !config.webhookUrl
        ? '未配置飞书 Webhook，已跳过'
        : !config.enabled
          ? '飞书推送未启用，已跳过'
          : '对应事件开关已关闭，已跳过';
      if (!existing) {
        await insertNotifyLog(env, {
          dedupKey: req.dedupKey,
          eventType: req.eventType,
          orderId: req.orderId,
          skuId: req.skuId,
          status: 'skipped',
          httpStatus: 0,
          summary: sanitizeLogText(req.summary, 200, secrets),
          errorMessage: reason,
          createdAt: nowIso,
        });
      }
      return { status: 'skipped', reason };
    }

    let card: Record<string, unknown>;
    try {
      card = req.buildCard();
    } catch (error) {
      const errorMessage = sanitizeLogText(
        `构造飞书卡片失败：${error instanceof Error ? error.message : String(error)}`,
        240,
        secrets
      );
      const entry: NotifyLogEntry = {
        dedupKey: req.dedupKey,
        eventType: req.eventType,
        orderId: req.orderId,
        skuId: req.skuId,
        status: 'failed',
        httpStatus: 0,
        summary: sanitizeLogText(req.summary, 200, secrets),
        errorMessage,
        createdAt: nowIso,
      };
      if (existing) {
        await updateNotifyLog(env, req.dedupKey, { ...entry, status: 'failed' });
      } else {
        await insertNotifyLog(env, entry);
      }
      return { status: 'failed', httpStatus: 0, latencyMs: 0, feishuCode: null, feishuMsg: '', error: errorMessage };
    }

    const result = await postFeishuWebhook(config.webhookUrl, config.signingSecret, card);
    const status: 'sent' | 'failed' = result.ok ? 'sent' : 'failed';
    const summary = sanitizeLogText(req.summary, 200, secrets);
    const errorMessage = result.ok ? '' : sanitizeLogText(result.error, 240, secrets);
    if (existing) {
      await updateNotifyLog(env, req.dedupKey, {
        status,
        httpStatus: result.httpStatus,
        summary,
        errorMessage,
        createdAt: nowIso,
      });
    } else {
      await insertNotifyLog(env, {
        dedupKey: req.dedupKey,
        eventType: req.eventType,
        orderId: req.orderId,
        skuId: req.skuId,
        status,
        httpStatus: result.httpStatus,
        summary,
        errorMessage,
        createdAt: nowIso,
      });
    }
    return {
      status,
      httpStatus: result.httpStatus,
      latencyMs: result.latencyMs,
      feishuCode: result.feishuCode,
      feishuMsg: result.feishuMsg,
      error: result.ok ? '' : result.error,
    };
  });
}

/* -------------------------------------------------------------------------- */
/* 订单上下文读取（独立查询 D1，不依赖 store.ts）                                  */
/* -------------------------------------------------------------------------- */

interface OrderNotifyContext {
  orderId: string;
  skuId: string;
  skuName: string;
  specLabel: string;
  quantity: number;
  amountCents: number;
  paidCents: number;
  priceLabel: string;
  contact: string;
  accountInfo: string;
  fulfillmentLabel: string;
  timeIso: string;
  sourcing: SkuSourcing | null;
  estimatedCostCents: number | null;
  estimatedProfitCents: number | null;
  upstreamUrl: string;
  items?: Array<{ skuName: string; specLabel: string; quantity: number }>;
}

async function safeFirst<T = Record<string, unknown>>(
  env: Env,
  sql: string,
  ...params: unknown[]
): Promise<T | null> {
  const db = getStoreDb(env);
  if (!db) return null;
  try {
    return await db
      .prepare(sql)
      .bind(...params)
      .first<T>();
  } catch {
    return null;
  }
}

function fulfillmentStatusLabel(
  row: Record<string, unknown>,
  fulfillmentKind: string
): string {
  const status = typeof row.fulfillment_status === 'string' ? row.fulfillment_status : '';
  const hasDelivery = typeof row.delivery_code === 'string' && row.delivery_code.length > 0;
  const hasVoucher = typeof row.voucher_code === 'string' && row.voucher_code.length > 0;
  if (status === 'COMPLETED') {
    if (hasDelivery || fulfillmentKind === 'instant_code') return '已自动发卡';
    return '已完成';
  }
  if (status === 'WAIT_RESTOCK') return '缺货待补';
  if (status === 'PENDING_FULFILLMENT' || status === 'IN_PROGRESS') return '待人工代充';
  if (status === 'AFTER_SALE') return '售后中';
  if (status === 'REVOKED') return '已撤销';
  if (hasVoucher) return '待人工代充';
  return '待履约';
}

async function loadOrderNotifyContext(env: Env, orderId: string): Promise<OrderNotifyContext | null> {
  const row = await safeFirst<Record<string, unknown>>(
    env,
    'SELECT * FROM store_orders WHERE order_id = ? LIMIT 1',
    orderId
  );
  if (!row) return null;
  const meta = await safeFirst<Record<string, unknown>>(
    env,
    'SELECT fulfillment_kind, discount_cents, account_info, bundle_target_sku FROM store_order_meta WHERE order_id = ? LIMIT 1',
    orderId
  );
  const access = await safeFirst<Record<string, unknown>>(
    env,
    'SELECT buyer_contact_raw FROM store_order_access WHERE order_id = ? LIMIT 1',
    orderId
  );
  const pricing = await safeFirst<Record<string, unknown>>(
    env,
    'SELECT member_pricing_applied, bundle_membership_included FROM store_order_member_pricing WHERE order_id = ? LIMIT 1',
    orderId
  );

  const skuId = typeof row.sku_id === 'string' ? row.sku_id : '';
  const skuName =
    typeof row.sku_name === 'string' && row.sku_name.trim()
      ? row.sku_name
      : skuId || '未知商品';
  const quantity = Math.max(1, Math.trunc(Number(row.quantity) || 1));
  const amountCents = Math.max(0, Math.trunc(Number(row.amount_cents) || 0));
  const unitPriceCents = Math.max(0, Math.trunc(Number(row.unit_price_cents) || 0));
  const paidCents =
    typeof row.paid_amount_cents === 'number' && Number.isFinite(row.paid_amount_cents)
      ? Math.max(0, Math.trunc(Number(row.paid_amount_cents)))
      : amountCents;
  const fulfillmentKind = String(
    (meta && typeof meta.fulfillment_kind === 'string' && meta.fulfillment_kind) ||
      (typeof row.fulfillment_kind === 'string' ? row.fulfillment_kind : '')
  );
  const bundleMembershipIncluded =
    Number(pricing?.bundle_membership_included ?? 0) === 1 ||
    fulfillmentKind === 'bundle_pro_plus_sku';
  const memberPricingApplied =
    Number(pricing?.member_pricing_applied ?? 0) === 1 || Number(row.member_priced ?? 0) === 1;
  const priceLabel = bundleMembershipIncluded
    ? '含加购年度会员'
    : memberPricingApplied
      ? '会员价'
      : '非会员价';

  const specRow = skuId
    ? await safeFirst<{ spec_label?: unknown }>(
        env,
        'SELECT spec_label FROM store_sku_spu_map WHERE sku_id = ? LIMIT 1',
        skuId
      )
    : null;
  const specLabel =
    specRow && typeof specRow.spec_label === 'string' ? specRow.spec_label : '';

  const sourcing = skuId ? await getSourcingForSku(env, skuId) : null;
  const metrics = computeOrderSourcingMetrics({
    sourcing,
    quantity,
    orderPaidCents: paidCents,
    unitPriceCents,
    discountCents: Number(meta?.discount_cents ?? 0) || 0,
    bundleMembershipIncluded,
  });

  const contactRaw =
    access && typeof access.buyer_contact_raw === 'string' && access.buyer_contact_raw
      ? access.buyer_contact_raw
      : typeof row.contact === 'string'
        ? row.contact
        : '';
  const accountInfo =
    meta && typeof meta.account_info === 'string' ? meta.account_info : '';
  const timeIso =
    (typeof row.paid_at === 'string' && row.paid_at) ||
    (typeof row.created_at === 'string' && row.created_at) ||
    new Date().toISOString();

  let notifyItems: Array<{ skuName: string; specLabel: string; quantity: number }> = [];
  const itemDb = getStoreDb(env);
  if (itemDb) {
    try {
      const itemResult = await itemDb
        .prepare(
          'SELECT sku_name, spec_label, quantity FROM store_order_items WHERE order_id = ? ORDER BY line_no ASC'
        )
        .bind(orderId)
        .all<{ sku_name?: unknown; spec_label?: unknown; quantity?: unknown }>();
      const rawRows = Array.isArray((itemResult as { results?: unknown[] })?.results)
        ? ((itemResult as { results?: unknown[] }).results as Array<Record<string, unknown>>)
        : [];
      notifyItems = rawRows
        .map((it) => ({
          skuName: typeof it.sku_name === 'string' ? it.sku_name : '',
          specLabel: typeof it.spec_label === 'string' ? it.spec_label : '',
          quantity: Math.max(0, Math.trunc(Number(it.quantity) || 0)),
        }))
        .filter((it) => it.skuName && it.quantity > 0);
    } catch {
      notifyItems = [];
    }
  }

  return {
    orderId,
    skuId,
    skuName,
    specLabel,
    quantity,
    amountCents,
    paidCents,
    priceLabel,
    contact: contactRaw,
    accountInfo,
    fulfillmentLabel: fulfillmentStatusLabel(row, fulfillmentKind),
    timeIso,
    sourcing,
    estimatedCostCents: metrics.estimatedCostCents,
    estimatedProfitCents: metrics.estimatedProfitCents,
    upstreamUrl: metrics.sourcing?.upstreamUrl || '',
    ...(notifyItems.length > 1 ? { items: notifyItems } : {}),
  };
}

/* -------------------------------------------------------------------------- */
/* 业务事件通知                                                                */
/* -------------------------------------------------------------------------- */

async function notifyStoreOrderPaid(
  env: Env,
  orderId: string
): Promise<NotifyEventOutcome | null> {
  const ctx = await loadOrderNotifyContext(env, orderId);
  if (!ctx) return null;
  const title = `新订单已付款｜${ctx.skuName} ${formatYuanSigned(ctx.paidCents)}`;
  return dispatchFeishuEvent(env, {
    eventType: 'order_paid',
    dedupKey: `paid:${orderId}`,
    orderId,
    skuId: ctx.skuId,
    switchKey: 'notifyOnPaid',
    summary: title,
    buildCard: () =>
      buildOrderPaidCard({
        orderId,
        skuName: ctx.skuName,
        specLabel: ctx.specLabel,
        quantity: ctx.quantity,
        paidCents: ctx.paidCents,
        priceLabel: ctx.priceLabel,
        estimatedCostCents: ctx.estimatedCostCents,
        estimatedProfitCents: ctx.estimatedProfitCents,
        contact: ctx.contact,
        accountInfo: ctx.accountInfo,
        fulfillmentLabel: ctx.fulfillmentLabel,
        timeIso: ctx.timeIso,
        upstreamUrl: ctx.upstreamUrl,
        items: ctx.items,
      }),
  });
}

async function notifyStoreManualOrder(
  env: Env,
  orderId: string
): Promise<NotifyEventOutcome | null> {
  const ctx = await loadOrderNotifyContext(env, orderId);
  if (!ctx) return null;
  const title = `新人工订单待核款｜${ctx.skuName} ${formatYuanSigned(ctx.amountCents)}`;
  return dispatchFeishuEvent(env, {
    eventType: 'order_manual',
    dedupKey: `manual:${orderId}`,
    orderId,
    skuId: ctx.skuId,
    switchKey: 'notifyOnManualOrder',
    summary: title,
    buildCard: () =>
      buildManualOrderCard({
        orderId,
        skuName: ctx.skuName,
        specLabel: ctx.specLabel,
        quantity: ctx.quantity,
        amountCents: ctx.amountCents,
        priceLabel: ctx.priceLabel,
        contact: ctx.contact,
        accountInfo: ctx.accountInfo,
        timeIso: ctx.timeIso,
      }),
  });
}

async function notifyLowStockEvent(
  env: Env,
  input: { skuId: string; stockRemaining: number; stockThreshold: number; shortage: boolean }
): Promise<NotifyEventOutcome> {
  const skuId = input.skuId;
  const product = await safeFirst<{ name?: unknown; stock_threshold?: unknown }>(
    env,
    'SELECT name, stock_threshold FROM store_products WHERE sku_id = ? LIMIT 1',
    skuId
  );
  const skuName =
    product && typeof product.name === 'string' && product.name.trim() ? product.name : skuId;
  const threshold = Number.isFinite(input.stockThreshold)
    ? Math.trunc(input.stockThreshold)
    : product && Number.isFinite(Number(product.stock_threshold))
      ? Number(product.stock_threshold)
      : 5;
  const sourcing = skuId ? await getSourcingForSku(env, skuId) : null;
  const upstreamUrl = sourcing?.upstreamUrl || '';
  const remaining = Math.max(0, Math.trunc(Number(input.stockRemaining) || 0));
  const bucket = shanghaiHourBucket(new Date());
  const dedupKey = `low_stock:${skuId}:${remaining}:${bucket}`;
  const title = input.shortage
    ? `库存不足待补发｜${skuName} 剩余 ${remaining} 件`
    : `库存预警｜${skuName} 仅剩 ${remaining} 件`;
  return dispatchFeishuEvent(env, {
    eventType: 'low_stock',
    dedupKey,
    orderId: '',
    skuId,
    switchKey: 'notifyOnLowStock',
    summary: title,
    buildCard: () =>
      buildLowStockCard({
        skuId,
        skuName,
        stockRemaining: remaining,
        stockThreshold: threshold,
        shortage: input.shortage,
        upstreamUrl,
        timeIso: new Date().toISOString(),
      }),
  });
}

export interface LegacyPaidNotifyInput {
  orderId: string;
  skuId: string;
  skuName: string;
  quantity: number;
  paidCents: number;
  priceLabel: string;
  contact: string;
  accountInfo?: string;
  fulfillmentLabel: string;
  timeIso?: string;
}

async function notifyLegacyOrderPaid(
  env: Env,
  input: LegacyPaidNotifyInput
): Promise<NotifyEventOutcome> {
  const quantity = Math.max(1, Math.trunc(Number(input.quantity) || 1));
  const paidCents = Math.max(0, Math.trunc(Number(input.paidCents) || 0));
  const sourcing = input.skuId ? await getSourcingForSku(env, input.skuId) : null;
  const metrics = computeOrderSourcingMetrics({
    sourcing,
    quantity,
    orderPaidCents: paidCents,
    unitPriceCents: Math.round(paidCents / quantity),
    discountCents: 0,
    bundleMembershipIncluded: false,
  });
  const skuName = input.skuName || input.skuId || '未知商品';
  const title = `新订单已付款｜${skuName} ${formatYuanSigned(paidCents)}`;
  return dispatchFeishuEvent(env, {
    eventType: 'order_paid',
    dedupKey: `paid:${input.orderId}`,
    orderId: input.orderId,
    skuId: input.skuId,
    switchKey: 'notifyOnPaid',
    summary: title,
    buildCard: () =>
      buildOrderPaidCard({
        orderId: input.orderId,
        skuName,
        quantity,
        paidCents,
        priceLabel: input.priceLabel || '非会员价',
        estimatedCostCents: metrics.estimatedCostCents,
        estimatedProfitCents: metrics.estimatedProfitCents,
        contact: input.contact || '',
        accountInfo: input.accountInfo || '',
        fulfillmentLabel: input.fulfillmentLabel || '待履约',
        timeIso: input.timeIso || new Date().toISOString(),
        upstreamUrl: metrics.sourcing?.upstreamUrl || '',
      }),
  });
}

export interface AiHeartbeatOfflineCardInput {
  actor: string;
  lastHeartbeatAt: string;
  offlineMinutes: number;
  timeoutMinutes: number;
  status: string;
  summary: string;
  timeIso?: string;
}

/** 卡片④：云端店长离线告警（红色 header） */
export function buildAiHeartbeatOfflineCard(
  input: AiHeartbeatOfflineCardInput
): Record<string, unknown> {
  const title = `云端店长离线告警｜${input.actor} 已离线 ${input.offlineMinutes} 分钟`;
  const lines: string[] = [];
  lines.push(`**AI 店长**：${input.actor}`);
  lines.push(
    `**最后心跳**：${formatShanghaiTime(parseTimeSafe(input.lastHeartbeatAt))}（Asia/Shanghai）`
  );
  lines.push(`**离线时长**：${input.offlineMinutes} 分钟（超时阈值 ${input.timeoutMinutes} 分钟）`);
  lines.push(`**最近状态**：${input.status || 'online'}`);
  if (input.summary) lines.push(`**最近摘要**：${input.summary}`);
  lines.push(
    `**检测时间**：${formatShanghaiTime(parseTimeSafe(input.timeIso || new Date().toISOString()))}（Asia/Shanghai）`
  );
  return buildInteractiveCard('red', title, lines, null);
}

export interface AiHeartbeatRecoveredCardInput {
  actor: string;
  lastHeartbeatAt: string;
  offlineMinutes?: number;
  status: string;
  summary: string;
  timeIso?: string;
}

/** 卡片⑤：云端店长恢复上线（绿色 header） */
export function buildAiHeartbeatRecoveredCard(
  input: AiHeartbeatRecoveredCardInput
): Record<string, unknown> {
  const title = `云端店长已恢复上线｜${input.actor}`;
  const lines: string[] = [];
  lines.push(`**AI 店长**：${input.actor}`);
  lines.push(
    `**恢复时间**：${formatShanghaiTime(parseTimeSafe(input.timeIso || new Date().toISOString()))}（Asia/Shanghai）`
  );
  if (typeof input.offlineMinutes === 'number' && input.offlineMinutes >= 0) {
    lines.push(`**本次离线**：约 ${input.offlineMinutes} 分钟`);
  }
  lines.push(`**当前状态**：${input.status || 'online'}`);
  if (input.summary) lines.push(`**当前摘要**：${input.summary}`);
  lines.push('**说明**：离线告警已自动清除。');
  return buildInteractiveCard('green', title, lines, null);
}

export interface AiHeartbeatNotifyInput {
  actor: string;
  lastHeartbeatAt: string;
  offlineMinutes: number;
  timeoutMinutes: number;
  status: string;
  summary: string;
}

export async function notifyAiHeartbeatOffline(
  env: Env,
  input: AiHeartbeatNotifyInput
): Promise<NotifyEventOutcome> {
  const title = `云端店长离线告警｜${input.actor} 已离线 ${input.offlineMinutes} 分钟`;
  return dispatchFeishuEvent(env, {
    eventType: 'ai_heartbeat_offline',
    dedupKey: `ai_heartbeat_offline:${input.actor}:${input.lastHeartbeatAt}`,
    orderId: '',
    skuId: input.actor,
    switchKey: 'notifyOnAiHeartbeat',
    summary: title,
    buildCard: () =>
      buildAiHeartbeatOfflineCard({
        ...input,
        timeIso: new Date().toISOString(),
      }),
  });
}

export function scheduleAiHeartbeatOfflineNotify(
  env: Env,
  ctx: WaitUntilLike | undefined,
  input: AiHeartbeatNotifyInput
): void {
  scheduleTask(ctx, () => notifyAiHeartbeatOffline(env, input));
}

export async function notifyAiHeartbeatRecovered(
  env: Env,
  input: AiHeartbeatRecoveredCardInput
): Promise<NotifyEventOutcome> {
  const title = `云端店长已恢复上线｜${input.actor}`;
  return dispatchFeishuEvent(env, {
    eventType: 'ai_heartbeat_recovered',
    dedupKey: `ai_heartbeat_recovered:${input.actor}:${input.lastHeartbeatAt}`,
    orderId: '',
    skuId: input.actor,
    switchKey: 'notifyOnAiHeartbeat',
    summary: title,
    buildCard: () => buildAiHeartbeatRecoveredCard(input),
  });
}

export function scheduleAiHeartbeatRecoveredNotify(
  env: Env,
  ctx: WaitUntilLike | undefined,
  input: AiHeartbeatRecoveredCardInput
): void {
  scheduleTask(ctx, () => notifyAiHeartbeatRecovered(env, input));
}

/* -------------------------------------------------------------------------- */
/* AI 运营写操作回执 & 待老板审批提醒（卡片⑥⑦）                                    */
/* -------------------------------------------------------------------------- */

const AI_ACTION_LABELS: Record<string, string> = {
  inventory_adjust: '调整库存/名额',
  change_inventory_mode: '切换库存/发货模式',
  product_upsert: '更新/新建商品',
  spu_add_sku: '新增 SPU 规格',
  product_delete: '删除商品',
  reprice: '调价',
  config_update: '更新商店配置',
  terms_update: '更新条款',
  coupon_upsert: '新增/更新优惠券',
  coupon_delete: '删除优惠券',
  change_checkout_mode: '切换收款模式',
  deep_price_drop: '大幅降价',
  bulk_reprice: '批量调价',
  refund_order: '退款',
  source_upsert: '更新/新建货源',
  sources_feed_quotes: '录入货源报价',
  stock_import: '导入卡密库存',
  order_fulfill: '订单履约/售后',
  order_record_actual_sourcing: '登记实际采购成本',
};

export function aiActionLabel(action: string): string {
  return AI_ACTION_LABELS[action] || action || '未知操作';
}

export interface AiWriteReceiptInput {
  actor: string;
  action: string;
  targetIds?: string[];
  target?: string;
  summary: string;
  details: string[];
  reason?: string;
  timeIso?: string;
}

/** 卡片⑥：AI 正式写操作飞书回执（蓝色 header） */
export function buildAiWriteReceiptCard(input: AiWriteReceiptInput): Record<string, unknown> {
  const label = aiActionLabel(input.action);
  const target = (input.targetIds ?? []).filter(Boolean).join('、') || input.target || '';
  const title = `AI 写操作回执｜${label}${target ? `｜${target}` : ''}`;
  const lines: string[] = [];
  lines.push(`**操作者**：${input.actor}`);
  lines.push(`**动作类型**：${label}（${input.action}）`);
  if (target) lines.push(`**对象**：${target}`);
  lines.push(
    `**时间**：${formatShanghaiTime(parseTimeSafe(input.timeIso || new Date().toISOString()))}（Asia/Shanghai）`
  );
  if (input.summary) lines.push(`**摘要**：${input.summary}`);
  for (const detail of input.details.slice(0, 8)) {
    lines.push(`• ${detail}`);
  }
  if (input.reason) lines.push(`**AI 理由**：${input.reason}`);
  lines.push('**提示**：如需撤销，请前往隐藏后台「AI 运营」审批/审计页一键回滚。');
  return buildInteractiveCard('blue', title, lines, null);
}

export async function notifyAiWriteReceipt(
  env: Env,
  input: AiWriteReceiptInput
): Promise<NotifyEventOutcome> {
  const target = (input.targetIds ?? []).filter(Boolean).join('、') || input.target || '';
  const label = aiActionLabel(input.action);
  const title = `AI 写操作回执｜${label}${target ? `｜${target}` : ''}`;
  return dispatchFeishuEvent(env, {
    eventType: 'ai_write_receipt',
    dedupKey: `ai_write:${input.action}:${randomHexLocal(8)}`,
    orderId: '',
    skuId: target.slice(0, 120),
    switchKey: null,
    summary: title,
    buildCard: () => buildAiWriteReceiptCard(input),
  });
}

export function scheduleAiWriteReceiptNotify(
  env: Env,
  ctx: WaitUntilLike | undefined,
  input: AiWriteReceiptInput
): void {
  scheduleTask(ctx, () => notifyAiWriteReceipt(env, input));
}

export interface AiApprovalPendingInput {
  approvalId: string;
  actor: string;
  action: string;
  targetIds?: string[];
  summary: string;
  reason?: string;
  timeIso?: string;
}

/** 卡片⑦：AI 待老板审批提醒（橙色 header） */
export function buildAiApprovalPendingCard(input: AiApprovalPendingInput): Record<string, unknown> {
  const label = aiActionLabel(input.action);
  const target = (input.targetIds ?? []).filter(Boolean).join('、');
  const title = `待老板审批提醒｜${label}`;
  const lines: string[] = [];
  lines.push(`**审批单号**：${input.approvalId}`);
  lines.push(`**操作者**：${input.actor}`);
  lines.push(`**动作类型**：${label}（${input.action}）`);
  if (target) lines.push(`**对象**：${target}`);
  lines.push(
    `**时间**：${formatShanghaiTime(parseTimeSafe(input.timeIso || new Date().toISOString()))}（Asia/Shanghai）`
  );
  lines.push(`**摘要**：${input.summary}`);
  if (input.reason) lines.push(`**原因**：${input.reason}`);
  lines.push('**提示**：请老板前往隐藏后台「AI 运营」→ 审批台审核，审批通过后才会真正生效。');
  return buildInteractiveCard('orange', title, lines, null);
}

export async function notifyAiApprovalPending(
  env: Env,
  input: AiApprovalPendingInput
): Promise<NotifyEventOutcome> {
  const target = (input.targetIds ?? []).filter(Boolean).join('、');
  const label = aiActionLabel(input.action);
  const title = `待老板审批提醒｜${label}`;
  return dispatchFeishuEvent(env, {
    eventType: 'ai_approval_pending',
    dedupKey: `ai_approval:${input.approvalId}`,
    orderId: '',
    skuId: target.slice(0, 120),
    switchKey: null,
    summary: title,
    buildCard: () => buildAiApprovalPendingCard(input),
  });
}

export function scheduleAiApprovalPendingNotify(
  env: Env,
  ctx: WaitUntilLike | undefined,
  input: AiApprovalPendingInput
): void {
  scheduleTask(ctx, () => notifyAiApprovalPending(env, input));
}

/* -------------------------------------------------------------------------- */
/* 非阻塞调度（优先 ctx.waitUntil；测试可 flushFeishuNotifications 等待完成）      */
/* -------------------------------------------------------------------------- */

const pendingFeishuTasks = new Set<Promise<void>>();

function scheduleTask(ctx: WaitUntilLike | undefined, task: () => Promise<unknown>): void {
  const run: Promise<void> = (async () => {
    try {
      await task();
    } catch (error) {
      try {
        console.error('飞书推送任务异常:', error instanceof Error ? error.message : error);
      } catch {
        // ignore
      }
    }
  })();
  pendingFeishuTasks.add(run);
  void run.finally(() => {
    pendingFeishuTasks.delete(run);
  });
  if (ctx && typeof ctx.waitUntil === 'function') {
    try {
      ctx.waitUntil(run);
    } catch {
      // ignore
    }
  }
}

/** 测试辅助：等待所有已调度的飞书推送任务结束（生产请求路径不调用） */
export async function flushFeishuNotifications(): Promise<void> {
  while (pendingFeishuTasks.size > 0) {
    const batch = [...pendingFeishuTasks];
    await Promise.allSettled(batch);
  }
}

export function scheduleStoreOrderPaidNotify(
  env: Env,
  ctx: WaitUntilLike | undefined,
  orderId: string
): void {
  scheduleTask(ctx, () => notifyStoreOrderPaid(env, orderId));
}

export function scheduleStoreManualOrderNotify(
  env: Env,
  ctx: WaitUntilLike | undefined,
  orderId: string
): void {
  scheduleTask(ctx, () => notifyStoreManualOrder(env, orderId));
}

export function scheduleLowStockNotify(
  env: Env,
  ctx: WaitUntilLike | undefined,
  input: { skuId: string; stockRemaining: number; stockThreshold: number; shortage: boolean }
): void {
  scheduleTask(ctx, () => notifyLowStockEvent(env, input));
}

export function scheduleLegacyOrderPaidNotify(
  env: Env,
  ctx: WaitUntilLike | undefined,
  input: LegacyPaidNotifyInput
): void {
  scheduleTask(ctx, () => notifyLegacyOrderPaid(env, input));
}

/* -------------------------------------------------------------------------- */
/* 管理端：推送配置与连通测试                                                    */
/* -------------------------------------------------------------------------- */

function readBooleanPatch(
  body: Record<string, unknown>,
  keys: string[],
  code: string,
  message: string
): boolean | undefined {
  for (const key of keys) {
    if (!hasOwn(body, key) || body[key] === undefined || body[key] === null) continue;
    if (typeof body[key] !== 'boolean') {
      throw new ApiError(400, code, message);
    }
    return body[key] as boolean;
  }
  return undefined;
}

function readStringPatch(
  body: Record<string, unknown>,
  keys: string[]
): { provided: boolean; value: unknown } {
  for (const key of keys) {
    if (hasOwn(body, key) && body[key] !== undefined && body[key] !== null) {
      return { provided: true, value: body[key] };
    }
  }
  return { provided: false, value: undefined };
}

/** GET /api/admin/notify/config（兼容 POST /api/admin/notify/config/get） */
export async function handleAdminNotifyConfigGet(
  env: Env,
  _body: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const config = await loadFeishuConfig(env);
  const recentLogs = await loadRecentNotifyLogs(env, 20);
  return { ok: true, config: toPublicFeishuConfig(config), recentLogs };
}

/** PUT /api/admin/notify/config（兼容 POST /api/admin/notify/config/update） */
export async function handleAdminNotifyConfigUpdate(
  env: Env,
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const stored = (await readStoredFeishuConfig(env)) ?? {};
  const hasStoredEnabled = typeof stored.enabled === 'boolean';
  const prevStoredUrl = normalizeFeishuWebhookUrl(stored.webhookUrl ?? '') || '';
  const envFallbackUrl = normalizeFeishuWebhookUrl(env?.FEISHU_BOT_WEBHOOK_URL ?? '') || '';
  const hadEffectiveWebhook = Boolean(prevStoredUrl || envFallbackUrl);
  const next = {
    enabled: hasStoredEnabled ? (stored.enabled as boolean) : false,
    webhookUrl: typeof stored.webhookUrl === 'string' ? stored.webhookUrl : '',
    signingSecret: typeof stored.signingSecret === 'string' ? stored.signingSecret : '',
    notifyOnPaid: typeof stored.notifyOnPaid === 'boolean' ? stored.notifyOnPaid : true,
    notifyOnManualOrder:
      typeof stored.notifyOnManualOrder === 'boolean' ? stored.notifyOnManualOrder : true,
    notifyOnLowStock: typeof stored.notifyOnLowStock === 'boolean' ? stored.notifyOnLowStock : true,
    notifyOnAiHeartbeat:
      typeof stored.notifyOnAiHeartbeat === 'boolean' ? stored.notifyOnAiHeartbeat : true,
  };

  const enabledPatch = readBooleanPatch(
    body,
    ['enabled'],
    'INVALID_NOTIFY_SWITCH',
    'enabled 必须为布尔值'
  );
  const notifyOnPaidPatch = readBooleanPatch(
    body,
    ['notifyOnPaid', 'notify_on_paid'],
    'INVALID_NOTIFY_SWITCH',
    'notifyOnPaid 必须为布尔值'
  );
  const notifyOnManualPatch = readBooleanPatch(
    body,
    ['notifyOnManualOrder', 'notify_on_manual_order'],
    'INVALID_NOTIFY_SWITCH',
    'notifyOnManualOrder 必须为布尔值'
  );
  const notifyOnLowStockPatch = readBooleanPatch(
    body,
    ['notifyOnLowStock', 'notify_on_low_stock'],
    'INVALID_NOTIFY_SWITCH',
    'notifyOnLowStock 必须为布尔值'
  );
  const notifyOnAiHeartbeatPatch = readBooleanPatch(
    body,
    ['notifyOnAiHeartbeat', 'notify_on_ai_heartbeat'],
    'INVALID_NOTIFY_SWITCH',
    'notifyOnAiHeartbeat 必须为布尔值'
  );

  const clearWebhook = readBooleanPatch(
    body,
    ['clearWebhook', 'clear_webhook'],
    'INVALID_NOTIFY_SWITCH',
    'clearWebhook 必须为布尔值'
  );
  const clearSigningSecret = readBooleanPatch(
    body,
    ['clearSigningSecret', 'clear_signing_secret'],
    'INVALID_NOTIFY_SWITCH',
    'clearSigningSecret 必须为布尔值'
  );

  if (clearWebhook === true) next.webhookUrl = '';
  const webhookPatch = readStringPatch(body, ['webhookUrl', 'webhook_url']);
  if (webhookPatch.provided) {
    if (typeof webhookPatch.value !== 'string') {
      throw new ApiError(400, 'INVALID_FEISHU_WEBHOOK_URL', 'webhookUrl 必须为字符串');
    }
    const trimmed = webhookPatch.value.trim();
    if (!trimmed) {
      next.webhookUrl = '';
    } else {
      const normalized = normalizeFeishuWebhookUrl(trimmed);
      if (!normalized) {
        throw new ApiError(
          400,
          'INVALID_FEISHU_WEBHOOK_URL',
          'webhookUrl 仅支持 https://open.feishu.cn/open-apis/bot/v2/hook/<token> 或 https://open.larksuite.com/open-apis/bot/v2/hook/<token>'
        );
      }
      next.webhookUrl = normalized;
    }
  }

  if (clearSigningSecret === true) next.signingSecret = '';
  const secretPatch = readStringPatch(body, ['signingSecret', 'signing_secret']);
  if (secretPatch.provided) {
    if (typeof secretPatch.value !== 'string') {
      throw new ApiError(400, 'INVALID_SIGNING_SECRET', 'signingSecret 必须为字符串');
    }
    const trimmed = secretPatch.value.trim();
    if (trimmed.length > MAX_SIGNING_SECRET_LENGTH) {
      throw new ApiError(
        400,
        'INVALID_SIGNING_SECRET',
        `signingSecret 过长（最多 ${MAX_SIGNING_SECRET_LENGTH} 字符）`
      );
    }
    next.signingSecret = trimmed;
  }

  if (notifyOnPaidPatch !== undefined) next.notifyOnPaid = notifyOnPaidPatch;
  if (notifyOnManualPatch !== undefined) next.notifyOnManualOrder = notifyOnManualPatch;
  if (notifyOnLowStockPatch !== undefined) next.notifyOnLowStock = notifyOnLowStockPatch;
  if (notifyOnAiHeartbeatPatch !== undefined) next.notifyOnAiHeartbeat = notifyOnAiHeartbeatPatch;
  const effectiveWebhookUrl = next.webhookUrl || envFallbackUrl;
  if (enabledPatch !== undefined) {
    next.enabled = enabledPatch;
  } else if (!hasStoredEnabled) {
    // 未显式设置过总开关：存在有效 Webhook（settings 或 env）时自动启用
    next.enabled = Boolean(effectiveWebhookUrl);
  } else if (!hadEffectiveWebhook && Boolean(next.webhookUrl)) {
    // 此前无有效 Webhook，首次配置合法 Webhook 且未显式指定 enabled 时自动启用
    next.enabled = true;
  }

  await writeStoredFeishuConfig(env, next, new Date().toISOString());
  const latest = await loadFeishuConfig(env);
  return { ok: true, config: toPublicFeishuConfig(latest) };
}

/** POST /api/admin/notify/test：立即发送连通测试卡片并记录 event_type='test' 日志 */
export async function handleAdminNotifyTest(
  env: Env,
  _body: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const config = await loadFeishuConfig(env);
  if (!config.webhookUrl) {
    throw new ApiError(
      400,
      'FEISHU_WEBHOOK_NOT_CONFIGURED',
      '尚未配置飞书机器人 Webhook，无法发送测试消息'
    );
  }
  const nowIso = new Date().toISOString();
  const dedupKey = `test:${Date.now()}:${randomHexLocal(6)}`;
  const outcome = await dispatchFeishuEvent(env, {
    eventType: 'test',
    dedupKey,
    orderId: '',
    skuId: '',
    switchKey: null,
    ignoreEnabled: true,
    summary: '独立商店飞书推送连通测试成功',
    buildCard: () => buildTestCard(nowIso),
  });
  if (outcome.status !== 'sent') {
    const data: Record<string, unknown> = {
      sent: false,
      httpStatus: outcome.httpStatus ?? 0,
      latencyMs: outcome.latencyMs ?? 0,
    };
    if (outcome.feishuCode !== undefined) data.feishuCode = outcome.feishuCode;
    if (outcome.feishuMsg) data.feishuMsg = outcome.feishuMsg;
    throw new ApiError(
      502,
      'FEISHU_SEND_FAILED',
      outcome.error || outcome.reason || '飞书推送发送失败',
      undefined,
      data
    );
  }
  const result: Record<string, unknown> = {
    ok: true,
    sent: true,
    httpStatus: outcome.httpStatus ?? 0,
    latencyMs: outcome.latencyMs ?? 0,
  };
  if (outcome.feishuCode !== undefined && outcome.feishuCode !== null) {
    result.feishuCode = outcome.feishuCode;
  }
  if (outcome.feishuMsg) result.feishuMsg = outcome.feishuMsg;
  return result;
}
