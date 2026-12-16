/**
 * 模拟端到端测试用本地假服务端（仅监听 127.0.0.1 随机端口，不连接任何真实上游/支付）
 * 覆盖：
 *   POST /api/store/manual、/api/store/lookup、/api/store/member
 *   POST /api/admin/orders、/api/admin/fulfill
 *   GET  /api/admin/orders/refund-query
 *   POST /api/admin/stock/import、GET /api/admin/stock/summary
 */

import crypto from 'node:crypto';
import http from 'node:http';

const CATALOG = {
  'chatgpt-plus': { name: 'ChatGPT Plus 官方月度代充', price: 139 },
  'claude-pro': { name: 'Claude Pro 官方月度代充', price: 149 },
  'cursor-pro': { name: 'Cursor Pro 官方代充', price: 129 },
  'cloud-api': { name: '海外云与 API 充值协助', price: 99 },
  'store-pro': { name: '商店 Pro 年卡', price: 29 },
  'us-apple-gift': { name: '美区 Apple ID 礼品卡 $10', price: 79 },
  'hk-apple-gift': { name: '港区 Apple 礼品卡', price: 85 },
};

const QUOTE_ONLY_SKUS = new Set(['us-apple-gift', 'hk-apple-gift']);
const FULFILL_ACTIONS = new Set(['confirm_paid', 'start', 'complete', 'after_sale']);

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function parseYuanToCents(raw) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return null;
    const cents = Math.round(raw * 100);
    return Math.abs(raw * 100 - cents) > 1e-6 ? null : cents;
  }
  if (typeof raw !== 'string') return null;
  let text = raw.trim();
  if (!text) return null;
  if (text.startsWith('¥') || text.startsWith('￥')) text = text.slice(1).trim();
  text = text.replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  return Number(whole) * 100 + Number((frac + '00').slice(0, 2));
}

function pickField(body, keys) {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      const value = body[key];
      if (value !== undefined && value !== null && value !== '') return value;
    }
  }
  for (const nestedKey of ['payment', 'paymentCheck']) {
    const nested = body[nestedKey];
    if (!nested || typeof nested !== 'object' || Array.isArray(nested)) continue;
    for (const key of keys) {
      if (!Object.prototype.hasOwnProperty.call(nested, key)) continue;
      const value = nested[key];
      if (value !== undefined && value !== null && value !== '') return value;
    }
  }
  return undefined;
}

function parseConfirmNote(note) {
  const match = note.match(
    /核对到账\s*[¥￥]?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*[;；,，]\s*渠道\s*[:：]?\s*([^\s;；,，]+)\s*[;；,，]\s*凭证\s*[:：]?\s*([^\s;；,，]+)/
  );
  if (!match) return {};
  return { receivedRaw: match[1].replace(/,/g, ''), channel: match[2], reference: match[3] };
}

function randomHex(bytes = 8) {
  return crypto.randomBytes(bytes).toString('hex');
}

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function startMockStoreServer(options = {}) {
  const adminToken = options.adminToken || 'test-admin-token';
  const pageSize = options.pageSize || 2;
  const restockThreshold = options.restockThreshold ?? 5;
  const catalog = { ...CATALOG, ...(options.catalog || {}) };

  const orders = new Map();
  const manualRequests = new Map();
  const fulfillRequests = new Map();
  const stock = new Map();
  const refunds = new Map();
  const requestLog = [];
  let seq = 0;

  function adminView(order) {
    return {
      orderId: order.orderId,
      skuId: order.skuId,
      quantity: order.quantity,
      amount: order.amount,
      status: order.status,
      fulfillmentStatus: order.fulfillmentStatus,
      createdAt: order.createdAt,
      expiresAt: order.expiresAt,
      ...(order.paidAt ? { paidAt: order.paidAt } : {}),
      ...(order.paidAmount !== undefined ? { paidAmount: order.paidAmount } : {}),
      ...(order.tradeNo ? { tradeNo: order.tradeNo } : {}),
      ...(order.paidNote ? { paymentConfirmedNote: order.paidNote } : {}),
      ...(order.paidChannel ? { paymentChannel: order.paidChannel } : {}),
      ...(order.paidReference ? { paymentReference: order.paidReference } : {}),
      ...(order.afterSales?.length ? { afterSales: order.afterSales.map((a) => ({ note: a.note, at: a.at })) } : {}),
    };
  }

  function createManualOrder(body) {
    if (!body || typeof body !== 'object') throw new HttpError(400, 'INVALID_BODY', '请求体必须为 JSON 对象');
    const skuId = String(body.skuId || '').trim();
    const item = catalog[skuId];
    if (!item) throw new HttpError(400, 'INVALID_SKU', `未知 SKU：${skuId}`);
    const quantity = Number(body.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      throw new HttpError(400, 'INVALID_QUANTITY', 'quantity 必须为 1-99 的整数');
    }
    if (QUOTE_ONLY_SKUS.has(skuId)) {
      throw new HttpError(400, 'SKU_QUOTE_ONLY', '该礼卡仅支持询价，不支持直接下单');
    }
    if (skuId === 'store-pro' && quantity !== 1) {
      throw new HttpError(400, 'INVALID_QUANTITY', '年卡会员每单仅限购买 1 份');
    }
    const requestId = String(body.requestId || '').trim();
    if (!requestId) throw new HttpError(400, 'MISSING_REQUEST_ID', '缺少 requestId');
    let expectedAmountCents = null;
    if (body.expectedAmount !== undefined && body.expectedAmount !== null) {
      expectedAmountCents = parseYuanToCents(body.expectedAmount);
      if (expectedAmountCents === null || expectedAmountCents <= 0) {
        throw new HttpError(400, 'INVALID_EXPECTED_AMOUNT', 'expectedAmount 必须为大于 0 且最多两位小数的金额（元）');
      }
    }
    if (manualRequests.has(requestId)) {
      const existing = manualRequests.get(requestId);
      const existingOrder = orders.get(existing.orderId);
      if (
        existingOrder &&
        (existingOrder.skuId !== skuId || existingOrder.quantity !== quantity)
      ) {
        throw new HttpError(409, 'REQUEST_ID_CONFLICT', 'requestId 已被其他订单内容占用');
      }
      if (expectedAmountCents !== null && existingOrder && expectedAmountCents !== Math.round(existingOrder.amount * 100)) {
        throw new HttpError(409, 'EXPECTED_AMOUNT_MISMATCH', '订单应付金额与 expectedAmount 不一致');
      }
      return { orderId: existing.orderId, queryToken: existing.queryToken, amount: existing.amount, status: existing.status };
    }
    seq += 1;
    const now = new Date();
    const orderId = `MO${now.getTime().toString(36).toUpperCase()}${String(seq).padStart(3, '0')}`;
    const queryToken = randomHex(12);
    const amount = round2(item.price * quantity);
    if (expectedAmountCents !== null && expectedAmountCents !== Math.round(amount * 100)) {
      throw new HttpError(409, 'EXPECTED_AMOUNT_MISMATCH', '订单应付金额与 expectedAmount 不一致');
    }
    const order = {
      orderId,
      skuId,
      skuName: item.name,
      quantity,
      amount,
      status: 'PENDING',
      fulfillmentStatus: 'UNPAID',
      queryToken,
      memberProof: `proof-${queryToken}`,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 15 * 60 * 1000).toISOString(),
      paidAt: null,
      afterSales: [],
      seq,
    };
    orders.set(orderId, order);
    manualRequests.set(requestId, { orderId, queryToken, amount, status: 'PENDING' });
    return { orderId, queryToken, amount, status: 'PENDING' };
  }

  function getOrderOr404(orderId) {
    const order = orders.get(String(orderId || ''));
    if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', `订单不存在：${orderId}`);
    return order;
  }

  function handleFulfill(body) {
    if (!body || typeof body !== 'object') throw new HttpError(400, 'INVALID_BODY', '请求体必须为 JSON 对象');
    const orderId = String(body.orderId || '').trim();
    const action = String(body.action || '').trim();
    const note = body.note;
    const requestId = String(body.requestId || '').trim();
    if (!orderId) throw new HttpError(400, 'MISSING_ORDER_ID', '缺少 orderId');
    if (!FULFILL_ACTIONS.has(action)) throw new HttpError(400, 'INVALID_ACTION', `不支持的 action：${action}`);
    if (typeof note !== 'string') throw new HttpError(400, 'INVALID_NOTE', 'note 必须为字符串');
    if (!requestId) throw new HttpError(400, 'MISSING_REQUEST_ID', '缺少 requestId');

    if (fulfillRequests.has(requestId)) {
      const prior = fulfillRequests.get(requestId);
      if (prior.orderId !== orderId || prior.action !== action) {
        throw new HttpError(409, 'REQUEST_ID_CONFLICT', 'requestId 已被不同请求使用');
      }
      return prior.response;
    }

    const order = getOrderOr404(orderId);
    const at = new Date().toISOString();
    let response;

    if (action === 'confirm_paid') {
      if (order.status === 'CLOSED' || order.status === 'REFUNDED') {
        throw new HttpError(409, 'ORDER_NOT_CONFIRMABLE', `订单状态 ${order.status} 不可登记到账`);
      }
      if (order.status !== 'PENDING' && order.fulfillmentStatus !== 'UNPAID') {
        throw new HttpError(409, 'ALREADY_CONFIRMED', '订单已登记到账');
      }
      const trimmedNote = note.trim();
      if (!trimmedNote) throw new HttpError(400, 'MISSING_PAYMENT_NOTE', 'confirm_paid 必须提供非空凭据说明 note');
      const fromNote = parseConfirmNote(note);
      const rawReceived = pickField(body, ['receivedAmount', 'paidAmount', 'actualAmount', 'received', 'amount']) ?? fromNote.receivedRaw;
      if (rawReceived === undefined || rawReceived === null || rawReceived === '') {
        throw new HttpError(400, 'MISSING_RECEIVED_AMOUNT', 'confirm_paid 必须提供实收金额 receivedAmount');
      }
      const receivedCents = parseYuanToCents(rawReceived);
      if (receivedCents === null || receivedCents <= 0) {
        throw new HttpError(400, 'INVALID_RECEIVED_AMOUNT', 'receivedAmount 必须为大于 0 且最多两位小数的金额（元）');
      }
      const expectedCents = Math.round(order.amount * 100);
      if (receivedCents !== expectedCents) {
        throw new HttpError(409, 'RECEIVED_AMOUNT_MISMATCH', '实收金额与订单应收不一致，禁止核款');
      }
      const rawChannel = pickField(body, ['channel', 'payChannel', 'paymentChannel', 'method', 'paymentMethod']) ?? fromNote.channel;
      const channel = typeof rawChannel === 'string' ? rawChannel.trim() : '';
      if (!channel) throw new HttpError(400, 'MISSING_PAYMENT_CHANNEL', 'confirm_paid 必须提供收款渠道 channel');
      const rawReference = pickField(body, ['reference', 'referenceNo', 'paymentReference', 'tradeNo', 'transactionNo', 'flowNo']) ?? fromNote.reference;
      const reference = typeof rawReference === 'string' ? rawReference.trim() : '';
      if (!reference) throw new HttpError(400, 'MISSING_PAYMENT_REFERENCE', 'confirm_paid 必须提供可追溯的支付流水号 reference');
      for (const other of orders.values()) {
        if (other.orderId !== orderId && other.tradeNo === reference) {
          throw new HttpError(409, 'PAYMENT_REFERENCE_DUPLICATE', `支付流水号已被订单 ${other.orderId} 使用`);
        }
      }
      order.status = 'PAID';
      order.fulfillmentStatus = 'CONFIRMED_PAID';
      order.paidAt = at;
      order.paidNote = note;
      order.paidAmount = round2(receivedCents / 100);
      order.tradeNo = reference;
      order.paidChannel = channel;
      order.paidReference = reference;
      response = {
        ok: true,
        orderId,
        action,
        status: order.status,
        fulfillmentStatus: order.fulfillmentStatus,
        paidAmount: order.paidAmount,
        tradeNo: order.tradeNo,
        paymentChannel: channel,
      };
    } else if (action === 'start') {
      if (order.status !== 'PAID') {
        throw new HttpError(409, 'PAYMENT_NOT_CONFIRMED', '未核对到账，禁止分派代充');
      }
      if (order.fulfillmentStatus !== 'CONFIRMED_PAID') {
        throw new HttpError(409, 'INVALID_TRANSITION', `当前履约状态 ${order.fulfillmentStatus} 不可分派代充`);
      }
      order.fulfillmentStatus = 'IN_PROGRESS';
      order.startedAt = at;
      order.startNote = note;
      response = { ok: true, orderId, action, status: order.status, fulfillmentStatus: order.fulfillmentStatus };
    } else if (action === 'complete') {
      if (order.status !== 'PAID' || order.fulfillmentStatus !== 'IN_PROGRESS') {
        throw new HttpError(409, 'NOT_STARTED', '未分派代充或已完工，不可登记完工回执');
      }
      order.fulfillmentStatus = 'COMPLETED';
      order.completedAt = at;
      order.completeNote = note;
      response = { ok: true, orderId, action, status: order.status, fulfillmentStatus: order.fulfillmentStatus };
    } else if (action === 'after_sale') {
      if (order.status === 'PENDING' || order.fulfillmentStatus === 'UNPAID') {
        throw new HttpError(409, 'ORDER_NOT_PAID', '未付款订单不能登记售后');
      }
      order.fulfillmentStatus = 'AFTER_SALE';
      order.afterSales.push({ note, at, requestId });
      response = { ok: true, orderId, action, status: order.status, fulfillmentStatus: order.fulfillmentStatus };
    }

    fulfillRequests.set(requestId, { orderId, action, response });
    return response;
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let parsedBody = null;
      const url = new URL(req.url, 'http://127.0.0.1');
      const pathname = url.pathname;
      const method = req.method || 'GET';
      let status = 200;
      let payload;

      const respond = (code, body) => {
        status = code;
        payload = body;
        res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(body));
      };
      const fail = (error) => {
        if (error instanceof HttpError) {
          respond(error.status, { error: { code: error.code, message: error.message } });
        } else {
          respond(500, { error: { code: 'INTERNAL_ERROR', message: error?.message || 'internal error' } });
        }
      };
      const requireAdmin = () => {
        const expected = `Bearer ${adminToken}`;
        if (req.headers.authorization !== expected) {
          throw new HttpError(401, 'UNAUTHORIZED', '管理员令牌无效或缺失');
        }
      };
      const readJson = () => {
        if (!rawBody.trim()) return {};
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          throw new HttpError(400, 'INVALID_JSON', '请求体不是合法 JSON');
        }
        if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
          throw new HttpError(400, 'INVALID_BODY', '请求体必须为 JSON 对象');
        }
        return parsedBody;
      };

      try {
        if (method === 'POST' && pathname === '/api/store/manual') {
          respond(200, createManualOrder(readJson()));
        } else if (method === 'POST' && pathname === '/api/store/lookup') {
          const body = readJson();
          const order = getOrderOr404(body.orderId);
          if (!body.queryToken || body.queryToken !== order.queryToken) {
            throw new HttpError(403, 'INVALID_QUERY_TOKEN', '查询凭证无效');
          }
          respond(200, {
            orderId: order.orderId,
            skuId: order.skuId,
            quantity: order.quantity,
            amount: order.amount,
            status: order.status,
            fulfillmentStatus: order.fulfillmentStatus,
            expiresAt: order.expiresAt,
          });
        } else if (method === 'POST' && pathname === '/api/store/member') {
          const body = readJson();
          const order = getOrderOr404(body.orderId);
          if (body.queryToken !== undefined && body.queryToken !== null) {
            if (body.queryToken !== order.queryToken) throw new HttpError(403, 'INVALID_QUERY_TOKEN', '查询凭证无效');
          } else if (body.memberProof !== undefined && body.memberProof !== null) {
            if (body.memberProof !== order.memberProof) throw new HttpError(403, 'INVALID_MEMBER_PROOF', '会员凭证无效');
          } else {
            throw new HttpError(400, 'MISSING_PROOF', '缺少 queryToken 或 memberProof');
          }
          const active = order.fulfillmentStatus === 'COMPLETED' || order.fulfillmentStatus === 'AFTER_SALE';
          respond(200, {
            active,
            expiresAt: active
              ? new Date(new Date(order.createdAt).getTime() + 365 * 24 * 3600 * 1000).toISOString()
              : null,
          });
        } else if (method === 'POST' && pathname === '/api/admin/orders') {
          requireAdmin();
          const body = readJson();
          const all = [...orders.values()].sort((a, b) => a.seq - b.seq);
          let filtered = all;
          if (body.orderId) {
            const target = String(body.orderId);
            filtered = filtered.filter((o) => o.orderId === target);
          }
          if (body.status) {
            const target = String(body.status);
            filtered = filtered.filter((o) => o.status === target);
          }
          const offset = body.cursor ? Number.parseInt(String(body.cursor), 10) : 0;
          const start = Number.isInteger(offset) && offset >= 0 ? offset : 0;
          const page = filtered.slice(start, start + pageSize);
          const nextOffset = start + page.length;
          const result = { orders: page.map(adminView) };
          if (nextOffset < filtered.length) result.nextCursor = String(nextOffset);
          respond(200, result);
        } else if (method === 'POST' && pathname === '/api/admin/fulfill') {
          requireAdmin();
          respond(200, handleFulfill(readJson()));
        } else if (method === 'GET' && pathname === '/api/admin/orders/refund-query') {
          requireAdmin();
          const orderNo = url.searchParams.get('orderNo') || '';
          const outRequestNo = url.searchParams.get('outRequestNo') || '';
          if (!orderNo) throw new HttpError(400, 'MISSING_ORDER_NO', '缺少 orderNo');
          if (!outRequestNo) throw new HttpError(400, 'MISSING_OUT_REQUEST_NO', '缺少 outRequestNo');
          const order = getOrderOr404(orderNo);
          const refund = refunds.get(`${orderNo}:${outRequestNo}`);
          if (!refund) {
            respond(200, {
              ok: true,
              orderNo,
              outRequestNo,
              found: false,
              refundStatus: 'NOT_FOUND',
              mode: 'demo',
              orderStatus: order.status,
            });
          } else {
            respond(200, {
              ok: true,
              orderNo,
              outRequestNo,
              found: true,
              refundStatus: refund.refundStatus,
              refundAmount: Number(refund.amount).toFixed(2),
              refundFee: Number(refund.amount).toFixed(2),
              totalAmount: Number(order.amount).toFixed(2),
              tradeNo: refund.tradeNo || `MOCKTRADE${order.seq}`,
              mode: 'demo',
              orderStatus: order.status,
            });
          }
        } else if (method === 'POST' && pathname === '/api/admin/stock/import') {
          requireAdmin();
          const body = readJson();
          const skuId = String(body.skuId || '').trim();
          if (!skuId) throw new HttpError(400, 'INVALID_SKU', '缺少 skuId');
          const codes = Array.isArray(body.codes) ? body.codes : typeof body.codes === 'string' ? body.codes.split(/\r?\n/) : null;
          if (!codes) throw new HttpError(400, 'INVALID_CODES', 'codes 必须为数组或文本');
          const existing = new Set(stock.get(skuId) || []);
          let added = 0;
          let duplicates = 0;
          for (const raw of codes) {
            const code = String(raw || '').trim();
            if (!code) continue;
            if (existing.has(code)) {
              duplicates += 1;
              continue;
            }
            existing.add(code);
            added += 1;
          }
          const list = [...existing];
          stock.set(skuId, list);
          respond(200, { ok: true, skuId, added, duplicates, total: list.length });
        } else if (method === 'GET' && pathname === '/api/admin/stock/summary') {
          requireAdmin();
          const stocks = Object.entries(catalog).map(([skuId, item]) => {
            const remaining = (stock.get(skuId) || []).length;
            return {
              skuId,
              name: item.name,
              bizType: 'store',
              active: true,
              remaining,
              lowStock: remaining <= restockThreshold,
            };
          });
          for (const [skuId, list] of stock) {
            if (catalog[skuId]) continue;
            stocks.push({
              skuId,
              name: skuId,
              bizType: 'store',
              active: false,
              remaining: list.length,
              lowStock: list.length <= restockThreshold,
            });
          }
          respond(200, {
            ok: true,
            stocks,
            waitRestockOrders: [],
            restockThreshold,
            totals: {
              skuCount: stocks.length,
              totalCodes: stocks.reduce((s, x) => s + x.remaining, 0),
              waitRestockCount: 0,
            },
            updatedAt: new Date().toISOString(),
          });
        } else {
          throw new HttpError(404, 'NOT_FOUND', `接口不存在：${method} ${pathname}`);
        }
      } catch (error) {
        fail(error);
      }

      requestLog.push({
        method,
        path: pathname,
        query: url.search || '',
        body: parsedBody,
        status,
      });
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    adminToken,
    orders,
    stock,
    fulfillRequests,
    requestLog,
    createManualOrder,
    setRefund(orderId, outRequestNo, amount, refundStatus = 'REFUND_SUCCESS') {
      refunds.set(`${orderId}:${outRequestNo}`, { amount, refundStatus, tradeNo: `MOCKTRADE${orderId}` });
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
