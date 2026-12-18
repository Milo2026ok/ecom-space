import type { BizType, CatalogItem, KVNamespace } from './types.ts';

/**
 * 默认目录覆盖 key：KV 中写入 JSON 数组即可覆盖 / 增补默认目录。
 * 兼容旧版 `catalog:current`（读取时作为回退，写入统一使用 `catalog:default`）。
 */
export const CATALOG_KEY = 'catalog:default';
export const LEGACY_CATALOG_KEY = 'catalog:current';

export const MAX_CATALOG_ITEMS = 200;
export const SKU_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * 内置完整默认目录（与主站 `src/data/site-config.ts` / 商店页口径一致）：
 * - membership：主站工具与资料会员（pro-annual ¥199 / pro-lifetime 早鸟 ¥99 / pro-lifetime-regular ¥299）
 * - store：独立商店（store-pro 商店会员权益 ¥99/年 + 6 个现有商店商品 SKU）
 *
 * 目录是唯一价格权威，前端传入的 amount / price 一律忽略。
 */
export const DEFAULT_CATALOG: CatalogItem[] = [
  // ===================== 主站会员（bizType: membership，固定售价） =====================
  {
    skuId: 'pro-annual',
    name: '电商策库 · 工具与资料年度会员',
    bizType: 'membership',
    category: '主站会员',
    spec: '¥199 / 年 · 五大岗位工具与资料全年下载',
    delivery: '支付成功后即时发放激活卡密',
    instructions:
      '复制下方激活卡密，前往电商策库「解锁会员」页面（/unlock/）粘贴核验；年度会员有效期内可持续下载五大岗位工具与资料，并同步后续更新。',
    badges: ['主站会员', '年度订阅', '即时发码'],
    memberPrice: 199,
    referencePrice: 199,
    active: true,
  },
  {
    skuId: 'pro-lifetime',
    name: '电商策库 · 早鸟永久买断',
    bizType: 'membership',
    category: '主站会员',
    spec: '¥99 限时早鸟 · 一次付费永久有效',
    delivery: '支付成功后即时发放激活卡密',
    instructions:
      '复制下方激活卡密，前往电商策库「解锁会员」页面（/unlock/）粘贴核验；一次买断永久有效，锁定五大岗位工具与资料及后续更新，无需续费。',
    badges: ['主站会员', '早鸟价', '永久买断'],
    memberPrice: 99,
    referencePrice: 299,
    active: true,
  },
  {
    skuId: 'pro-lifetime-regular',
    name: '电商策库 · 永久买断（原价档）',
    bizType: 'membership',
    category: '主站会员',
    spec: '¥299 常规永久买断 · 一次付费永久有效',
    delivery: '支付成功后即时发放激活卡密',
    instructions:
      '复制下方激活卡密，前往电商策库「解锁会员」页面（/unlock/）粘贴核验；一次买断永久有效，锁定五大岗位工具与资料及后续更新，无需续费。',
    badges: ['主站会员', '永久买断', '即时发码'],
    memberPrice: 299,
    referencePrice: 299,
    active: true,
  },

  // ===================== 独立商店（bizType: store） =====================
  {
    skuId: 'store-pro',
    name: '商店会员权益',
    bizType: 'store',
    category: '商店会员',
    spec: '365 天年度会员 · 全店会员专享价与专属售后保障',
    delivery: '支付成功后即时发放商店会员激活码',
    description:
      '¥99/年（365 天有效），解锁全店会员专享价、会员稳妥渠道与专属售后保障。开通后凭下单邮箱/QQ 号与自设 4–6 位查单密码在商店页随时查单与恢复会员专享价；仅限独立商店权益，不含主站知识与工具卡密。',
    instructions:
      '支付成功后自动开通商店会员权益（365 天年度有效）；开通后凭下单邮箱/QQ 号与自设 4–6 位查单密码，在独立商店页面（/store/#lookup）随时查单与恢复会员专享价，解锁全场会员专享价与专属售后保障。仅限独立商店权益，不含主站知识与工具卡密。',
    badges: ['独立商店', '年度会员', '会员直供'],
    memberPrice: 99,
    referencePrice: 199,
    active: true,
  },
  {
    skuId: 'chatgpt-plus',
    name: 'ChatGPT Plus 官方月度代充',
    bizType: 'store',
    category: 'AI 订阅',
    spec: '个人自有官方账号 · 官方渠道续费',
    delivery: '15–30 分钟到账',
    description: '仅协助本人自有账号正规订阅，不接触主邮箱密码。',
    instructions:
      '1. 复制专属激活凭证码，保留本笔订单号以便售后核验。\n2. 添加客服微信发送凭证码与待充账号邮箱。\n3. 15–30 分钟内核对官方账单邮件到账。',
    badges: ['会员直供', '官方渠道', '会员专享售后保障'],
    memberPrice: 138,
    referencePrice: 168,
    active: true,
  },
  {
    skuId: 'claude-pro',
    name: 'Claude Pro 官方月度代充',
    bizType: 'store',
    category: 'AI 订阅',
    spec: '个人自有官方账号 · 官方支付链接',
    delivery: '15–30 分钟到账',
    description: '优先官方支付链接代付，尽量避免密码交接；适用独立售后口径，详见说明页。',
    instructions:
      '1. 复制专属激活凭证码，并在 Claude 账单页复制官方 Checkout 链接。\n2. 提交凭证码与官方支付链接完成代付核验，全程不接触账号密码。\n3. 收到官方 Pro 账单确认后即可在 Claude Code / 网页端正常使用。',
    badges: ['会员专享价', '官方渠道', '适用独立售后口径'],
    memberPrice: 148,
    referencePrice: 180,
    active: true,
  },
  {
    skuId: 'cursor-pro',
    name: 'Cursor Pro 官方代充',
    bizType: 'store',
    category: 'AI 订阅',
    spec: '个人自有账号 · 官方订阅续费',
    delivery: '10–20 分钟到账',
    description: '支持独立开发者与小型团队账号，按官方账单核验。',
    instructions:
      '1. 复制专属激活凭证码并登录你的 Cursor 账号后台 Billing 页面。\n2. 使用官方支付链接核验或联系客服凭码完成当月正规续费。\n3. 在 Cursor 客户端刷新账户状态，核对 Pro 额度与账单发票。',
    badges: ['会员直供', '官方渠道', '会员专享售后保障'],
    memberPrice: 118,
    referencePrice: 140,
    active: true,
  },
  {
    skuId: 'us-apple-gift',
    name: '美区 Apple ID 礼品卡',
    bizType: 'store',
    category: '礼品卡',
    spec: '官方电子兑换码 · 多面额可选',
    delivery: '10–20 分钟发码',
    description: '卡密文本一对一交付，附美区 App Store 兑换指引，面额与当日报价请先咨询客服。',
    instructions:
      '1. 复制下方美区电子兑换卡密（面额与当日报价请添加客服微信咨询）。\n2. 打开美区 App Store → 点击右上角头像 → 选择 Redeem Gift Card or Code。\n3. 粘贴卡密立即充入 Apple 账户余额，用于 iOS 端自行订阅 AI 应用。',
    badges: ['会员直供', '会员专享价', '免密交付'],
    memberPrice: 75,
    referencePrice: 88,
    active: true,
  },
  {
    skuId: 'hk-apple-gift',
    name: '港区 Apple 礼品卡',
    bizType: 'store',
    category: '礼品卡',
    spec: '官方电子兑换码 · 港币面额',
    delivery: '10–20 分钟发码',
    description: '适合港区 App Store 订阅，无需提供 Apple ID 密码，面额与当日报价请先咨询客服。',
    instructions:
      '1. 复制下方港区 Apple 电子兑换码，核对账号地区为香港区。\n2. 在港区 App Store 头像页点击「兑换礼品卡或代码」粘贴提交。\n3. 余额到账后即可直接在 App Store 绑定并按月扣费续订。',
    badges: ['会员直供', '会员专享价', '免密交付'],
    memberPrice: 78,
    referencePrice: 92,
    active: true,
  },
  {
    skuId: 'cloud-api',
    name: '海外云与 API 充值协助',
    bizType: 'store',
    category: '云与 API',
    spec: 'Anthropic / OpenAI / Cloudflare 等',
    delivery: '30 分钟内响应',
    description: '协助核对官方账单、额度上限与绑卡流程。',
    instructions:
      '1. 复制专属服务核销码，记录你要充值的平台（Anthropic / OpenAI / Cloudflare）。\n2. 凭核销码预约一对一协助，按官方实时汇率与小额试跑额度完成绑卡与限额设置。\n3. 核对官方 Console 余额与 Spending Limit 生效后确认收货。',
    badges: ['会员专享价', '官方渠道', '会员专享售后保障'],
    memberPrice: 99,
    referencePrice: 129,
    active: true,
  },
];

/** 金额转分：仅接受最多两位小数的非负有限数，非法返回 null */
export function parseAmountToCents(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return null;
    const cents = Math.round(raw * 100);
    if (!Number.isSafeInteger(cents)) return null;
    if (Math.abs(raw * 100 - cents) > 1e-6) return null;
    return cents;
  }
  if (typeof raw !== 'string') return null;
  let text = raw.trim();
  if (!text) return null;
  if (text.startsWith('¥') || text.startsWith('￥')) text = text.slice(1).trim();
  text = text.replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  const cents = Number(whole) * 100 + Number((frac + '00').slice(0, 2));
  if (!Number.isSafeInteger(cents)) return null;
  return cents;
}

/** 分转两位小数字符串，例如 19900 -> "199.00" */
export function formatCents(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new Error('formatCents 需要非负整数分');
  }
  const whole = Math.floor(cents / 100);
  const frac = String(cents % 100).padStart(2, '0');
  return `${whole}.${frac}`;
}

export function sanitizeText(raw: unknown, maxLength: number): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, maxLength);
  // 截断后可能露出尾部空白（如换行/空格）；再裁剪一次保证写库与回读幂等一致
  return cleaned.trimEnd();
}

function sanitizeStringArray(raw: unknown, maxItems: number, maxLength: number): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    const text = sanitizeText(item, maxLength);
    if (!text) continue;
    if (!out.includes(text)) out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function inferBizType(skuId: string): BizType {
  return skuId.startsWith('pro-') ? 'membership' : 'store';
}

export interface SanitizeCatalogOptions {
  /** 未提供 bizType 时使用的回退值（合并旧 KV 数据时取原目录项） */
  fallbackBizType?: BizType;
}

/**
 * 白名单式清洗目录项：只保留公开售卖所需字段，
 * 成本 / 利润 / 内部备注等字段一律丢弃。
 */
export function sanitizeCatalogItem(raw: unknown, options: SanitizeCatalogOptions = {}): CatalogItem {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('目录项必须为对象');
  }
  const obj = raw as Record<string, unknown>;
  const skuId = sanitizeText(obj.skuId, 64);
  if (!SKU_ID_PATTERN.test(skuId)) {
    throw new Error(`skuId 不合法：${skuId || '(空)'}`);
  }
  const name = sanitizeText(obj.name, 120);
  if (!name) throw new Error(`SKU ${skuId} 缺少名称`);

  const rawBizType = sanitizeText(obj.bizType, 20).toLowerCase();
  let bizType: BizType;
  if (rawBizType === 'membership' || rawBizType === 'store') {
    bizType = rawBizType;
  } else if (rawBizType) {
    throw new Error(`SKU ${skuId} 的 bizType 必须为 membership 或 store`);
  } else if (options.fallbackBizType) {
    bizType = options.fallbackBizType;
  } else {
    bizType = inferBizType(skuId);
  }

  const memberPrice = parseAmountToCents(obj.memberPrice);
  if (memberPrice === null || memberPrice <= 0) {
    throw new Error(`SKU ${skuId} 的 memberPrice 必须为大于 0 且最多两位小数的金额`);
  }
  const referencePrice = parseAmountToCents(obj.referencePrice);
  if (referencePrice === null || referencePrice <= 0) {
    throw new Error(`SKU ${skuId} 的 referencePrice 必须为大于 0 且最多两位小数的金额`);
  }
  if (referencePrice < memberPrice) {
    throw new Error(`SKU ${skuId} 的 referencePrice 不能小于 memberPrice`);
  }

  const item: CatalogItem = {
    skuId,
    name,
    bizType,
    memberPrice: memberPrice / 100,
    referencePrice: referencePrice / 100,
    active: obj.active !== false,
  };
  const category = sanitizeText(obj.category, 40);
  if (category) item.category = category;
  const spec = sanitizeText(obj.spec, 160);
  if (spec) item.spec = spec;
  const delivery = sanitizeText(obj.delivery, 120);
  if (delivery) item.delivery = delivery;
  const description = sanitizeText(obj.description, 5000);
  if (description) item.description = description;
  const instructions = sanitizeText(obj.instructions, 2000);
  if (instructions) item.instructions = instructions;
  const badges = sanitizeStringArray(obj.badges, 8, 24);
  if (badges && badges.length > 0) item.badges = badges;
  return item;
}

export function sanitizeCatalogItems(rawList: unknown, baseCatalog: CatalogItem[] = []): CatalogItem[] {
  if (!Array.isArray(rawList) || rawList.length === 0) {
    throw new Error('目录必须为非空数组');
  }
  if (rawList.length > MAX_CATALOG_ITEMS) {
    throw new Error(`目录条目不能超过 ${MAX_CATALOG_ITEMS} 项`);
  }
  const baseById = new Map(baseCatalog.map((item) => [item.skuId, item]));
  const seen = new Set<string>();
  const result: CatalogItem[] = [];
  for (const raw of rawList) {
    const skuId = raw && typeof raw === 'object' ? sanitizeText((raw as Record<string, unknown>).skuId, 64) : '';
    const fallbackBizType = baseById.get(skuId)?.bizType;
    const item = sanitizeCatalogItem(raw, { fallbackBizType });
    if (seen.has(item.skuId)) {
      throw new Error(`目录中存在重复 skuId：${item.skuId}`);
    }
    seen.add(item.skuId);
    result.push(item);
  }
  return result;
}

export interface StoredCatalog {
  items: CatalogItem[];
  updatedAt?: string;
}

async function readStoredCatalogRaw(kv: KVNamespace): Promise<{ raw: unknown; key: string } | null> {
  for (const key of [CATALOG_KEY, LEGACY_CATALOG_KEY]) {
    let value: unknown;
    try {
      value = await kv.get(key, { type: 'json' });
    } catch {
      value = null;
    }
    if (!value) continue;
    if (Array.isArray(value)) return { raw: value, key };
    if (typeof value === 'object' && value !== null) {
      const obj = value as Record<string, unknown>;
      if (Array.isArray(obj.items)) return { raw: obj.items, key };
    }
  }
  return null;
}

/**
 * 生效目录 = 内置默认目录 + KV 覆盖项（按 skuId 覆盖 / 追加，可选字段缺失时保留默认值）。
 * 读取顺序：`catalog:default` 优先，旧版 `catalog:current` 回退。
 */
export async function getEffectiveCatalog(kv: KVNamespace): Promise<CatalogItem[]> {
  const merged = new Map<string, CatalogItem>();
  for (const item of DEFAULT_CATALOG) {
    merged.set(item.skuId, { ...item });
  }
  let stored: { raw: unknown; key: string } | null = null;
  try {
    stored = await readStoredCatalogRaw(kv);
  } catch {
    stored = null;
  }
  if (stored && Array.isArray(stored.raw)) {
    for (const entry of stored.raw) {
      const skuId = entry && typeof entry === 'object' ? sanitizeText((entry as Record<string, unknown>).skuId, 64) : '';
      const previous = merged.get(skuId);
      try {
        const sanitized = sanitizeCatalogItem(entry, { fallbackBizType: previous?.bizType });
        merged.set(sanitized.skuId, previous ? { ...previous, ...sanitized } : sanitized);
      } catch (err) {
        console.error('忽略非法目录覆盖项：', err instanceof Error ? err.message : String(err));
      }
    }
  }
  return Array.from(merged.values());
}

function mergeOptional(previous: CatalogItem | undefined, incoming: CatalogItem): CatalogItem {
  if (!previous) return incoming;
  const merged: CatalogItem = { ...previous, ...incoming };
  if (!incoming.category) merged.category = previous.category;
  if (!incoming.spec) merged.spec = previous.spec;
  if (!incoming.delivery) merged.delivery = previous.delivery;
  if (!incoming.description) merged.description = previous.description;
  if (!incoming.instructions) merged.instructions = previous.instructions;
  if (!incoming.badges) merged.badges = previous.badges;
  return merged;
}

/** 将管理端提交的增量目录合并进现有目录（白名单清洗后写入 catalog:default） */
export async function mergeCatalogForStorage(kv: KVNamespace, incomingRaw: unknown): Promise<CatalogItem[]> {
  const current = await getEffectiveCatalog(kv);
  const sanitizedIncoming = sanitizeCatalogItems(incomingRaw, current);
  const byId = new Map(current.map((item) => [item.skuId, item]));
  for (const item of sanitizedIncoming) {
    byId.set(item.skuId, mergeOptional(byId.get(item.skuId), item));
  }
  const items = Array.from(byId.values());
  const payload: StoredCatalog = {
    items,
    updatedAt: new Date().toISOString(),
  };
  await kv.put(CATALOG_KEY, JSON.stringify(payload));
  return items;
}

/** 是否固定售价（不参与商店会员折扣）：主站会员与 store-pro 会员本身 */
export function isFixedPriceSku(sku: Pick<CatalogItem, 'skuId' | 'bizType'>): boolean {
  return sku.bizType === 'membership' || sku.skuId === 'store-pro';
}

/**
 * 服务端唯一计价函数（单位：分）：
 * - membership / store-pro：固定按 memberPrice 收费；
 * - store 商品：isStorePro=true 用 memberPrice，否则用 referencePrice。
 */
export function resolveUnitPriceCents(sku: CatalogItem, isStorePro: boolean): number | null {
  const useMemberPrice = isFixedPriceSku(sku) || isStorePro;
  const raw = useMemberPrice ? sku.memberPrice : sku.referencePrice;
  return parseAmountToCents(raw);
}

/**
 * 商店订单售后条款资格（下单时由服务端按 isStorePro 核验并随后续计价/订单记录保存）：
 * - member：商店会员订单，享商店会员权益售后保障；
 * - regular：常规单，未享商店会员权益；
 * - unknown：旧订单记录缺少合法布尔标记时的保守兜底，以客服核验为准。
 */
export type ExtendedWarrantyEntitlement = 'member' | 'regular' | 'unknown';

export const REGULAR_WARRANTY_CLAUSE = '本单未享商店会员权益，常规售后以说明页（/store/terms/）为准';
export const MEMBER_WARRANTY_CLAUSE =
  '已享商店会员权益售后保障：正常使用下单 7 天内异常退全款，超过 7 天根据订单时间按剩余使用时间比例退款，具体以 /store/terms/ 说明为准';
export const CLAUDE_WARRANTY_CLAUSE =
  'Claude 相关商品适用独立售后口径，具体以商品详情及 /store/terms/ 说明为准';
export const UNKNOWN_WARRANTY_CLAUSE = '本单商店会员售后保障以客服核验及 /store/terms/ 说明为准';

const LEGACY_WARRANTY_CLAUSE_PATTERNS: RegExp[] = [
  /常规单不含[^，,；;。！？!?\n]*/g,
  /自动生效下单[^，,；;。！？!?\n]*/g,
  /本单[^，,；;。！？!?\n]*待核验[^，,；;。！？!?\n]*/g,
];

export function resolveExtendedWarrantyEntitlement(isStorePro: unknown): ExtendedWarrantyEntitlement {
  if (isStorePro === true) return 'member';
  if (isStorePro === false) return 'regular';
  return 'unknown';
}

function isClaudeStoreSku(skuId: string): boolean {
  return skuId.trim().toLowerCase().startsWith('claude');
}

function warrantyClauseFor(entitlement: ExtendedWarrantyEntitlement, skuId: string): string {
  if (isClaudeStoreSku(skuId)) return CLAUDE_WARRANTY_CLAUSE;
  if (entitlement === 'member') return MEMBER_WARRANTY_CLAUSE;
  if (entitlement === 'regular') return REGULAR_WARRANTY_CLAUSE;
  return UNKNOWN_WARRANTY_CLAUSE;
}

/** 仅对独立商店中参与售后条款治理的商品订单改写说明；store-pro 自身是开通会员，主站会员不涉及 */
export function orderInstructionsNeedWarrantyGovernance(
  sku: Pick<CatalogItem, 'skuId' | 'bizType'>
): boolean {
  return sku.bizType === 'store' && sku.skuId !== 'store-pro';
}

interface WarrantyClauseSpan {
  start: number;
  end: number;
}

function findWarrantyClauseSpans(text: string): WarrantyClauseSpan[] {
  const rawSpans: WarrantyClauseSpan[] = [];
  for (const clause of [
    REGULAR_WARRANTY_CLAUSE,
    MEMBER_WARRANTY_CLAUSE,
    CLAUDE_WARRANTY_CLAUSE,
    UNKNOWN_WARRANTY_CLAUSE,
  ]) {
    let from = 0;
    while (from < text.length) {
      const start = text.indexOf(clause, from);
      if (start === -1) break;
      rawSpans.push({ start, end: start + clause.length });
      from = start + clause.length;
    }
  }
  for (const pattern of LEGACY_WARRANTY_CLAUSE_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      if (!match[0]) {
        pattern.lastIndex += 1;
        continue;
      }
      rawSpans.push({ start: match.index, end: match.index + match[0].length });
    }
  }
  rawSpans.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: WarrantyClauseSpan[] = [];
  for (const span of rawSpans) {
    const last = merged[merged.length - 1];
    if (last && span.start <= last.end) {
      if (span.end > last.end) last.end = span.end;
      continue;
    }
    merged.push({ ...span });
  }
  return merged;
}

function replaceWarrantyClauses(instructions: string, targetClause: string): string {
  const spans = findWarrantyClauseSpans(instructions);
  if (spans.length === 0) return instructions;
  let result = '';
  let cursor = 0;
  let replaced = false;
  for (const span of spans) {
    let start = span.start;
    if (replaced) {
      const leading = instructions.slice(cursor, start);
      const separator = /([，,；;]\s*)$/.exec(leading);
      if (separator) start -= separator[0].length;
    }
    result += instructions.slice(cursor, start);
    if (!replaced) {
      result += targetClause;
      replaced = true;
    }
    cursor = span.end;
  }
  result += instructions.slice(cursor);
  return result;
}

function appendWarrantyClause(instructions: string, clause: string): string {
  const lines = instructions.split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (!line.trim()) continue;
    const punctuationMatch = /([。.!！?？])(\s*)$/.exec(line);
    if (punctuationMatch) {
      const punctuationIndex = line.length - punctuationMatch[0].length;
      const ending = punctuationMatch[1];
      const trailingSpace = punctuationMatch[2];
      lines[index] = `${line.slice(0, punctuationIndex)}，${clause}${ending}${trailingSpace}`;
    } else {
      lines[index] = `${line}，${clause}。`;
    }
    break;
  }
  return lines.join('\n');
}

/**
 * 统一生成/回显订单交付说明：
 * - 新单：创建时按本单核验的 isStorePro 写入正确说明，Claude 商品统一使用独立售后口径；
 * - 存量旧单：回显时把旧目录说明按订单已保存权益改写，保留无关交付步骤与到账时效；
 *   旧记录缺少合法布尔资格标记时按 unknown 保守处理。
 */
export function resolveOrderInstructions(params: {
  skuId: string;
  bizType: BizType;
  isStorePro?: unknown;
  instructions?: string;
}): string {
  const raw = params.instructions ?? '';
  if (!orderInstructionsNeedWarrantyGovernance({ skuId: params.skuId, bizType: params.bizType })) {
    return raw;
  }
  const entitlement = resolveExtendedWarrantyEntitlement(params.isStorePro);
  const targetClause = warrantyClauseFor(entitlement, params.skuId);
  if (!raw.trim()) return `${targetClause}。`;

  const spans = findWarrantyClauseSpans(raw);
  if (spans.length === 0) {
    return appendWarrantyClause(raw, targetClause);
  }
  return replaceWarrantyClauses(raw, targetClause);
}
