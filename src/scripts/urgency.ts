/**
 * 早鸟 24 小时触发式限时倒计时（全站共用）
 * ------------------------------------------------------------
 * 规则：
 * 1. 未触发时只显示静态提示，不写入任何时间；
 * 2. 访客首次滚动进入 #pricing（IntersectionObserver）或首次点击
 *    「开通会员 / 早鸟买断」时，写入触发时间戳并开启 24 小时倒计时；
 * 3. 刷新页面后从 localStorage 读取触发时间，按剩余时间继续倒数；
 * 4. 倒计时结束显示回退文案，绝不出现负数或 00:00:00 假倒计时。
 *
 * 标记约定：
 *   [data-promo]            倒计时区块
 *   [data-promo-before]     未触发时的静态提示
 *   [data-promo-live]       已触发后的实时跳秒区
 *   [data-promo-unit="h|m|s"] 时 / 分 / 秒数字位
 *   [data-promo-fallback]   结束后的回退文案
 */

declare global {
  interface Window {
    __ecomPromoActivate?: () => void;
  }
}

const DEFAULT_HOURS = 24;
const DEFAULT_KEY = 'ecom_space_eb24_start';
const DEFAULT_FALLBACK = '本期早鸟通道已结束';

const pad2 = (value: number): string => String(value).padStart(2, '0');

function readStart(storageKey: string): number | null {
  try {
    const raw = window.localStorage.getItem(storageKey);
    const value = raw ? Number(raw) : NaN;
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch (_) {
    return null;
  }
}

export function mountPromo(): void {
  const root = document.documentElement;
  const hours = Number(root.dataset.promoHours) || DEFAULT_HOURS;
  const storageKey = root.dataset.promoKey || DEFAULT_KEY;
  const fallbackText = root.dataset.promoFallback || DEFAULT_FALLBACK;

  const blocks = Array.from(document.querySelectorAll<HTMLElement>('[data-promo]'));
  if (blocks.length === 0) return;

  const windowSeconds = hours * 3600;

  // 无法写入 localStorage 时的会话兜底
  let sessionStart: number | null = null;

  const currentStart = (): number | null => readStart(storageKey) ?? sessionStart;

  const render = (): void => {
    const start = currentStart();
    const active = start !== null;
    root.classList.toggle('promo-active', active);

    let remaining = -1;
    if (active) {
      const deadline = start + windowSeconds * 1000;
      remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    }
    const expired = active && remaining <= 0;
    // 刚触发时展示 23:59:59（而不是 24:00:00），之后正常逐秒递减
    const shown =
      expired || remaining < 0
        ? 0
        : remaining >= windowSeconds
          ? windowSeconds - 1
          : remaining;

    const h = Math.floor(shown / 3600);
    const m = Math.floor((shown % 3600) / 60);
    const s = shown % 60;

    blocks.forEach((block) => {
      const before = block.querySelector<HTMLElement>('[data-promo-before]');
      const live = block.querySelector<HTMLElement>('[data-promo-live]');
      const fallback = block.querySelector<HTMLElement>('[data-promo-fallback]');

      if (!active) {
        if (before) before.hidden = false;
        if (live) live.hidden = true;
        if (fallback) fallback.hidden = true;
        return;
      }

      if (expired) {
        if (before) before.hidden = true;
        if (live) live.hidden = true;
        if (fallback) {
          fallback.hidden = false;
          fallback.textContent = fallbackText;
        }
        return;
      }

      if (before) before.hidden = true;
      if (live) live.hidden = false;
      if (fallback) fallback.hidden = true;
      const hourEl = block.querySelector<HTMLElement>('[data-promo-unit="h"]');
      const minuteEl = block.querySelector<HTMLElement>('[data-promo-unit="m"]');
      const secondEl = block.querySelector<HTMLElement>('[data-promo-unit="s"]');
      if (hourEl) hourEl.textContent = pad2(h);
      if (minuteEl) minuteEl.textContent = pad2(m);
      if (secondEl) secondEl.textContent = pad2(s);
    });
  };

  const activate = (): void => {
    if (currentStart() !== null) return;
    try {
      window.localStorage.setItem(storageKey, String(Date.now()));
    } catch (_) {
      // 隐私模式下无法写入时，本次会话仍通过内存时间继续倒计时
      sessionStart = Date.now();
    }
    render();
  };

  // 首次滚动进入定价区即触发
  const pricing = document.getElementById('pricing');
  if (pricing) {
    if ('IntersectionObserver' in window) {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            activate();
            observer.disconnect();
          }
        },
        { threshold: 0.18 }
      );
      observer.observe(pricing);
    }
  }

  // 首次点击开通会员 / 早鸟买断也触发（捕获阶段，先于弹窗打开）
  document.addEventListener(
    'click',
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const trigger = target.closest('[data-open-pro-modal]');
      if (trigger && trigger.getAttribute('data-open-pro-modal') !== 'service') {
        activate();
      }
    },
    true
  );

  // 供 ProModal 等组件在打开购买弹窗时复用同一个触发时间
  window.__ecomPromoActivate = activate;

  render();
  window.setInterval(render, 1000);
}
