import { execFile } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { ensureArchive, readJsonFileStrictChecked, withFileLock, writeJsonFile } from './archive.js';
import { appendPmEvent } from './pm.js';
import { extractKeywords } from './text-analyze.js';
import { formatBeijingIso } from './time.js';
import type { ToolsWhitelistStore, WhitelistedToolEntry } from './types.js';

const execFileAsync = promisify(execFile);

export const BUILTIN_TOOL_NAMES = [
  'roi-calculator',
  'sku-margin',
  'clearance',
  'table-cleaner',
  'text-inspector',
] as const;

export type BuiltinToolName = (typeof BUILTIN_TOOL_NAMES)[number];

const FORBIDDEN_SHELL_BASENAMES = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'fish',
  'ksh',
  'csh',
  'tcsh',
  'cmd',
  'cmd.exe',
  'powershell',
  'powershell.exe',
  'pwsh',
  'pwsh.exe',
  'wscript',
  'wscript.exe',
  'cscript',
  'cscript.exe',
]);

const SHELL_INJECTION_RE = /[;&|`$><\r\n\0]/;
const DEFAULT_TOOL_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;

export interface BuiltinToolDescriptor {
  name: BuiltinToolName;
  description: string;
  builtin: true;
  readOnly: true;
  confirmedByUser: true;
  topics: string[];
  inputSchema: Record<string, unknown>;
}

export const BUILTIN_TOOLS: BuiltinToolDescriptor[] = [
  {
    name: 'roi-calculator',
    description: '纯计算保本 ROI、推广投产与单品净利测算器',
    builtin: true,
    readOnly: true,
    confirmedByUser: true,
    topics: ['推广核账', 'ROI测算'],
    inputSchema: {
      type: 'object',
      properties: {
        price: { type: 'number', description: '实付售价' },
        cost: { type: 'number', description: '商品与包材成本' },
        feeRate: { type: 'number', description: '平台扣点率（如 0.05）' },
        commissionRate: { type: 'number', description: '达人佣金率（如 0.1）' },
        shipping: { type: 'number', description: '单件运费与运费险' },
        returnRate: { type: 'number', description: '退货率（如 0.12）' },
        adSpend: { type: 'number', description: '可选：推广花费' },
        gmv: { type: 'number', description: '可选：推广带来成交额' },
      },
      required: ['price', 'cost'],
    },
  },
  {
    name: 'sku-margin',
    description: '单品 SKU 真实毛利与控价/破价/倒贴体检器',
    builtin: true,
    readOnly: true,
    confirmedByUser: true,
    topics: ['毛利破价', 'SKU核价'],
    inputSchema: {
      type: 'object',
      properties: {
        sku: { type: 'string', description: 'SKU 编码' },
        price: { type: 'number', description: '活动实付价' },
        cost: { type: 'number', description: '商品成本' },
        packaging: { type: 'number', description: '包材成本' },
        feeRate: { type: 'number', description: '平台扣点率' },
        commissionRate: { type: 'number', description: '达人佣金率' },
        freightInsurance: { type: 'number', description: '运费险' },
        returnLoss: { type: 'number', description: '退货损耗' },
        minPrice: { type: 'number', description: '控价底线' },
      },
      required: ['price', 'cost'],
    },
  },
  {
    name: 'clearance',
    description: '滞销/临期库存三种清仓方案（直降/满件折/买赠）净回款对比器',
    builtin: true,
    readOnly: true,
    confirmedByUser: true,
    topics: ['清仓止损', '库存周转'],
    inputSchema: {
      type: 'object',
      properties: {
        stock: { type: 'number', description: '待清库存件数' },
        unitCost: { type: 'number', description: '单件成本' },
        retailPrice: { type: 'number', description: '日常零售价' },
        directDiscount: { type: 'number', description: '直降折扣（默认 0.7）' },
        bundleDiscount: { type: 'number', description: '两件折折扣（默认 0.78）' },
        giftCost: { type: 'number', description: '买赠赠品成本（默认 6）' },
      },
      required: ['stock', 'unitCost', 'retailPrice'],
    },
  },
  {
    name: 'table-cleaner',
    description: '纯文本 CSV/TSV 表格去重、去空行与全角数字清洗工具',
    builtin: true,
    readOnly: true,
    confirmedByUser: true,
    topics: ['表格清洗', '数据处理'],
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '原始 CSV 或 TSV 文本' },
        delimiter: { type: 'string', description: '分隔符（默认自动识别逗号或制表符）' },
      },
      required: ['text'],
    },
  },
  {
    name: 'text-inspector',
    description: '文本字数、阅读时长、关键词提取与敏感手机号检测器',
    builtin: true,
    readOnly: true,
    confirmedByUser: true,
    topics: ['文本分析', '内容整理'],
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '待分析文本' },
      },
      required: ['text'],
    },
  },
];

function num(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function runBuiltinTool(name: BuiltinToolName, input: Record<string, unknown>): Record<string, unknown> {
  if (name === 'roi-calculator') {
    const price = num(input.price);
    const cost = num(input.cost);
    const feeRate = num(input.feeRate, 0.05);
    const commissionRate = num(input.commissionRate, 0);
    const shipping = num(input.shipping, 0);
    const returnRate = Math.max(0, Math.min(0.95, num(input.returnRate, 0)));
    if (price <= 0) throw new Error('price 必须大于 0');

    const fee = price * feeRate;
    const commission = price * commissionRate;
    const grossMarginBeforeReturn = price - cost - fee - commission - shipping;
    const effectiveMargin = grossMarginBeforeReturn * (1 - returnRate) - shipping * returnRate;
    const marginRate = effectiveMargin / price;
    const breakevenRoi = marginRate > 0 ? round2(1 / marginRate) : null;

    const adSpend = num(input.adSpend, 0);
    const gmv = num(input.gmv, 0);
    const actualRoi = adSpend > 0 && gmv > 0 ? round2(gmv / adSpend) : null;
    const adProfitEstimate =
      adSpend > 0 && gmv > 0 ? round2(gmv * marginRate - adSpend) : null;

    return {
      price: round2(price),
      unit_net_margin: round2(effectiveMargin),
      margin_rate_pct: round2(marginRate * 100),
      breakeven_roi: breakevenRoi,
      actual_roi: actualRoi,
      ad_net_profit_estimate: adProfitEstimate,
      profitable: effectiveMargin > 0,
    };
  }

  if (name === 'sku-margin') {
    const sku = typeof input.sku === 'string' && input.sku.trim() ? input.sku.trim() : 'SKU-DEFAULT';
    const price = num(input.price);
    const cost = num(input.cost);
    const packaging = num(input.packaging, 0);
    const feeRate = num(input.feeRate, 0.05);
    const commissionRate = num(input.commissionRate, 0);
    const freightInsurance = num(input.freightInsurance, 0);
    const returnLoss = num(input.returnLoss, 0);
    const minPrice = input.minPrice !== undefined ? num(input.minPrice) : null;
    if (price <= 0) throw new Error('price 必须大于 0');

    const platformFee = price * feeRate;
    const commission = price * commissionRate;
    const netMargin = price - platformFee - commission - freightInsurance - returnLoss - cost - packaging;
    const marginRate = netMargin / price;
    const priceBreak = minPrice !== null && price < minPrice;
    const lossMaking = netMargin <= 0;

    return {
      sku,
      price: round2(price),
      platform_fee: round2(platformFee),
      commission: round2(commission),
      net_margin: round2(netMargin),
      margin_rate_pct: round2(marginRate * 100),
      price_break: priceBreak,
      loss_making: lossMaking,
      verdict: lossMaking ? '倒贴预警' : priceBreak ? '破价预警' : marginRate < 0.2 ? '微利观察' : '毛利健康',
    };
  }

  if (name === 'clearance') {
    const stock = Math.max(1, Math.floor(num(input.stock, 100)));
    const unitCost = num(input.unitCost);
    const retailPrice = num(input.retailPrice);
    if (retailPrice <= 0) throw new Error('retailPrice 必须大于 0');

    const directDiscount = num(input.directDiscount, 0.7);
    const bundleDiscount = num(input.bundleDiscount, 0.78);
    const giftCost = num(input.giftCost, 6);
    const feeRate = num(input.feeRate, 0.05);

    const calcPlan = (label: string, unitPrice: number, extraUnitCost: number) => {
      const revenue = unitPrice * stock;
      const fees = revenue * feeRate;
      const netCash = revenue - fees - extraUnitCost * stock;
      const netProfit = netCash - unitCost * stock;
      return {
        plan: label,
        effective_unit_price: round2(unitPrice),
        net_cash_recovery: round2(netCash),
        net_profit: round2(netProfit),
        recovery_vs_cost_pct: unitCost > 0 ? round2((netCash / (unitCost * stock)) * 100) : null,
      };
    };

    const plans = [
      calcPlan('方案A：直接降价清仓', retailPrice * directDiscount, 0),
      calcPlan('方案B：满2件折组合清仓', retailPrice * bundleDiscount, 0),
      calcPlan('方案C：原价买赠保价清仓', retailPrice, giftCost),
    ];
    plans.sort((a, b) => b.net_cash_recovery - a.net_cash_recovery);

    return {
      stock,
      inventory_cost_total: round2(stock * unitCost),
      plans,
      recommended: plans[0].plan,
    };
  }

  if (name === 'table-cleaner') {
    const raw = typeof input.text === 'string' ? input.text : '';
    if (!raw.trim()) throw new Error('text 不能为空');
    const normalized = raw
      .replace(/^\uFEFF/, '')
      .replace(/\r\n/g, '\n')
      .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
      .replace(/，/g, ',');
    const lines = normalized
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const delimiter =
      typeof input.delimiter === 'string' && input.delimiter.length > 0
        ? input.delimiter
        : lines[0]?.includes('\t')
          ? '\t'
          : ',';

    const seen = new Set<string>();
    const cleanedLines: string[] = [];
    let duplicatesRemoved = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const cells = lines[i].split(delimiter).map((c) => c.trim());
      const rejoined = cells.join(delimiter);
      if (i > 0 && seen.has(rejoined)) {
        duplicatesRemoved += 1;
        continue;
      }
      seen.add(rejoined);
      cleanedLines.push(rejoined);
    }

    const headerCells = cleanedLines[0] ? cleanedLines[0].split(delimiter) : [];
    return {
      delimiter,
      column_count: headerCells.length,
      headers: headerCells,
      input_non_empty_rows: lines.length,
      output_rows: cleanedLines.length,
      duplicates_removed: duplicatesRemoved,
      cleaned_text: cleanedLines.join('\n'),
    };
  }

  // text-inspector
  const text = typeof input.text === 'string' ? input.text : '';
  const cjkChars = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
  const latinWords = (text.match(/[A-Za-z0-9]+/g) || []).length;
  const lines = text.length > 0 ? text.replace(/\r\n/g, '\n').split('\n').length : 0;
  const paragraphs = text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .filter((p) => p.trim().length > 0).length;
  const phoneMatches =
    text.match(/(?:\+?86[\s\-]*)?1[3-9](?:[\s\-]*\d){9}(?!\d)/g) || [];
  const keywords = extractKeywords(text, 8);
  const readingMinutes = Math.max(1, Math.ceil((cjkChars + latinWords * 2) / 350));

  return {
    total_chars: text.length,
    cjk_chars: cjkChars,
    latin_words: latinWords,
    lines,
    paragraphs,
    reading_minutes: readingMinutes,
    keywords,
    phone_number_hits: phoneMatches.length,
    has_pii_warning: phoneMatches.length > 0,
  };
}

// === Declarative Local Whitelist Store ===

export function readToolsWhitelist(qucekuHome?: string): ToolsWhitelistStore {
  const archive = ensureArchive(qucekuHome);
  const res = readJsonFileStrictChecked<unknown>(archive.toolsWhitelistFile);
  if (!res.exists) {
    return {
      schema_version: '1.0.0',
      updated_at: formatBeijingIso(),
      tools: [],
    };
  }
  const raw = res.data as Partial<ToolsWhitelistStore> | null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.tools)) {
    throw new Error(`白名单配置文件结构异常，已拒绝覆盖：${archive.toolsWhitelistFile}`);
  }
  return {
    schema_version: typeof raw.schema_version === 'string' ? raw.schema_version : '1.0.0',
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : formatBeijingIso(),
    tools: raw.tools,
  };
}

function isUncPath(rawPath: string): boolean {
  const s = rawPath.trim();
  return s.startsWith('\\\\') || s.startsWith('//') || /^\\\\\?\\UNC\\/i.test(s);
}

function validateExternalCommandPath(command: unknown): string {
  if (typeof command !== 'string') {
    throw new Error('白名单工具缺少有效的 command 字符串路径。');
  }
  const trimmed = command.trim();
  if (!trimmed || SHELL_INJECTION_RE.test(trimmed)) {
    throw new Error('命令路径为空或包含非法字符。');
  }
  if (/^https?:\/\//i.test(trimmed)) {
    throw new Error('安全策略严禁将远程脚本 URL 注册为本机工具。');
  }
  if (isUncPath(trimmed)) {
    throw new Error(`安全策略严禁使用 UNC 网络共享路径作为本机工具：${trimmed}`);
  }
  if (!isAbsolute(trimmed)) {
    throw new Error(`白名单命令必须为本机绝对路径：${trimmed}`);
  }
  const base = basename(trimmed).toLowerCase();
  if (FORBIDDEN_SHELL_BASENAMES.has(base)) {
    throw new Error(`安全策略禁止将通用 Shell 解释器（${base}）加入工具白名单。`);
  }
  if (!existsSync(trimmed)) {
    throw new Error(`指定的本机可执行文件不存在：${trimmed}`);
  }
  let realCmd: string;
  try {
    realCmd = realpathSync(trimmed);
  } catch {
    throw new Error(`无法解析本机可执行文件真实路径：${trimmed}`);
  }
  if (isUncPath(realCmd)) {
    throw new Error(`安全策略严禁工具真实路径指向 UNC 网络共享：${trimmed}`);
  }
  const realBase = basename(realCmd).toLowerCase();
  if (FORBIDDEN_SHELL_BASENAMES.has(realBase)) {
    throw new Error(`安全策略禁止将指向通用 Shell 解释器（${realBase}）的可执行文件加入白名单。`);
  }
  if (!statSync(realCmd).isFile()) {
    throw new Error(`指定的本机可执行路径不是普通文件：${trimmed}`);
  }
  return realCmd;
}

export function allowLocalTool(options: {
  name: string;
  command: string;
  allowedArgsPattern: string;
  description?: string;
  confirm?: boolean;
  readOnly?: boolean;
  timeoutMs?: number;
  maxOutputBytes?: number;
  qucekuHome?: string;
}): WhitelistedToolEntry {
  const name = options.name.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{1,40}$/.test(name)) {
    throw new Error(`无效的工具名称：${options.name}（仅允许小写字母、数字、短横线与下划线）`);
  }
  if ((BUILTIN_TOOL_NAMES as readonly string[]).includes(name)) {
    throw new Error(`工具名「${name}」与内置工具冲突，请换用其他名称。`);
  }

  const realCmd = validateExternalCommandPath(options.command);

  const pattern = typeof options.allowedArgsPattern === 'string' ? options.allowedArgsPattern.trim() : '';
  if (!pattern) {
    throw new Error('必须提供 allowedArgsPattern 正则约束参数白名单。');
  }
  try {
    new RegExp(`^(?:${pattern})$`);
  } catch (err) {
    throw new Error(`allowedArgsPattern 正则无效：${err instanceof Error ? err.message : String(err)}`);
  }

  const archive = ensureArchive(options.qucekuHome);
  const lockPath = join(archive.root, '.tools-whitelist.lock');
  return withFileLock(lockPath, () => {
    const store = readToolsWhitelist(options.qucekuHome);
    const entry: WhitelistedToolEntry = {
      name,
      command: realCmd,
      description: options.description?.trim() || `本机白名单工具：${name}`,
      allowedArgsPattern: pattern,
      confirmedByUser: Boolean(options.confirm),
      readOnly: options.readOnly !== false,
      timeoutMs: Math.max(1000, Math.min(60_000, options.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS)),
      maxOutputBytes: Math.max(1024, Math.min(512 * 1024, options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES)),
      added_at: formatBeijingIso(),
    };

    store.tools = [...store.tools.filter((t) => t.name !== name), entry];
    store.updated_at = formatBeijingIso();
    writeJsonFile(archive.toolsWhitelistFile, store);
    return entry;
  });
}

export function listAllTools(qucekuHome?: string): {
  builtin: BuiltinToolDescriptor[];
  whitelisted: WhitelistedToolEntry[];
} {
  const store = readToolsWhitelist(qucekuHome);
  return {
    builtin: BUILTIN_TOOLS,
    whitelisted: store.tools,
  };
}

export interface RunToolResult {
  ok: boolean;
  tool: string;
  builtin: boolean;
  result?: unknown;
  stdout?: string;
  stderr?: string;
  truncated?: boolean;
  error?: string;
}

export async function runDeclaredTool(
  toolName: string,
  options?: {
    input?: Record<string, unknown>;
    args?: string[];
    mcpReadOnlyOnly?: boolean;
    qucekuHome?: string;
  },
): Promise<RunToolResult> {
  const cleanName = toolName.trim().toLowerCase();

  // 1. Built-in pure-JS deterministic tools
  const builtin = BUILTIN_TOOLS.find((t) => t.name === cleanName);
  if (builtin) {
    try {
      const result = runBuiltinTool(builtin.name, options?.input || {});
      appendPmEvent(
        'tool_run',
        { tool: builtin.name, builtin: true, topics: builtin.topics },
        options?.qucekuHome,
      );
      return { ok: true, tool: builtin.name, builtin: true, result };
    } catch (err) {
      return {
        ok: false,
        tool: builtin.name,
        builtin: true,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  // 2. External user-confirmed whitelisted local tools
  const store = readToolsWhitelist(options?.qucekuHome);
  const entry = store.tools.find((t) => t.name === cleanName);
  if (!entry) {
    return {
      ok: false,
      tool: cleanName,
      builtin: false,
      error: `工具「${cleanName}」不在内置列表或 ~/.quceku/tools-whitelist.json 白名单中，已拒绝执行。`,
    };
  }

  if (entry.confirmedByUser !== true) {
    return {
      ok: false,
      tool: cleanName,
      builtin: false,
      error: `工具「${cleanName}」未经用户显式确认（confirmedByUser !== true），已拒绝执行。请运行 quceku tools allow ${cleanName} ... --confirm。`,
    };
  }

  if (options?.mcpReadOnlyOnly && entry.readOnly !== true) {
    return {
      ok: false,
      tool: cleanName,
      builtin: false,
      error: `MCP 仅允许调用只读工具，工具「${cleanName}」未声明 readOnly: true，已拒绝执行。`,
    };
  }

  let realCommand: string;
  try {
    realCommand = validateExternalCommandPath(entry.command);
  } catch (err) {
    return {
      ok: false,
      tool: cleanName,
      builtin: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  if (typeof entry.allowedArgsPattern !== 'string' || entry.allowedArgsPattern.trim().length === 0) {
    return {
      ok: false,
      tool: cleanName,
      builtin: false,
      error: `工具「${cleanName}」缺少有效的 allowedArgsPattern 参数白名单配置，已拒绝执行。`,
    };
  }

  const trimmedPattern = entry.allowedArgsPattern.trim();
  let patternRe: RegExp;
  try {
    patternRe = new RegExp(`^(?:${trimmedPattern})$`);
  } catch {
    return {
      ok: false,
      tool: cleanName,
      builtin: false,
      error: `工具「${cleanName}」的 allowedArgsPattern 正则配置无效，已拒绝执行。`,
    };
  }

  const args = Array.isArray(options?.args) ? options.args.map(String) : [];
  if (args.length === 0) {
    if (!patternRe.test('')) {
      return {
        ok: false,
        tool: cleanName,
        builtin: false,
        error: `缺少参数且空参数未通过白名单模式校验（${trimmedPattern}），已拒绝执行。`,
      };
    }
  } else {
    for (const arg of args) {
      if (SHELL_INJECTION_RE.test(arg)) {
        return {
          ok: false,
          tool: cleanName,
          builtin: false,
          error: `参数包含禁止的 Shell 注入元字符，已拒绝执行：${arg}`,
        };
      }
      if (!patternRe.test(arg)) {
        return {
          ok: false,
          tool: cleanName,
          builtin: false,
          error: `参数「${arg}」未通过逐参数全串白名单校验（${trimmedPattern}），已拒绝执行。`,
        };
      }
    }
  }

function truncateUtf8Bytes(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) {
    return { text, truncated: false };
  }
  const sliced = buf.subarray(0, maxBytes).toString('utf8').replace(/\uFFFD+$/, '');
  return { text: sliced, truncated: true };
}

  const timeoutMs = Math.max(1000, Math.min(60_000, entry.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS));
  const maxBytes = Math.max(1024, Math.min(512 * 1024, entry.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES));
  const maxStderrBytes = Math.min(maxBytes, 8 * 1024);

  try {
    const { stdout, stderr } = await execFileAsync(realCommand, args, {
      shell: false,
      timeout: timeoutMs,
      maxBuffer: maxBytes * 2,
      windowsHide: true,
    });
    const outCap = truncateUtf8Bytes(stdout, maxBytes);
    const errCap = truncateUtf8Bytes(stderr || '', maxStderrBytes);

    appendPmEvent(
      'tool_run',
      { tool: entry.name, builtin: false, topics: ['本机工具'] },
      options?.qucekuHome,
    );

    return {
      ok: true,
      tool: entry.name,
      builtin: false,
      stdout: outCap.text,
      stderr: errCap.text,
      truncated: outCap.truncated || errCap.truncated,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const rawErrStderr =
      err && typeof err === 'object' && 'stderr' in err && typeof (err as { stderr?: unknown }).stderr === 'string'
        ? (err as { stderr: string }).stderr
        : '';
    const msgCap = truncateUtf8Bytes(`执行本机工具失败：${rawMsg}`, maxStderrBytes);
    const stderrCap = rawErrStderr ? truncateUtf8Bytes(rawErrStderr, maxStderrBytes) : { text: '', truncated: false };
    return {
      ok: false,
      tool: entry.name,
      builtin: false,
      error: msgCap.text,
      ...(stderrCap.text ? { stderr: stderrCap.text } : {}),
      truncated: msgCap.truncated || stderrCap.truncated,
    };
  }
}
