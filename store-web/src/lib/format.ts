import type { StoreQuotaPolicy, StoreQuotaState } from './types';

export const DEFAULT_WECHAT_ID =
  (import.meta.env.PUBLIC_STORE_WECHAT_ID as string | undefined)?.trim() || 'zhangfacai_ecom';

export const MAIN_SITE_URL =
  (import.meta.env.PUBLIC_MAIN_SITE_URL as string | undefined)?.trim() || 'https://quceku.app';

export const STORE_NAME = '电商策库 · 独立商店';
export const STORE_SHORT_NAME = '策库商店';

export function formatCents(cents: number | null | undefined, withSymbol = true): string {
  const num = typeof cents === 'number' && Number.isFinite(cents) ? cents : 0;
  const yuan = Math.round(num) / 100;
  const text = Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2).replace(/\.00$/, '');
  return withSymbol ? `¥${text}` : text;
}

export function formatYuan(yuan: number | string | null | undefined, withSymbol = true): string {
  const num = typeof yuan === 'number' ? yuan : Number(String(yuan ?? '').trim());
  if (!Number.isFinite(num)) return withSymbol ? '¥0' : '0';
  const rounded = Math.round((num + Number.EPSILON) * 100) / 100;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
  return withSymbol ? `¥${text}` : text;
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return String(iso);
  try {
    const fmt = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    return fmt.format(new Date(ms)).replace(/\//g, '-');
  } catch {
    const d = new Date(ms);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
}

export function formatDateOnly(iso?: string | null): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return String(iso).slice(0, 10);
  try {
    const fmt = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    return fmt.format(new Date(ms)).replace(/\//g, '-');
  } catch {
    const d = new Date(ms);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
}

export function calcRemainingDays(expiresAt?: string | null): number {
  if (!expiresAt) return 0;
  const ms = Date.parse(expiresAt);
  if (!Number.isFinite(ms)) return 0;
  const diff = ms - Date.now();
  return diff > 0 ? Math.ceil(diff / (24 * 3600 * 1000)) : 0;
}

export function normalizeQuotaState(raw: unknown, fallbackPolicy?: StoreQuotaPolicy): StoreQuotaState {
  const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const limitObj = rec.limit && typeof rec.limit === 'object' ? (rec.limit as Record<string, unknown>) : {};
  const usedObj = rec.used && typeof rec.used === 'object' ? (rec.used as Record<string, unknown>) : {};
  const remObj = rec.remaining && typeof rec.remaining === 'object' ? (rec.remaining as Record<string, unknown>) : {};
  const monthlyObj = rec.monthly && typeof rec.monthly === 'object' ? (rec.monthly as Record<string, unknown>) : {};
  const annualObj = rec.annual && typeof rec.annual === 'object' ? (rec.annual as Record<string, unknown>) : {};

  const pickInt = (fallback: number, ...vals: unknown[]): number => {
    for (const v of vals) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.floor(v);
    }
    return fallback;
  };

  const monthlyLimit = pickInt(
    fallbackPolicy?.monthlyLimit ?? 3,
    rec.monthlyLimit,
    limitObj.monthly,
    monthlyObj.limit,
  );
  const annualLimit = pickInt(
    fallbackPolicy?.annualLimit ?? 18,
    rec.annualLimit,
    limitObj.annual,
    annualObj.limit,
  );
  const monthlyUsed = pickInt(0, rec.monthlyUsed, usedObj.monthly, monthlyObj.used);
  const annualUsed = pickInt(0, rec.annualUsed, usedObj.annual, annualObj.used);

  const monthlyRemaining =
    monthlyLimit === 0
      ? null
      : typeof remObj.monthly === 'number'
        ? Math.max(0, remObj.monthly)
        : typeof monthlyObj.remaining === 'number'
          ? Math.max(0, monthlyObj.remaining)
          : typeof rec.monthlyRemaining === 'number'
            ? Math.max(0, rec.monthlyRemaining)
            : Math.max(0, monthlyLimit - monthlyUsed);

  const annualRemaining =
    annualLimit === 0
      ? null
      : typeof remObj.annual === 'number'
        ? Math.max(0, remObj.annual)
        : typeof annualObj.remaining === 'number'
          ? Math.max(0, annualObj.remaining)
          : typeof rec.annualRemaining === 'number'
            ? Math.max(0, rec.annualRemaining)
            : Math.max(0, annualLimit - annualUsed);

  let exceededType: 'monthly' | 'annual' | null = null;
  if (monthlyRemaining !== null && monthlyRemaining <= 0) exceededType = 'monthly';
  else if (annualRemaining !== null && annualRemaining <= 0) exceededType = 'annual';

  const eligible = typeof rec.eligible === 'boolean' ? rec.eligible : exceededType === null;

  return {
    monthlyLimit,
    monthlyUsed,
    monthlyRemaining,
    annualLimit,
    annualUsed,
    annualRemaining,
    eligible,
    exceededType,
    countsThisOrder: typeof rec.countsThisOrder === 'number' ? rec.countsThisOrder : 1,
  };
}

export function formatQuotaBrief(policy: StoreQuotaPolicy): string {
  const m = policy.monthlyLimit;
  const a = policy.annualLimit;
  if (m > 0 && a > 0) return `每月限享 ${m} 单 · 全年上限 ${a} 单`;
  if (m > 0) return `每月限享 ${m} 单 · 全年不限`;
  if (a > 0) return `全年上限 ${a} 单 · 每月不限`;
  return '有效期内本人合理自用不限次数';
}

export function formatQuotaClause(policy: StoreQuotaPolicy): string {
  const m = policy.monthlyLimit;
  const a = policy.annualLimit;
  let limitDesc = '';
  if (m > 0 && a > 0) {
    limitDesc = `每个年度会员每月限享会员权益订单 ${m} 单，全年上限 ${a} 单，超限后仍可正常下单并自动按非会员价结算`;
  } else if (m > 0) {
    limitDesc = `每个年度会员每月限享会员权益订单 ${m} 单（全年不限次数），超限后仍可正常下单并自动按非会员价结算`;
  } else if (a > 0) {
    limitDesc = `每个年度会员全年上限会员权益订单 ${a} 单（每月不限次数），超限后仍可正常下单并自动按非会员价结算`;
  } else {
    limitDesc = '每个年度会员在有效期内不限享权单数';
  }
  return `${limitDesc}；商店会员权益仅限本人合理自用，禁止共享或用于商业代购，违规平台有权收回权益。`;
}

export interface OrderStatusBadge {
  label: string;
  fulfillmentLabel: string;
  tone: 'neutral' | 'success' | 'warn' | 'danger' | 'clay';
  isPaid: boolean;
  isRevoked: boolean;
  canRevealCode: boolean;
}

export function describeOrderStatus(statusRaw?: string | null, fulfillmentRaw?: string | null): OrderStatusBadge {
  const s = String(statusRaw || '').trim().toUpperCase();
  const f = String(fulfillmentRaw || '').trim().toUpperCase();

  if (s === 'REFUNDED') {
    return {
      label: '已退款',
      fulfillmentLabel: '已撤权',
      tone: 'danger',
      isPaid: false,
      isRevoked: true,
      canRevealCode: false,
    };
  }
  if (s === 'CLOSED') {
    return {
      label: '已关闭',
      fulfillmentLabel: '未完成付款',
      tone: 'neutral',
      isPaid: false,
      isRevoked: true,
      canRevealCode: false,
    };
  }
  if (f === 'REVOKED') {
    return {
      label: '已撤权',
      fulfillmentLabel: '权益已收回',
      tone: 'danger',
      isPaid: false,
      isRevoked: true,
      canRevealCode: false,
    };
  }
  if (f === 'AFTER_SALE') {
    return {
      label: '售后处理中',
      fulfillmentLabel: '客服跟进中',
      tone: 'warn',
      isPaid: s === 'PAID' || s === 'PAID_WAIT_RESTOCK',
      isRevoked: false,
      canRevealCode: false,
    };
  }
  if (s === 'PAID_WAIT_RESTOCK' || f === 'WAIT_RESTOCK') {
    return {
      label: '已支付 · 补货排队',
      fulfillmentLabel: '待补发',
      tone: 'warn',
      isPaid: true,
      isRevoked: false,
      canRevealCode: true,
    };
  }
  if (s === 'PAID') {
    if (f === 'COMPLETED') {
      return {
        label: '已支付 · 已交付',
        fulfillmentLabel: '已完成交付',
        tone: 'success',
        isPaid: true,
        isRevoked: false,
        canRevealCode: true,
      };
    }
    if (f === 'IN_PROGRESS') {
      return {
        label: '已支付 · 履约中',
        fulfillmentLabel: '正在处理',
        tone: 'clay',
        isPaid: true,
        isRevoked: false,
        canRevealCode: true,
      };
    }
    return {
      label: '已支付 · 待发货',
      fulfillmentLabel: '待处理交付',
      tone: 'success',
      isPaid: true,
      isRevoked: false,
      canRevealCode: true,
    };
  }
  return {
    label: '待支付',
    fulfillmentLabel: '待确认付款',
    tone: 'neutral',
    isPaid: false,
    isRevoked: false,
    canRevealCode: false,
  };
}

export function describeLineFulfillment(fulfillmentRaw?: string | null): { label: string; tone: OrderStatusBadge['tone'] } {
  const f = String(fulfillmentRaw || '').trim().toUpperCase();
  if (f === 'COMPLETED') return { label: '已交付', tone: 'success' };
  if (f === 'IN_PROGRESS') return { label: '履约中', tone: 'clay' };
  if (f === 'WAIT_RESTOCK') return { label: '补货排队中', tone: 'warn' };
  if (f === 'AFTER_SALE') return { label: '售后处理中', tone: 'warn' };
  if (f === 'REVOKED') return { label: '已撤权', tone: 'danger' };
  if (f === 'PENDING_FULFILLMENT') return { label: '待发货', tone: 'clay' };
  return { label: '待处理', tone: 'neutral' };
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const QQ_RE = /^(?:qq\s*[:：]?\s*)?([1-9]\d{4,11})$/i;
export const QUERY_PIN_RE = /^[A-Za-z0-9]{4,6}$/;

export function isValidEmail(raw: string): boolean {
  const s = raw.trim();
  return s.length > 0 && s.length <= 120 && EMAIL_RE.test(s);
}

export function isValidContact(raw: string): boolean {
  const s = raw.trim();
  if (!s || s.length > 120) return false;
  return EMAIL_RE.test(s) || QQ_RE.test(s);
}

export function isValidPin(raw: string): boolean {
  return QUERY_PIN_RE.test(raw.trim());
}

export interface PasswordStrength {
  valid: boolean;
  score: 0 | 1 | 2 | 3;
  label: string;
  hint: string;
}

export function checkPasswordStrength(pwd: string): PasswordStrength {
  if (!pwd) return { valid: false, score: 0, label: '未输入', hint: '需 8–64 位，包含字母与数字' };
  const hasLetter = /[A-Za-z]/.test(pwd);
  const hasDigit = /\d/.test(pwd);
  const hasSymbol = /[^A-Za-z0-9]/.test(pwd);
  const lenOk = pwd.length >= 8 && pwd.length <= 64;
  if (!lenOk || !hasLetter || !hasDigit) {
    return {
      valid: false,
      score: 1,
      label: '偏弱',
      hint: '密码需 8–64 位，且同时包含英文字母与数字',
    };
  }
  if (pwd.length >= 12 && hasSymbol) {
    return { valid: true, score: 3, label: '强', hint: '密码强度良好' };
  }
  return { valid: true, score: 2, label: '中等', hint: '已满足安全要求，加入符号可更安全' };
}

export function sanitizeRedirectPath(raw: string | null | undefined, fallback = '/me/'): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return fallback;
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return fallback;
  }
  if (/[\r\n\0]/.test(trimmed)) return fallback;
  return trimmed;
}

export function createRequestId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `req_${crypto.randomUUID()}`;
    }
  } catch {
    /* fallback below */
  }
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function copyText(text: string): Promise<boolean> {
  const val = String(text || '');
  if (!val) return false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(val);
      return true;
    }
  } catch {
    /* fallback */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = val;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

let toastTimer: number | null = null;
export function showToast(message: string, durationMs = 2500): void {
  if (typeof document === 'undefined') return;
  let el = document.getElementById('store-global-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'store-global-toast';
    el.className = 'store-toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.add('is-show');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el?.classList.remove('is-show');
  }, durationMs);
}

export function mapCategoryLabel(category: string): string {
  const key = String(category || '').trim().toLowerCase();
  if (key === 'ai' || key === 'ai 订阅') return 'AI 订阅';
  if (key === 'gift' || key === '礼品卡') return '礼品卡';
  if (key === 'cloud' || key === 'api' || key === '云与 api') return '云与 API';
  if (key === 'membership' || key === '会员') return '会员权益';
  return category || '精选服务';
}

export function buildProductArtworkDataUri(skuId: string, category: string, title: string): string {
  const id = `${skuId} ${category}`.toLowerCase();
  let bg1 = '#f4efe6';
  let bg2 = '#ebe2d3';
  let accent = '#c85a32';
  let ink = '#1c1917';
  let monogram = 'AI';
  let subtitle = 'OFFICIAL ASSIST';

  if (id.includes('chatgpt') || id.includes('gpt')) {
    bg1 = '#edf5f0';
    bg2 = '#dcebe2';
    accent = '#1f7a4d';
    monogram = 'GPT';
    subtitle = 'PLUS SUBSCRIPTION';
  } else if (id.includes('claude')) {
    bg1 = '#fdf2ea';
    bg2 = '#f6dfd0';
    accent = '#c85a32';
    monogram = 'CLD';
    subtitle = 'PRO WORKSPACE';
  } else if (id.includes('cursor')) {
    bg1 = '#f1f0ee';
    bg2 = '#e4e0da';
    accent = '#292524';
    monogram = 'CSR';
    subtitle = 'CODING PRO';
  } else if (id.includes('us-apple') || id.includes('美区')) {
    bg1 = '#f6f1ea';
    bg2 = '#eae0d0';
    accent = '#9a4424';
    monogram = 'US';
    subtitle = 'APPLE GIFT CARD';
  } else if (id.includes('hk-apple') || id.includes('港区')) {
    bg1 = '#f5eff0';
    bg2 = '#eadcdf';
    accent = '#a63f38';
    monogram = 'HK';
    subtitle = 'APPLE GIFT CARD';
  } else if (id.includes('cloud') || id.includes('api')) {
    bg1 = '#eff3f5';
    bg2 = '#dde6ea';
    accent = '#2d5c6f';
    monogram = 'API';
    subtitle = 'CLOUD & CREDITS';
  } else if (id.includes('store-pro') || id.includes('会员')) {
    bg1 = '#211c18';
    bg2 = '#332922';
    accent = '#e5b874';
    ink = '#faf5ec';
    monogram = 'VIP';
    subtitle = '365 DAYS PASS';
  } else {
    monogram = (title || 'SKU').slice(0, 3).toUpperCase();
  }

  const safeMono = monogram.replace(/[<>&"]/g, '');
  const safeSub = subtitle.replace(/[<>&"]/g, '');

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0%" stop-color="${bg1}"/><stop offset="100%" stop-color="${bg2}"/>` +
    `</linearGradient></defs>` +
    `<rect width="400" height="300" fill="url(#g)"/>` +
    `<circle cx="336" cy="240" r="78" fill="${accent}" fill-opacity="0.10"/>` +
    `<rect x="28" y="96" width="66" height="66" rx="16" fill="${accent}"/>` +
    `<text x="61" y="137" text-anchor="middle" font-family="ui-monospace,SFMono-Regular,Menlo,sans-serif" font-size="22" font-weight="800" fill="#ffffff">${safeMono}</text>` +
    `<text x="28" y="206" font-family="ui-monospace,SFMono-Regular,Menlo,sans-serif" font-size="13.5" font-weight="700" letter-spacing="1.8" fill="${ink}" fill-opacity="0.62">${safeSub}</text>` +
    `<rect x="28" y="226" width="84" height="5" rx="2.5" fill="${accent}" fill-opacity="0.55"/>` +
    `<rect x="28" y="242" width="144" height="4" rx="2" fill="${ink}" fill-opacity="0.14"/>` +
    `</svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}
