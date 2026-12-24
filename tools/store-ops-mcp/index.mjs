#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { parseEnv } from 'node:util';

const string = (maxLength = 300) => ({ type: 'string', maxLength });
const choice = (...values) => ({ type: 'string', enum: values });
const bool = { type: 'boolean' };
const int = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const money = { type: 'number', minimum: 0 };
const margin = { type: 'number', minimum: 0, exclusiveMaximum: 100 };
const obj = (properties, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const array = (items, maxItems = 100) => ({ type: 'array', items, minItems: 1, maxItems });
const skuId = { ...string(48), pattern: '^[a-z0-9][a-z0-9-]+$' };
const orderId = { ...string(64), pattern: '^[A-Za-z0-9_-]+$' };
const spuId = { ...string(64), pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' };
const changes = { dryRun: bool, reason: string(), idempotencyKey: { ...string(128), minLength: 1 } };
const cost = { costCents: int, costYuan: money };
const stockStatus = choice('in_stock', 'out_of_stock', 'disabled');
const product = {
  skuId,
  spuId,
  name: string(120),
  subtitle: string(160),
  category: string(40),
  description: string(5000),
  features: array(string(80), 20),
  badge: string(60),
  promoTag: string(60),
  imageUrl: string(2048),
  specLabel: string(32),
  isDefaultSpec: bool,
  specSortOrder: int,
  priceCents: int,
  memberPriceCents: int,
  originalPriceCents: int,
  active: bool,
  stockThreshold: int,
  sortOrder: { type: 'integer' },
  requiresAccountInput: bool,
  accountInputLabel: string(120),
  fulfillmentKind: choice('manual_service', 'membership_annual', 'voucher_topup', 'bundle_pro_plus_sku'),
  bundleTargetSku: string(48),
  checkoutMode: choice('manual', 'online', 'inquiry'),
  inventoryMode: choice('card_pool', 'quota', 'unlimited'),
  serviceQuota: int,
  purchaseMode: choice('guest', 'member_only'),
  deliveryLabel: string(60),
  tutorialSlug: { type: ['string', 'null'], maxLength: 64, pattern: '^[a-z0-9][a-z0-9-]{1,63}$' },
  detailMd: string(20000),
  usageSteps: { type: 'array', items: string(200), maxItems: 20 },
  deliveryNote: string(2000),
  ...changes,
};
const monitorConfig = obj({
  checkUrl: string(500),
  method: choice('GET', 'POST'),
  priceJsonPath: string(160),
  priceRegex: string(160),
  inStockJsonPath: string(160),
  inStockValues: array({ type: ['string', 'boolean', 'number'] }),
  outOfStockText: string(160),
  headers: obj(
    Object.fromEntries(
      ['Accept', 'Authorization', 'Content-Type', 'X-Api-Key', 'X-Client-Id', 'X-Version'].map((k) => [
        k,
        string(1024),
      ]),
    ),
  ),
});
const quote = obj(
  { skuId, sourceId: string(100), sourceName: string(64), ...cost, stockStatus, note: string() },
  ['skuId'],
);
const tools = new Map();
function tool(
  name,
  description,
  path,
  properties = {},
  required = [],
  method = 'POST',
  map = (args) => args,
) {
  tools.set('store_' + name, { description, path, method, map, inputSchema: obj(properties, required) });
}
tool('brief', '经营简报、库存和毛利告警 / Sales, stock and margin overview', 'brief', {}, [], 'GET');
tool('orders_list', '查询商店订单 / List store orders', 'orders', {
  search: string(120),
  status: string(40),
  limit: { ...int, minimum: 1, maximum: 200 },
});
tool(
  'order_detail',
  '查看商店订单（含 items[] 商品行与每行履约/卡密）与实际进价 / Inspect order with items[] and sourcing',
  'orders/detail',
  { orderId },
  ['orderId'],
);
tool(
  'order_record_actual_sourcing',
  '登记整单实际采购成本（分） / Record total procurement cost in cents',
  (a) => `orders/${a.orderId}/sourcing-actual`,
  {
    orderId,
    sourceId: string(100),
    sourceName: string(64),
    actualCostCents: int,
    note: string(),
    ...changes,
  },
  ['orderId', 'actualCostCents'],
);
tool(
  'order_fulfill',
  '开始或完成履约、登记售后 / Start, complete or mark after-sales',
  'orders/fulfill',
  {
    orderId,
    action: choice('start', 'complete', 'after_sale'),
    lineNo: { type: 'integer', minimum: 1, maximum: 999 },
    requestId: string(64),
    note: string(1000),
    ...changes,
  },
  ['orderId', 'action'],
);
tool(
  'order_request_refund',
  '仅提交退款审批，省略金额表示全额 / Request approval only, defaults to full refund',
  'approvals',
  { orderId, amountCents: { ...int, minimum: 1 }, ...changes },
  ['orderId'],
  'POST',
  ({ orderId, amountCents, ...meta }) => ({
    ...meta,
    action: 'refund_order',
    targetId: orderId,
    payload: { orderId, amountCents },
  }),
);
tool('products_list', '查询商品和全部规格 / List products and variants', 'products', {}, [], 'GET');
tool(
  'product_upsert',
  '创建或更新商品，支持试算 / Create or patch SKU, supports preview',
  'products/upsert',
  product,
  ['skuId'],
);
tool(
  'spu_add_sku',
  '为 SPU 增加规格 / Add a SKU to an existing group',
  (a) => `spus/${a.spuId}/skus`,
  product,
  ['spuId', 'skuId', 'specLabel', 'priceCents'],
);
tool('sources_list', '列出采购渠道 / List suppliers', 'sources', { skuId }, [], 'GET');
tool(
  'source_upsert',
  '更新货源，缺货会自动切源或下架 / Edit supplier, switch or unlist on depletion',
  'sources/upsert',
  {
    skuId,
    id: string(100),
    sourceId: string(100),
    name: string(64),
    url: string(500),
    ...cost,
    priority: { type: 'integer' },
    isPrimary: bool,
    stockStatus,
    monitorMode: choice('manual_feed', 'api_poll', 'public_http'),
    monitorConfig,
    note: string(),
    ...changes,
  },
  ['skuId'],
);
tool(
  'sources_check',
  '只巡检许可渠道，遇验证即停 / Check eligible suppliers, stop on challenges',
  'sources/check',
  { skuId, sourceId: string(100), ...changes },
);
tool(
  'sources_feed_quotes',
  '录入报价并可按目标毛利调价 / Feed supplier quotes with optional repricing',
  'sources/feed-quotes',
  { quotes: array(quote), autoRepriceTargetMarginPct: margin, ...changes },
  ['quotes'],
);
tool(
  'reprice_by_margin',
  '目标毛利调价，默认试算，深降价需审批 / Reprice by margin, preview by default, deep cuts need review',
  'reprice',
  { skuIds: array(skuId), targetMarginPct: margin, ...changes, dryRun: { ...bool, default: true } },
  ['skuIds', 'targetMarginPct'],
  'POST',
  (args) => ({ dryRun: true, ...args }),
);
tool(
  'stock_import',
  '导入卡密库存 / Import stock codes',
  'stock/import',
  { skuId, codes: array({ ...string(512), minLength: 1 }, 10000), ...changes },
  ['skuId', 'codes'],
);
tool(
  'approvals_list',
  '查询提案进度 / List approval requests',
  'approvals',
  {
    status: choice('all', 'pending', 'approved', 'rejected', 'executed', 'failed'),
    mine: choice('0', '1'),
  },
  [],
  'GET',
);
tool(
  'approval_create',
  '创建待老板审批提案（两段式变更） / Create an owner approval proposal',
  'approvals',
  {
    action: choice(
      'refund_order',
      'change_checkout_mode',
      'change_inventory_mode',
      'deep_price_drop',
      'bulk_reprice',
      'product_upsert',
      'spu_add_sku',
      'product_delete',
      'inventory_adjust',
      'reprice',
      'coupon_upsert',
      'coupon_delete',
      'config_update',
      'terms_update',
      'source_upsert',
      'sources_feed_quotes',
      'stock_import',
      'order_fulfill',
      'order_record_actual_sourcing',
    ),
    targetId: string(64),
    payload: { type: 'object' },
    reason: string(),
    idempotencyKey: { ...string(128), minLength: 1 },
    dryRun: bool,
  },
  ['action', 'payload', 'reason'],
);
tool(
  'approval_execute',
  '执行老板已审批通过（status=approved）的提案 / Execute an owner-approved proposal',
  (a) => `approvals/${a.approvalId}/execute`,
  {
    approvalId: { ...string(64), pattern: '^[A-Za-z0-9_-]+$' },
    note: string(),
    idempotencyKey: { ...string(128), minLength: 1 },
    dryRun: bool,
  },
  ['approvalId'],
);
tool('audit_logs_list', '查询操作审计 / List operation history', 'audit-logs', {}, [], 'GET');
tool(
  'inventory_adjust',
  '调整库存模式与名额：card_pool 仅可切换模式，quota/unlimited 支持 setQuota 或 delta / Adjust inventory mode and service quota',
  'inventory/adjust',
  {
    skuId,
    inventoryMode: choice('card_pool', 'quota', 'unlimited'),
    setQuota: int,
    delta: { type: ['string', 'number'] },
    items: array(
      obj(
        {
          skuId,
          inventoryMode: choice('card_pool', 'quota', 'unlimited'),
          setQuota: int,
          delta: { type: ['string', 'number'] },
        },
        ['skuId'],
      ),
    ),
    ...changes,
  },
);
tool('coupons_list', '查询全部优惠券 / List coupons', 'coupons', {}, [], 'GET');
tool(
  'coupon_upsert',
  '创建或更新优惠券 / Create or patch coupon',
  'coupons/upsert',
  {
    code: { ...string(32), minLength: 3, pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{2,31}$' },
    title: string(120),
    discountType: choice('fixed_cents', 'percent'),
    discountValue: { ...int, minimum: 1 },
    minAmountCents: int,
    minAmount: money,
    applicableSkus: { type: ['array', 'null'], items: string(64), maxItems: 100 },
    applicableSkusJson: { type: ['string', 'null'], maxLength: 4000 },
    maxUses: int,
    startsAt: { type: ['string', 'null'], maxLength: 64 },
    expiresAt: { type: ['string', 'null'], maxLength: 64 },
    active: bool,
    ...changes,
  },
  ['code'],
);
tool(
  'coupon_delete',
  '删除优惠券 / Delete coupon',
  'coupons/delete',
  { code: { ...string(32), minLength: 3 }, ...changes },
  ['code'],
);
tool('config_get', '读取非敏感运营配置 / Read non-secret store configuration', 'config', {}, [], 'GET');
tool(
  'config_update',
  '更新白名单运营配置（会员年卡价、会员下单额度、低库存阈值、飞书通知开关） / Update whitelisted store configuration',
  'config',
  {
    membershipAnnualPriceCents: { ...int, minimum: 1 },
    membershipAnnualPriceYuan: { type: 'number', minimum: 0.01 },
    memberMonthlyOrderLimit: int,
    memberAnnualOrderLimit: int,
    lowStockThreshold: int,
    notifyEnabled: bool,
    notifyOnPaid: bool,
    notifyOnManualOrder: bool,
    notifyOnLowStock: bool,
    notifyOnAiHeartbeat: bool,
    ...changes,
  },
);
tool('terms_get', '读取 /terms/ 条款 / Read store terms', 'terms', {}, [], 'GET');
tool(
  'terms_update',
  '更新 /terms/ 条款 / Update store terms',
  'terms',
  {
    termsTitle: string(120),
    termsContent: string(12000),
    afterSaleNotice: string(500),
    contactWechat: string(80),
    ...changes,
  },
);
tool(
  'product_delete',
  '安全删除商品（历史订单自动降级停售，保护 store-pro） / Safely delete or unlist a product',
  'products/delete',
  { skuId, ...changes },
  ['skuId'],
);
tool(
  'heartbeat',
  '上报云端店长心跳 / Report store-manager heartbeat',
  'heartbeat',
  {
    status: choice('online', 'degraded', 'error', 'maintenance'),
    summary: string(500),
    timeoutMinutes: { ...int, minimum: 1, maximum: 1440 },
    ...changes,
  },
);
tool(
  'heartbeats_list',
  '查询云端店长心跳与离线状态 / List store-manager heartbeats',
  'heartbeat',
  { actor: string(100) },
  [],
  'GET',
);

const READ_ONLY_TOOLS = new Set([
  'store_brief',
  'store_orders_list',
  'store_order_detail',
  'store_products_list',
  'store_sources_list',
  'store_coupons_list',
  'store_config_get',
  'store_terms_get',
  'store_approvals_list',
  'store_audit_logs_list',
  'store_heartbeat',
  'store_heartbeats_list',
]);
const ROLE_TOOL_ALLOWLIST = {
  patrol: new Set([...READ_ONLY_TOOLS, 'store_sources_check']),
  proposer: new Set([
    ...READ_ONLY_TOOLS,
    'store_sources_check',
    'store_approval_create',
    'store_order_request_refund',
  ]),
  executor: new Set([...READ_ONLY_TOOLS, 'store_approval_execute']),
};
function currentRole() {
  const file = process.env.STORE_OPS_ENV_FILE;
  const env = { ...(file ? parseEnv(readFileSync(file, 'utf8')) : {}), ...process.env };
  const role = (env.STORE_MCP_ROLE || 'all').trim().toLowerCase();
  if (role === 'patrol' || role === 'proposer' || role === 'executor') return role;
  return 'all';
}
function isToolAllowedForRole(name, role) {
  if (role === 'all') return true;
  return ROLE_TOOL_ALLOWLIST[role]?.has(name) ?? false;
}
function valid(schema, value) {
  if (Array.isArray(schema.type)) {
    if (value === null) return schema.type.includes('null');
    return schema.type.some((t) => valid({ ...schema, type: t }, value));
  }
  if (value === null) return schema.type === 'null';
  switch (schema.type) {
    case 'object':
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      if (!schema.properties) return true;
      return (
        (schema.required ?? []).every((k) => Object.hasOwn(value, k)) &&
        Object.entries(value).every(
          ([k, v]) =>
            schema.additionalProperties !== false
              ? !Object.hasOwn(schema.properties, k) || valid(schema.properties[k], v)
              : Object.hasOwn(schema.properties, k) && valid(schema.properties[k], v),
        )
      );
    case 'array':
      return (
        Array.isArray(value) &&
        value.length >= (schema.minItems ?? 0) &&
        value.length <= (schema.maxItems ?? Infinity) &&
        value.every((v) => valid(schema.items, v))
      );
    case 'string':
      return (
        typeof value === 'string' &&
        value.length >= (schema.minLength ?? 0) &&
        value.length <= (schema.maxLength ?? Infinity) &&
        (!schema.enum || schema.enum.includes(value)) &&
        (!schema.pattern || new RegExp(schema.pattern).test(value))
      );
    case 'integer':
    case 'number':
      return (
        Number.isFinite(value) &&
        (schema.type === 'number' || Number.isSafeInteger(value)) &&
        value >= (schema.minimum ?? -Infinity) &&
        value <= (schema.maximum ?? Infinity) &&
        value < (schema.exclusiveMaximum ?? Infinity)
      );
    default:
      return typeof value === schema.type;
  }
}
function settings() {
  const file = process.env.STORE_OPS_ENV_FILE;
  const env = { ...(file ? parseEnv(readFileSync(file, 'utf8')) : {}), ...process.env };
  const base = new URL(env.STORE_API_BASE);
  if (
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !(
      base.protocol === 'https:' ||
      (base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))
    )
  )
    throw Error();
  const token = env.STORE_AI_TOKEN?.trim() || env.STORE_ADMIN_TOKEN?.trim();
  const actor = env.STORE_MCP_ACTOR || 'ai:store-manager-dsh';
  if (!token || !/^ai:[\w.-]{1,64}$/.test(actor)) throw Error();
  return {
    base,
    token,
    actor,
    secrets: [env.STORE_AI_TOKEN, env.STORE_ADMIN_TOKEN].map((t) => t?.trim()).filter(Boolean),
  };
}
function content(text, isError = false) {
  return { content: [{ type: 'text', text }], isError };
}
async function invoke(entry, args) {
  try {
    const { base, token, actor, secrets } = settings();
    const path = typeof entry.path === 'function' ? entry.path(args) : entry.path;
    const url = new URL(`${base.href.replace(/\/+$/, '')}/api/ai/${path}`);
    const options = {
      method: entry.method,
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
      headers: {
        Authorization: `Bearer ${token}`,
        'X-AI-Actor': actor,
        'X-Store-Require-Review': '1',
        'Content-Type': 'application/json',
      },
    };
    if (entry.method === 'GET') url.search = new URLSearchParams(args).toString();
    else options.body = JSON.stringify(entry.map(args));
    const response = await fetch(url, options);
    if (!response.ok) return content(`Store API HTTP ${response.status}`, true);
    const data = await response.json();
    const text = JSON.stringify({ ...data, httpStatus: response.status }, (key, value) =>
      /^(?:token|authorization|headers|ai_ops_token|admin_token)$/i.test(key) ? undefined : value,
    );
    return content(secrets.reduce((s, secret) => s.replaceAll(secret, '[redacted]'), text));
  } catch {
    return content('Store API unavailable. Check configuration or connection.', true);
  }
}
async function respond(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } };
  }
  const id = msg?.id ?? null;
  const error = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  if (
    msg?.jsonrpc !== '2.0' ||
    typeof msg.method !== 'string' ||
    (!['string', 'number'].includes(typeof id) && id !== null)
  )
    return error(-32600, 'Invalid Request');
  if (!Object.hasOwn(msg, 'id')) return;
  let result;
  switch (msg.method) {
    case 'initialize': {
      const requested = msg.params?.protocolVersion;
      result = {
        protocolVersion: ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(requested)
          ? requested
          : '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'store-ops-mcp', version: '1.0.0' },
      };
      break;
    }
    case 'ping':
    case 'notifications/initialized':
      result = {};
      break;
    case 'tools/list': {
      const role = currentRole();
      result = {
        tools: Array.from(tools)
          .filter(([name]) => isToolAllowedForRole(name, role))
          .map(([name, { description, inputSchema }]) => ({
            name,
            description,
            inputSchema,
          })),
      };
      break;
    }
    case 'tools/call': {
      const toolName = msg.params?.name;
      const entry = tools.get(toolName),
        args = msg.params?.arguments ?? {};
      if (!entry || !valid(entry.inputSchema, args)) return error(-32602, 'Invalid tool or arguments');
      const role = currentRole();
      if (!isToolAllowedForRole(toolName, role)) {
        result = content(
          `Tool ${toolName} is forbidden for STORE_MCP_ROLE=${role}`,
          true,
        );
        break;
      }
      result = await invoke(entry, args);
      break;
    }
    default:
      return error(-32601, 'Method not found');
  }
  return { jsonrpc: '2.0', id, result };
}
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const response = await respond(line);
  if (response) process.stdout.write(JSON.stringify(response) + '\n');
}
