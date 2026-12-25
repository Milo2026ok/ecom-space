import { generateArchiveSummary } from './archive.js';
import { formatCodeResponse, loadBriefs, resolveCodeEntry } from './brief.js';
import { runOpsBoard } from './engines/ops-board.js';
import { runReturnPxi } from './engines/return-pxi.js';
import { runSkuMargin } from './engines/sku-margin.js';
import { installSkills, runDoctor } from './installer.js';
import { fetchProStatus, loginWithCode, pullProWeapon, syncProManifest } from './pro-client.js';
import type { InstallTarget } from './types.js';

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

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
  return flags[name] === true;
}

function printHelp(): void {
  console.log(
    [
      'quceku — 趣策库（quceku.app）本地离线电商运营 CLI & Agent Skills 安装器',
      '',
      '常用命令：',
      '  quceku install --target workbuddy|doubao|qwen|claude|all   安装/同步 Agent Skill（绝不覆盖 ~/.quceku/ 档案）',
      '  quceku doctor [--json]                                     体检安装目录、环境与 ~/.quceku/ 健康度',
      '  quceku brief [--source <url|file>] [--useful <t>] [--ignore <t>]   拉取降噪内参并记录取舍',
      '  quceku <108-114> | quceku try <108-114> [--sample]         命中短视频暗号，查看样板或运行本地引擎',
      '  quceku run ops-board --sycm <表> --wxt <表> [--returns <表>] [--save-map] [--out <html>] [--sample]',
      '  quceku run sku-margin --input <表> [--out <html>] [--sample]',
      '  quceku run return-pxi --input <表> [--out <html>] [--cards-out <md>] [--sample]',
      '  quceku archive summary [--mode boss|portable|all] [--json] 汇总老板版与个人可带走脱敏版复盘',
      '  quceku login [--api <url>]                                 隐藏输入登录 Pro（短期 Token 存入 auth.json）',
      '  quceku status | sync | pull <weaponId>                     查询 Pro 状态、同步清单、拉取工具包',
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
      console.log(`降噪内参（来源：${res.source_used}｜已按偏好过滤 ${res.filtered_out_count} 条）`);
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
