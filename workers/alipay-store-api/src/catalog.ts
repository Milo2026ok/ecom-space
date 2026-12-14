/**
 * 服务端商品目录与金额精确计算
 * ---------------------------------------------------------------------------
 * 安全原则：
 *   1. 订单金额只以服务端目录价为准，绝不相信前端传入的价格；
 *   2. 目录支持 KV 覆盖（catalog:current），由私有监控台通过管理员接口推送；
 *   3. 目录项严格按白名单字段构造，即使推送方夹带 cost / margin / profit 等
 *      字段也会被丢弃，绝不进入 KV 或响应。
 */

import type { CatalogItem, KVNamespace } from './types.ts';

export const CATALOG_KEY = 'catalog:current';

/** 金额转“分”：接受数字或字符串，拒绝超过 2 位小数、负数与非有限值 */
export function parseAmountToCents(value: unknown): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null;
    const scaled = value * 100;
    const rounded = Math.round(scaled);
    if (Math.abs(scaled - rounded) > 1e-6) return null;
    return Number.isSafeInteger(rounded) ? rounded : null;
  }
  if (typeof value === 'string') {
    const text = value.trim().replace(/^[¥￥]/, '').replace(/,/g, '');
    if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
    const [yuanPart, fractionPart = ''] = text.split('.');
    const cents = Number(yuanPart) * 100 + Number((fractionPart + '00').slice(0, 2));
    return Number.isSafeInteger(cents) ? cents : null;
  }
  return null;
}

/** 分 -> 支付宝 total_amount 格式字符串（两位小数） */
export function formatCents(cents: number): string {
  const value = Math.trunc(Number(cents) || 0);
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export function sanitizeText(value: unknown, maxLength = 200): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, maxLength);
}

const SKU_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** 严格白名单清洗单个目录项；非法输入直接抛错 */
export function sanitizeCatalogItem(raw: unknown): CatalogItem {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('商品项必须为 JSON 对象');
  }
  const obj = raw as Record<string, unknown>;
  const skuId = sanitizeText(obj.skuId ?? obj.id, 64);
  if (!SKU_ID_PATTERN.test(skuId)) {
    throw new Error(`无效 skuId：${skuId || '(空)'}`);
  }
  const name = sanitizeText(obj.name, 120);
  if (!name) throw new Error(`商品 ${skuId} 缺少 name`);

  const memberCents = parseAmountToCents(obj.memberPrice);
  const referenceCents = parseAmountToCents(obj.referencePrice);
  if (memberCents === null || memberCents <= 0) {
    throw new Error(`商品 ${skuId} 的 memberPrice 无效（需为大于 0 且最多两位小数的金额）`);
  }
  if (referenceCents === null || referenceCents <= 0) {
    throw new Error(`商品 ${skuId} 的 referencePrice 无效（需为大于 0 且最多两位小数的金额）`);
  }
  if (referenceCents < memberCents) {
    throw new Error(`商品 ${skuId} 的 referencePrice 不应低于 memberPrice`);
  }

  // 仅逐字段白名单复制，绝不展开原始对象
  const item: CatalogItem = {
    skuId,
    name,
    memberPrice: memberCents / 100,
    referencePrice: referenceCents / 100,
    active: obj.active !== false,
  };
  const category = sanitizeText(obj.category, 60);
  if (category) item.category = category;
  const spec = sanitizeText(obj.spec, 160);
  if (spec) item.spec = spec;
  const delivery = sanitizeText(obj.delivery, 80);
  if (delivery) item.delivery = delivery;
  const instructions = sanitizeText(obj.instructions, 300);
  if (instructions) item.instructions = instructions;
  if (Array.isArray(obj.badges)) {
    const badges = obj.badges
      .map((badge) => sanitizeText(badge, 40))
      .filter(Boolean)
      .slice(0, 6);
    if (badges.length > 0) item.badges = badges;
  }
  return item;
}

export function sanitizeCatalogItems(raw: unknown): CatalogItem[] {
  if (!Array.isArray(raw)) {
    throw new Error('items 必须为数组');
  }
  if (raw.length === 0) {
    throw new Error('items 不能为空');
  }
  if (raw.length > 200) {
    throw new Error('单次最多同步 200 个商品');
  }
  const seen = new Set<string>();
  const items: CatalogItem[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = sanitizeCatalogItem(raw[i]);
    if (seen.has(item.skuId)) {
      throw new Error(`items 中存在重复 skuId：${item.skuId}`);
    }
    seen.add(item.skuId);
    items.push(item);
  }
  return items;
}

/** 内置默认目录（与前端 /store/ 的 6 个 SKU 对齐；KV 同步后会覆盖） */
export const DEFAULT_CATALOG: CatalogItem[] = [
  {
    skuId: 'chatgpt-plus',
    name: 'ChatGPT Plus 官方月度代充',
    category: 'AI 订阅',
    spec: '个人自有官方账号 · 官方渠道续费',
    memberPrice: 138,
    referencePrice: 168,
    delivery: '15–30 分钟到账',
    instructions: '请使用本人自有官方账号，按卡密内的兑换指引完成订阅；如遇异常，请在 24 小时内联系客服补发。',
    badges: ['百亿补贴', '会员专享价', '全年延保 · 异常全额退'],
    active: true,
  },
  {
    skuId: 'claude-pro',
    name: 'Claude Pro 官方月度代充',
    category: 'AI 订阅',
    spec: '个人自有官方账号 · 官方支付链接',
    memberPrice: 148,
    referencePrice: 180,
    delivery: '15–30 分钟到账',
    instructions: '请使用本人自有官方账号，按卡密内的兑换指引完成订阅；如遇异常，请在 24 小时内联系客服补发。',
    badges: ['百亿补贴', '会员专享价', '全年延保 · 异常全额退'],
    active: true,
  },
  {
    skuId: 'cursor-pro',
    name: 'Cursor Pro 官方代充',
    category: 'AI 订阅',
    spec: '个人自有账号 · 官方订阅续费',
    memberPrice: 118,
    referencePrice: 140,
    delivery: '10–20 分钟到账',
    instructions: '请使用本人自有官方账号，按卡密内的兑换指引完成订阅；如遇异常，请在 24 小时内联系客服补发。',
    badges: ['百亿补贴', '会员专享价', '全年延保 · 异常全额退'],
    active: true,
  },
  {
    skuId: 'us-apple-gift',
    name: '美区 Apple ID 礼品卡 $10 / $25 / $50',
    category: '礼品卡',
    spec: '官方电子兑换码 · 多面额可选',
    memberPrice: 75,
    referencePrice: 88,
    delivery: '10–20 分钟发码',
    instructions: '打开美区 App Store 兑换页面输入卡密完成充值；卡密仅限本人使用，请勿泄露给他人。',
    badges: ['百亿补贴', '会员专享价', '免密交付'],
    active: true,
  },
  {
    skuId: 'hk-apple-gift',
    name: '港区 Apple 礼品卡',
    category: '礼品卡',
    spec: '官方电子兑换码 · 港币面额',
    memberPrice: 78,
    referencePrice: 92,
    delivery: '10–20 分钟发码',
    instructions: '打开港区 App Store 兑换页面输入卡密完成充值；卡密仅限本人使用，请勿泄露给他人。',
    badges: ['百亿补贴', '会员专享价', '免密交付'],
    active: true,
  },
  {
    skuId: 'cloud-api',
    name: '海外云与 API 充值协助（人工核价）',
    category: '云与 API',
    spec: 'Anthropic / OpenAI / Cloudflare 等',
    memberPrice: 100,
    referencePrice: 120,
    delivery: '30 分钟内响应',
    instructions: '该商品按实际额度人工核价，请先联系客服确认金额与交付方式，再完成下单。',
    badges: ['会员专享价', '一对一协助', '全年延保'],
    active: false,
  },
];

function cloneCatalogItem(item: CatalogItem): CatalogItem {
  return { ...item, badges: item.badges ? [...item.badges] : undefined };
}

/**
 * 读取当前生效目录：内置默认目录 + KV 覆盖（catalog:current）。
 * KV 中的每一项都会再次经过白名单清洗，防止脏数据进入订单计算。
 */
export async function getEffectiveCatalog(kv?: KVNamespace): Promise<CatalogItem[]> {
  const map = new Map<string, CatalogItem>();
  for (const item of DEFAULT_CATALOG) {
    map.set(item.skuId, cloneCatalogItem(item));
  }
  if (kv) {
    try {
      const raw = await kv.get(CATALOG_KEY);
      if (typeof raw === 'string' && raw) {
        const parsed = JSON.parse(raw) as { items?: unknown } | unknown[];
        const list = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)
            ? (parsed as { items: unknown[] }).items
            : [];
        for (const rawItem of list) {
          try {
            const item = sanitizeCatalogItem(rawItem);
            map.set(item.skuId, item);
          } catch {
            // 跳过损坏条目，保留默认目录兜底
          }
        }
      }
    } catch {
      // KV 读取或 JSON 损坏时回退内置目录
    }
  }
  return Array.from(map.values());
}

export interface StoredCatalog {
  version: number;
  source: string;
  syncedAt: string;
  items: CatalogItem[];
}

/** 将同步项合并进当前生效目录并返回完整存储对象（尚未写 KV） */
export function mergeCatalogForStorage(
  existing: CatalogItem[],
  incoming: CatalogItem[],
  source: string,
  syncedAt: string
): StoredCatalog {
  const map = new Map<string, CatalogItem>();
  for (const item of existing) map.set(item.skuId, cloneCatalogItem(item));
  for (const item of incoming) {
    // 与现有条目合并：未随同步下发的展示字段（如使用说明、交付时效）沿用旧值
    const previous = map.get(item.skuId);
    const merged: CatalogItem = previous
      ? {
          ...previous,
          ...item,
          badges: item.badges ? item.badges : previous.badges,
        }
      : item;
    map.set(item.skuId, cloneCatalogItem(merged));
  }
  return {
    version: 1,
    source: sanitizeText(source, 60) || 'supplier-monitor',
    syncedAt: syncedAt || new Date().toISOString(),
    items: Array.from(map.values()),
  };
}
