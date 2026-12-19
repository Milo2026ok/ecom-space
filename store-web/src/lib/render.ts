import {
  buildProductArtworkDataUri,
  escapeHtml,
  formatCents,
  mapCategoryLabel,
} from './format';
import type { StoreProduct, StoreSpuGroup } from './types';

export function pickDisplaySku(group: StoreSpuGroup): StoreProduct {
  return (
    group.skus.find((s) => s.skuId === group.defaultSkuId) ||
    group.skus.find((s) => s.isDefaultSpec) ||
    group.skus[0]
  );
}

export function renderSpuCardHtml(
  group: StoreSpuGroup,
  options: { isMember?: boolean; compact?: boolean } = {},
): string {
  const def = pickDisplaySku(group);
  const href = `/product/?id=${encodeURIComponent(group.spuId)}&sku=${encodeURIComponent(def.skuId)}`;
  const imgSrc = group.imageUrl || def.imageUrl || buildProductArtworkDataUri(def.skuId, group.category, group.title);
  const allMemberOnly = group.skus.every((s) => s.purchaseMode === 'member_only');
  const anyAvailable = group.skus.some((s) => s.stockStatus !== 'out_of_stock' && s.stockRemaining > 0);
  const lowStock = anyAvailable && def.stockStatus === 'low_stock' && def.stockRemaining > 0 && def.stockRemaining <= 5;

  const memberCents = group.minMemberPriceCents || def.memberPriceCents || def.priceCents;
  const regularCents = group.minPriceCents || def.priceCents;
  const hasMemberDiscount = memberCents > 0 && memberCents < regularCents;

  const cornerLeft = allMemberOnly
    ? `<span class="tag tag-vip">会员专享</span>`
    : `<span class="tag tag-guest">游客可购</span>`;
  const rightBadgeText = group.hasMultipleSpecs
    ? `${group.specCount} 规格`
    : allMemberOnly && group.badge === '会员专享'
      ? group.promoTag || ''
      : group.badge || '';
  const cornerRight = rightBadgeText
    ? `<span class="tag tag-clay">${escapeHtml(rightBadgeText)}</span>`
    : '';

  const stockLabel = !anyAvailable
    ? `<span class="p-stock-txt is-out">已售罄</span>`
    : lowStock
      ? `<span class="p-stock-txt is-low">仅剩 ${def.stockRemaining} 件</span>`
      : `<span class="p-stock-txt">${escapeHtml(mapCategoryLabel(group.category))}</span>`;

  const actionBtn = !anyAvailable
    ? `<button type="button" class="p-quick-add" disabled aria-label="已售罄">缺货</button>`
    : allMemberOnly && !options.isMember
      ? `<a href="${href}" class="p-quick-add" aria-label="查看会员专享详情">专享</a>`
      : group.hasMultipleSpecs
        ? `<a href="${href}" class="p-quick-add" aria-label="选规格">选规格</a>`
        : `<button type="button" class="p-quick-add" data-quick-add="${escapeHtml(def.skuId)}" aria-label="加入购物车">+ 加购</button>`;

  return `
    <article class="p-card" data-spu-id="${escapeHtml(group.spuId)}">
      <a class="p-card-link" href="${href}">
        <div class="p-card-media">
          <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(group.title)}" loading="lazy" decoding="async" />
          <div class="p-card-corner">${cornerLeft}${cornerRight}</div>
        </div>
        <div class="p-card-body">
          <h3 class="p-card-title">${escapeHtml(group.title)}</h3>
          <div class="p-card-meta">
            <span class="p-card-delivery">${escapeHtml(def.deliveryLabel || '正规通道交付')}</span>
          </div>
          <div class="p-card-price-row">
            <span class="p-price-main">
              ${hasMemberDiscount ? '<span class="p-price-label">会员</span>' : ''}
              <span class="p-price-num">${formatCents(hasMemberDiscount ? memberCents : regularCents)}</span>
            </span>
            ${hasMemberDiscount ? `<span class="p-price-sub">非会员价 ${formatCents(regularCents)}</span>` : ''}
          </div>
        </div>
      </a>
      <div class="p-card-foot">
        ${stockLabel}
        ${actionBtn}
      </div>
    </article>
  `;
}

export function renderProductSkeletonGrid(count = 4): string {
  return Array.from({ length: count })
    .map(
      () => `
      <div class="p-card" aria-hidden="true">
        <div class="skeleton" style="aspect-ratio:4/3;border-radius:0;"></div>
        <div style="padding:10px;display:grid;gap:8px;">
          <div class="skeleton" style="height:16px;width:85%;"></div>
          <div class="skeleton" style="height:12px;width:60%;"></div>
          <div class="skeleton" style="height:22px;width:55%;"></div>
        </div>
      </div>`,
    )
    .join('');
}
