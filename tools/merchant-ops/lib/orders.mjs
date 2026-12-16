/**
 * 订单检索、到账核对登记、代充分派、完工回执、售后记录、退款查验
 * 所有写操作都必须由调用方先确认 --confirm；执行函数内部仍会再次校验状态。
 */

import {
  appendAudit,
  ensureOrderRecord,
  nextId,
  saveState,
} from './state.mjs';
import {
  nowIso,
  randomToken,
  sanitizeText,
  toCents,
  round2,
  formatYuan,
} from './util.mjs';

export const FULFILL_ACTIONS = ['confirm_paid', 'start', 'complete', 'after_sale'];
export const AFTER_SALE_TYPES = ['refund', 'resend', 'repair', 'other'];

const CLOSED_STATUS_RE = /CLOSED|REFUND|CANCEL|FAIL|UNPAID|NOT_PAID|WAIT_PAY|PENDING_PAY|AWAIT/i;

export function normalizeOrder(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const orderIdRaw = raw.orderId ?? raw.orderNo ?? raw.id;
  if (!orderIdRaw) return null;
  let amountCents = toCents(raw.amount);
  if (amountCents === null && raw.amountCents !== undefined && raw.amountCents !== null) {
    const c = Number(raw.amountCents);
    if (Number.isFinite(c)) amountCents = Math.round(c);
  }
  const qtyRaw = Number(raw.quantity ?? 1);
  return {
    orderId: String(orderIdRaw),
    skuId: raw.skuId !== undefined ? String(raw.skuId) : '',
    quantity: Number.isInteger(qtyRaw) && qtyRaw > 0 ? qtyRaw : 1,
    amount: amountCents === null ? null : round2(amountCents / 100),
    amountCents,
    amountRaw: raw.amount ?? null,
    status: raw.status !== undefined ? String(raw.status) : '',
    fulfillmentStatus:
      raw.fulfillmentStatus !== undefined
        ? String(raw.fulfillmentStatus)
        : raw.fulfillment_status !== undefined
          ? String(raw.fulfillment_status)
          : '',
    expiresAt: raw.expiresAt ? String(raw.expiresAt) : raw.expires_at ? String(raw.expires_at) : undefined,
    createdAt: raw.createdAt ? String(raw.createdAt) : undefined,
    paidAt: raw.paidAt ? String(raw.paidAt) : undefined,
  };
}

export function toSafeSnapshot(order) {
  if (!order) return null;
  const snap = {
    orderId: order.orderId,
    skuId: order.skuId,
    quantity: order.quantity,
    amount: order.amount,
    amountCents: order.amountCents,
    status: order.status,
    fulfillmentStatus: order.fulfillmentStatus,
  };
  if (order.expiresAt) snap.expiresAt = order.expiresAt;
  if (order.createdAt) snap.createdAt = order.createdAt;
  if (order.paidAt) snap.paidAt = order.paidAt;
  return snap;
}

function extractOrders(res) {
  if (!res || typeof res !== 'object') return [];
  if (Array.isArray(res.orders)) return res.orders;
  if (Array.isArray(res)) return res;
  if (res.order && typeof res.order === 'object') return [res.order];
  return [];
}

export async function fetchOrdersPage(client, query = {}) {
  const body = {};
  if (query.orderId) body.orderId = query.orderId;
  if (query.status) body.status = query.status;
  if (query.cursor) body.cursor = query.cursor;
  const res = await client.adminPost('/api/admin/orders', body);
  if (!res || typeof res !== 'object' || !Array.isArray(res.orders)) {
    throw new Error('管理接口 /api/admin/orders 响应格式异常：缺少 orders 数组');
  }
  return {
    orders: res.orders.map(normalizeOrder).filter(Boolean),
    rawOrders: res.orders,
    nextCursor: res.nextCursor || null,
  };
}

export async function fetchAllOrders(client, query = {}) {
  const all = [];
  const seenCursors = new Set();
  let cursor = query.cursor || undefined;
  let pages = 0;
  for (;;) {
    const page = await fetchOrdersPage(client, { ...query, cursor });
    all.push(...page.orders);
    pages += 1;
    if (!page.nextCursor) break;
    if (seenCursors.has(page.nextCursor) || pages >= 100) break;
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  return all;
}

export async function fetchOrder(client, orderId) {
  const page = await fetchOrdersPage(client, { orderId });
  return page.orders.find((o) => o.orderId === orderId) || page.orders[0] || null;
}

function assertAmountCheck(amountCents, receivedCents) {
  if (amountCents === null || amountCents === undefined) {
    throw new Error('订单缺少可核对的应付金额，无法登记到账');
  }
  if (amountCents !== receivedCents) {
    throw new Error(
      `到账金额不一致：订单应付 ${formatYuan(amountCents / 100)}，实收 ${formatYuan(receivedCents / 100)}，禁止登记发货`
    );
  }
}

function makeRequestId(action, ref) {
  return `ops-${action}-${Date.now().toString(36)}-${randomToken(3)}`.slice(0, 80) + (ref ? '' : '');
}

function noteWithPrefix(prefix, note) {
  const n = sanitizeText(note || '', 240);
  return n ? `${prefix}；备注：${n}` : prefix;
}

function ensureNotAlreadyDone(rec, action) {
  const req = rec.requests?.[action];
  if (req && req.status === 'succeeded') return req;
  return null;
}

/* ------------------------------ 核对到账登记 ------------------------------ */

export async function planConfirmPaid({ client, state, args, orderId }) {
  const receivedCents = toCents(args['received-amount']);
  if (receivedCents === null) throw new Error('必须提供 --received-amount（实收金额，元）');
  if (receivedCents < 0) throw new Error('--received-amount 不能为负数');
  const method = sanitizeText(args.method, 40);
  if (!method) throw new Error('必须提供 --method（核对渠道，如 alipay / wechat / bank / cash）');
  const reference = sanitizeText(args.reference, 120);
  if (!reference) throw new Error('必须提供 --reference（到账流水号或核对凭证号，人工核对须保留）');
  const note = sanitizeText(args.note, 240);
  const order = await fetchOrder(client, orderId);
  if (!order) throw new Error(`管理接口未找到订单：${orderId}`);
  if (CLOSED_STATUS_RE.test(order.status)) {
    throw new Error(`订单状态为 ${order.status}，不能登记到账`);
  }
  assertAmountCheck(order.amountCents, receivedCents);
  const rec = ensureOrderRecord(state, orderId);
  const done = ensureNotAlreadyDone(rec, 'confirm_paid');
  const pending = rec.requests?.confirm_paid;
  const requestId =
    args['request-id'] ||
    (pending && pending.status !== 'succeeded' && pending.status !== 'failed' ? pending.requestId : null) ||
    makeRequestId('confirm_paid', orderId);
  return {
    action: 'confirm_paid',
    order,
    rec,
    receivedCents,
    method,
    reference,
    note,
    requestId,
    alreadyDone: Boolean(done),
    existingCheck: rec.paymentCheck,
  };
}

export async function executeConfirmPaid({ client, state, statePath, actor, args, orderId }) {
  const plan = await planConfirmPaid({ client, state, args, orderId });
  if (plan.alreadyDone) {
    return {
      alreadyDone: true,
      message: `订单 ${orderId} 已完成到账核对登记（凭证 ${plan.existingCheck?.reference || '-'}），无需重复操作`,
      order: plan.order,
    };
  }
  const { order, rec, receivedCents, method, reference, note, requestId } = plan;
  const at = nowIso();
  rec.snapshot = toSafeSnapshot(order);
  rec.lastSyncedAt = at;
  rec.paymentCheck = {
    verified: true,
    receivedAmount: round2(receivedCents / 100),
    receivedCents,
    method,
    reference,
    note,
    checkedAt: at,
    actor,
    requestId,
  };
  rec.requests.confirm_paid = { action: 'confirm_paid', requestId, status: 'pending', createdAt: at };
  rec.history.push({ at, action: 'confirm_paid_requested', requestId, note: `实收 ${formatYuan(receivedCents / 100)} / ${method} / ${reference}` });
  saveState(statePath, state);

  const fulfillNote = noteWithPrefix(
    `核对到账 ${formatYuan(receivedCents / 100)}；渠道 ${method}；凭证 ${reference}`,
    note
  );
  try {
    const res = await client.adminPost('/api/admin/fulfill', {
      orderId,
      action: 'confirm_paid',
      note: fulfillNote,
      receivedAmount: round2(receivedCents / 100),
      channel: method,
      reference,
      requestId,
    });
    markRequestSucceeded(rec, 'confirm_paid', res, at);
    rec.fulfillment.status = rec.fulfillment.status === 'none' ? 'confirmed_paid' : rec.fulfillment.status;
    rec.fulfillment.notes.push({ at, action: 'confirm_paid', note: fulfillNote });
    await refreshSnapshotQuietly(client, state, rec);
    rec.history.push({ at: nowIso(), action: 'confirm_paid_succeeded', requestId });
    appendAudit(state, {
      actor,
      action: 'order.confirm_paid',
      target: orderId,
      requestId,
      detail: { receivedAmount: round2(receivedCents / 100), method, reference },
    });
    saveState(statePath, state);
    return {
      message: `已登记到账并通知履约：订单 ${orderId} 应付 ${formatYuan(order.amount)}，实收 ${formatYuan(receivedCents / 100)}（${method} / ${reference}）`,
      order: rec.snapshot,
      requestId,
      server: res,
    };
  } catch (error) {
    markRequestFailed(rec, 'confirm_paid', requestId, error);
    saveState(statePath, state);
    throw error;
  }
}

/* -------------------------------- 分派代充 -------------------------------- */

export async function planStart({ client, state, args, orderId }) {
  const assignee = sanitizeText(args.assignee, 80);
  if (!assignee) throw new Error('必须提供 --assignee（代充执行人/渠道）');
  const channel = sanitizeText(args.channel || 'manual', 40);
  const note = sanitizeText(args.note, 240);
  const order = await fetchOrder(client, orderId);
  if (!order) throw new Error(`管理接口未找到订单：${orderId}`);
  const rec = ensureOrderRecord(state, orderId);
  if (rec.fulfillment.status === 'started' || rec.fulfillment.status === 'completed') {
    return { action: 'start', order, rec, assignee, channel, note, alreadyDone: true, previous: rec.fulfillment };
  }
  if (!rec.paymentCheck || rec.paymentCheck.verified !== true) {
    throw new Error('未完成人工到账核对登记，禁止分派代充（请先执行 order confirm-paid 并保留核对凭证）');
  }
  if (CLOSED_STATUS_RE.test(order.status)) {
    throw new Error(`订单状态为 ${order.status}，禁止分派代充`);
  }
  assertAmountCheck(order.amountCents, rec.paymentCheck.receivedCents);
  const pending = rec.requests?.start;
  const requestId =
    args['request-id'] ||
    (pending && pending.status !== 'succeeded' && pending.status !== 'failed' ? pending.requestId : null) ||
    makeRequestId('start', orderId);
  return { action: 'start', order, rec, assignee, channel, note, requestId, alreadyDone: false };
}

export async function executeStart({ client, state, statePath, actor, args, orderId }) {
  const plan = await planStart({ client, state, args, orderId });
  if (plan.alreadyDone) {
    return {
      alreadyDone: true,
      message: `订单 ${orderId} 已处于「${plan.previous.status}」状态（执行人 ${plan.previous.assignee || '-'}），未重复分派`,
      order: plan.order,
      fulfillment: plan.previous,
    };
  }
  const { order, rec, assignee, channel, note, requestId } = plan;
  const at = nowIso();
  rec.snapshot = toSafeSnapshot(order);
  rec.lastSyncedAt = at;
  rec.requests.start = { action: 'start', requestId, status: 'pending', createdAt: at };
  rec.history.push({ at, action: 'start_requested', requestId, note: `分派 ${assignee}（${channel}）` });
  saveState(statePath, state);

  const fulfillNote = noteWithPrefix(`分派代充：${assignee}；渠道：${channel}`, note);
  try {
    const res = await client.adminPost('/api/admin/fulfill', {
      orderId,
      action: 'start',
      note: fulfillNote,
      requestId,
    });
    markRequestSucceeded(rec, 'start', res, at);
    rec.fulfillment.status = 'started';
    rec.fulfillment.assignee = assignee;
    rec.fulfillment.channel = channel;
    rec.fulfillment.startedAt = at;
    rec.fulfillment.notes.push({ at, action: 'start', note: fulfillNote });
    await refreshSnapshotQuietly(client, state, rec);
    rec.history.push({ at: nowIso(), action: 'start_succeeded', requestId });
    appendAudit(state, {
      actor,
      action: 'order.start',
      target: orderId,
      requestId,
      detail: { assignee, channel },
    });
    saveState(statePath, state);
    return {
      message: `已分派代充：订单 ${orderId} → ${assignee}（渠道 ${channel}）`,
      order: rec.snapshot,
      fulfillment: rec.fulfillment,
      requestId,
      server: res,
    };
  } catch (error) {
    markRequestFailed(rec, 'start', requestId, error);
    saveState(statePath, state);
    throw error;
  }
}

/* -------------------------------- 完工回执 -------------------------------- */

export async function planComplete({ client, state, args, orderId }) {
  const receiptRef = sanitizeText(args.receipt, 160);
  if (!receiptRef) throw new Error('必须提供 --receipt（完工回执号/凭证说明，人工回执须保留）');
  const note = sanitizeText(args.note, 240);
  const order = await fetchOrder(client, orderId);
  if (!order) throw new Error(`管理接口未找到订单：${orderId}`);
  const rec = ensureOrderRecord(state, orderId);
  if (rec.fulfillment.status === 'completed') {
    return { action: 'complete', order, rec, receiptRef, note, alreadyDone: true, previous: rec.fulfillment };
  }
  if (rec.fulfillment.status !== 'started') {
    throw new Error('尚未分派代充（缺少 start 记录），禁止登记完工回执');
  }
  if (CLOSED_STATUS_RE.test(order.status)) {
    throw new Error(`订单状态为 ${order.status}，不能登记完工回执`);
  }
  if (!rec.paymentCheck || rec.paymentCheck.verified !== true) {
    throw new Error('缺少人工到账核对记录，禁止完工发货');
  }
  const pending = rec.requests?.complete;
  const requestId =
    args['request-id'] ||
    (pending && pending.status !== 'succeeded' && pending.status !== 'failed' ? pending.requestId : null) ||
    makeRequestId('complete', orderId);
  return { action: 'complete', order, rec, receiptRef, note, requestId, alreadyDone: false };
}

export async function executeComplete({ client, state, statePath, actor, args, orderId }) {
  const plan = await planComplete({ client, state, args, orderId });
  if (plan.alreadyDone) {
    return {
      alreadyDone: true,
      message: `订单 ${orderId} 已登记完工回执（回执 ${plan.previous.receiptRef || '-'}），无需重复操作`,
      order: plan.order,
      fulfillment: plan.previous,
    };
  }
  const { order, rec, receiptRef, note, requestId } = plan;
  const at = nowIso();
  rec.snapshot = toSafeSnapshot(order);
  rec.lastSyncedAt = at;
  rec.requests.complete = { action: 'complete', requestId, status: 'pending', createdAt: at };
  rec.history.push({ at, action: 'complete_requested', requestId, note: `回执 ${receiptRef}` });
  saveState(statePath, state);

  const fulfillNote = noteWithPrefix(`完工回执：${receiptRef}`, note);
  try {
    const res = await client.adminPost('/api/admin/fulfill', {
      orderId,
      action: 'complete',
      note: fulfillNote,
      requestId,
    });
    markRequestSucceeded(rec, 'complete', res, at);
    rec.fulfillment.status = 'completed';
    rec.fulfillment.receiptRef = receiptRef;
    rec.fulfillment.completedAt = at;
    rec.fulfillment.notes.push({ at, action: 'complete', note: fulfillNote });
    await refreshSnapshotQuietly(client, state, rec);
    rec.history.push({ at: nowIso(), action: 'complete_succeeded', requestId });
    appendAudit(state, {
      actor,
      action: 'order.complete',
      target: orderId,
      requestId,
      detail: { receiptRef, assignee: rec.fulfillment.assignee },
    });
    saveState(statePath, state);
    return {
      message: `已登记完工回执：订单 ${orderId}（回执 ${receiptRef}）`,
      order: rec.snapshot,
      fulfillment: rec.fulfillment,
      requestId,
      server: res,
    };
  } catch (error) {
    markRequestFailed(rec, 'complete', requestId, error);
    saveState(statePath, state);
    throw error;
  }
}

/* -------------------------------- 售后记录 -------------------------------- */

export async function planAfterSale({ client, state, args, orderId }) {
  const type = sanitizeText(args.type, 20);
  if (!AFTER_SALE_TYPES.includes(type)) {
    throw new Error(`--type 必须是 ${AFTER_SALE_TYPES.join(' / ')} 之一`);
  }
  const reason = sanitizeText(args.reason, 300);
  if (!reason) throw new Error('必须提供 --reason（售后原因）');
  const note = sanitizeText(args.note, 240);
  const outRequestNo = sanitizeText(args['refund-request-no'] || '', 80) || undefined;
  let refundAmount;
  if (args.amount !== undefined) {
    refundAmount = round2(Number(String(args.amount).replace(/[¥￥,\s]/g, '')));
    if (!Number.isFinite(refundAmount) || refundAmount <= 0) throw new Error('--amount 必须是大于 0 的金额');
  }
  const order = await fetchOrder(client, orderId);
  if (!order) throw new Error(`管理接口未找到订单：${orderId}`);
  const rec = ensureOrderRecord(state, orderId);
  return {
    order,
    rec,
    type,
    reason,
    note,
    outRequestNo,
    refundAmount,
    previewTicketId: 'AS-PREVIEW',
  };
}

export async function executeAfterSale({ client, state, statePath, actor, args, orderId }) {
  const plan = await planAfterSale({ client, state, args, orderId });
  const { order, rec, type, reason, note, outRequestNo, refundAmount } = plan;
  const at = nowIso();
  const ticketId = args.ticket && /^AS-[A-Za-z0-9-]+$/.test(args.ticket) ? args.ticket : nextId(state, 'ticket', 'AS');
  const requestId = args['request-id'] || `ops-after_sale-${ticketId}-${randomToken(3)}`.slice(0, 80);
  const baseNoteParts = [`售后[${type}]`, reason];
  if (refundAmount !== undefined) baseNoteParts.push(`申请金额 ${formatYuan(refundAmount)}`);
  if (outRequestNo) baseNoteParts.push(`退款单号 ${outRequestNo}`);
  const serverNote = noteWithPrefix(baseNoteParts.join('；'), note);

  const ticket = {
    ticketId,
    type,
    reason,
    note,
    refundAmount: refundAmount === undefined ? null : refundAmount,
    outRequestNo: outRequestNo || null,
    status: 'pending',
    requestId,
    createdAt: at,
    actor,
    serverNote,
    refundVerify: null,
  };
  rec.afterSales.push(ticket);
  rec.requests[`after_sale:${ticketId}`] = { action: 'after_sale', requestId, ticketId, status: 'pending', createdAt: at };
  rec.snapshot = toSafeSnapshot(order);
  rec.lastSyncedAt = at;
  rec.history.push({ at, action: 'after_sale_requested', requestId, note: `${ticketId} ${type} ${reason}` });
  saveState(statePath, state);

  try {
    const res = await client.adminPost('/api/admin/fulfill', {
      orderId,
      action: 'after_sale',
      note: serverNote,
      requestId,
    });
    ticket.status = 'recorded';
    ticket.recordedAt = nowIso();
    markRequestSucceeded(rec, `after_sale:${ticketId}`, res, at);
    await refreshSnapshotQuietly(client, state, rec);
    rec.history.push({ at: nowIso(), action: 'after_sale_recorded', requestId, note: ticketId });
    appendAudit(state, {
      actor,
      action: 'order.after_sale',
      target: orderId,
      requestId,
      detail: { ticketId, type, refundAmount: ticket.refundAmount, outRequestNo: ticket.outRequestNo || undefined },
    });
    saveState(statePath, state);
    return {
      message: `已登记售后：订单 ${orderId}，工单 ${ticketId}（${type}${refundAmount !== undefined ? `，${formatYuan(refundAmount)}` : ''}）`,
      ticket,
      order: rec.snapshot,
      requestId,
      server: res,
    };
  } catch (error) {
    ticket.status = error.retryable ? 'pending_unknown' : 'failed';
    ticket.lastError = sanitizeText(error.message, 200);
    markRequestFailed(rec, `after_sale:${ticketId}`, requestId, error);
    saveState(statePath, state);
    throw error;
  }
}

export async function executeRetryAfterSale({ client, state, statePath, actor, orderId, ticketId }) {
  const rec = state.orders[orderId];
  if (!rec) throw new Error(`本地没有订单记录：${orderId}`);
  const ticket = (rec.afterSales || []).find((t) => t.ticketId === ticketId);
  if (!ticket) throw new Error(`本地没有售后工单：${ticketId}`);
  if (ticket.status === 'recorded') {
    return { alreadyDone: true, message: `售后工单 ${ticketId} 已登记，无需重试`, ticket };
  }
  const at = nowIso();
  ticket.status = 'pending';
  ticket.lastError = null;
  saveState(statePath, state);
  try {
    const res = await client.adminPost('/api/admin/fulfill', {
      orderId,
      action: 'after_sale',
      note: ticket.serverNote,
      requestId: ticket.requestId,
    });
    ticket.status = 'recorded';
    ticket.recordedAt = nowIso();
    markRequestSucceeded(rec, `after_sale:${ticketId}`, res, at);
    rec.history.push({ at: nowIso(), action: 'after_sale_recorded', requestId: ticket.requestId, note: ticketId });
    appendAudit(state, {
      actor,
      action: 'order.after_sale_retry',
      target: orderId,
      requestId: ticket.requestId,
      detail: { ticketId },
    });
    saveState(statePath, state);
    return { message: `售后工单 ${ticketId} 重试成功`, ticket, requestId: ticket.requestId, server: res };
  } catch (error) {
    ticket.status = error.retryable ? 'pending_unknown' : 'failed';
    ticket.lastError = sanitizeText(error.message, 200);
    markRequestFailed(rec, `after_sale:${ticketId}`, ticket.requestId, error);
    saveState(statePath, state);
    throw error;
  }
}

/* -------------------------------- 退款查验 -------------------------------- */

export async function verifyRefund({ client, state, args, orderId }) {
  const outRequestNo = sanitizeText(args['out-request-no'] || '', 80);
  if (!outRequestNo) throw new Error('必须提供 --out-request-no（退款请求号）');
  const expectedCents = args.amount !== undefined ? toCents(args.amount) : null;
  if (args.amount !== undefined && expectedCents === null) throw new Error('--amount 不是有效金额');

  const order = await fetchOrder(client, orderId);
  if (!order) throw new Error(`管理接口未找到订单：${orderId}`);
  const refund = await client.adminGet('/api/admin/orders/refund-query', {
    orderNo: orderId,
    outRequestNo,
  });
  const found = refund.found === true || refund.refundStatus === 'REFUND_SUCCESS' || refund.refund_status === 'REFUND_SUCCESS';
  const rawStatus = String(refund.refundStatus || refund.refund_status || (found ? 'PROCESSING' : 'NOT_FOUND'));
  const succeeded = rawStatus === 'SUCCESS' || rawStatus === 'REFUND_SUCCESS';
  const refundCents = toCents(refund.refundAmount ?? refund.refund_amount);
  const totalCents = toCents(refund.totalAmount ?? refund.total_amount ?? order.amount);
  let amountMatches = null;
  if (expectedCents !== null) {
    amountMatches = refundCents !== null && refundCents === expectedCents;
  }
  const checks = [];
  checks.push({ id: 'query_found', ok: found, message: found ? '已查到退款记录' : '未查到退款记录（退款未发生或尚未提交）' });
  checks.push({
    id: 'refund_status',
    ok: succeeded,
    level: succeeded ? 'PASS' : 'WARN',
    message: `退款状态：${rawStatus}`,
  });
  if (expectedCents !== null) {
    checks.push({
      id: 'amount',
      ok: amountMatches === true,
      level: amountMatches === true ? 'PASS' : 'FAIL',
      message:
        amountMatches === true
          ? `退款金额一致：${formatYuan(expectedCents / 100)}`
          : `退款金额不一致或缺失：期望 ${formatYuan(expectedCents / 100)}，接口返回 ${refundCents === null ? '-' : formatYuan(refundCents / 100)}`,
    });
  }
  const orderStatus = String(refund.orderStatus || order.status || '');
  if (succeeded && !/REFUND/i.test(orderStatus) && !/REFUNDED/i.test(orderStatus)) {
    checks.push({
      id: 'order_status',
      ok: false,
      level: 'WARN',
      message: `退款查询成功，但订单状态为 ${orderStatus || '未知'}（可能为部分退款或状态待同步）`,
    });
  }
  const result = {
    orderId,
    outRequestNo,
    found,
    refundStatus: rawStatus,
    succeeded,
    refundAmount: refundCents === null ? null : round2(refundCents / 100),
    totalAmount: totalCents === null ? null : round2(totalCents / 100),
    refundFee: refund.refundFee ?? refund.refund_fee ?? null,
    tradeNo: refund.tradeNo ?? refund.trade_no ?? null,
    orderStatus,
    mode: refund.mode ?? null,
    expectedAmount: expectedCents === null ? null : round2(expectedCents / 100),
    amountMatches,
    checks,
    query: refund,
    orderSnapshot: order,
  };
  return result;
}

export function recordRefundCheck({ state, statePath, actor, args, orderId, result }) {
  const rec = ensureOrderRecord(state, orderId);
  const at = nowIso();
  const ticketId = args.ticket ? sanitizeText(args.ticket, 80) : null;
  let ticket = null;
  if (ticketId) {
    ticket = rec.afterSales.find((t) => t.ticketId === ticketId);
    if (!ticket) throw new Error(`本地订单 ${orderId} 下没有售后工单：${ticketId}`);
  } else {
    ticket =
      rec.afterSales.find(
        (t) => t.outRequestNo && t.outRequestNo === result.outRequestNo
      ) || null;
  }
  const checkRecord = {
    checkedAt: at,
    outRequestNo: result.outRequestNo,
    found: result.found,
    refundStatus: result.refundStatus,
    succeeded: result.succeeded,
    refundAmount: result.refundAmount,
    totalAmount: result.totalAmount,
    orderStatus: result.orderStatus,
    expectedAmount: result.expectedAmount,
    amountMatches: result.amountMatches,
    verdict:
      result.amountMatches === false
        ? 'AMOUNT_MISMATCH'
        : result.succeeded
          ? 'REFUND_CONFIRMED'
          : result.found
            ? 'PROCESSING'
            : 'NOT_FOUND',
    actor,
  };
  rec.refundChecks.push(checkRecord);
  if (ticket) {
    ticket.refundVerify = checkRecord;
    if (result.succeeded && result.amountMatches !== false) {
      ticket.status = ticket.status === 'recorded' ? 'refund_verified' : ticket.status;
    }
  }
  rec.snapshot = toSafeSnapshot(result.orderSnapshot);
  rec.lastSyncedAt = at;
  rec.history.push({
    at,
    action: 'refund_verify_recorded',
    note: `${result.outRequestNo} ${checkRecord.verdict}`,
  });
  appendAudit(state, {
    actor,
    action: 'refund.verify.record',
    target: orderId,
    detail: { outRequestNo: result.outRequestNo, verdict: checkRecord.verdict, ticketId: ticket?.ticketId },
  });
  saveState(statePath, state);
  return { ticket, checkRecord };
}

/* ------------------------------ 订单状态展示辅助 ------------------------------ */

export function localOrderSummary(state, orderId) {
  const rec = state.orders?.[orderId];
  if (!rec) return null;
  return {
    paymentCheck: rec.paymentCheck,
    fulfillment: rec.fulfillment,
    afterSales: rec.afterSales || [],
    refundChecks: rec.refundChecks || [],
  };
}

function markRequestSucceeded(rec, key, res, at) {
  const req = rec.requests[key];
  if (!req) return;
  req.status = 'succeeded';
  req.succeededAt = nowIso();
  if (res && typeof res === 'object') {
    if (res.status !== undefined) req.serverStatus = String(res.status);
    if (res.fulfillmentStatus !== undefined) req.serverFulfillmentStatus = String(res.fulfillmentStatus);
    if (res.requestId && !req.requestId) req.requestId = String(res.requestId);
  }
  void at;
}

function markRequestFailed(rec, key, requestId, error) {
  const req = rec.requests[key] || { action: key, requestId };
  req.requestId = req.requestId || requestId;
  req.status = error?.retryable ? 'unknown' : 'failed';
  req.lastError = sanitizeText(error?.message || '', 240);
  req.failedAt = nowIso();
  rec.requests[key] = req;
}

async function refreshSnapshotQuietly(client, state, rec) {
  try {
    const fresh = await fetchOrder(client, rec.orderId);
    if (fresh) {
      rec.snapshot = toSafeSnapshot(fresh);
      rec.lastSyncedAt = nowIso();
    }
  } catch {
    // 履约写操作已成功，刷新失败不改变结果，仅保留已有快照
  }
  void state;
}
