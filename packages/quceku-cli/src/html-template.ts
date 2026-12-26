import type { TriTimestamps } from './types.js';

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeJsonForScript(payload: unknown): string {
  return JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export interface OfflineHtmlOptions {
  title: string;
  subtitle: string;
  badge: string;
  timestamps: TriTimestamps;
  isSample?: boolean;
  payload: unknown;
  bodyHtml: string;
  clientScript: string;
}

/**
 * Generates a 100% self-contained offline HTML report in quceku warm-paper (#FAF9F5) + clay (#D97757) editorial style.
 * Zero external CDN, fonts, scripts, stylesheets, or network calls.
 */
export function renderOfflineHtml(options: OfflineHtmlOptions): string {
  const sampleBanner = options.isSample
    ? `<div class="sample-banner">虚构脱敏样板 · 「禾木居家旗舰店」演示数据，不含任何真实店铺隐私。</div>`
    : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(options.title)} · 趣策库离线快照</title>
<style>
  :root {
    --bg: #FAF9F5;
    --surface: #F0EDE4;
    --surface-card: #FFFFFF;
    --line: #DDD7C9;
    --line-strong: #C9C2B2;
    --ink: #141413;
    --ink-2: #57554E;
    --ink-3: #78756C;
    --clay: #D97757;
    --clay-accent: #B84B2A;
    --sage: #C8D3C2;
    --oat: #E6DFD3;
    --ok: #2F6F5B;
    --warn: #9E3422;
    --muted-bg: #E7E2D6;
    --font-serif: "Noto Serif SC", "Source Han Serif SC", "Songti SC", Georgia, serif;
    --font-sans: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
    --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font-family: var(--font-sans);
    line-height: 1.55;
    padding: 24px 16px 56px;
  }
  .wrap { max-width: 1120px; margin: 0 auto; }
  .sample-banner {
    background: var(--oat);
    border: 1px solid var(--line-strong);
    color: var(--ink-2);
    font-size: 13px;
    padding: 8px 14px;
    border-radius: 8px;
    margin-bottom: 16px;
  }
  .hero {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 16px;
    padding: 24px 28px;
    margin-bottom: 18px;
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 16px;
    align-items: flex-start;
  }
  .badge {
    display: inline-block;
    background: var(--clay);
    color: #141413;
    font-size: 12px;
    font-weight: 600;
    padding: 3px 10px;
    border-radius: 999px;
    margin-bottom: 8px;
  }
  h1 {
    font-family: var(--font-serif);
    font-size: 26px;
    margin: 0 0 6px;
    letter-spacing: -0.01em;
  }
  .subtitle { color: var(--ink-2); font-size: 14px; margin: 0; }
  .actions { display: flex; gap: 8px; align-items: center; }
  .btn {
    border: 1px solid var(--line-strong);
    background: var(--bg);
    color: var(--ink);
    font-size: 13px;
    padding: 7px 14px;
    border-radius: 8px;
    cursor: pointer;
    font-family: inherit;
  }
  .btn-primary {
    background: var(--clay);
    border-color: var(--clay-accent);
    color: #141413;
    font-weight: 600;
  }
  .timestamps {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 10px;
    margin-bottom: 18px;
  }
  .ts-card {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 10px 14px;
    font-size: 12px;
  }
  .ts-label { color: var(--ink-3); display: block; margin-bottom: 2px; }
  .ts-val { font-family: var(--font-mono); color: var(--ink); font-weight: 600; }
  .kpis {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
    gap: 12px;
    margin-bottom: 18px;
  }
  .kpi {
    background: var(--surface-card);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 14px 16px;
  }
  .kpi.kpi-missing {
    background: var(--muted-bg);
    color: var(--ink-3);
    border-style: dashed;
  }
  .kpi-label { font-size: 12px; color: var(--ink-2); }
  .kpi-val {
    font-size: 22px;
    font-weight: 700;
    margin: 4px 0 2px;
    font-variant-numeric: tabular-nums;
  }
  .kpi-missing .kpi-val { font-size: 14px; font-weight: 600; color: var(--ink-3); }
  .kpi-note { font-size: 12px; color: var(--ink-3); }
  .section {
    background: var(--surface-card);
    border: 1px solid var(--line);
    border-radius: 14px;
    padding: 18px 20px;
    margin-bottom: 18px;
  }
  .section h2 {
    font-family: var(--font-serif);
    font-size: 18px;
    margin: 0 0 12px;
  }
  .summary-list { margin: 0; padding-left: 18px; color: var(--ink); font-size: 14px; }
  .summary-list li { margin-bottom: 6px; }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 12px;
    align-items: center;
  }
  select, input[type="search"] {
    border: 1px solid var(--line-strong);
    background: var(--bg);
    color: var(--ink);
    padding: 6px 10px;
    border-radius: 8px;
    font-size: 13px;
    font-family: inherit;
  }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td {
    text-align: left;
    padding: 9px 10px;
    border-bottom: 1px solid var(--line);
    vertical-align: top;
  }
  th { color: var(--ink-2); font-weight: 600; background: var(--surface); }
  tr.row-alert td { background: rgba(217, 119, 87, 0.08); }
  tr.clickable { cursor: pointer; }
  tr.clickable:hover td { background: rgba(217, 119, 87, 0.14); }
  .tag-red { color: var(--warn); font-weight: 700; }
  .tag-ok { color: var(--ok); font-weight: 600; }
  .tag-muted { color: var(--ink-3); background: var(--muted-bg); padding: 2px 6px; border-radius: 4px; font-size: 12px; }
  .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 14px; }
  .grid-3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; }
  .card {
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 14px;
  }
  .card h3 { margin: 0 0 8px; font-size: 15px; font-family: var(--font-serif); }
  .drill-box {
    margin-top: 12px;
    background: var(--surface);
    border: 1px solid var(--line-strong);
    border-radius: 10px;
    padding: 12px 14px;
    font-size: 13px;
  }
  .footer {
    margin-top: 24px;
    font-size: 12px;
    color: var(--ink-3);
    text-align: center;
  }
  @media print {
    .no-print { display: none !important; }
    body { background: #FFFFFF; padding: 0; }
    .section, .hero, .kpi, .ts-card { break-inside: avoid; }
  }
</style>
</head>
<body>
<div class="wrap">
  ${sampleBanner}
  <header class="hero">
    <div>
      <span class="badge">${escapeHtml(options.badge)}</span>
      <h1>${escapeHtml(options.title)}</h1>
      <p class="subtitle">${escapeHtml(options.subtitle)}</p>
    </div>
    <div class="actions no-print">
      <button class="btn btn-primary" type="button" onclick="window.print()">只读打印快照</button>
    </div>
  </header>
  <section class="timestamps" aria-label="三时间状态">
    <div class="ts-card"><span class="ts-label">源数据更新</span><span class="ts-val">${escapeHtml(options.timestamps.source_updated_at)}</span></div>
    <div class="ts-card"><span class="ts-label">任务执行时间</span><span class="ts-val">${escapeHtml(options.timestamps.executed_at)}</span></div>
    <div class="ts-card"><span class="ts-label">内容截止时间</span><span class="ts-val">${escapeHtml(options.timestamps.data_cutoff_at)}</span></div>
  </section>
  ${options.bodyHtml}
  <footer class="footer">趣策库本机离线快照 · 断网可开的单文件页面 · 原始表格未离开本机</footer>
</div>
<script id="quceku-payload" type="application/json">${safeJsonForScript(options.payload)}</script>
<script>
(function () {
  const rawEl = document.getElementById('quceku-payload');
  const PAYLOAD = rawEl ? JSON.parse(rawEl.textContent || '{}') : {};
  ${options.clientScript}
})();
</script>
</body>
</html>`;
}
