/**
 * 电商策库 · 私有上游监控定价引擎（纯 Node.js 18+，零第三方依赖）
 * ---------------------------------------------------------------------------
 * 红线规则：
 *   1. 目标毛利率默认 22%，强制锁定在 [15%, 30%]；
 *   2. 手动价 / 折后价 / 参考价导致毛利率 < 15% 时，必须触发红警并给出
 *      保底最低售价：Math.ceil(cost / (1 - 0.15))；
 *   3. 导出给前台的同步 JSON 只允许白名单字段，绝不包含进货成本、利润率、
 *      库存数量、上游来源等敏感信息（见 buildSyncPayload / assertNoSensitiveFields）。
 */

export const MIN_MARGIN_PCT = 15;
export const MAX_MARGIN_PCT = 30;
export const DEFAULT_TARGET_MARGIN_PCT = 22;
export const DEFAULT_RESTOCK_THRESHOLD = 5;
export const DEFAULT_REFERENCE_OFFSET_PCT = 6;
export const MIN_REFERENCE_MARGIN_PCT = 25;

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

/** 数值清洗：只接受有限数字或可解析数字字符串，否则返回 null */
export function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim().replace(/[¥￥$,，\s]|元|RMB/gi, '');
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * 锁定目标毛利率在 15% ~ 30%（默认 22%）。
 * 返回 { pct, requested, clamped, valid }。
 */
export function normalizeTargetMarginPct(requested, fallback = DEFAULT_TARGET_MARGIN_PCT) {
  const fallbackSafe = clamp(
    toNumber(fallback) ?? DEFAULT_TARGET_MARGIN_PCT,
    MIN_MARGIN_PCT,
    MAX_MARGIN_PCT
  );
  if (requested === undefined || requested === null || requested === '') {
    return { pct: fallbackSafe, requested: fallbackSafe, clamped: false, valid: true };
  }
  const n = toNumber(requested);
  if (n === null) {
    return { pct: fallbackSafe, requested: null, clamped: true, valid: false };
  }
  const pct = clamp(n, MIN_MARGIN_PCT, MAX_MARGIN_PCT);
  return {
    pct,
    requested: n,
    clamped: pct !== n,
    valid: n >= MIN_MARGIN_PCT && n <= MAX_MARGIN_PCT,
  };
}

/** 保底最低售价公式：Math.ceil(cost / (1 - 0.15)) */
export function getMinViablePrice(cost) {
  const c = toNumber(cost);
  if (c === null || c <= 0) return 0;
  return Math.ceil(c / (1 - MIN_MARGIN_PCT / 100));
}

/** 按目标毛利率计算建议售价（向上取整到元，确保实际毛利率 >= 目标） */
export function priceForMargin(cost, marginPct) {
  const c = toNumber(cost);
  if (c === null || c <= 0) return 0;
  const { pct } = normalizeTargetMarginPct(marginPct);
  return Math.ceil(c / (1 - pct / 100));
}

/** 实际毛利率（%）；成本为 0 且售价 > 0 时视为 100% */
export function calcMarginPct(price, cost) {
  const p = toNumber(price);
  const c = toNumber(cost);
  if (p === null || c === null) return null;
  if (p <= 0) return c > 0 ? -Infinity : 0;
  if (c <= 0) return 100;
  return ((p - c) / p) * 100;
}

/** 单单毛利额（默认数量 1） */
export function calcProfit(price, cost, quantity = 1) {
  const p = toNumber(price);
  const c = toNumber(cost);
  const q = Math.max(1, Math.floor(toNumber(quantity) ?? 1));
  if (p === null || c === null) {
    return { unitProfit: null, totalProfit: null, marginPct: null, belowFloor: false };
  }
  const unitProfit = round2(p - c);
  const marginPct = calcMarginPct(p, c);
  return {
    unitProfit,
    totalProfit: round2(unitProfit * q),
    marginPct,
    belowFloor: marginPct !== null && marginPct < MIN_MARGIN_PCT - 1e-9,
  };
}

/** 非会员参考价毛利率：目标 + 6%，并锁定在 [25%, 30%] */
export function resolveReferenceMarginPct(targetMarginPct) {
  const { pct } = normalizeTargetMarginPct(targetMarginPct);
  return clamp(pct + DEFAULT_REFERENCE_OFFSET_PCT, MIN_REFERENCE_MARGIN_PCT, MAX_MARGIN_PCT);
}

export function normalizeSettings(settings = {}) {
  const target = normalizeTargetMarginPct(settings.targetMarginPct);
  const thresholdRaw = toNumber(settings.restockThreshold);
  const restockThreshold =
    thresholdRaw === null ? DEFAULT_RESTOCK_THRESHOLD : Math.max(0, Math.floor(thresholdRaw));
  return {
    targetMarginPct: target.pct,
    requestedTargetMarginPct: target.requested,
    targetClamped: target.clamped,
    referenceMarginPct: resolveReferenceMarginPct(target.pct),
    restockThreshold,
    minMarginPct: MIN_MARGIN_PCT,
    maxMarginPct: MAX_MARGIN_PCT,
    defaultTargetMarginPct: DEFAULT_TARGET_MARGIN_PCT,
  };
}

function normalizeStock(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = toNumber(value);
  if (n === null) return null;
  return Math.max(0, Math.floor(n));
}

/**
 * 计算单个商品的定价与库存状态。
 * @param {object} product 商品输入（cost 必填；manualPrice/discountPrice 可选）
 * @param {object} globalSettings 全局设置（normalizeSettings 的结果）
 */
export function evaluateProduct(product, globalSettings) {
  const settings = globalSettings && globalSettings.minMarginPct !== undefined
    ? globalSettings
    : normalizeSettings(globalSettings);

  const skuId = String(product.skuId ?? product.id ?? '').trim();
  const name = String(product.name ?? '').trim() || skuId || '未命名商品';
  const cost = Math.max(0, toNumber(product.cost) ?? 0);

  const marginInfo = normalizeTargetMarginPct(product.targetMarginPct, settings.targetMarginPct);
  const targetMarginPct = marginInfo.pct;
  const referenceMarginPct =
    product.referenceMarginPct !== undefined
      ? clamp(
          toNumber(product.referenceMarginPct) ?? settings.referenceMarginPct,
          MIN_REFERENCE_MARGIN_PCT,
          MAX_MARGIN_PCT
        )
      : resolveReferenceMarginPct(targetMarginPct);

  const minViablePrice = getMinViablePrice(cost);
  const autoMemberPrice = priceForMargin(cost, targetMarginPct);
  const autoReferencePrice = priceForMargin(cost, referenceMarginPct);

  const manualPriceRaw = toNumber(product.manualPrice);
  const manualPrice = manualPriceRaw !== null && manualPriceRaw > 0 ? round2(manualPriceRaw) : null;
  const memberPrice = manualPrice !== null ? manualPrice : autoMemberPrice;
  const memberPriceSource = manualPrice !== null ? 'manual' : 'target';

  const discountRaw = toNumber(product.discountPrice);
  const discountPrice = discountRaw !== null && discountRaw > 0 ? round2(discountRaw) : null;

  const manualRefRaw = toNumber(product.manualReferencePrice);
  const manualReferencePrice =
    manualRefRaw !== null && manualRefRaw > 0 ? round2(manualRefRaw) : null;
  const referencePrice = manualReferencePrice !== null ? manualReferencePrice : autoReferencePrice;
  const referencePriceSource = manualReferencePrice !== null ? 'manual' : 'target';

  const memberProfit = calcProfit(memberPrice, cost);
  const referenceProfit = calcProfit(referencePrice, cost);
  const discountProfit = discountPrice !== null ? calcProfit(discountPrice, cost) : null;

  const memberBelowFloor =
    cost > 0 && memberProfit.marginPct !== null && memberProfit.marginPct < MIN_MARGIN_PCT - 1e-9;
  const discountBelowFloor =
    cost > 0 &&
    discountProfit !== null &&
    discountProfit.marginPct !== null &&
    discountProfit.marginPct < MIN_MARGIN_PCT - 1e-9;
  const referenceBelowFloor =
    cost > 0 &&
    referenceProfit.marginPct !== null &&
    referenceProfit.marginPct < MIN_MARGIN_PCT - 1e-9;

  const perProductThreshold = toNumber(product.restockThreshold);
  const restockThreshold =
    perProductThreshold === null
      ? settings.restockThreshold
      : Math.max(0, Math.floor(perProductThreshold));

  const upstreamStock = normalizeStock(product.upstreamStock);
  const localStock = normalizeStock(product.localStock);
  const effectiveStock = localStock !== null ? localStock : upstreamStock;
  const needRestock =
    (upstreamStock !== null && upstreamStock <= restockThreshold) ||
    (localStock !== null && localStock <= restockThreshold) ||
    (upstreamStock === null && localStock === null);
  const outOfStock = effectiveStock !== null && effectiveStock <= 0;
  const inStock = effectiveStock !== null ? effectiveStock > 0 : false;

  let stockStatus;
  if (effectiveStock === null) stockStatus = 'UNKNOWN';
  else if (outOfStock) stockStatus = 'OUT_OF_STOCK';
  else if (needRestock) stockStatus = 'NEED_RESTOCK';
  else stockStatus = 'OK';

  const alerts = [];
  if (memberBelowFloor) {
    alerts.push({
      code: 'MEMBER_BELOW_FLOOR',
      level: 'error',
      field: 'memberPrice',
      message: `会员价 ¥${formatMoney(memberPrice)} 毛利率 ${formatMargin(memberProfit.marginPct)} 低于 ${MIN_MARGIN_PCT}% 红线，保底最低售价 ¥${minViablePrice}`,
    });
  }
  if (discountBelowFloor) {
    alerts.push({
      code: 'DISCOUNT_BELOW_FLOOR',
      level: 'error',
      field: 'discountPrice',
      message: `折后价 ¥${formatMoney(discountPrice)} 毛利率 ${formatMargin(discountProfit.marginPct)} 低于 ${MIN_MARGIN_PCT}% 红线，保底最低售价 ¥${minViablePrice}`,
    });
  }
  if (referenceBelowFloor) {
    alerts.push({
      code: 'REFERENCE_BELOW_FLOOR',
      level: 'error',
      field: 'referencePrice',
      message: `非会员参考价 ¥${formatMoney(referencePrice)} 毛利率 ${formatMargin(referenceProfit.marginPct)} 低于 ${MIN_MARGIN_PCT}% 红线，保底最低售价 ¥${minViablePrice}`,
    });
  }
  if (outOfStock || needRestock) {
    alerts.push({
      code: outOfStock ? 'OUT_OF_STOCK' : 'NEED_RESTOCK',
      level: 'warn',
      field: 'stock',
      message: outOfStock
        ? `可用库存为 0，请立即补货（库存阈值 ${restockThreshold}）`
        : `库存偏低（阈值 ${restockThreshold}），已标记 NEED_RESTOCK`,
    });
  }
  if (referenceProfit.marginPct !== null && referenceProfit.marginPct > MAX_MARGIN_PCT + 1e-9) {
    alerts.push({
      code: 'ABOVE_TARGET_BAND',
      level: 'info',
      field: 'referencePrice',
      message: `非会员参考价毛利率 ${formatMargin(referenceProfit.marginPct)} 高于 ${MAX_MARGIN_PCT}% 建议区间`,
    });
  }
  if (marginInfo.clamped) {
    alerts.push({
      code: 'TARGET_MARGIN_CLAMPED',
      level: 'info',
      field: 'targetMarginPct',
      message: `目标毛利率 ${marginInfo.requested ?? '无效'} 已被锁定到 ${targetMarginPct}%（允许区间 ${MIN_MARGIN_PCT}% ~ ${MAX_MARGIN_PCT}%）`,
    });
  }

  const belowFloor = memberBelowFloor || discountBelowFloor || referenceBelowFloor;
  const stockShortfall = Math.max(
    0,
    ...[upstreamStock, localStock]
      .filter((v) => v !== null)
      .map((v) => restockThreshold + 1 - v),
    upstreamStock === null && localStock === null ? restockThreshold + 1 : 0
  );
  const suggestedRestockQty = needRestock ? Math.max(stockShortfall, 1) : 0;

  return {
    skuId,
    name,
    category: String(product.category ?? '').trim(),
    spec: String(product.spec ?? '').trim(),
    delivery: String(product.delivery ?? '').trim(),
    instructions: String(product.instructions ?? product.note ?? '').trim(),
    badges: Array.isArray(product.badges) ? product.badges.map(String) : [],
    active: product.active === false ? false : true,
    quantity: 1,
    cost: round2(cost),

    targetMarginPct,
    requestedTargetMarginPct: marginInfo.requested,
    targetMarginClamped: marginInfo.clamped,
    referenceMarginPct,

    minViablePrice,
    autoMemberPrice,
    memberPrice,
    memberPriceSource,
    manualPrice,
    discountPrice,
    referencePrice,
    referencePriceSource,
    manualReferencePrice,

    memberProfit: memberProfit.unitProfit,
    memberProfitTotal: memberProfit.totalProfit,
    memberMarginPct: memberProfit.marginPct === null ? null : round2(memberProfit.marginPct),
    referenceProfit: referenceProfit.unitProfit,
    referenceMarginPctActual: referenceProfit.marginPct === null ? null : round2(referenceProfit.marginPct),
    discountProfit: discountProfit ? discountProfit.unitProfit : null,
    discountMarginPct: discountProfit && discountProfit.marginPct !== null ? round2(discountProfit.marginPct) : null,

    belowFloor,
    memberBelowFloor,
    discountBelowFloor,
    referenceBelowFloor,
    status: belowFloor ? 'ALERT_BELOW_FLOOR' : 'OK',

    upstreamStock,
    localStock,
    effectiveStock,
    restockThreshold,
    inStock,
    outOfStock,
    needRestock,
    stockStatus,
    stockShortfall,
    suggestedRestockQty,
    estimatedRestockCost: round2(suggestedRestockQty * cost),
    alerts,
  };
}

export function evaluateProducts(products = [], settings = {}) {
  const normalizedSettings = normalizeSettings(settings);
  const items = (Array.isArray(products) ? products : [])
    .filter((p) => p && typeof p === 'object')
    .map((p) => evaluateProduct(p, normalizedSettings));

  const summary = {
    total: items.length,
    belowFloor: items.filter((i) => i.belowFloor).length,
    needRestock: items.filter((i) => i.needRestock).length,
    outOfStock: items.filter((i) => i.outOfStock).length,
    totalEstimatedRestockCost: round2(
      items.reduce((sum, i) => sum + (i.needRestock ? i.estimatedRestockCost : 0), 0)
    ),
  };

  return { settings: normalizedSettings, items, summary };
}

export function formatMoney(value) {
  const n = toNumber(value);
  if (n === null) return '0.00';
  return round2(n).toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
}

export function formatCurrency(value) {
  const n = toNumber(value);
  if (n === null) return '¥0';
  return `¥${round2(n).toFixed(2).replace(/\.00$/, '')}`;
}

export function formatMargin(pct) {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return '--';
  return `${round2(pct).toFixed(1)}%`;
}

/* -------------------------------------------------------------------------- */
/*                             脱敏导出与安全守卫                              */
/* -------------------------------------------------------------------------- */

export const SENSITIVE_KEY_PATTERN =
  /cost|margin|profit|supplier|purchase|restock|upstream|markup|wholesale|secret|token|password/i;

/**
 * 递归扫描对象键名，发现任何成本 / 利润 / 上游 / 密钥类字段立即抛错。
 * 用于脱敏导出的最后一道保险。
 */
export function assertNoSensitiveFields(value, path = '$') {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoSensitiveFields(item, `${path}[${index}]`));
    return true;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        throw new Error(`脱敏校验失败：字段 ${path}.${key} 命中敏感字段黑名单，禁止导出`);
      }
      assertNoSensitiveFields(child, `${path}.${key}`);
    }
  }
  return true;
}

function sanitizeText(value, maxLength = 200) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function buildSafeProduct(item) {
  // 白名单逐字段构造：绝不复用原始对象展开，防止未来新增敏感字段泄漏
  const safe = {
    skuId: sanitizeText(item.skuId, 64),
    name: sanitizeText(item.name, 120),
    memberPrice: round2(item.memberPrice),
    referencePrice: round2(item.referencePrice),
    memberPriceLabel: formatCurrency(item.memberPrice),
    referencePriceLabel: `参考价 ${formatCurrency(item.referencePrice)}`,
    inStock: Boolean(item.inStock),
    availability: !item.inStock ? 'OUT_OF_STOCK' : item.needRestock ? 'LOW_STOCK' : 'IN_STOCK',
    active: item.active !== false,
  };
  if (item.category) safe.category = sanitizeText(item.category, 60);
  if (item.spec) safe.spec = sanitizeText(item.spec, 160);
  if (item.delivery) safe.delivery = sanitizeText(item.delivery, 80);
  if (item.instructions) safe.instructions = sanitizeText(item.instructions, 300);
  if (Array.isArray(item.badges) && item.badges.length > 0) {
    safe.badges = item.badges.map((b) => sanitizeText(b, 40)).filter(Boolean).slice(0, 6);
  }
  return safe;
}

/**
 * 生成「脱敏前台同步 JSON」。
 * 只包含安全零售价（会员价 / 非会员参考价）、会员价标签与是否有货状态，
 * 绝不含 cost / margin / profit / 库存数量 / 上游来源字段。
 */
export function buildSyncPayload(products = [], settings = {}, meta = {}) {
  const evaluated = evaluateProducts(products, settings);
  const payload = {
    schemaVersion: 1,
    source: 'supplier-monitor',
    generatedAt: meta.generatedAt || new Date().toISOString(),
    currency: 'CNY',
    products: evaluated.items
      .filter((item) => item.active !== false)
      .map(buildSafeProduct),
  };
  if (meta.storeName) payload.storeName = sanitizeText(meta.storeName, 120);
  assertNoSensitiveFields(payload);
  return payload;
}

/** 生成推送给 Worker 的商品目录（同样严格脱敏，只保留白名单字段） */
export function buildWorkerCatalogItems(products = [], settings = {}) {
  const evaluated = evaluateProducts(products, settings);
  const items = evaluated.items
    .filter((item) => item.active !== false && item.skuId)
    .map((item) => {
      const safe = {
        skuId: sanitizeText(item.skuId, 64),
        name: sanitizeText(item.name, 120),
        memberPrice: round2(item.memberPrice),
        referencePrice: round2(item.referencePrice),
        active: item.active !== false,
      };
      if (item.category) safe.category = sanitizeText(item.category, 60);
      if (item.spec) safe.spec = sanitizeText(item.spec, 160);
      if (item.delivery) safe.delivery = sanitizeText(item.delivery, 80);
      if (item.instructions) safe.instructions = sanitizeText(item.instructions, 300);
      if (item.badges.length > 0) safe.badges = item.badges.map((b) => sanitizeText(b, 40)).filter(Boolean);
      return safe;
    });
  assertNoSensitiveFields(items);
  return items;
}

/* -------------------------------------------------------------------------- */
/*                               补货采购清单                                 */
/* -------------------------------------------------------------------------- */

const STOCK_STATUS_LABEL = {
  OK: '库存正常',
  NEED_RESTOCK: '需补货 NEED_RESTOCK',
  OUT_OF_STOCK: '缺货 OUT_OF_STOCK',
  UNKNOWN: '库存未知',
};

function csvCell(value) {
  const text = String(value ?? '');
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** 生成待补货清单（Markdown 或 CSV） */
export function buildRestockList(products = [], settings = {}, format = 'markdown') {
  const evaluated = evaluateProducts(products, settings);
  const list = evaluated.items.filter((item) => item.needRestock);
  const generatedAt = new Date().toISOString();
  const normalizedFormat = String(format).toLowerCase();

  if (normalizedFormat === 'csv') {
    const header = [
      'SKU',
      '商品名称',
      '进货价',
      '上游库存',
      '本地卡密库存',
      '可用库存',
      '补货阈值',
      '状态',
      '建议补货量',
      '预计补货成本',
    ];
    const rows = list.map((item) => [
      item.skuId,
      item.name,
      round2(item.cost),
      item.upstreamStock === null ? '' : item.upstreamStock,
      item.localStock === null ? '' : item.localStock,
      item.effectiveStock === null ? '' : item.effectiveStock,
      item.restockThreshold,
      item.stockStatus,
      item.suggestedRestockQty,
      round2(item.estimatedRestockCost),
    ]);
    return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  const lines = [];
  lines.push('# 待补货采购单（NEED_RESTOCK）');
  lines.push('');
  lines.push(`- 生成时间：${generatedAt}`);
  lines.push(`- 补货阈值：库存 <= ${evaluated.settings.restockThreshold} 触发补货提醒`);
  lines.push(`- 待补货 SKU 数：${list.length}`);
  lines.push(
    `- 预计补货成本合计：${formatCurrency(
      list.reduce((sum, item) => sum + item.estimatedRestockCost, 0)
    )}`
  );
  lines.push('');
  if (list.length === 0) {
    lines.push('当前所有商品库存充足，无需补货。');
    lines.push('');
    return lines.join('\n');
  }
  lines.push('| SKU | 商品名称 | 进货价 | 上游库存 | 本地卡密库存 | 可用库存 | 阈值 | 状态 | 建议补货量 | 预计补货成本 |');
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |');
  for (const item of list) {
    lines.push(
      `| ${[
        item.skuId,
        item.name.replace(/\|/g, '\\|'),
        formatCurrency(item.cost),
        item.upstreamStock === null ? '-' : item.upstreamStock,
        item.localStock === null ? '-' : item.localStock,
        item.effectiveStock === null ? '-' : item.effectiveStock,
        item.restockThreshold,
        STOCK_STATUS_LABEL[item.stockStatus] || item.stockStatus,
        item.suggestedRestockQty,
        formatCurrency(item.estimatedRestockCost),
      ].join(' | ')} |`
    );
  }
  lines.push('');
  return lines.join('\n');
}

/** 将 Worker 库存汇总映射回商品输入（返回新数组，不修改原对象） */
export function applyWorkerStockSummary(products = [], summary = {}) {
  const stockMap = new Map();
  const stocks = Array.isArray(summary?.stocks) ? summary.stocks : [];
  for (const row of stocks) {
    if (row && row.skuId) {
      const remaining = toNumber(row.remaining);
      stockMap.set(String(row.skuId), remaining === null ? 0 : Math.max(0, Math.floor(remaining)));
    }
  }
  return (Array.isArray(products) ? products : []).map((product) => {
    const skuId = String(product?.skuId ?? product?.id ?? '').trim();
    if (stockMap.has(skuId)) {
      return { ...product, localStock: stockMap.get(skuId) };
    }
    return { ...product };
  });
}

export default {
  MIN_MARGIN_PCT,
  MAX_MARGIN_PCT,
  DEFAULT_TARGET_MARGIN_PCT,
  DEFAULT_RESTOCK_THRESHOLD,
  normalizeSettings,
  normalizeTargetMarginPct,
  getMinViablePrice,
  priceForMargin,
  calcMarginPct,
  calcProfit,
  evaluateProduct,
  evaluateProducts,
  buildSyncPayload,
  buildWorkerCatalogItems,
  buildRestockList,
  assertNoSensitiveFields,
  applyWorkerStockSummary,
  formatMoney,
  formatCurrency,
  formatMargin,
};
