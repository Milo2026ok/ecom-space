#!/usr/bin/env node
/**
 * 本地商家订单、供货与售后管理工具（CLI）
 * 用法：node tools/merchant-ops/cli.mjs <命令> [参数]
 * 默认只读：任何写入（本地状态或管理接口写操作）都必须显式追加 --confirm。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { normalizeSettings, evaluateProducts, formatMargin, MIN_MARGIN_PCT, MAX_MARGIN_PCT } from '../supplier-monitor/pricing.mjs';
import { createClient } from './lib/http.mjs';
import { loadState, resolveStatePath } from './lib/state.mjs';
import {
  planConfirmPaid,
  executeConfirmPaid,
  planStart,
  executeStart,
  planComplete,
  executeComplete,
  planAfterSale,
  executeAfterSale,
  executeRetryAfterSale,
  verifyRefund,
  recordRefundCheck,
  fetchOrdersPage,
  fetchAllOrders,
  fetchOrder,
  localOrderSummary,
} from './lib/orders.mjs';
import {
  readQuoteInput,
  quoteSettings,
  evaluateQuote,
  saveQuote,
  applyQuoteSettingsFromArgs,
  buildRestockPlan,
  planPurchaseCreate,
  executePurchaseCreate,
  planReceiptAdd,
  executeReceiptAdd,
  checkStockIn,
  executeStockInPost,
  reconcileCost,
  fetchServerSummary,
  saveServerStock,
  reconcileServerStock,
  planStockImport,
  executeStockImport,
  stockInventoryRows,
} from './lib/supply.mjs';
import {
  formatYuan,
  pad,
  parseMoneyArg,
  printTable,
  sanitizeText,
  toCents,
} from './lib/util.mjs';

const BOOLEAN_FLAGS = new Set(['confirm', 'all', 'json', 'record', 'help', 'from-restock', 'save']);
const MULTI_FLAGS = new Set(['item']);

export function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    let key;
    let value;
    const eq = token.indexOf('=');
    if (eq > 2) {
      key = token.slice(2, eq);
      value = token.slice(eq + 1);
    } else {
      key = token.slice(0, 2) === '--' ? token.slice(2) : token;
      if (BOOLEAN_FLAGS.has(key)) {
        value = true;
      } else {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) {
          throw new Error(`参数 --${key} 需要取值`);
        }
        value = next;
        i += 1;
      }
    }
    if (!key) throw new Error(`无法解析参数：${token}`);
    if (MULTI_FLAGS.has(key)) {
      if (!Array.isArray(flags[key])) flags[key] = [];
      flags[key].push(value);
    } else {
      flags[key] = value;
    }
  }
  return { positional, flags };
}

const HELP = `本地商家订单、供货与售后管理工具（tools/merchant-ops）

用法：
  node tools/merchant-ops/cli.mjs <命令> [选项]
  node tools/merchant-ops/cli.mjs --help

环境变量：
  PUBLIC_STORE_API_BASE   商店/管理接口地址（必填；不会读取主站 PUBLIC_PAYMENT_API_BASE）
  STORE_ADMIN_TOKEN       管理员令牌（或 ALIPAY_ADMIN_TOKEN；仅从环境变量读取，不落盘）
  STORE_OPS_STATE         本地状态文件路径（默认 tools/merchant-ops/runtime/state.json）
  STORE_OPS_OPERATOR      操作人标识（默认 local）

全局选项：
  --state <path>          指定本地状态文件
  --base-url <url>        临时覆盖 PUBLIC_STORE_API_BASE
  --json                  以 JSON 输出（适合脚本）
  --confirm               【写操作必须】显式确认后才会写本地状态或调用管理写接口
  --help                  显示帮助

订单（管理接口 /api/admin/orders、/api/admin/fulfill）：
  orders list [--status S] [--cursor C] [--order-id ID] [--all]     只读检索订单
  orders get <orderId>                                            只读查看订单与本地记录
  order confirm-paid <orderId> --received-amount N --method M --reference REF
        [--note TEXT] [--request-id ID] --confirm                 人工核对到账后登记；金额不符拒绝
  order start <orderId> --assignee NAME [--channel manual|api] [--note TEXT] [--confirm]
                                                                  分派代充（未核款禁止）
  order complete <orderId> --receipt REF [--note TEXT] [--confirm] 完工回执（未分派禁止）
  order after-sale <orderId> --type refund|resend|repair|other --reason TEXT
        [--amount N] [--refund-request-no NO] [--note TEXT] [--confirm]
  order retry <orderId> <ticketId> --confirm                       重试未确认结果的售后登记
  refund verify <orderId> --out-request-no NO [--amount N] [--ticket T] [--record --confirm]
                                                                  退款查验（只读；--record 才落本地）

商店只读查验（商店专用接口）：
  store lookup <orderId> --query-token TOKEN                      POST /api/store/lookup
  store member <orderId> (--query-token TOKEN | --member-proof P) POST /api/store/member

供货 / 库存 / 补货 / 对账（本地）：
  quote import <file> [--format auto|csv|json|text] [--target-margin 22] [--restock-threshold 5] [--confirm]
  quote show [--target-margin 22] [--restock-threshold 5]         只读查看报价与算价
  quote config [--target-margin 22] [--restock-threshold 5] --confirm
  restock plan [--format markdown|csv|json] [--output FILE --confirm]  生成补货采购清单
  purchase create --supplier NAME --ref REF (--item skuId:qty:unitCost ... | --from-restock)
        [--note TEXT] --confirm                                  人工采购登记（不自动下单）
  purchase list | purchase show <purchaseId>
  receipt add <purchaseId> --ref REF --sku SKU (--codes-file FILE | --qty N)
        [--unit-cost N] [--note TEXT] --confirm                  验收回执 + 卡密去重
  receipt list | receipt show <receiptId>
  stock-in check <receiptId>                                     只读入库核对
  stock-in post <receiptId> --confirm                            核对通过后入库
  reconcile cost [--purchase ID]                                 只读成本对账 / 库存估值
  stock list                                                     只读本地库存台账
  stock server-summary [--save --confirm]                       读取服务端库存汇总（可缓存快照）
  stock reconcile [--save --confirm]                             本地已入库/导入与服务端库存核对
  stock import [skuId] [--receipt ID] --confirm                  将已入库未导入卡密导入服务端库存
  audit tail [--limit 20]                                        查看本地审计记录

退出码：0 成功；1 校验/接口失败；2 需要 --confirm 确认（未执行任何写入）。
`;

function actorOf(flags) {
  return sanitizeText(flags.operator || process.env.STORE_OPS_OPERATOR || 'local', 60) || 'local';
}

function printJson(value) {
  console.log(JSON.stringify(value, null, 2));
}

function confirmationExit(flags, previewText) {
  if (previewText) console.log(previewText);
  console.log('\n[未执行] 这是写操作；当前为只读预览，未写入本地状态、未调用写接口。');
  console.log('确认无误后请追加 --confirm 重新执行。');
  void flags;
  return 2;
}

function orderLine(o) {
  return `${o.orderId}  状态 ${o.status || '-'}  履约 ${o.fulfillmentStatus || '-'}  SKU ${o.skuId || '-'} x${o.quantity}  应付 ${formatYuan(o.amount)}`;
}

function renderLocalOrder(state, orderId) {
  const local = localOrderSummary(state, orderId);
  if (!local) return '本地记录：暂无';
  const lines = ['本地记录：'];
  if (local.paymentCheck) {
    const pc = local.paymentCheck;
    lines.push(`  到账核对：已核对 ${formatYuan(pc.receivedAmount)}，渠道 ${pc.method}，凭证 ${pc.reference}，时间 ${pc.checkedAt}`);
  } else {
    lines.push('  到账核对：未登记');
  }
  const f = local.fulfillment;
  lines.push(
    `  履约：${f.status}${f.assignee ? `，执行人 ${f.assignee}（${f.channel || '-'}）` : ''}${f.receiptRef ? `，回执 ${f.receiptRef}` : ''}`
  );
  for (const t of local.afterSales) {
    lines.push(
      `  售后：${t.ticketId} [${t.type}] ${t.reason}（${t.status}${t.refundAmount ? `，${formatYuan(t.refundAmount)}` : ''}${t.outRequestNo ? `，退款单 ${t.outRequestNo}` : ''}）`
    );
    if (t.refundVerify) lines.push(`    退款查验：${t.refundVerify.verdict}（${t.refundVerify.refundStatus}）`);
  }
  for (const c of local.refundChecks) {
    lines.push(`  退款查验：${c.outRequestNo} ${c.verdict}（${c.refundStatus}）`);
  }
  return lines.join('\n');
}

function printQuoteEvaluation(evaluated, settings) {
  const rows = evaluated.items.map((it) => [
    it.skuId,
    it.name.slice(0, 18),
    formatYuan(it.cost),
    formatYuan(it.memberPrice),
    formatMargin(it.memberMarginPct),
    it.upstreamStock === null ? '-' : String(it.upstreamStock),
    it.localStock === null ? '-' : String(it.localStock),
    it.stockStatus,
    it.needRestock ? String(it.suggestedRestockQty) : '-',
  ]);
  console.log(
    printTable(['SKU', '名称', '进货价', '会员价', '毛利率', '上游库存', '本地库存', '库存状态', '建议补货'], rows)
  );
  console.log(
    `目标毛利率 ${settings.targetMarginPct}%（范围 ${MIN_MARGIN_PCT}%-${MAX_MARGIN_PCT}%），补货阈值 ${settings.restockThreshold}；共 ${evaluated.summary.total} 个 SKU，需补货 ${evaluated.summary.needRestock}，缺货 ${evaluated.summary.outOfStock}，低于红线 ${evaluated.summary.belowFloor}，预计补货成本 ${formatYuan(evaluated.summary.totalEstimatedRestockCost)}`
  );
  const alerts = evaluated.items.flatMap((it) => (it.alerts || []).map((a) => `[${it.skuId}] ${a.message}`));
  for (const a of alerts) console.log(`  提醒：${a}`);
}

function printChecks(checks) {
  for (const c of checks) console.log(`  [${c.level}] ${c.message}`);
}

function writeTextFile(outputPath, content) {
  const resolved = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, content, 'utf8');
  return resolved;
}

/* --------------------------------- 主流程 --------------------------------- */

export async function run(argv) {
  const { positional, flags } = parseArgs(argv);
  if (flags.help || positional.length === 0) {
    console.log(HELP);
    return 0;
  }
  const cmd = positional[0];
  const sub = positional[1];
  const rest = positional.slice(2);
  const statePath = resolveStatePath(flags.state);
  const state = loadState(statePath);
  const actor = actorOf(flags);
  let clientCache = null;
  const client = () => {
    if (!clientCache) clientCache = createClient({ baseUrl: flags['base-url'] });
    return clientCache;
  };

  /* ------------------------------- 订单只读 ------------------------------- */
  if (cmd === 'orders' && sub === 'list') {
    const query = { status: flags.status, cursor: flags.cursor, orderId: flags['order-id'] };
    let orders;
    let nextCursor = null;
    if (flags.all) {
      orders = await fetchAllOrders(client(), query);
    } else {
      const page = await fetchOrdersPage(client(), query);
      orders = page.orders;
      nextCursor = page.nextCursor;
    }
    if (flags.json) {
      printJson({ orders, nextCursor });
      return 0;
    }
    if (orders.length === 0) console.log('未找到订单。');
    else
      console.log(
        printTable(
          ['订单号', '状态', '履约状态', 'SKU', '数量', '金额', '到期'],
          orders.map((o) => [
            o.orderId,
            o.status || '-',
            o.fulfillmentStatus || '-',
            o.skuId || '-',
            String(o.quantity),
            formatYuan(o.amount),
            o.expiresAt || '-',
          ])
        )
      );
    if (nextCursor && !flags.all) console.log(`\n还有更多：使用 --cursor ${nextCursor} 继续，或 --all 全部拉取。`);
    return 0;
  }

  if (cmd === 'orders' && (sub === 'get' || sub === 'show')) {
    const orderId = sanitizeText(rest[0] || flags['order-id'], 64);
    if (!orderId) throw new Error('缺少 orderId');
    const order = await fetchOrder(client(), orderId);
    if (!order) throw new Error(`管理接口未找到订单：${orderId}`);
    if (flags.json) {
      printJson({ order, local: localOrderSummary(state, orderId) });
      return 0;
    }
    console.log(`订单：${order.orderId}`);
    console.log(`  SKU：${order.skuId || '-'} x${order.quantity}  应付：${formatYuan(order.amount)}`);
    console.log(`  状态：${order.status || '-'}  履约状态：${order.fulfillmentStatus || '-'}${order.expiresAt ? `  到期：${order.expiresAt}` : ''}`);
    console.log(renderLocalOrder(state, orderId));
    return 0;
  }

  /* ------------------------------- 商店只读 ------------------------------- */
  if (cmd === 'store' && sub === 'lookup') {
    const orderId = sanitizeText(rest[0], 64);
    if (!orderId) throw new Error('缺少 orderId');
    const queryToken = flags['query-token'];
    if (!queryToken) throw new Error('必须提供 --query-token');
    const res = await client().storePost('/api/store/lookup', { orderId, queryToken });
    if (flags.json) {
      printJson(res);
      return 0;
    }
    console.log(`订单 ${res.orderId}：SKU ${res.skuId} x${res.quantity}，金额 ${formatYuan(res.amount)}`);
    console.log(`  状态：${res.status}  履约状态：${res.fulfillmentStatus}${res.expiresAt ? `  到期：${res.expiresAt}` : ''}`);
    return 0;
  }

  if (cmd === 'store' && sub === 'member') {
    const orderId = sanitizeText(rest[0], 64);
    if (!orderId) throw new Error('缺少 orderId');
    const queryToken = flags['query-token'];
    const memberProof = flags['member-proof'];
    if (Boolean(queryToken) === Boolean(memberProof)) {
      throw new Error('必须且只能提供 --query-token（年卡）或 --member-proof（会员购）之一');
    }
    const body = queryToken ? { orderId, queryToken } : { orderId, memberProof };
    const res = await client().storePost('/api/store/member', body);
    if (flags.json) {
      printJson(res);
      return 0;
    }
    console.log(`订单 ${res.orderId || orderId} 会员资格：${res.active ? '有效' : '无效'}${res.expiresAt ? `，到期 ${res.expiresAt}` : ''}`);
    return 0;
  }

  /* ------------------------------ 订单写操作 ------------------------------ */
  if (cmd === 'order' && sub === 'confirm-paid') {
    const orderId = sanitizeText(rest[0], 64);
    if (!orderId) throw new Error('缺少 orderId');
    if (!flags.confirm) {
      const plan = await planConfirmPaid({ client: client(), state, args: flags, orderId });
      const lines = [
        '【预览】核对到账登记',
        `  订单：${plan.order.orderId}，应付 ${formatYuan(plan.order.amount)}（${plan.order.status}）`,
        `  实收：${formatYuan(plan.receivedCents / 100)}，渠道 ${plan.method}，凭证 ${plan.reference}`,
        plan.alreadyDone ? '  该订单已完成到账核对登记，无需重复。' : `  将调用 /api/admin/fulfill action=confirm_paid，requestId=${plan.requestId}`,
      ];
      return confirmationExit(flags, lines.join('\n'));
    }
    const result = await executeConfirmPaid({ client: client(), state, statePath, actor, args: flags, orderId });
    if (flags.json) printJson(result);
    else console.log(result.message);
    return 0;
  }

  if (cmd === 'order' && sub === 'start') {
    const orderId = sanitizeText(rest[0], 64);
    if (!orderId) throw new Error('缺少 orderId');
    if (!flags.confirm) {
      const plan = await planStart({ client: client(), state, args: flags, orderId });
      const lines = [
        '【预览】分派代充',
        `  订单：${plan.order.orderId}（${plan.order.status} / ${plan.order.fulfillmentStatus || '-'}），应付 ${formatYuan(plan.order.amount)}`,
        plan.alreadyDone
          ? `  已处于 ${plan.previous.status} 状态，不会重复分派。`
          : `  执行人：${plan.assignee}，渠道：${plan.channel}，requestId=${plan.requestId}`,
      ];
      return confirmationExit(flags, lines.join('\n'));
    }
    const result = await executeStart({ client: client(), state, statePath, actor, args: flags, orderId });
    if (flags.json) printJson(result);
    else console.log(result.message);
    return 0;
  }

  if (cmd === 'order' && sub === 'complete') {
    const orderId = sanitizeText(rest[0], 64);
    if (!orderId) throw new Error('缺少 orderId');
    if (!flags.confirm) {
      const plan = await planComplete({ client: client(), state, args: flags, orderId });
      const lines = [
        '【预览】完工回执',
        `  订单：${plan.order.orderId}（${plan.order.status} / ${plan.order.fulfillmentStatus || '-'}）`,
        plan.alreadyDone
          ? `  已登记完工回执（${plan.previous.receiptRef || '-'}），无需重复。`
          : `  回执：${plan.receiptRef}，requestId=${plan.requestId}`,
      ];
      return confirmationExit(flags, lines.join('\n'));
    }
    const result = await executeComplete({ client: client(), state, statePath, actor, args: flags, orderId });
    if (flags.json) printJson(result);
    else console.log(result.message);
    return 0;
  }

  if (cmd === 'order' && sub === 'after-sale') {
    const orderId = sanitizeText(rest[0], 64);
    if (!orderId) throw new Error('缺少 orderId');
    if (!flags.confirm) {
      const plan = await planAfterSale({ client: client(), state, args: flags, orderId });
      const lines = [
        '【预览】售后记录',
        `  订单：${plan.order.orderId}，类型 ${plan.type}，原因：${plan.reason}`,
        `  金额：${plan.refundAmount !== undefined ? formatYuan(plan.refundAmount) : '-'}，退款单号：${plan.outRequestNo || '-'}`,
        '  将调用 /api/admin/fulfill action=after_sale。',
      ];
      return confirmationExit(flags, lines.join('\n'));
    }
    const result = await executeAfterSale({ client: client(), state, statePath, actor, args: flags, orderId });
    if (flags.json) printJson(result);
    else console.log(result.message);
    return 0;
  }

  if (cmd === 'order' && sub === 'retry') {
    const orderId = sanitizeText(rest[0], 64);
    const ticketId = sanitizeText(rest[1], 80);
    if (!orderId || !ticketId) throw new Error('用法：order retry <orderId> <ticketId> --confirm');
    if (!flags.confirm) {
      const rec = state.orders?.[orderId];
      const ticket = rec?.afterSales?.find((t) => t.ticketId === ticketId);
      if (!ticket) throw new Error(`本地没有售后工单：${ticketId}`);
      return confirmationExit(
        flags,
        `【预览】将使用原 requestId=${ticket.requestId} 重试售后工单 ${ticketId}（当前状态 ${ticket.status}）`
      );
    }
    const result = await executeRetryAfterSale({ client: client(), state, statePath, actor, orderId, ticketId });
    if (flags.json) printJson(result);
    else console.log(result.message);
    return 0;
  }

  /* -------------------------------- 退款查验 -------------------------------- */
  if (cmd === 'refund' && (sub === 'verify' || sub === 'check')) {
    const orderId = sanitizeText(rest[0], 64);
    if (!orderId) throw new Error('缺少 orderId');
    const result = await verifyRefund({ client: client(), state, args: flags, orderId });
    if (flags.json && !flags.record) {
      const { query, orderSnapshot, ...restResult } = result;
      void query;
      void orderSnapshot;
      printJson(restResult);
      return 0;
    }
    console.log(`退款查验：订单 ${result.orderId}，退款请求号 ${result.outRequestNo}`);
    console.log(`  查到记录：${result.found ? '是' : '否'}  退款状态：${result.refundStatus}  订单状态：${result.orderStatus}`);
    console.log(
      `  退款金额：${result.refundAmount === null ? '-' : formatYuan(result.refundAmount)}  订单金额：${result.totalAmount === null ? '-' : formatYuan(result.totalAmount)}${result.tradeNo ? `  支付宝交易号：${result.tradeNo}` : ''}`
    );
    printChecks(result.checks);
    if (flags.record) {
      const lines = [`【预览】将把本次退款查验结果写入本地订单 ${orderId} 的售后/查验记录（判定 ${result.amountMatches === false ? 'AMOUNT_MISMATCH' : result.succeeded ? 'REFUND_CONFIRMED' : result.found ? 'PROCESSING' : 'NOT_FOUND'}）。`];
      if (!flags.confirm) return confirmationExit(flags, lines.join('\n'));
      const recorded = recordRefundCheck({ state, statePath, actor, args: flags, orderId, result });
      console.log(
        `已记录退款查验：${recorded.checkRecord.verdict}${recorded.ticket ? `（关联售后工单 ${recorded.ticket.ticketId}）` : ''}`
      );
      if (flags.json) printJson({ result: { ...result, query: undefined, orderSnapshot: undefined }, recorded });
    }
    return 0;
  }

  /* -------------------------------- 报价管理 -------------------------------- */
  if (cmd === 'quote' && sub === 'import') {
    const file = rest[0] || flags.file;
    if (!file) throw new Error('用法：quote import <file> [--confirm]');
    const { resolved, parsed } = readQuoteInput(file, flags.format || 'auto');
    const settings = normalizeSettings({
      targetMarginPct: flags['target-margin'],
      restockThreshold: flags['restock-threshold'],
    });
    const evaluated = evaluateProducts(parsed.items, settings);
    console.log(`解析到 ${parsed.items.length} 个 SKU（格式 ${parsed.format}，来源 ${path.basename(resolved)}）`);
    for (const w of parsed.warnings || []) console.log(`  提醒：${w}`);
    printQuoteEvaluation(evaluated, settings);
    if (!flags.confirm) return confirmationExit(flags, '【预览】将把供应报价保存到本地状态（不会推送任何线上目录）。');
    const quote = saveQuote({ state, statePath, actor, parsed, resolved, settings });
    if (flags.json) printJson({ saved: true, quote, summary: evaluated.summary });
    else console.log(`已保存供应报价：${quote.items.length} 个 SKU（${quote.sourceFile}）。`);
    return 0;
  }

  if (cmd === 'quote' && (sub === 'show' || sub === 'list')) {
    const evaluated = evaluateQuote(state, flags);
    const settings = quoteSettings(state, flags);
    if (flags.json) {
      printJson({ quote: state.quote, settings, summary: evaluated.summary, items: evaluated.items });
      return 0;
    }
    console.log(`当前供应报价：${state.quote.sourceFile}，导入时间 ${state.quote.importedAt}`);
    printQuoteEvaluation(evaluated, settings);
    return 0;
  }

  if (cmd === 'quote' && sub === 'config') {
    if (!state.quote) throw new Error('本地尚未导入供应报价');
    const next = normalizeSettings({
      targetMarginPct: flags['target-margin'] !== undefined ? flags['target-margin'] : state.quote.settings.targetMarginPct,
      restockThreshold: flags['restock-threshold'] !== undefined ? flags['restock-threshold'] : state.quote.settings.restockThreshold,
    });
    if (!flags.confirm) {
      return confirmationExit(
        flags,
        `【预览】报价参数将改为：目标毛利率 ${next.targetMarginPct}%，补货阈值 ${next.restockThreshold}`
      );
    }
    const applied = applyQuoteSettingsFromArgs({ state, statePath, actor, args: flags });
    if (flags.json) printJson(applied);
    else console.log(`已更新报价参数：目标毛利率 ${applied.targetMarginPct}%，补货阈值 ${applied.restockThreshold}`);
    return 0;
  }

  /* -------------------------------- 补货清单 -------------------------------- */
  if (cmd === 'restock' && sub === 'plan') {
    const plan = buildRestockPlan(state, flags);
    const format = String(flags.format || (flags.json ? 'json' : 'markdown')).toLowerCase();
    let output;
    if (format === 'json') {
      output = `${JSON.stringify({ settings: plan.settings, summary: plan.summary, generatedAt: plan.generatedAt, items: plan.needRestock }, null, 2)}\n`;
    } else if (format === 'csv') {
      output = plan.csv;
    } else if (format === 'markdown' || format === 'md') {
      output = plan.markdown;
    } else {
      throw new Error('--format 仅支持 markdown / csv / json');
    }
    if (flags.output) {
      if (!flags.confirm) {
        return confirmationExit(flags, `【预览】将把补货清单（${format}，${plan.needRestock.length} 个待补货 SKU）写入：${path.resolve(flags.output)}`);
      }
      const saved = writeTextFile(flags.output, output);
      console.log(`补货清单已写入：${saved}（${plan.needRestock.length} 个待补货 SKU）`);
      return 0;
    }
    process.stdout.write(output);
    return 0;
  }

  /* -------------------------------- 人工采购 -------------------------------- */
  if (cmd === 'purchase' && sub === 'create') {
    if (!flags.confirm) {
      const plan = planPurchaseCreate({ state, args: flags });
      const lines = [
        '【预览】人工采购登记',
        `  供应商：${plan.supplier}，采购单号：${plan.supplierOrderRef}`,
        ...plan.items.map((it) => `  - ${it.skuId} x${it.qty} @ ${formatYuan(it.unitCost)} = ${formatYuan(it.expectedTotal)}`),
        `  预计采购成本：${formatYuan(plan.expectedTotal)}`,
      ];
      return confirmationExit(flags, lines.join('\n'));
    }
    const purchase = executePurchaseCreate({ state, statePath, actor, args: flags });
    if (flags.json) printJson(purchase);
    else {
      console.log(`已登记人工采购单 ${purchase.purchaseId}：${purchase.supplier} / ${purchase.supplierOrderRef}，预计成本 ${formatYuan(purchase.expectedTotal)}`);
      for (const it of purchase.items) console.log(`  - ${it.skuId} x${it.qty} @ ${formatYuan(it.unitCost)}`);
      console.log('下一步：收到人工回执后执行 receipt add <purchaseId> --ref <回执号> --sku <SKU> --codes-file <文件> --confirm');
    }
    return 0;
  }

  if (cmd === 'purchase' && (sub === 'list' || sub === 'show')) {
    const purchases = Object.values(state.purchases || {});
    if (sub === 'show') {
      const pid = rest[0];
      if (!pid) throw new Error('缺少 purchaseId');
      const p = state.purchases[pid];
      if (!p) throw new Error(`本地没有采购单：${pid}`);
      if (flags.json) {
        printJson({ purchase: p, receipts: (p.receipts || []).map((id) => state.receipts[id]).filter(Boolean) });
        return 0;
      }
      console.log(`采购单 ${p.purchaseId}：${p.supplier} / ${p.supplierOrderRef}，状态 ${p.status}，预计 ${formatYuan(p.expectedTotal)}`);
      for (const it of p.items) console.log(`  - ${it.skuId} ${it.name} x${it.qty} @ ${formatYuan(it.unitCost)} = ${formatYuan(it.expectedTotal)}（报价成本 ${it.quotedCost === undefined ? '-' : formatYuan(it.quotedCost)}）`);
      for (const rid of p.receipts || []) {
        const r = state.receipts[rid];
        if (r) console.log(`  回执 ${r.receiptId}：SKU ${r.skuId}，验收 ${r.acceptedQty}/${r.receivedQty}（重复 ${r.duplicateCount}），实际单价 ${formatYuan(r.actualUnitCost)}，状态 ${r.status}`);
      }
      return 0;
    }
    if (flags.json) {
      printJson(purchases);
      return 0;
    }
    if (purchases.length === 0) {
      console.log('暂无人工采购单。');
      return 0;
    }
    console.log(
      printTable(
        ['采购单', '供应商', '人工单号', '状态', '预计成本', '回执数', '创建时间'],
        purchases.map((p) => [p.purchaseId, p.supplier, p.supplierOrderRef, p.status, formatYuan(p.expectedTotal), String((p.receipts || []).length), p.createdAt])
      )
    );
    return 0;
  }

  /* -------------------------------- 验收回执 -------------------------------- */
  if (cmd === 'receipt' && sub === 'add') {
    const purchaseId = sanitizeText(rest[0], 80);
    if (!purchaseId) throw new Error('用法：receipt add <purchaseId> --ref REF --sku SKU (--codes-file FILE | --qty N) --confirm');
    if (!flags.confirm) {
      const plan = planReceiptAdd({ state, args: flags, purchaseId });
      const lines = [
        '【预览】验收回执（重复卡密将在验收环节自动剔除，不入库）',
        `  采购单：${purchaseId}，SKU：${plan.skuId}，回执号：${plan.ref}`,
        `  模式：${plan.mode}，待收 ${plan.expectedQty}，来货 ${plan.receivedQty}，验收通过 ${plan.acceptedQty}，剔除重复 ${plan.duplicateCount}`,
        plan.duplicateCount > 0 ? `  重复卡密（脱敏）：${plan.duplicateMasks.join(', ')}` : '  重复卡密：无',
        `  实际单价 ${formatYuan(plan.actualUnitCost)}（采购单价 ${formatYuan(plan.poUnitCost)}），实际成本 ${formatYuan(plan.actualTotal)}`,
      ];
      return confirmationExit(flags, lines.join('\n'));
    }
    const receipt = executeReceiptAdd({ state, statePath, actor, args: flags, purchaseId });
    if (flags.json) {
      const { codeHashes, codeMasks, ...safe } = receipt;
      void codeHashes;
      void codeMasks;
      printJson(safe);
    } else {
      console.log(
        `已登记验收回执 ${receipt.receiptId}：${receipt.skuId}，待收 ${receipt.expectedQty}，来货 ${receipt.receivedQty}，验收通过 ${receipt.acceptedQty}，剔除重复 ${receipt.duplicateCount}`
      );
      if (receipt.duplicateCount > 0) console.log(`  重复卡密（脱敏）：${(receipt.duplicateMasks || []).join(', ')}`);
      console.log(`  实际单价 ${formatYuan(receipt.actualUnitCost)}，实际成本 ${formatYuan(receipt.actualTotal)}；下一步：stock-in check ${receipt.receiptId}`);
    }
    return 0;
  }

  if (cmd === 'receipt' && (sub === 'list' || sub === 'show')) {
    const receipts = Object.values(state.receipts || {});
    if (sub === 'show') {
      const rid = rest[0];
      if (!rid) throw new Error('缺少 receiptId');
      const r = state.receipts[rid];
      if (!r) throw new Error(`本地没有验收回执：${rid}`);
      if (flags.json) {
        const { codeHashes, codeMasks, ...safe } = r;
        void codeHashes;
        void codeMasks;
        printJson(safe);
        return 0;
      }
      console.log(`验收回执 ${r.receiptId}：采购单 ${r.purchaseId}，SKU ${r.skuId}，回执号 ${r.ref}，状态 ${r.status}`);
      console.log(`  待收 ${r.expectedQty}，来货 ${r.receivedQty}，验收通过 ${r.acceptedQty}，剔除重复 ${r.duplicateCount}`);
      console.log(`  实际单价 ${formatYuan(r.actualUnitCost)}，实际成本 ${formatYuan(r.actualTotal)}${r.duplicateMasks?.length ? `；重复样本 ${r.duplicateMasks.join(', ')}` : ''}`);
      return 0;
    }
    if (flags.json) {
      printJson(receipts.map(({ codeHashes, codeMasks, ...safe }) => safe));
      return 0;
    }
    if (receipts.length === 0) {
      console.log('暂无验收回执。');
      return 0;
    }
    console.log(
      printTable(
        ['回执', '采购单', 'SKU', '来货', '验收', '重复', '实际单价', '成本', '状态'],
        receipts.map((r) => [r.receiptId, r.purchaseId, r.skuId, String(r.receivedQty), String(r.acceptedQty), String(r.duplicateCount), formatYuan(r.actualUnitCost), formatYuan(r.actualTotal), r.status])
      )
    );
    return 0;
  }

  /* ------------------------------ 入库核对与入库 ------------------------------ */
  if (cmd === 'stock-in' && sub === 'check') {
    const rid = rest[0];
    if (!rid) throw new Error('缺少 receiptId');
    const check = checkStockIn(state, rid);
    if (flags.json) {
      printJson({ ok: check.ok, receiptId: rid, checks: check.checks });
      return check.ok ? 0 : 1;
    }
    console.log(`入库核对：${rid} → ${check.ok ? '通过' : '未通过'}`);
    printChecks(check.checks);
    return check.ok ? 0 : 1;
  }

  if (cmd === 'stock-in' && sub === 'post') {
    const rid = rest[0];
    if (!rid) throw new Error('缺少 receiptId');
    const check = checkStockIn(state, rid);
    if (!flags.confirm) {
      const lines = [`【预览】入库核对：${rid} → ${check.ok ? '通过' : '未通过'}`, ...check.checks.map((c) => `  [${c.level}] ${c.message}`)];
      if (!check.ok) throw new Error(`入库核对未通过：${check.checks.filter((c) => c.level === 'FAIL').map((c) => c.message).join('；')}`);
      return confirmationExit(flags, lines.join('\n'));
    }
    const result = executeStockInPost({ state, statePath, actor, args: flags, receiptId: rid });
    if (flags.json) printJson({ receiptId: rid, status: result.receipt.status, stockedInQty: result.receipt.stockedInQty, purchaseStatus: result.purchaseStatus });
    else console.log(`已入库：回执 ${rid}，SKU ${result.receipt.skuId}，数量 ${result.receipt.stockedInQty}，成本 ${formatYuan(result.receipt.actualTotal)}；采购单状态 ${result.purchaseStatus || '-'}`);
    return 0;
  }

  /* -------------------------------- 成本对账 -------------------------------- */
  if (cmd === 'reconcile' && sub === 'cost') {
    const report = reconcileCost(state, { purchaseId: flags.purchase });
    if (flags.json) {
      printJson({ ...report, quoteEvaluated: undefined });
      return 0;
    }
    if (report.purchases.length === 0) {
      console.log('暂无采购单可对账（可先执行 purchase create）。');
    }
    for (const p of report.purchases) {
      console.log(`采购单 ${p.purchaseId}（${p.supplier} / ${p.supplierOrderRef}，${p.status}）：预计 ${formatYuan(p.expectedTotal)}，实际 ${formatYuan(p.actualCost)}，成本差异 ${p.costVariance >= 0 ? '+' : ''}${formatYuan(p.costVariance)}`);
      console.log(
        printTable(
          ['SKU', '采购数量', '验收数量', '重复剔除', '采购单价', '报价成本', '预计成本', '实际成本', '数量差异', '成本差异', '待入库'],
          p.items.map((it) => [
            it.skuId,
            String(it.orderedQty),
            String(it.acceptedQty),
            String(it.duplicateCount),
            formatYuan(it.orderedUnitCost),
            it.quotedCost === null ? '-' : formatYuan(it.quotedCost),
            formatYuan(it.expectedTotal),
            formatYuan(it.actualCost),
            `${it.qtyVariance >= 0 ? '+' : ''}${it.qtyVariance}`,
            `${it.costVariance >= 0 ? '+' : ''}${formatYuan(it.costVariance)}`,
            String(it.pendingStockInQty),
          ])
        )
      );
    }
    console.log(
      `合计：采购预计 ${formatYuan(report.totals.expectedTotal)}，实际成本 ${formatYuan(report.totals.actualCost)}，成本差异 ${report.totals.costVariance >= 0 ? '+' : ''}${formatYuan(report.totals.costVariance)}；验收 ${report.totals.acceptedQty}/${report.totals.orderedQty}，剔除重复码 ${report.totals.duplicateCount}，待入库 ${report.totals.pendingStockInQty}`
    );
    console.log(
      `已入库库存估值：成本 ${formatYuan(report.totals.inventoryCost)}，按会员价估算零售 ${formatYuan(report.totals.inventoryRetail)}${report.totals.estimatedGrossMargin === null ? '' : `，估算毛利率 ${report.totals.estimatedGrossMargin}%`}`
    );
    for (const w of report.warnings) console.log(`  提醒：${w}`);
    return 0;
  }

  /* --------------------------------- 库存 --------------------------------- */
  if (cmd === 'stock' && sub === 'list') {
    const rows = stockInventoryRows(state);
    if (flags.json) {
      printJson(rows);
      return 0;
    }
    if (rows.length === 0) {
      console.log('本地库存台账为空（验收回执入库后会出现在这里）。');
      return 0;
    }
    console.log(
      printTable(
        ['SKU', '验收合计', '已入库', '已导服务端', '待导入', '待入库', '非卡密余量', '入库成本'],
        rows.map((r) => [r.skuId, String(r.accepted), String(r.stockedIn), String(r.imported), String(r.pendingImport), String(r.pendingStockIn), String(r.lotsRemaining), formatYuan(r.stockedCost)])
      )
    );
    return 0;
  }

  if (cmd === 'stock' && sub === 'server-summary') {
    const summary = await fetchServerSummary(client());
    if (flags.json && !flags.save) {
      printJson(summary);
      return 0;
    }
    console.log(`服务端库存汇总（抓取时间 ${summary.fetchedAt}，阈值 ${summary.restockThreshold}）：`);
    if (summary.stocks.length === 0) console.log('  服务端暂无库存记录。');
    else
      console.log(
        printTable(
          ['SKU', '名称', '类型', '上架', '剩余', '低库存'],
          summary.stocks.map((s) => [s.skuId, s.name, s.bizType || '-', s.active ? '是' : '否', String(s.remaining), s.lowStock ? '是' : '否'])
        )
      );
    if (summary.waitRestockOrders.length > 0) console.log(`  待补发订单：${summary.waitRestockOrders.length} 条`);
    if (flags.save) {
      if (!flags.confirm) return confirmationExit(flags, '【预览】将把本次服务端库存汇总快照缓存到本地状态（供补货计划参考）。');
      saveServerStock({ state, statePath, actor, summary });
      console.log(`已缓存服务端库存汇总快照（${summary.stocks.length} 个 SKU）。`);
      if (flags.json) printJson(summary);
    }
    return 0;
  }

  if (cmd === 'stock' && sub === 'reconcile') {
    const summary = await fetchServerSummary(client());
    const report = reconcileServerStock(state, summary);
    if (flags.json && !flags.save) {
      printJson(report);
      return 0;
    }
    console.log(`库存核对（服务端抓取时间 ${summary.fetchedAt}）→ ${report.warnings.length === 0 ? '无异常' : `${report.warnings.length} 条提醒`}`);
    console.log(
      printTable(
        ['SKU', '服务端剩余', '本地验收', '本地已入库', '已导入', '待导入', '待入库', '非卡密余量', '说明'],
        report.rows.map((r) => [
          r.skuId,
          r.serverRemaining === null ? '-' : String(r.serverRemaining),
          String(r.localAccepted),
          String(r.localStockedIn),
          String(r.localImported),
          String(r.localPendingImport),
          String(r.localPendingStockIn),
          String(r.localLotsRemaining),
          r.note,
        ])
      )
    );
    for (const w of report.warnings) console.log(`  提醒：${w}`);
    if (flags.save) {
      if (!flags.confirm) return confirmationExit(flags, '【预览】将把本次服务端库存汇总快照缓存到本地状态。');
      saveServerStock({ state, statePath, actor, summary });
      console.log('已缓存服务端库存汇总快照。');
    }
    return 0;
  }

  if (cmd === 'stock' && sub === 'import') {
    const skuArg = rest[0] || flags.sku;
    if (!flags.confirm) {
      const plan = planStockImport({ state, args: flags, skuId: skuArg });
      const lines = [
        '【预览】将把已入库且未导入的卡密导入服务端库存（/api/admin/stock/import）',
        `  SKU：${plan.skuId}，数量：${plan.count}${plan.receiptId ? `，限定回执 ${plan.receiptId}` : ''}`,
        `  样本（脱敏）：${plan.maskedSample.join(', ')}`,
      ];
      return confirmationExit(flags, lines.join('\n'));
    }
    const result = await executeStockImport({ client: client(), state, statePath, actor, args: flags, skuId: skuArg });
    if (flags.json) printJson(result);
    else
      console.log(
        `服务端库存导入完成：SKU ${result.skuId}，提交 ${result.submitted}，新增 ${result.added}，服务端判重 ${result.duplicates}，服务端合计 ${result.serverTotal ?? '-'}；本地待导入剩余 ${result.remainingPending}`
      );
    return 0;
  }

  /* --------------------------------- 审计 --------------------------------- */
  if (cmd === 'audit' && sub === 'tail') {
    const limit = flags.limit ? Math.max(1, Math.min(200, Number(flags.limit) || 20)) : 20;
    const items = state.audit.slice(-limit);
    if (flags.json) {
      printJson(items);
      return 0;
    }
    if (items.length === 0) {
      console.log('暂无审计记录。');
      return 0;
    }
    for (const a of items) {
      console.log(`${a.at}  ${a.actor}  ${a.action}  ${a.target}${a.requestId ? `  req=${a.requestId}` : ''}  ${typeof a.detail === 'string' ? a.detail : JSON.stringify(a.detail)}`);
    }
    return 0;
  }

  console.log(`未知命令：${positional.join(' ')}\n`);
  console.log(HELP);
  return 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  run(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      const prefix = error?.status ? `HTTP ${error.status} ${error.code || ''}`.trim() : error?.code || '';
      console.error(`错误${prefix ? `（${prefix}）` : ''}：${error?.message || error}`);
      process.exitCode = 1;
    });
}
