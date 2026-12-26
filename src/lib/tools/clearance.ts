export interface ClearanceInput {
  name?: string;
  stock: number;
  daysLeft: number;
  cost: number;
  channelFloor: number;
  directPrice: number;
  hostMargin: number;
  giftPerOrder: number;
  addOnPrice: number;
  platformFeeRate?: number;
  fulfillPack?: number;
  monthlyStoragePerUnit?: number;
}

export type ClearanceTacticId = 'direct' | 'gift' | 'addon';

export interface ClearanceTacticSummary {
  id: ClearanceTacticId;
  label: string;
  netCash: number;
  unitCash: number;
  recoveryPct: number;
  dailyPace: number;
  breachesFloor: boolean;
  safe: boolean;
}

export interface ClearanceEvaluation {
  stock: number;
  daysLeft: number;
  cost: number;
  channelFloor: number;
  totalCost: number;
  estimatedHoldingCost: number;
  direct: ClearanceTacticSummary;
  gift: ClearanceTacticSummary & { ordersNeeded: number; giftPerOrder: number };
  addon: ClearanceTacticSummary & { belowPublicFloor: boolean };
  recommended: ClearanceTacticSummary;
  isUrgent: boolean;
}

export interface ClearancePreset {
  id: string;
  label: string;
  input: ClearanceInput;
}

export const CLEARANCE_PRESETS: ClearancePreset[] = [
  {
    id: 'slippers',
    label: '过季棉拖（800 件 · 限价 ¥22）',
    input: {
      name: '过季棉拖',
      stock: 800,
      daysLeft: 90,
      cost: 18,
      channelFloor: 22,
      directPrice: 16,
      hostMargin: 23,
      giftPerOrder: 1,
      addOnPrice: 9,
      monthlyStoragePerUnit: 0.6,
    },
  },
  {
    id: 'snack',
    label: '临期坚果礼盒（500 件 · 剩 35 天）',
    input: {
      name: '临期坚果礼盒',
      stock: 500,
      daysLeft: 35,
      cost: 26,
      channelFloor: 39,
      directPrice: 29,
      hostMargin: 32,
      giftPerOrder: 1,
      addOnPrice: 19,
      monthlyStoragePerUnit: 1.2,
    },
  },
  {
    id: 'skincare',
    label: '换包装面霜小样（1200 件 · 限价 ¥15）',
    input: {
      name: '换包装面霜小样',
      stock: 1200,
      daysLeft: 60,
      cost: 7,
      channelFloor: 15,
      directPrice: 16,
      hostMargin: 28,
      giftPerOrder: 2,
      addOnPrice: 8,
      monthlyStoragePerUnit: 0.3,
    },
  },
];

export function evaluateClearance(raw: ClearanceInput): ClearanceEvaluation {
  const stock = Math.max(1, Math.round(Number(raw.stock) || 1));
  const daysLeft = Math.max(5, Math.round(Number(raw.daysLeft) || 5));
  const cost = Math.max(0.1, Number(raw.cost) || 0.1);
  const channelFloor = Math.max(0, Number(raw.channelFloor) || 0);
  const directPrice = Math.max(0.1, Number(raw.directPrice) || 0.1);
  const hostMargin = Math.max(0, Number(raw.hostMargin) || 0);
  const giftPerOrder = Math.max(1, Math.round(Number(raw.giftPerOrder) || 1));
  const addOnPrice = Math.max(0.1, Number(raw.addOnPrice) || 0.1);
  const platformFeeRate = Math.min(0.5, Math.max(0, Number(raw.platformFeeRate ?? 0.05)));
  const fulfillPack = Math.max(0, Number(raw.fulfillPack ?? 2));
  const monthlyStoragePerUnit = Math.max(0, Number(raw.monthlyStoragePerUnit ?? 0.5));

  const totalCost = stock * cost;
  const effectiveWindowDays = Math.max(1, daysLeft - 7);
  const estimatedHoldingCost = stock * monthlyStoragePerUnit * (daysLeft / 30);

  // 1. 直降清仓（公开链接销售，承担正向履约包材）
  const directUnitCash = directPrice * (1 - platformFeeRate) - fulfillPack;
  const directTotalCash = directUnitCash * stock;
  const directRecPct = (directTotalCash / totalCost) * 100;
  const directBreach = channelFloor > 0 && directPrice < channelFloor;
  const directDailyNeeded = Math.ceil(stock / effectiveWindowDays);

  const direct: ClearanceTacticSummary = {
    id: 'direct',
    label: '直降清仓',
    netCash: directTotalCash,
    unitCash: directUnitCash,
    recoveryPct: directRecPct,
    dailyPace: directDailyNeeded,
    breachesFloor: directBreach,
    safe: !directBreach,
  };

  // 2. 满赠搭售（随主单寄出，仅计内袋/增重 ¥0.5）
  const giftOrdersNeeded = Math.ceil(stock / giftPerOrder);
  const giftNetCash = giftOrdersNeeded * hostMargin - stock * 0.5;
  const giftRecPct = (giftNetCash / totalCost) * 100;
  const giftDailyOrders = Math.ceil(giftOrdersNeeded / effectiveWindowDays);

  const gift: ClearanceTacticSummary & { ordersNeeded: number; giftPerOrder: number } = {
    id: 'gift',
    label: '满赠搭售',
    netCash: giftNetCash,
    unitCash: giftNetCash / stock,
    recoveryPct: giftRecPct,
    dailyPace: giftDailyOrders,
    breachesFloor: false,
    safe: true,
    ordersNeeded: giftOrdersNeeded,
    giftPerOrder,
  };

  // 3. 加价换购（随主单免独立头程，扣平台费与 ¥0.5 辅材）
  const addonUnitCash = addOnPrice * (1 - platformFeeRate) - 0.5;
  const addonTotalCash = addonUnitCash * stock;
  const addonRecPct = (addonTotalCash / totalCost) * 100;
  const addonDailyNeeded = Math.ceil(stock / effectiveWindowDays);
  const belowPublicFloor = channelFloor > 0 && addOnPrice < channelFloor;

  const addon: ClearanceTacticSummary & { belowPublicFloor: boolean } = {
    id: 'addon',
    label: '加价换购',
    netCash: addonTotalCash,
    unitCash: addonUnitCash,
    recoveryPct: addonRecPct,
    dailyPace: addonDailyNeeded,
    breachesFloor: false,
    safe: true,
    belowPublicFloor,
  };

  const candidates: ClearanceTacticSummary[] = [direct, gift, addon];
  const safePool = candidates.filter((c) => c.safe).sort((a, b) => b.netCash - a.netCash);
  const recommended = safePool[0] ?? gift;

  return {
    stock,
    daysLeft,
    cost,
    channelFloor,
    totalCost,
    estimatedHoldingCost,
    direct,
    gift,
    addon,
    recommended,
    isUrgent: daysLeft <= 45,
  };
}
