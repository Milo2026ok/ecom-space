export interface RoiInput {
  price: number;
  cost: number;
  refund: number;
  logistics: number;
  fee: number;
  commission: number;
  returnLoss: number;
  roi: number;
}

export interface RoiPreset {
  id: 'womenswear' | 'standard' | 'beauty';
  name: string;
  label: string;
  values: RoiInput;
}

export interface RoiResult {
  price: number;
  kept: number;
  cogsKept: number;
  refundTotal: number;
  opsFees: number;
  contribution: number;
  ad: number;
  profit: number;
  margin: number;
  realBe: number;
  bookBe: number;
  ordersPer10k: number;
  budgetGmv: number;
  budgetProfit: number;
}

export interface RefundSensitivityPoint {
  delta: number;
  refund: number;
  realBe: number;
  profit: number;
  isCurrent: boolean;
}

export type PriorityMoveKey = 'refund' | 'price' | 'cost';

export interface PriorityMovesResult {
  winner: PriorityMoveKey;
  deltas: Record<PriorityMoveKey, number>;
  labels: Record<PriorityMoveKey, string>;
}

export const ROI_DEFAULTS: RoiInput = {
  price: 199,
  cost: 65,
  refund: 30,
  logistics: 5,
  fee: 5,
  commission: 0,
  returnLoss: 6,
  roi: 2.8,
};

export const ROI_PRESETS: Record<RoiPreset['id'], RoiPreset> = {
  womenswear: {
    id: 'womenswear',
    name: '女装高退货样例',
    label: '女装高退货（45% 退款）',
    values: {
      price: 199,
      cost: 62,
      refund: 45,
      logistics: 5,
      fee: 5,
      commission: 0,
      returnLoss: 7,
      roi: 3.2,
    },
  },
  standard: {
    id: 'standard',
    name: '标品百货样例',
    label: '标品百货（18% 退款）',
    values: {
      price: 99,
      cost: 38,
      refund: 18,
      logistics: 4.5,
      fee: 5,
      commission: 0,
      returnLoss: 4,
      roi: 2.4,
    },
  },
  beauty: {
    id: 'beauty',
    name: '美妆达播样例',
    label: '美妆达播（佣金 20%）',
    values: {
      price: 168,
      cost: 36,
      refund: 22,
      logistics: 5,
      fee: 5,
      commission: 20,
      returnLoss: 5,
      roi: 2.6,
    },
  },
};

function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function sanitizeRoiInput(raw: Partial<RoiInput>): RoiInput {
  return {
    price: clampFinite(Number(raw.price), 0.01, 999999, ROI_DEFAULTS.price),
    cost: clampFinite(Number(raw.cost), 0, 999999, ROI_DEFAULTS.cost),
    refund: clampFinite(Number(raw.refund), 0, 99, ROI_DEFAULTS.refund),
    logistics: clampFinite(Number(raw.logistics), 0, 9999, ROI_DEFAULTS.logistics),
    fee: clampFinite(Number(raw.fee), 0, 90, ROI_DEFAULTS.fee),
    commission: clampFinite(Number(raw.commission), 0, 90, ROI_DEFAULTS.commission),
    returnLoss: clampFinite(Number(raw.returnLoss), 0, 9999, ROI_DEFAULTS.returnLoss),
    roi: clampFinite(Number(raw.roi), 0.1, 100, ROI_DEFAULTS.roi),
  };
}

export function calculateRoi(input: RoiInput): RoiResult {
  const s = sanitizeRoiInput(input);
  const R = s.refund / 100;
  const P = Math.max(0.01, s.price);
  const C = Math.max(0, s.cost);
  const F = s.fee / 100;
  const K = s.commission / 100;
  const roiSafe = Math.max(0.1, s.roi);

  const kept = P * (1 - R);
  const cogsKept = C * (1 - R);
  const refundTotal = P * R + s.returnLoss * R;
  const opsFees = kept * (F + K) + s.logistics;
  const contribution = kept * (1 - F - K) - cogsKept - s.logistics - s.returnLoss * R;
  const ad = P / roiSafe;
  const profit = contribution - ad;
  const bookContribution = P * (1 - F - K) - C - s.logistics;
  const ordersPer10k = ad > 0 ? 10000 / ad : 0;

  return {
    price: P,
    kept,
    cogsKept,
    refundTotal,
    opsFees,
    contribution,
    ad,
    profit,
    margin: kept > 0 ? (profit / kept) * 100 : 0,
    realBe: contribution > 0 ? P / contribution : Number.POSITIVE_INFINITY,
    bookBe: bookContribution > 0 ? P / bookContribution : Number.POSITIVE_INFINITY,
    ordersPer10k,
    budgetGmv: ordersPer10k * kept,
    budgetProfit: ordersPer10k * profit,
  };
}

export function withRefundDelta(input: RoiInput, deltaPp: number): RoiInput {
  return {
    ...input,
    refund: Math.min(95, Math.max(0, Number((input.refund + deltaPp).toFixed(1)))),
  };
}

export function calculateRefundSensitivity(
  input: RoiInput,
  deltas: number[] = [-10, -5, 0, 5, 10]
): RefundSensitivityPoint[] {
  return deltas.map((delta) => {
    const next = withRefundDelta(input, delta);
    const res = calculateRoi(next);
    return {
      delta,
      refund: next.refund,
      realBe: res.realBe,
      profit: res.profit,
      isCurrent: delta === 0,
    };
  });
}

export function calculatePriorityMoves(input: RoiInput): PriorityMovesResult {
  const base = calculateRoi(input);
  const refundRes = calculateRoi(withRefundDelta(input, -5));
  const priceRes = calculateRoi({ ...input, price: input.price * 1.1 });
  const costRes = calculateRoi({ ...input, cost: input.cost * 0.9 });

  const deltas: Record<PriorityMoveKey, number> = {
    refund: refundRes.profit - base.profit,
    price: priceRes.profit - base.profit,
    cost: costRes.profit - base.profit,
  };

  const labels: Record<PriorityMoveKey, string> = {
    refund: '把退款率降 5 个百分点',
    price: '把售价提高 10%',
    cost: '把采购成本降低 10%',
  };

  let winner: PriorityMoveKey = 'refund';
  if (deltas.price > deltas[winner]) winner = 'price';
  if (deltas.cost > deltas[winner]) winner = 'cost';

  return { winner, deltas, labels };
}
