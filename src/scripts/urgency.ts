/**
 * 促销倒计时引擎（全站共用）
 * ------------------------------------------------------------
 * 约定：任何带 `data-countdown="<ISO 时间>"` 的元素，内部包含
 *   [data-cd-live]   真实跳秒区（aria-hidden）
 *   [data-cd="d|h|m|s"] 天 / 时 / 分 / 秒数字位
 *   [data-cd-fallback]  截止后的优雅回退文案
 * 每 1 秒刷新一次；截止后自动隐藏跳秒区并显示回退文案，绝不出现负数。
 */

type Timer = number;

const pad2 = (value: number): string => String(value).padStart(2, '0');

function mountOne(el: HTMLElement): void {
  if (el.dataset.cdBound === '1') return;
  el.dataset.cdBound = '1';

  const iso = el.getAttribute('data-countdown') || '';
  const deadline = Date.parse(iso);
  const live = el.querySelector<HTMLElement>('[data-cd-live]');
  const fallback = el.querySelector<HTMLElement>('[data-cd-fallback]');
  const dayEl = el.querySelector<HTMLElement>('[data-cd="d"]');
  const hourEl = el.querySelector<HTMLElement>('[data-cd="h"]');
  const minuteEl = el.querySelector<HTMLElement>('[data-cd="m"]');
  const secondEl = el.querySelector<HTMLElement>('[data-cd="s"]');

  const hasDeadline = Number.isFinite(deadline);
  let timer: Timer | undefined;

  const expire = (): void => {
    el.classList.add('is-expired');
    if (live) live.hidden = true;
    if (fallback) fallback.hidden = false;
    if (timer) window.clearInterval(timer);
  };

  const render = (): void => {
    const diff = deadline - Date.now();
    if (!hasDeadline || diff <= 0) {
      expire();
      return;
    }

    const totalSeconds = Math.floor(diff / 1000);
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    if (dayEl) dayEl.textContent = pad2(days);
    if (hourEl) hourEl.textContent = pad2(hours);
    if (minuteEl) minuteEl.textContent = pad2(minutes);
    if (secondEl) secondEl.textContent = pad2(seconds);
  };

  render();
  if (!el.classList.contains('is-expired')) {
    timer = window.setInterval(render, 1000);
  }
}

/** 挂载页面内所有倒计时（幂等，可安全重复调用） */
export function mountCountdowns(scope: ParentNode = document): void {
  scope.querySelectorAll<HTMLElement>('[data-countdown]').forEach(mountOne);
}
