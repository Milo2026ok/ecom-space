import { generateArchiveSummary } from './archive.js';
import { formatCodeResponse, loadBriefs, resolveCodeEntry } from './brief.js';
import { runOpsBoard } from './engines/ops-board.js';
import { runReturnPxi } from './engines/return-pxi.js';
import { runSkuMargin } from './engines/sku-margin.js';
import { generateOfflineGraph } from './graph.js';
import { installSkills, runDoctor } from './installer.js';
import {
  addLocalFolder,
  clipUrl,
  exportLibraryItem,
  getLibraryArticle,
  listLibraryItems,
  listLocalFolders,
  removeLocalFolder,
  saveLocalContent,
  scanLocalFolders,
  searchLibraryAndFolders,
} from './library.js';
import { buildMcpConfigSnippet, runMcpStdioServer } from './mcp.js';
import { exportPmData, importPmJsonFile, validateOptInPmBridge } from './pm.js';
import { fetchProStatus, loginWithCode, pullProWeapon, syncProManifest } from './pro-client.js';
import { allowLocalTool, listAllTools, runDeclaredTool } from './tools.js';
import type { InstallTarget, McpTarget } from './types.js';

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

const BOOLEAN_FLAGS = new Set([
  'help',
  'json',
  'sample',
  'save-map',
  'pdf',
  'stdin',
  'print-config',
  'confirm',
  'read-only',
  'opt-in-pm-bridge',
]);

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        if (BOOLEAN_FLAGS.has(key)) {
          flags[key] = true;
          continue;
        }
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function strFlag(flags: Record<string, string | boolean>, name: string): string | undefined {
  const v = flags[name];
  return typeof v === 'string' ? v : undefined;
}

function boolFlag(flags: Record<string, string | boolean>, name: string): boolean {
  return flags[name] === true || flags[name] === 'true';
}

async function readStdinAll(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function printHelp(): void {
  console.log(
    [
      'quceku — 趣策库（quceku.app）本机优先 CLI、MCP 本地文章服务、离线图谱与实用工具套件',
      '',
      '知识存档与本机目录：',
      '  quceku clip <url> [--tags a,b] [--category <cat>] [--pdf] [--out <dir>] [--json]',
      '  quceku save (--file <html|md|txt> | --stdin) [--title <t>] [--source-url <url>] [--tags a,b] [--category <cat>] [--pdf] [--json]',
      '  quceku library list | search <query> | show <id> | export <id> --format md|html|pdf [--out <path>]',
      '  quceku folder add <dir> | list | remove <dir> | scan [--json]',
      '',
      'MCP 服务与个人记忆图谱：',
      '  quceku mcp                                                 启动标准 stdio JSON-RPC 2.0 MCP 服务',
      '  quceku mcp --print-config [--target workbuddy|doubao|qwen|claude|codex]',
      '  quceku graph [--weeks 12] [--out <path>] [--json]          生成断网可开的单文件页面离线知识图谱',
      '  quceku pm import <file.json> | export --format json|md [--out <path>]',
      '',
      '实用小工具与白名单：',
      '  quceku tools list [--json]                                 列出内置纯计算工具与已确认本机白名单工具',
      '  quceku tools allow <name> --command <absPath> --pattern <regex> [--desc <text>] --confirm',
      '  quceku tools run <name> [--input <json>] [--args a,b] [--json]',
      '',
      'Skills 安装、周期精选与偏好记录及电商离线引擎：',
      '  quceku install --target workbuddy|doubao|qwen|claude|all   安装/同步 Agent Skill（绝不覆盖 ~/.quceku/ 档案）',
      '  quceku doctor [--json]                                     体检安装目录、环境与 ~/.quceku/ 健康度',
      '  quceku brief [--source <url|file>] [--useful <t>] [--ignore <t>]',
      '  quceku <108-114> | quceku try <108-114> [--sample]',
      '  quceku run ops-board|sku-margin|return-pxi ...',
      '  quceku archive summary [--mode boss|portable|all] [--json]',
      '  quceku login | status | sync | pull <weaponId>',
    ].join('\n'),
  );
}

export async function main(argv: string[]): Promise<number> {
  const { positionals, flags } = parseArgs(argv);
  const cmd = positionals[0];

  if (!cmd || cmd === 'help' || boolFlag(flags, 'help')) {
    printHelp();
    return 0;
  }

  try {
    // === V2: Local Cubox-like Clip ===
    if (cmd === 'clip') {
      const targetUrl = positionals[1] || '';
      if (!targetUrl) {
        console.error('请提供待归档的公开网页链接：quceku clip <url> [--tags a,b] [--category <cat>] [--pdf]');
        return 1;
      }
      const res = await clipUrl(targetUrl, {
        tags: strFlag(flags, 'tags'),
        category: strFlag(flags, 'category'),
        pdf: boolFlag(flags, 'pdf'),
        outDir: strFlag(flags, 'out'),
        browserBin: strFlag(flags, 'browser-bin'),
      });
      if (boolFlag(flags, 'json')) {
        console.log(JSON.stringify(res, null, 2));
        return res.ok ? 0 : 1;
      }
      if (!res.ok) {
        console.error(res.message);
        return 1;
      }
      console.log(res.message);
      console.log(`- Markdown：${res.saved?.markdownPath}`);
      console.log(`- 离线暖纸页：${res.saved?.htmlPath}`);
      if (res.saved?.pdfResult) {
        if (res.saved.pdfResult.ok) {
          console.log(`- 离线 PDF：${res.saved.pdfResult.pdfPath}`);
        } else {
          console.warn(`- PDF 降级提示：${res.saved.pdfResult.reason}。${res.saved.pdfResult.guidance}`);
        }
      }
      return 0;
    }

    // === V2: First-Class Local Save ===
    if (cmd === 'save') {
      const filePath = strFlag(flags, 'file');
      const useStdin = boolFlag(flags, 'stdin');
      if (!filePath && !useStdin) {
        console.error('请指定 --file <html|md|txt> 或 --stdin 导入内容。');
        return 1;
      }
      const stdinContent = useStdin ? await readStdinAll() : undefined;
      const saved = await saveLocalContent({
        filePath,
        stdinContent,
        title: strFlag(flags, 'title'),
        sourceUrl: strFlag(flags, 'source-url'),
        tags: strFlag(flags, 'tags'),
        category: strFlag(flags, 'category'),
        pdf: boolFlag(flags, 'pdf'),
        outDir: strFlag(flags, 'out'),
        browserBin: strFlag(flags, 'browser-bin'),
      });
      if (boolFlag(flags, 'json')) {
        console.log(JSON.stringify(saved, null, 2));
        return 0;
      }
      console.log(`已归档至本机知识库：「${saved.meta.title}」（ID: ${saved.meta.id}）`);
      console.log(`- Markdown：${saved.markdownPath}`);
      console.log(`- 离线暖纸页：${saved.htmlPath}`);
      if (saved.pdfResult) {
        if (saved.pdfResult.ok) {
          console.log(`- 离线 PDF：${saved.pdfResult.pdfPath}`);
        } else {
          console.warn(`- PDF 降级提示：${saved.pdfResult.reason}。${saved.pdfResult.guidance}`);
        }
      }
      return 0;
    }

    // === V2: Library Management ===
    if (cmd === 'library') {
      const sub = positionals[1] || 'list';
      if (sub === 'list') {
        const items = listLibraryItems();
        if (boolFlag(flags, 'json')) {
          console.log(JSON.stringify(items, null, 2));
          return 0;
        }
        if (items.length === 0) {
          console.log('本机知识库暂无归档文章。可运行 `quceku save --file <文件>` 或 `quceku clip <url>` 开始沉淀。');
          return 0;
        }
        console.log(`本机知识库共 ${items.length} 篇文章：`);
        for (const item of items) {
          console.log(`- [${item.id}] ${item.title}（${item.category}｜${item.tags.join(',') || '无标签'}｜${item.saved_at.slice(0, 10)}）`);
        }
        return 0;
      }

      if (sub === 'search') {
        const query = positionals.slice(2).join(' ').trim();
        if (!query) {
          console.error('请输入检索关键词：quceku library search <query>');
          return 1;
        }
        const rawSrc = strFlag(flags, 'source');
        const source = rawSrc === 'library' || rawSrc === 'folders' ? rawSrc : 'all';
        const limit = strFlag(flags, 'limit') ? Number.parseInt(strFlag(flags, 'limit')!, 10) : 15;
        const hits = searchLibraryAndFolders(query, { source, limit });
        if (boolFlag(flags, 'json')) {
          console.log(JSON.stringify(hits, null, 2));
          return 0;
        }
        if (hits.length === 0) {
          console.log(`未在本机知识库与授权目录中找到与「${query}」相关的内容。`);
          return 0;
        }
        console.log(`共找到 ${hits.length} 条相关结果：`);
        for (const h of hits) {
          console.log(`- [${h.source === 'library' ? h.id : '本地目录'}] ${h.title}${h.path ? ` (${h.path})` : ''}`);
          if (h.excerpt) console.log(`  ${h.excerpt.slice(0, 100)}`);
        }
        return 0;
      }

      if (sub === 'show') {
        const id = positionals[2] || '';
        const art = getLibraryArticle(id);
        if (!art) {
          console.error(`未找到归档文章：${id}`);
          return 1;
        }
        if (boolFlag(flags, 'json')) {
          console.log(JSON.stringify(art, null, 2));
          return 0;
        }
        console.log(art.markdown);
        return 0;
      }

      if (sub === 'export') {
        const id = positionals[2] || '';
        const fmt = (strFlag(flags, 'format') || 'md').toLowerCase();
        if (fmt !== 'md' && fmt !== 'html' && fmt !== 'pdf') {
          console.error(`不支持的导出格式：${fmt}（可选：md | html | pdf）`);
          return 1;
        }
        const res = await exportLibraryItem(id, fmt, {
          outPath: strFlag(flags, 'out'),
          browserBin: strFlag(flags, 'browser-bin'),
        });
        if (boolFlag(flags, 'json')) {
          console.log(JSON.stringify(res, null, 2));
          return res.ok ? 0 : 1;
        }
        console[res.ok ? 'log' : 'error'](res.message);
        return res.ok ? 0 : 1;
      }

      console.error(`未知 library 子命令：${sub}（可选：list | search | show | export）`);
      return 1;
    }

    // === V2: Personal Local Folders ===
    if (cmd === 'folder') {
      const sub = positionals[1] || 'list';
      if (sub === 'add') {
        const dir = positionals[2] || '';
        if (!dir) {
          console.error('请指定要登记的本机文章目录：quceku folder add <dir>');
          return 1;
        }
        const entry = addLocalFolder(dir, { label: strFlag(flags, 'label') });
        if (boolFlag(flags, 'json')) {
          console.log(JSON.stringify(entry, null, 2));
          return 0;
        }
        console.log(`已登记本机只读文章目录：${entry.path}（标签：${entry.label}，绝不修改原文件、绝不上传云端）`);
        return 0;
      }
      if (sub === 'list') {
        const folders = listLocalFolders();
        if (boolFlag(flags, 'json')) {
          console.log(JSON.stringify(folders, null, 2));
          return 0;
        }
        if (folders.length === 0) {
          console.log('尚未登记本机个人文章目录。可运行 `quceku folder add <目录路径>` 只读挂载。');
          return 0;
        }
        for (const f of folders) {
          console.log(`- ${f.label || f.path}：${f.path}（登记于 ${f.added_at.slice(0, 10)}）`);
        }
        return 0;
      }
      if (sub === 'remove') {
        const dir = positionals[2] || '';
        const removed = removeLocalFolder(dir);
        if (boolFlag(flags, 'json')) {
          console.log(JSON.stringify({ removed, path: dir }, null, 2));
          return removed ? 0 : 1;
        }
        if (!removed) {
          console.error(`未找到已登记的目录：${dir}`);
          return 1;
        }
        console.log(`已取消登记本机目录：${dir}（原目录文件完好未动）`);
        return 0;
      }
      if (sub === 'scan') {
        const res = scanLocalFolders();
        if (boolFlag(flags, 'json')) {
          console.log(JSON.stringify(res, null, 2));
          return 0;
        }
        console.log(`已只读扫描 ${res.folders_scanned} 个授权目录，发现 ${res.files.length} 篇个人文章：`);
        for (const f of res.files.slice(0, 30)) {
          console.log(`- ${f.title}（${f.relative_path}｜${f.size_bytes} B）`);
        }
        return 0;
      }
      console.error(`未知 folder 子命令：${sub}（可选：add | list | remove | scan）`);
      return 1;
    }

    // === V2: Standard stdio MCP Server ===
    if (cmd === 'mcp') {
      if (boolFlag(flags, 'print-config')) {
        const rawTarget = (strFlag(flags, 'target') || 'claude').toLowerCase();
        const validTargets: McpTarget[] = ['workbuddy', 'doubao', 'qwen', 'claude', 'codex'];
        if (!validTargets.includes(rawTarget as McpTarget)) {
          console.error(`不支持的 MCP 客户端目标：${rawTarget}（可选：workbuddy | doubao | qwen | claude | codex）`);
          return 1;
        }
        console.log(JSON.stringify(buildMcpConfigSnippet(rawTarget as McpTarget), null, 2));
        return 0;
      }
      return await runMcpStdioServer();
    }

    // === V2: Offline Knowledge Graph ===
    if (cmd === 'graph') {
      const bridgeCheck = validateOptInPmBridge({
        optIn: boolFlag(flags, 'opt-in-pm-bridge'),
        bridgeUrl: strFlag(flags, 'bridge-url'),
      });
      if (bridgeCheck.rejected && !boolFlag(flags, 'json')) {
        console.warn(`提示：${bridgeCheck.reason}`);
      }
      const weeks = strFlag(flags, 'weeks') ? Number.parseInt(strFlag(flags, 'weeks')!, 10) : 12;
      const res = generateOfflineGraph({
        weeks: Number.isFinite(weeks) ? weeks : 12,
        outPath: strFlag(flags, 'out'),
      });
      if (boolFlag(flags, 'json')) {
        console.log(
          JSON.stringify(
            {
              out_html_path: res.outHtmlPath,
              archive_html_path: res.archiveHtmlPath,
              bridge: bridgeCheck,
              analysis: res.analysis,
            },
            null,
            2,
          ),
        );
        return 0;
      }
      console.log(`已生成个人知识积累与方向图谱（断网可开的单文件页面）：${res.outHtmlPath}`);
      console.log(`累计沉淀：文章 ${res.analysis.totals.articles} 篇｜客观观察 ${res.analysis.totals.observations} 条｜显式偏好 ${res.analysis.totals.preferences} 条`);
      if (res.analysis.accumulated_topics.length > 0) {
        console.log(
          `高频主题：${res.analysis.accumulated_topics
            .slice(0, 6)
            .map((t) => t.topic)
            .join('、')}`,
        );
      }
      return 0;
    }

    // === V2: Pure-JS PM Memory Import / Export ===
    if (cmd === 'pm') {
      const sub = positionals[1] || '';
      if (sub === 'import') {
        const filePath = positionals[2] || '';
        if (!filePath) {
          console.error('请指定待导入的 PM v1 JSON 文件：quceku pm import <file.json>');
          return 1;
        }
        const res = importPmJsonFile(filePath);
        if (boolFlag(flags, 'json')) {
          console.log(JSON.stringify(res, null, 2));
          return 0;
        }
        console.log(
          `已完成 PM v1 记忆导入（全部默认私有）：项目 ${res.imported_projects} / 来源 ${res.imported_sources} / 记忆 ${res.imported_memories}（重映射冲突 ID ${Object.keys(res.remapped_ids).length} 处）`,
        );
        return 0;
      }
      if (sub === 'export') {
        const fmt = (strFlag(flags, 'format') || 'json').toLowerCase();
        if (fmt !== 'json' && fmt !== 'md') {
          console.error(`不支持的导出格式：${fmt}（可选：json | md）`);
          return 1;
        }
        const res = exportPmData({ format: fmt, outPath: strFlag(flags, 'out') });
        if (res.outPath) {
          if (boolFlag(flags, 'json')) {
            console.log(JSON.stringify({ format: res.format, outPath: res.outPath }, null, 2));
          } else {
            console.log(`已导出 PM 记忆数据（quceku-pm-v1）：${res.outPath}`);
          }
          return 0;
        }
        console.log(res.content);
        return 0;
      }
      if (sub === 'bridge-check') {
        const check = validateOptInPmBridge({
          optIn: boolFlag(flags, 'opt-in-pm-bridge'),
          bridgeUrl: strFlag(flags, 'bridge-url'),
        });
        if (boolFlag(flags, 'json')) {
          console.log(JSON.stringify(check, null, 2));
          return check.rejected ? 1 : 0;
        }
        console[check.rejected ? 'error' : 'log'](check.reason);
        return check.rejected ? 1 : 0;
      }
      console.error(`未知 pm 子命令：${sub}（可选：import | export | bridge-check）`);
      return 1;
    }

    // === V2: Declarative Local Tools Whitelist ===
    if (cmd === 'tools') {
      const sub = positionals[1] || 'list';
      if (sub === 'list') {
        const all = listAllTools();
        if (boolFlag(flags, 'json')) {
          console.log(JSON.stringify(all, null, 2));
          return 0;
        }
        console.log('内置纯计算工具（断网可开、本机直算）：');
        for (const t of all.builtin) {
          console.log(`- ${t.name}：${t.description}`);
        }
        console.log(`\n本机声明式白名单工具（${all.whitelisted.length} 个）：`);
        for (const w of all.whitelisted) {
          console.log(`- ${w.name}（${w.confirmedByUser ? '已确认' : '未确认'}｜${w.readOnly ? '只读' : '非只读'}）：${w.description}`);
        }
        return 0;
      }
      if (sub === 'allow') {
        const name = positionals[2] || '';
        const command = strFlag(flags, 'command') || '';
        const pattern = strFlag(flags, 'pattern') || '';
        if (!name || !command || !pattern) {
          console.error('用法：quceku tools allow <name> --command <absPath> --pattern <regex> [--desc <text>] --confirm');
          return 1;
        }
        const entry = allowLocalTool({
          name,
          command,
          allowedArgsPattern: pattern,
          description: strFlag(flags, 'desc'),
          confirm: boolFlag(flags, 'confirm'),
          readOnly: flags['read-only'] !== 'false',
        });
        if (boolFlag(flags, 'json')) {
          console.log(JSON.stringify(entry, null, 2));
          return 0;
        }
        console.log(
          `已写入白名单工具「${entry.name}」（confirmedByUser=${entry.confirmedByUser}，pattern=${entry.allowedArgsPattern}）`,
        );
        return 0;
      }
      if (sub === 'run') {
        const name = positionals[2] || '';
        if (!name) {
          console.error('用法：quceku tools run <name> [--input <json>] [--args a,b]');
          return 1;
        }
        let parsedInput: Record<string, unknown> | undefined;
        const rawInput = strFlag(flags, 'input');
        if (rawInput) {
          parsedInput = JSON.parse(rawInput) as Record<string, unknown>;
        }
        const rawArgs = strFlag(flags, 'args');
        const args = rawArgs ? rawArgs.split(',').map((a) => a.trim()).filter(Boolean) : [];
        const res = await runDeclaredTool(name, { input: parsedInput, args });
        if (boolFlag(flags, 'json')) {
          console.log(JSON.stringify(res, null, 2));
          return res.ok ? 0 : 1;
        }
        if (!res.ok) {
          console.error(res.error || '运行失败');
          return 1;
        }
        if (res.builtin) {
          console.log(JSON.stringify(res.result, null, 2));
        } else {
          process.stdout.write(res.stdout || '');
        }
        return 0;
      }
      console.error(`未知 tools 子命令：${sub}（可选：list | allow | run）`);
      return 1;
    }

    // === V1 Commands (100% backward compatible) ===
    // Direct 3-digit code shortcut: quceku 108..114
    if (/^1(0[89]|1[0-4])$/.test(cmd)) {
      const entry = resolveCodeEntry(cmd);
      if (!entry) return 1;
      if (boolFlag(flags, 'sample') && entry.engine) {
        if (entry.engine === 'ops-board') {
          const res = runOpsBoard({ sample: true, outPath: strFlag(flags, 'out') });
          console.log(`已生成暗号 ${cmd} 脱敏样板：${res.htmlPath}`);
          res.morningSummary.forEach((s, i) => console.log(`${i + 1}. ${s}`));
          return 0;
        }
        if (entry.engine === 'sku-margin') {
          const res = runSkuMargin({ sample: true, outPath: strFlag(flags, 'out') });
          console.log(`已生成暗号 ${cmd} 脱敏样板：${res.htmlPath}（红灯 ${res.alertCount} / 总计 ${res.totalCount}）`);
          return 0;
        }
        if (entry.engine === 'return-pxi') {
          const res = runReturnPxi({ sample: true, outPath: strFlag(flags, 'out') });
          console.log(`已生成暗号 ${cmd} 脱敏样板：${res.htmlPath}，三端改错单：${res.cardsPath}`);
          return 0;
        }
      }
      console.log(formatCodeResponse(entry));
      return 0;
    }

    if (cmd === 'try') {
      const code = positionals[1] || '';
      const entry = resolveCodeEntry(code);
      if (!entry) {
        console.error(`未识别暗号「${code}」，目前支持 108–114。`);
        return 1;
      }
      if (boolFlag(flags, 'sample') && entry.engine) {
        return await main([code, '--sample', ...(strFlag(flags, 'out') ? ['--out', strFlag(flags, 'out')!] : [])]);
      }
      console.log(formatCodeResponse(entry));
      return 0;
    }

    if (cmd === 'install') {
      const rawTarget = (strFlag(flags, 'target') || 'all').toLowerCase();
      const valid: InstallTarget[] = ['workbuddy', 'doubao', 'qwen', 'claude', 'all'];
      if (!valid.includes(rawTarget as InstallTarget)) {
        console.error(`不支持的安装目标：${rawTarget}（可选：workbuddy | doubao | qwen | claude | all）`);
        return 1;
      }
      const res = installSkills(rawTarget as InstallTarget);
      if (boolFlag(flags, 'json')) {
        console.log(JSON.stringify(res, null, 2));
        return 0;
      }
      console.log(`已同步 Skill（未覆盖 ~/.quceku/ 档案与历史快照）：`);
      for (const item of res.results) {
        console.log(`- ${item.label}：${item.destination}（${item.installedSkills.join(', ')}）`);
      }
      return 0;
    }

    if (cmd === 'doctor') {
      const report = runDoctor();
      if (boolFlag(flags, 'json')) {
        console.log(JSON.stringify(report, null, 2));
        return 0;
      }
      console.log(`Node：${report.node_version}（${report.node_ok ? '正常' : '需升级至 >=20'}）`);
      console.log(`档案目录：${report.archive_root}（${report.archive_healthy ? '健康' : '异常'}｜快照 ${report.snapshots_count} 份）`);
      console.log(`Pro 登录态：${report.pro_auth.logged_in ? `已登录（尾号 ${report.pro_auth.key_tail}｜${report.pro_auth.expired ? '已过期' : '有效'}）` : '未登录'}`);
      for (const t of report.targets) {
        console.log(`- ${t.label}：${t.installed_count > 0 ? `已装 ${t.installed_count} 个` : '未安装'}（${t.path}）`);
      }
      return 0;
    }

    if (cmd === 'brief') {
      const res = await loadBriefs({
        source: strFlag(flags, 'source'),
        useful: strFlag(flags, 'useful'),
        ignore: strFlag(flags, 'ignore'),
      });
      if (boolFlag(flags, 'json')) {
        console.log(JSON.stringify(res, null, 2));
        return 0;
      }
      if (res.feedback_saved) console.log(res.feedback_saved);
      console.log(`周期精选与偏好记录（来源：${res.source_used}｜已按偏好过滤 ${res.filtered_out_count} 条）`);
      for (const item of res.items) {
        console.log(`\n${item.level_label}｜[${item.topic}] ${item.title}`);
        console.log(`  ${item.summary}`);
        console.log(`  建议：${item.action}${item.related_code ? `（暗号 /quceku ${item.related_code}）` : ''}`);
      }
      return 0;
    }

    if (cmd === 'run') {
      const engine = positionals[1];
      if (engine === 'ops-board') {
        const res = runOpsBoard({
          sycmPath: strFlag(flags, 'sycm'),
          wxtPath: strFlag(flags, 'wxt'),
          returnsPath: strFlag(flags, 'returns'),
          outPath: strFlag(flags, 'out'),
          saveMap: boolFlag(flags, 'save-map'),
          sample: boolFlag(flags, 'sample'),
        });
        if (boolFlag(flags, 'json')) {
          console.log(JSON.stringify(res, null, 2));
          return 0;
        }
        console.log(`已生成离线诊断看板：${res.htmlPath}`);
        res.morningSummary.forEach((line, idx) => console.log(`${idx + 1}. ${line}`));
        console.log(`三时间状态：源数据更新 ${res.timestamps.source_updated_at}｜任务执行时间 ${res.timestamps.executed_at}｜内容截止时间 ${res.timestamps.data_cutoff_at}`);
        return 0;
      }
      if (engine === 'sku-margin') {
        const res = runSkuMargin({
          inputPath: strFlag(flags, 'input'),
          outPath: strFlag(flags, 'out'),
          sample: boolFlag(flags, 'sample'),
        });
        if (boolFlag(flags, 'json')) {
          console.log(JSON.stringify(res, null, 2));
          return 0;
        }
        console.log(`已生成 SKU 毛利体检板：${res.htmlPath}`);
        console.log(`共 ${res.totalCount} 个 SKU，红灯预警 ${res.alertCount} 个（破价 ${res.priceBreakCount} 个 / 倒贴 ${res.lossCount} 个）`);
        console.log(`三时间状态：源数据更新 ${res.timestamps.source_updated_at}｜任务执行时间 ${res.timestamps.executed_at}｜内容截止时间 ${res.timestamps.data_cutoff_at}`);
        return 0;
      }
      if (engine === 'return-pxi') {
        const res = runReturnPxi({
          inputPath: strFlag(flags, 'input'),
          outPath: strFlag(flags, 'out'),
          cardsOutPath: strFlag(flags, 'cards-out'),
          sample: boolFlag(flags, 'sample'),
        });
        if (boolFlag(flags, 'json')) {
          console.log(
            JSON.stringify(
              {
                htmlPath: res.htmlPath,
                cardsPath: res.cardsPath,
                snapshotId: res.snapshotId,
                timestamps: res.timestamps,
                totalCount: res.totalCount,
                totalRefund: res.totalRefund,
                counts: res.counts,
                bucketSummaries: res.bucketSummaries,
                actionCards: res.actionCards,
              },
              null,
              2,
            ),
          );
          return 0;
        }
        console.log(`已生成退货归因看板：${res.htmlPath}`);
        console.log(`已生成三端一页改错单：${res.cardsPath}`);
        console.log(`聚类统计：仓库物流 ${res.counts['仓库物流']} / 图文色差与美工 ${res.counts['图文色差/美工']} / 尺码规格 ${res.counts['尺码规格']} / 异常凑单/无理由退 ${res.counts['异常凑单/无理由退']}`);
        console.log(`三时间状态：源数据更新 ${res.timestamps.source_updated_at}｜任务执行时间 ${res.timestamps.executed_at}｜内容截止时间 ${res.timestamps.data_cutoff_at}`);
        return 0;
      }
      console.error(`未知本地引擎：${engine || '（未指定）'}（可选：ops-board | sku-margin | return-pxi）`);
      return 1;
    }

    if (cmd === 'archive' && positionals[1] === 'summary') {
      const mode = strFlag(flags, 'mode') || 'all';
      const summary = generateArchiveSummary();
      if (boolFlag(flags, 'json')) {
        console.log(JSON.stringify(summary.portable_json, null, 2));
        return 0;
      }
      if (mode === 'boss') {
        console.log(summary.boss_markdown);
      } else if (mode === 'portable') {
        console.log(summary.portable_markdown);
      } else {
        console.log(`${summary.boss_markdown}\n\n---\n\n${summary.portable_markdown}`);
      }
      return 0;
    }

    if (cmd === 'login') {
      const res = await loginWithCode({
        code: positionals[1],
        fromPositional: Boolean(positionals[1]),
        apiBaseUrl: strFlag(flags, 'api'),
      });
      if (res.data?.warning) console.warn(res.data.warning);
      if (!res.ok) {
        console.error(res.message);
        return 1;
      }
      console.log(res.message);
      return 0;
    }

    if (cmd === 'status') {
      const res = await fetchProStatus({ apiBaseUrl: strFlag(flags, 'api') });
      if (boolFlag(flags, 'json')) {
        console.log(JSON.stringify(res, null, 2));
        return res.ok ? 0 : 1;
      }
      console[res.ok ? 'log' : 'error'](res.message);
      return res.ok ? 0 : 1;
    }

    if (cmd === 'sync') {
      const res = await syncProManifest({ apiBaseUrl: strFlag(flags, 'api') });
      if (boolFlag(flags, 'json')) {
        console.log(JSON.stringify(res, null, 2));
        return res.ok ? 0 : 1;
      }
      if (!res.ok) {
        console.error(res.message);
        return 1;
      }
      console.log(res.message);
      console.log(JSON.stringify(res.data, null, 2));
      return 0;
    }

    if (cmd === 'pull') {
      const weaponId = positionals[1] || '';
      const res = await pullProWeapon(weaponId, { apiBaseUrl: strFlag(flags, 'api') });
      if (!res.ok) {
        console.error(res.message);
        return 1;
      }
      console.log(res.message);
      return 0;
    }

    console.error(`未知命令：${cmd}。运行 \`quceku --help\` 查看可用命令。`);
    return 1;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
