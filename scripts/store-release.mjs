#!/usr/bin/env node
/**
 * 商店发布配置与预检 CLI
 *
 *   node scripts/store-release.mjs check
 *   node scripts/store-release.mjs verify --dist dist
 *   node scripts/store-release.mjs preflight [--dist dist] [--no-remote] [--repo owner/repo]
 *   node scripts/store-release.mjs rollback --to <40位提交SHA> [--repo owner/repo] [--execute]
 *
 * 只读原则：check / verify / preflight 不写任何远端资源；rollback 默认只打印计划，
 * 只有显式传入 --execute 才会通过 gh 执行回滚。
 * 不读取任何 GitHub Secret 或 Cloudflare 密钥值。
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import process from 'node:process';
import {
  STORE_API_BASE_ENV,
  STORE_ONLINE_ENABLED_ENV,
  MAIN_PAYMENT_API_BASE_ENV,
  UNLOCK_API_BASE_ENV,
  buildRollbackPlan,
  validateStoreReleaseConfig,
  verifyBuiltSite,
  verifyStoreBackendContract,
} from './store-release-lib.mjs';

function parseArgs(argv) {
  const positionals = [];
  const options = {};
  const flags = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        flags.add(key);
      } else {
        options[key] = next;
        i += 1;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { command: positionals[0] || 'help', options, flags };
}

function shellQuote(value) {
  const text = String(value);
  if (/^[A-Za-z0-9_./:=@-]+$/.test(text)) return text;
  return `"${text.replace(/(["\\$`])/g, '\\$1')}"`;
}

function formatCommand(args) {
  return `gh ${args.map(shellQuote).join(' ')}`;
}

function inferRepo() {
  try {
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const match = url.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/i);
    return match ? match[1] : '';
  } catch {
    return '';
  }
}

function gitInfo() {
  const info = { commit: '', branch: '', dirty: null, statusLines: 0 };
  try {
    info.commit = execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    info.branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const porcelain = execFileSync('git', ['status', '--porcelain'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    info.statusLines = porcelain.split(/\r?\n/).filter(Boolean).length;
    info.dirty = info.statusLines > 0;
  } catch {
    // 非 git 环境时保持空值
  }
  return info;
}

function printConfigSummary(result) {
  const { config } = result;
  console.log('[store-release] 商店发布配置');
  console.log(
    `  - ${STORE_API_BASE_ENV}: ${config.apiBase ? config.apiBase : '未配置（商店保持静态 / 人工核单模式）'}`
  );
  console.log(
    `  - ${STORE_ONLINE_ENABLED_ENV}: ${config.onlineEnabled ? 'true（在线收款开启）' : 'false（默认关闭）'}`
  );
  console.log(
    `  - 主站 ${MAIN_PAYMENT_API_BASE_ENV}: ${config.hasMainPaymentBase ? '已配置（保持不变）' : '未配置（保持不变）'}`
  );
  console.log(
    `  - 主站 ${UNLOCK_API_BASE_ENV}: ${
      config.unlockBase ? config.unlockBase : '未配置（主站解锁页保持静态演示回退）'
    }`
  );
  if (config.sharedWorkerDomain) {
    console.log(
      '  - 部署形态: 同域共享 Worker（主站收款/兑换地址与商店 API 根地址相同，按路径隔离；主站 JS 仍禁止商店专属标记）'
    );
  }
  for (const warning of result.warnings) console.log(`  [warn] ${warning}`);
  for (const error of result.errors) console.error(`  [error] ${error}`);
}

function runCheck() {
  const result = validateStoreReleaseConfig(process.env, {
    siteUrl: process.env.SITE_URL,
  });
  printConfigSummary(result);
  if (!result.ok) {
    console.error('[store-release] 配置检查失败');
    process.exitCode = 1;
    return result;
  }
  console.log('[store-release] 配置检查通过');
  return result;
}

function runVerify(options) {
  const distDir = options.dist || 'dist';
  const result = validateStoreReleaseConfig(process.env, {
    siteUrl: process.env.SITE_URL,
  });
  printConfigSummary(result);
  const distResult = verifyBuiltSite({ distDir, config: result.config });
  console.log('[store-release] 构建产物隔离检查');
  console.log(`  - 目录: ${distDir}`);
  console.log(
    `  - 主站 HTML ${distResult.stats.mainHtmlFiles} 个 / 引用脚本 ${distResult.stats.mainAssetsChecked} 个；商店 HTML ${distResult.stats.storeHtmlFiles} 个`
  );
  console.log(
    `  - 商店 API 地址出现在商店产物: ${distResult.stats.storeApiBaseInStorePage ? '是' : '否'}`
  );
  if (distResult.stats.sharedWorkerDomain) {
    console.log(
      `  - 同域共享 Worker 校验: 主站引用 /api/orders/ = ${
        distResult.stats.mainReferencesOrdersApi ? '是' : '否'
      }；V1鉴权入口(/v1/auth/login|cli.quceku.app) = ${distResult.stats.mainReferencesAuthEntry ? '是' : '否'}；主站商店专属标记 = ${
        distResult.stats.storeSpecificMarkersInMain.length
          ? distResult.stats.storeSpecificMarkersInMain.join(', ')
          : '无'
      }`
    );
  }
  for (const warning of distResult.warnings) console.log(`  [warn] ${warning}`);
  for (const error of distResult.errors) console.error(`  [error] ${error}`);
  if (!result.ok || !distResult.ok) {
    console.error('[store-release] 构建校验失败');
    process.exitCode = 1;
    return;
  }
  console.log('[store-release] 构建校验通过');
}

function safeGh(args) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function auditGitHub(repo) {
  const audit = { available: false, warnings: [], summary: [] };
  if (!repo) {
    audit.warnings.push('未识别 GitHub 仓库（可通过 --repo owner/repo 指定），跳过远程只读核对');
    return audit;
  }
  try {
    safeGh(['--version']);
  } catch {
    audit.warnings.push('未找到 gh CLI，跳过远程只读核对');
    return audit;
  }
  audit.available = true;

  // 1) 仓库变量：只读取名称与公开构建变量用于校验，不读取、不打印任何 Secret 值
  try {
    const raw = safeGh([
      'variable',
      'list',
      '--repo',
      repo,
      '--json',
      'name,value,updatedAt',
    ]);
    const vars = JSON.parse(raw);
    const byName = new Map(vars.map((item) => [item.name, item.value]));
    audit.summary.push(
      `仓库 Variables: ${
        vars.length
          ? vars.map((item) => item.name).sort().join(', ')
          : '无（商店两个变量均未配置 → 商店默认关闭在线收款）'
      }`
    );
    const remoteConfig = validateStoreReleaseConfig(
      {
        [STORE_API_BASE_ENV]: byName.get(STORE_API_BASE_ENV) ?? '',
        [STORE_ONLINE_ENABLED_ENV]: byName.get(STORE_ONLINE_ENABLED_ENV) ?? '',
        [MAIN_PAYMENT_API_BASE_ENV]: byName.get(MAIN_PAYMENT_API_BASE_ENV) ?? '',
        [UNLOCK_API_BASE_ENV]: byName.get(UNLOCK_API_BASE_ENV) ?? '',
        SITE_URL: 'https://quceku.app',
      },
      { siteUrl: 'https://quceku.app' }
    );
    if (!remoteConfig.ok) {
      for (const error of remoteConfig.errors) {
        audit.warnings.push(`仓库变量校验失败: ${error}`);
      }
    } else {
      audit.summary.push(
        `商店变量远端校验: 通过（API 基址 ${
          remoteConfig.config.apiBase ? '已配置' : '未配置'
        }，在线收款 ${remoteConfig.config.onlineEnabled ? '开启' : '关闭'}）`
      );
    }
  } catch (error) {
    audit.warnings.push(
      `读取仓库 Variables 失败（只读）: ${String(error.message || error).split('\n')[0]}`
    );
  }

  // 2) Pages 配置与部署能力（只读）
  try {
    const raw = safeGh(['api', `repos/${repo}/pages`]);
    const pages = JSON.parse(raw);
    audit.summary.push(
      `Pages: build_type=${pages.build_type || 'unknown'}, cname=${pages.cname || 'none'}, url=${
        pages.html_url || 'unknown'
      }, https_enforced=${pages.https_enforced}`
    );
  } catch (error) {
    audit.warnings.push(
      `读取 Pages 配置失败（只读）: ${String(error.message || error).split('\n')[0]}`
    );
  }

  // 3) github-pages 环境的部署分支策略与保护规则
  try {
    const raw = safeGh(['api', `repos/${repo}/environments/github-pages`]);
    const envInfo = JSON.parse(raw);
    const rules = (envInfo.protection_rules || []).map((rule) => rule.type).join(', ') || 'none';
    let branches = '';
    if (envInfo.deployment_branch_policy?.custom_branch_policies) {
      try {
        const policyRaw = safeGh([
          'api',
          `repos/${repo}/environments/github-pages/deployment-branch-policies`,
        ]);
        const policies = JSON.parse(policyRaw);
        branches = (policies.branch_policies || []).map((p) => p.name).join(', ');
      } catch {
        branches = 'unknown';
      }
    }
    audit.summary.push(
      `部署环境 github-pages: protection=${rules}, custom_branch_policies=${
        envInfo.deployment_branch_policy?.custom_branch_policies ?? false
      }${branches ? `, allowed_branches=${branches}` : ''}`
    );
  } catch (error) {
    audit.warnings.push(
      `读取部署环境失败（只读）: ${String(error.message || error).split('\n')[0]}`
    );
  }

  // 4) 最近 Pages 工作流运行结论
  try {
    const raw = safeGh([
      'run',
      'list',
      '--repo',
      repo,
      '--workflow',
      'deploy-pages.yml',
      '--limit',
      '3',
      '--json',
      'databaseId,headSha,conclusion,event,createdAt',
    ]);
    const runs = JSON.parse(raw);
    audit.summary.push(
      `最近 deploy-pages.yml: ${
        runs.length
          ? runs
              .map(
                (run) =>
                  `${String(run.headSha).slice(0, 7)} ${run.conclusion || 'running'} (${run.event})`
              )
              .join('; ')
          : '无运行记录'
      }`
    );
  } catch (error) {
    audit.warnings.push(
      `读取工作流运行记录失败（只读）: ${String(error.message || error).split('\n')[0]}`
    );
  }

  return audit;
}

function runPreflight(options, flags) {
  const envResult = validateStoreReleaseConfig(process.env, {
    siteUrl: process.env.SITE_URL,
  });
  printConfigSummary(envResult);

  const git = gitInfo();
  console.log('[store-release] 预检上下文');
  if (git.commit) {
    console.log(`  - 提交: ${git.commit} (${git.branch})`);
    if (git.dirty) {
      console.log(`  - [warn] 工作区有 ${git.statusLines} 项未提交改动`);
    }
  } else {
    console.log('  - 提交: 未知（非 git 工作区）');
  }

  const backendResult = verifyStoreBackendContract({ repoRoot: process.cwd() });
  console.log('[store-release] 后端发布契约（只读静态核对）');
  console.log(
    `  - Worker 迁移: ${
      backendResult.stats.migrations.length ? backendResult.stats.migrations.join(', ') : '未找到'
    }`
  );
  console.log(
    `  - 0001 基础表: ${backendResult.stats.hasCoreTablesMigration ? '是' : '否'}；0002 人工流水唯一索引: ${
      backendResult.stats.hasTradeNoUniqueIndex ? '是' : '否'
    }；0003 主站会员卡密表: ${backendResult.stats.hasMembershipCodesMigration ? '是' : '否'}`
  );
  console.log(
    `  - 0010 账号/购物车/订单行/教程: ${
      backendResult.stats.hasAccountsCartMigration ? '是' : '否（未包含 0010 或结构不完整）'
    }`
  );
  console.log(
    `  - 生产/仅人工安全默认: ${backendResult.stats.safeDefaults ? '通过' : '未通过'}；[vars] 敏感项: ${
      backendResult.stats.secretKeysInVars.length
        ? backendResult.stats.secretKeysInVars.join(', ')
        : '无'
    }`
  );
  const returnConfig = backendResult.stats.returnConfig;
  console.log(
    `  - 生产回跳配置: ${backendResult.stats.returnConfigOk ? '通过' : '未通过'}（PUBLIC_SITE_URL=${
      returnConfig.publicSiteUrl || '未设置'
    }；ALLOWED_ORIGINS=${returnConfig.allowedOrigins || '未设置'}；ALLOWED_RETURN_ORIGINS=${
      returnConfig.allowedReturnOrigins || '未设置'
    }）`
  );
  for (const error of backendResult.errors) console.error(`  [error] ${error}`);

  const distDir = options.dist || (fs.existsSync('dist') ? 'dist' : '');
  let distResult = { ok: true, errors: [], warnings: [], stats: null };
  if (distDir) {
    distResult = verifyBuiltSite({ distDir, config: envResult.config });
    console.log(
      `  - 构建产物: ${distDir}（主站 HTML ${distResult.stats?.mainHtmlFiles ?? 0} 个，商店 HTML ${
        distResult.stats?.storeHtmlFiles ?? 0
      } 个，主站脚本 ${distResult.stats?.mainAssetsChecked ?? 0} 个）`
    );
    for (const warning of distResult.warnings) console.log(`  [warn] ${warning}`);
    for (const error of distResult.errors) console.error(`  [error] ${error}`);
  } else {
    console.log('  - 构建产物: 未找到 dist/（跳过产物隔离校验）');
  }

  let audit = { available: false, warnings: [], summary: [] };
  if (!flags.has('no-remote')) {
    const repo = options.repo || inferRepo();
    audit = auditGitHub(repo);
    console.log('[store-release] GitHub 只读核对（不读取 Secret 值、不修改远端）');
    for (const line of audit.summary) console.log(`  - ${line}`);
    for (const warning of audit.warnings) console.log(`  [warn] ${warning}`);
  }

  const hardErrors = [
    ...envResult.errors,
    ...backendResult.errors,
    ...(distDir ? distResult.errors : []),
  ];
  if (hardErrors.length || !envResult.ok || !backendResult.ok || (distDir && !distResult.ok)) {
    console.error('[store-release] 预检未通过');
    process.exitCode = 1;
    return;
  }
  console.log('[store-release] 预检通过（未执行任何部署或远端写入）');
}

function runRollback(options, flags) {
  const repo = options.repo || inferRepo();
  const plan = buildRollbackPlan({ repo, targetRef: options.to || '' });
  if (!plan.ok) {
    for (const error of plan.errors) console.error(`[error] ${error}`);
    console.error('用法: node scripts/store-release.mjs rollback --to <已知良好提交SHA|tag|branch> [--repo owner/repo] [--execute]');
    process.exitCode = 1;
    return;
  }
  const execute = flags.has('execute');
  console.log(
    `[store-release] 回滚计划（${execute ? '执行模式 --execute' : '仅打印，不改远端'}）`
  );
  for (const step of plan.steps) {
    console.log(`- ${step.label}`);
    console.log(`  ${formatCommand(step.args)}`);
  }
  for (const note of plan.notes) console.log(`  * ${note}`);

  if (!execute) return;
  for (const step of plan.steps) {
    console.log(`[store-release] 执行: ${formatCommand(step.args)}`);
    execFileSync('gh', step.args, { stdio: 'inherit' });
  }
  console.log('[store-release] 回滚命令已提交；请在 GitHub Actions 页面确认发布结论');
}

function printHelp() {
  console.log(`商店发布配置与预检 CLI（不读取密钥、不主动操作云资源）

用法:
  node scripts/store-release.mjs check
      校验 PUBLIC_STORE_API_BASE / PUBLIC_STORE_ONLINE_ENABLED / PUBLIC_UNLOCK_API_BASE（默认关闭在线收款）
  node scripts/store-release.mjs verify --dist dist
      在 check 基础上校验构建产物：跨域隔离时主站页面不得混入商店 API 地址；同域共享 Worker 时主站必须引用 /api/orders/ 与 V1 合法鉴权入口（/v1/auth/login 或 cli.quceku.app）且不得出现商店专属路径/配置标记；在线收款开关与产物一致
  node scripts/store-release.mjs preflight [--dist dist] [--no-remote] [--repo owner/repo]
      部署前只读预检：环境变量 + 后端迁移/安全默认/生产回跳配置静态核对 + git 状态 + 构建产物 + GitHub Variables/Pages/环境只读核对
  node scripts/store-release.mjs rollback --to <40位提交SHA> [--repo owner/repo] [--execute]
      生成回滚计划（默认只打印；--execute 才会调用 gh 关闭在线收款并重新部署已知良好提交）

环境变量:
  ${STORE_API_BASE_ENV}        商店专用 API 根地址（https，无末尾斜杠，可留空）
  ${STORE_ONLINE_ENABLED_ENV}  仅 "true" 开启在线收款；留空或 "false" 关闭
  ${MAIN_PAYMENT_API_BASE_ENV} 主站收款地址（只读对照，保持不变）
  ${UNLOCK_API_BASE_ENV}       主站卡密兑换 API 根地址（可留空 → 解锁页保持静态演示回退；与商店同址时按同域共享 Worker 校验）
`);
}

const { command, options, flags } = parseArgs(process.argv.slice(2));
switch (command) {
  case 'check':
    runCheck();
    break;
  case 'verify':
    runVerify(options);
    break;
  case 'preflight':
    runPreflight(options, flags);
    break;
  case 'rollback':
    runRollback(options, flags);
    break;
  case 'help':
  default:
    printHelp();
    break;
}
