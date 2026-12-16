/**
 * 早鸟 24 小时触发式限时倒计时 + 弹出飞落停靠动效（全站共用）
 * ------------------------------------------------------------
 * 规则：
 * 1. 未触发时只显示静态提示，不写入任何时间；
 * 2. 访客首次滚动进入 #pricing（IntersectionObserver）或首次点击
 *    「开通会员 / 早鸟买断」时，写入触发时间戳并开启 24 小时倒计时；
 * 3. 首次滚入定价区触发时，中央弹出暖炭黑×陶土限时浮层（约 3.2s 后或点击按钮），
 *    用 FLIP / getBoundingClientRect() 生成飞行倒计时克隆徽章，平滑沿贝塞尔曲线
 *    飞落停靠至：① 顶部通栏倒计时位；② 顶栏「开通会员」旁倒计时微章；③ 早鸟卡徽标位；
 * 4. 刷新页面后从 localStorage 读取触发时间，直接停靠显示剩余时间、不重复弹窗；
 * 5. 支持定价区「重播限时提示」按钮（[data-promo-replay]）随时验收完整弹出→飞落闭环；
 * 6. 遵循 prefers-reduced-motion：自动跳过飞行轨迹，直接停靠并柔和提示。
 */

declare global {
  interface Window {
    __ecomPromoExpired?: () => boolean;
    __ecomPromoActivate?: () => void;
    __ecomPromoReplay?: () => void;
  }
}

const DEFAULT_HOURS = 24;
const DEFAULT_KEY = 'ecom_space_eb24_start';
const DEFAULT_FALLBACK = '本期早鸟通道已结束';
const POPUP_AUTO_DISMISS_MS = 3200;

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

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (_) {
    return false;
  }
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

export function mountPromo(): void {
  const root = document.documentElement;
  const hours = Number(root.dataset.promoHours) || DEFAULT_HOURS;
  const storageKey = root.dataset.promoKey || DEFAULT_KEY;
  const fallbackText = root.dataset.promoFallback || DEFAULT_FALLBACK;

  const blocks = Array.from(document.querySelectorAll<HTMLElement>('[data-promo]'));
  if (blocks.length === 0) return;

  const windowSeconds = hours * 3600;
  let sessionStart: number | null = null;
  let popupTimer: number | null = null;
  let popupOpen = false;
  let currentFormatted = '23:59:59';
  let tickTimer: number | null = null;

  const currentStart = (): number | null => readStart(storageKey) ?? sessionStart;

  const computeState = () => {
    const start = currentStart();
    const active = start !== null;
    let remaining = -1;
    let deadline: number | null = null;
    if (active) {
      deadline = start + windowSeconds * 1000;
      remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    }
    const expired = active && remaining <= 0;
    const shown =
      expired || remaining < 0
        ? 0
        : remaining >= windowSeconds
          ? windowSeconds - 1
          : remaining;

    const h = Math.floor(shown / 3600);
    const m = Math.floor((shown % 3600) / 60);
    const s = shown % 60;
    currentFormatted = `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
    return { active, expired, h, m, s, deadline };
  };

  function scheduleNextTick(deadline: number | null, expired: boolean): void {
    if (tickTimer !== null) {
      window.clearTimeout(tickTimer);
      tickTimer = null;
    }
    if (deadline === null || expired) return;
    const now = Date.now();
    const remainingMs = deadline - now;
    if (remainingMs <= 0) return;
    const nextSecondBoundary = deadline - (Math.ceil(remainingMs / 1000) - 1) * 1000;
    const delay = Math.max(10, nextSecondBoundary - now + 8);
    tickTimer = window.setTimeout(() => {
      tickTimer = null;
      render();
    }, delay);
  }

  const priceLabels = Array.from(
    document.querySelectorAll<HTMLElement>('[data-expired-label], [data-promo-label-active]'),
    el => ({
      el,
      active: el.getAttribute('data-promo-label-active') ?? el.textContent ?? '',
      expired:
        el.getAttribute('data-expired-label') ??
        el.getAttribute('data-promo-label-active') ??
        el.textContent ??
        '',
    })
  );
  const topStripCta = document.querySelector<HTMLElement>('.top-strip-cta');
  const earlyOnly = document.querySelectorAll<HTMLElement>('[data-early-only]');
  const promoAriaTargets = Array.from(document.querySelectorAll<HTMLElement>('[data-promo-aria-active]'),
    el => ({
      el,
      active: el.getAttribute('data-promo-aria-active') || '',
      expired: el.getAttribute('data-promo-aria-expired') || '',
    }));
  const promoTitleTargets = Array.from(document.querySelectorAll<HTMLElement>('[data-promo-title-active]'),
    el => ({
      el,
      active: el.getAttribute('data-promo-title-active') || '',
      expired: el.getAttribute('data-promo-title-expired') || '',
    }));
  let lastExpired: boolean | undefined;

  const syncPromoAuxAttrs = (expired: boolean): void => {
    const apply = (el: HTMLElement, attr: 'aria-label' | 'title', value: string): void => {
      if (value) el.setAttribute(attr, value);
      else el.removeAttribute(attr);
    };
    for (const target of promoAriaTargets) {
      apply(target.el, 'aria-label', expired ? target.expired : target.active);
    }
    for (const target of promoTitleTargets) {
      apply(target.el, 'title', expired ? target.expired : target.active);
    }
  };

  const render = (): void => {
    const { active, expired, h, m, s, deadline } = computeState();
    root.classList.toggle('promo-active', active && !expired);
    if (lastExpired !== expired) {
      lastExpired = expired;
      for (const { el, active: activeLabel, expired: expiredLabel } of priceLabels) {
        el.textContent = expired ? expiredLabel : activeLabel;
      }
      if (topStripCta) topStripCta.setAttribute('data-open-pro-modal', 'early-bird');
      earlyOnly.forEach(el => { el.hidden = expired; });
      syncPromoAuxAttrs(expired);
      if (expired && popupOpen) dismissPopupAndFly(false);
      window.dispatchEvent(new Event('membership-price-change'));
    }

    // 顶栏「开通会员」旁的紧凑倒计时微章：仅在已激活且未过期时展示
    const headerBadges = document.querySelectorAll<HTMLElement>('[data-promo-only-live]');
    headerBadges.forEach((badge) => {
      badge.hidden = !active || expired;
    });

    blocks.forEach((block) => {
      const before = block.querySelector<HTMLElement>('[data-promo-before]');
      const live = block.querySelector<HTMLElement>('[data-promo-live]');
      const fallback = block.querySelector<HTMLElement>('[data-promo-fallback]');

      if (!active) {
        if (before) {
          const pending = before.hasAttribute('data-promo-pending')
            ? before
            : before.querySelector<HTMLElement>('[data-promo-pending]');
          const pendingText = pending?.getAttribute('data-promo-pending');
          if (pending && pendingText) pending.textContent = pendingText;
          before.hidden = false;
        }
        if (live) live.hidden = true;
        if (fallback) fallback.hidden = true;
        return;
      }

      if (expired) {
        if (before) before.hidden = true;
        if (live) live.hidden = true;
        if (fallback) {
          fallback.hidden = false;
          if (!fallback.textContent?.trim()) fallback.textContent = fallbackText;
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
    scheduleNextTick(deadline, expired);
  };

  const pulseTarget = (el: HTMLElement): void => {
    el.classList.remove('is-dock-pulse');
    // Force reflow to restart animation reliably
    void el.offsetWidth;
    el.classList.add('is-dock-pulse');
    window.setTimeout(() => {
      el.classList.remove('is-dock-pulse');
    }, 920);
  };

  const isVisibleRect = (rect: DOMRect): boolean =>
    rect.width > 4 && rect.height > 4;

  const isInViewport = (rect: DOMRect): boolean =>
    isVisibleRect(rect) &&
    rect.bottom >= 0 &&
    rect.top <= window.innerHeight &&
    rect.right >= 0 &&
    rect.left <= window.innerWidth;

  const collectDockTargets = (): HTMLElement[] => {
    const targets: HTMLElement[] = [];
    const topDock = document.querySelector<HTMLElement>('[data-dock-top]');
    const headerDock = document.querySelector<HTMLElement>('[data-dock-header]');
    const pricingDock = document.querySelector<HTMLElement>('[data-dock-pricing]');

    if (topDock && isVisibleRect(topDock.getBoundingClientRect())) {
      targets.push(topDock);
    }
    if (headerDock && isVisibleRect(headerDock.getBoundingClientRect())) {
      targets.push(headerDock);
    }
    if (pricingDock && isInViewport(pricingDock.getBoundingClientRect())) {
      targets.push(pricingDock);
    }
    return targets;
  };

  const flyBadgeToTarget = (
    sourceRect: DOMRect,
    target: HTMLElement,
    delayMs: number,
    arcSide: number
  ): void => {
    const targetRect = target.getBoundingClientRect();
    if (!isVisibleRect(targetRect)) return;

    const clone = document.createElement('div');
    clone.className = 'promo-fly-badge';
    clone.innerHTML = `<span class="promo-fly-dot" aria-hidden="true"></span><span>${currentFormatted}</span>`;
    document.body.appendChild(clone);

    const cloneRect = clone.getBoundingClientRect();
    const startX = sourceRect.left + sourceRect.width / 2 - cloneRect.width / 2;
    const startY = sourceRect.top + sourceRect.height / 2 - cloneRect.height / 2;

    // If top strip is scrolled slightly above viewport, aim smoothly at the very top edge
    const clampedTargetY = Math.max(8, targetRect.top + targetRect.height / 2 - cloneRect.height / 2);
    const endX = targetRect.left + targetRect.width / 2 - cloneRect.width / 2;
    const endY = clampedTargetY;

    // Quadratic bezier control point for a graceful curved arc
    const midX = (startX + endX) / 2 + arcSide * 72;
    const midY = Math.min(startY, endY) - 48;

    const prevOpacity = target.style.opacity;
    target.style.transition = 'opacity 180ms ease';
    target.style.opacity = '0.28';

    clone.style.transform = `translate3d(${startX}px, ${startY}px, 0) scale(1.14)`;
    clone.style.opacity = '1';

    const duration = 680;
    const startTime = performance.now() + delayMs;

    const tick = (now: number) => {
      if (now < startTime) {
        requestAnimationFrame(tick);
        return;
      }
      const rawT = Math.min(1, (now - startTime) / duration);
      const t = easeOutCubic(rawT);
      const inv = 1 - t;

      const x = inv * inv * startX + 2 * inv * t * midX + t * t * endX;
      const y = inv * inv * startY + 2 * inv * t * midY + t * t * endY;
      const scale = 1.14 - 0.24 * t;
      const opacity = rawT > 0.84 ? Math.max(0, 1 - (rawT - 0.84) / 0.16) : 1;

      clone.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale.toFixed(3)})`;
      clone.style.opacity = opacity.toFixed(3);

      if (rawT < 1) {
        requestAnimationFrame(tick);
      } else {
        clone.remove();
        target.style.opacity = prevOpacity || '';
        pulseTarget(target);
      }
    };

    requestAnimationFrame(tick);
  };

  const dismissPopupAndFly = (openBuyModalAfter = false): void => {
    const popup = document.getElementById('promo-fly-popup');
    const sourceEl = document.getElementById('promo-pop-clock-source');
    if (!popup || !popupOpen) return;

    popupOpen = false;
    if (popupTimer !== null) {
      window.clearTimeout(popupTimer);
      popupTimer = null;
    }

    const sourceRect = sourceEl ? sourceEl.getBoundingClientRect() : null;
    const reduced = prefersReducedMotion();
    const targets = collectDockTargets();

    popup.classList.remove('is-visible');
    popup.classList.add('is-leaving');

    if (!reduced && sourceRect && isVisibleRect(sourceRect) && targets.length > 0) {
      targets.forEach((target, idx) => {
        const arcSide = idx % 2 === 0 ? -1 : 1;
        flyBadgeToTarget(sourceRect, target, idx * 65, arcSide);
      });
    } else {
      targets.forEach((target) => pulseTarget(target));
    }

    window.setTimeout(() => {
      popup.hidden = true;
      popup.setAttribute('aria-hidden', 'true');
      popup.classList.remove('is-leaving');

      if (openBuyModalAfter) {
        const trigger = document.querySelector<HTMLElement>(
          '#pricing [data-open-pro-modal="early-bird"]'
        );
        if (trigger) {
          trigger.click();
        }
      }
    }, reduced ? 40 : 210);
  };

  const showPromoPopup = (): void => {
    const popup = document.getElementById('promo-fly-popup');
    const bar = document.getElementById('promo-popup-progress-bar');
    if (!popup) return;

    // 避免与主购卡弹窗同时叠加打架
    const proModal = document.getElementById('pro-unlock-modal');
    if (proModal && !proModal.hidden) return;

    const { expired } = computeState();
    if (expired) return;

    if (popupTimer !== null) {
      window.clearTimeout(popupTimer);
      popupTimer = null;
    }

    popupOpen = true;
    popup.hidden = false;
    popup.setAttribute('aria-hidden', 'false');
    popup.classList.remove('is-leaving');

    // Reset progress bar animation cleanly
    if (bar) {
      bar.style.transition = 'none';
      bar.style.transform = 'scaleX(1)';
      void bar.offsetWidth;
    }

    requestAnimationFrame(() => {
      popup.classList.add('is-visible');
      if (bar && !prefersReducedMotion()) {
        bar.style.transition = `transform ${POPUP_AUTO_DISMISS_MS}ms linear`;
        bar.style.transform = 'scaleX(0)';
      }
    });

    popupTimer = window.setTimeout(() => {
      dismissPopupAndFly(false);
    }, POPUP_AUTO_DISMISS_MS);
  };

  const activate = (options?: { showPopup?: boolean }): boolean => {
    const alreadyActive = currentStart() !== null;
    if (!alreadyActive) {
      try {
        window.localStorage.setItem(storageKey, String(Date.now()));
      } catch (_) {
        sessionStart = Date.now();
      }
      render();
      if (options?.showPopup) {
        showPromoPopup();
      } else {
        const headerDock = document.querySelector<HTMLElement>('[data-dock-header]');
        if (headerDock) pulseTarget(headerDock);
      }
      return true;
    }
    return false;
  };

  const replay = (): void => {
    const activatedNow = activate({ showPopup: false });
    if (!activatedNow) {
      render();
    }
    showPromoPopup();
  };

  // Popup event listeners
  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    if (target.closest('[data-promo-popup-accept]')) {
      event.preventDefault();
      dismissPopupAndFly(false);
      return;
    }

    if (target.closest('[data-promo-popup-buy]')) {
      event.preventDefault();
      dismissPopupAndFly(true);
      return;
    }

    if (target.closest('[data-promo-replay]')) {
      event.preventDefault();
      replay();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && popupOpen) {
      dismissPopupAndFly(false);
    }
  });

  // 首次滚动进入定价区即触发（仅首次弹出 → 飞落停靠）
  const pricing = document.getElementById('pricing');
  if (pricing) {
    if ('IntersectionObserver' in window) {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            activate({ showPopup: true });
            observer.disconnect();
          }
        },
        { threshold: 0.18 }
      );
      observer.observe(pricing);
    }
  }

  // 首次点击开通会员 / 早鸟买断也触发（捕获阶段，静默激活并停靠，避免与 ProModal 冲突）
  document.addEventListener(
    'click',
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const trigger = target.closest('[data-open-pro-modal]');
      if (trigger && trigger.getAttribute('data-open-pro-modal') !== 'service') {
        activate({ showPopup: false });
      }
    },
    true
  );

  window.__ecomPromoExpired = () => computeState().expired;
  window.addEventListener('storage', render);
  window.addEventListener('pageshow', render);
  document.addEventListener('visibilitychange', render);
  window.__ecomPromoActivate = () => activate({ showPopup: false });
  window.__ecomPromoReplay = replay;

  render();
  // Fallback for same-tab localStorage writes (which emit no storage event).
  window.setInterval(render, 100);
}
