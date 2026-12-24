/**
 * 管理后台控制台 HTML（隐藏路径 /c/<CONSOLE_PATH> 返回的唯一页面）
 * ---------------------------------------------------------------------------
 * 100% 自包含单页应用：
 *  - 零外部 CDN / 字体 / 脚本 / 样式 / 图片，严格遵守 Worker CSP 策略：
 *    default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline';
 *    connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'
 *  - 所有接口调用均为同源相对路径（/api/admin/...）；
 *  - 所有动态渲染字段严格 HTML 转义或使用 textContent，绝不使用内联事件属性，杜绝 XSS；
 *  - 暖纸 + 陶土审美，手机端（390px）单手操作 + 桌面端（1366px+）宽屏看板双端适配。
 */
export const CONSOLE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="referrer" content="no-referrer">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%23C85A32'/%3E%3Cpath d='M16 6l8 4.5v11L16 26l-8-4.5v-11L16 6zm0 19.5V15m8-4.5L16 15l-8-4.5' fill='none' stroke='%23fff' stroke-width='2.1' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E">
<title>电商策库 · 管理后台</title>
<style>
  :root {
    --bg: #FAF8F4;
    --surface: #FFFFFF;
    --surface-2: #F4F0E8;
    --surface-hover: #FCFBF8;
    --ink: #1C1917;
    --muted: #6B655E;
    --subtle: #968E84;
    --line: #E8E2D8;
    --line-strong: #D6CEC1;
    --accent: #C85A32;
    --accent-hover: #B04B27;
    --accent-soft: rgba(200, 90, 50, 0.10);
    --accent-border: rgba(200, 90, 50, 0.28);
    --ok: #15803D;
    --ok-bg: #ECFDF3;
    --ok-border: #BBF7D0;
    --warn: #B45309;
    --warn-bg: #FEF7E6;
    --warn-border: #FDE2B0;
    --danger: #DC2626;
    --danger-hover: #B91C1C;
    --danger-bg: #FEF2F2;
    --danger-border: #FECACA;
    --info: #1D4ED8;
    --info-bg: #EFF6FF;
    --info-border: #BFDBFE;
    --neutral-bg: #F3EFE8;
    --neutral-ink: #57534E;
    --shadow-sm: 0 1px 2px rgba(28, 25, 23, 0.04);
    --shadow-md: 0 8px 24px rgba(28, 25, 23, 0.08);
    --shadow-drawer: -12px 0 36px rgba(28, 25, 23, 0.14);
    --radius-sm: 8px;
    --radius-md: 12px;
    --radius-lg: 16px;
    --font-sans: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", system-ui, sans-serif;
    --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    --nav-h: 58px;
    --bottom-h: 62px;
  }

  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--bg);
    color: var(--ink);
    font-family: var(--font-sans);
    font-size: 14px;
    line-height: 1.55;
    -webkit-font-smoothing: antialiased;
    max-width: 100%;
    overflow-x: clip;
  }
  button, input, select, textarea {
    font: inherit;
    color: inherit;
  }
  button { cursor: pointer; }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  .num, .mono { font-variant-numeric: tabular-nums; }
  .mono { font-family: var(--font-mono); }
  .hidden { display: none !important; }
  .sr-only {
    position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
    overflow: hidden; clip: rect(0, 0, 0, 0); border: 0;
  }

  /* ==================== Auth Gate ==================== */
  .auth-wrap {
    min-height: 100dvh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px 16px;
    background:
      radial-gradient(ellipse 80% 50% at 50% -10%, rgba(200, 90, 50, 0.07), transparent 70%),
      var(--bg);
  }
  .auth-card {
    width: 100%;
    max-width: 428px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-md);
    overflow: hidden;
  }
  .auth-accent-bar {
    height: 4px;
    background: linear-gradient(90deg, var(--accent), #DF845E);
  }
  .auth-body {
    padding: 28px 24px 26px;
  }
  .auth-brand {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 20px;
  }
  .brand-mark {
    width: 38px;
    height: 38px;
    border-radius: 10px;
    background: var(--accent);
    color: #fff;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    box-shadow: 0 2px 8px rgba(200, 90, 50, 0.28);
  }
  .brand-mark.sm { width: 30px; height: 30px; border-radius: 8px; }
  .auth-title {
    margin: 0;
    font-size: 19px;
    font-weight: 700;
    letter-spacing: -0.01em;
    color: var(--ink);
  }
  .auth-sub {
    margin: 2px 0 0;
    font-size: 13px;
    color: var(--muted);
  }
  .field-label {
    display: block;
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
    margin-bottom: 6px;
  }
  .input-wrap {
    position: relative;
    display: flex;
    align-items: center;
  }
  .input, .select, .textarea {
    width: 100%;
    min-height: 42px;
    padding: 9px 12px;
    background: var(--surface);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-sm);
    font-size: 14px;
    color: var(--ink);
    outline: none;
    transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }
  .input:focus, .select:focus, .textarea:focus {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .input[readonly] {
    background: var(--surface-2);
    color: var(--muted);
  }
  .input.has-icon-right { padding-right: 44px; }
  .textarea {
    min-height: 100px;
    resize: vertical;
    line-height: 1.6;
  }
  .icon-eye-btn {
    position: absolute;
    right: 4px;
    top: 50%;
    transform: translateY(-50%);
    width: 36px;
    height: 36px;
    border: 0;
    background: transparent;
    color: var(--muted);
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .icon-eye-btn:hover { background: var(--surface-2); color: var(--ink); }

  .persist-group {
    display: grid;
    gap: 8px;
    margin: 16px 0 18px;
  }
  .persist-opt {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--bg);
    cursor: pointer;
    transition: border-color 0.15s, background 0.15s;
  }
  .persist-opt:has(input:checked) {
    border-color: var(--accent-border);
    background: var(--accent-soft);
  }
  .persist-opt input {
    margin: 3px 0 0;
    accent-color: var(--accent);
    flex: none;
  }
  .persist-opt-title {
    display: block;
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
  }
  .persist-opt-desc {
    display: block;
    font-size: 12px;
    color: var(--muted);
    margin-top: 2px;
  }

  /* ==================== Switch / Checkbox ==================== */
  .check-row {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 9px 12px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--bg);
    cursor: pointer;
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
  }
  .check-row input[type="checkbox"] {
    width: 17px;
    height: 17px;
    accent-color: var(--accent);
    flex: none;
  }
  .sku-check-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
    gap: 8px;
  }
  .sku-check-item {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 7px 10px;
    border: 1px solid var(--line);
    border-radius: 7px;
    background: var(--bg);
    font-size: 12.5px;
    cursor: pointer;
    min-width: 0;
  }
  .sku-check-item input { accent-color: var(--accent); flex: none; }
  .sku-check-item span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  /* ==================== Buttons ==================== */
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 40px;
    padding: 0 15px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--line-strong);
    background: var(--surface);
    color: var(--ink);
    font-size: 13.5px;
    font-weight: 600;
    white-space: nowrap;
    transition: background 0.15s, border-color 0.15s, color 0.15s, opacity 0.15s;
  }
  .btn:hover:not(:disabled) { background: var(--surface-2); }
  .btn:disabled { opacity: 0.52; cursor: not-allowed; }
  .btn-primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #FFFFFF;
  }
  .btn-primary:hover:not(:disabled) {
    background: var(--accent-hover);
    border-color: var(--accent-hover);
  }
  .btn-ok {
    background: var(--ok);
    border-color: var(--ok);
    color: #FFFFFF;
  }
  .btn-ok:hover:not(:disabled) { background: #166534; border-color: #166534; }
  .btn-danger {
    background: var(--danger);
    border-color: var(--danger);
    color: #FFFFFF;
  }
  .btn-danger:hover:not(:disabled) { background: var(--danger-hover); border-color: var(--danger-hover); }
  .btn-danger-outline {
    background: var(--danger-bg);
    border-color: var(--danger-border);
    color: var(--danger);
  }
  .btn-danger-outline:hover:not(:disabled) { background: #FEE2E2; }
  .btn-ghost {
    background: transparent;
    border-color: transparent;
    color: var(--muted);
  }
  .btn-ghost:hover:not(:disabled) { background: var(--surface-2); color: var(--ink); }
  .btn-sm {
    min-height: 32px;
    padding: 0 10px;
    font-size: 12.5px;
    border-radius: 7px;
  }
  .btn-xs {
    min-height: 28px;
    padding: 0 8px;
    font-size: 12px;
    border-radius: 6px;
  }
  .btn-block { width: 100%; min-height: 44px; font-size: 14.5px; }

  /* ==================== Alerts ==================== */
  .alert {
    padding: 10px 12px;
    border-radius: var(--radius-sm);
    font-size: 13px;
    line-height: 1.5;
    margin-bottom: 14px;
    border: 1px solid transparent;
  }
  .alert-danger {
    background: var(--danger-bg);
    border-color: var(--danger-border);
    color: #991B1B;
  }
  .alert-warn {
    background: var(--warn-bg);
    border-color: var(--warn-border);
    color: #92400E;
  }
  .alert-info {
    background: var(--surface-2);
    border-color: var(--line-strong);
    color: var(--ink);
  }
  .alert-ok {
    background: var(--ok-bg);
    border-color: var(--ok-border);
    color: #166534;
  }

  /* ==================== App Shell & Header ==================== */
  .app-shell {
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
  }
  .topbar {
    position: sticky;
    top: 0;
    z-index: 30;
    background: rgba(250, 248, 244, 0.94);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    border-bottom: 1px solid var(--line);
  }
  .topbar-inner {
    max-width: 1360px;
    margin: 0 auto;
    height: var(--nav-h);
    padding: 0 16px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .topbar-left {
    display: flex;
    align-items: center;
    gap: 9px;
    min-width: 0;
  }
  .topbar-title {
    font-size: 15px;
    font-weight: 700;
    letter-spacing: -0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .desktop-nav {
    display: none;
    align-items: center;
    gap: 3px;
    background: var(--surface-2);
    padding: 4px;
    border-radius: 10px;
    border: 1px solid var(--line);
  }
  .desktop-nav-btn {
    border: 0;
    background: transparent;
    color: var(--muted);
    padding: 6px 10px;
    border-radius: 7px;
    font-size: 13px;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    white-space: nowrap;
    transition: background 0.15s, color 0.15s, box-shadow 0.15s;
  }
  .desktop-nav-btn:hover { color: var(--ink); }
  .desktop-nav-btn.active {
    background: var(--surface);
    color: var(--accent);
    box-shadow: var(--shadow-sm);
  }
  .nav-dot-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: 999px;
    background: var(--accent);
    color: #fff;
    font-size: 11px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .nav-dot-badge.is-danger {
    background: var(--danger);
  }
  .topbar-right {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
  }
  .sync-time {
    display: none;
    font-size: 12px;
    color: var(--subtle);
    margin-right: 4px;
  }

  /* Mobile marketing sub-switcher */
  .mobile-subbar {
    display: flex;
    margin-bottom: 12px;
  }
  .mobile-subbar .segmented {
    width: 100%;
  }

  /* ==================== Main Content ==================== */
  .main-wrap {
    flex: 1;
    width: 100%;
    max-width: 1360px;
    margin: 0 auto;
    padding: 16px 14px calc(var(--bottom-h) + 28px + env(safe-area-inset-bottom));
  }

  .section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin: 0 0 12px;
    flex-wrap: wrap;
  }
  .section-title {
    margin: 0;
    font-size: 15.5px;
    font-weight: 700;
    color: var(--ink);
  }
  .section-sub {
    font-size: 12.5px;
    color: var(--muted);
  }

  /* ==================== Cards & Grids ==================== */
  .card {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-sm);
  }
  .card-pad { padding: 16px; }
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
    margin-bottom: 14px;
  }
  .kpi-card {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    padding: 14px;
    box-shadow: var(--shadow-sm);
    text-align: left;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    transition: border-color 0.15s, transform 0.15s, box-shadow 0.15s;
  }
  .kpi-card.clickable { cursor: pointer; }
  .kpi-card.clickable:hover {
    border-color: var(--accent-border);
    box-shadow: 0 4px 14px rgba(200, 90, 50, 0.08);
    transform: translateY(-1px);
  }
  .kpi-card.highlight-warn {
    border-color: var(--warn-border);
    background: linear-gradient(180deg, #FFFDF8 0%, #FFFFFF 100%);
  }
  .kpi-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .kpi-label {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--muted);
  }
  .kpi-value {
    font-size: 24px;
    font-weight: 700;
    line-height: 1.15;
    letter-spacing: -0.02em;
    color: var(--ink);
    word-break: break-word;
  }
  .kpi-value.accent { color: var(--accent); }
  .kpi-value.warn { color: var(--warn); }
  .kpi-value.ok { color: var(--ok); }
  .kpi-foot {
    font-size: 11.5px;
    color: var(--subtle);
    line-height: 1.4;
  }
  .kpi-cta {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--accent);
  }

  .quick-metrics {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    margin-bottom: 14px;
  }
  .mini-stat {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 12px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    font-size: 12.5px;
    color: var(--muted);
    text-align: left;
  }
  .mini-stat:hover { border-color: var(--line-strong); background: var(--surface-hover); }
  .mini-stat strong { font-size: 15px; color: var(--ink); }

  .overview-two-col {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
  }

  /* ==================== Badges ==================== */
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 600;
    line-height: 1.5;
    border: 1px solid transparent;
    white-space: nowrap;
  }
  .badge-dot {
    width: 6px;
    height: 6px;
    border-radius: 999px;
    background: currentColor;
    flex: none;
  }
  .badge-ok { background: var(--ok-bg); color: var(--ok); border-color: var(--ok-border); }
  .badge-warn { background: var(--warn-bg); color: var(--warn); border-color: var(--warn-border); }
  .badge-danger { background: var(--danger-bg); color: var(--danger); border-color: var(--danger-border); }
  .badge-info { background: var(--info-bg); color: var(--info); border-color: var(--info-border); }
  .badge-accent { background: var(--accent-soft); color: var(--accent); border-color: var(--accent-border); }
  .badge-neutral { background: var(--neutral-bg); color: var(--neutral-ink); border-color: var(--line); }

  /* ==================== Status Key-Value List ==================== */
  .kv-list {
    display: grid;
    gap: 0;
  }
  .kv-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    padding: 9px 0;
    border-bottom: 1px solid var(--line);
    font-size: 13px;
  }
  .kv-row:last-child { border-bottom: 0; padding-bottom: 0; }
  .kv-key { color: var(--muted); flex: none; }
  .kv-val {
    color: var(--ink);
    font-weight: 500;
    text-align: right;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .quick-search-row {
    display: flex;
    gap: 8px;
    margin-top: 10px;
  }
  .quick-search-row .input { flex: 1; min-width: 0; }
  .quick-links {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 12px;
  }

  /* ==================== Filters & Search ==================== */
  .filter-bar {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-bottom: 14px;
    padding: 12px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-sm);
  }
  .filter-top {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .search-box {
    position: relative;
    flex: 1;
    min-width: 0;
  }
  .search-box .search-icon {
    position: absolute;
    left: 11px;
    top: 50%;
    transform: translateY(-50%);
    color: var(--subtle);
    pointer-events: none;
    display: inline-flex;
  }
  .search-box .input {
    padding-left: 34px;
    padding-right: 36px;
  }
  .search-clear {
    position: absolute;
    right: 4px;
    top: 50%;
    transform: translateY(-50%);
    width: 30px;
    height: 30px;
    border: 0;
    background: transparent;
    color: var(--subtle);
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .search-clear:hover { background: var(--surface-2); color: var(--ink); }

  .segmented {
    display: inline-flex;
    padding: 3px;
    border-radius: 9px;
    background: var(--surface-2);
    border: 1px solid var(--line);
    gap: 2px;
    max-width: 100%;
  }
  .seg-btn {
    flex: 1;
    min-height: 34px;
    padding: 0 10px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
    font-size: 12.5px;
    font-weight: 600;
    white-space: nowrap;
  }
  .seg-btn.active {
    background: var(--surface);
    color: var(--ink);
    box-shadow: var(--shadow-sm);
  }

  .pill-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .pill {
    min-height: 32px;
    padding: 0 11px;
    border-radius: 999px;
    border: 1px solid var(--line-strong);
    background: var(--bg);
    color: var(--muted);
    font-size: 12.5px;
    font-weight: 600;
    white-space: nowrap;
    transition: all 0.15s;
  }
  .pill:hover { border-color: var(--accent-border); color: var(--ink); }
  .pill.active {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }

  .result-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 10px;
    font-size: 12.5px;
    color: var(--muted);
    flex-wrap: wrap;
  }

  /* ==================== Tables & Mobile Cards ==================== */
  .desktop-table-wrap { display: none; }
  .mobile-card-list { display: grid; gap: 10px; }

  .order-card {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    padding: 13px 14px;
    box-shadow: var(--shadow-sm);
    cursor: pointer;
    transition: border-color 0.15s, box-shadow 0.15s;
    min-width: 0;
  }
  .order-card.static-card { cursor: default; }
  .order-card:not(.static-card):hover {
    border-color: var(--accent-border);
    box-shadow: 0 4px 12px rgba(28, 25, 23, 0.06);
  }
  .order-card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 8px;
  }
  .order-card-badges {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }
  .order-amount {
    font-size: 16px;
    font-weight: 700;
    color: var(--ink);
    flex: none;
  }
  .order-id-line {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 6px;
    min-width: 0;
  }
  .order-id-text {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--ink);
    overflow-wrap: anywhere;
  }
  .order-sku {
    font-size: 14px;
    font-weight: 600;
    color: var(--ink);
    margin-bottom: 6px;
    overflow-wrap: anywhere;
  }
  .order-meta-line {
    font-size: 12.5px;
    color: var(--muted);
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    margin-bottom: 4px;
    overflow-wrap: anywhere;
  }
  .order-card-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px dashed var(--line);
    font-size: 12px;
    color: var(--subtle);
    flex-wrap: wrap;
  }
  .order-card-more {
    color: var(--accent);
    font-weight: 600;
  }

  .data-table {
    width: 100%;
    border-collapse: collapse;
    background: var(--surface);
    font-size: 13px;
  }
  .data-table th {
    text-align: left;
    padding: 11px 12px;
    font-size: 12px;
    font-weight: 600;
    color: var(--muted);
    background: var(--surface-2);
    border-bottom: 1px solid var(--line);
    white-space: nowrap;
  }
  .data-table td {
    padding: 12px;
    border-bottom: 1px solid var(--line);
    vertical-align: top;
  }
  .data-table tbody tr {
    transition: background 0.12s;
  }
  .data-table tbody tr.clickable-row { cursor: pointer; }
  .data-table tbody tr.clickable-row:hover { background: var(--surface-hover); }
  .data-table tbody tr:last-child td { border-bottom: 0; }
  .cell-sub {
    display: block;
    font-size: 12px;
    color: var(--muted);
    margin-top: 3px;
    overflow-wrap: anywhere;
  }
  .code-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 7px;
    border-radius: 6px;
    background: var(--surface-2);
    border: 1px solid var(--line);
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--ink);
    max-width: 100%;
    overflow-wrap: anywhere;
  }
  .action-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
  }

  /* ==================== Product Thumbnails & Uploader ==================== */
  .prod-cell {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    min-width: 0;
  }
  .prod-thumb {
    width: 52px;
    height: 52px;
    border-radius: 8px;
    border: 1px solid var(--line);
    background: var(--surface-2);
    object-fit: cover;
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    font-weight: 700;
    color: var(--muted);
    text-align: center;
    overflow: hidden;
  }
  .prod-thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .img-upload-box {
    display: flex;
    gap: 12px;
    align-items: flex-start;
    padding: 12px;
    border: 1px dashed var(--line-strong);
    border-radius: var(--radius-sm);
    background: var(--bg);
    flex-wrap: wrap;
  }
  .img-preview-box {
    width: 96px;
    height: 96px;
    border-radius: 10px;
    border: 1px solid var(--line);
    background: var(--surface);
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    flex: none;
    color: var(--subtle);
    font-size: 12px;
    text-align: center;
    padding: 6px;
  }
  .img-preview-box img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .img-upload-ctrl {
    flex: 1;
    min-width: 180px;
    display: grid;
    gap: 8px;
  }

  /* ==================== SPU Grouped Product Cards ==================== */
  .spu-desktop-wrap {
    background: transparent !important;
    border: 0 !important;
    box-shadow: none !important;
    overflow: visible !important;
  }
  .spu-group-list {
    display: grid;
    gap: 14px;
  }
  .spu-group-card {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-sm);
    overflow: hidden;
    min-width: 0;
  }
  .spu-group-card.is-store-pro {
    border-color: var(--accent-border);
    background: linear-gradient(180deg, #FFFDFB 0%, #FFFFFF 100%);
  }
  .spu-group-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px 14px;
    padding: 13px 15px;
    background: #FCFBF8;
    border-bottom: 1px solid var(--line);
    flex-wrap: wrap;
  }
  .spu-group-card.is-store-pro .spu-group-head {
    background: #FDF6F2;
  }
  .spu-group-head-main {
    display: flex;
    align-items: flex-start;
    gap: 11px;
    min-width: 0;
    flex: 1 1 240px;
  }
  .spu-group-title-row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .spu-group-title {
    font-size: 15px;
    font-weight: 700;
    color: var(--ink);
    overflow-wrap: anywhere;
  }
  .spu-group-meta {
    margin-top: 3px;
    font-size: 12px;
    color: var(--muted);
    display: flex;
    flex-wrap: wrap;
    gap: 3px 10px;
    overflow-wrap: anywhere;
  }
  .spu-group-desc {
    margin-top: 5px;
    font-size: 12px;
    color: var(--muted);
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .spu-group-actions {
    display: flex;
    align-items: center;
    gap: 7px;
    flex-wrap: wrap;
    flex: none;
  }
  .spu-sku-table-wrap {
    overflow-x: auto;
  }
  .spu-sku-mobile-list {
    display: grid;
    gap: 0;
  }
  .spu-sku-mobile-item {
    padding: 12px 14px;
    border-bottom: 1px dashed var(--line);
    min-width: 0;
  }
  .spu-sku-mobile-item:last-child {
    border-bottom: 0;
  }
  .spec-chip {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 700;
    border: 1px solid var(--accent-border);
    background: var(--accent-soft);
    color: var(--accent);
    white-space: nowrap;
  }
  .spec-chip.is-empty {
    border-color: var(--line-strong);
    background: var(--surface-2);
    color: var(--muted);
    font-weight: 600;
  }

  /* ==================== Sourcing, Margin & Feishu Notify ==================== */
  a.btn, a.btn:hover {
    text-decoration: none;
  }
  .btn-upstream {
    border-color: var(--accent-border);
    background: var(--accent-soft);
    color: var(--accent);
    text-decoration: none !important;
  }
  .btn-upstream:hover:not(:disabled) {
    background: rgba(200, 90, 50, 0.16);
    border-color: var(--accent);
    color: var(--accent-hover);
    text-decoration: none !important;
  }
  .margin-strip {
    margin-top: 6px;
    padding: 5px 8px;
    border-radius: 7px;
    background: #FBF8F3;
    border: 1px solid var(--line);
    font-size: 11.5px;
    line-height: 1.5;
    color: var(--muted);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 6px;
  }
  .margin-strip-sep {
    color: var(--line-strong);
  }
  .margin-chip {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 1px 6px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    border: 1px solid var(--ok-border);
    background: var(--ok-bg);
    color: var(--ok);
    white-space: nowrap;
  }
  .margin-chip.is-warn {
    border-color: var(--warn-border);
    background: var(--warn-bg);
    color: var(--warn);
  }
  .margin-chip.is-negative {
    border-color: var(--accent-border);
    background: var(--accent-soft);
    color: var(--accent-hover);
  }
  .margin-preview-box {
    margin-top: 6px;
    padding: 8px 10px;
    border-radius: var(--radius-sm);
    background: #FBF8F3;
    border: 1px dashed var(--line-strong);
    font-size: 12.5px;
    color: var(--muted);
    line-height: 1.55;
  }
  .margin-preview-box.is-warn {
    background: var(--warn-bg);
    border-color: var(--warn-border);
    color: #92400E;
  }
  .margin-preview-box.is-ok {
    background: var(--ok-bg);
    border-color: var(--ok-border);
    color: #166534;
  }
  .order-amount-stack {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 3px;
    flex: none;
  }
  .order-profit-badge {
    display: inline-flex;
    align-items: center;
    padding: 1px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    line-height: 1.45;
    border: 1px solid var(--ok-border);
    background: var(--ok-bg);
    color: var(--ok);
    white-space: nowrap;
  }
  .order-profit-badge.is-warn {
    border-color: var(--warn-border);
    background: var(--warn-bg);
    color: var(--warn);
  }
  .order-profit-badge.is-danger {
    border-color: var(--danger-border);
    background: var(--danger-bg);
    color: var(--danger);
  }
  .sourcing-order-card {
    border-color: var(--accent-border);
    background: linear-gradient(180deg, #FFFDF9 0%, #FFFFFF 100%);
  }
  .order-profit-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    margin-bottom: 10px;
  }
  .order-profit-tile {
    padding: 9px 11px;
    border-radius: var(--radius-sm);
    background: var(--bg);
    border: 1px solid var(--line);
    min-width: 0;
  }
  .order-profit-tile-label {
    font-size: 11.5px;
    color: var(--muted);
    margin-bottom: 2px;
  }
  .order-profit-tile-val {
    font-size: 16px;
    font-weight: 700;
    color: var(--ink);
  }
  .order-profit-tile-val.is-ok { color: var(--ok); }
  .order-profit-tile-val.is-warn { color: var(--warn); }
  .order-profit-tile-val.is-danger { color: var(--danger); }
  .feishu-card {
    margin-bottom: 16px;
    border-color: var(--line-strong);
  }
  .feishu-status-strip {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    padding: 10px 12px;
    border-radius: var(--radius-sm);
    background: var(--bg);
    border: 1px solid var(--line);
    margin-bottom: 14px;
  }
  .feishu-status-badges {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .feishu-webhook-preview {
    font-size: 12px;
    color: var(--muted);
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .feishu-input-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .feishu-input-row .input {
    flex: 1 1 220px;
    min-width: 0;
  }
  .feishu-guide-line {
    padding: 9px 11px;
    border-radius: var(--radius-sm);
    background: #FBF8F3;
    border: 1px solid var(--line);
    font-size: 12.5px;
    color: var(--muted);
    line-height: 1.55;
    margin-bottom: 12px;
  }
  .feishu-logs-section {
    margin-top: 16px;
    padding-top: 14px;
    border-top: 1px solid var(--line);
  }
  .feishu-log-item {
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--bg);
    min-width: 0;
  }
  .feishu-log-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    flex-wrap: wrap;
    margin-bottom: 5px;
  }
  .feishu-log-summary {
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
    overflow-wrap: anywhere;
  }
  .feishu-log-meta {
    margin-top: 4px;
    font-size: 12px;
    color: var(--muted);
    display: flex;
    flex-wrap: wrap;
    gap: 4px 10px;
    overflow-wrap: anywhere;
  }
  .feishu-log-error {
    margin-top: 4px;
    font-size: 12px;
    color: var(--danger);
    overflow-wrap: anywhere;
  }
  .feishu-log-error.is-muted {
    color: var(--muted);
  }

  /* ==================== Settings Layout ==================== */
  .settings-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
  }
  .char-counter {
    font-size: 12px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .char-counter.is-warn { color: var(--warn); font-weight: 600; }

  /* ==================== Stock Grid & Import ==================== */
  .stock-layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
  }
  .stock-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }
  .stock-card {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    padding: 13px 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    box-shadow: var(--shadow-sm);
  }
  .stock-card.is-low {
    border-color: var(--warn-border);
    background: linear-gradient(180deg, #FFFDF7 0%, #FFFFFF 100%);
  }
  .stock-info { min-width: 0; flex: 1; }
  .stock-name {
    font-size: 14px;
    font-weight: 600;
    color: var(--ink);
    overflow-wrap: anywhere;
  }
  .stock-sub {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-top: 4px;
    font-size: 12px;
    color: var(--muted);
  }
  .stock-right {
    display: flex;
    align-items: center;
    gap: 12px;
    flex: none;
  }
  .stock-qty-box { text-align: right; }
  .stock-qty {
    font-size: 20px;
    font-weight: 700;
    line-height: 1.1;
  }
  .stock-qty.low { color: var(--warn); }
  .stock-qty.zero { color: var(--danger); }
  .stock-qty.ok { color: var(--ok); }
  .stock-qty-detail {
    font-size: 11px;
    color: var(--subtle);
    margin-top: 2px;
  }
  .form-row { margin-bottom: 12px; }
  .form-grid-2 {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }
  .form-grid-3 {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }
  .form-hint {
    font-size: 12px;
    color: var(--muted);
    margin-top: 5px;
    line-height: 1.5;
  }

  /* ==================== Drawer ==================== */
  .drawer-backdrop {
    position: fixed;
    inset: 0;
    z-index: 60;
    background: rgba(28, 25, 23, 0.45);
    backdrop-filter: blur(2px);
    display: flex;
    justify-content: flex-end;
    align-items: flex-end;
  }
  .drawer-panel {
    width: 100%;
    height: 92dvh;
    background: var(--bg);
    border-radius: 18px 18px 0 0;
    box-shadow: var(--shadow-drawer);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    animation: drawerUp 0.18s ease-out;
  }
  @keyframes drawerUp {
    from { transform: translateY(20px); opacity: 0.7; }
    to { transform: translateY(0); opacity: 1; }
  }
  @keyframes drawerSlideLeft {
    from { transform: translateX(24px); opacity: 0.75; }
    to { transform: translateX(0); opacity: 1; }
  }
  .drawer-grab {
    width: 38px;
    height: 4px;
    border-radius: 99px;
    background: var(--line-strong);
    margin: 8px auto 0;
    flex: none;
  }
  .drawer-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
    padding: 12px 16px;
    background: var(--surface);
    border-bottom: 1px solid var(--line);
    flex: none;
  }
  .drawer-title-group { min-width: 0; flex: 1; }
  .drawer-order-id {
    font-size: 15px;
    font-weight: 700;
    color: var(--ink);
    overflow-wrap: anywhere;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
  }
  .drawer-badges {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 6px;
  }
  .drawer-close {
    width: 40px;
    height: 40px;
    border-radius: 10px;
    border: 1px solid var(--line);
    background: var(--bg);
    color: var(--muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
  }
  .drawer-close:hover { background: var(--surface-2); color: var(--ink); }
  .drawer-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    padding: 14px 16px calc(24px + env(safe-area-inset-bottom));
    display: block;
  }
  .drawer-body > * { margin-bottom: 14px; }
  .drawer-body > *:last-child { margin-bottom: 0; }
  .drawer-section {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    padding: 14px;
  }
  .drawer-section-title {
    margin: 0 0 10px;
    font-size: 13.5px;
    font-weight: 700;
    color: var(--ink);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  /* ==================== Danger / Collapsible Action Box ==================== */
  .danger-box {
    border: 1px solid var(--danger-border);
    background: #FFFBFB;
    border-radius: var(--radius-md);
    overflow: hidden;
  }
  .danger-summary {
    list-style: none;
    cursor: pointer;
    padding: 12px 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    font-size: 13.5px;
    font-weight: 700;
    color: var(--danger);
    background: var(--danger-bg);
    user-select: none;
  }
  .danger-summary::-webkit-details-marker { display: none; }
  .danger-inner {
    padding: 14px;
    border-top: 1px solid var(--danger-border);
  }
  .collapsible-box {
    border: 1px solid var(--line);
    background: var(--surface);
    border-radius: var(--radius-md);
    overflow: hidden;
  }
  .collapsible-summary {
    list-style: none;
    cursor: pointer;
    padding: 12px 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    font-size: 13.5px;
    font-weight: 700;
    color: var(--ink);
    background: var(--surface-2);
    user-select: none;
  }
  .collapsible-summary::-webkit-details-marker { display: none; }
  .collapsible-inner {
    padding: 14px;
    border-top: 1px solid var(--line);
  }

  /* ==================== Timeline ==================== */
  .timeline {
    position: relative;
    padding-left: 18px;
    display: grid;
    gap: 12px;
  }
  .timeline::before {
    content: '';
    position: absolute;
    left: 5px;
    top: 6px;
    bottom: 6px;
    width: 2px;
    background: var(--line);
  }
  .tl-item { position: relative; }
  .tl-dot {
    position: absolute;
    left: -17px;
    top: 5px;
    width: 10px;
    height: 10px;
    border-radius: 999px;
    background: var(--surface);
    border: 2px solid var(--accent);
  }
  .tl-dot.ok { border-color: var(--ok); }
  .tl-dot.warn { border-color: var(--warn); }
  .tl-dot.danger { border-color: var(--danger); }
  .tl-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    font-size: 13px;
  }
  .tl-action { font-weight: 600; color: var(--ink); }
  .tl-time { font-size: 11.5px; color: var(--subtle); }
  .tl-note {
    margin-top: 3px;
    font-size: 12.5px;
    color: var(--muted);
    overflow-wrap: anywhere;
  }

  /* ==================== Multi-Source Pool & AI Ops Center ==================== */
  .sku-source-badges {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    margin-top: 5px;
  }
  .source-pool-list {
    display: grid;
    gap: 10px;
  }
  .source-pool-item {
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--bg);
    padding: 12px;
    min-width: 0;
  }
  .source-pool-item.is-primary {
    border-color: var(--accent-border);
    background: #FFFBF8;
  }
  .source-pool-item.is-out {
    border-color: var(--danger-border);
    background: #FFFDFD;
  }
  .source-pool-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    margin-bottom: 6px;
  }
  .source-pool-title {
    font-size: 14px;
    font-weight: 700;
    color: var(--ink);
    overflow-wrap: anywhere;
  }
  .source-pool-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    font-size: 12px;
    color: var(--muted);
    margin-bottom: 6px;
    overflow-wrap: anywhere;
  }
  .source-pool-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px dashed var(--line);
  }
  .monitor-config-box {
    padding: 12px;
    border-radius: var(--radius-sm);
    border: 1px dashed var(--line-strong);
    background: #FBF8F3;
    margin-bottom: 12px;
  }
  .order-sources-list {
    display: grid;
    gap: 7px;
    margin: 10px 0 12px;
  }
  .order-source-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 10px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--line);
    background: var(--bg);
    flex-wrap: wrap;
    min-width: 0;
  }
  .order-source-row.is-primary {
    border-color: var(--accent-border);
    background: #FFFBF8;
  }
  .order-source-info {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    min-width: 0;
    font-size: 12.5px;
  }
  .actual-sourcing-box {
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px dashed var(--line-strong);
  }
  .ai-ops-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
    margin-top: 14px;
  }
  .ai-ops-stack {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
    margin-top: 14px;
  }
  .ai-heartbeat-card {
    margin-bottom: 14px;
  }
  .ai-heartbeat-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }
  .ai-heartbeat-item {
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--bg);
    padding: 12px;
    min-width: 0;
  }
  .ai-heartbeat-item.is-online {
    border-color: var(--ok-border);
    background: #FAFEFB;
  }
  .ai-heartbeat-item.is-timeout {
    border-color: var(--danger-border);
    background: #FFFBFB;
  }
  .ai-heartbeat-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    margin-bottom: 6px;
  }
  .ai-heartbeat-summary {
    font-size: 13px;
    color: var(--ink);
    line-height: 1.45;
    overflow-wrap: anywhere;
    margin-bottom: 6px;
  }
  .ai-heartbeat-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    font-size: 12px;
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  .ai-heartbeat-alert-line {
    margin-top: 6px;
    padding: 5px 8px;
    border-radius: 6px;
    border: 1px solid var(--danger-border);
    background: var(--danger-soft);
    color: var(--danger);
    font-size: 11.5px;
    overflow-wrap: anywhere;
  }
  @media (min-width: 900px) {
    .ai-heartbeat-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  .ai-risk-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
    margin-bottom: 14px;
  }
  .ai-risk-card {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    padding: 12px 14px;
    min-width: 0;
  }
  .ai-risk-card.is-warn {
    border-color: var(--warn-border);
    background: #FFFDF8;
  }
  .ai-risk-card.is-danger {
    border-color: var(--danger-border);
    background: #FFFBFB;
  }
  .ai-risk-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 8px;
    font-size: 13px;
    font-weight: 700;
  }
  .ai-sku-chip-list {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .approval-list, .audit-list {
    display: grid;
    gap: 10px;
  }
  .approval-card, .audit-card {
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--bg);
    padding: 12px;
    min-width: 0;
  }
  .approval-card.is-pending {
    border-color: var(--danger-border);
    background: #FFFDFC;
  }
  .approval-card.is-approved {
    border-color: var(--info-border);
    background: #F8FBFF;
  }
  .approval-exec-line {
    margin-top: 6px;
    padding: 5px 8px;
    border-radius: 6px;
    background: var(--ok-bg);
    border: 1px solid var(--ok-border);
    color: #166534;
    font-size: 12px;
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    overflow-wrap: anywhere;
  }
  .approval-pending-exec-note {
    margin-top: 6px;
    padding: 5px 8px;
    border-radius: 6px;
    background: var(--info-bg);
    border: 1px solid var(--info-border);
    color: var(--info);
    font-size: 12px;
    line-height: 1.45;
  }
  .approval-head, .audit-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    margin-bottom: 6px;
  }
  .approval-summary {
    font-size: 13.5px;
    font-weight: 600;
    color: var(--ink);
    overflow-wrap: anywhere;
    margin-bottom: 4px;
  }
  .approval-meta, .audit-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    font-size: 12px;
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  .approval-diff-list {
    margin-top: 6px;
    padding: 7px 9px;
    border-radius: 6px;
    background: var(--surface);
    border: 1px solid var(--line);
    font-size: 12px;
    color: var(--ink);
    display: grid;
    gap: 3px;
    overflow-wrap: anywhere;
  }
  .approval-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 10px;
    padding-top: 8px;
    border-top: 1px dashed var(--line);
  }
  .audit-json-details {
    margin-top: 8px;
  }
  .audit-json-details summary {
    cursor: pointer;
    font-size: 12px;
    font-weight: 600;
    color: var(--accent);
    user-select: none;
  }
  .audit-json-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
    margin-top: 8px;
  }
  .audit-json-pre {
    margin: 0;
    padding: 9px 10px;
    border-radius: 7px;
    background: var(--surface);
    border: 1px solid var(--line);
    font-family: var(--font-mono);
    font-size: 11.5px;
    line-height: 1.45;
    max-height: 220px;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-all;
    max-width: 100%;
  }
  .token-reveal-box {
    padding: 12px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    border: 1px solid var(--accent-border);
    font-family: var(--font-mono);
    font-size: 13px;
    font-weight: 700;
    color: var(--ink);
    word-break: break-all;
    user-select: all;
  }
  .scoped-token-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }
  .scoped-token-item {
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--bg);
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
  .scoped-token-item.is-enabled {
    border-color: var(--ok-border);
    background: #FCFDFB;
  }
  .scoped-token-item.is-revoked {
    border-color: var(--line-strong);
    background: #FAF8F5;
  }
  .scoped-token-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .scoped-token-title {
    font-size: 13.5px;
    font-weight: 700;
    color: var(--ink);
  }
  .scoped-token-desc {
    font-size: 12px;
    color: var(--muted);
    line-height: 1.45;
  }
  .scoped-token-kv {
    display: grid;
    gap: 4px;
    padding: 8px 10px;
    border-radius: 7px;
    background: var(--surface);
    border: 1px solid var(--line);
    font-size: 12px;
    min-width: 0;
  }
  .scoped-token-kv-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
  }
  .scoped-token-kv-row .kv-key {
    color: var(--muted);
    flex: none;
  }
  .scoped-token-kv-row .kv-val {
    color: var(--ink);
    text-align: right;
    min-width: 0;
    overflow-wrap: anywhere;
    word-break: break-all;
  }
  .token-prefix-chip {
    display: inline-block;
    padding: 1px 6px;
    border-radius: 5px;
    background: var(--surface-2);
    border: 1px solid var(--line);
    font-family: var(--font-mono);
    font-size: 11.5px;
    word-break: break-all;
    overflow-wrap: anywhere;
    max-width: 100%;
  }
  .scoped-token-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: auto;
    padding-top: 2px;
  }
  .legacy-token-panel {
    margin-top: 14px;
    padding-top: 14px;
    border-top: 1px dashed var(--line-strong);
  }
  .legacy-token-box {
    padding: 12px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--line-strong);
    background: var(--surface-2);
    min-width: 0;
  }
  .approval-filter-seg .seg-btn {
    padding: 0 9px;
  }
  .check-summary-card {
    margin-bottom: 14px;
    padding: 12px 14px;
    border-radius: var(--radius-md);
    border: 1px solid var(--info-border);
    background: #F8FBFF;
  }

  /* ==================== Bottom Mobile Navigation (6 Tabs) ==================== */
  .bottom-nav {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 40;
    background: rgba(255, 255, 255, 0.96);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    border-top: 1px solid var(--line);
    padding-bottom: env(safe-area-inset-bottom);
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
  }
  .bottom-nav-btn {
    position: relative;
    min-height: 54px;
    padding: 6px 1px;
    border: 0;
    background: transparent;
    color: var(--muted);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    font-size: 10.5px;
    font-weight: 600;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
  }
  .bottom-nav-btn.active { color: var(--accent); }
  .bottom-nav-btn.active::before {
    content: '';
    position: absolute;
    top: 0;
    left: 18%;
    right: 18%;
    height: 2.5px;
    border-radius: 0 0 4px 4px;
    background: var(--accent);
  }
  .bottom-nav-badge {
    position: absolute;
    top: 3px;
    right: calc(50% - 19px);
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    border-radius: 999px;
    background: var(--accent);
    color: #fff;
    font-size: 10px;
    font-weight: 700;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .bottom-nav-badge.is-danger {
    background: var(--danger);
  }

  /* ==================== Empty / Loading / Toast ==================== */
  .empty-state {
    padding: 36px 20px;
    text-align: center;
    color: var(--muted);
    background: var(--surface);
    border: 1px dashed var(--line-strong);
    border-radius: var(--radius-md);
  }
  .empty-title {
    font-size: 14.5px;
    font-weight: 600;
    color: var(--ink);
    margin-bottom: 4px;
  }
  .toast-stack {
    position: fixed;
    bottom: calc(var(--bottom-h) + 12px + env(safe-area-inset-bottom));
    left: 50%;
    transform: translateX(-50%);
    z-index: 90;
    width: calc(100% - 28px);
    max-width: 360px;
    display: grid;
    gap: 8px;
    pointer-events: none;
  }
  .toast {
    pointer-events: auto;
    padding: 9px 14px;
    border-radius: 10px;
    font-size: 13px;
    font-weight: 600;
    color: #fff;
    background: var(--ink);
    box-shadow: 0 8px 22px rgba(28, 25, 23, 0.22);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .toast.ok { background: var(--ok); }
  .toast.danger { background: var(--danger); }
  .toast.warn { background: var(--warn); }

  /* ==================== Confirm Modal & Quota Stats ==================== */
  .quota-stat-line {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--ink);
  }
  .quota-stat-line.is-full {
    color: var(--warn);
  }
  .member-actions-row {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .confirm-modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 80;
    background: rgba(28, 25, 23, 0.48);
    backdrop-filter: blur(2px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }
  .confirm-modal-card {
    width: 100%;
    max-width: 420px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-md);
    overflow: hidden;
  }
  .confirm-modal-head {
    padding: 14px 16px;
    border-bottom: 1px solid var(--line);
    background: var(--bg);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .confirm-modal-title {
    margin: 0;
    font-size: 15px;
    font-weight: 700;
    color: var(--ink);
  }
  .confirm-modal-body {
    padding: 16px;
    display: grid;
    gap: 12px;
  }
  .confirm-modal-target {
    padding: 10px 12px;
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    border: 1px solid var(--line);
    font-size: 12.5px;
    color: var(--muted);
    word-break: break-all;
  }
  .confirm-modal-foot {
    padding: 12px 16px;
    border-top: 1px solid var(--line);
    background: var(--bg);
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
  }

  .spin { animation: spin 0.8s linear infinite; }
  @keyframes spin {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
  }

  @media (max-width: 899px) {
    .input, .select, .textarea { font-size: 16px; }
    .topbar-right .btn-label-hide { display: none; }
  }

  /* ==================== Tutorials, Purchase Mode & Multi-Item Orders ==================== */
  .prod-meta-chips {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    margin-top: 5px;
  }
  .prod-delivery-chip {
    display: inline-flex;
    align-items: center;
    padding: 1px 7px;
    border-radius: 6px;
    font-size: 11px;
    font-weight: 500;
    background: var(--surface-2);
    border: 1px solid var(--line);
    color: var(--muted);
    max-width: 100%;
    overflow-wrap: anywhere;
  }
  .tutorial-section-card {
    margin-top: 16px;
    border-color: var(--line-strong);
  }
  .tutorial-toolbar {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-bottom: 12px;
  }
  .tutorial-toolbar-top {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .tutorial-cover-thumb {
    width: 44px;
    height: 44px;
    border-radius: 8px;
    border: 1px solid var(--line);
    background: var(--surface-2);
    color: var(--subtle);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 10.5px;
    font-weight: 600;
    overflow: hidden;
    flex: none;
  }
  .tutorial-cover-thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .tutorial-title-cell {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    min-width: 0;
  }
  .tutorial-sku-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .tutorial-sku-chip {
    display: inline-flex;
    align-items: center;
    padding: 1px 6px;
    border-radius: 5px;
    font-size: 11px;
    font-family: var(--font-mono);
    background: var(--surface-2);
    border: 1px solid var(--line);
    color: var(--ink);
    overflow-wrap: anywhere;
  }
  .tutorial-cover-preview {
    width: 100%;
    max-width: 240px;
    height: 112px;
    border-radius: var(--radius-sm);
    border: 1px dashed var(--line-strong);
    background: var(--bg);
    color: var(--subtle);
    font-size: 12px;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    margin-bottom: 8px;
  }
  .tutorial-cover-preview img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .order-items-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .order-line-card {
    padding: 11px 12px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--bg);
    min-width: 0;
  }
  .order-line-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    margin-bottom: 6px;
  }
  .order-line-title {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    min-width: 0;
    flex: 1 1 180px;
    font-size: 13.5px;
    font-weight: 700;
    color: var(--ink);
    overflow-wrap: anywhere;
  }
  .order-line-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 12px;
    font-size: 12.5px;
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  .order-line-code {
    margin-top: 8px;
    padding: 7px 9px;
    border-radius: 7px;
    background: var(--surface);
    border: 1px solid var(--line);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    font-size: 12px;
  }
  .order-line-fulfill-box {
    margin-top: 9px;
    border: 1px solid var(--accent-border);
    border-radius: 8px;
    background: var(--surface);
    overflow: hidden;
  }
  .order-line-fulfill-box > summary {
    list-style: none;
    cursor: pointer;
    padding: 8px 11px;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--accent);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .order-line-fulfill-box > summary::-webkit-details-marker { display: none; }
  .order-line-fulfill-box[open] > summary {
    border-bottom: 1px solid var(--line);
    background: #FFFBF8;
  }
  .order-line-fulfill-inner {
    padding: 10px 11px;
  }
  .order-line-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 8px;
  }
  .order-line-actions .btn { flex: 1 1 120px; }

  /* ==================== Desktop Layout (>= 900px) ==================== */
  @media (min-width: 900px) {
    .topbar-inner { padding: 0 24px; }
    .desktop-nav { display: inline-flex; }
    .sync-time { display: inline; }
    .bottom-nav { display: none; }
    .mobile-subbar { display: none; }
    .main-wrap { padding: 24px 24px 48px; }
    .kpi-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; }
    .kpi-card { padding: 18px; }
    .kpi-value { font-size: 28px; }
    .quick-metrics { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
    .overview-two-col { grid-template-columns: 1.1fr 0.9fr; gap: 16px; }
    .ai-risk-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
    .ai-ops-grid { grid-template-columns: 1.15fr 0.85fr; gap: 16px; align-items: start; }
    .scoped-token-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
    .audit-json-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .settings-grid { grid-template-columns: 1fr 1fr; gap: 16px; align-items: start; }
    .settings-span-2 { grid-column: 1 / -1; }
    .tutorial-toolbar-top { flex-direction: row; align-items: center; }
    .filter-top { flex-direction: row; align-items: center; }
    .desktop-table-wrap {
      display: block;
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: var(--radius-md);
      box-shadow: var(--shadow-sm);
      overflow-x: auto;
    }
    .mobile-card-list { display: none; }
    .stock-layout { grid-template-columns: 1.35fr 0.85fr; align-items: start; gap: 18px; }
    .stock-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .form-grid-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .form-grid-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .drawer-backdrop { align-items: stretch; }
    .drawer-panel {
      width: 620px;
      max-width: 92vw;
      height: 100dvh;
      border-radius: 0;
      border-left: 1px solid var(--line);
      animation: drawerSlideLeft 0.18s ease-out;
    }
    .drawer-grab { display: none; }
    .drawer-header { padding: 16px 20px; }
    .drawer-body { padding: 18px 20px 32px; }
    .toast-stack {
      bottom: 22px;
      right: 22px;
      left: auto;
      transform: none;
      width: auto;
      min-width: 240px;
      max-width: 380px;
    }
  }
</style>
</head>
<body>

<div id="toast-stack" class="toast-stack" aria-live="polite"></div>

<!-- ==================== Login Gate ==================== -->
<div id="auth-view" class="auth-wrap">
  <div class="auth-card">
    <div class="auth-accent-bar"></div>
    <div class="auth-body">
      <div class="auth-brand">
        <div class="brand-mark" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L3 7v10l9 5 9-5V7l-9-5z"/><path d="M12 22V12"/><path d="M21 7l-9 5-9-5"/></svg>
        </div>
        <div>
          <h1 class="auth-title">电商策库 · 管理后台</h1>
          <p class="auth-sub">订单核款、商品定价、优惠券、促销说明与库存中枢</p>
        </div>
      </div>

      <div id="auth-error" class="alert alert-danger hidden" role="alert"></div>
      <div id="auth-lock" class="alert alert-warn hidden" role="alert"></div>

      <form id="auth-form" autocomplete="off">
        <div class="form-row">
          <label class="field-label" for="auth-token-input">管理员口令</label>
          <div class="input-wrap">
            <input id="auth-token-input" class="input has-icon-right mono" type="password" placeholder="请输入管理员口令（ADMIN_TOKEN）" autocomplete="current-password" required>
            <button type="button" id="toggle-token-vis" class="icon-eye-btn" aria-label="显示或隐藏口令" title="显示或隐藏口令">
              <svg id="eye-icon-show" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
              <svg id="eye-icon-hide" class="hidden" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
            </button>
          </div>
        </div>

        <div class="persist-group" role="radiogroup" aria-label="口令保存方式">
          <label class="persist-opt">
            <input type="radio" name="token-persist" value="session" checked>
            <span>
              <span class="persist-opt-title">仅本次会话（关闭浏览器自动清除）</span>
              <span class="persist-opt-desc">保存在 sessionStorage，适合公共或临时电脑</span>
            </span>
          </label>
          <label class="persist-opt">
            <input type="radio" name="token-persist" value="local">
            <span>
              <span class="persist-opt-title">在此设备记住口令（适合个人常用手机）</span>
              <span class="persist-opt-desc">保存在 localStorage，下次打开免重复输入，可随时退出清除</span>
            </span>
          </label>
        </div>

        <button id="auth-submit-btn" type="submit" class="btn btn-primary btn-block">验证并进入控制台</button>
      </form>
    </div>
  </div>
</div>

<!-- ==================== Console App Shell ==================== -->
<div id="app-view" class="app-shell hidden">
  <header class="topbar">
    <div class="topbar-inner">
      <div class="topbar-left">
        <div class="brand-mark sm" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L3 7v10l9 5 9-5V7l-9-5z"/><path d="M12 22V12"/><path d="M21 7l-9 5-9-5"/></svg>
        </div>
        <span class="topbar-title">电商策库 · 控制台</span>
        <span id="topbar-mode-badge" class="badge badge-neutral">检测中</span>
      </div>

      <nav class="desktop-nav" aria-label="主导航">
        <button type="button" class="desktop-nav-btn active" data-tab="overview">概览</button>
        <button type="button" class="desktop-nav-btn" data-tab="orders">
          订单中心
          <span id="desktop-pending-badge" class="nav-dot-badge hidden">0</span>
        </button>
        <button type="button" class="desktop-nav-btn" data-tab="products">商品管理</button>
        <button type="button" class="desktop-nav-btn" data-tab="coupons">优惠券</button>
        <button type="button" class="desktop-nav-btn" data-tab="promo">促销与说明</button>
        <button type="button" class="desktop-nav-btn" data-tab="ai-ops">
          AI 运营
          <span id="desktop-ai-badge" class="nav-dot-badge is-danger hidden">0</span>
        </button>
        <button type="button" class="desktop-nav-btn" data-tab="memberships">会员与库存</button>
      </nav>

      <div class="topbar-right">
        <span id="last-sync-time" class="sync-time num"></span>
        <button type="button" id="btn-refresh" class="btn btn-sm" title="刷新数据" aria-label="刷新">
          <svg id="refresh-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
          <span class="btn-label-hide">刷新</span>
        </button>
        <button type="button" id="btn-logout" class="btn btn-sm btn-ghost" title="退出登录" aria-label="退出登录">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
          <span class="btn-label-hide">退出登录</span>
        </button>
      </div>
    </div>
  </header>

  <main class="main-wrap">
    <!-- ========== Tab 1: Overview ========== -->
    <section id="tab-overview" class="tab-panel" aria-label="概览">
      <div id="overview-kpis" class="kpi-grid"></div>
      <div id="overview-submetrics" class="quick-metrics"></div>

      <div class="overview-two-col">
        <div class="card card-pad">
          <div class="section-head">
            <h2 class="section-title">快捷查单</h2>
            <span class="section-sub">支持订单号、邮箱或 QQ 号、支付宝交易号、卡密、商品名</span>
          </div>
          <form id="quick-search-form" class="quick-search-row">
            <input id="quick-search-input" class="input" type="search" placeholder="输入订单号 / 邮箱或 QQ / 交易号 / 卡密…">
            <button type="submit" class="btn btn-primary">查单</button>
          </form>
          <div class="quick-links">
            <button type="button" class="pill" data-quick-filter="pending_manual">待核款人工单</button>
            <button type="button" class="pill" data-quick-filter="pending_fulfillment">待发货订单</button>
            <button type="button" class="pill" data-quick-filter="in_progress">履约中</button>
            <button type="button" class="pill" data-quick-filter="after_sale">售后中</button>
            <button type="button" class="pill" data-tab="products">商品管理</button>
            <button type="button" class="pill" data-tab="ai-ops">AI 运营中心</button>
            <button type="button" class="pill" data-tab="coupons">优惠券</button>
            <button type="button" class="pill" data-tab="promo">促销与说明</button>
          </div>
        </div>

        <div class="card card-pad">
          <div class="section-head">
            <h2 class="section-title">系统运行状态</h2>
            <span id="health-mode-tag" class="badge badge-neutral">--</span>
          </div>
          <div id="overview-health" class="kv-list"></div>
          <div class="quick-links">
            <a class="btn btn-sm" href="https://quceku.app/" target="_blank" rel="noopener noreferrer">打开主站 quceku.app ↗</a>
            <a class="btn btn-sm" href="https://quceku.app/store/" target="_blank" rel="noopener noreferrer">打开独立商店 /store/ ↗</a>
            <a class="btn btn-sm" href="https://quceku.app/store/terms/" target="_blank" rel="noopener noreferrer">查看会员说明 /store/terms/ ↗</a>
          </div>
        </div>
      </div>
    </section>

    <!-- ========== Tab 2: Orders ========== -->
    <section id="tab-orders" class="tab-panel hidden" aria-label="订单中心">
      <div class="filter-bar">
        <div class="filter-top">
          <div class="search-box">
            <span class="search-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            </span>
            <input id="order-search-input" class="input" type="search" placeholder="搜索订单号 / 邮箱或 QQ 号 / 支付宝交易号 / 卡密">
            <button type="button" id="order-search-clear" class="search-clear hidden" aria-label="清空搜索">×</button>
          </div>
          <div class="segmented" role="group" aria-label="订单来源筛选">
            <button type="button" class="seg-btn active" data-order-source="all">全部</button>
            <button type="button" class="seg-btn" data-order-source="store">商店单</button>
            <button type="button" class="seg-btn" data-order-source="site">主站会员单</button>
          </div>
        </div>
        <div id="order-status-pills" class="pill-row" role="group" aria-label="订单状态筛选">
          <button type="button" class="pill active" data-order-status="">全部</button>
          <button type="button" class="pill" data-order-status="PENDING">待核款</button>
          <button type="button" class="pill" data-order-status="PENDING_FULFILLMENT">待发货</button>
          <button type="button" class="pill" data-order-status="WAIT_RESTOCK">待补货</button>
          <button type="button" class="pill" data-order-status="IN_PROGRESS">履约中</button>
          <button type="button" class="pill" data-order-status="COMPLETED">已完成</button>
          <button type="button" class="pill" data-order-status="PAID">已支付</button>
          <button type="button" class="pill" data-order-status="AFTER_SALE">售后中</button>
          <button type="button" class="pill" data-order-status="REFUNDED">已退款</button>
          <button type="button" class="pill" data-order-status="CLOSED">已关闭</button>
        </div>
      </div>

      <div class="result-meta">
        <span id="orders-count-text" class="num">加载中…</span>
        <button type="button" id="orders-reset-btn" class="btn btn-xs btn-ghost hidden">重置筛选</button>
      </div>

      <div id="orders-desktop-wrap" class="desktop-table-wrap"></div>
      <div id="orders-mobile-list" class="mobile-card-list"></div>
    </section>

    <!-- ========== Tab 3: Products ========== -->
    <section id="tab-products" class="tab-panel hidden" aria-label="商品管理">
      <div class="filter-bar">
        <div class="filter-top">
          <div class="search-box">
            <span class="search-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            </span>
            <input id="product-search-input" class="input" type="search" placeholder="搜索 SKU / SPU / 商品名称 / 规格名">
            <button type="button" id="product-search-clear" class="search-clear hidden" aria-label="清空搜索">×</button>
          </div>
          <div class="segmented" role="group" aria-label="商品上架状态筛选">
            <button type="button" class="seg-btn active" data-product-status="all">全部</button>
            <button type="button" class="seg-btn" data-product-status="active">上架中</button>
            <button type="button" class="seg-btn" data-product-status="inactive">已下架</button>
          </div>
          <button type="button" id="btn-new-product" class="btn btn-primary">+ 新建商品</button>
        </div>
      </div>

      <div class="result-meta">
        <span id="products-count-text" class="num">加载中…</span>
        <span class="section-sub">保存商品后即以数据库动态配置为唯一权威</span>
      </div>

      <div id="products-desktop-wrap" class="desktop-table-wrap spu-desktop-wrap"></div>
      <div id="products-mobile-list" class="mobile-card-list"></div>
    </section>

    <!-- ========== Tab 4: Coupons ========== -->
    <section id="tab-coupons" class="tab-panel hidden" aria-label="优惠券管理">
      <div class="mobile-subbar">
        <div class="segmented" role="group" aria-label="营销子导航">
          <button type="button" class="seg-btn active" data-tab="coupons">优惠券管理</button>
          <button type="button" class="seg-btn" data-tab="promo">促销与说明</button>
        </div>
      </div>

      <div class="filter-bar">
        <div class="filter-top">
          <div class="search-box">
            <span class="search-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            </span>
            <input id="coupon-search-input" class="input" type="search" placeholder="搜索优惠码 / 标题">
            <button type="button" id="coupon-search-clear" class="search-clear hidden" aria-label="清空搜索">×</button>
          </div>
          <button type="button" id="btn-new-coupon" class="btn btn-primary">+ 新建优惠券</button>
        </div>
      </div>

      <div class="result-meta">
        <span id="coupons-count-text" class="num">加载中…</span>
      </div>

      <div id="coupons-desktop-wrap" class="desktop-table-wrap"></div>
      <div id="coupons-mobile-list" class="mobile-card-list"></div>
    </section>

    <!-- ========== Tab 5: Promo & Terms Settings ========== -->
    <section id="tab-promo" class="tab-panel hidden" aria-label="促销与说明">
      <div class="mobile-subbar">
        <div class="segmented" role="group" aria-label="营销子导航">
          <button type="button" class="seg-btn" data-tab="coupons">优惠券管理</button>
          <button type="button" class="seg-btn active" data-tab="promo">促销与说明</button>
        </div>
      </div>

      <div id="feishu-notify-card" class="card card-pad feishu-card">
        <div class="section-head">
          <div>
            <h2 class="section-title">飞书机器人 1 秒手机推送</h2>
            <span class="section-sub">支付成单、人工预约与低库存预警 1 秒直推飞书群，附带毛利与一键上游采购</span>
          </div>
          <div id="feishu-status-badges" class="feishu-status-badges">
            <span class="badge badge-neutral">加载中…</span>
          </div>
        </div>

        <div class="feishu-status-strip">
          <div class="feishu-webhook-preview">
            <span>当前 Webhook：</span>
            <span id="feishu-webhook-masked" class="mono">读取中…</span>
          </div>
          <div id="feishu-source-note" class="section-sub hidden"></div>
        </div>

        <div id="feishu-feedback" class="alert hidden" role="status"></div>

        <form id="feishu-notify-form" autocomplete="off">
          <div class="form-row">
            <label class="check-row">
              <input id="fn-enabled" type="checkbox">
              <span>启用飞书机器人推送</span>
            </label>
          </div>
          <div class="form-grid-2" style="margin-bottom:12px">
            <label class="check-row">
              <input id="fn-notify-paid" type="checkbox" checked>
              <span>新订单支付成功推送（推荐）</span>
            </label>
            <label class="check-row">
              <input id="fn-notify-manual" type="checkbox" checked>
              <span>人工预约单提醒</span>
            </label>
            <label class="check-row">
              <input id="fn-notify-low-stock" type="checkbox" checked>
              <span>卡密低库存 / 缺货预警</span>
            </label>
            <label class="check-row">
              <input id="fn-notify-ai-heartbeat" type="checkbox" checked>
              <span>云端 AI 店长掉线 / 恢复告警</span>
            </label>
          </div>

          <div class="form-grid-2">
            <div class="form-row">
              <label class="field-label" for="fn-webhook-url">飞书自定义机器人 Webhook 地址</label>
              <div class="feishu-input-row">
                <input id="fn-webhook-url" class="input mono" type="text" maxlength="500" autocomplete="off" placeholder="粘贴 https://open.feishu.cn/open-apis/bot/v2/hook/...（留空保持原配置）">
                <button type="button" id="btn-feishu-clear-webhook" class="btn btn-sm btn-danger-outline hidden">清除地址</button>
              </div>
              <div class="form-hint">仅支持飞书 / Lark 官方机器人地址，服务端脱敏保存，页面绝不回显明文。</div>
            </div>
            <div class="form-row">
              <label class="field-label" for="fn-signing-secret">安全加签密钥（选填）</label>
              <div class="feishu-input-row">
                <input id="fn-signing-secret" class="input mono" type="password" maxlength="256" autocomplete="new-password" placeholder="留空保持原密钥不变">
                <button type="button" id="btn-feishu-clear-secret" class="btn btn-sm btn-danger-outline hidden">清除密钥</button>
              </div>
              <div class="form-hint">如飞书群机器人开启了“签名校验”，请将密钥粘贴于此。</div>
            </div>
          </div>

          <div class="feishu-guide-line">
            飞书群 → 设置 → 群机器人 → 添加自定义机器人 → 复制 Webhook 地址粘贴保存，点击“发送测试推送”即刻手机响铃。
          </div>

          <div class="action-row" style="justify-content:flex-end">
            <button type="button" id="btn-feishu-test" class="btn">发送测试推送</button>
            <button type="submit" id="btn-feishu-save" class="btn btn-primary">保存推送配置</button>
          </div>
        </form>

        <div class="feishu-logs-section">
          <div class="section-head" style="margin-bottom:10px">
            <h3 class="section-title" style="font-size:14px">最近 20 条推送记录</h3>
            <button type="button" id="btn-feishu-refresh-logs" class="btn btn-xs">刷新记录</button>
          </div>
          <div id="feishu-logs-desktop" class="desktop-table-wrap"></div>
          <div id="feishu-logs-mobile" class="mobile-card-list"></div>
        </div>
      </div>

      <form id="settings-form" class="settings-grid">
        <div class="card card-pad">
          <div class="section-head">
            <h2 class="section-title">顶部促销横幅</h2>
            <span class="section-sub">控制独立商店顶部活动公告与倒计时</span>
          </div>
          <div class="form-row">
            <label class="check-row">
              <input id="set-banner-enabled" type="checkbox">
              <span>开启顶部促销横幅</span>
            </label>
          </div>
          <div class="form-row">
            <label class="field-label" for="set-banner-text">横幅文案（最多 200 字）</label>
            <input id="set-banner-text" class="input" type="text" maxlength="200" placeholder="例如：限时活动 · 全场满 100 立减 10 元，优惠码 SAVE10">
          </div>
          <div class="form-grid-2">
            <div class="form-row">
              <label class="field-label" for="set-banner-ends">活动截止时间（可选）</label>
              <input id="set-banner-ends" class="input" type="datetime-local">
            </div>
            <div class="form-row">
              <label class="field-label" for="set-banner-cta-text">按钮文案（可选）</label>
              <input id="set-banner-cta-text" class="input" type="text" maxlength="60" placeholder="例如：立即抢购">
            </div>
          </div>
          <div class="form-row" style="margin-bottom:0">
            <label class="field-label" for="set-banner-cta-sku">点击直达商品（可选）</label>
            <select id="set-banner-cta-sku" class="select">
              <option value="">不指定商品</option>
            </select>
          </div>
        </div>

        <div class="card card-pad">
          <div class="section-head">
            <h2 class="section-title">动销开关与客服售后</h2>
            <span class="section-sub">同步控制前台货架展示与客服微信号</span>
          </div>
          <div class="form-row">
            <label class="check-row">
              <input id="set-show-sold" type="checkbox">
              <span>在商品卡片展示真实已售数量</span>
            </label>
          </div>
          <div class="form-row">
            <label class="check-row">
              <input id="set-show-low-stock" type="checkbox">
              <span>在商品卡片展示低库存提示徽标</span>
            </label>
          </div>
          <div class="form-row">
            <label class="field-label" for="set-contact-wechat">客服微信号</label>
            <input id="set-contact-wechat" class="input mono" type="text" maxlength="80" placeholder="例如：zhangfacai_ecom">
          </div>
          <div class="form-row" style="margin-bottom:0">
            <label class="field-label" for="set-after-sale">商店售后提示文案（最多 500 字）</label>
            <textarea id="set-after-sale" class="textarea" rows="3" maxlength="500" placeholder="展示在商店页与说明摘要处的售后保障提示"></textarea>
          </div>
        </div>

        <div class="card card-pad settings-span-2">
          <div class="section-head">
            <h2 class="section-title">会员享权防共享限额</h2>
            <span class="section-sub">控制单会员自然月与全年享权单数，超限自动回退非会员价</span>
          </div>
          <div class="form-grid-2">
            <div class="form-row" style="margin-bottom:0">
              <label class="field-label" for="set-member-monthly-limit">单会员每月限享会员价单数</label>
              <input id="set-member-monthly-limit" class="input num" type="number" min="0" max="10000" step="1" value="3" required>
              <div class="form-hint">自然月统计，0 表示不限，超限自动回退非会员价不拦截下单</div>
            </div>
            <div class="form-row" style="margin-bottom:0">
              <label class="field-label" for="set-member-annual-limit">单会员全年上限会员价单数</label>
              <input id="set-member-annual-limit" class="input num" type="number" min="0" max="10000" step="1" value="18" required>
              <div class="form-hint">年度有效周期统计，0 表示不限</div>
            </div>
          </div>
        </div>

        <div class="card card-pad settings-span-2">
          <div class="section-head">
            <h2 class="section-title">会员权益与售后说明页（/store/terms/）</h2>
            <span id="terms-char-counter" class="char-counter">0 / 12000 字</span>
          </div>
          <div class="form-row">
            <label class="field-label" for="set-terms-title">说明页标题（最多 120 字）</label>
            <input id="set-terms-title" class="input" type="text" maxlength="120" placeholder="商店会员权益与售后保障说明">
          </div>
          <div class="form-row">
            <label class="field-label" for="set-terms-content">说明页正文（支持换行分段，最多 12000 字）</label>
            <textarea id="set-terms-content" class="textarea" rows="11" maxlength="12000" placeholder="逐段编写会员权益、售后保障边界与查单方式…"></textarea>
            <div class="form-hint">保存后，前台 <span class="mono">/store/terms/</span> 页面将以纯文本安全渲染最新条款与更新时间。</div>
          </div>
          <div class="action-row" style="justify-content:flex-end">
            <button type="button" id="btn-reload-settings" class="btn">重新加载</button>
            <button type="submit" id="btn-save-settings" class="btn btn-primary">保存全部促销与说明设置</button>
          </div>
        </div>
      </form>

      <div id="tutorials-section" class="card card-pad tutorial-section-card hidden">
        <div class="section-head">
          <div>
            <h2 class="section-title">使用教程管理</h2>
            <span class="section-sub">维护独立商店教程文章（Markdown），支持按 slug 绑定至商品详情页</span>
          </div>
          <div class="action-row">
            <button type="button" id="btn-refresh-tutorials" class="btn btn-sm">刷新</button>
            <button type="button" id="btn-new-tutorial" class="btn btn-sm btn-primary">+ 新建教程</button>
          </div>
        </div>
        <div class="tutorial-toolbar">
          <div class="tutorial-toolbar-top">
            <div class="search-box">
              <span class="search-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              </span>
              <input id="tutorial-search-input" class="input" type="search" placeholder="搜索教程标题 / slug / 关联 SKU">
              <button type="button" id="tutorial-search-clear" class="search-clear hidden" aria-label="清空教程搜索">×</button>
            </div>
          </div>
          <div class="result-meta" style="margin-bottom:0">
            <span id="tutorials-count-text" class="num">等待加载…</span>
            <span id="tutorials-status-hint" class="section-sub"></span>
          </div>
        </div>
        <div id="tutorials-desktop-wrap" class="desktop-table-wrap"></div>
        <div id="tutorials-mobile-list" class="mobile-card-list"></div>
      </div>
    </section>

    <!-- ========== Tab 6: Memberships & Stock ========== -->
    <section id="tab-memberships" class="tab-panel hidden" aria-label="会员与库存">
      <div class="filter-bar">
        <div class="filter-top">
          <div class="segmented" role="group" aria-label="会员与库存子导航">
            <button type="button" class="seg-btn active" data-member-tab="site">主站卡密 (<span id="count-site-codes" class="num">0</span>)</button>
            <button type="button" class="seg-btn" data-member-tab="store">商店会员 (<span id="count-store-members" class="num">0</span>)</button>
            <button type="button" class="seg-btn" data-member-tab="stock">库存管理 (<span id="count-stock-low" class="num">0</span>)</button>
          </div>
          <div id="member-search-wrap" class="search-box">
            <span class="search-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            </span>
            <input id="member-search-input" class="input" type="search" placeholder="搜索卡密 / 订单号 / 联系方式 / 交易号">
            <button type="button" id="member-search-clear" class="search-clear hidden" aria-label="清空搜索">×</button>
          </div>
        </div>
        <div id="member-status-pills" class="pill-row" role="group" aria-label="会员状态筛选"></div>
      </div>

      <div id="members-subview">
        <div class="result-meta">
          <span id="members-count-text" class="num">加载中…</span>
        </div>
        <div id="members-desktop-wrap" class="desktop-table-wrap"></div>
        <div id="members-mobile-list" class="mobile-card-list"></div>
      </div>

      <div id="stock-subview" class="hidden">
        <div class="alert alert-info">
          <strong>自动签发说明：</strong>主站会员（<span class="mono">pro-annual</span> / <span class="mono">pro-lifetime</span> / <span class="mono">pro-lifetime-regular</span>）支持支付后自动签发卡密，商店会员权益（<span class="mono">store-pro</span>）支付后自动开通权益，均<strong>无需预先导入库存</strong>。其余代充/礼品卡商品请保持充足凭证余量。
        </div>

        <div class="stock-layout">
          <div>
            <div class="section-head">
              <h2 class="section-title">各 SKU 当前余量</h2>
              <span id="stock-threshold-text" class="section-sub num"></span>
            </div>
            <div id="stock-list" class="stock-grid"></div>
          </div>

          <div id="stock-import-card" class="card card-pad">
            <div class="section-head">
              <h2 class="section-title">批量导入卡密 / 凭证</h2>
              <span id="stock-line-count" class="badge badge-neutral num">0 条</span>
            </div>
            <form id="stock-import-form">
              <div class="form-row">
                <label class="field-label" for="stock-sku-select">选择目标 SKU</label>
                <select id="stock-sku-select" class="select" required></select>
              </div>
              <div class="form-row">
                <label class="field-label" for="stock-codes-input">卡密列表（每行一条）</label>
                <textarea id="stock-codes-input" class="textarea mono" rows="7" placeholder="每行输入一条卡密或凭证码&#10;例如：&#10;CHAT-CODE-2026-001&#10;CHAT-CODE-2026-002" required></textarea>
                <div id="stock-parse-hint" class="form-hint">系统将自动去除首尾空白、空行与重复卡密，并同步写入 KV 与 D1 库存池。</div>
              </div>
              <button id="stock-import-submit" type="submit" class="btn btn-primary btn-block">确认批量导入</button>
            </form>
          </div>
        </div>
      </div>
    </section>

    <!-- ========== Tab 7: AI Operations Center (Boss Cockpit & Approval Desk) ========== -->
    <section id="tab-ai-ops" class="tab-panel hidden" aria-label="AI 运营中心">
      <div id="ai-ops-schema-alert" class="alert alert-warn hidden" role="alert"></div>

      <div class="section-head">
        <div>
          <h2 class="section-title">AI 经营简报与合规巡检</h2>
          <span class="section-sub">上海自然日口径 · 独立监控多货源缺货自动切源、低毛利告警与高危待审批队列</span>
        </div>
        <div class="action-row">
          <button type="button" id="btn-ai-check-all" class="btn btn-sm btn-primary">立即巡检全部合规货源</button>
          <button type="button" id="btn-ai-refresh" class="btn btn-sm">刷新简报</button>
        </div>
      </div>

      <div id="ai-check-result-box" class="check-summary-card hidden"></div>

      <!-- Top: Cloud AI Manager Heartbeat Status -->
      <div id="ai-heartbeat-card" class="card card-pad ai-heartbeat-card">
        <div class="section-head" style="margin-bottom:10px">
          <div>
            <h2 class="section-title">云端店长心跳状态</h2>
            <span class="section-sub">实时展示各 AI 店长最近心跳、运行状态、超时阈值与飞书掉线告警状态</span>
          </div>
          <div class="action-row" style="align-items:center">
            <div id="ai-heartbeat-summary-badges" class="feishu-status-badges">
              <span class="badge badge-neutral">加载中…</span>
            </div>
            <button type="button" id="btn-ai-heartbeat-refresh" class="btn btn-xs">刷新心跳</button>
          </div>
        </div>
        <div id="ai-heartbeat-list" class="ai-heartbeat-grid">
          <div class="empty-state" style="padding:18px 14px">加载云端店长心跳中…</div>
        </div>
      </div>

      <div id="ai-brief-kpis" class="kpi-grid"></div>
      <div id="ai-brief-risks" class="ai-risk-grid"></div>

      <div class="ai-ops-stack">
        <!-- Top: High-Risk Approval Queue (Two-Phase Approval) -->
        <div class="card card-pad" id="ai-approvals-card">
          <div class="section-head">
            <div>
              <h2 class="section-title">高危提案待审批队列 <span class="badge badge-danger" style="vertical-align:middle">仅老板可批</span></h2>
              <span class="section-sub">支持「批准并立即执行」或「批准交执行员」两段式审批；原路退款、降价超 25%、切换收款/库存模式与批量调价必须由老板确认</span>
            </div>
            <div class="segmented approval-filter-seg" role="group" aria-label="提案状态筛选">
              <button type="button" class="seg-btn active" data-approval-filter="pending">待审批</button>
              <button type="button" class="seg-btn" data-approval-filter="approved">待执行</button>
              <button type="button" class="seg-btn" data-approval-filter="all">全部</button>
            </div>
          </div>
          <div id="ai-approvals-list" class="approval-list">
            <div class="empty-state">加载审批队列中…</div>
          </div>
        </div>

        <!-- Middle: Three Independent Scoped AI Tokens + Legacy Token -->
        <div class="card card-pad" id="ai-token-card">
          <div class="section-head" style="margin-bottom:10px">
            <div>
              <h2 class="section-title">AI 运营令牌管理（分级最小权限）</h2>
              <span class="section-sub">三把角色令牌互相独立，支持单独签发、轮换与吊销；与下方旧通用令牌互不影响</span>
            </div>
            <div class="action-row" style="align-items:center">
              <div id="ai-scoped-token-badges" class="feishu-status-badges">
                <span class="badge badge-neutral">加载中…</span>
              </div>
              <button type="button" id="btn-ai-token-refresh" class="btn btn-xs">刷新状态</button>
            </div>
          </div>
          <div id="ai-scoped-token-alert" class="alert alert-warn hidden" style="margin-bottom:10px;font-size:12.5px" role="alert"></div>
          <div id="ai-scoped-token-grid" class="scoped-token-grid">
            <div class="empty-state" style="padding:18px 14px;grid-column:1 / -1">加载分级令牌状态中…</div>
          </div>

          <div class="legacy-token-panel" id="ai-legacy-token-section">
            <div class="legacy-token-box">
              <div class="section-head" style="margin-bottom:8px">
                <div>
                  <h3 class="section-title" style="font-size:14px">旧通用令牌（建议迁移后吊销） <span class="badge badge-warn" style="vertical-align:middle">AI_OPS_TOKEN</span></h3>
                  <span class="section-sub">保留兼容性；吊销或轮换此令牌<strong>不会影响</strong>上方三把分级角色令牌。</span>
                </div>
                <div id="ai-token-badges" class="feishu-status-badges">
                  <span class="badge badge-neutral">加载中…</span>
                </div>
              </div>
              <div id="ai-token-kv" class="kv-list" style="margin-bottom:10px"></div>
              <div class="alert alert-info" style="margin-bottom:10px;font-size:12.5px">
                轮换后会立即覆盖环境变量令牌，新令牌明文<strong>仅在生成弹窗中展示一次</strong>，关闭后服务端仅保留脱敏前缀与加盐摘要。
              </div>
              <div class="action-row">
                <button type="button" id="btn-ai-token-rotate" class="btn btn-sm btn-primary">生成 / 轮换 AI 令牌</button>
                <button type="button" id="btn-ai-token-revoke" class="btn btn-sm btn-danger-outline hidden">吊销旧通用令牌</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Bottom: AI Audit Logs & One-Click Rollback -->
      <div class="card card-pad" id="ai-audit-card" style="margin-top:14px">
        <div class="section-head">
          <div>
            <h2 class="section-title">AI 操作审计账本 & 一键回滚</h2>
            <span class="section-sub">记录每次切源、自动下架、调价、商品变更与审批动作；支持按变更前快照一键还原</span>
          </div>
          <button type="button" id="btn-ai-audit-refresh" class="btn btn-xs">刷新账本</button>
        </div>
        <div id="ai-audit-list" class="audit-list">
          <div class="empty-state">加载审计日志中…</div>
        </div>
      </div>
    </section>
  </main>

  <!-- ==================== Mobile Fixed Bottom Nav (6 Main Tabs) ==================== -->
  <nav class="bottom-nav" aria-label="底部导航">
    <button type="button" class="bottom-nav-btn active" data-tab="overview">
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>
      <span>概览</span>
    </button>
    <button type="button" class="bottom-nav-btn" data-tab="orders">
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><line x1="9" y1="12" x2="15" y2="12"/><line x1="9" y1="16" x2="13" y2="16"/></svg>
      <span>订单</span>
      <span id="mobile-pending-badge" class="bottom-nav-badge hidden">0</span>
    </button>
    <button type="button" class="bottom-nav-btn" data-tab="products">
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>
      <span>商品</span>
    </button>
    <button type="button" class="bottom-nav-btn" data-tab="coupons" data-mobile-group="marketing">
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>
      <span>营销</span>
    </button>
    <button type="button" class="bottom-nav-btn" data-tab="ai-ops">
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a4 4 0 0 1 4 4v2h2a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2V6a4 4 0 0 1 4-4z"/><circle cx="9" cy="14" r="1"/><circle cx="15" cy="14" r="1"/></svg>
      <span>AI运营</span>
      <span id="mobile-ai-badge" class="bottom-nav-badge is-danger hidden">0</span>
    </button>
    <button type="button" class="bottom-nav-btn" data-tab="memberships">
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>
      <span>会员</span>
    </button>
  </nav>
</div>

<!-- ==================== Shared Slide-over Drawer (Orders / Products / Coupons) ==================== -->
<div id="drawer-backdrop" class="drawer-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="drawer-order-heading">
  <div class="drawer-panel" id="drawer-panel">
    <div class="drawer-grab" aria-hidden="true"></div>
    <div class="drawer-header">
      <div class="drawer-title-group">
        <div id="drawer-order-heading" class="drawer-order-id mono">详情</div>
        <div id="drawer-badges" class="drawer-badges"></div>
      </div>
      <button type="button" id="drawer-close-btn" class="drawer-close" aria-label="关闭抽屉">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
    </div>
    <div id="drawer-body" class="drawer-body"></div>
  </div>
</div>

<!-- ==================== Membership Status Confirm Modal ==================== -->
<div id="member-status-modal" class="confirm-modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="ms-modal-title">
  <div class="confirm-modal-card">
    <div class="confirm-modal-head">
      <h3 id="ms-modal-title" class="confirm-modal-title">调整会员权益状态</h3>
      <button type="button" id="ms-close-btn" class="drawer-close" aria-label="关闭弹窗">×</button>
    </div>
    <form id="ms-status-form">
      <div class="confirm-modal-body">
        <div id="ms-modal-target" class="confirm-modal-target"></div>
        <div id="ms-modal-error" class="alert alert-danger hidden" style="margin-bottom:0" role="alert"></div>
        <div class="form-row" style="margin-bottom:0">
          <label class="field-label" for="ms-reason">操作原因（选填）</label>
          <input id="ms-reason" class="input" type="text" maxlength="256" placeholder="如：共享账号 / 已核实本人自用">
        </div>
      </div>
      <div class="confirm-modal-foot">
        <button type="button" id="ms-cancel-btn" class="btn btn-sm">取消</button>
        <button type="submit" id="ms-confirm-btn" class="btn btn-sm btn-danger">确认停权</button>
      </div>
    </form>
  </div>
</div>

<!-- ==================== Tutorial Delete Confirm Modal ==================== -->
<div id="tutorial-delete-modal" class="confirm-modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="td-modal-title">
  <div class="confirm-modal-card">
    <div class="confirm-modal-head">
      <h3 id="td-modal-title" class="confirm-modal-title">删除使用教程</h3>
      <button type="button" id="td-close-btn" class="drawer-close" aria-label="关闭弹窗">×</button>
    </div>
    <form id="td-delete-form">
      <div class="confirm-modal-body">
        <div id="td-modal-target" class="confirm-modal-target"></div>
        <div id="td-modal-error" class="alert alert-danger hidden" style="margin-bottom:0" role="alert"></div>
        <div style="font-size:12.5px;color:var(--muted)">删除后，前台将不再展示该教程；如商品仍关联此 slug，建议同步清空或切换关联教程。</div>
      </div>
      <div class="confirm-modal-foot">
        <button type="button" id="td-cancel-btn" class="btn btn-sm">取消</button>
        <button type="submit" id="td-confirm-btn" class="btn btn-sm btn-danger">确认删除</button>
      </div>
    </form>
  </div>
</div>

<!-- ==================== AI Action Confirm Modal (Approve/Reject/Rollback/Revoke/Delete) ==================== -->
<div id="ai-action-modal" class="confirm-modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="ai-modal-title">
  <div class="confirm-modal-card">
    <div class="confirm-modal-head">
      <h3 id="ai-modal-title" class="confirm-modal-title">二次确认</h3>
      <button type="button" id="ai-modal-close-btn" class="drawer-close" aria-label="关闭弹窗">×</button>
    </div>
    <form id="ai-action-form">
      <div class="confirm-modal-body">
        <div id="ai-modal-target" class="confirm-modal-target"></div>
        <div id="ai-modal-error" class="alert alert-danger hidden" style="margin-bottom:0" role="alert"></div>
        <div id="ai-modal-note-wrap" class="form-row hidden" style="margin-bottom:0">
          <label class="field-label" for="ai-modal-note">审批备注（选填）</label>
          <input id="ai-modal-note" class="input" type="text" maxlength="300" placeholder="可选填写审批意见或拒绝原因">
        </div>
      </div>
      <div class="confirm-modal-foot">
        <button type="button" id="ai-modal-cancel-btn" class="btn btn-sm">取消</button>
        <button type="submit" id="ai-modal-confirm-btn" class="btn btn-sm btn-primary">确认执行</button>
      </div>
    </form>
  </div>
</div>

<!-- ==================== One-Time AI Token Reveal Modal ==================== -->
<div id="ai-token-modal" class="confirm-modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="ai-token-modal-title">
  <div class="confirm-modal-card">
    <div class="confirm-modal-head">
      <h3 id="ai-token-modal-title" class="confirm-modal-title">新 AI 运营令牌已生成（仅展示一次）</h3>
      <button type="button" id="ai-token-modal-close-btn" class="drawer-close" aria-label="关闭弹窗">×</button>
    </div>
    <div class="confirm-modal-body">
      <div id="ai-token-modal-hint" class="alert alert-warn" style="margin-bottom:0">
        <strong>请立刻复制保存：</strong>本明文仅在此提示框中展示<strong>一次</strong>，关闭后无法再次查看，请立刻填入本地 MCP 环境配置（<span class="mono">STORE_AI_TOKEN</span>）。
      </div>
      <div id="ai-token-plaintext" class="token-reveal-box"></div>
      <div class="action-row">
        <button type="button" id="btn-copy-ai-token" class="btn btn-primary btn-block">一键复制新令牌</button>
      </div>
    </div>
    <div class="confirm-modal-foot">
      <button type="button" id="ai-token-modal-done-btn" class="btn btn-sm">我已保存，关闭窗口</button>
    </div>
  </div>
</div>

<script>
(function () {
  'use strict';

  var STORAGE_KEY = 'ecom_admin_console_token';
  // 使用教程管理入口临时停用；后端教程数据与 /api/*/tutorials* 接口保持兼容，恢复时改为 true 并移除下方 hidden 即可
  var TUTORIALS_UI_ENABLED = false;
  var state = {
    token: '',
    mode: '',
    activeTab: 'overview',
    summary: null,
    orders: [],
    ordersTotal: 0,
    orderFilter: { source: 'all', status: '', search: '' },
    products: [],
    spuGroups: [],
    productFilter: { status: 'all', search: '' },
    coupons: [],
    couponFilter: { search: '' },
    settings: null,
    tutorials: [],
    tutorialsLoaded: false,
    tutorialsError: '',
    tutorialFilter: { search: '' },
    editingTutorialSlug: '',
    tutorialDeleteModal: { open: false, slug: '', title: '' },
    feishuConfig: null,
    feishuLogs: [],
    memberTab: 'site',
    memberFilter: { status: '', search: '' },
    memberships: { siteCodes: [], storeMemberships: [], total: { siteCodes: 0, storeMemberships: 0 } },
    revealedCodes: {},
    drawerMode: '',
    drawerOrderId: '',
    drawerDetail: null,
    drawerRevealCode: false,
    editingProductSku: '',
    editingSpuId: '',
    addingSkuSpuId: '',
    editingCouponCode: '',
    sourcesDrawerSku: '',
    sourcesDrawerList: [],
    sourcesDrawerEditId: '',
    sourcesDrawerReadyToRelist: false,
    sourcesDrawerLastCheck: null,
    aiOpsSchemaNotReady: false,
    aiBrief: null,
    aiHeartbeats: [],
    aiHeartbeatSummary: { total: 0, online: 0, timedOut: 0 },
    aiHeartbeatSchemaNotReady: false,
    aiApprovals: [],
    aiApprovalFilter: 'pending',
    aiScopedTokens: null,
    aiScopedTokensSchemaNotReady: false,
    aiScopedTokensError: '',
    aiTokenStatus: null,
    aiAuditLogs: [],
    aiLastCheckResult: null,
    aiActionModal: { open: false, kind: '', id: '', extra: null },
    aiTokenModalValue: '',
    aiTokenModalMeta: null,
    memberStatusModal: { open: false, membershipId: '', targetStatus: '', contact: '' },
    lockTimer: null,
    lockRemain: 0,
    refreshing: false
  };

  /* ==================== Safe Utils ==================== */
  function escapeHtml(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function $(id) { return document.getElementById(id); }

  function formatMoney(yuan) {
    var n = Number(yuan);
    if (!isFinite(n)) return '0.00';
    return n.toFixed(2);
  }

  function formatYuanFromCents(cents) {
    var n = Number(cents);
    if (!isFinite(n)) return '¥0';
    var trunc = Math.round(n);
    var neg = trunc < 0;
    var abs = Math.abs(trunc);
    var text = (abs % 100 === 0) ? String(abs / 100) : (abs / 100).toFixed(2);
    return (neg ? '-¥' : '¥') + text;
  }

  function formatMarginPct(pct) {
    if (pct === null || pct === undefined) return '';
    var n = Number(pct);
    if (!isFinite(n)) return '';
    return n.toFixed(1) + '%';
  }

  function isSafeHttpUrl(url) {
    var u = String(url || '').trim();
    if (!u || u.length > 500) return false;
    if (/[\\s\\u0000-\\u001f\\u007f]/.test(u)) return false;
    return /^https?:\\/\\//i.test(u);
  }

  function computeLocalMargin(priceYuan, memberYuan, costYuan) {
    var priceCents = isFinite(Number(priceYuan)) ? Math.max(0, Math.round(Number(priceYuan) * 100)) : 0;
    var memRaw = isFinite(Number(memberYuan)) ? Math.max(0, Math.round(Number(memberYuan) * 100)) : 0;
    var memberCents = memRaw > 0 ? memRaw : priceCents;
    var costCents = isFinite(Number(costYuan)) ? Math.max(0, Math.round(Number(costYuan) * 100)) : 0;
    if (costCents <= 0) {
      return { hasCost: false, costCents: 0, regularProfitCents: null, regularMarginPct: null, memberProfitCents: null, memberMarginPct: null };
    }
    var calcPct = function (p) {
      if (p <= 0) return null;
      return Math.round(((p - costCents) / p) * 1000) / 10;
    };
    return {
      hasCost: true,
      costCents: costCents,
      regularProfitCents: priceCents - costCents,
      regularMarginPct: calcPct(priceCents),
      memberProfitCents: memberCents - costCents,
      memberMarginPct: calcPct(memberCents)
    };
  }

  function updateMarginPreviewBox(previewId, priceId, memberId, costId) {
    var box = $(previewId);
    if (!box) return;
    var costRaw = $(costId) ? String($(costId).value || '').trim() : '';
    var costVal = costRaw === '' ? 0 : Number(costRaw);
    if (!costRaw || !isFinite(costVal) || costVal <= 0) {
      box.className = 'margin-preview-box';
      box.textContent = '填写拿货成本后，实时核算常规价与会员价毛利及毛利率（仅后台可见）。';
      return;
    }
    var priceVal = $(priceId) ? Number($(priceId).value || 0) : 0;
    var memberVal = $(memberId) ? Number($(memberId).value || 0) : 0;
    var m = computeLocalMargin(priceVal, memberVal, costVal);
    var memWarn = m.memberMarginPct !== null ? m.memberMarginPct < 15 : (m.memberProfitCents !== null && m.memberProfitCents < 0);
    var memPctText = m.memberMarginPct !== null ? (' (' + formatMarginPct(m.memberMarginPct) + ')') : '';
    var regPctText = m.regularMarginPct !== null ? (' (' + formatMarginPct(m.regularMarginPct) + ')') : '';
    var summary = '实时毛利预览：拿货 ' + formatYuanFromCents(m.costCents) +
      ' · 会员毛利 ' + formatYuanFromCents(m.memberProfitCents) + memPctText +
      ' · 常规毛利 ' + formatYuanFromCents(m.regularProfitCents) + regPctText;
    if (memWarn) {
      box.className = 'margin-preview-box is-warn num';
      box.textContent = summary + ' · ⚠ 会员毛利率低于 15%，建议核对售价或成本';
    } else {
      box.className = 'margin-preview-box is-ok num';
      box.textContent = summary;
    }
  }

  function renderProductMarginStripHtml(p) {
    var sources = Array.isArray(p && p.sources) ? p.sources : [];
    var primary = sources.find(function (item) { return item && item.isPrimary; }) || null;
    var s = p && p.sourcing ? p.sourcing : null;
    var costCents = primary ? Math.max(0, Math.round(Number(primary.costCents) || 0)) : (s ? Math.max(0, Math.round(Number(s.costCents) || 0)) : 0);
    var primaryName = primary ? String(primary.name || '').trim() : (s ? String(s.upstreamName || '').trim() : '');
    if (costCents <= 0 && !primaryName) return '';
    var memProfit = p.memberProfitCents !== undefined && p.memberProfitCents !== null ? Number(p.memberProfitCents) : null;
    var memPct = p.memberMarginPct !== undefined && p.memberMarginPct !== null ? Number(p.memberMarginPct) : null;
    var regProfit = p.regularProfitCents !== undefined && p.regularProfitCents !== null ? Number(p.regularProfitCents) : null;
    var regPct = p.regularMarginPct !== undefined && p.regularMarginPct !== null ? Number(p.regularMarginPct) : null;
    var isNeg = (memProfit !== null && memProfit < 0) || (memPct !== null && memPct < 0);
    var isLow = !isNeg && memPct !== null && memPct < 15;
    var chipCls = isNeg ? 'margin-chip is-negative' : (isLow ? 'margin-chip is-warn' : 'margin-chip');
    var memPart = memProfit !== null
      ? '<span class="' + chipCls + '">会员毛利 ' + escapeHtml(formatYuanFromCents(memProfit)) + (memPct !== null ? ' (' + escapeHtml(formatMarginPct(memPct)) + ')' : '') + '</span>'
      : '';
    var regPart = regProfit !== null
      ? '<span>常规毛利 ' + escapeHtml(formatYuanFromCents(regProfit)) + (regPct !== null ? ' (' + escapeHtml(formatMarginPct(regPct)) + ')' : '') + '</span>'
      : '';
    var parts = [];
    if (primaryName) parts.push('<span>主选 <strong>' + escapeHtml(primaryName) + '</strong></span>');
    if (costCents > 0) parts.push('<span>拿货 <strong>' + escapeHtml(formatYuanFromCents(costCents)) + '</strong></span>');
    if (memPart) parts.push(memPart);
    if (regPart) parts.push(regPart);
    return '<div class="margin-strip num">' + parts.join('<span class="margin-strip-sep">·</span>') + '</div>';
  }

  function sourceStockMeta(status) {
    if (status === 'in_stock') return { text: '有货', cls: 'badge-ok' };
    if (status === 'out_of_stock') return { text: '缺货', cls: 'badge-danger' };
    if (status === 'disabled') return { text: '停用', cls: 'badge-neutral' };
    return { text: status || '未知', cls: 'badge-neutral' };
  }

  function sourceMonitorMeta(mode) {
    if (mode === 'api_poll') return { text: 'API 巡检', cls: 'badge-info' };
    if (mode === 'public_http') return { text: '公开页巡检', cls: 'badge-accent' };
    return { text: '人工喂价', cls: 'badge-neutral' };
  }

  function sourceCheckMeta(status) {
    if (status === 'challenge_blocked') return { text: '需人工喂价', cls: 'badge-warn' };
    if (status === 'ok') return { text: '巡检有货', cls: 'badge-ok' };
    if (status === 'out_of_stock') return { text: '巡检缺货', cls: 'badge-danger' };
    if (status === 'error') return { text: '巡检异常', cls: 'badge-warn' };
    return { text: '手动维护', cls: 'badge-neutral' };
  }

  function renderProductSourcesSummaryHtml(p) {
    var sources = Array.isArray(p && p.sources) ? p.sources : [];
    if (sources.length === 0) return '';
    var inStock = sources.filter(function (s) { return s.stockStatus === 'in_stock'; });
    var primary = sources.find(function (s) { return s.isPrimary; }) || inStock[0] || null;
    var hasChallenge = sources.some(function (s) { return s.lastCheckStatus === 'challenge_blocked'; });
    var hasError = !hasChallenge && sources.some(function (s) { return s.lastCheckStatus === 'error'; });
    var countText = sources.length > 1 ? ('多货源 · ' + sources.length + ' 家') : '货源 · 1 家';
    var badges = '<span class="badge badge-neutral">' + escapeHtml(countText) + '</span>';
    if (primary && inStock.length > 0) {
      badges += '<span class="badge badge-ok">主选有货</span>';
    } else {
      badges += '<span class="badge badge-danger">全断货</span>';
    }
    if (hasChallenge) {
      badges += '<span class="badge badge-warn">需人工喂价</span>';
    } else if (hasError) {
      badges += '<span class="badge badge-warn">巡检异常</span>';
    }
    return '<div class="sku-source-badges">' + badges + '</div>';
  }

  function renderProductUpstreamLinkHtml(p) {
    var sources = Array.isArray(p && p.sources) ? p.sources : [];
    var primary = sources.find(function (item) { return item && item.isPrimary && isSafeHttpUrl(item.url); }) || null;
    var s = p && p.sourcing ? p.sourcing : null;
    var url = primary ? primary.url.trim() : (s && isSafeHttpUrl(s.upstreamUrl) ? s.upstreamUrl.trim() : '');
    if (!url) return '';
    var name = primary ? String(primary.name || '').trim() : (s ? String(s.upstreamName || '').trim() : '');
    var label = name ? ('去上游（' + name + '）↗') : '去上游拿货 ↗';
    return '<a class="btn btn-xs btn-upstream" href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(label) + '</a>';
  }

  function renderOrderProfitBadgeHtml(o) {
    if (!o) return '';
    var actual = o.actualSourcing && typeof o.actualSourcing === 'object' ? o.actualSourcing : null;
    if (actual && actual.actualProfitCents !== null && actual.actualProfitCents !== undefined && isFinite(Number(actual.actualProfitCents))) {
      var realProfit = Number(actual.actualProfitCents);
      var rCls = 'order-profit-badge num';
      if (realProfit < 0) rCls += ' is-danger';
      else if (realProfit === 0) rCls += ' is-warn';
      return '<span class="' + rCls + '" title="单笔真实净赚毛利（' + escapeHtml(actual.sourceName || '实际拿货') + '）">实利 ' + escapeHtml(formatYuanFromCents(realProfit)) + '</span>';
    }
    if (o.estimatedProfitCents === null || o.estimatedProfitCents === undefined) return '';
    var profit = Number(o.estimatedProfitCents);
    if (!isFinite(profit)) return '';
    var cls = 'order-profit-badge num';
    if (profit < 0) cls += ' is-danger';
    else if (profit === 0) cls += ' is-warn';
    return '<span class="' + cls + '" title="单笔预估毛利">估利 ' + escapeHtml(formatYuanFromCents(profit)) + '</span>';
  }

  function feishuEventMeta(eventType) {
    if (eventType === 'order_paid') return { text: '支付成功', cls: 'badge-ok' };
    if (eventType === 'order_manual') return { text: '预约单', cls: 'badge-info' };
    if (eventType === 'low_stock') return { text: '低库存', cls: 'badge-warn' };
    if (eventType === 'ai_heartbeat_offline') return { text: '店长离线', cls: 'badge-danger' };
    if (eventType === 'ai_heartbeat_recovered') return { text: '店长恢复', cls: 'badge-ok' };
    if (eventType === 'test') return { text: '连通测试', cls: 'badge-accent' };
    return { text: eventType || '通知', cls: 'badge-neutral' };
  }

  function feishuStatusMeta(status) {
    if (status === 'sent') return { text: '已发送', cls: 'badge-ok' };
    if (status === 'failed') return { text: '失败', cls: 'badge-danger' };
    if (status === 'skipped') return { text: '跳过', cls: 'badge-neutral' };
    return { text: status || '未知', cls: 'badge-neutral' };
  }

  function formatBeijingTime(iso) {
    if (!iso) return '—';
    var ms = Date.parse(iso);
    if (!isFinite(ms)) return String(iso);
    try {
      var fmt = new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      });
      var parts = fmt.formatToParts(new Date(ms));
      var map = {};
      for (var i = 0; i < parts.length; i++) map[parts[i].type] = parts[i].value;
      return map.year + '-' + map.month + '-' + map.day + ' ' + map.hour + ':' + map.minute + ':' + map.second;
    } catch (e) {
      var d = new Date(ms + 8 * 3600 * 1000);
      var p = function (x) { return x < 10 ? '0' + x : '' + x; };
      return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' +
        p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
    }
  }

  function isoToLocalDatetime(iso) {
    if (!iso) return '';
    var ms = Date.parse(iso);
    if (!isFinite(ms)) return '';
    var d = new Date(ms);
    var p = function (x) { return x < 10 ? '0' + x : '' + x; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function localDatetimeToIso(val) {
    var raw = String(val || '').trim();
    if (!raw) return '';
    var ms = Date.parse(raw);
    if (!isFinite(ms)) return '';
    return new Date(ms).toISOString();
  }

  function isSafeSameOriginMedia(url) {
    var u = String(url || '').trim();
    return /^\\/api\\/store\\/media\\/[A-Za-z0-9_-]{8,64}$/.test(u) || /^data:image\\/(?:png|jpeg|webp|gif);base64,/.test(u);
  }

  function makeOpId(prefix) {
    var rnd = '';
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      var arr = new Uint8Array(6);
      window.crypto.getRandomValues(arr);
      for (var i = 0; i < arr.length; i++) rnd += ('0' + arr[i].toString(16)).slice(-2);
    } else {
      rnd = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
    }
    return prefix + '_' + Date.now().toString(36) + '_' + rnd;
  }

  function showToast(message, type) {
    var stack = $('toast-stack');
    if (!stack) return;
    while (stack.children.length >= 2) {
      stack.removeChild(stack.firstChild);
    }
    var el = document.createElement('div');
    el.className = 'toast ' + (type || '');
    el.textContent = message;
    stack.appendChild(el);
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 2800);
  }

  function copyText(text, label) {
    if (!text) return;
    var done = function () { showToast('已复制' + (label || '内容'), 'ok'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () {
        fallbackCopy(text, done);
      });
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, cb) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      cb();
    } catch (e) {
      showToast('复制失败，请手动选中复制', 'warn');
    }
  }

  function readSavedToken() {
    try {
      var s = sessionStorage.getItem(STORAGE_KEY);
      if (s) return { token: s, persist: 'session' };
    } catch (e) {}
    try {
      var l = localStorage.getItem(STORAGE_KEY);
      if (l) return { token: l, persist: 'local' };
    } catch (e) {}
    return { token: '', persist: 'session' };
  }

  function saveToken(token, persist) {
    state.token = token;
    try { sessionStorage.removeItem(STORAGE_KEY); } catch (e) {}
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
    try {
      if (persist === 'local') localStorage.setItem(STORAGE_KEY, token);
      else sessionStorage.setItem(STORAGE_KEY, token);
    } catch (e) {}
  }

  function clearAllCredentials() {
    state.token = '';
    state.mode = '';
    state.summary = null;
    state.orders = [];
    state.products = [];
    state.spuGroups = [];
    state.coupons = [];
    state.settings = null;
    state.feishuConfig = null;
    state.feishuLogs = [];
    state.memberships = { siteCodes: [], storeMemberships: [], total: { siteCodes: 0, storeMemberships: 0 } };
    state.revealedCodes = {};
    state.drawerMode = '';
    state.drawerOrderId = '';
    state.drawerDetail = null;
    state.editingProductSku = '';
    state.editingSpuId = '';
    state.addingSkuSpuId = '';
    state.sourcesDrawerSku = '';
    state.sourcesDrawerList = [];
    state.sourcesDrawerEditId = '';
    state.sourcesDrawerReadyToRelist = false;
    state.sourcesDrawerLastCheck = null;
    state.aiOpsSchemaNotReady = false;
    state.aiBrief = null;
    state.aiHeartbeats = [];
    state.aiHeartbeatSummary = { total: 0, online: 0, timedOut: 0 };
    state.aiHeartbeatSchemaNotReady = false;
    state.aiApprovals = [];
    state.aiScopedTokens = null;
    state.aiScopedTokensSchemaNotReady = false;
    state.aiScopedTokensError = '';
    state.aiTokenStatus = null;
    state.aiAuditLogs = [];
    state.aiLastCheckResult = null;
    state.aiActionModal = { open: false, kind: '', id: '', extra: null };
    state.aiTokenModalValue = '';
    state.aiTokenModalMeta = null;
    try { sessionStorage.removeItem(STORAGE_KEY); } catch (e) {}
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
  }

  /* ==================== API Client ==================== */
  function apiCall(path, body, options) {
    options = options || {};
    var method = options.method || 'POST';
    var token = options.token !== undefined ? options.token : state.token;
    var headers = {};
    if (token) headers['Authorization'] = 'Bearer ' + token;
    var init = {
      method: method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: headers
    };
    if (method !== 'GET' && body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    return fetch(path, init).then(function (res) {
      return res.text().then(function (text) {
        var json = null;
        try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
        var errMsg = (json && (json.error || json.message)) || ('请求失败（HTTP ' + res.status + '）');
        var errCode = (json && json.code) || '';
        var retryAfter = Number(res.headers.get('Retry-After')) || 0;
        if (!options.skipAuthRedirect && (res.status === 401 || res.status === 429)) {
          if (res.status === 401) {
            clearAllCredentials();
            showAuthView('登录凭证已失效，请重新输入管理员口令。');
          } else if (res.status === 429) {
            showToast('尝试次数过多，请 15 分钟后再试', 'danger');
          }
        }
        return {
          ok: res.ok,
          status: res.status,
          json: json,
          error: errMsg,
          code: errCode,
          retryAfter: retryAfter
        };
      });
    }).catch(function () {
      return {
        ok: false,
        status: 0,
        json: null,
        error: '网络连接异常，请检查网络后重试',
        code: 'NETWORK_ERROR',
        retryAfter: 0
      };
    });
  }

  /* ==================== Status & Labels ==================== */
  function modeLabel(mode) {
    if (mode === 'production') return { text: '生产环境', cls: 'badge-ok' };
    if (mode === 'sandbox') return { text: '沙箱环境', cls: 'badge-warn' };
    if (mode === 'demo') return { text: '测试环境', cls: 'badge-accent' };
    return { text: mode || '未知', cls: 'badge-neutral' };
  }

  function orderStatusMeta(order) {
    var st = String(order.status || '').toUpperCase();
    var ff = String(order.fulfillmentStatus || '').toUpperCase();
    if (st === 'REFUNDED') return { text: '已退款', cls: 'badge-danger' };
    if (st === 'CLOSED') return { text: '已关闭', cls: 'badge-neutral' };
    if (st === 'PENDING') {
      if (order.source === 'store' && order.kind === 'manual') return { text: '待核款', cls: 'badge-warn' };
      return { text: '待支付', cls: 'badge-warn' };
    }
    if (st === 'PAID_WAIT_RESTOCK') return { text: '已付·待补货', cls: 'badge-warn' };
    if (st === 'PAID') {
      if (order.source === 'site') return { text: '已支付', cls: 'badge-ok' };
      if (ff === 'COMPLETED') return { text: '已完成', cls: 'badge-ok' };
      if (ff === 'IN_PROGRESS') return { text: '履约中', cls: 'badge-info' };
      if (ff === 'AFTER_SALE') return { text: '售后中', cls: 'badge-danger' };
      if (ff === 'WAIT_RESTOCK') return { text: '缺货待补', cls: 'badge-warn' };
      if (ff === 'REVOKED') return { text: '已撤销', cls: 'badge-danger' };
      if (ff === 'PENDING_FULFILLMENT' || ff === 'UNFULFILLED') return { text: '待发货', cls: 'badge-accent' };
      return { text: '已支付', cls: 'badge-ok' };
    }
    return { text: st || '未知', cls: 'badge-neutral' };
  }

  function sourceMeta(order) {
    if (order.source === 'site') return { text: '主站会员', cls: 'badge-info' };
    if (order.kind === 'manual') return { text: '商店人工', cls: 'badge-accent' };
    return { text: '商店在线', cls: 'badge-neutral' };
  }

  function checkoutModeMeta(mode, onlineEnabled) {
    if (mode === 'online') {
      return onlineEnabled
        ? { text: '支付宝直付', cls: 'badge-ok' }
        : { text: '支付宝直付(总开关关)', cls: 'badge-warn' };
    }
    if (mode === 'inquiry') return { text: '人工询价', cls: 'badge-neutral' };
    return { text: '人工核单', cls: 'badge-accent' };
  }

  function purchaseModeMeta(mode) {
    var m = String(mode || 'guest').trim().toLowerCase();
    if (m === 'member_only') return { text: '仅会员', cls: 'badge-accent' };
    return { text: '游客可购', cls: 'badge-neutral' };
  }

  function isValidInventoryMode(raw) {
    return raw === 'card_pool' || raw === 'quota' || raw === 'unlimited';
  }

  function inferDefaultInventoryMode(p) {
    var src = p || {};
    var sku = String(src.skuId || src.sku_id || '');
    var ff = String(src.fulfillmentKind || src.fulfillment_kind || '');
    if (sku === 'store-pro' || ff === 'membership_annual' || ff === 'bundle_pro_plus_sku') {
      return 'unlimited';
    }
    return 'card_pool';
  }

  function getProductInventoryInfo(p) {
    var src = p || {};
    var rawMode = src.inventoryMode !== undefined ? src.inventoryMode : src.inventory_mode;
    var mode = isValidInventoryMode(rawMode) ? rawMode : inferDefaultInventoryMode(src);
    var rawQuota = src.serviceQuota !== undefined ? src.serviceQuota : src.service_quota;
    var quotaNum = Number(rawQuota);
    var serviceQuota = isFinite(quotaNum) && quotaNum > 0 ? Math.trunc(quotaNum) : 0;
    var rawRem = src.stockRemaining !== undefined ? src.stockRemaining : (src.remaining !== undefined ? src.remaining : 0);
    var remNum = Number(rawRem);
    var stockRemaining = isFinite(remNum) && remNum > 0 ? Math.trunc(remNum) : 0;
    if (mode === 'unlimited') {
      return {
        mode: 'unlimited',
        serviceQuota: serviceQuota,
        label: '不限量',
        stockText: '不限量',
        modeBadgeText: '不限量',
        modeBadgeCls: 'badge-info',
        isUnlimited: true,
        isLow: false,
        isOutOfStock: false
      };
    }
    if (mode === 'quota') {
      var qOut = serviceQuota <= 0;
      var qLow = !qOut && !!src.lowStock;
      return {
        mode: 'quota',
        serviceQuota: serviceQuota,
        label: '按名额接单',
        stockText: '可售名额 ' + serviceQuota,
        modeBadgeText: '按名额',
        modeBadgeCls: 'badge-accent',
        isUnlimited: false,
        isLow: qLow,
        isOutOfStock: qOut
      };
    }
    var cAuto = isAutoIssuedSku(src.skuId || src.sku_id);
    var cOut = !cAuto && stockRemaining <= 0;
    var cLow = !cAuto && !cOut && !!src.lowStock;
    return {
      mode: 'card_pool',
      serviceQuota: serviceQuota,
      label: '卡密池发货',
      stockText: '卡密余量 ' + stockRemaining,
      modeBadgeText: '卡密池',
      modeBadgeCls: 'badge-neutral',
      isUnlimited: false,
      isLow: cLow,
      isOutOfStock: cOut
    };
  }

  function parseStringListField(raw) {
    if (Array.isArray(raw)) {
      return raw.map(function (s) { return String(s === null || s === undefined ? '' : s).trim(); }).filter(Boolean);
    }
    if (typeof raw === 'string' && raw.trim()) {
      var trimmed = raw.trim();
      if (trimmed.charAt(0) === '[') {
        try {
          var parsed = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            return parsed.map(function (s) { return String(s === null || s === undefined ? '' : s).trim(); }).filter(Boolean);
          }
        } catch (e) { /* fallback to lines */ }
      }
      return trimmed.split(/\\r?\\n/).map(function (s) { return s.trim(); }).filter(Boolean);
    }
    return [];
  }

  function getProductExtraFields(p) {
    var src = p || {};
    var c = (src.content && typeof src.content === 'object') ? src.content : {};
    var pmRaw = String(src.purchaseMode || src.purchase_mode || 'guest').trim().toLowerCase();
    var purchaseMode = pmRaw === 'member_only' ? 'member_only' : 'guest';
    var deliveryLabel = String(src.deliveryLabel !== undefined ? src.deliveryLabel : (src.delivery_label !== undefined ? src.delivery_label : '')).trim();
    var tutorialSlug = String(src.tutorialSlug !== undefined && src.tutorialSlug !== null ? src.tutorialSlug : (src.tutorial_slug !== undefined && src.tutorial_slug !== null ? src.tutorial_slug : '')).trim();
    var detailMd = String(c.detailMd !== undefined ? c.detailMd : (src.detailMd !== undefined ? src.detailMd : (src.detail_md !== undefined ? src.detail_md : '')) || '');
    var rawSteps = c.usageSteps !== undefined ? c.usageSteps : (src.usageSteps !== undefined ? src.usageSteps : (c.usage_steps_json !== undefined ? c.usage_steps_json : src.usage_steps_json));
    var usageSteps = parseStringListField(rawSteps);
    var deliveryNote = String(c.deliveryNote !== undefined ? c.deliveryNote : (src.deliveryNote !== undefined ? src.deliveryNote : (src.delivery_note !== undefined ? src.delivery_note : '')) || '');
    return {
      purchaseMode: purchaseMode,
      deliveryLabel: deliveryLabel,
      tutorialSlug: tutorialSlug,
      detailMd: detailMd,
      usageSteps: usageSteps,
      deliveryNote: deliveryNote
    };
  }

  function normalizeTutorial(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var slug = String(raw.slug || '').trim();
    if (!slug) return null;
    var relatedRaw = raw.relatedSkus !== undefined ? raw.relatedSkus : (raw.related_skus !== undefined ? raw.related_skus : raw.related_skus_json);
    var sortRaw = raw.sortOrder !== undefined ? raw.sortOrder : (raw.sort_order !== undefined ? raw.sort_order : 100);
    var sortNum = Number(sortRaw);
    return {
      slug: slug,
      title: String(raw.title || slug).trim(),
      summary: String(raw.summary || '').trim(),
      contentMd: String(raw.contentMd !== undefined ? raw.contentMd : (raw.content_md !== undefined ? raw.content_md : '') || ''),
      coverUrl: String(raw.coverUrl !== undefined && raw.coverUrl !== null ? raw.coverUrl : (raw.cover_url !== undefined && raw.cover_url !== null ? raw.cover_url : '')).trim(),
      relatedSkus: parseStringListField(relatedRaw),
      sortOrder: isFinite(sortNum) ? Math.round(sortNum) : 100,
      active: raw.active === undefined ? true : Boolean(Number(raw.active) !== 0 && raw.active !== false),
      createdAt: raw.createdAt || raw.created_at || '',
      updatedAt: raw.updatedAt || raw.updated_at || ''
    };
  }

  function isSafeTutorialCoverUrl(url) {
    var u = String(url || '').trim();
    if (!u) return false;
    return isSafeSameOriginMedia(u) || isSafeHttpUrl(u);
  }

  function getOrderItems(order, detail) {
    if (detail && Array.isArray(detail.items) && detail.items.length > 0) return detail.items;
    if (order && Array.isArray(order.items) && order.items.length > 0) return order.items;
    return [];
  }

  function isMultiItemOrder(order, detail) {
    var items = getOrderItems(order, detail);
    if (items.length > 1) return true;
    var cnt = Number(
      (order && (order.itemCount !== undefined ? order.itemCount : order.item_count)) ||
      (detail && (detail.itemCount !== undefined ? detail.itemCount : detail.item_count)) ||
      0
    );
    return cnt > 1;
  }

  function formatOrderLinePrice(centsVal, yuanVal) {
    if (centsVal !== undefined && centsVal !== null && isFinite(Number(centsVal))) {
      return formatYuanFromCents(Number(centsVal));
    }
    if (yuanVal !== undefined && yuanVal !== null && isFinite(Number(yuanVal))) {
      return '¥' + formatMoney(Number(yuanVal));
    }
    return '—';
  }

  function categoryLabel(cat) {
    var map = { ai: 'AI 订阅', gift: '礼品卡', membership: '会员权益', bundle: '组合套餐', other: '云与服务' };
    return map[cat] || cat || '其他';
  }

  function memberStatusMeta(status) {
    var s = String(status || '').toUpperCase();
    if (s === 'ACTIVE') return { text: '有效', cls: 'badge-ok' };
    if (s === 'REVOKED') return { text: '已撤销', cls: 'badge-danger' };
    if (s === 'EXPIRED') return { text: '已过期', cls: 'badge-neutral' };
    return { text: s || '未知', cls: 'badge-neutral' };
  }

  function storeMemberStatusMeta(status) {
    var s = String(status || '').toUpperCase();
    if (s === 'ACTIVE') return { text: '有效', cls: 'badge-ok' };
    if (s === 'REVOKED') return { text: '已停权', cls: 'badge-danger' };
    if (s === 'EXPIRED') return { text: '已过期', cls: 'badge-neutral' };
    return { text: s || '未知', cls: 'badge-neutral' };
  }

  function formatMemberQuotaLabel(sm) {
    var q = sm && sm.quota ? sm.quota : {};
    var mUsed = Number(sm && sm.monthlyUsed !== undefined ? sm.monthlyUsed : (q.monthlyUsed || 0)) || 0;
    var mLim = Number(sm && sm.monthlyLimit !== undefined ? sm.monthlyLimit : (q.monthlyLimit !== undefined ? q.monthlyLimit : 3));
    var aUsed = Number(sm && sm.annualUsed !== undefined ? sm.annualUsed : (q.annualUsed || 0)) || 0;
    var aLim = Number(sm && sm.annualLimit !== undefined ? sm.annualLimit : (q.annualLimit !== undefined ? q.annualLimit : 18));
    var mText = mLim > 0 ? ('本月 ' + mUsed + '/' + mLim + ' 单') : ('本月 ' + mUsed + ' 单(不限)');
    var aText = aLim > 0 ? ('全年 ' + aUsed + '/' + aLim + ' 单') : ('全年 ' + aUsed + ' 单(不限)');
    var isFull = Boolean(sm && sm.quota && sm.quota.eligible === false);
    return { text: mText + ' · ' + aText, isFull: isFull };
  }

  function eventActionLabel(action) {
    var map = {
      create_manual: '买家提交人工单',
      create_online: '创建在线订单',
      confirm_paid: '管理员确认收款',
      voucher_issued: '系统自动分配凭证',
      voucher_wait_restock: '库存不足，转待补货',
      wait_restock: '库存不足，转待补货',
      membership_granted: '自动开通商店会员权益',
      start: '开始履约处理',
      complete: '完成发货交付',
      after_sale: '登记售后工单',
      closed: '关闭未支付订单',
      refund: '全额退款并撤权',
      refund_partial: '登记部分退款',
      revoke_membership: '撤销会员权益',
      admin_revoke_membership: '管理员停权会员',
      admin_restore_membership: '管理员恢复会员权益',
      reset_query_pin: '管理员重置查单密码',
      fulfill_line: '按行发货完成'
    };
    return map[action] || action || '状态变更';
  }

  function isAutoIssuedSku(skuId) {
    return skuId === 'store-pro' || String(skuId || '').indexOf('pro-') === 0;
  }

  /* ==================== Auth Flow ==================== */
  function clearLockTimer() {
    if (state.lockTimer) {
      clearInterval(state.lockTimer);
      state.lockTimer = null;
    }
    state.lockRemain = 0;
  }

  function startLockCountdown(seconds) {
    clearLockTimer();
    state.lockRemain = seconds > 0 ? seconds : 900;
    var lockEl = $('auth-lock');
    var errEl = $('auth-error');
    var submitBtn = $('auth-submit-btn');
    if (errEl) errEl.classList.add('hidden');
    var renderTick = function () {
      var mins = Math.floor(state.lockRemain / 60);
      var secs = state.lockRemain % 60;
      var mm = mins < 10 ? '0' + mins : '' + mins;
      var ss = secs < 10 ? '0' + secs : '' + secs;
      if (lockEl) {
        lockEl.textContent = '尝试次数过多，请 15 分钟后再试（预计解锁倒计时 ' + mm + ':' + ss + '）';
        lockEl.classList.remove('hidden');
      }
      if (submitBtn) submitBtn.disabled = state.lockRemain > 0;
    };
    renderTick();
    state.lockTimer = setInterval(function () {
      state.lockRemain -= 1;
      if (state.lockRemain <= 0) {
        clearLockTimer();
        if (lockEl) lockEl.classList.add('hidden');
        if (submitBtn) submitBtn.disabled = false;
        return;
      }
      renderTick();
    }, 1000);
  }

  function showAuthView(errorMessage) {
    closeDrawer();
    $('app-view').classList.add('hidden');
    $('auth-view').classList.remove('hidden');
    var errEl = $('auth-error');
    if (errorMessage) {
      errEl.textContent = errorMessage;
      errEl.classList.remove('hidden');
    } else {
      errEl.classList.add('hidden');
    }
    var inp = $('auth-token-input');
    if (inp) {
      inp.value = '';
      setTimeout(function () { inp.focus(); }, 60);
    }
  }

  function enterConsole(mode) {
    clearLockTimer();
    state.mode = mode || '';
    $('auth-view').classList.add('hidden');
    $('app-view').classList.remove('hidden');
    updateTopbarMode(mode);
    setActiveTab(state.activeTab || 'overview');
    refreshAllData(true);
  }

  function updateTopbarMode(mode) {
    var badge = $('topbar-mode-badge');
    if (!badge) return;
    var m = modeLabel(mode);
    badge.className = 'badge ' + m.cls;
    badge.textContent = m.text;
  }

  function verifyAndEnter(token, persist, isAuto) {
    var submitBtn = $('auth-submit-btn');
    var errEl = $('auth-error');
    var lockEl = $('auth-lock');
    if (errEl) errEl.classList.add('hidden');
    if (!isAuto && lockEl) lockEl.classList.add('hidden');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '正在校验口令…';
    }
    return apiCall('/api/admin/auth/verify', {}, { token: token, skipAuthRedirect: true }).then(function (res) {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = '验证并进入控制台';
      }
      if (res.ok && res.json && res.json.ok) {
        saveToken(token, persist);
        enterConsole(res.json.mode || '');
        if (!isAuto) showToast('身份验证通过，欢迎回到管理后台', 'ok');
        return;
      }
      if (res.status === 429 || res.code === 'TOO_MANY_ATTEMPTS') {
        startLockCountdown(res.retryAfter || 900);
        return;
      }
      if (res.status === 401 || res.code === 'UNAUTHORIZED') {
        if (isAuto) {
          clearAllCredentials();
          showAuthView('已保存的口令已失效，请重新输入。');
        } else {
          errEl.textContent = '口令不正确，请核对后重试（连续输错 5 次将锁定 15 分钟）';
          errEl.classList.remove('hidden');
        }
        return;
      }
      if (res.status === 503 || res.code === 'ADMIN_NOT_CONFIGURED') {
        errEl.textContent = '服务端尚未配置管理员口令（ADMIN_TOKEN），请联系运维检查环境配置。';
        errEl.classList.remove('hidden');
        return;
      }
      errEl.textContent = res.error || '登录失败，请稍后重试';
      errEl.classList.remove('hidden');
    });
  }

  /* ==================== Tab Navigation ==================== */
  function setActiveTab(tab) {
    state.activeTab = tab;
    var panels = document.querySelectorAll('.tab-panel');
    for (var i = 0; i < panels.length; i++) {
      panels[i].classList.toggle('hidden', panels[i].id !== 'tab-' + tab);
    }
    var deskBtns = document.querySelectorAll('.desktop-nav [data-tab]');
    for (var j = 0; j < deskBtns.length; j++) {
      deskBtns[j].classList.toggle('active', deskBtns[j].getAttribute('data-tab') === tab);
    }
    var mobBtns = document.querySelectorAll('.bottom-nav .bottom-nav-btn');
    for (var k = 0; k < mobBtns.length; k++) {
      var btn = mobBtns[k];
      var grp = btn.getAttribute('data-mobile-group');
      var isAct = grp === 'marketing'
        ? (tab === 'coupons' || tab === 'promo')
        : (btn.getAttribute('data-tab') === tab);
      btn.classList.toggle('active', isAct);
    }
    if (tab === 'orders' && state.orders.length === 0) loadOrders();
    if (tab === 'products') {
      loadProducts();
      if (TUTORIALS_UI_ENABLED) loadTutorials(true);
    }
    if (tab === 'coupons') {
      if (state.products.length === 0) loadProducts();
      loadCoupons();
    }
    if (tab === 'promo') {
      if (state.products.length === 0) loadProducts();
      loadSettings();
      loadFeishuConfig();
      if (TUTORIALS_UI_ENABLED) loadTutorials(true);
    }
    if (tab === 'ai-ops') {
      if (state.products.length === 0) loadProducts();
      loadAiOpsAll();
    }
    if (tab === 'memberships') renderMembershipsSection();
  }

  /* ==================== Data Loaders ==================== */
  function setRefreshing(flag) {
    state.refreshing = flag;
    var icon = $('refresh-icon');
    var btn = $('btn-refresh');
    if (icon) icon.classList.toggle('spin', flag);
    if (btn) btn.disabled = flag;
  }

  function refreshAllData(silent) {
    if (!state.token) return Promise.resolve();
    setRefreshing(true);
    var tasks = [
      loadSummary(),
      loadOrders(),
      loadMemberships(),
      loadProducts(),
      loadCoupons(),
      loadSettings(),
      loadFeishuConfig(),
      loadAiBrief(true)
    ];
    if (TUTORIALS_UI_ENABLED) tasks.push(loadTutorials(true));
    if (state.activeTab === 'ai-ops') {
      tasks.push(loadAiHeartbeats(true), loadAiApprovals(true), loadAiTokenStatus(true), loadAiAuditLogs(true));
    }
    return Promise.all(tasks).then(function () {
      setRefreshing(false);
      var el = $('last-sync-time');
      if (el) el.textContent = '更新于 ' + formatBeijingTime(new Date().toISOString()).slice(11);
      if (!silent) showToast('数据已刷新', 'ok');
    }).catch(function () {
      setRefreshing(false);
    });
  }

  function loadSummary() {
    return apiCall('/api/admin/console/summary', {}).then(function (res) {
      if (!res.ok || !res.json) {
        if (res.status !== 401 && res.status !== 429) showToast(res.error || '加载概览失败', 'danger');
        return;
      }
      state.summary = res.json;
      if (res.json.health && res.json.health.mode) {
        state.mode = res.json.health.mode;
        updateTopbarMode(state.mode);
      }
      renderOverview();
      renderStock();
      updatePendingBadges();
    });
  }

  function updatePendingBadges() {
    var count = (state.summary && state.summary.storeOrders && Number(state.summary.storeOrders.pendingManual)) || 0;
    var dBadge = $('desktop-pending-badge');
    var mBadge = $('mobile-pending-badge');
    [dBadge, mBadge].forEach(function (el) {
      if (!el) return;
      if (count > 0) {
        el.textContent = count > 99 ? '99+' : String(count);
        el.classList.remove('hidden');
      } else {
        el.classList.add('hidden');
      }
    });
  }

  function loadOrders() {
    var payload = {
      source: state.orderFilter.source || 'all',
      limit: 100
    };
    if (state.orderFilter.status) payload.status = state.orderFilter.status;
    if (state.orderFilter.search) payload.search = state.orderFilter.search;
    return apiCall('/api/admin/console/orders', payload).then(function (res) {
      if (!res.ok || !res.json) {
        if (res.status !== 401 && res.status !== 429) showToast(res.error || '加载订单失败', 'danger');
        return;
      }
      state.orders = Array.isArray(res.json.orders) ? res.json.orders : [];
      state.ordersTotal = Number(res.json.total) || state.orders.length;
      renderOrders();
    });
  }

  function buildFallbackAdminSpuGroups(products) {
    var map = {};
    var order = [];
    for (var i = 0; i < products.length; i++) {
      var p = products[i];
      var sid = (p.spuId && String(p.spuId).trim()) || p.skuId;
      if (!map[sid]) {
        map[sid] = [];
        order.push(sid);
      }
      map[sid].push(p);
    }
    var groups = [];
    for (var j = 0; j < order.length; j++) {
      var spuId = order[j];
      var skus = map[spuId].slice().sort(function (a, b) {
        var as = Number(a.specSortOrder !== undefined ? a.specSortOrder : a.sortOrder) || 0;
        var bs = Number(b.specSortOrder !== undefined ? b.specSortOrder : b.sortOrder) || 0;
        if (as !== bs) return as - bs;
        return a.skuId < b.skuId ? -1 : a.skuId > b.skuId ? 1 : 0;
      });
      var def = skus.find(function (s) { return s.isDefaultSpec && s.active; }) ||
        skus.find(function (s) { return s.isDefaultSpec; }) ||
        skus.find(function (s) { return s.active; }) ||
        skus[0];
      var actCnt = skus.filter(function (s) { return s.active; }).length;
      groups.push({
        spuId: spuId,
        title: def.name || spuId,
        subtitle: def.subtitle || '',
        description: def.description || '',
        category: def.category || 'ai',
        imageUrl: def.imageUrl || '',
        badge: def.badge || '',
        promoTag: def.promoTag || '',
        sortOrder: Number(def.sortOrder) || 0,
        defaultSkuId: def.skuId,
        hasMultipleSpecs: skus.length > 1,
        specCount: skus.length,
        activeSpecCount: actCnt,
        inactiveSpecCount: skus.length - actCnt,
        groupMeta: null,
        hasCustomMeta: false,
        skus: skus
      });
    }
    return groups;
  }

  function loadProducts() {
    return apiCall('/api/admin/products', undefined, { method: 'GET' }).then(function (res) {
      if (!res.ok || !res.json) {
        if (res.status !== 401 && res.status !== 429) showToast(res.error || '加载商品失败', 'danger');
        return;
      }
      state.products = Array.isArray(res.json.products) ? res.json.products : [];
      state.spuGroups = Array.isArray(res.json.spuGroups)
        ? res.json.spuGroups
        : buildFallbackAdminSpuGroups(state.products);
      renderProducts();
      syncBannerSkuOptions();
      renderStock();
    });
  }

  function loadCoupons() {
    return apiCall('/api/admin/coupons/list', {}).then(function (res) {
      if (!res.ok || !res.json) {
        if (res.status !== 401 && res.status !== 429) showToast(res.error || '加载优惠券失败', 'danger');
        return;
      }
      state.coupons = Array.isArray(res.json.coupons) ? res.json.coupons : [];
      renderCoupons();
    });
  }

  function loadSettings() {
    return apiCall('/api/admin/settings', undefined, { method: 'GET' }).then(function (res) {
      if (!res.ok || !res.json || !res.json.settings) {
        if (res.status !== 401 && res.status !== 429) showToast(res.error || '加载运营设置失败', 'danger');
        return;
      }
      state.settings = res.json.settings;
      renderSettingsForm();
    });
  }

  function loadTutorials(silent) {
    if (!TUTORIALS_UI_ENABLED) return Promise.resolve();
    return apiCall('/api/admin/tutorials/list', {}, { method: 'POST' }).then(function (res) {
      if (!res.ok || !res.json || res.json.ok === false) {
        state.tutorialsLoaded = false;
        state.tutorialsError = (res.status === 404 || res.status === 405)
          ? '后端尚未开启教程管理接口'
          : (res.error || '加载教程列表失败');
        renderTutorials();
        syncProductTutorialOptions();
        if (!silent && res.status !== 401 && res.status !== 429) {
          showToast(state.tutorialsError, 'danger');
        }
        return;
      }
      var rawList = Array.isArray(res.json.tutorials) ? res.json.tutorials : [];
      var normalized = [];
      for (var i = 0; i < rawList.length; i++) {
        var t = normalizeTutorial(rawList[i]);
        if (t) normalized.push(t);
      }
      normalized.sort(function (a, b) {
        if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
        return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
      });
      state.tutorials = normalized;
      state.tutorialsLoaded = true;
      state.tutorialsError = '';
      renderTutorials();
      syncProductTutorialOptions();
    });
  }

  function loadFeishuConfig() {
    return apiCall('/api/admin/notify/config', undefined, { method: 'GET' }).then(function (res) {
      if (!res.ok || !res.json || !res.json.config) {
        if (res.status !== 401 && res.status !== 429) {
          var badges = $('feishu-status-badges');
          if (badges) badges.innerHTML = '<span class="badge badge-danger">加载失败</span>';
        }
        return;
      }
      state.feishuConfig = res.json.config;
      state.feishuLogs = Array.isArray(res.json.recentLogs) ? res.json.recentLogs : [];
      renderFeishuSection();
    });
  }

  function loadMemberships() {
    var payload = {
      type: 'all',
      limit: 200
    };
    if (state.memberFilter.status) payload.status = state.memberFilter.status;
    if (state.memberFilter.search) payload.search = state.memberFilter.search;
    return apiCall('/api/admin/console/memberships', payload).then(function (res) {
      if (!res.ok || !res.json) {
        if (res.status !== 401 && res.status !== 429) showToast(res.error || '加载会员与卡密失败', 'danger');
        return;
      }
      state.memberships = {
        siteCodes: Array.isArray(res.json.siteCodes) ? res.json.siteCodes : [],
        storeMemberships: Array.isArray(res.json.storeMemberships) ? res.json.storeMemberships : [],
        total: res.json.total || { siteCodes: 0, storeMemberships: 0 }
      };
      renderMembershipsSection();
    });
  }

  /* ==================== Render: Overview ==================== */
  function renderOverview() {
    var s = state.summary;
    if (!s) return;
    var so = s.storeOrders || {};
    var site = s.siteOrders || {};
    var mem = s.memberships || { site: {}, store: {} };
    var stockTotals = s.stockTotals || {};
    var health = s.health || {};

    var pendingManual = Number(so.pendingManual) || 0;
    var totalCents = (Number(so.receivedAmountCents) || 0) + (Number(site.receivedAmountCents) || 0);
    var activeMembers = (Number(mem.site && mem.site.active) || 0) + (Number(mem.store && mem.store.active) || 0);
    var lowStockCount = Number(stockTotals.lowStockCount) || 0;

    $('overview-kpis').innerHTML =
      '<button type="button" class="kpi-card clickable ' + (pendingManual > 0 ? 'highlight-warn' : '') + '" data-overview-action="pending_manual">' +
        '<div class="kpi-top"><span class="kpi-label">待核款人工单</span>' +
          (pendingManual > 0 ? '<span class="badge badge-warn">待处理</span>' : '<span class="badge badge-ok">已清空</span>') +
        '</div>' +
        '<div class="kpi-value num ' + (pendingManual > 0 ? 'warn' : '') + '">' + escapeHtml(pendingManual) + '</div>' +
        '<div class="kpi-foot">' + (pendingManual > 0 ? '<span class="kpi-cta">点击前往核款 →</span>' : '暂无积压人工单') + '</div>' +
      '</button>' +

      '<div class="kpi-card">' +
        '<div class="kpi-top"><span class="kpi-label">已成交实收总额</span><span class="badge badge-ok">净实收</span></div>' +
        '<div class="kpi-value num accent">¥' + escapeHtml(formatMoney(totalCents / 100)) + '</div>' +
        '<div class="kpi-foot num">商店 ¥' + escapeHtml(formatMoney(so.receivedAmount)) + ' · 主站 ¥' + escapeHtml(formatMoney(site.receivedAmount)) + '</div>' +
      '</div>' +

      '<button type="button" class="kpi-card clickable" data-overview-action="memberships">' +
        '<div class="kpi-top"><span class="kpi-label">有效会员与卡密</span><span class="badge badge-info">实时</span></div>' +
        '<div class="kpi-value num ok">' + escapeHtml(activeMembers) + '</div>' +
        '<div class="kpi-foot num">主站有效 ' + escapeHtml(mem.site.active || 0) + '（已核销 ' + escapeHtml(mem.site.redeemed || 0) + '）· 商店会员 ' + escapeHtml(mem.store.active || 0) + '</div>' +
      '</button>' +

      '<button type="button" class="kpi-card clickable ' + (lowStockCount > 0 ? 'highlight-warn' : '') + '" data-overview-action="stock">' +
        '<div class="kpi-top"><span class="kpi-label">低库存预警商品</span>' +
          (lowStockCount > 0 ? '<span class="badge badge-warn">需关注</span>' : '<span class="badge badge-ok">充足</span>') +
        '</div>' +
        '<div class="kpi-value num ' + (lowStockCount > 0 ? 'warn' : '') + '">' + escapeHtml(lowStockCount) + '</div>' +
        '<div class="kpi-foot num">共 ' + escapeHtml(stockTotals.skuCount || 0) + ' 个 SKU · 阈值 ≤ ' + escapeHtml(s.restockThreshold) + '</div>' +
      '</button>';

    $('overview-submetrics').innerHTML =
      '<button type="button" class="mini-stat" data-overview-action="pending_fulfillment"><span>待发货 / 待补货</span><strong class="num">' + escapeHtml((Number(so.paidPendingFulfillment) || 0) + (Number(site.waitRestock) || 0)) + '</strong></button>' +
      '<button type="button" class="mini-stat" data-overview-action="in_progress"><span>履约中</span><strong class="num">' + escapeHtml(so.inProgress || 0) + '</strong></button>' +
      '<button type="button" class="mini-stat" data-overview-action="after_sale"><span>售后中</span><strong class="num">' + escapeHtml(so.afterSale || 0) + '</strong></button>' +
      '<button type="button" class="mini-stat" data-overview-action="all_orders"><span>总订单数</span><strong class="num">' + escapeHtml((Number(so.total) || 0) + (Number(site.total) || 0)) + '</strong></button>';

    var mInfo = modeLabel(health.mode);
    var modeTag = $('health-mode-tag');
    if (modeTag) {
      modeTag.className = 'badge ' + mInfo.cls;
      modeTag.textContent = mInfo.text;
    }

    var skus = Array.isArray(health.confirmedSkus) ? health.confirmedSkus : [];
    var skuHtml = skus.length > 0
      ? skus.map(function (id) { return '<span class="code-chip" style="margin:2px 0 2px 4px">' + escapeHtml(id) + '</span>'; }).join('')
      : '<span style="color:var(--muted)">以商品管理配置为准</span>';

    $('overview-health').innerHTML =
      '<div class="kv-row"><span class="kv-key">运行模式</span><span class="kv-val">' + escapeHtml(health.mode || '--') + '</span></div>' +
      '<div class="kv-row"><span class="kv-key">支付宝凭证</span><span class="kv-val">' + (health.paymentConfigured ? '<span class="badge badge-ok">已配置</span>' : '<span class="badge badge-neutral">未配置</span>') + '</span></div>' +
      '<div class="kv-row"><span class="kv-key">异步通知地址</span><span class="kv-val">' + (health.notifyUrlConfigured ? '<span class="badge badge-ok">已配置</span>' : '<span class="badge badge-neutral">未配置</span>') + '</span></div>' +
      '<div class="kv-row"><span class="kv-key">线上商店总开关</span><span class="kv-val">' + (health.onlineEnabled ? '<span class="badge badge-ok">已开启</span>' : '<span class="badge badge-neutral">未开启</span>') + '</span></div>' +
      '<div class="kv-row"><span class="kv-key">白名单 SKU</span><span class="kv-val">' + skuHtml + '</span></div>' +
      '<div class="kv-row"><span class="kv-key">D1 数据库状态</span><span class="kv-val">' +
        (health.storeDbConfigured ? '<span class="badge badge-ok">商店库就绪</span> ' : '<span class="badge badge-danger">商店库未绑</span> ') +
        (health.membershipDbConfigured ? '<span class="badge badge-ok">会员库就绪</span>' : '<span class="badge badge-danger">会员库未绑</span>') +
      '</span></div>';
  }

  /* ==================== Render: Orders ==================== */
  function syncOrderFilterUI() {
    var srcBtns = document.querySelectorAll('[data-order-source]');
    for (var i = 0; i < srcBtns.length; i++) {
      srcBtns[i].classList.toggle('active', srcBtns[i].getAttribute('data-order-source') === state.orderFilter.source);
    }
    var stBtns = document.querySelectorAll('[data-order-status]');
    for (var j = 0; j < stBtns.length; j++) {
      stBtns[j].classList.toggle('active', stBtns[j].getAttribute('data-order-status') === state.orderFilter.status);
    }
    var inp = $('order-search-input');
    if (inp && inp.value !== state.orderFilter.search) inp.value = state.orderFilter.search;
    var clr = $('order-search-clear');
    if (clr) clr.classList.toggle('hidden', !state.orderFilter.search);
    var resetBtn = $('orders-reset-btn');
    var hasFilter = state.orderFilter.source !== 'all' || !!state.orderFilter.status || !!state.orderFilter.search;
    if (resetBtn) resetBtn.classList.toggle('hidden', !hasFilter);
  }

  function orderVoucherDisplay(order) {
    if (order.source === 'site') {
      if (order.membership && order.membership.maskedCode) return order.membership.maskedCode;
      if (order.activationCode) return order.activationCode;
      return '—';
    }
    var vc = order.voucherCode || (order.deliveryReceipt && order.deliveryReceipt.voucherCode) || '';
    var dc = order.deliveryCode || (order.deliveryReceipt && order.deliveryReceipt.deliveryCode) || '';
    return vc || dc || '—';
  }

  function renderOrders() {
    syncOrderFilterUI();
    var list = state.orders;
    var countEl = $('orders-count-text');
    if (countEl) {
      countEl.textContent = '共匹配 ' + state.ordersTotal + ' 条订单（当前展示 ' + list.length + ' 条）';
    }
    var desktopWrap = $('orders-desktop-wrap');
    var mobileList = $('orders-mobile-list');

    if (list.length === 0) {
      var emptyHtml = '<div class="empty-state"><div class="empty-title">未找到符合条件的订单</div><div>可尝试切换来源/状态筛选或更换搜索关键词</div></div>';
      desktopWrap.innerHTML = emptyHtml;
      mobileList.innerHTML = emptyHtml;
      return;
    }

    var rowsHtml = '';
    var cardsHtml = '';

    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      var oid = o.orderId || o.orderNo || '';
      var st = orderStatusMeta(o);
      var src = sourceMeta(o);
      var voucher = orderVoucherDisplay(o);
      var timeStr = formatBeijingTime(o.createdAt);
      var buyerContact = o.buyerContact || o.contact || '未填写';
      var oItems = getOrderItems(o, null);
      var oMulti = isMultiItemOrder(o, null);
      var oLineCount = oItems.length > 0 ? oItems.length : (Number(o.itemCount || o.item_count) || 1);
      var multiBadge = oMulti ? ' <span class="badge badge-info" style="font-size:10.5px">多件 · ' + escapeHtml(oLineCount) + ' 项</span>' : '';
      var qtyTag = Number(o.quantity) > 1 ? ' ×' + escapeHtml(o.quantity) : '';
      var refundedHint = Number(o.refundedAmount) > 0 ? '<span class="cell-sub" style="color:var(--danger)">已退 ¥' + escapeHtml(formatMoney(o.refundedAmount)) + '</span>' : '';
      var couponHint = o.couponCode ? '<span class="cell-sub" style="color:var(--accent)">券 ' + escapeHtml(o.couponCode) + (Number(o.discount) > 0 ? ' -¥' + escapeHtml(formatMoney(o.discount)) : '') + '</span>' : '';
      var pinBadge = o.source === 'store'
        ? (o.hasQueryPin ? ' <span class="badge badge-ok" style="font-size:10.5px">已设密码</span>' : ' <span class="badge badge-neutral" style="font-size:10.5px">未设密码</span>')
        : '';
      var profitBadge = renderOrderProfitBadgeHtml(o);

      rowsHtml +=
        '<tr class="clickable-row" data-open-order="' + escapeHtml(oid) + '">' +
          '<td>' +
            '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
              '<span class="mono" style="font-weight:600">' + escapeHtml(oid) + '</span>' +
              '<button type="button" class="btn btn-xs btn-ghost" data-copy-text="' + escapeHtml(oid) + '" data-copy-label="订单号">复制</button>' +
            '</div>' +
            '<span class="cell-sub num">' + escapeHtml(timeStr) + '</span>' +
          '</td>' +
          '<td>' +
            '<span class="badge ' + src.cls + '" style="margin-bottom:4px">' + escapeHtml(src.text) + '</span>' + multiBadge +
            '<div style="font-weight:600">' + escapeHtml(o.skuName || o.skuId) + qtyTag + '</div>' +
            '<span class="cell-sub mono">' + escapeHtml(o.skuId) + '</span>' +
          '</td>' +
          '<td class="num">' +
            '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
              '<strong style="font-size:14.5px">¥' + escapeHtml(formatMoney(o.amount)) + '</strong>' +
              profitBadge +
            '</div>' +
            couponHint + refundedHint +
          '</td>' +
          '<td>' +
            '<div style="max-width:200px;overflow-wrap:anywhere">' + escapeHtml(buyerContact) + '</div>' +
            '<div style="margin-top:4px">' + pinBadge + '</div>' +
          '</td>' +
          '<td>' + (voucher !== '—' ? '<span class="code-chip">' + escapeHtml(voucher) + '</span>' : '<span style="color:var(--subtle)">—</span>') + '</td>' +
          '<td><span class="badge ' + st.cls + '"><span class="badge-dot"></span>' + escapeHtml(st.text) + '</span></td>' +
          '<td><button type="button" class="btn btn-xs" data-open-order="' + escapeHtml(oid) + '">详情</button></td>' +
        '</tr>';

      cardsHtml +=
        '<article class="order-card" data-open-order="' + escapeHtml(oid) + '">' +
          '<div class="order-card-head">' +
            '<div class="order-card-badges">' +
              '<span class="badge ' + src.cls + '">' + escapeHtml(src.text) + '</span>' +
              multiBadge +
              '<span class="badge ' + st.cls + '"><span class="badge-dot"></span>' + escapeHtml(st.text) + '</span>' +
            '</div>' +
            '<div class="order-amount-stack">' +
              '<div class="order-amount num">¥' + escapeHtml(formatMoney(o.amount)) + '</div>' +
              profitBadge +
            '</div>' +
          '</div>' +
          '<div class="order-sku">' + escapeHtml(o.skuName || o.skuId) + qtyTag + '</div>' +
          '<div class="order-id-line">' +
            '<span class="order-id-text mono">' + escapeHtml(oid) + '</span>' +
            '<button type="button" class="btn btn-xs" data-copy-text="' + escapeHtml(oid) + '" data-copy-label="订单号">复制</button>' +
          '</div>' +
          '<div class="order-meta-line">' +
            '<span>买家：' + escapeHtml(buyerContact) + '</span>' +
            pinBadge +
            (o.couponCode ? '<span>优惠码：' + escapeHtml(o.couponCode) + '</span>' : '') +
            (voucher !== '—' ? '<span>凭证：<span class="mono">' + escapeHtml(voucher) + '</span></span>' : '') +
          '</div>' +
          '<div class="order-card-foot">' +
            '<span class="num">' + escapeHtml(timeStr) + '</span>' +
            '<span class="order-card-more">处理 / 详情 ›</span>' +
          '</div>' +
        '</article>';
    }

    desktopWrap.innerHTML =
      '<table class="data-table">' +
        '<thead><tr>' +
          '<th>订单号 / 时间</th>' +
          '<th>来源 / 商品</th>' +
          '<th>金额 / 优惠</th>' +
          '<th>买家邮箱 / QQ</th>' +
          '<th>卡密 / 凭证</th>' +
          '<th>状态</th>' +
          '<th>操作</th>' +
        '</tr></thead>' +
        '<tbody>' + rowsHtml + '</tbody>' +
      '</table>';
    mobileList.innerHTML = cardsHtml;
  }

  /* ==================== Render: Products ==================== */
  function renderProductThumbHtml(p) {
    var img = String(p.imageUrl || '').trim();
    if (isSafeSameOriginMedia(img)) {
      return '<div class="prod-thumb"><img src="' + escapeHtml(img) + '" alt="' + escapeHtml(p.name || p.skuId) + '"></div>';
    }
    if (/^https:\\/\\//i.test(img)) {
      return '<div class="prod-thumb" title="外链图片">外链图</div>';
    }
    var initials = String(p.skuId || 'SKU').slice(0, 3).toUpperCase();
    return '<div class="prod-thumb mono">' + escapeHtml(initials) + '</div>';
  }

  function renderProducts() {
    var statusBtns = document.querySelectorAll('[data-product-status]');
    for (var s = 0; s < statusBtns.length; s++) {
      statusBtns[s].classList.toggle('active', statusBtns[s].getAttribute('data-product-status') === state.productFilter.status);
    }
    var clr = $('product-search-clear');
    if (clr) clr.classList.toggle('hidden', !state.productFilter.search);

    var rawGroups = Array.isArray(state.spuGroups) && state.spuGroups.length > 0
      ? state.spuGroups.slice()
      : buildFallbackAdminSpuGroups(state.products);

    // Pin store-pro at top, keep all other SPU groups in backend order
    rawGroups.sort(function (a, b) {
      var aPro = a.spuId === 'store-pro' ? 0 : 1;
      var bPro = b.spuId === 'store-pro' ? 0 : 1;
      if (aPro !== bPro) return aPro - bPro;
      var as = Number(a.sortOrder) || 0;
      var bs = Number(b.sortOrder) || 0;
      if (as !== bs) return as - bs;
      return a.spuId < b.spuId ? -1 : a.spuId > b.spuId ? 1 : 0;
    });

    var q = state.productFilter.search.toLowerCase();
    var filteredGroups = [];
    var shownSkuCount = 0;

    for (var gIdx = 0; gIdx < rawGroups.length; gIdx++) {
      var grp = rawGroups[gIdx];
      var grpSkus = Array.isArray(grp.skus) ? grp.skus : [];
      var grpHay = [grp.spuId, grp.title, grp.subtitle, grp.category, grp.badge, grp.promoTag].join(' ').toLowerCase();
      var grpMatchesQuery = !q || grpHay.indexOf(q) !== -1;

      var matchedSkus = grpSkus.filter(function (p) {
        if (state.productFilter.status === 'active' && !p.active) return false;
        if (state.productFilter.status === 'inactive' && p.active) return false;
        if (q && !grpMatchesQuery) {
          var sName = p.sourcing && p.sourcing.upstreamName ? p.sourcing.upstreamName : '';
          var hay = [p.skuId, p.spuId, p.specLabel, p.name, p.subtitle, p.category, p.badge, p.promoTag, sName].join(' ').toLowerCase();
          if (hay.indexOf(q) === -1) return false;
        }
        return true;
      });
      if (matchedSkus.length > 0) {
        shownSkuCount += matchedSkus.length;
        filteredGroups.push({ group: grp, skus: matchedSkus });
      }
    }

    var activeCount = state.products.filter(function (x) { return x.active; }).length;
    $('products-count-text').textContent =
      '共 ' + rawGroups.length + ' 组商品（' + state.products.length + ' 个规格 SKU，上架中 ' + activeCount + ' 个，当前展示 ' + shownSkuCount + ' 个）';

    var desktopWrap = $('products-desktop-wrap');
    var mobileList = $('products-mobile-list');
    if (filteredGroups.length === 0) {
      var empty = '<div class="empty-state"><div class="empty-title">暂无匹配商品</div><div>可调整筛选条件或点击右上角新建商品</div></div>';
      desktopWrap.innerHTML = empty;
      mobileList.innerHTML = empty;
      return;
    }

    var desktopHtml = '<div class="spu-group-list">';
    var mobileHtml = '<div class="spu-group-list">';

    for (var i = 0; i < filteredGroups.length; i++) {
      var entry = filteredGroups[i];
      var g = entry.group;
      var skus = entry.skus;
      var isPro = g.spuId === 'store-pro';
      var totalSpecCount = Number(g.specCount) || (Array.isArray(g.skus) ? g.skus.length : skus.length);
      var activeSpecCount = g.activeSpecCount !== undefined
        ? Number(g.activeSpecCount)
        : (Array.isArray(g.skus) ? g.skus.filter(function (x) { return x.active; }).length : skus.filter(function (x) { return x.active; }).length);
      var isMulti = totalSpecCount > 1;
      var grpThumb = renderProductThumbHtml({ imageUrl: g.imageUrl, name: g.title, skuId: g.spuId });

      var grpBadgesHtml = '';
      if (isPro) {
        grpBadgesHtml += '<span class="badge badge-accent">年度会员 · 独立单规格</span>';
      } else if (isMulti) {
        grpBadgesHtml += '<span class="badge badge-accent">多规格 · 在售 ' + escapeHtml(activeSpecCount) + ' / 共 ' + escapeHtml(totalSpecCount) + ' 档</span>';
      } else {
        grpBadgesHtml += '<span class="badge badge-neutral">单规格</span>';
      }
      if (g.promoTag) {
        grpBadgesHtml += '<span class="badge badge-warn">' + escapeHtml(g.promoTag) + '</span>';
      }

      var grpActionsHtml = isPro
        ? ''
        : '<div class="spu-group-actions">' +
            '<button type="button" class="btn btn-sm btn-primary" data-add-spu-sku="' + escapeHtml(g.spuId) + '">+ 新增规格（SKU）</button>' +
            '<button type="button" class="btn btn-sm" data-edit-spu="' + escapeHtml(g.spuId) + '">编辑主卡</button>' +
          '</div>';

      var grpHeadHtml =
        '<div class="spu-group-head">' +
          '<div class="spu-group-head-main">' +
            grpThumb +
            '<div style="min-width:0;flex:1">' +
              '<div class="spu-group-title-row">' +
                '<span class="spu-group-title">' + escapeHtml(g.title || g.spuId) + '</span>' +
                grpBadgesHtml +
              '</div>' +
              '<div class="spu-group-meta">' +
                '<span class="mono">SPU: ' + escapeHtml(g.spuId) + '</span>' +
                '<span>' + escapeHtml(categoryLabel(g.category)) + '</span>' +
                '<span class="num">组排序 ' + escapeHtml(g.sortOrder) + '</span>' +
              '</div>' +
              (g.description ? '<div class="spu-group-desc">' + escapeHtml(g.description.length > 90 ? g.description.slice(0, 90) + '…' : g.description) + '</div>' : '') +
            '</div>' +
          '</div>' +
          grpActionsHtml +
        '</div>';

      var deskRows = '';
      var mobItems = '';

      for (var j = 0; j < skus.length; j++) {
        var p = skus[j];
        var pExtra = getProductExtraFields(p);
        var pm = purchaseModeMeta(pExtra.purchaseMode);
        var pmBadgeHtml = '<span class="badge ' + pm.cls + '" data-purchase-mode-badge="' + escapeHtml(pExtra.purchaseMode) + '">' + escapeHtml(pm.text) + '</span>';
        var metaChipsHtml = '<div class="prod-meta-chips">' + pmBadgeHtml +
          (pExtra.deliveryLabel ? '<span class="prod-delivery-chip">交付：' + escapeHtml(pExtra.deliveryLabel) + '</span>' : '') +
          (TUTORIALS_UI_ENABLED && pExtra.tutorialSlug ? '<span class="prod-delivery-chip mono">教程：' + escapeHtml(pExtra.tutorialSlug) + '</span>' : '') +
          '</div>';
        var cm = checkoutModeMeta(p.checkoutMode, p.onlineEnabled);
        var statusBadge = p.active
          ? '<span class="badge badge-ok">上架中</span>'
          : '<span class="badge badge-neutral">已下架</span>';
        var directUrl = 'https://quceku.app/store/?sku=' + encodeURIComponent(p.skuId);
        var directLinkBtn = p.active
          ? '<button type="button" class="btn btn-xs" data-copy-text="' + escapeHtml(directUrl) + '" data-copy-label="商品直达链接">复制直达链接</button>'
          : '<button type="button" class="btn btn-xs" disabled title="商品已下架，直达链接已停用">已下架（链接停用）</button>';
        var origHtml = Number(p.originalPrice) > 0 ? '<span class="cell-sub" style="text-decoration:line-through">原价 ¥' + escapeHtml(formatMoney(p.originalPrice)) + '</span>' : '';
        var invInfo = getProductInventoryInfo(p);
        var stockCls = invInfo.isUnlimited
          ? 'color:var(--ok);font-weight:600'
          : (invInfo.isOutOfStock ? 'color:var(--danger);font-weight:700' : (invInfo.isLow ? 'color:var(--warn);font-weight:700' : ''));
        var invModeBadgeHtml = '<span class="badge ' + invInfo.modeBadgeCls + '" data-inventory-mode-badge="' + escapeHtml(invInfo.mode) + '">' + escapeHtml(invInfo.modeBadgeText) + '</span>';
        var specText = (p.specLabel && String(p.specLabel).trim()) ? String(p.specLabel).trim() : '';
        var specBadgeHtml = isPro
          ? '<span class="spec-chip is-empty">固定权益</span>'
          : (specText
              ? '<span class="spec-chip">' + escapeHtml(specText) + '</span>'
              : '<span class="spec-chip is-empty">默认规格</span>');
        var defaultBadgeHtml = (!isPro && p.isDefaultSpec && (isMulti || specText))
          ? ' <span class="badge badge-ok">默认</span>'
          : '';
        var marginStripHtml = isPro ? '' : renderProductMarginStripHtml(p);
        var upstreamLinkHtml = isPro ? '' : renderProductUpstreamLinkHtml(p);
        var sourcesSummaryHtml = isPro ? '' : renderProductSourcesSummaryHtml(p);
        var sourceCount = Array.isArray(p.sources) ? p.sources.length : 0;
        var multiSourceBtnHtml = isPro
          ? ''
          : '<button type="button" class="btn btn-xs btn-upstream" data-manage-sources="' + escapeHtml(p.skuId) + '">多货源（' + escapeHtml(sourceCount) + '）</button>';

        deskRows +=
          '<tr data-admin-sku-row="' + escapeHtml(p.skuId) + '">' +
            '<td>' +
              '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
                specBadgeHtml +
                defaultBadgeHtml +
                '<span style="font-weight:600">' + escapeHtml(p.name) + '</span>' +
              '</div>' +
              '<span class="cell-sub mono">' + escapeHtml(p.skuId) + (isPro ? '' : ' · 规格排序 ' + escapeHtml(p.specSortOrder !== undefined ? p.specSortOrder : p.sortOrder)) + '</span>' +
              metaChipsHtml +
              sourcesSummaryHtml +
            '</td>' +
            '<td class="num">' +
              '<div>常规 <strong>¥' + escapeHtml(formatMoney(p.price)) + '</strong></div>' +
              '<span class="cell-sub" style="color:var(--accent)">会员 ¥' + escapeHtml(formatMoney(p.memberPrice)) + '</span>' +
              origHtml +
              marginStripHtml +
            '</td>' +
            '<td><span class="badge ' + cm.cls + '">' + escapeHtml(cm.text) + '</span></td>' +
            '<td class="num">' +
              '<div style="' + stockCls + '" data-inventory-stock="' + escapeHtml(invInfo.mode) + '">' + escapeHtml(invInfo.stockText) + '</div>' +
              '<div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-top:3px">' +
                invModeBadgeHtml +
                '<span class="cell-sub" style="margin-top:0">已售 ' + escapeHtml(p.soldCount) + '</span>' +
              '</div>' +
            '</td>' +
            '<td>' + statusBadge + '</td>' +
            '<td>' +
              '<div class="action-row">' +
                multiSourceBtnHtml +
                upstreamLinkHtml +
                directLinkBtn +
                '<button type="button" class="btn btn-xs" data-edit-product="' + escapeHtml(p.skuId) + '">编辑</button>' +
                '<button type="button" class="btn btn-xs" data-toggle-product="' + escapeHtml(p.skuId) + '">' + (p.active ? '下架' : '上架') + '</button>' +
              '</div>' +
            '</td>' +
          '</tr>';

        mobItems +=
          '<div class="spu-sku-mobile-item" data-admin-sku-card="' + escapeHtml(p.skuId) + '">' +
            '<div class="order-card-head">' +
              '<div class="order-card-badges">' +
                specBadgeHtml +
                defaultBadgeHtml +
                statusBadge +
                '<span class="badge ' + cm.cls + '">' + escapeHtml(cm.text) + '</span>' +
              '</div>' +
              '<div class="order-amount num">¥' + escapeHtml(formatMoney(p.price)) + '</div>' +
            '</div>' +
            '<div class="order-sku" style="margin-bottom:3px;font-size:13.5px">' + escapeHtml(p.name) + '</div>' +
            metaChipsHtml +
            '<div class="order-meta-line num">' +
              '<span class="mono">' + escapeHtml(p.skuId) + '</span>' +
              '<span style="color:var(--accent);font-weight:600">会员 ¥' + escapeHtml(formatMoney(p.memberPrice)) + '</span>' +
              (Number(p.originalPrice) > 0 ? '<span style="text-decoration:line-through">原价 ¥' + escapeHtml(formatMoney(p.originalPrice)) + '</span>' : '') +
              '<span style="' + stockCls + '" data-inventory-stock="' + escapeHtml(invInfo.mode) + '">' + escapeHtml(invInfo.stockText) + '</span>' +
              invModeBadgeHtml +
              '<span>已售 ' + escapeHtml(p.soldCount) + '</span>' +
            '</div>' +
            sourcesSummaryHtml +
            marginStripHtml +
            '<div class="order-card-foot" style="margin-top:6px;padding-top:6px">' +
              '<div class="action-row">' +
                multiSourceBtnHtml +
                upstreamLinkHtml +
                directLinkBtn +
                '<button type="button" class="btn btn-xs" data-toggle-product="' + escapeHtml(p.skuId) + '">' + (p.active ? '下架' : '上架') + '</button>' +
                '<button type="button" class="btn btn-xs btn-primary" data-edit-product="' + escapeHtml(p.skuId) + '">编辑</button>' +
              '</div>' +
            '</div>' +
          '</div>';
      }

      desktopHtml +=
        '<section class="spu-group-card' + (isPro ? ' is-store-pro' : '') + '" data-admin-spu-group="' + escapeHtml(g.spuId) + '">' +
          grpHeadHtml +
          '<div class="spu-sku-table-wrap">' +
            '<table class="data-table">' +
              '<thead><tr>' +
                '<th>规格 / SKU</th>' +
                '<th>价格体系</th>' +
                '<th>收款模式</th>' +
                '<th>库存 / 已售</th>' +
                '<th>状态</th>' +
                '<th>操作</th>' +
              '</tr></thead>' +
              '<tbody>' + deskRows + '</tbody>' +
            '</table>' +
          '</div>' +
        '</section>';

      mobileHtml +=
        '<section class="spu-group-card' + (isPro ? ' is-store-pro' : '') + '" data-admin-spu-group-mobile="' + escapeHtml(g.spuId) + '">' +
          grpHeadHtml +
          '<div class="spu-sku-mobile-list">' + mobItems + '</div>' +
        '</section>';
    }

    desktopHtml += '</div>';
    mobileHtml += '</div>';

    desktopWrap.innerHTML = desktopHtml;
    mobileList.innerHTML = mobileHtml;
  }

  /* ==================== Product Create / Edit Drawer ==================== */
  function openProductDrawer(skuId) {
    var existing = skuId ? state.products.find(function (x) { return x.skuId === skuId; }) : null;
    state.drawerMode = 'product';
    state.drawerOrderId = '';
    state.editingProductSku = existing ? existing.skuId : '';
    state.editingSpuId = '';
    state.addingSkuSpuId = '';

    $('drawer-backdrop').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    $('drawer-order-heading').textContent = existing ? ('编辑商品 · ' + existing.skuId) : '新建商店商品';
    $('drawer-badges').innerHTML = existing
      ? (existing.active ? '<span class="badge badge-ok">上架中</span>' : '<span class="badge badge-neutral">已下架</span>')
      : '<span class="badge badge-accent">新商品</span>';

    var p = existing || {
      skuId: '',
      name: '',
      subtitle: '',
      category: 'ai',
      badge: '',
      promoTag: '',
      description: '',
      features: [],
      imageUrl: '',
      price: 99,
      memberPrice: 79,
      originalPrice: 0,
      checkoutMode: 'manual',
      fulfillmentKind: 'voucher_topup',
      bundleTargetSku: '',
      requiresAccountInput: true,
      accountInputLabel: '代充账号 / 官方链接',
      inventoryMode: 'card_pool',
      serviceQuota: 0,
      stockThreshold: 5,
      sortOrder: 100,
      spuId: '',
      specLabel: '',
      specSortOrder: 100,
      isDefaultSpec: true,
      active: true
    };

    var isStorePro = existing && existing.skuId === 'store-pro';
    var parentGrp = existing
      ? state.spuGroups.find(function (g) { return g.spuId === (existing.spuId || existing.skuId); })
      : null;
    var hasNonTrivialSpu = Boolean(
      existing &&
      !isStorePro &&
      ((existing.spuId && existing.spuId !== existing.skuId) ||
        (existing.specLabel && String(existing.specLabel).trim()) ||
        (parentGrp && Number(parentGrp.specCount) > 1))
    );
    var spuInputVal = hasNonTrivialSpu ? (existing.spuId || existing.skuId) : '';
    var specSortVal = p.specSortOrder !== undefined && p.specSortOrder !== null ? p.specSortOrder : 100;
    var spuSectionHtml = isStorePro
      ? ''
      : '<div id="pf-spu-section" class="drawer-section" style="margin-top:14px">' +
          '<h3 class="drawer-section-title">多规格归属（SPU）<span class="badge badge-neutral">选填</span></h3>' +
          '<div class="form-grid-2">' +
            '<div class="form-row">' +
              '<label class="field-label" for="pf-spu-id">所属商品组（spuId）</label>' +
              '<input id="pf-spu-id" class="input mono" type="text" maxlength="64" value="' + escapeHtml(spuInputVal) + '" placeholder="' + (existing ? ('留空保持独立单规格（' + escapeHtml(existing.skuId) + '）') : '留空独立成组；填同组 spuId 合并') + '">' +
              '<div class="form-hint">同组商品在前台合并为 1 张卡片并显示规格切换按钮；清空且规格名为空可恢复独立单规格</div>' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="pf-spec-label">规格标签（specLabel）</label>' +
              '<input id="pf-spec-label" class="input" type="text" maxlength="32" value="' + escapeHtml(p.specLabel || '') + '" placeholder="如：$10、$25、月付（最多 32 字）">' +
              '<div class="form-hint">前台规格切换按钮上显示的简短名称</div>' +
            '</div>' +
          '</div>' +
          '<div class="form-grid-2">' +
            '<div class="form-row" style="margin-bottom:0">' +
              '<label class="field-label" for="pf-spec-sort">规格排序（0–99999，越小越靠前）</label>' +
              '<input id="pf-spec-sort" class="input num" type="number" min="0" max="99999" value="' + escapeHtml(specSortVal) + '">' +
            '</div>' +
            '<div class="form-row" style="margin-bottom:0;display:flex;align-items:flex-end">' +
              '<label class="check-row" style="width:100%">' +
                '<input id="pf-is-default-spec" type="checkbox"' + (p.isDefaultSpec ? ' checked' : '') + '>' +
                '<span>设为该组默认选中规格</span>' +
              '</label>' +
            '</div>' +
          '</div>' +
        '</div>';

    var featuresText = Array.isArray(p.features) ? p.features.join('\\n') : '';
    var pExtra = getProductExtraFields(p);
    var usageStepsText = pExtra.usageSteps.join('\\n');
    var tutorialOptsHtml = TUTORIALS_UI_ENABLED ? buildTutorialOptionsHtml(pExtra.tutorialSlug) : '';
    var contentSectionHtml =
      '<div id="pf-content-section" class="drawer-section" style="margin-top:14px">' +
        '<h3 class="drawer-section-title">购买规则、交付标签与详情内容<span class="badge badge-neutral">v2 扩展</span></h3>' +
        '<div class="form-grid-2">' +
          '<div class="form-row">' +
            '<label class="field-label" for="pf-purchase-mode">购买模式（purchaseMode）</label>' +
            '<select id="pf-purchase-mode" class="select">' +
              '<option value="guest"' + (pExtra.purchaseMode === 'guest' ? ' selected' : '') + '>游客可购 (guest)</option>' +
              '<option value="member_only"' + (pExtra.purchaseMode === 'member_only' ? ' selected' : '') + '>仅限会员购买 (member_only)</option>' +
            '</select>' +
            '<div class="form-hint">设为「仅限会员购买」后，未登录或非有效会员将在服务端被拦截</div>' +
          '</div>' +
          '<div class="form-row">' +
            '<label class="field-label" for="pf-delivery-label">交付标签（deliveryLabel）</label>' +
            '<input id="pf-delivery-label" class="input" type="text" maxlength="60" value="' + escapeHtml(pExtra.deliveryLabel) + '" placeholder="如：自动发码 / 15–30 分钟到账 / 人工协助">' +
            '<div class="form-hint">展示在商品卡片与详情页的简短时效/方式标签</div>' +
          '</div>' +
        '</div>' +
        (TUTORIALS_UI_ENABLED
          ? '<div class="form-row">' +
              '<label class="field-label" for="pf-tutorial-slug">关联使用教程（tutorialSlug）</label>' +
              '<select id="pf-tutorial-slug" class="select" data-current-slug="' + escapeHtml(pExtra.tutorialSlug) + '">' + tutorialOptsHtml + '</select>' +
              '<div class="form-hint" id="pf-tutorial-hint">' + (state.tutorialsLoaded ? '来自「促销与说明 → 使用教程管理」，可随时留空解绑' : '教程列表尚未就绪或暂未配置，仍可保留当前绑定值') + '</div>' +
            '</div>'
          : '') +
        '<div class="form-row">' +
          '<label class="field-label" for="pf-detail-md">商品详情说明（Markdown）</label>' +
          '<textarea id="pf-detail-md" class="textarea" rows="5" maxlength="20000" placeholder="支持标题（#）、加粗（**重点**）、无序/有序列表与链接，前台将安全渲染">' + escapeHtml(pExtra.detailMd) + '</textarea>' +
        '</div>' +
        '<div class="form-row">' +
          '<label class="field-label" for="pf-usage-steps">使用步骤（每行一步，自动拆分为数组）</label>' +
          '<textarea id="pf-usage-steps" class="textarea" rows="4" maxlength="5000" placeholder="下单并完成支付宝付款&#10;在支付结果页或订单详情查看凭证&#10;按页面说明完成账号激活或兑换">' + escapeHtml(usageStepsText) + '</textarea>' +
        '</div>' +
        '<div class="form-row" style="margin-bottom:0">' +
          '<label class="field-label" for="pf-delivery-note">交付与售后补充说明（deliveryNote）</label>' +
          '<textarea id="pf-delivery-note" class="textarea" rows="3" maxlength="2000" placeholder="说明发货窗口、核对方式、异常处理与售后边界">' + escapeHtml(pExtra.deliveryNote) + '</textarea>' +
        '</div>' +
      '</div>';

    var pSourcing = p.sourcing && typeof p.sourcing === 'object' ? p.sourcing : {};
    var initCostCents = Number(pSourcing.costCents) > 0 ? Math.round(Number(pSourcing.costCents)) : 0;
    var initCostYuan = initCostCents > 0 ? String(initCostCents / 100) : '';
    var sourcingSectionHtml = isStorePro
      ? ''
      : '<div id="pf-sourcing-section" class="drawer-section" style="margin-top:14px">' +
          '<h3 class="drawer-section-title">上游采购与成本核算（仅后台可见，绝不展示给顾客）<span class="badge badge-neutral">内部</span></h3>' +
          '<div class="form-grid-2">' +
            '<div class="form-row">' +
              '<label class="field-label" for="pf-cost-yuan">拿货成本价（元）</label>' +
              '<input id="pf-cost-yuan" class="input num" type="number" step="0.01" min="0" value="' + escapeHtml(initCostYuan) + '" placeholder="如：92（0 或留空不核算）">' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="pf-upstream-name">上游渠道 / 卖家</label>' +
              '<input id="pf-upstream-name" class="input" type="text" maxlength="64" value="' + escapeHtml(pSourcing.upstreamName || '') + '" placeholder="如：水塔 / 推特卖家">' +
            '</div>' +
          '</div>' +
          '<div id="pf-margin-preview" class="margin-preview-box" style="margin-top:0;margin-bottom:12px">填写拿货成本后，实时核算常规价与会员价毛利及毛利率（仅后台可见）。</div>' +
          '<div class="form-row">' +
            '<label class="field-label" for="pf-upstream-url">上游采购链接</label>' +
            '<input id="pf-upstream-url" class="input mono" type="text" maxlength="500" value="' + escapeHtml(pSourcing.upstreamUrl || '') + '" placeholder="如：https://shuita.xyz/sku/cursor_otp">' +
            '<div class="form-hint">仅支持 http:// 或 https:// 链接，保存后在商品列表和订单详情中可 1 秒直达上游。</div>' +
          '</div>' +
          '<div class="form-row" style="margin-bottom:0">' +
            '<label class="field-label" for="pf-sourcing-note">采购备注（最多 300 字）</label>' +
            '<textarea id="pf-sourcing-note" class="textarea" style="min-height:68px" rows="2" maxlength="300" placeholder="如：拿货口令、换汇汇率提醒或渠道注意事项">' + escapeHtml(pSourcing.sourcingNote || '') + '</textarea>' +
          '</div>' +
        '</div>';

    var pInv = getProductInventoryInfo(p);
    var bodyHtml =
      '<div id="drawer-action-error" class="alert alert-danger hidden" role="alert"></div>' +
      '<form id="form-product-upsert">' +
        '<div class="drawer-section">' +
          '<h3 class="drawer-section-title">基础信息</h3>' +
          '<div class="form-grid-2">' +
            '<div class="form-row">' +
              '<label class="field-label" for="pf-sku">SKU 标识（必填）</label>' +
              '<input id="pf-sku" class="input mono" type="text" value="' + escapeHtml(p.skuId) + '"' + (existing ? ' readonly' : ' required') + ' placeholder="如：openai-team-1m">' +
              '<div class="form-hint">2–48 位小写字母、数字或连字符</div>' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="pf-category">商品分类</label>' +
              '<select id="pf-category" class="select">' +
                '<option value="ai"' + (p.category === 'ai' ? ' selected' : '') + '>AI 订阅 (ai)</option>' +
                '<option value="gift"' + (p.category === 'gift' ? ' selected' : '') + '>礼品卡 (gift)</option>' +
                '<option value="membership"' + (p.category === 'membership' ? ' selected' : '') + '>会员权益 (membership)</option>' +
                '<option value="bundle"' + (p.category === 'bundle' ? ' selected' : '') + '>组合套餐 (bundle)</option>' +
                '<option value="other"' + (p.category === 'other' ? ' selected' : '') + '>云与服务 (other)</option>' +
              '</select>' +
            '</div>' +
          '</div>' +
          '<div class="form-row">' +
            '<label class="field-label" for="pf-name">商品名称（必填）</label>' +
            '<input id="pf-name" class="input" type="text" maxlength="120" value="' + escapeHtml(p.name) + '" required placeholder="例如：ChatGPT Plus 官方月度代充">' +
          '</div>' +
          '<div class="form-row">' +
            '<label class="field-label" for="pf-subtitle">商品副标题</label>' +
            '<input id="pf-subtitle" class="input" type="text" maxlength="160" value="' + escapeHtml(p.subtitle) + '" placeholder="例如：个人自有官方账号 · 15–30 分钟到账">' +
          '</div>' +
          '<div class="form-grid-2">' +
            '<div class="form-row">' +
              '<label class="field-label" for="pf-badge">标签（badge）</label>' +
              '<input id="pf-badge" class="input" type="text" maxlength="60" value="' + escapeHtml(p.badge) + '" placeholder="如：官方渠道，秒发">' +
              '<div class="form-hint">前台自定义标签，多个可用逗号分隔，留空则不显示</div>' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="pf-promo">动销角标（promoTag）</label>' +
              '<input id="pf-promo" class="input" type="text" maxlength="60" value="' + escapeHtml(p.promoTag) + '" placeholder="如：热卖、限时直降">' +
              '<div class="form-hint">前台高亮动销角标（如：热卖、限时直降），留空则不显示</div>' +
            '</div>' +
          '</div>' +
          '<div class="form-row">' +
            '<label class="field-label" for="pf-desc">商品详情说明</label>' +
            '<textarea id="pf-desc" class="textarea" rows="3" maxlength="5000" placeholder="说明发货时效、使用方式与售后边界">' + escapeHtml(p.description) + '</textarea>' +
          '</div>' +
          '<div class="form-row">' +
            '<label class="field-label" for="pf-features">商品卖点列表（每行一条，最多 20 条）</label>' +
            '<textarea id="pf-features" class="textarea" rows="4" placeholder="个人自有账号正规续费&#10;无需交接主邮箱密码&#10;提供官方账单核对">' + escapeHtml(featuresText) + '</textarea>' +
          '</div>' +
          '<div class="form-grid-2">' +
            '<div class="form-row" style="margin-bottom:0">' +
              '<label class="field-label" for="pf-sort">排序值（越小越靠前）</label>' +
              '<input id="pf-sort" class="input num" type="number" value="' + escapeHtml(p.sortOrder) + '">' +
            '</div>' +
            '<div class="form-row" style="margin-bottom:0;display:flex;align-items:flex-end">' +
              '<label class="check-row" style="width:100%">' +
                '<input id="pf-active" type="checkbox"' + (p.active ? ' checked' : '') + '>' +
                '<span>立即上架对外展示</span>' +
              '</label>' +
            '</div>' +
          '</div>' +
        '</div>' +

        spuSectionHtml +

        contentSectionHtml +

        '<div class="drawer-section" style="margin-top:14px">' +
          '<h3 class="drawer-section-title">商品主图（本地压缩上传 / 外链地址）</h3>' +
          '<div class="img-upload-box">' +
            '<div id="pf-img-preview" class="img-preview-box">暂无图片</div>' +
            '<div class="img-upload-ctrl">' +
              '<input id="pf-img-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" class="sr-only">' +
              '<div class="action-row">' +
                '<button type="button" id="btn-pick-product-img" class="btn btn-sm btn-primary">选择本地图片上传</button>' +
                '<button type="button" id="btn-clear-product-img" class="btn btn-sm">清空图片</button>' +
              '</div>' +
              '<input id="pf-image-url" class="input mono" type="text" value="' + escapeHtml(p.imageUrl) + '" placeholder="/api/store/media/... 或 https://...">' +
              '<div id="pf-img-status" class="form-hint" style="margin-top:0">支持 PNG / JPEG / WebP / GIF，自动压缩至 ≤ 1.2 MB 后安全上传。</div>' +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="drawer-section" style="margin-top:14px">' +
          '<h3 class="drawer-section-title">定价、收款模式与履约配置</h3>' +
          '<div class="form-grid-3">' +
            '<div class="form-row">' +
              '<label class="field-label" for="pf-price">常规价（元，必填）</label>' +
              '<input id="pf-price" class="input num" type="number" step="0.01" min="0" value="' + escapeHtml(p.price) + '" required>' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="pf-member-price">会员价（元，0=同常规）</label>' +
              '<input id="pf-member-price" class="input num" type="number" step="0.01" min="0" value="' + escapeHtml(p.memberPrice) + '">' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="pf-orig-price">划线原价（元，0=隐藏）</label>' +
              '<input id="pf-orig-price" class="input num" type="number" step="0.01" min="0" value="' + escapeHtml(p.originalPrice) + '">' +
            '</div>' +
          '</div>' +
          '<div class="form-grid-2">' +
            '<div class="form-row">' +
              '<label class="field-label" for="pf-checkout-mode">收款模式</label>' +
              '<select id="pf-checkout-mode" class="select">' +
                '<option value="online"' + (p.checkoutMode === 'online' ? ' selected' : '') + '>支付宝在线直付 (online)</option>' +
                '<option value="manual"' + (p.checkoutMode === 'manual' ? ' selected' : '') + '>人工核单接单 (manual)</option>' +
                '<option value="inquiry"' + (p.checkoutMode === 'inquiry' ? ' selected' : '') + '>人工询价不下单 (inquiry)</option>' +
              '</select>' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="pf-fulfillment-kind">履约类型</label>' +
              '<select id="pf-fulfillment-kind" class="select">' +
                '<option value="voucher_topup"' + (p.fulfillmentKind === 'voucher_topup' ? ' selected' : '') + '>代充凭证 (voucher_topup)</option>' +
                '<option value="membership_annual"' + (p.fulfillmentKind === 'membership_annual' ? ' selected' : '') + '>年度会员权益 (membership_annual)</option>' +
                '<option value="manual_service"' + (p.fulfillmentKind === 'manual_service' ? ' selected' : '') + '>人工服务 (manual_service)</option>' +
                '<option value="bundle_pro_plus_sku"' + (p.fulfillmentKind === 'bundle_pro_plus_sku' ? ' selected' : '') + '>会员+商品组合包 (bundle_pro_plus_sku)</option>' +
              '</select>' +
            '</div>' +
          '</div>' +
          '<div id="pf-bundle-wrap" class="form-row' + (p.fulfillmentKind === 'bundle_pro_plus_sku' ? '' : ' hidden') + '">' +
            '<label class="field-label" for="pf-bundle-target">组合包附带目标 SKU</label>' +
            '<input id="pf-bundle-target" class="input mono" type="text" value="' + escapeHtml(p.bundleTargetSku) + '" placeholder="例如：chatgpt-plus">' +
          '</div>' +
          '<div class="form-grid-2">' +
            '<div class="form-row">' +
              '<label class="field-label" for="pf-inventory-mode">库存模式</label>' +
              '<select id="pf-inventory-mode" class="select">' +
                '<option value="card_pool"' + (pInv.mode === 'card_pool' ? ' selected' : '') + '>卡密池发货 (card_pool)</option>' +
                '<option value="quota"' + (pInv.mode === 'quota' ? ' selected' : '') + '>按名额接单 (quota)</option>' +
                '<option value="unlimited"' + (pInv.mode === 'unlimited' ? ' selected' : '') + '>不限量 (unlimited)</option>' +
              '</select>' +
              '<div class="form-hint">卡密池以未发卡密数为准；按名额下单锁名额、取消/退款返还；不限量不触发低库存告警。</div>' +
            '</div>' +
            '<div id="pf-service-quota-wrap" class="form-row' + (pInv.mode === 'quota' ? '' : ' hidden') + '">' +
              '<label class="field-label" for="pf-service-quota">可售名额（非负整数）</label>' +
              '<input id="pf-service-quota" class="input num" type="number" step="1" min="0" max="1000000000" value="' + escapeHtml(pInv.serviceQuota) + '" placeholder="例如：20">' +
              '<div class="form-hint">仅「按名额接单」模式生效，0 表示暂无可售名额。</div>' +
            '</div>' +
          '</div>' +
          '<div class="form-grid-2">' +
            '<div class="form-row">' +
              '<label class="field-label" for="pf-threshold">低库存预警阈值</label>' +
              '<input id="pf-threshold" class="input num" type="number" min="0" max="1000000" value="' + escapeHtml(p.stockThreshold) + '">' +
            '</div>' +
            '<div class="form-row" style="display:flex;align-items:flex-end">' +
              '<label class="check-row" style="width:100%">' +
                '<input id="pf-req-account" type="checkbox"' + (p.requiresAccountInput ? ' checked' : '') + '>' +
                '<span>下单时要求填写待充账号</span>' +
              '</label>' +
            '</div>' +
          '</div>' +
          '<div class="form-row" style="margin-bottom:0">' +
            '<label class="field-label" for="pf-account-label">待充账号输入框提示标签</label>' +
            '<input id="pf-account-label" class="input" type="text" maxlength="120" value="' + escapeHtml(p.accountInputLabel) + '" placeholder="例如：代充账号 / 官方支付链接">' +
          '</div>' +
        '</div>' +

        sourcingSectionHtml +

        '<div style="margin-top:14px">' +
          '<button type="submit" id="btn-submit-product" class="btn btn-primary btn-block">' + (existing ? '保存商品修改' : '确认创建商品') + '</button>' +
        '</div>' +
      '</form>';

    if (existing) {
      bodyHtml +=
        '<details class="danger-box" style="margin-top:14px" id="box-delete-product">' +
          '<summary class="danger-summary"><span>删除商品（不可撤销）</span><span style="font-size:12px">展开确认 ▾</span></summary>' +
          '<div class="danger-inner">' +
            '<div class="alert alert-danger" style="margin-bottom:10px">若该商品已有历史订单引用，系统将自动阻止物理删除并建议改为下架。</div>' +
            '<button type="button" id="btn-confirm-delete-product" class="btn btn-danger btn-block" data-sku="' + escapeHtml(existing.skuId) + '">确认物理删除商品 ' + escapeHtml(existing.skuId) + '</button>' +
          '</div>' +
        '</details>';
    }

    $('drawer-body').innerHTML = bodyHtml;
    renderImagePreviewInto('pf-img-preview', p.imageUrl);
    bindProductDrawerEvents(!!existing, existing);
    if (TUTORIALS_UI_ENABLED && !state.tutorialsLoaded) loadTutorials(true);
  }

  function renderImagePreviewInto(boxId, url) {
    var box = $(boxId);
    if (!box) return;
    var clean = String(url || '').trim();
    box.innerHTML = '';
    if (!clean) {
      box.textContent = '暂无图片';
      return;
    }
    if (isSafeSameOriginMedia(clean)) {
      var img = document.createElement('img');
      img.src = clean;
      img.alt = '商品主图预览';
      box.appendChild(img);
    } else if (/^https:\\/\\//i.test(clean)) {
      box.textContent = '外链图片（前台展示）';
    } else {
      box.textContent = '地址格式待核对';
    }
  }

  function bindImageUploaderControls(opts) {
    var imgUrlInp = $(opts.urlInputId);
    var pickBtn = $(opts.pickBtnId);
    var clearImgBtn = $(opts.clearBtnId);
    var fileInp = $(opts.fileInputId);
    var statusEl = $(opts.statusId);
    var previewId = opts.previewId;
    if (imgUrlInp) {
      imgUrlInp.addEventListener('input', function () {
        renderImagePreviewInto(previewId, imgUrlInp.value);
      });
    }
    if (pickBtn && fileInp) {
      pickBtn.addEventListener('click', function () { fileInp.click(); });
      fileInp.addEventListener('change', function () {
        var file = fileInp.files && fileInp.files[0];
        if (!file) return;
        if (statusEl) statusEl.textContent = '正在压缩并上传图片…';
        pickBtn.disabled = true;
        compressImageFileToDataUrl(file).then(function (packed) {
          return apiCall('/api/admin/media/upload', {
            dataBase64: packed.dataBase64,
            contentType: packed.contentType
          });
        }).then(function (res) {
          pickBtn.disabled = false;
          fileInp.value = '';
          if (!res.ok || !res.json || !res.json.ok) {
            var err = (res && res.error) || '图片上传失败';
            if (statusEl) statusEl.textContent = err;
            showDrawerActionError(err);
            return;
          }
          var uploadedUrl = res.json.url;
          if (imgUrlInp) imgUrlInp.value = uploadedUrl;
          renderImagePreviewInto(previewId, uploadedUrl);
          if (statusEl) statusEl.textContent = '上传成功（' + Math.round((Number(res.json.size) || 0) / 1024) + ' KB），点击下方保存生效。';
          showToast('商品图片上传成功', 'ok');
        }).catch(function (err) {
          pickBtn.disabled = false;
          fileInp.value = '';
          var msg = (err && err.message) || '图片处理失败';
          if (statusEl) statusEl.textContent = msg;
          showDrawerActionError(msg);
        });
      });
    }
    if (clearImgBtn && imgUrlInp) {
      clearImgBtn.addEventListener('click', function () {
        imgUrlInp.value = '';
        renderImagePreviewInto(previewId, '');
        if (statusEl) statusEl.textContent = '图片已清空，保存后生效。';
      });
    }
  }

  function compressImageFileToDataUrl(file) {
    return new Promise(function (resolve, reject) {
      var allowed = { 'image/png': true, 'image/jpeg': true, 'image/webp': true, 'image/gif': true };
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error('读取本地图片失败')); };
      reader.onload = function () {
        var rawDataUrl = String(reader.result || '');
        if (allowed[file.type] && file.size > 0 && file.size <= 350 * 1024) {
          resolve({ dataBase64: rawDataUrl, contentType: file.type });
          return;
        }
        var img = new Image();
        img.onerror = function () {
          if (allowed[file.type] && file.size <= 1200 * 1024) {
            resolve({ dataBase64: rawDataUrl, contentType: file.type });
          } else {
            reject(new Error('图片解码失败，请更换 PNG / JPEG / WebP 图片'));
          }
        };
        img.onload = function () {
          var maxDim = 1280;
          var w = img.naturalWidth || img.width || 800;
          var h = img.naturalHeight || img.height || 800;
          if (w > maxDim || h > maxDim) {
            var ratio = Math.min(maxDim / w, maxDim / h);
            w = Math.max(1, Math.round(w * ratio));
            h = Math.max(1, Math.round(h * ratio));
          }
          var canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          var ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve({ dataBase64: rawDataUrl, contentType: file.type || 'image/png' });
            return;
          }
          ctx.drawImage(img, 0, 0, w, h);
          var targetMime = 'image/webp';
          var out = canvas.toDataURL(targetMime, 0.86);
          if (out.indexOf('data:image/webp') !== 0) {
            targetMime = 'image/jpeg';
            out = canvas.toDataURL(targetMime, 0.86);
          }
          var maxChars = Math.floor(1.2 * 1024 * 1024 * 1.37);
          var q = 0.78;
          while (out.length > maxChars && q >= 0.45) {
            out = canvas.toDataURL(targetMime, q);
            q -= 0.12;
          }
          resolve({ dataBase64: out, contentType: targetMime });
        };
        img.src = rawDataUrl;
      };
      reader.readAsDataURL(file);
    });
  }

  function bindProductDrawerEvents(isEdit, existing) {
    var ffSel = $('pf-fulfillment-kind');
    if (ffSel) {
      ffSel.addEventListener('change', function () {
        var wrap = $('pf-bundle-wrap');
        if (wrap) wrap.classList.toggle('hidden', ffSel.value !== 'bundle_pro_plus_sku');
      });
    }

    var invModeSel = $('pf-inventory-mode');
    var invQuotaWrap = $('pf-service-quota-wrap');
    if (invModeSel && invQuotaWrap) {
      invModeSel.addEventListener('change', function () {
        invQuotaWrap.classList.toggle('hidden', invModeSel.value !== 'quota');
      });
    }

    var tutSel = $('pf-tutorial-slug');
    if (tutSel) {
      tutSel.addEventListener('change', function () {
        tutSel.setAttribute('data-current-slug', tutSel.value);
      });
    }

    var skuInp = $('pf-sku');
    var spuSec = $('pf-spu-section');
    var srcSec = $('pf-sourcing-section');
    if (skuInp && !isEdit) {
      skuInp.addEventListener('input', function () {
        var isProTyped = skuInp.value.trim() === 'store-pro';
        if (spuSec) spuSec.classList.toggle('hidden', isProTyped);
        if (srcSec) srcSec.classList.toggle('hidden', isProTyped);
      });
    }

    var syncPfMargin = function () {
      updateMarginPreviewBox('pf-margin-preview', 'pf-price', 'pf-member-price', 'pf-cost-yuan');
    };
    ['pf-price', 'pf-member-price', 'pf-cost-yuan'].forEach(function (fid) {
      var el = $(fid);
      if (el) el.addEventListener('input', syncPfMargin);
    });
    syncPfMargin();

    bindImageUploaderControls({
      urlInputId: 'pf-image-url',
      pickBtnId: 'btn-pick-product-img',
      clearBtnId: 'btn-clear-product-img',
      fileInputId: 'pf-img-file',
      statusId: 'pf-img-status',
      previewId: 'pf-img-preview'
    });

    var form = $('form-product-upsert');
    if (form) {
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var skuId = ($('pf-sku').value || '').trim();
        var name = ($('pf-name').value || '').trim();
        var priceVal = Number($('pf-price').value);
        var memberVal = Number($('pf-member-price').value || 0);
        var origVal = Number($('pf-orig-price').value || 0);
        if (!skuId || !name || !isFinite(priceVal) || priceVal < 0) {
          showDrawerActionError('请完整填写合法的 SKU、商品名称与常规价');
          return;
        }
        var features = String($('pf-features').value || '')
          .split(/\\r?\\n/)
          .map(function (s) { return s.trim(); })
          .filter(Boolean)
          .slice(0, 20);
        var usageSteps = String(($('pf-usage-steps') && $('pf-usage-steps').value) || '')
          .split(/\\r?\\n/)
          .map(function (s) { return s.trim(); })
          .filter(Boolean)
          .slice(0, 30);
        var purchaseModeVal = ($('pf-purchase-mode') && $('pf-purchase-mode').value) === 'member_only' ? 'member_only' : 'guest';
        var deliveryLabelVal = ($('pf-delivery-label') ? $('pf-delivery-label').value : '').trim();
        var tutorialSlugVal = TUTORIALS_UI_ENABLED
          ? ($('pf-tutorial-slug') ? $('pf-tutorial-slug').value : '').trim()
          : String((existing && existing.tutorialSlug) || '').trim();
        var detailMdVal = $('pf-detail-md') ? $('pf-detail-md').value : '';
        var deliveryNoteVal = ($('pf-delivery-note') ? $('pf-delivery-note').value : '').trim();
        var payload = {
          skuId: skuId,
          name: name,
          subtitle: $('pf-subtitle').value.trim(),
          category: $('pf-category').value,
          badge: $('pf-badge').value.trim(),
          promoTag: $('pf-promo').value.trim(),
          description: $('pf-desc').value.trim(),
          features: features,
          purchaseMode: purchaseModeVal,
          deliveryLabel: deliveryLabelVal,
          tutorialSlug: tutorialSlugVal || null,
          detailMd: detailMdVal,
          usageSteps: usageSteps,
          deliveryNote: deliveryNoteVal,
          imageUrl: $('pf-image-url').value.trim(),
          price: priceVal,
          memberPrice: isFinite(memberVal) && memberVal >= 0 ? memberVal : 0,
          originalPrice: isFinite(origVal) && origVal >= 0 ? origVal : 0,
          checkoutMode: $('pf-checkout-mode').value,
          fulfillmentKind: $('pf-fulfillment-kind').value,
          bundleTargetSku: $('pf-fulfillment-kind').value === 'bundle_pro_plus_sku' ? $('pf-bundle-target').value.trim() : '',
          requiresAccountInput: $('pf-req-account').checked,
          accountInputLabel: $('pf-account-label').value.trim(),
          inventoryMode: $('pf-inventory-mode') ? $('pf-inventory-mode').value : 'card_pool',
          stockThreshold: Math.max(0, parseInt($('pf-threshold').value, 10) || 0),
          sortOrder: parseInt($('pf-sort').value, 10) || 100,
          active: $('pf-active').checked
        };

        if (payload.inventoryMode === 'quota' && $('pf-service-quota')) {
          var rawQuotaStr = String($('pf-service-quota').value || '').trim();
          var quotaVal = rawQuotaStr === '' ? 0 : Number(rawQuotaStr);
          if (!isFinite(quotaVal) || Math.floor(quotaVal) !== quotaVal || quotaVal < 0 || quotaVal > 1000000000) {
            showDrawerActionError('可售名额必须为 0 至 1000000000 之间的整数');
            return;
          }
          payload.serviceQuota = quotaVal;
        }

        if (skuId !== 'store-pro' && $('pf-spu-id')) {
          var spuIdVal = ($('pf-spu-id').value || '').trim();
          var specLabelVal = ($('pf-spec-label').value || '').trim();
          var rawSpecSort = parseInt($('pf-spec-sort').value, 10);
          var specSortVal = isFinite(rawSpecSort) ? Math.max(0, Math.min(99999, rawSpecSort)) : 100;
          var isDefaultVal = $('pf-is-default-spec').checked;

          if (spuIdVal) {
            payload.spuId = spuIdVal;
            payload.specLabel = specLabelVal;
            payload.specSortOrder = specSortVal;
            payload.isDefaultSpec = isDefaultVal;
          } else if (specLabelVal) {
            // Standalone product gaining a specLabel keeps its own skuId as spuId
            payload.spuId = skuId;
            payload.specLabel = specLabelVal;
            payload.specSortOrder = specSortVal;
            payload.isDefaultSpec = isDefaultVal;
          } else if (existing && ((existing.spuId && existing.spuId !== existing.skuId) || (existing.specLabel && String(existing.specLabel).trim()))) {
            // Explicitly restore standalone single-spec product
            payload.spuId = '';
          }
        }

        if (skuId !== 'store-pro' && $('pf-sourcing-section')) {
          var pfCostRaw = ($('pf-cost-yuan').value || '').trim();
          var pfCostNum = pfCostRaw === '' ? 0 : Number(pfCostRaw);
          if (pfCostRaw !== '' && (!isFinite(pfCostNum) || pfCostNum < 0)) {
            showDrawerActionError('拿货成本价必须为大于等于 0 的数字');
            return;
          }
          var pfCostCents = Math.round(pfCostNum * 100);
          var pfUpstreamUrl = ($('pf-upstream-url').value || '').trim();
          if (pfUpstreamUrl && !isSafeHttpUrl(pfUpstreamUrl)) {
            showDrawerActionError('上游采购链接必须为合法的 http:// 或 https:// 地址（不含空白）');
            return;
          }
          var pfUpstreamName = ($('pf-upstream-name').value || '').trim();
          var pfSourcingNote = ($('pf-sourcing-note').value || '').trim();
          var prevS = existing && existing.sourcing ? existing.sourcing : null;
          var hadPrevSourcing = Boolean(
            prevS && (prevS.upstreamUrl || prevS.upstreamName || Number(prevS.costCents) > 0 || prevS.sourcingNote)
          );
          var hasNewSourcing = Boolean(pfUpstreamUrl || pfUpstreamName || pfCostCents > 0 || pfSourcingNote);
          if (hadPrevSourcing || hasNewSourcing) {
            payload.upstreamUrl = pfUpstreamUrl;
            payload.upstreamName = pfUpstreamName;
            payload.costCents = pfCostCents;
            payload.sourcingNote = pfSourcingNote;
          }
        }

        var btn = $('btn-submit-product');
        btn.disabled = true;
        btn.textContent = '正在保存商品…';
        var endpoint = isEdit ? ('/api/admin/products/' + encodeURIComponent(skuId)) : '/api/admin/products';
        var method = isEdit ? 'PUT' : 'POST';
        apiCall(endpoint, payload, { method: method }).then(function (res) {
          btn.disabled = false;
          btn.textContent = isEdit ? '保存商品修改' : '确认创建商品';
          if (!res.ok || !res.json || !res.json.ok) {
            showDrawerActionError(res.error || '保存商品失败');
            return;
          }
          showToast(isEdit ? '商品已更新' : '新商品已创建', 'ok');
          closeDrawer();
          loadProducts();
          loadSummary();
        });
      });
    }

    var delBtn = $('btn-confirm-delete-product');
    if (delBtn) {
      delBtn.addEventListener('click', function () {
        var sku = delBtn.getAttribute('data-sku');
        delBtn.disabled = true;
        delBtn.textContent = '正在删除…';
        apiCall('/api/admin/products/delete', { skuId: sku }).then(function (res) {
          delBtn.disabled = false;
          delBtn.textContent = '确认物理删除商品 ' + sku;
          if (!res.ok || !res.json || !res.json.ok) {
            showDrawerActionError(res.error || '删除失败');
            return;
          }
          showToast('商品已删除', 'ok');
          closeDrawer();
          loadProducts();
          loadSummary();
        });
      });
    }
  }

  /* ==================== Add Spec (SKU) to SPU Drawer ==================== */
  function openAddSpuSkuDrawer(spuId) {
    if (!spuId || spuId === 'store-pro') return;
    var grp = state.spuGroups.find(function (g) { return g.spuId === spuId; });
    if (!grp) return;
    var skus = Array.isArray(grp.skus) ? grp.skus : [];
    var baseSku = skus.find(function (s) { return s.skuId === grp.defaultSkuId; }) || skus[0] || null;
    var maxSort = 100;
    for (var i = 0; i < skus.length; i++) {
      var sVal = Number(skus[i].specSortOrder !== undefined ? skus[i].specSortOrder : 100);
      if (isFinite(sVal) && sVal > maxSort) maxSort = sVal;
    }
    var suggestedSort = Math.min(99999, skus.length > 0 ? maxSort + 10 : 100);
    var defaultCheckoutMode = baseSku ? baseSku.checkoutMode : 'manual';
    var hasDefaultAlready = skus.some(function (s) { return s.isDefaultSpec; });
    var soleOriginalMissingLabel = skus.length === 1 && !String(skus[0].specLabel || '').trim();

    state.drawerMode = 'spu-add-sku';
    state.drawerOrderId = '';
    state.editingProductSku = '';
    state.editingSpuId = '';
    state.addingSkuSpuId = spuId;

    $('drawer-backdrop').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    $('drawer-order-heading').textContent = '新增规格（SKU）';
    $('drawer-badges').innerHTML =
      '<span class="badge badge-accent">' + escapeHtml(grp.title || spuId) + '</span>' +
      '<span class="badge badge-neutral mono">SPU: ' + escapeHtml(spuId) + '</span>';

    $('drawer-body').innerHTML =
      '<div id="drawer-action-error" class="alert alert-danger hidden" role="alert"></div>' +
      '<div class="alert alert-info">' +
        '所属商品组：<strong>' + escapeHtml(grp.title || spuId) + '</strong>（<span class="mono">' + escapeHtml(spuId) + '</span>），当前已有 <strong>' + escapeHtml(skus.length) + '</strong> 档规格。未填写的简介、分类、主图与卖点将自动继承该组默认规格配置。' +
      '</div>' +
      '<form id="form-spu-add-sku">' +
        '<div class="drawer-section">' +
          '<h3 class="drawer-section-title">规格标识与定价</h3>' +
          '<div class="form-grid-2">' +
            '<div class="form-row">' +
              '<label class="field-label" for="as-sku-id">新 SKU 标识（必填）</label>' +
              '<input id="as-sku-id" class="input mono" type="text" maxlength="48" required placeholder="如：' + escapeHtml(spuId) + '-25">' +
              '<div class="form-hint">2–48 位小写字母、数字或连字符，全店唯一</div>' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="as-spec-label">规格名称（必填）</label>' +
              '<input id="as-spec-label" class="input" type="text" maxlength="32" required placeholder="如：$25 / 月付 / 季付">' +
              '<div class="form-hint">展示在前台卡片规格按钮上的短名称（最多 32 字）</div>' +
            '</div>' +
          '</div>' +
          '<div class="form-grid-3">' +
            '<div class="form-row">' +
              '<label class="field-label" for="as-price">常规价（元，必填）</label>' +
              '<input id="as-price" class="input num" type="number" step="0.01" min="0" required placeholder="如：198">' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="as-member-price">会员价（元，0=同常规）</label>' +
              '<input id="as-member-price" class="input num" type="number" step="0.01" min="0" value="0" placeholder="如：175">' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="as-orig-price">划线原价（元，选填）</label>' +
              '<input id="as-orig-price" class="input num" type="number" step="0.01" min="0" value="0" placeholder="0 表示隐藏">' +
            '</div>' +
          '</div>' +
          '<div class="form-grid-2">' +
            '<div class="form-row">' +
              '<label class="field-label" for="as-checkout-mode">收款模式</label>' +
              '<select id="as-checkout-mode" class="select">' +
                '<option value="online"' + (defaultCheckoutMode === 'online' ? ' selected' : '') + '>支付宝在线直付 (online)</option>' +
                '<option value="manual"' + (defaultCheckoutMode === 'manual' ? ' selected' : '') + '>人工预约核单 (manual)</option>' +
                '<option value="inquiry"' + (defaultCheckoutMode === 'inquiry' ? ' selected' : '') + '>人工询价 (inquiry)</option>' +
              '</select>' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="as-status">上架状态</label>' +
              '<select id="as-status" class="select">' +
                '<option value="active" selected>立即上架对外展示</option>' +
                '<option value="inactive">暂不上架（下架态）</option>' +
              '</select>' +
            '</div>' +
          '</div>' +
          '<div class="form-grid-2">' +
            '<div class="form-row">' +
              '<label class="field-label" for="as-spec-sort">规格排序（0–99999）</label>' +
              '<input id="as-spec-sort" class="input num" type="number" min="0" max="99999" value="' + escapeHtml(suggestedSort) + '">' +
            '</div>' +
            '<div class="form-row" style="display:flex;align-items:flex-end">' +
              '<label class="check-row" style="width:100%">' +
                '<input id="as-is-default" type="checkbox"' + (!hasDefaultAlready ? ' checked' : '') + '>' +
                '<span>设为该组默认选中规格</span>' +
              '</label>' +
            '</div>' +
          '</div>' +
          '<div class="form-row" style="margin-bottom:0">' +
            '<label class="field-label" for="as-custom-name">自定义商品全称（选填）</label>' +
            '<input id="as-custom-name" class="input" type="text" maxlength="120" placeholder="留空自动生成「' + escapeHtml(grp.title || spuId) + '（规格名）」">' +
          '</div>' +
        '</div>' +
        '<div class="drawer-section" style="margin-top:14px">' +
          '<h3 class="drawer-section-title">上游采购与成本核算（仅后台可见，绝不展示给顾客）<span class="badge badge-neutral">内部</span></h3>' +
          '<div class="form-grid-2">' +
            '<div class="form-row">' +
              '<label class="field-label" for="as-cost-yuan">拿货成本价（元）</label>' +
              '<input id="as-cost-yuan" class="input num" type="number" step="0.01" min="0" placeholder="如：92（0 或留空不核算）">' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="as-upstream-name">上游渠道 / 卖家</label>' +
              '<input id="as-upstream-name" class="input" type="text" maxlength="64" placeholder="如：水塔 / 推特卖家">' +
            '</div>' +
          '</div>' +
          '<div id="as-margin-preview" class="margin-preview-box" style="margin-top:0;margin-bottom:12px">填写拿货成本后，实时核算常规价与会员价毛利及毛利率（仅后台可见）。</div>' +
          '<div class="form-row">' +
            '<label class="field-label" for="as-upstream-url">上游采购链接</label>' +
            '<input id="as-upstream-url" class="input mono" type="text" maxlength="500" placeholder="如：https://shuita.xyz/sku/cursor_otp">' +
          '</div>' +
          '<div class="form-row" style="margin-bottom:0">' +
            '<label class="field-label" for="as-sourcing-note">采购备注（最多 300 字）</label>' +
            '<textarea id="as-sourcing-note" class="textarea" style="min-height:68px" rows="2" maxlength="300" placeholder="如：拿货口令、换汇汇率提醒或渠道注意事项"></textarea>' +
          '</div>' +
        '</div>' +
        '<div style="margin-top:14px">' +
          '<button type="submit" id="btn-submit-spu-sku" class="btn btn-primary btn-block">确认新增规格（SKU）</button>' +
        '</div>' +
      '</form>';

    var syncAsMargin = function () {
      updateMarginPreviewBox('as-margin-preview', 'as-price', 'as-member-price', 'as-cost-yuan');
    };
    ['as-price', 'as-member-price', 'as-cost-yuan'].forEach(function (fid) {
      var el = $(fid);
      if (el) el.addEventListener('input', syncAsMargin);
    });
    syncAsMargin();

    var form = $('form-spu-add-sku');
    if (form) {
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var newSkuId = ($('as-sku-id').value || '').trim();
        var specLabel = ($('as-spec-label').value || '').trim();
        var priceVal = Number($('as-price').value);
        var memberVal = Number($('as-member-price').value || 0);
        var origVal = Number($('as-orig-price').value || 0);
        var specSort = parseInt($('as-spec-sort').value, 10);
        if (!newSkuId || !specLabel || !isFinite(priceVal) || priceVal < 0) {
          showDrawerActionError('请完整填写合法的新 SKU 标识、规格名称与常规价');
          return;
        }
        var asCostRaw = ($('as-cost-yuan').value || '').trim();
        var asCostNum = asCostRaw === '' ? 0 : Number(asCostRaw);
        if (asCostRaw !== '' && (!isFinite(asCostNum) || asCostNum < 0)) {
          showDrawerActionError('拿货成本价必须为大于等于 0 的数字');
          return;
        }
        var asCostCents = Math.round(asCostNum * 100);
        var asUpstreamUrl = ($('as-upstream-url').value || '').trim();
        if (asUpstreamUrl && !isSafeHttpUrl(asUpstreamUrl)) {
          showDrawerActionError('上游采购链接必须为合法的 http:// 或 https:// 地址（不含空白）');
          return;
        }
        var asUpstreamName = ($('as-upstream-name').value || '').trim();
        var asSourcingNote = ($('as-sourcing-note').value || '').trim();
        var payload = {
          skuId: newSkuId,
          specLabel: specLabel,
          priceCents: Math.round(priceVal * 100),
          memberPriceCents: isFinite(memberVal) && memberVal >= 0 ? Math.round(memberVal * 100) : 0,
          originalPriceCents: isFinite(origVal) && origVal >= 0 ? Math.round(origVal * 100) : 0,
          checkoutMode: $('as-checkout-mode').value,
          active: $('as-status').value === 'active',
          specSortOrder: isFinite(specSort) ? Math.max(0, Math.min(99999, specSort)) : 100,
          isDefaultSpec: $('as-is-default').checked
        };
        if (asUpstreamUrl || asUpstreamName || asCostCents > 0 || asSourcingNote) {
          payload.upstreamUrl = asUpstreamUrl;
          payload.upstreamName = asUpstreamName;
          payload.costCents = asCostCents;
          payload.sourcingNote = asSourcingNote;
        }
        var customName = ($('as-custom-name').value || '').trim();
        if (customName) payload.name = customName;

        var btn = $('btn-submit-spu-sku');
        btn.disabled = true;
        btn.textContent = '正在创建新规格…';
        apiCall('/api/admin/spus/' + encodeURIComponent(spuId) + '/skus', payload, { method: 'POST' }).then(function (res) {
          btn.disabled = false;
          btn.textContent = '确认新增规格（SKU）';
          if (!res.ok || !res.json || !res.json.ok) {
            showDrawerActionError(res.error || '新增规格失败');
            return;
          }
          closeDrawer();
          loadProducts();
          loadSummary();
          if (soleOriginalMissingLabel) {
            showToast('规格「' + specLabel + '」已新增；可点击原规格的“编辑”补填规格名（如 $10）', 'ok');
          } else {
            showToast('规格「' + specLabel + '」已新增', 'ok');
          }
        });
      });
    }
  }

  /* ==================== Edit SPU Master Card Drawer ==================== */
  function openEditSpuDrawer(spuId) {
    if (!spuId || spuId === 'store-pro') return;
    var grp = state.spuGroups.find(function (g) { return g.spuId === spuId; });
    if (!grp) return;

    state.drawerMode = 'spu-edit';
    state.drawerOrderId = '';
    state.editingProductSku = '';
    state.editingSpuId = spuId;
    state.addingSkuSpuId = '';

    $('drawer-backdrop').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    $('drawer-order-heading').textContent = '编辑主卡信息 · ' + spuId;
    $('drawer-badges').innerHTML =
      '<span class="badge badge-accent">SPU 主卡</span>' +
      '<span class="badge badge-neutral">共 ' + escapeHtml(grp.specCount || 1) + ' 档规格</span>';

    var meta = grp.groupMeta || {};
    var initTitle = meta.title || grp.title || '';
    var initSub = meta.subtitle || grp.subtitle || '';
    var initDesc = meta.description || grp.description || '';
    var initCat = meta.category || grp.category || 'ai';
    var initImg = meta.imageUrl || grp.imageUrl || '';
    var initBadge = meta.badge || grp.badge || '';
    var initPromo = meta.promoTag || grp.promoTag || '';
    var initSort = meta.sortOrder !== undefined && meta.sortOrder !== null ? meta.sortOrder : (grp.sortOrder !== undefined ? grp.sortOrder : 100);

    $('drawer-body').innerHTML =
      '<div id="drawer-action-error" class="alert alert-danger hidden" role="alert"></div>' +
      '<div class="alert alert-info">' +
        '仅更新主卡展示信息，不影响各规格独立价格与库存。' +
      '</div>' +
      '<form id="form-spu-edit">' +
        '<div class="drawer-section">' +
          '<h3 class="drawer-section-title">主卡公共展示信息</h3>' +
          '<div class="form-grid-2">' +
            '<div class="form-row">' +
              '<label class="field-label" for="spu-title">主卡标题</label>' +
              '<input id="spu-title" class="input" type="text" maxlength="120" value="' + escapeHtml(initTitle) + '" placeholder="如：美区 Apple ID 礼品卡">' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="spu-category">商品分类</label>' +
              '<select id="spu-category" class="select">' +
                '<option value="ai"' + (initCat === 'ai' ? ' selected' : '') + '>AI 订阅 (ai)</option>' +
                '<option value="gift"' + (initCat === 'gift' ? ' selected' : '') + '>礼品卡 (gift)</option>' +
                '<option value="membership"' + (initCat === 'membership' ? ' selected' : '') + '>会员权益 (membership)</option>' +
                '<option value="bundle"' + (initCat === 'bundle' ? ' selected' : '') + '>组合套餐 (bundle)</option>' +
                '<option value="other"' + (initCat === 'other' ? ' selected' : '') + '>云与服务 (other)</option>' +
              '</select>' +
            '</div>' +
          '</div>' +
          '<div class="form-row">' +
            '<label class="field-label" for="spu-subtitle">主卡副标题</label>' +
            '<input id="spu-subtitle" class="input" type="text" maxlength="160" value="' + escapeHtml(initSub) + '" placeholder="如：美区 App Store 余额直充 / 多面额可选">' +
          '</div>' +
          '<div class="form-grid-3">' +
            '<div class="form-row">' +
              '<label class="field-label" for="spu-badge">标签（badge）</label>' +
              '<input id="spu-badge" class="input" type="text" maxlength="60" value="' + escapeHtml(initBadge) + '" placeholder="如：官方渠道，秒发">' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="spu-promo">动销角标（promoTag）</label>' +
              '<input id="spu-promo" class="input" type="text" maxlength="60" value="' + escapeHtml(initPromo) + '" placeholder="如：多面额可选">' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="spu-sort">组排序（越小越靠前）</label>' +
              '<input id="spu-sort" class="input num" type="number" value="' + escapeHtml(initSort) + '">' +
            '</div>' +
          '</div>' +
          '<div class="form-row" style="margin-bottom:0">' +
            '<label class="field-label" for="spu-desc">主卡简介说明</label>' +
            '<textarea id="spu-desc" class="textarea" rows="4" maxlength="5000" placeholder="说明该系列商品的适用场景、发货时效与售后保障">' + escapeHtml(initDesc) + '</textarea>' +
          '</div>' +
        '</div>' +

        '<div class="drawer-section" style="margin-top:14px">' +
          '<h3 class="drawer-section-title">主卡公共主图（本地压缩上传 / 外链地址）</h3>' +
          '<div class="img-upload-box">' +
            '<div id="spu-img-preview" class="img-preview-box">暂无图片</div>' +
            '<div class="img-upload-ctrl">' +
              '<input id="spu-img-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" class="sr-only">' +
              '<div class="action-row">' +
                '<button type="button" id="btn-pick-spu-img" class="btn btn-sm btn-primary">选择本地图片上传</button>' +
                '<button type="button" id="btn-clear-spu-img" class="btn btn-sm">清空图片</button>' +
              '</div>' +
              '<input id="spu-image-url" class="input mono" type="text" value="' + escapeHtml(initImg) + '" placeholder="/api/store/media/... 或 https://...">' +
              '<div id="spu-img-status" class="form-hint" style="margin-top:0">子规格未单独设置图片时默认沿用主卡主图。</div>' +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div style="margin-top:14px">' +
          '<button type="submit" id="btn-submit-spu-edit" class="btn btn-primary btn-block">保存主卡展示信息</button>' +
        '</div>' +
      '</form>';

    renderImagePreviewInto('spu-img-preview', initImg);
    bindImageUploaderControls({
      urlInputId: 'spu-image-url',
      pickBtnId: 'btn-pick-spu-img',
      clearBtnId: 'btn-clear-spu-img',
      fileInputId: 'spu-img-file',
      statusId: 'spu-img-status',
      previewId: 'spu-img-preview'
    });

    var form = $('form-spu-edit');
    if (form) {
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var sortVal = parseInt($('spu-sort').value, 10);
        var payload = {
          title: ($('spu-title').value || '').trim(),
          subtitle: ($('spu-subtitle').value || '').trim(),
          description: ($('spu-desc').value || '').trim(),
          category: $('spu-category').value,
          imageUrl: ($('spu-image-url').value || '').trim(),
          badge: ($('spu-badge').value || '').trim(),
          promoTag: ($('spu-promo').value || '').trim(),
          sortOrder: isFinite(sortVal) ? sortVal : 100
        };
        var btn = $('btn-submit-spu-edit');
        btn.disabled = true;
        btn.textContent = '正在保存主卡…';
        apiCall('/api/admin/spus/' + encodeURIComponent(spuId), payload, { method: 'PUT' }).then(function (res) {
          btn.disabled = false;
          btn.textContent = '保存主卡展示信息';
          if (!res.ok || !res.json || !res.json.ok) {
            showDrawerActionError(res.error || '保存主卡信息失败');
            return;
          }
          showToast('主卡展示信息已更新', 'ok');
          closeDrawer();
          loadProducts();
        });
      });
    }
  }

  /* ==================== Multi-Source Pool Drawer ==================== */
  function parseInStockValuesText(raw) {
    var parts = String(raw || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var item = parts[i];
      if (item === 'true') out.push(true);
      else if (item === 'false') out.push(false);
      else if (/^-?\\d+(?:\\.\\d+)?$/.test(item)) out.push(Number(item));
      else out.push(item);
    }
    return out;
  }

  function openSourcesDrawer(skuId) {
    if (!skuId || skuId === 'store-pro') return;
    var p = state.products.find(function (x) { return x.skuId === skuId; }) || null;
    state.drawerMode = 'sources';
    state.drawerOrderId = '';
    state.editingProductSku = '';
    state.editingSpuId = '';
    state.addingSkuSpuId = '';
    state.editingCouponCode = '';
    state.sourcesDrawerSku = skuId;
    state.sourcesDrawerEditId = '';
    state.sourcesDrawerReadyToRelist = false;
    state.sourcesDrawerLastCheck = null;
    state.sourcesDrawerList = p && Array.isArray(p.sources) ? p.sources.slice() : [];

    $('drawer-backdrop').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    renderSourcesDrawer();
    loadSourcesForDrawer(skuId);
  }

  function loadSourcesForDrawer(skuId) {
    return apiCall('/api/ai/sources?skuId=' + encodeURIComponent(skuId), undefined, { method: 'GET' }).then(function (res) {
      if (state.drawerMode !== 'sources' || state.sourcesDrawerSku !== skuId) return;
      if (!res.ok || !res.json) {
        if (res.code === 'OPS_SCHEMA_NOT_READY') {
          showDrawerActionError('数据库尚未应用 0009 迁移，请先执行迁移后再使用多货源池。');
        } else if (res.status !== 401 && res.status !== 429) {
          showDrawerActionError(res.error || '加载货源清单失败');
        }
        return;
      }
      state.sourcesDrawerList = Array.isArray(res.json.sources) ? res.json.sources : [];
      renderSourcesDrawer();
    });
  }

  function handleSourceMutationFeedback(res, fallbackMsg) {
    var data = (res && res.json) || {};
    var sources = Array.isArray(data.sources) ? data.sources : [];
    if (data.autoOffline) {
      showToast('所有货源均断货，该商品已自动下架！', 'danger');
    } else if (data.switched) {
      var nextPrimary = sources.find(function (s) { return s.id === data.primarySourceId; }) || sources.find(function (s) { return s.isPrimary; });
      showToast('已自动切换主货源为 ' + (nextPrimary ? nextPrimary.name : '备选渠道'), 'ok');
    } else if (data.readyToRelist) {
      showToast('货源已恢复有货，可核对价格后一键重新上架', 'ok');
    } else {
      showToast(fallbackMsg || '货源已更新', 'ok');
    }
  }

  function renderSourcesDrawer() {
    var skuId = state.sourcesDrawerSku;
    var p = state.products.find(function (x) { return x.skuId === skuId; }) || null;
    var list = Array.isArray(state.sourcesDrawerList) ? state.sourcesDrawerList : [];
    var editing = state.sourcesDrawerEditId
      ? list.find(function (s) { return s.id === state.sourcesDrawerEditId; }) || null
      : null;
    var inStockCount = list.filter(function (s) { return s.stockStatus === 'in_stock'; }).length;

    $('drawer-order-heading').textContent = '多货源池 · ' + (p ? p.name : skuId);
    $('drawer-badges').innerHTML =
      '<span class="badge badge-neutral mono">' + escapeHtml(skuId) + '</span>' +
      (p ? (p.active ? '<span class="badge badge-ok">上架中</span>' : '<span class="badge badge-danger">已下架</span>') : '') +
      '<span class="badge ' + (inStockCount > 0 ? 'badge-ok' : (list.length > 0 ? 'badge-danger' : 'badge-neutral')) + '">' +
        (inStockCount > 0 ? ('有货 ' + inStockCount + ' / 共 ' + list.length + ' 家') : (list.length > 0 ? '全断货' : '暂无货源')) +
      '</span>';

    var priceYuan = p ? Number(p.price || 0) : 0;
    var memberYuan = p ? Number(p.memberPrice || 0) : 0;

    var relistBannerHtml = '';
    if (p && !p.active && (state.sourcesDrawerReadyToRelist || inStockCount > 0)) {
      relistBannerHtml =
        '<div class="alert alert-ok" id="sources-relist-banner" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">' +
          '<span><strong>货源已恢复有货：</strong>当前商品处于下架状态，核对售价与进价后可一键重新上架。</span>' +
          '<button type="button" id="btn-drawer-relist-sku" class="btn btn-xs btn-ok">一键重新上架</button>' +
        '</div>';
    }

    var checkBannerHtml = '';
    if (state.sourcesDrawerLastCheck) {
      var chk = state.sourcesDrawerLastCheck;
      var chkList = Array.isArray(chk.checks) ? chk.checks : [];
      var blockedCnt = chkList.filter(function (c) { return c.lastCheckStatus === 'challenge_blocked'; }).length;
      checkBannerHtml =
        '<div class="alert ' + (blockedCnt > 0 ? 'alert-warn' : 'alert-info') + '">' +
          '<strong>合规巡检完成：</strong>本次巡检 ' + escapeHtml(chk.checked || 0) + ' 家可自动巡检货源' +
          (blockedCnt > 0 ? ('，其中 ' + escapeHtml(blockedCnt) + ' 家遇到人机验证已自动暂停，请改用人工喂价或正规 API。') : '。') +
        '</div>';
    }

    var topSummaryHtml =
      '<div class="drawer-section">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">' +
          '<div>' +
            '<div style="font-size:14.5px;font-weight:700;color:var(--ink)">' + escapeHtml(p ? p.name : skuId) + '</div>' +
            '<div class="num" style="font-size:12.5px;color:var(--muted);margin-top:3px">' +
              '常规价 <strong>¥' + escapeHtml(formatMoney(priceYuan)) + '</strong> · 会员价 <strong style="color:var(--accent)">¥' + escapeHtml(formatMoney(memberYuan > 0 ? memberYuan : priceYuan)) + '</strong>' +
            '</div>' +
          '</div>' +
          '<button type="button" id="btn-drawer-check-sku-sources" class="btn btn-sm">立即巡检本商品合规货源</button>' +
        '</div>' +
      '</div>';

    var listItemsHtml = '';
    if (list.length === 0) {
      listItemsHtml = '<div class="empty-state" style="padding:20px 14px"><div class="empty-title" style="font-size:13.5px">尚未配置多货源</div><div style="font-size:12.5px">在下方添加主选和备选货源，主货源断货时系统会自动切换备选，全断货自动下架防卖超。</div></div>';
    } else {
      for (var i = 0; i < list.length; i++) {
        var s = list[i];
        var stM = sourceStockMeta(s.stockStatus);
        var monM = sourceMonitorMeta(s.monitorMode);
        var chkM = sourceCheckMeta(s.lastCheckStatus);
        var costYuan = (Number(s.costCents) || 0) / 100;
        var margin = computeLocalMargin(priceYuan, memberYuan, costYuan);
        var memMarginTxt = margin.hasCost && margin.memberMarginPct !== null
          ? ('会员毛利 ' + formatYuanFromCents(margin.memberProfitCents) + ' (' + formatMarginPct(margin.memberMarginPct) + ')')
          : '未计毛利';
        var regMarginTxt = margin.hasCost && margin.regularMarginPct !== null
          ? ('常规毛利 ' + formatYuanFromCents(margin.regularProfitCents) + ' (' + formatMarginPct(margin.regularMarginPct) + ')')
          : '';
        var itemCls = 'source-pool-item' + (s.isPrimary ? ' is-primary' : (s.stockStatus !== 'in_stock' ? ' is-out' : ''));
        var checkTimeTxt = s.lastCheckedAt ? formatBeijingTime(s.lastCheckedAt) : '尚未巡检';

        listItemsHtml +=
          '<div class="' + itemCls + '" data-source-item-id="' + escapeHtml(s.id) + '">' +
            '<div class="source-pool-head">' +
              '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0">' +
                (s.isPrimary ? '<span class="badge badge-accent">主选</span>' : '') +
                '<span class="source-pool-title">' + escapeHtml(s.name) + '</span>' +
                '<span class="badge ' + stM.cls + '">' + escapeHtml(stM.text) + '</span>' +
                '<span class="badge ' + monM.cls + '">' + escapeHtml(monM.text) + '</span>' +
                (s.lastCheckStatus === 'challenge_blocked' || s.lastCheckStatus === 'error'
                  ? '<span class="badge ' + chkM.cls + '">' + escapeHtml(chkM.text) + '</span>'
                  : '') +
              '</div>' +
              '<div class="num" style="font-size:15px;font-weight:700;color:var(--ink)">' + escapeHtml(formatYuanFromCents(s.costCents)) + '</div>' +
            '</div>' +
            '<div class="source-pool-meta num">' +
              '<span>优先级：' + escapeHtml(s.priority) + '</span>' +
              '<span>' + escapeHtml(memMarginTxt) + '</span>' +
              (regMarginTxt ? '<span>' + escapeHtml(regMarginTxt) + '</span>' : '') +
            '</div>' +
            '<div class="source-pool-meta">' +
              '<span class="num">最近巡检：' + escapeHtml(checkTimeTxt) + '（' + escapeHtml(chkM.text) + '）</span>' +
              (s.lastCheckMessage ? '<span style="color:var(--warn)">' + escapeHtml(s.lastCheckMessage) + '</span>' : '') +
            '</div>' +
            (s.note ? '<div style="font-size:12px;color:var(--muted);margin-bottom:4px;overflow-wrap:anywhere">备注：' + escapeHtml(s.note) + '</div>' : '') +
            '<div class="source-pool-actions">' +
              (isSafeHttpUrl(s.url) ? '<a class="btn btn-xs btn-upstream" href="' + escapeHtml(s.url.trim()) + '" target="_blank" rel="noopener noreferrer">去拿货 ↗</a>' : '') +
              (s.stockStatus !== 'out_of_stock'
                ? '<button type="button" class="btn btn-xs btn-danger-outline" data-source-mark-out="' + escapeHtml(s.id) + '">设为缺货</button>'
                : '') +
              (s.stockStatus !== 'in_stock'
                ? '<button type="button" class="btn btn-xs btn-ok" data-source-mark-in="' + escapeHtml(s.id) + '">标为有货</button>'
                : '') +
              (s.stockStatus === 'in_stock' && !s.isPrimary
                ? '<button type="button" class="btn btn-xs" data-source-set-primary="' + escapeHtml(s.id) + '">设为主选</button>'
                : '') +
              '<button type="button" class="btn btn-xs" data-source-edit="' + escapeHtml(s.id) + '">编辑</button>' +
              '<button type="button" class="btn btn-xs btn-ghost" style="color:var(--danger)" data-source-delete="' + escapeHtml(s.id) + '" data-source-name="' + escapeHtml(s.name) + '">删除</button>' +
            '</div>' +
          '</div>';
      }
    }

    var eCfg = editing && editing.monitorConfig && typeof editing.monitorConfig === 'object' ? editing.monitorConfig : {};
    var eMode = editing ? (editing.monitorMode || 'manual_feed') : 'manual_feed';
    var eStock = editing ? (editing.stockStatus || 'in_stock') : 'in_stock';
    var eCostStr = editing ? String((Number(editing.costCents) || 0) / 100) : '';
    var eInStockVals = Array.isArray(eCfg.inStockValues) ? eCfg.inStockValues.join(', ') : '';
    var showMonitorBox = eMode === 'api_poll' || eMode === 'public_http';

    var formHtml =
      '<div class="drawer-section" id="source-upsert-section">' +
        '<h3 class="drawer-section-title">' +
          '<span>' + (editing ? ('编辑货源 · ' + escapeHtml(editing.name)) : '新增货源') + '</span>' +
          (editing ? '<button type="button" id="btn-source-cancel-edit" class="btn btn-xs">取消编辑</button>' : '<span class="badge badge-neutral">按优先级/进价排序</span>') +
        '</h3>' +
        '<form id="form-source-upsert" autocomplete="off">' +
          '<div class="form-grid-2">' +
            '<div class="form-row">' +
              '<label class="field-label" for="sf-name">货源名称（必填）</label>' +
              '<input id="sf-name" class="input" type="text" maxlength="64" required value="' + escapeHtml(editing ? editing.name : '') + '" placeholder="如：水塔 / 备用卡盟B">' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="sf-cost-yuan">拿货成本价（元）</label>' +
              '<input id="sf-cost-yuan" class="input num" type="number" step="0.01" min="0" value="' + escapeHtml(eCostStr) + '" placeholder="如：92" required>' +
            '</div>' +
          '</div>' +
          '<div id="sf-margin-preview" class="margin-preview-box" style="margin-top:0;margin-bottom:12px"></div>' +
          '<div class="form-row">' +
            '<label class="field-label" for="sf-url">采购链接（选填；启用自动巡检时必填或填下方检测 URL）</label>' +
            '<input id="sf-url" class="input mono" type="text" maxlength="500" value="' + escapeHtml(editing ? (editing.url || '') : '') + '" placeholder="https://supplier.example.org/sku/...">' +
          '</div>' +
          '<div class="form-grid-3">' +
            '<div class="form-row">' +
              '<label class="field-label" for="sf-priority">优先级（越小越靠前）</label>' +
              '<input id="sf-priority" class="input num" type="number" step="1" value="' + escapeHtml(editing ? editing.priority : 100) + '">' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="sf-stock-status">库存状态</label>' +
              '<select id="sf-stock-status" class="select">' +
                '<option value="in_stock"' + (eStock === 'in_stock' ? ' selected' : '') + '>有货 (in_stock)</option>' +
                '<option value="out_of_stock"' + (eStock === 'out_of_stock' ? ' selected' : '') + '>缺货 (out_of_stock)</option>' +
                '<option value="disabled"' + (eStock === 'disabled' ? ' selected' : '') + '>停用 (disabled)</option>' +
              '</select>' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="sf-monitor-mode">监控模式</label>' +
              '<select id="sf-monitor-mode" class="select">' +
                '<option value="manual_feed"' + (eMode === 'manual_feed' ? ' selected' : '') + '>人工喂价 (manual_feed)</option>' +
                '<option value="api_poll"' + (eMode === 'api_poll' ? ' selected' : '') + '>API 巡检 (api_poll)</option>' +
                '<option value="public_http"' + (eMode === 'public_http' ? ' selected' : '') + '>公开页巡检 (public_http)</option>' +
              '</select>' +
            '</div>' +
          '</div>' +

          '<div id="sf-monitor-config-box" class="monitor-config-box' + (showMonitorBox ? '' : ' hidden') + '">' +
            '<div class="alert alert-warn" style="margin-bottom:10px;font-size:12px">' +
              '<strong>合规巡检提醒：</strong>仅用于已获许可的公开接口/页面，遇人机验证（如 Turnstile / Captcha）将自动中止并暂停，绝不绕过。' +
            '</div>' +
            '<div class="form-grid-2">' +
              '<div class="form-row">' +
                '<label class="field-label" for="sf-check-url">检测 URL（留空默认用采购链接）</label>' +
                '<input id="sf-check-url" class="input mono" type="text" maxlength="500" value="' + escapeHtml(eCfg.checkUrl || '') + '" placeholder="https://supplier.example.org/api/stock">' +
              '</div>' +
              '<div class="form-row">' +
                '<label class="field-label" for="sf-check-method">请求方法</label>' +
                '<select id="sf-check-method" class="select">' +
                  '<option value="GET"' + ((eCfg.method || 'GET') === 'GET' ? ' selected' : '') + '>GET</option>' +
                  '<option value="POST"' + (eCfg.method === 'POST' ? ' selected' : '') + '>POST（只读查询）</option>' +
                '</select>' +
              '</div>' +
            '</div>' +
            '<div id="sf-api-fields" class="' + (eMode === 'api_poll' ? '' : 'hidden') + '">' +
              '<div class="form-grid-2">' +
                '<div class="form-row">' +
                  '<label class="field-label" for="sf-price-json-path">价格 JSON 路径（元）</label>' +
                  '<input id="sf-price-json-path" class="input mono" type="text" maxlength="160" value="' + escapeHtml(eCfg.priceJsonPath || '') + '" placeholder="如：$.data.price">' +
                '</div>' +
                '<div class="form-row">' +
                  '<label class="field-label" for="sf-instock-json-path">库存 JSON 路径</label>' +
                  '<input id="sf-instock-json-path" class="input mono" type="text" maxlength="160" value="' + escapeHtml(eCfg.inStockJsonPath || '') + '" placeholder="如：data.available">' +
                '</div>' +
              '</div>' +
              '<div class="form-row" style="margin-bottom:0">' +
                '<label class="field-label" for="sf-instock-values">有货判定值（逗号分隔，可选）</label>' +
                '<input id="sf-instock-values" class="input mono" type="text" maxlength="160" value="' + escapeHtml(eInStockVals) + '" placeholder="如：true, 1, available">' +
              '</div>' +
            '</div>' +
            '<div id="sf-http-fields" class="' + (eMode === 'public_http' ? '' : 'hidden') + '">' +
              '<div class="form-grid-2">' +
                '<div class="form-row" style="margin-bottom:0">' +
                  '<label class="field-label" for="sf-price-regex">价格提取正则（末尾为数字捕获组）</label>' +
                  '<input id="sf-price-regex" class="input mono" type="text" maxlength="160" value="' + escapeHtml(eCfg.priceRegex || '') + '" placeholder="如：¥\\\\s*([0-9.]+)">' +
                '</div>' +
                '<div class="form-row" style="margin-bottom:0">' +
                  '<label class="field-label" for="sf-oos-text">缺货关键词</label>' +
                  '<input id="sf-oos-text" class="input" type="text" maxlength="160" value="' + escapeHtml(eCfg.outOfStockText || '') + '" placeholder="如：售罄">' +
                '</div>' +
              '</div>' +
            '</div>' +
          '</div>' +

          '<div class="form-row">' +
            '<label class="field-label" for="sf-note">采购备注（最多 300 字）</label>' +
            '<input id="sf-note" class="input" type="text" maxlength="300" value="' + escapeHtml(editing ? (editing.note || '') : '') + '" placeholder="如：暗号 / 结算方式 / 供货时效">' +
          '</div>' +
          '<div class="form-row">' +
            '<label class="check-row">' +
              '<input id="sf-is-primary" type="checkbox"' + ((editing ? editing.isPrimary : list.length === 0) && eStock === 'in_stock' ? ' checked' : '') + (eStock !== 'in_stock' ? ' disabled' : '') + '>' +
              '<span>设为主选货源（仅「有货」状态可选）</span>' +
            '</label>' +
          '</div>' +
          '<button type="submit" id="btn-submit-source" class="btn btn-primary btn-block">' + (editing ? '保存货源修改' : '添加货源到池中') + '</button>' +
        '</form>' +
      '</div>';

    $('drawer-body').innerHTML =
      '<div id="drawer-action-error" class="alert alert-danger hidden" role="alert"></div>' +
      topSummaryHtml +
      relistBannerHtml +
      checkBannerHtml +
      '<div class="drawer-section">' +
        '<h3 class="drawer-section-title">货源清单（' + escapeHtml(list.length) + ' 家）<span class="section-sub">主选 → 优先级 → 进价</span></h3>' +
        '<div class="source-pool-list">' + listItemsHtml + '</div>' +
      '</div>' +
      formHtml;

    bindSourcesDrawerEvents(priceYuan, memberYuan);
  }

  function bindSourcesDrawerEvents(priceYuan, memberYuan) {
    var skuId = state.sourcesDrawerSku;
    var costInp = $('sf-cost-yuan');
    var previewBox = $('sf-margin-preview');
    var syncSrcMargin = function () {
      if (!previewBox) return;
      var raw = costInp ? String(costInp.value || '').trim() : '';
      var val = raw === '' ? 0 : Number(raw);
      if (!raw || !isFinite(val) || val <= 0) {
        previewBox.className = 'margin-preview-box';
        previewBox.textContent = '填写进价后实时预览该货源对应毛利率（会员毛利率低于 15% 将标黄预警）。';
        return;
      }
      var m = computeLocalMargin(priceYuan, memberYuan, val);
      var warn = m.memberMarginPct !== null ? m.memberMarginPct < 15 : (m.memberProfitCents !== null && m.memberProfitCents < 0);
      previewBox.className = 'margin-preview-box num ' + (warn ? 'is-warn' : 'is-ok');
      previewBox.textContent =
        '货源毛利预览：进价 ' + formatYuanFromCents(m.costCents) +
        ' · 会员毛利 ' + formatYuanFromCents(m.memberProfitCents) + (m.memberMarginPct !== null ? ' (' + formatMarginPct(m.memberMarginPct) + ')' : '') +
        ' · 常规毛利 ' + formatYuanFromCents(m.regularProfitCents) + (m.regularMarginPct !== null ? ' (' + formatMarginPct(m.regularMarginPct) + ')' : '') +
        (warn ? ' · ⚠ 低毛利预警' : '');
    };
    if (costInp) costInp.addEventListener('input', syncSrcMargin);
    syncSrcMargin();

    var modeSel = $('sf-monitor-mode');
    var cfgBox = $('sf-monitor-config-box');
    var apiFields = $('sf-api-fields');
    var httpFields = $('sf-http-fields');
    if (modeSel && cfgBox) {
      modeSel.addEventListener('change', function () {
        var m = modeSel.value;
        cfgBox.classList.toggle('hidden', m === 'manual_feed');
        if (apiFields) apiFields.classList.toggle('hidden', m !== 'api_poll');
        if (httpFields) httpFields.classList.toggle('hidden', m !== 'public_http');
      });
    }

    var stSel = $('sf-stock-status');
    var primChk = $('sf-is-primary');
    if (stSel && primChk) {
      stSel.addEventListener('change', function () {
        var canPrimary = stSel.value === 'in_stock';
        primChk.disabled = !canPrimary;
        if (!canPrimary) primChk.checked = false;
      });
    }

    var cancelBtn = $('btn-source-cancel-edit');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', function () {
        state.sourcesDrawerEditId = '';
        renderSourcesDrawer();
      });
    }

    var checkBtn = $('btn-drawer-check-sku-sources');
    if (checkBtn) {
      checkBtn.addEventListener('click', function () {
        checkBtn.disabled = true;
        checkBtn.textContent = '巡检中…';
        apiCall('/api/ai/sources/check', { skuId: skuId }, { method: 'POST' }).then(function (res) {
          checkBtn.disabled = false;
          checkBtn.textContent = '立即巡检本商品合规货源';
          if (!res.ok || !res.json || !res.json.ok) {
            showDrawerActionError(res.error || '合规巡检失败');
            return;
          }
          state.sourcesDrawerLastCheck = res.json;
          showToast('本商品合规货源巡检完成（共巡检 ' + (res.json.checked || 0) + ' 家）', 'ok');
          Promise.all([loadProducts(), loadSourcesForDrawer(skuId), loadAiBrief(true)]);
        });
      });
    }

    var relistBtn = $('btn-drawer-relist-sku');
    if (relistBtn) {
      relistBtn.addEventListener('click', function () {
        relistBtn.disabled = true;
        relistBtn.textContent = '正在上架…';
        apiCall('/api/admin/products/upsert', { skuId: skuId, active: true }, { method: 'POST' }).then(function (res) {
          relistBtn.disabled = false;
          relistBtn.textContent = '一键重新上架';
          if (!res.ok || !res.json || !res.json.ok) {
            showDrawerActionError(res.error || '重新上架失败');
            return;
          }
          state.sourcesDrawerReadyToRelist = false;
          showToast('商品已重新上架，公开商店已恢复展示', 'ok');
          Promise.all([loadProducts(), loadSummary(), loadAiBrief(true)]).then(function () {
            if (state.drawerMode === 'sources' && state.sourcesDrawerSku === skuId) renderSourcesDrawer();
          });
        });
      });
    }

    var form = $('form-source-upsert');
    if (form) {
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var name = ($('sf-name').value || '').trim();
        var url = ($('sf-url').value || '').trim();
        var costRaw = ($('sf-cost-yuan').value || '').trim();
        var costNum = costRaw === '' ? 0 : Number(costRaw);
        var priority = parseInt($('sf-priority').value, 10);
        var stockStatus = $('sf-stock-status').value;
        var monitorMode = $('sf-monitor-mode').value;
        var note = ($('sf-note').value || '').trim();
        var isPrimary = $('sf-is-primary').checked && stockStatus === 'in_stock';

        if (!name) {
          showDrawerActionError('请填写货源名称');
          return;
        }
        if (!isFinite(costNum) || costNum < 0) {
          showDrawerActionError('拿货成本价必须为大于等于 0 的数字');
          return;
        }
        if (url && !isSafeHttpUrl(url)) {
          showDrawerActionError('采购链接必须为合法的公网 http:// 或 https:// 地址');
          return;
        }

        var monitorConfig = {};
        if (monitorMode !== 'manual_feed') {
          var checkUrl = ($('sf-check-url').value || '').trim();
          var method = $('sf-check-method').value;
          if (!checkUrl && !url) {
            showDrawerActionError('启用自动巡检时请填写采购链接或检测 URL');
            return;
          }
          if (checkUrl) monitorConfig.checkUrl = checkUrl;
          if (method && method !== 'GET') monitorConfig.method = method;
          if (monitorMode === 'api_poll') {
            var pPath = ($('sf-price-json-path').value || '').trim();
            var sPath = ($('sf-instock-json-path').value || '').trim();
            var sValsRaw = ($('sf-instock-values').value || '').trim();
            if (pPath) monitorConfig.priceJsonPath = pPath;
            if (sPath) monitorConfig.inStockJsonPath = sPath;
            if (sValsRaw) {
              var parsedVals = parseInStockValuesText(sValsRaw);
              if (parsedVals.length > 0) monitorConfig.inStockValues = parsedVals;
            }
          } else if (monitorMode === 'public_http') {
            var pRegex = ($('sf-price-regex').value || '').trim();
            var oosText = ($('sf-oos-text').value || '').trim();
            if (pRegex) monitorConfig.priceRegex = pRegex;
            if (oosText) monitorConfig.outOfStockText = oosText;
          }
        }

        var payload = {
          skuId: skuId,
          name: name,
          url: url,
          costCents: Math.round(costNum * 100),
          priority: isFinite(priority) ? priority : 100,
          stockStatus: stockStatus,
          monitorMode: monitorMode,
          monitorConfig: monitorConfig,
          note: note,
          isPrimary: isPrimary
        };
        if (state.sourcesDrawerEditId) {
          payload.id = state.sourcesDrawerEditId;
        }

        var btn = $('btn-submit-source');
        btn.disabled = true;
        btn.textContent = '正在保存货源…';
        apiCall('/api/ai/sources/upsert', payload, { method: 'POST' }).then(function (res) {
          btn.disabled = false;
          btn.textContent = state.sourcesDrawerEditId ? '保存货源修改' : '添加货源到池中';
          if (!res.ok || !res.json || !res.json.ok) {
            showDrawerActionError(res.error || '保存货源失败');
            return;
          }
          state.sourcesDrawerEditId = '';
          state.sourcesDrawerList = Array.isArray(res.json.sources) ? res.json.sources : [];
          state.sourcesDrawerReadyToRelist = !!res.json.readyToRelist;
          handleSourceMutationFeedback(res, payload.id ? '货源已更新' : '货源已添加');
          Promise.all([loadProducts(), loadSummary(), loadAiBrief(true)]).then(function () {
            if (state.drawerMode === 'sources' && state.sourcesDrawerSku === skuId) renderSourcesDrawer();
          });
        });
      });
    }
  }

  function submitSourceQuickPatch(sourceId, patch, fallbackMsg) {
    var skuId = state.sourcesDrawerSku;
    if (!skuId || !sourceId) return;
    var payload = Object.assign({ skuId: skuId, id: sourceId }, patch);
    apiCall('/api/ai/sources/upsert', payload, { method: 'POST' }).then(function (res) {
      if (!res.ok || !res.json || !res.json.ok) {
        showDrawerActionError(res.error || '更新货源状态失败');
        return;
      }
      state.sourcesDrawerList = Array.isArray(res.json.sources) ? res.json.sources : [];
      state.sourcesDrawerReadyToRelist = !!res.json.readyToRelist;
      handleSourceMutationFeedback(res, fallbackMsg);
      Promise.all([loadProducts(), loadSummary(), loadAiBrief(true)]).then(function () {
        if (state.drawerMode === 'sources' && state.sourcesDrawerSku === skuId) renderSourcesDrawer();
      });
    });
  }

  /* ==================== Render: Coupons ==================== */
  function formatCouponDiscount(c) {
    if (c.discountType === 'percent') {
      var fold = ((100 - Number(c.discountValue)) / 10).toFixed(1).replace(/\\.0$/, '');
      return '立减 ' + c.discountValue + '%（' + fold + ' 折）';
    }
    return '立减 ¥' + formatMoney((Number(c.discountValue) || 0) / 100);
  }

  function renderCoupons() {
    var clr = $('coupon-search-clear');
    if (clr) clr.classList.toggle('hidden', !state.couponFilter.search);
    var q = state.couponFilter.search.toLowerCase();
    var list = state.coupons.filter(function (c) {
      if (!q) return true;
      return (String(c.code || '') + ' ' + String(c.title || '')).toLowerCase().indexOf(q) !== -1;
    });
    var activeCount = state.coupons.filter(function (c) { return c.active; }).length;
    $('coupons-count-text').textContent = '共 ' + state.coupons.length + ' 张优惠券（启用中 ' + activeCount + ' 张）';

    var desktopWrap = $('coupons-desktop-wrap');
    var mobileList = $('coupons-mobile-list');
    if (list.length === 0) {
      var empty = '<div class="empty-state"><div class="empty-title">暂无优惠券</div><div>点击「+ 新建优惠券」创建立减或百分比折扣活动</div></div>';
      desktopWrap.innerHTML = empty;
      mobileList.innerHTML = empty;
      return;
    }

    var rowsHtml = '';
    var cardsHtml = '';
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      var disc = formatCouponDiscount(c);
      var minText = Number(c.minAmount) > 0 ? ('满 ¥' + formatMoney(c.minAmount)) : '无门槛';
      var skuText = Array.isArray(c.applicableSkus) && c.applicableSkus.length > 0 ? c.applicableSkus.join(', ') : '全店商品适用';
      var usesText = (c.usedCount || 0) + ' / ' + (Number(c.maxUses) > 0 ? c.maxUses : '不限');
      var timeText = (c.startsAt || c.expiresAt)
        ? ((c.startsAt ? formatBeijingTime(c.startsAt).slice(0, 16) : '即日起') + ' 至 ' + (c.expiresAt ? formatBeijingTime(c.expiresAt).slice(0, 16) : '长期'))
        : '长期有效';
      var stBadge = !c.active
        ? '<span class="badge badge-neutral">已停用</span>'
        : (c.exhausted ? '<span class="badge badge-warn">已领完</span>' : '<span class="badge badge-ok">启用中</span>');

      rowsHtml +=
        '<tr>' +
          '<td>' +
            '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
              '<span class="code-chip" style="font-weight:700">' + escapeHtml(c.code) + '</span>' +
              '<button type="button" class="btn btn-xs btn-ghost" data-copy-text="' + escapeHtml(c.code) + '" data-copy-label="优惠码">复制</button>' +
            '</div>' +
            '<span class="cell-sub">' + escapeHtml(c.title) + '</span>' +
          '</td>' +
          '<td><strong>' + escapeHtml(disc) + '</strong><span class="cell-sub">' + escapeHtml(minText) + '</span></td>' +
          '<td><span style="font-size:12.5px">' + escapeHtml(skuText) + '</span></td>' +
          '<td class="num">' + escapeHtml(usesText) + '</td>' +
          '<td class="num" style="font-size:12px">' + escapeHtml(timeText) + '</td>' +
          '<td>' + stBadge + '</td>' +
          '<td>' +
            '<div class="action-row">' +
              '<button type="button" class="btn btn-xs" data-edit-coupon="' + escapeHtml(c.code) + '">编辑</button>' +
              '<button type="button" class="btn btn-xs" data-toggle-coupon="' + escapeHtml(c.code) + '">' + (c.active ? '停用' : '启用') + '</button>' +
            '</div>' +
          '</td>' +
        '</tr>';

      cardsHtml +=
        '<article class="order-card static-card">' +
          '<div class="order-card-head">' +
            '<div class="order-card-badges">' +
              '<span class="code-chip" style="font-weight:700">' + escapeHtml(c.code) + '</span>' +
              stBadge +
            '</div>' +
            '<strong style="color:var(--accent)">' + escapeHtml(disc) + '</strong>' +
          '</div>' +
          '<div class="order-sku">' + escapeHtml(c.title) + '</div>' +
          '<div class="order-meta-line">' +
            '<span>门槛：' + escapeHtml(minText) + '</span>' +
            '<span class="num">已用：' + escapeHtml(usesText) + '</span>' +
          '</div>' +
          '<div class="order-meta-line">' +
            '<span>适用：' + escapeHtml(skuText) + '</span>' +
          '</div>' +
          '<div class="order-card-foot">' +
            '<span class="num">' + escapeHtml(timeText) + '</span>' +
            '<div class="action-row">' +
              '<button type="button" class="btn btn-xs" data-toggle-coupon="' + escapeHtml(c.code) + '">' + (c.active ? '停用' : '启用') + '</button>' +
              '<button type="button" class="btn btn-xs btn-primary" data-edit-coupon="' + escapeHtml(c.code) + '">编辑</button>' +
            '</div>' +
          '</div>' +
        '</article>';
    }

    desktopWrap.innerHTML =
      '<table class="data-table">' +
        '<thead><tr><th>优惠码 / 标题</th><th>折扣与门槛</th><th>适用范围</th><th>已用 / 上限</th><th>有效期</th><th>状态</th><th>操作</th></tr></thead>' +
        '<tbody>' + rowsHtml + '</tbody>' +
      '</table>';
    mobileList.innerHTML = cardsHtml;
  }

  function openCouponDrawer(code) {
    var existing = code ? state.coupons.find(function (x) { return x.code === code; }) : null;
    state.drawerMode = 'coupon';
    state.drawerOrderId = '';
    state.editingCouponCode = existing ? existing.code : '';

    $('drawer-backdrop').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    $('drawer-order-heading').textContent = existing ? ('编辑优惠券 · ' + existing.code) : '新建优惠券';
    $('drawer-badges').innerHTML = existing
      ? (existing.active ? '<span class="badge badge-ok">启用中</span>' : '<span class="badge badge-neutral">已停用</span>')
      : '<span class="badge badge-accent">新优惠券</span>';

    var c = existing || {
      code: '',
      title: '',
      discountType: 'fixed_cents',
      discountValue: 1000,
      minAmount: 0,
      applicableSkus: null,
      maxUses: 0,
      startsAt: null,
      expiresAt: null,
      active: true
    };
    var isPercent = c.discountType === 'percent';
    var displayDiscountInput = isPercent ? String(c.discountValue) : String((Number(c.discountValue) || 0) / 100);
    var selectedSkuMap = {};
    if (Array.isArray(c.applicableSkus)) {
      for (var i = 0; i < c.applicableSkus.length; i++) selectedSkuMap[c.applicableSkus[i]] = true;
    }

    var skuCheckHtml = '';
    for (var j = 0; j < state.products.length; j++) {
      var prod = state.products[j];
      skuCheckHtml +=
        '<label class="sku-check-item">' +
          '<input type="checkbox" class="cf-sku-check" value="' + escapeHtml(prod.skuId) + '"' + (selectedSkuMap[prod.skuId] ? ' checked' : '') + '>' +
          '<span title="' + escapeHtml(prod.name) + '">' + escapeHtml(prod.name) + ' (' + escapeHtml(prod.skuId) + ')</span>' +
        '</label>';
    }

    $('drawer-body').innerHTML =
      '<div id="drawer-action-error" class="alert alert-danger hidden" role="alert"></div>' +
      '<form id="form-coupon-upsert">' +
        '<div class="drawer-section">' +
          '<h3 class="drawer-section-title">优惠券规则</h3>' +
          '<div class="form-grid-2">' +
            '<div class="form-row">' +
              '<label class="field-label" for="cf-code">优惠码（必填）</label>' +
              '<input id="cf-code" class="input mono" type="text" value="' + escapeHtml(c.code) + '"' + (existing ? ' readonly' : ' required') + ' placeholder="如：SAVE10">' +
              '<div class="form-hint">3–32 位大写字母、数字、_ 或 -</div>' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="cf-title">优惠券标题（必填）</label>' +
              '<input id="cf-title" class="input" type="text" maxlength="120" value="' + escapeHtml(c.title) + '" required placeholder="如：满 100 减 10">' +
            '</div>' +
          '</div>' +
          '<div class="form-grid-2">' +
            '<div class="form-row">' +
              '<label class="field-label" for="cf-type">折扣类型</label>' +
              '<select id="cf-type" class="select">' +
                '<option value="fixed_cents"' + (!isPercent ? ' selected' : '') + '>固定金额立减（元）</option>' +
                '<option value="percent"' + (isPercent ? ' selected' : '') + '>百分比折扣（减免百分比）</option>' +
              '</select>' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" id="cf-value-label" for="cf-value">' + (isPercent ? '减免百分比（1–95，填 10 = 立减 10% 即 9 折）' : '立减金额（元）') + '</label>' +
              '<input id="cf-value" class="input num" type="number" step="' + (isPercent ? '1' : '0.01') + '" min="0.01" value="' + escapeHtml(displayDiscountInput) + '" required>' +
            '</div>' +
          '</div>' +
          '<div class="form-grid-2">' +
            '<div class="form-row">' +
              '<label class="field-label" for="cf-min">最低使用门槛（元，0=无门槛）</label>' +
              '<input id="cf-min" class="input num" type="number" step="0.01" min="0" value="' + escapeHtml(c.minAmount || 0) + '">' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="cf-max-uses">最大可用次数（0=不限次）</label>' +
              '<input id="cf-max-uses" class="input num" type="number" min="0" value="' + escapeHtml(c.maxUses || 0) + '">' +
            '</div>' +
          '</div>' +
          '<div class="form-grid-2">' +
            '<div class="form-row">' +
              '<label class="field-label" for="cf-starts">生效时间（可选）</label>' +
              '<input id="cf-starts" class="input" type="datetime-local" value="' + escapeHtml(isoToLocalDatetime(c.startsAt)) + '">' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="cf-expires">过期时间（可选）</label>' +
              '<input id="cf-expires" class="input" type="datetime-local" value="' + escapeHtml(isoToLocalDatetime(c.expiresAt)) + '">' +
            '</div>' +
          '</div>' +
          '<div class="form-row">' +
            '<label class="field-label">适用商品（不勾选表示全店商品适用）</label>' +
            '<div class="sku-check-grid">' + (skuCheckHtml || '<span class="section-sub">暂无商品</span>') + '</div>' +
          '</div>' +
          '<div class="form-row" style="margin-bottom:0">' +
            '<label class="check-row">' +
              '<input id="cf-active" type="checkbox"' + (c.active ? ' checked' : '') + '>' +
              '<span>启用该优惠券</span>' +
            '</label>' +
          '</div>' +
        '</div>' +
        '<div style="margin-top:14px">' +
          '<button type="submit" id="btn-submit-coupon" class="btn btn-primary btn-block">' + (existing ? '保存优惠券修改' : '确认创建优惠券') + '</button>' +
        '</div>' +
      '</form>';

    var typeSel = $('cf-type');
    var valLabel = $('cf-value-label');
    var valInp = $('cf-value');
    if (typeSel && valLabel && valInp) {
      typeSel.addEventListener('change', function () {
        var pct = typeSel.value === 'percent';
        valLabel.textContent = pct ? '减免百分比（1–95，填 10 = 立减 10% 即 9 折）' : '立减金额（元）';
        valInp.step = pct ? '1' : '0.01';
      });
    }

    var form = $('form-coupon-upsert');
    if (form) {
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var codeVal = ($('cf-code').value || '').trim().toUpperCase();
        var titleVal = ($('cf-title').value || '').trim();
        var dtype = $('cf-type').value;
        var rawVal = Number($('cf-value').value);
        if (!codeVal || !titleVal || !isFinite(rawVal) || rawVal <= 0) {
          showDrawerActionError('请完整填写优惠码、标题与合法的折扣值');
          return;
        }
        var discountValue = dtype === 'percent' ? Math.round(rawVal) : Math.round(rawVal * 100);
        var minAmt = Number($('cf-min').value || 0);
        var maxUses = Math.max(0, parseInt($('cf-max-uses').value, 10) || 0);
        var skuChecks = document.querySelectorAll('.cf-sku-check:checked');
        var skus = [];
        for (var k = 0; k < skuChecks.length; k++) skus.push(skuChecks[k].value);
        var startsIso = localDatetimeToIso($('cf-starts').value);
        var expiresIso = localDatetimeToIso($('cf-expires').value);

        var payload = {
          code: codeVal,
          title: titleVal,
          discountType: dtype,
          discountValue: discountValue,
          minAmount: isFinite(minAmt) && minAmt >= 0 ? minAmt : 0,
          applicableSkus: skus.length > 0 ? skus : null,
          maxUses: maxUses,
          startsAt: startsIso || null,
          expiresAt: expiresIso || null,
          active: $('cf-active').checked
        };

        var btn = $('btn-submit-coupon');
        btn.disabled = true;
        btn.textContent = '正在保存…';
        apiCall('/api/admin/coupons/upsert', payload).then(function (res) {
          btn.disabled = false;
          btn.textContent = existing ? '保存优惠券修改' : '确认创建优惠券';
          if (!res.ok || !res.json || !res.json.ok) {
            showDrawerActionError(res.error || '保存优惠券失败');
            return;
          }
          showToast(existing ? '优惠券已更新' : '优惠券已创建', 'ok');
          closeDrawer();
          loadCoupons();
        });
      });
    }
  }

  /* ==================== Render: Promo & Terms Settings ==================== */
  function syncBannerSkuOptions() {
    var sel = $('set-banner-cta-sku');
    if (!sel) return;
    var current = (state.settings && state.settings.promoBanner && state.settings.promoBanner.ctaSku) || sel.value || '';
    var html = '<option value="">不指定商品</option>';
    for (var i = 0; i < state.products.length; i++) {
      var p = state.products[i];
      html += '<option value="' + escapeHtml(p.skuId) + '">' + escapeHtml(p.name + ' (' + p.skuId + ')') + '</option>';
    }
    sel.innerHTML = html;
    sel.value = current;
  }

  function updateTermsCharCounter() {
    var ta = $('set-terms-content');
    var counter = $('terms-char-counter');
    if (!ta || !counter) return;
    var len = ta.value.length;
    counter.textContent = len + ' / 12000 字';
    counter.className = 'char-counter' + (len > 11000 ? ' is-warn' : '');
  }

  function renderSettingsForm() {
    var st = state.settings;
    if (!st) return;
    var banner = st.promoBanner || {};
    $('set-banner-enabled').checked = !!banner.enabled;
    $('set-banner-text').value = banner.text || '';
    $('set-banner-ends').value = isoToLocalDatetime(banner.endsAt);
    $('set-banner-cta-text').value = banner.ctaText || '';
    syncBannerSkuOptions();
    $('set-banner-cta-sku').value = banner.ctaSku || '';
    $('set-show-sold').checked = !!st.showSoldCount;
    $('set-show-low-stock').checked = !!st.showLowStockBadge;
    $('set-contact-wechat').value = st.contactWechat || '';
    $('set-after-sale').value = st.afterSaleNotice || '';
    $('set-member-monthly-limit').value = String(st.memberMonthlyOrderLimit !== undefined ? st.memberMonthlyOrderLimit : 3);
    $('set-member-annual-limit').value = String(st.memberAnnualOrderLimit !== undefined ? st.memberAnnualOrderLimit : 18);
    $('set-terms-title').value = st.termsTitle || '';
    $('set-terms-content').value = st.termsContent || '';
    updateTermsCharCounter();
  }

  /* ==================== Render: Tutorials Management ==================== */
  function buildTutorialOptionsHtml(selectedSlug) {
    var current = String(selectedSlug || '').trim();
    var html = '<option value="">不关联教程</option>';
    var found = false;
    var list = Array.isArray(state.tutorials) ? state.tutorials : [];
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (!t || !t.slug) continue;
      if (t.slug === current) found = true;
      var suffix = t.active ? '' : '（已停用）';
      html += '<option value="' + escapeHtml(t.slug) + '"' + (t.slug === current ? ' selected' : '') + '>' +
        escapeHtml(t.title + ' (' + t.slug + ')' + suffix) +
      '</option>';
    }
    if (current && !found) {
      html += '<option value="' + escapeHtml(current) + '" selected>' +
        escapeHtml(current + '（当前已绑定）') +
      '</option>';
    }
    return html;
  }

  function syncProductTutorialOptions() {
    var sel = $('pf-tutorial-slug');
    if (!sel) return;
    var attrVal = sel.getAttribute('data-current-slug');
    var current = attrVal !== null ? attrVal : sel.value;
    sel.innerHTML = buildTutorialOptionsHtml(current);
    sel.value = current;
    var hint = $('pf-tutorial-hint');
    if (hint) {
      hint.textContent = state.tutorialsLoaded
        ? '来自「促销与说明 → 使用教程管理」，可随时留空解绑'
        : (state.tutorialsError || '教程列表尚未就绪或暂未配置，仍可保留当前绑定值');
    }
  }

  function renderTutorialThumbHtml(t) {
    var url = String(t.coverUrl || '').trim();
    if (isSafeSameOriginMedia(url)) {
      return '<div class="tutorial-cover-thumb"><img src="' + escapeHtml(url) + '" alt="' + escapeHtml(t.title || t.slug) + '"></div>';
    }
    if (/^https?:\\/\\//i.test(url) && isSafeHttpUrl(url)) {
      return '<div class="tutorial-cover-thumb" title="外链封面">封面</div>';
    }
    return '<div class="tutorial-cover-thumb">教程</div>';
  }

  function renderTutorials() {
    var countEl = $('tutorials-count-text');
    var hintEl = $('tutorials-status-hint');
    var clr = $('tutorial-search-clear');
    var desktopWrap = $('tutorials-desktop-wrap');
    var mobileList = $('tutorials-mobile-list');
    if (!desktopWrap || !mobileList) return;

    if (clr) clr.classList.toggle('hidden', !state.tutorialFilter.search);
    var list = Array.isArray(state.tutorials) ? state.tutorials : [];
    var q = state.tutorialFilter.search.toLowerCase();
    var filtered = list.filter(function (t) {
      if (!q) return true;
      var hay = [t.title, t.slug, t.summary, (t.relatedSkus || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) !== -1;
    });

    var activeCount = list.filter(function (t) { return t.active; }).length;
    if (countEl) {
      countEl.textContent = state.tutorialsLoaded
        ? ('共 ' + list.length + ' 篇教程（启用中 ' + activeCount + ' 篇）')
        : (state.tutorialsError || '等待加载…');
    }
    if (hintEl) {
      hintEl.textContent = state.tutorialsLoaded ? '保存或切换状态后自动同步至商品表单下拉' : '';
    }

    if (!state.tutorialsLoaded && state.tutorialsError) {
      var errHtml = '<div class="empty-state"><div class="empty-title">' + escapeHtml(state.tutorialsError) + '</div><div>待后端启用 <span class="mono">/api/admin/tutorials/*</span> 后可在此维护教程文章</div></div>';
      desktopWrap.innerHTML = errHtml;
      mobileList.innerHTML = errHtml;
      return;
    }

    if (filtered.length === 0) {
      var emptyHtml = list.length === 0
        ? '<div class="empty-state"><div class="empty-title">暂无使用教程</div><div>点击「+ 新建教程」创建图文/步骤指南并关联至商品</div></div>'
        : '<div class="empty-state"><div class="empty-title">未找到匹配的教程</div><div>可清空搜索关键词查看全部教程</div></div>';
      desktopWrap.innerHTML = emptyHtml;
      mobileList.innerHTML = emptyHtml;
      return;
    }

    var rowsHtml = '';
    var cardsHtml = '';

    for (var i = 0; i < filtered.length; i++) {
      var t = filtered[i];
      var stBadge = t.active
        ? '<span class="badge badge-ok">启用中</span>'
        : '<span class="badge badge-neutral">已停用</span>';
      var skus = Array.isArray(t.relatedSkus) ? t.relatedSkus : [];
      var skuChipsHtml = skus.length > 0
        ? '<div class="tutorial-sku-chips">' + skus.map(function (s) {
            return '<span class="tutorial-sku-chip">' + escapeHtml(s) + '</span>';
          }).join('') + '</div>'
        : '<span style="color:var(--subtle);font-size:12px">未绑定 SKU</span>';
      var thumbHtml = renderTutorialThumbHtml(t);

      rowsHtml +=
        '<tr data-tutorial-row="' + escapeHtml(t.slug) + '">' +
          '<td>' +
            '<div class="tutorial-title-cell">' +
              thumbHtml +
              '<div style="min-width:0;flex:1">' +
                '<div style="font-weight:700;overflow-wrap:anywhere">' + escapeHtml(t.title) + '</div>' +
                '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:3px">' +
                  '<span class="code-chip">' + escapeHtml(t.slug) + '</span>' +
                  '<button type="button" class="btn btn-xs btn-ghost" data-copy-text="' + escapeHtml(t.slug) + '" data-copy-label="教程 slug">复制</button>' +
                '</div>' +
                (t.summary ? '<div class="cell-sub">' + escapeHtml(t.summary.length > 80 ? t.summary.slice(0, 80) + '…' : t.summary) + '</div>' : '') +
              '</div>' +
            '</div>' +
          '</td>' +
          '<td>' + skuChipsHtml + '</td>' +
          '<td class="num">' + escapeHtml(t.sortOrder) + '</td>' +
          '<td>' + stBadge + '</td>' +
          '<td>' +
            '<div class="action-row">' +
              '<button type="button" class="btn btn-xs" data-toggle-tutorial="' + escapeHtml(t.slug) + '">' + (t.active ? '停用' : '启用') + '</button>' +
              '<button type="button" class="btn btn-xs btn-primary" data-edit-tutorial="' + escapeHtml(t.slug) + '">编辑</button>' +
              '<button type="button" class="btn btn-xs btn-danger-outline" data-delete-tutorial="' + escapeHtml(t.slug) + '">删除</button>' +
            '</div>' +
          '</td>' +
        '</tr>';

      cardsHtml +=
        '<article class="order-card static-card" data-tutorial-card="' + escapeHtml(t.slug) + '">' +
          '<div class="order-card-head">' +
            '<div class="tutorial-title-cell" style="flex:1">' +
              thumbHtml +
              '<div style="min-width:0;flex:1">' +
                '<div class="order-sku" style="margin-bottom:3px">' + escapeHtml(t.title) + '</div>' +
                '<div class="order-card-badges">' +
                  '<span class="code-chip">' + escapeHtml(t.slug) + '</span>' +
                  stBadge +
                  '<span class="badge badge-neutral num">排序 ' + escapeHtml(t.sortOrder) + '</span>' +
                '</div>' +
              '</div>' +
            '</div>' +
          '</div>' +
          (t.summary ? '<div class="order-meta-line">' + escapeHtml(t.summary) + '</div>' : '') +
          '<div class="order-meta-line" style="margin-top:6px">' + skuChipsHtml + '</div>' +
          '<div class="order-card-foot">' +
            '<span class="num">' + escapeHtml(t.updatedAt ? formatBeijingTime(t.updatedAt).slice(0, 16) : '') + '</span>' +
            '<div class="action-row">' +
              '<button type="button" class="btn btn-xs" data-toggle-tutorial="' + escapeHtml(t.slug) + '">' + (t.active ? '停用' : '启用') + '</button>' +
              '<button type="button" class="btn btn-xs btn-danger-outline" data-delete-tutorial="' + escapeHtml(t.slug) + '">删除</button>' +
              '<button type="button" class="btn btn-xs btn-primary" data-edit-tutorial="' + escapeHtml(t.slug) + '">编辑</button>' +
            '</div>' +
          '</div>' +
        '</article>';
    }

    desktopWrap.innerHTML =
      '<table class="data-table">' +
        '<thead><tr><th>教程标题 / Slug</th><th>关联商品 SKU</th><th>排序</th><th>状态</th><th>操作</th></tr></thead>' +
        '<tbody>' + rowsHtml + '</tbody>' +
      '</table>';
    mobileList.innerHTML = cardsHtml;
  }

  function renderTutorialCoverPreview(url) {
    var box = $('tf-cover-preview');
    if (!box) return;
    var clean = String(url || '').trim();
    box.innerHTML = '';
    if (!clean) {
      box.textContent = '暂无封面图（选填）';
      return;
    }
    if (isSafeSameOriginMedia(clean)) {
      var img = document.createElement('img');
      img.src = clean;
      img.alt = '教程封面预览';
      box.appendChild(img);
    } else if (/^https?:\\/\\//i.test(clean) && isSafeHttpUrl(clean)) {
      box.textContent = '外链封面图（前台加载展示）';
    } else {
      box.textContent = '地址格式待核对（仅支持 /api/store/media/... 或 http/https）';
    }
  }

  function openTutorialDrawer(slug) {
    var existing = slug ? state.tutorials.find(function (x) { return x.slug === slug; }) : null;
    state.drawerMode = 'tutorial';
    state.drawerOrderId = '';
    state.editingProductSku = '';
    state.editingSpuId = '';
    state.addingSkuSpuId = '';
    state.editingCouponCode = '';
    state.editingTutorialSlug = existing ? existing.slug : '';

    $('drawer-backdrop').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    $('drawer-order-heading').textContent = existing ? ('编辑教程 · ' + existing.slug) : '新建使用教程';
    $('drawer-badges').innerHTML = existing
      ? (existing.active ? '<span class="badge badge-ok">启用中</span>' : '<span class="badge badge-neutral">已停用</span>')
      : '<span class="badge badge-accent">新教程</span>';

    var t = existing || {
      slug: '',
      title: '',
      summary: '',
      coverUrl: '',
      contentMd: '',
      relatedSkus: [],
      sortOrder: 100,
      active: true
    };
    var selectedMap = {};
    var relList = Array.isArray(t.relatedSkus) ? t.relatedSkus : [];
    for (var i = 0; i < relList.length; i++) selectedMap[relList[i]] = true;

    var skuCheckHtml = '';
    for (var j = 0; j < state.products.length; j++) {
      var prod = state.products[j];
      skuCheckHtml +=
        '<label class="sku-check-item">' +
          '<input type="checkbox" class="tf-sku-check" value="' + escapeHtml(prod.skuId) + '"' + (selectedMap[prod.skuId] ? ' checked' : '') + '>' +
          '<span title="' + escapeHtml(prod.name) + '">' + escapeHtml(prod.name) + ' (' + escapeHtml(prod.skuId) + ')</span>' +
        '</label>';
    }
    var knownSkuMap = {};
    for (var pIdx = 0; pIdx < state.products.length; pIdx++) knownSkuMap[state.products[pIdx].skuId] = true;
    for (var rIdx = 0; rIdx < relList.length; rIdx++) {
      if (!knownSkuMap[relList[rIdx]]) {
        skuCheckHtml +=
          '<label class="sku-check-item">' +
            '<input type="checkbox" class="tf-sku-check" value="' + escapeHtml(relList[rIdx]) + '" checked>' +
            '<span>' + escapeHtml(relList[rIdx]) + '（历史/自定义）</span>' +
          '</label>';
      }
    }

    var bodyHtml =
      '<div id="drawer-action-error" class="alert alert-danger hidden" role="alert"></div>' +
      '<form id="form-tutorial-upsert">' +
        '<div class="drawer-section">' +
          '<h3 class="drawer-section-title">基础信息与正文</h3>' +
          '<div class="form-grid-2">' +
            '<div class="form-row">' +
              '<label class="field-label" for="tf-title">教程标题（必填）</label>' +
              '<input id="tf-title" class="input" type="text" maxlength="120" value="' + escapeHtml(t.title) + '" required placeholder="如：ChatGPT Plus 代充激活指南">' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="tf-slug">Slug 路径标识（必填）</label>' +
              '<input id="tf-slug" class="input mono" type="text" maxlength="64" value="' + escapeHtml(t.slug) + '"' + (existing ? ' readonly' : ' required') + ' placeholder="如：chatgpt-plus-guide">' +
              '<div class="form-hint">小写字母、数字或连字符，2–64 位（如 guide-01）</div>' +
            '</div>' +
          '</div>' +
          '<div class="form-row">' +
            '<label class="field-label" for="tf-summary">摘要简介（最多 300 字）</label>' +
            '<input id="tf-summary" class="input" type="text" maxlength="300" value="' + escapeHtml(t.summary) + '" placeholder="展示在教程列表卡片的简短说明">' +
          '</div>' +
          '<div class="form-row">' +
            '<label class="field-label" for="tf-cover-url">封面图地址（选填）</label>' +
            '<div id="tf-cover-preview" class="tutorial-cover-preview">暂无封面图（选填）</div>' +
            '<input id="tf-cover-url" class="input mono" type="text" maxlength="500" value="' + escapeHtml(t.coverUrl) + '" placeholder="/api/store/media/... 或 https://...">' +
            '<div class="form-hint">仅支持同源 /api/store/media/... 或 http/https 图片链接</div>' +
          '</div>' +
          '<div class="form-row">' +
            '<label class="field-label" for="tf-content-md">Markdown 正文</label>' +
            '<textarea id="tf-content-md" class="textarea" rows="10" maxlength="50000" placeholder="## 准备步骤&#10;1. 打开订单详情查看凭证&#10;2. ...">' + escapeHtml(t.contentMd) + '</textarea>' +
            '<div class="form-hint">支持标题、列表、加粗、行内代码与链接；前台安全渲染，禁用原始 HTML 脚本。</div>' +
          '</div>' +
          '<div class="form-row">' +
            '<label class="field-label">关联商品 SKU（可多选）</label>' +
            '<div class="sku-check-grid">' + (skuCheckHtml || '<span class="section-sub">暂无商品，可先保存教程稍后绑定</span>') + '</div>' +
          '</div>' +
          '<div class="form-grid-2">' +
            '<div class="form-row" style="margin-bottom:0">' +
              '<label class="field-label" for="tf-sort">排序值（越小越靠前）</label>' +
              '<input id="tf-sort" class="input num" type="number" min="0" max="99999" value="' + escapeHtml(t.sortOrder) + '">' +
            '</div>' +
            '<div class="form-row" style="margin-bottom:0;display:flex;align-items:flex-end">' +
              '<label class="check-row" style="width:100%">' +
                '<input id="tf-active" type="checkbox"' + (t.active ? ' checked' : '') + '>' +
                '<span>启用并在前台公开展示</span>' +
              '</label>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div style="margin-top:14px">' +
          '<button type="submit" id="btn-submit-tutorial" class="btn btn-primary btn-block">' + (existing ? '保存教程修改' : '确认创建教程') + '</button>' +
        '</div>' +
      '</form>';

    if (existing) {
      bodyHtml +=
        '<details class="danger-box" style="margin-top:14px" id="box-delete-tutorial">' +
          '<summary class="danger-summary"><span>删除教程（不可撤销）</span><span style="font-size:12px">展开确认 ▾</span></summary>' +
          '<div class="danger-inner">' +
            '<div class="alert alert-danger" style="margin-bottom:10px">删除后前台将无法访问 <span class="mono">' + escapeHtml(existing.slug) + '</span>，如有关联商品请同步更新。</div>' +
            '<button type="button" id="btn-confirm-delete-tutorial" class="btn btn-danger btn-block" data-slug="' + escapeHtml(existing.slug) + '">确认删除教程 ' + escapeHtml(existing.slug) + '</button>' +
          '</div>' +
        '</details>';
    }

    $('drawer-body').innerHTML = bodyHtml;
    renderTutorialCoverPreview(t.coverUrl);

    var coverInp = $('tf-cover-url');
    if (coverInp) {
      coverInp.addEventListener('input', function () {
        renderTutorialCoverPreview(coverInp.value);
      });
    }

    var form = $('form-tutorial-upsert');
    if (form) {
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var titleVal = ($('tf-title').value || '').trim();
        var slugVal = ($('tf-slug').value || '').trim().toLowerCase();
        var summaryVal = ($('tf-summary').value || '').trim();
        var coverVal = ($('tf-cover-url').value || '').trim();
        var contentMdVal = $('tf-content-md').value || '';
        var sortRaw = parseInt($('tf-sort').value, 10);
        var sortVal = isFinite(sortRaw) ? Math.max(0, Math.min(99999, sortRaw)) : 100;
        var activeVal = $('tf-active').checked;

        if (!titleVal) {
          showDrawerActionError('请填写教程标题');
          return;
        }
        if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(slugVal)) {
          showDrawerActionError('Slug 须为 2–64 位小写字母、数字或连字符，且以字母或数字开头');
          return;
        }
        if (coverVal && !isSafeTutorialCoverUrl(coverVal)) {
          showDrawerActionError('封面图仅支持同源 /api/store/media/... 或合法的 http/https 地址');
          return;
        }

        var skuChecks = document.querySelectorAll('.tf-sku-check:checked');
        var relatedSkus = [];
        for (var k = 0; k < skuChecks.length; k++) relatedSkus.push(skuChecks[k].value);

        var payload = {
          slug: slugVal,
          title: titleVal,
          summary: summaryVal,
          coverUrl: coverVal || null,
          contentMd: contentMdVal,
          relatedSkus: relatedSkus,
          sortOrder: sortVal,
          active: activeVal
        };

        var btn = $('btn-submit-tutorial');
        btn.disabled = true;
        btn.textContent = '正在保存教程…';
        apiCall('/api/admin/tutorials/upsert', payload).then(function (res) {
          btn.disabled = false;
          btn.textContent = existing ? '保存教程修改' : '确认创建教程';
          if (!res.ok || !res.json || res.json.ok === false) {
            showDrawerActionError(res.error || '保存教程失败');
            return;
          }
          showToast(existing ? '教程已更新' : '教程已创建', 'ok');
          closeDrawer();
          loadTutorials(true);
        });
      });
    }

    var delBtn = $('btn-confirm-delete-tutorial');
    if (delBtn) {
      delBtn.addEventListener('click', function () {
        var delSlug = delBtn.getAttribute('data-slug');
        delBtn.disabled = true;
        delBtn.textContent = '正在删除…';
        apiCall('/api/admin/tutorials/delete', { slug: delSlug }).then(function (res) {
          delBtn.disabled = false;
          delBtn.textContent = '确认删除教程 ' + delSlug;
          if (!res.ok || !res.json || res.json.ok === false) {
            showDrawerActionError(res.error || '删除教程失败');
            return;
          }
          showToast('教程已删除', 'ok');
          closeDrawer();
          loadTutorials(true);
        });
      });
    }
  }

  function openTutorialDeleteModal(slug) {
    if (!TUTORIALS_UI_ENABLED) return;
    var t = state.tutorials.find(function (x) { return x.slug === slug; });
    if (!t) return;
    state.tutorialDeleteModal = { open: true, slug: t.slug, title: t.title };
    $('td-modal-target').innerHTML =
      '<div>教程标题：<strong>' + escapeHtml(t.title) + '</strong></div>' +
      '<div style="margin-top:3px">Slug：<span class="code-chip">' + escapeHtml(t.slug) + '</span></div>';
    $('td-modal-error').classList.add('hidden');
    $('td-modal-error').textContent = '';
    var btn = $('td-confirm-btn');
    btn.disabled = false;
    btn.textContent = '确认删除';
    $('tutorial-delete-modal').classList.remove('hidden');
  }

  function closeTutorialDeleteModal() {
    state.tutorialDeleteModal = { open: false, slug: '', title: '' };
    var el = $('tutorial-delete-modal');
    if (el) el.classList.add('hidden');
  }

  /* ==================== Render: Feishu Notify Config & Logs ==================== */
  function showFeishuFeedback(message, type) {
    var box = $('feishu-feedback');
    if (!box) return;
    if (!message) {
      box.classList.add('hidden');
      box.textContent = '';
      return;
    }
    var cls = type === 'ok' ? 'alert-ok' : (type === 'warn' ? 'alert-warn' : 'alert-danger');
    box.className = 'alert ' + cls;
    box.textContent = message;
  }

  function renderFeishuSection() {
    var cfg = state.feishuConfig;
    if (!cfg) return;
    var badgesEl = $('feishu-status-badges');
    if (badgesEl) {
      var statusBadge = '';
      if (!cfg.webhookConfigured) {
        statusBadge = '<span class="badge badge-neutral">未配置</span>';
      } else if (!cfg.enabled) {
        statusBadge = '<span class="badge badge-warn">未启用</span>';
      } else if (cfg.source === 'settings') {
        statusBadge = '<span class="badge badge-ok"><span class="badge-dot"></span>已启用 · 后台配置</span>';
      } else if (cfg.source === 'env') {
        statusBadge = '<span class="badge badge-info"><span class="badge-dot"></span>已启用 · 环境变量</span>';
      } else {
        statusBadge = '<span class="badge badge-neutral">未配置</span>';
      }
      var signBadge = cfg.hasSigningSecret
        ? '<span class="badge badge-ok">已开启加签</span>'
        : '<span class="badge badge-neutral">未加签</span>';
      badgesEl.innerHTML = statusBadge + signBadge;
    }

    var maskedEl = $('feishu-webhook-masked');
    if (maskedEl) {
      maskedEl.textContent = (cfg.webhookConfigured && cfg.webhookMasked)
        ? cfg.webhookMasked
        : '尚未配置 Webhook 地址';
    }

    var sourceNoteEl = $('feishu-source-note');
    if (sourceNoteEl) {
      if (cfg.source === 'env') {
        sourceNoteEl.textContent = '当前回退使用 Worker 环境变量；保存后台地址后将优先使用后台配置';
        sourceNoteEl.classList.remove('hidden');
      } else {
        sourceNoteEl.textContent = '';
        sourceNoteEl.classList.add('hidden');
      }
    }

    if ($('fn-enabled')) $('fn-enabled').checked = !!cfg.enabled;
    if ($('fn-notify-paid')) $('fn-notify-paid').checked = !!cfg.notifyOnPaid;
    if ($('fn-notify-manual')) $('fn-notify-manual').checked = !!cfg.notifyOnManualOrder;
    if ($('fn-notify-low-stock')) $('fn-notify-low-stock').checked = !!cfg.notifyOnLowStock;
    if ($('fn-notify-ai-heartbeat')) $('fn-notify-ai-heartbeat').checked = cfg.notifyOnAiHeartbeat !== false;

    var clearWebhookBtn = $('btn-feishu-clear-webhook');
    if (clearWebhookBtn) {
      clearWebhookBtn.classList.toggle('hidden', !(cfg.webhookConfigured && cfg.source === 'settings'));
    }
    var clearSecretBtn = $('btn-feishu-clear-secret');
    if (clearSecretBtn) {
      clearSecretBtn.classList.toggle('hidden', !(cfg.hasSigningSecret && cfg.source === 'settings'));
    }

    renderFeishuLogs();
  }

  function renderFeishuLogs() {
    var desktopWrap = $('feishu-logs-desktop');
    var mobileWrap = $('feishu-logs-mobile');
    if (!desktopWrap || !mobileWrap) return;
    var logs = Array.isArray(state.feishuLogs) ? state.feishuLogs : [];
    if (logs.length === 0) {
      var emptyHtml = '<div class="empty-state" style="padding:22px 14px"><div class="empty-title" style="font-size:13.5px">暂无推送记录</div><div style="font-size:12.5px">保存 Webhook 后点击「发送测试推送」，或等待新订单自动触发推送。</div></div>';
      desktopWrap.innerHTML = emptyHtml;
      mobileWrap.innerHTML = emptyHtml;
      return;
    }

    var rowsHtml = '';
    var cardsHtml = '';
    for (var i = 0; i < logs.length; i++) {
      var lg = logs[i];
      var evMeta = feishuEventMeta(lg.eventType);
      var stMeta = feishuStatusMeta(lg.status);
      var timeStr = formatBeijingTime(lg.createdAt);
      var httpTag = Number(lg.httpStatus) > 0 ? ('HTTP ' + lg.httpStatus) : '';
      var refHtml = '';
      if (lg.orderId) {
        refHtml += '<button type="button" class="btn btn-xs btn-ghost mono" style="padding:0;min-height:auto;color:var(--accent)" data-open-order="' + escapeHtml(lg.orderId) + '">' + escapeHtml(lg.orderId) + '</button>';
      }
      if (lg.skuId) {
        refHtml += (refHtml ? ' ' : '') + '<span class="code-chip">' + escapeHtml(lg.skuId) + '</span>';
      }
      if (!refHtml) refHtml = '<span style="color:var(--subtle)">—</span>';

      var logErrCls = lg.status === 'skipped' ? 'feishu-log-error is-muted' : 'feishu-log-error';
      rowsHtml +=
        '<tr>' +
          '<td class="num" style="white-space:nowrap;font-size:12px">' + escapeHtml(timeStr) + '</td>' +
          '<td><span class="badge ' + evMeta.cls + '">' + escapeHtml(evMeta.text) + '</span></td>' +
          '<td>' +
            '<span class="badge ' + stMeta.cls + '"><span class="badge-dot"></span>' + escapeHtml(stMeta.text) + '</span>' +
            (httpTag ? '<span class="cell-sub mono">' + escapeHtml(httpTag) + '</span>' : '') +
          '</td>' +
          '<td>' + refHtml + '</td>' +
          '<td>' +
            '<div style="font-weight:500;overflow-wrap:anywhere">' + escapeHtml(lg.summary || '—') + '</div>' +
            (lg.errorMessage ? '<div class="' + logErrCls + '">' + escapeHtml(lg.errorMessage) + '</div>' : '') +
          '</td>' +
        '</tr>';

      cardsHtml +=
        '<div class="feishu-log-item">' +
          '<div class="feishu-log-head">' +
            '<div class="feishu-status-badges">' +
              '<span class="badge ' + evMeta.cls + '">' + escapeHtml(evMeta.text) + '</span>' +
              '<span class="badge ' + stMeta.cls + '"><span class="badge-dot"></span>' + escapeHtml(stMeta.text) + '</span>' +
              (httpTag ? '<span class="badge badge-neutral mono">' + escapeHtml(httpTag) + '</span>' : '') +
            '</div>' +
            '<span class="num" style="font-size:11.5px;color:var(--subtle)">' + escapeHtml(timeStr) + '</span>' +
          '</div>' +
          '<div class="feishu-log-summary">' + escapeHtml(lg.summary || '—') + '</div>' +
          ((lg.orderId || lg.skuId)
            ? '<div class="feishu-log-meta">' +
                (lg.orderId ? '<span>订单：<button type="button" class="btn btn-xs btn-ghost mono" style="padding:0;min-height:auto;color:var(--accent)" data-open-order="' + escapeHtml(lg.orderId) + '">' + escapeHtml(lg.orderId) + '</button></span>' : '') +
                (lg.skuId ? '<span>SKU：<span class="mono">' + escapeHtml(lg.skuId) + '</span></span>' : '') +
              '</div>'
            : '') +
          (lg.errorMessage ? '<div class="' + logErrCls + '">' + escapeHtml(lg.errorMessage) + '</div>' : '') +
        '</div>';
    }

    desktopWrap.innerHTML =
      '<table class="data-table">' +
        '<thead><tr><th>时间（北京时间）</th><th>事件</th><th>状态</th><th>订单号 / SKU</th><th>摘要与错误信息</th></tr></thead>' +
        '<tbody>' + rowsHtml + '</tbody>' +
      '</table>';
    mobileWrap.innerHTML = cardsHtml;
  }

  /* ==================== Render: Memberships & Stock ==================== */
  function renderMemberStatusPills() {
    var pills = state.memberTab === 'site'
      ? [
          { val: '', label: '全部' },
          { val: 'ACTIVE', label: '有效' },
          { val: 'REDEEMED', label: '已核销' },
          { val: 'REVOKED', label: '已撤销' },
          { val: 'EXPIRED', label: '已过期' }
        ]
      : [
          { val: '', label: '全部' },
          { val: 'ACTIVE', label: '有效' },
          { val: 'REVOKED', label: '已停权' },
          { val: 'EXPIRED', label: '已过期' }
        ];
    if (state.memberTab === 'store' && state.memberFilter.status === 'REDEEMED') {
      state.memberFilter.status = '';
    }
    var html = '';
    for (var i = 0; i < pills.length; i++) {
      var p = pills[i];
      var active = state.memberFilter.status === p.val ? ' active' : '';
      html += '<button type="button" class="pill' + active + '" data-member-status="' + escapeHtml(p.val) + '">' + escapeHtml(p.label) + '</button>';
    }
    $('member-status-pills').innerHTML = html;
  }

  function renderMembershipsSection() {
    var m = state.memberships;
    $('count-site-codes').textContent = String((m.total && m.total.siteCodes) || m.siteCodes.length);
    $('count-store-members').textContent = String((m.total && m.total.storeMemberships) || m.storeMemberships.length);
    var lowCount = (state.summary && state.summary.stockTotals && Number(state.summary.stockTotals.lowStockCount)) || 0;
    $('count-stock-low').textContent = String(lowCount);

    var tabBtns = document.querySelectorAll('[data-member-tab]');
    for (var i = 0; i < tabBtns.length; i++) {
      tabBtns[i].classList.toggle('active', tabBtns[i].getAttribute('data-member-tab') === state.memberTab);
    }

    var isStock = state.memberTab === 'stock';
    $('members-subview').classList.toggle('hidden', isStock);
    $('stock-subview').classList.toggle('hidden', !isStock);
    $('member-search-wrap').classList.toggle('hidden', isStock);
    $('member-status-pills').classList.toggle('hidden', isStock);

    if (isStock) {
      renderStock();
      return;
    }

    renderMemberStatusPills();
    var clr = $('member-search-clear');
    if (clr) clr.classList.toggle('hidden', !state.memberFilter.search);

    var desktopWrap = $('members-desktop-wrap');
    var mobileList = $('members-mobile-list');

    if (state.memberTab === 'site') {
      var items = m.siteCodes || [];
      $('members-count-text').textContent = '主站会员卡密：共 ' + items.length + ' 条';
      if (items.length === 0) {
        var e1 = '<div class="empty-state"><div class="empty-title">暂无匹配的主站会员卡密</div><div>调整筛选条件或等待新订单签发</div></div>';
        desktopWrap.innerHTML = e1;
        mobileList.innerHTML = e1;
        return;
      }
      var rows = '';
      var cards = '';
      for (var a = 0; a < items.length; a++) {
        var c = items[a];
        var st = memberStatusMeta(c.status);
        var revealed = !!state.revealedCodes[c.code];
        var displayCode = revealed ? c.code : (c.maskedCode || c.code);
        var tierText = c.tier === 'lifetime' ? '永久买断' : (c.tier === 'annual' ? '年度会员' : (c.tier || c.skuId));
        var redeemText = Number(c.redeemCount) > 0 ? ('已核销 ' + c.redeemCount + ' 次') : '未核销';
        var redeemCls = Number(c.redeemCount) > 0 ? 'badge-info' : 'badge-neutral';
        var expText = c.expiresAt ? formatBeijingTime(c.expiresAt) : '永久有效';
        var oid = c.orderId || '';

        rows +=
          '<tr>' +
            '<td>' +
              '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
                '<span class="code-chip">' + escapeHtml(displayCode) + '</span>' +
                '<button type="button" class="btn btn-xs btn-ghost" data-toggle-code="' + escapeHtml(c.code) + '">' + (revealed ? '隐藏' : '显示明文') + '</button>' +
                '<button type="button" class="btn btn-xs" data-copy-text="' + escapeHtml(c.code) + '" data-copy-label="完整卡密">复制</button>' +
              '</div>' +
              '<span class="cell-sub">' + escapeHtml(tierText) + ' · ' + escapeHtml(c.skuId || '') + '</span>' +
            '</td>' +
            '<td>' +
              '<span class="badge ' + st.cls + '"><span class="badge-dot"></span>' + escapeHtml(st.text) + '</span> ' +
              '<span class="badge ' + redeemCls + '">' + escapeHtml(redeemText) + '</span>' +
              (c.revokeReason ? '<span class="cell-sub" style="color:var(--danger)">撤销原因：' + escapeHtml(c.revokeReason) + '</span>' : '') +
            '</td>' +
            '<td class="num">' +
              '<div>签发：' + escapeHtml(formatBeijingTime(c.issuedAt)) + '</div>' +
              '<span class="cell-sub">到期：' + escapeHtml(expText) + '</span>' +
            '</td>' +
            '<td>' +
              (oid ? '<button type="button" class="btn btn-xs btn-ghost mono" style="padding:0;color:var(--accent)" data-open-order="' + escapeHtml(oid) + '">' + escapeHtml(oid) + '</button>' : '—') +
              '<span class="cell-sub">' + escapeHtml(c.contact || '未填写联系') + '</span>' +
            '</td>' +
          '</tr>';

        cards +=
          '<article class="order-card static-card">' +
            '<div class="order-card-head">' +
              '<div class="order-card-badges">' +
                '<span class="badge ' + st.cls + '"><span class="badge-dot"></span>' + escapeHtml(st.text) + '</span>' +
                '<span class="badge ' + redeemCls + '">' + escapeHtml(redeemText) + '</span>' +
              '</div>' +
              '<span class="badge badge-neutral">' + escapeHtml(tierText) + '</span>' +
            '</div>' +
            '<div style="margin:8px 0;display:flex;flex-wrap:wrap;align-items:center;gap:6px">' +
              '<span class="code-chip">' + escapeHtml(displayCode) + '</span>' +
              '<button type="button" class="btn btn-xs" data-toggle-code="' + escapeHtml(c.code) + '">' + (revealed ? '隐藏' : '显示明文') + '</button>' +
              '<button type="button" class="btn btn-xs" data-copy-text="' + escapeHtml(c.code) + '" data-copy-label="完整卡密">复制</button>' +
            '</div>' +
            '<div class="order-meta-line num">' +
              '<span>签发：' + escapeHtml(formatBeijingTime(c.issuedAt)) + '</span>' +
              '<span>到期：' + escapeHtml(expText) + '</span>' +
            '</div>' +
            '<div class="order-meta-line">' +
              '<span>联系：' + escapeHtml(c.contact || '未填写') + '</span>' +
            '</div>' +
            (c.revokeReason ? '<div style="font-size:12px;color:var(--danger);margin-top:4px">撤销原因：' + escapeHtml(c.revokeReason) + '</div>' : '') +
            '<div class="order-card-foot">' +
              '<span class="mono">' + escapeHtml(oid || '无关联订单') + '</span>' +
              (oid ? '<button type="button" class="btn btn-xs" data-open-order="' + escapeHtml(oid) + '">查看订单 ›</button>' : '') +
            '</div>' +
          '</article>';
      }
      desktopWrap.innerHTML =
        '<table class="data-table">' +
          '<thead><tr><th>卡密 / 档位</th><th>状态 / 核销</th><th>签发与到期（北京时间）</th><th>归属订单与联系</th></tr></thead>' +
          '<tbody>' + rows + '</tbody>' +
        '</table>';
      mobileList.innerHTML = cards;
    } else {
      var list = m.storeMemberships || [];
      $('members-count-text').textContent = '商店会员权益：共 ' + list.length + ' 条';
      if (list.length === 0) {
        var e2 = '<div class="empty-state"><div class="empty-title">暂无匹配的商店会员权益记录</div><div>商店会员权益订单核款完成后会自动展示在这里</div></div>';
        desktopWrap.innerHTML = e2;
        mobileList.innerHTML = e2;
        return;
      }
      var sRows = '';
      var sCards = '';
      for (var b = 0; b < list.length; b++) {
        var sm = list[b];
        var rawStatus = String(sm.membershipStatus || sm.status || '').toUpperCase();
        var sst = storeMemberStatusMeta(rawStatus);
        var soid = sm.orderId || '';
        var mid = sm.membershipId || soid;
        var qInfo = formatMemberQuotaLabel(sm);
        var actionBtnHtml = '';
        if (rawStatus === 'ACTIVE') {
          actionBtnHtml = '<button type="button" class="btn btn-xs btn-danger-outline" data-member-status-action="revoked" data-membership-id="' + escapeHtml(mid) + '" data-member-contact="' + escapeHtml(sm.contact || '') + '">停权</button>';
        } else if (rawStatus === 'REVOKED') {
          actionBtnHtml = '<button type="button" class="btn btn-xs btn-ok" data-member-status-action="active" data-membership-id="' + escapeHtml(mid) + '" data-member-contact="' + escapeHtml(sm.contact || '') + '">恢复权益</button>';
        }
        sRows +=
          '<tr>' +
            '<td>' +
              '<button type="button" class="btn btn-xs btn-ghost mono" style="padding:0;color:var(--accent);font-weight:600" data-open-order="' + escapeHtml(soid) + '">' + escapeHtml(soid) + '</button>' +
              '<span class="cell-sub">' + escapeHtml(sm.contact || '未填写联系') + '</span>' +
            '</td>' +
            '<td>' +
              '<span class="badge ' + sst.cls + '"><span class="badge-dot"></span>' + escapeHtml(sst.text) + '</span>' +
              (sm.revokeReason ? '<span class="cell-sub" style="color:var(--danger)">' + escapeHtml(sm.revokeReason) + '</span>' : '') +
            '</td>' +
            '<td class="num">' +
              '<div class="quota-stat-line' + (qInfo.isFull ? ' is-full' : '') + '">' + escapeHtml(qInfo.text) + '</div>' +
            '</td>' +
            '<td class="num"><div>生效：' + escapeHtml(formatBeijingTime(sm.startsAt)) + '</div><span class="cell-sub">到期：' + escapeHtml(formatBeijingTime(sm.expiresAt)) + '</span></td>' +
            '<td class="num">' + (sm.amount !== null && sm.amount !== undefined ? '¥' + escapeHtml(formatMoney(sm.amount)) : '—') + '</td>' +
            '<td><div class="member-actions-row">' + actionBtnHtml + '<button type="button" class="btn btn-xs" data-open-order="' + escapeHtml(soid) + '">订单详情</button></div></td>' +
          '</tr>';

        sCards +=
          '<article class="order-card" data-open-order="' + escapeHtml(soid) + '">' +
            '<div class="order-card-head">' +
              '<div class="order-card-badges">' +
                '<span class="badge badge-accent">商店会员权益</span>' +
                '<span class="badge ' + sst.cls + '"><span class="badge-dot"></span>' + escapeHtml(sst.text) + '</span>' +
              '</div>' +
              '<div class="order-amount num">' + (sm.amount !== null && sm.amount !== undefined ? '¥' + escapeHtml(formatMoney(sm.amount)) : '') + '</div>' +
            '</div>' +
            '<div class="order-id-line"><span class="order-id-text mono">' + escapeHtml(soid) + '</span></div>' +
            '<div class="order-meta-line num"><span class="quota-stat-line' + (qInfo.isFull ? ' is-full' : '') + '">享权统计：' + escapeHtml(qInfo.text) + '</span></div>' +
            '<div class="order-meta-line num">' +
              '<span>生效：' + escapeHtml(formatBeijingTime(sm.startsAt)) + '</span>' +
              '<span>到期：' + escapeHtml(formatBeijingTime(sm.expiresAt)) + '</span>' +
            '</div>' +
            '<div class="order-meta-line"><span>联系：' + escapeHtml(sm.contact || '未填写') + '</span></div>' +
            (sm.revokeReason ? '<div style="font-size:12px;color:var(--danger);margin-top:4px">停权原因：' + escapeHtml(sm.revokeReason) + '</div>' : '') +
            '<div class="order-card-foot">' +
              '<div class="member-actions-row">' + actionBtnHtml + '</div>' +
              '<span class="order-card-more">详情 ›</span>' +
            '</div>' +
          '</article>';
      }
      desktopWrap.innerHTML =
        '<table class="data-table">' +
          '<thead><tr><th>归属订单与联系</th><th>会员状态</th><th>享权统计</th><th>生效与到期（北京时间）</th><th>金额</th><th>操作</th></tr></thead>' +
          '<tbody>' + sRows + '</tbody>' +
        '</table>';
      mobileList.innerHTML = sCards;
    }
  }

  /* ==================== Render: Stock ==================== */
  function renderStock() {
    var s = state.summary;
    var baseStock = (s && Array.isArray(s.stock)) ? s.stock.slice() : [];
    var seen = {};
    for (var m = 0; m < baseStock.length; m++) seen[baseStock[m].skuId] = true;
    for (var n = 0; n < state.products.length; n++) {
      var dp = state.products[n];
      if (!seen[dp.skuId]) {
        baseStock.push({
          skuId: dp.skuId,
          name: dp.name,
          type: 'store',
          active: dp.active,
          kvRemaining: 0,
          d1Remaining: dp.stockRemaining,
          remaining: dp.stockRemaining,
          lowStock: dp.lowStock
        });
      }
    }

    var thr = s ? s.restockThreshold : 5;
    $('stock-threshold-text').textContent = '低库存预警阈值：≤ ' + thr + ' 条';

    var listHtml = '';
    var selectEl = $('stock-sku-select');
    var prevVal = selectEl ? selectEl.value : '';
    var optsHtml = '';

    for (var i = 0; i < baseStock.length; i++) {
      var item = baseStock[i];
      var linkedProd = state.products.find(function (x) { return x.skuId === item.skuId; }) || null;
      var stockInv = getProductInventoryInfo({
        skuId: item.skuId,
        fulfillmentKind: linkedProd ? linkedProd.fulfillmentKind : '',
        inventoryMode: item.inventoryMode !== undefined ? item.inventoryMode : (linkedProd ? linkedProd.inventoryMode : undefined),
        serviceQuota: item.serviceQuota !== undefined ? item.serviceQuota : (linkedProd ? linkedProd.serviceQuota : 0),
        stockRemaining: item.remaining,
        lowStock: item.lowStock
      });
      var autoIss = isAutoIssuedSku(item.skuId);
      var rem = Number(item.remaining) || 0;
      var qtyCls = stockInv.isUnlimited
        ? 'ok'
        : (stockInv.mode === 'quota'
            ? (stockInv.isOutOfStock ? 'zero' : (stockInv.isLow ? 'low' : 'ok'))
            : (rem === 0 ? (autoIss ? '' : 'zero') : (item.lowStock ? 'low' : 'ok')));
      var cardLow = !stockInv.isUnlimited && stockInv.isLow;
      var typeBadge = item.type === 'membership'
        ? '<span class="badge badge-info">主站会员</span>'
        : '<span class="badge badge-neutral">商店商品</span>';
      var modeBadge = '<span class="badge ' + stockInv.modeBadgeCls + '">' + escapeHtml(stockInv.modeBadgeText) + '</span>';
      var autoBadge = stockInv.isUnlimited
        ? ''
        : (autoIss
            ? '<span class="badge badge-ok">自动签发</span>'
            : (stockInv.isOutOfStock ? '<span class="badge badge-danger">无库存</span>' : (stockInv.isLow ? '<span class="badge badge-warn">低库存</span>' : '')));
      var qtyDisplay = stockInv.isUnlimited ? '不限量' : String(stockInv.mode === 'quota' ? stockInv.serviceQuota : rem);
      var kvD1 = stockInv.isUnlimited
        ? '不扣卡密'
        : (stockInv.mode === 'quota'
            ? '按名额扣减'
            : ('KV ' + (item.kvRemaining || 0) + (item.d1Remaining !== null && item.d1Remaining !== undefined ? ' · D1 ' + item.d1Remaining : '')));

      listHtml +=
        '<div class="stock-card ' + (cardLow ? 'is-low' : '') + '">' +
          '<div class="stock-info">' +
            '<div class="stock-name">' + escapeHtml(item.name || item.skuId) + '</div>' +
            '<div class="stock-sub">' +
              '<span class="mono">' + escapeHtml(item.skuId) + '</span>' +
              typeBadge + modeBadge + autoBadge +
            '</div>' +
          '</div>' +
          '<div class="stock-right">' +
            '<div class="stock-qty-box">' +
              '<div class="stock-qty num ' + qtyCls + '">' + escapeHtml(qtyDisplay) + '</div>' +
              '<div class="stock-qty-detail num">' + escapeHtml(kvD1) + '</div>' +
            '</div>' +
            '<button type="button" class="btn btn-xs" data-select-stock-sku="' + escapeHtml(item.skuId) + '">补货</button>' +
          '</div>' +
        '</div>';

      var optSuffix = stockInv.isUnlimited ? '不限量' : (stockInv.mode === 'quota' ? ('名额 ' + stockInv.serviceQuota) : ('余 ' + rem));
      optsHtml += '<option value="' + escapeHtml(item.skuId) + '">' + escapeHtml((item.name || item.skuId) + ' (' + item.skuId + ') · ' + optSuffix) + '</option>';
    }

    $('stock-list').innerHTML = listHtml || '<div class="empty-state">暂无 SKU 库存信息</div>';
    if (selectEl) {
      selectEl.innerHTML = optsHtml;
      if (prevVal && baseStock.some(function (x) { return x.skuId === prevVal; })) {
        selectEl.value = prevVal;
      } else {
        var firstManual = baseStock.find(function (x) { return !isAutoIssuedSku(x.skuId); });
        if (firstManual) selectEl.value = firstManual.skuId;
      }
    }
  }

  function parseStockInputLines(text) {
    var rawLines = String(text || '').split(/\\r?\\n/);
    var seen = {};
    var unique = [];
    var dupCount = 0;
    for (var i = 0; i < rawLines.length; i++) {
      var line = rawLines[i].trim();
      if (!line) continue;
      if (seen[line]) {
        dupCount += 1;
        continue;
      }
      seen[line] = true;
      unique.push(line);
    }
    return { codes: unique, dupCount: dupCount };
  }

  function updateStockCounter() {
    var inp = $('stock-codes-input');
    var badge = $('stock-line-count');
    var hint = $('stock-parse-hint');
    if (!inp || !badge) return;
    var parsed = parseStockInputLines(inp.value);
    badge.textContent = parsed.codes.length + ' 条';
    badge.className = 'badge num ' + (parsed.codes.length > 0 ? 'badge-accent' : 'badge-neutral');
    if (hint) {
      if (parsed.codes.length === 0) {
        hint.textContent = '系统将自动去除首尾空白、空行与重复卡密，并同步写入 KV 与 D1 库存池。';
      } else {
        hint.textContent = '已识别 ' + parsed.codes.length + ' 条有效卡密' + (parsed.dupCount > 0 ? '（自动忽略 ' + parsed.dupCount + ' 条重复行）' : '') + '。';
      }
    }
  }

  /* ==================== Order Detail Drawer ==================== */
  function openOrderDrawer(orderId) {
    if (!orderId) return;
    state.drawerMode = 'order';
    state.drawerOrderId = orderId;
    state.drawerRevealCode = false;
    $('drawer-backdrop').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    $('drawer-order-heading').textContent = orderId;
    $('drawer-badges').innerHTML = '<span class="badge badge-neutral">加载中…</span>';
    $('drawer-body').innerHTML = '<div class="empty-state">正在读取订单详情与审计记录…</div>';
    loadOrderDetail(orderId);
  }

  function closeDrawer() {
    state.drawerMode = '';
    state.drawerOrderId = '';
    state.drawerDetail = null;
    state.editingProductSku = '';
    state.editingSpuId = '';
    state.addingSkuSpuId = '';
    state.editingCouponCode = '';
    state.editingTutorialSlug = '';
    state.sourcesDrawerSku = '';
    state.sourcesDrawerList = [];
    state.sourcesDrawerEditId = '';
    state.sourcesDrawerReadyToRelist = false;
    state.sourcesDrawerLastCheck = null;
    var bd = $('drawer-backdrop');
    if (bd) bd.classList.add('hidden');
    document.body.style.overflow = '';
  }

  function loadOrderDetail(orderId) {
    return apiCall('/api/admin/console/order-detail', { orderId: orderId }).then(function (res) {
      if (state.drawerMode !== 'order' || state.drawerOrderId !== orderId) return;
      if (!res.ok || !res.json) {
        $('drawer-body').innerHTML = '<div class="alert alert-danger">' + escapeHtml(res.error || '加载订单详情失败') + '</div>';
        return;
      }
      state.drawerDetail = res.json;
      renderOrderDrawer();
    });
  }

  function renderOrderDrawer() {
    var d = state.drawerDetail;
    if (!d || !d.order) return;
    var o = d.order;
    var source = d.source;
    var oid = d.orderId || o.orderId || o.orderNo || '';
    var mergedForStatus = { source: source, kind: o.kind, status: o.status, fulfillmentStatus: o.fulfillmentStatus };
    var st = orderStatusMeta(mergedForStatus);
    var src = sourceMeta(mergedForStatus);

    $('drawer-order-heading').innerHTML =
      '<span>' + escapeHtml(oid) + '</span>' +
      '<button type="button" class="btn btn-xs" data-copy-text="' + escapeHtml(oid) + '" data-copy-label="订单号">复制</button>';
    $('drawer-badges').innerHTML =
      '<span class="badge ' + src.cls + '">' + escapeHtml(src.text) + '</span>' +
      '<span class="badge ' + st.cls + '"><span class="badge-dot"></span>' + escapeHtml(st.text) + '</span>' +
      (o.mode ? '<span class="badge badge-neutral">' + escapeHtml(o.mode) + '</span>' : '');

    var sections = [];

    /* 1. Core Info */
    var orderItems = getOrderItems(o, d);
    var isMultiOrder = isMultiItemOrder(o, d);
    var multiLineCount = orderItems.length > 0 ? orderItems.length : Math.max(1, Number(o.itemCount || o.item_count || d.itemCount || 1));
    var voucher = source === 'site' ? (o.activationCode || '') : (o.voucherCode || o.deliveryCode || '');
    var voucherDisplay = (source === 'site' && d.membership && !state.drawerRevealCode)
      ? (d.membership.maskedCode || voucher)
      : voucher;
    var paidAmt = (o.paidAmount !== null && o.paidAmount !== undefined) ? Number(o.paidAmount) : null;
    var refundedAmt = Number(o.refundedAmount) || 0;
    var buyerContact = o.buyerContact || o.contact || '';
    var hasCouponInfo = Boolean(o.couponCode || Number(o.discount) > 0);
    var pinRow = source === 'store'
      ? '<div class="kv-row"><span class="kv-key">查单密码状态</span><span class="kv-val">' + (o.hasQueryPin ? '<span class="badge badge-ok">已设查单密码</span>' : '<span class="badge badge-neutral">未设查单密码</span>') + '</span></div>'
      : '';

    var infoRows =
      '<div class="kv-row"><span class="kv-key">商品名称</span><span class="kv-val">' + escapeHtml(o.skuName || o.skuId) + ' <span class="mono" style="color:var(--subtle)">(' + escapeHtml(o.skuId) + ')</span></span></div>' +
      '<div class="kv-row"><span class="kv-key">数量 / 实付</span><span class="kv-val num">' +
        (isMultiOrder ? ('共 ' + escapeHtml(multiLineCount) + ' 行 · ' + escapeHtml(o.quantity || multiLineCount) + ' 件') : (escapeHtml(o.quantity || 1) + ' 份')) +
        ' · <strong>¥' + escapeHtml(formatMoney(o.amount)) + '</strong>' + (o.memberPriced ? ' <span class="badge badge-accent">会员价</span>' : '') + '</span></div>' +
      (hasCouponInfo
        ? '<div class="kv-row"><span class="kv-key">优惠码 / 减免</span><span class="kv-val num">' +
            (o.subtotal !== undefined ? '小计 ¥' + escapeHtml(formatMoney(o.subtotal)) + ' · ' : '') +
            (o.couponCode ? '<span class="code-chip">' + escapeHtml(o.couponCode) + '</span> ' : '') +
            (Number(o.discount) > 0 ? '<strong style="color:var(--accent)">-¥' + escapeHtml(formatMoney(o.discount)) + '</strong>' : '') +
          '</span></div>'
        : '') +
      (paidAmt !== null ? '<div class="kv-row"><span class="kv-key">实收金额</span><span class="kv-val num" style="color:var(--ok)">¥' + escapeHtml(formatMoney(paidAmt)) + '</span></div>' : '') +
      (refundedAmt > 0 ? '<div class="kv-row"><span class="kv-key">已退金额</span><span class="kv-val num" style="color:var(--danger)">¥' + escapeHtml(formatMoney(refundedAmt)) + '</span></div>' : '') +
      '<div class="kv-row"><span class="kv-key">买家邮箱 / QQ</span><span class="kv-val">' + escapeHtml(buyerContact || '未填写') + (buyerContact ? ' <button type="button" class="btn btn-xs btn-ghost" data-copy-text="' + escapeHtml(buyerContact) + '" data-copy-label="买家联系方式">复制</button>' : '') + '</span></div>' +
      pinRow +
      (o.accountInfo ? '<div class="kv-row"><span class="kv-key">待充账号 / 备注</span><span class="kv-val">' + escapeHtml(o.accountInfo) + ' <button type="button" class="btn btn-xs btn-ghost" data-copy-text="' + escapeHtml(o.accountInfo) + '" data-copy-label="待充账号">复制</button></span></div>' : '') +
      (o.paymentChannel ? '<div class="kv-row"><span class="kv-key">收款渠道</span><span class="kv-val">' + escapeHtml(o.paymentChannel) + '</span></div>' : '') +
      ((o.tradeNo || o.paymentReference) ? '<div class="kv-row"><span class="kv-key">交易/流水号</span><span class="kv-val mono">' + escapeHtml(o.paymentReference || o.tradeNo) + '</span></div>' : '') +
      (voucher ? '<div class="kv-row"><span class="kv-key">凭证 / 卡密</span><span class="kv-val"><span class="code-chip">' + escapeHtml(voucherDisplay) + '</span> <button type="button" class="btn btn-xs" data-copy-text="' + escapeHtml(voucher) + '" data-copy-label="卡密凭证">复制</button></span></div>' : '') +
      '<div class="kv-row"><span class="kv-key">下单时间</span><span class="kv-val num">' + escapeHtml(formatBeijingTime(o.createdAt)) + '</span></div>' +
      (o.paidAt ? '<div class="kv-row"><span class="kv-key">支付/核款时间</span><span class="kv-val num">' + escapeHtml(formatBeijingTime(o.paidAt)) + '</span></div>' : '') +
      (o.deliveredAt ? '<div class="kv-row"><span class="kv-key">发货交付时间</span><span class="kv-val num">' + escapeHtml(formatBeijingTime(o.deliveredAt)) + '</span></div>' : '') +
      (o.refundedAt ? '<div class="kv-row"><span class="kv-key">退款时间</span><span class="kv-val num">' + escapeHtml(formatBeijingTime(o.refundedAt)) + '</span></div>' : '') +
      (o.closedAt ? '<div class="kv-row"><span class="kv-key">关闭时间</span><span class="kv-val num">' + escapeHtml(formatBeijingTime(o.closedAt)) + '</span></div>' : '') +
      (o.paymentConfirmedNote ? '<div class="kv-row"><span class="kv-key">核款备注</span><span class="kv-val">' + escapeHtml(o.paymentConfirmedNote) + '</span></div>' : '') +
      (o.fulfillmentNote ? '<div class="kv-row"><span class="kv-key">发货备注</span><span class="kv-val">' + escapeHtml(o.fulfillmentNote) + '</span></div>' : '');

    sections.push('<div class="drawer-section"><h3 class="drawer-section-title">订单基础信息</h3><div class="kv-list">' + infoRows + '</div></div>');

    /* 1a. Multi-Item Order Lines & Per-Line Fulfillment */
    if (isMultiOrder && orderItems.length > 0) {
      var lineCardsHtml = '';
      for (var li = 0; li < orderItems.length; li++) {
        var it = orderItems[li] || {};
        var lineNo = it.lineNo !== undefined ? Number(it.lineNo) : (it.line_no !== undefined ? Number(it.line_no) : (li + 1));
        var lineSkuId = it.skuId || it.sku_id || '';
        var lineSkuName = it.skuName || it.sku_name || lineSkuId;
        var lineSpec = it.specLabel || it.spec_label || '';
        var lineQty = Number(it.quantity) || 1;
        var lineUnitText = formatOrderLinePrice(it.unitPriceCents !== undefined ? it.unitPriceCents : it.unit_price_cents, it.unitPrice);
        var lineAmtText = formatOrderLinePrice(it.lineAmountCents !== undefined ? it.lineAmountCents : it.line_amount_cents, it.lineAmount);
        var lineFfRaw = String(it.fulfillmentStatus || it.fulfillment_status || 'UNFULFILLED').toUpperCase();
        var lineFfMeta = orderStatusMeta({ source: 'store', kind: o.kind, status: 'PAID', fulfillmentStatus: lineFfRaw });
        var lineDeliveryCode = String(it.deliveryCode || it.delivery_code || '').trim();
        var lineVoucherCode = String(it.voucherCode || it.voucher_code || '').trim();
        var lineCode = lineDeliveryCode || lineVoucherCode;
        var lineNote = String(it.note || '').trim();
        var lineDeliveredAt = it.deliveredAt || it.delivered_at || '';
        var lineMemberPriced = Boolean(it.memberPriced || it.member_priced);
        var canFulfillLine = source === 'store' &&
          (o.status === 'PAID' || o.status === 'PAID_WAIT_RESTOCK') &&
          lineFfRaw !== 'COMPLETED' && lineFfRaw !== 'REVOKED';

        var lineCodeHtml = lineCode
          ? '<div class="order-line-code">' +
              '<div style="min-width:0;overflow-wrap:anywhere">' +
                '<span style="color:var(--muted);margin-right:6px">' + (lineDeliveryCode ? '交付卡密' : '凭证') + '：</span>' +
                '<span class="code-chip">' + escapeHtml(lineCode) + '</span>' +
              '</div>' +
              '<button type="button" class="btn btn-xs" data-copy-text="' + escapeHtml(lineCode) + '" data-copy-label="第 ' + escapeHtml(lineNo) + ' 行卡密">复制</button>' +
            '</div>'
          : '';

        var lineFulfillHtml = '';
        if (canFulfillLine) {
          var startBtnHtml = lineFfRaw !== 'IN_PROGRESS'
            ? '<button type="button" class="btn btn-sm" data-line-start="' + escapeHtml(lineNo) + '" data-order-id="' + escapeHtml(oid) + '">开始处理</button>'
            : '';
          lineFulfillHtml =
            '<details class="order-line-fulfill-box"' + (lineFfRaw === 'IN_PROGRESS' ? ' open' : '') + '>' +
              '<summary><span>按行发货 · 第 #' + escapeHtml(lineNo) + ' 行</span><span style="font-size:11.5px;color:var(--muted)">展开操作 ▾</span></summary>' +
              '<div class="order-line-fulfill-inner">' +
                '<form class="form-line-fulfill" data-order-id="' + escapeHtml(oid) + '" data-line-no="' + escapeHtml(lineNo) + '" autocomplete="off">' +
                  '<div class="form-row" style="margin-bottom:8px">' +
                    '<label class="field-label" for="lf-code-' + escapeHtml(lineNo) + '">本行交付卡密 / 凭证（选填）</label>' +
                    '<input id="lf-code-' + escapeHtml(lineNo) + '" class="input mono lf-code-input" type="text" maxlength="300" placeholder="若已自动分配或无需卡密可留空">' +
                  '</div>' +
                  '<div class="form-row" style="margin-bottom:0">' +
                    '<label class="field-label" for="lf-note-' + escapeHtml(lineNo) + '">本行发货备注 / 回执说明</label>' +
                    '<input id="lf-note-' + escapeHtml(lineNo) + '" class="input lf-note-input" type="text" maxlength="500" placeholder="如：第 ' + escapeHtml(lineNo) + ' 行已交付完成">' +
                  '</div>' +
                  '<div class="order-line-actions">' +
                    startBtnHtml +
                    '<button type="submit" class="btn btn-sm btn-ok lf-submit-btn">确认本行发货</button>' +
                  '</div>' +
                '</form>' +
              '</div>' +
            '</details>';
        }

        lineCardsHtml +=
          '<div class="order-line-card" data-order-line="' + escapeHtml(lineNo) + '">' +
            '<div class="order-line-head">' +
              '<div class="order-line-title">' +
                '<span class="badge badge-neutral mono">#' + escapeHtml(lineNo) + '</span>' +
                '<span>' + escapeHtml(lineSkuName) + '</span>' +
                (lineSpec ? '<span class="spec-chip">' + escapeHtml(lineSpec) + '</span>' : '') +
                (lineMemberPriced ? '<span class="badge badge-accent">会员价</span>' : '') +
              '</div>' +
              '<span class="badge ' + lineFfMeta.cls + '"><span class="badge-dot"></span>' + escapeHtml(lineFfMeta.text) + '</span>' +
            '</div>' +
            '<div class="order-line-meta num">' +
              '<span class="mono">SKU: ' + escapeHtml(lineSkuId) + '</span>' +
              '<span>数量 ×' + escapeHtml(lineQty) + '</span>' +
              '<span>单价 ' + escapeHtml(lineUnitText) + '</span>' +
              '<span>行金额 <strong style="color:var(--ink)">' + escapeHtml(lineAmtText) + '</strong></span>' +
              (lineDeliveredAt ? '<span>交付于 ' + escapeHtml(formatBeijingTime(lineDeliveredAt).slice(0, 16)) + '</span>' : '') +
            '</div>' +
            (lineNote ? '<div class="order-line-meta" style="margin-top:4px"><span>备注：' + escapeHtml(lineNote) + '</span></div>' : '') +
            lineCodeHtml +
            lineFulfillHtml +
          '</div>';
      }

      sections.push(
        '<div class="drawer-section" id="order-items-section">' +
          '<h3 class="drawer-section-title">订单商品明细（共 ' + escapeHtml(orderItems.length) + ' 行）<span class="badge badge-info">多商品 · 按行发货</span></h3>' +
          '<div class="order-items-list">' + lineCardsHtml + '</div>' +
        '</div>'
      );
    }

    /* 1b. Multi-Source Quick Purchase & Actual Sourcing Profit (store orders, admin only) */
    if (source === 'store') {
      var oSourcing = o.sourcing && typeof o.sourcing === 'object' ? o.sourcing : null;
      var oSources = Array.isArray(o.sources) ? o.sources : [];
      var inStockSources = oSources.filter(function (s) { return s && s.stockStatus === 'in_stock'; });
      var oActual = o.actualSourcing && typeof o.actualSourcing === 'object' ? o.actualSourcing : null;
      var hasOrderUpstream = Boolean(oSourcing && isSafeHttpUrl(oSourcing.upstreamUrl));
      var hasOrderCost = o.estimatedCostCents !== null && o.estimatedCostCents !== undefined && isFinite(Number(o.estimatedCostCents));
      var hasOrderProfit = o.estimatedProfitCents !== null && o.estimatedProfitCents !== undefined && isFinite(Number(o.estimatedProfitCents));
      var hasActualProfit = Boolean(oActual && oActual.actualProfitCents !== null && oActual.actualProfitCents !== undefined && isFinite(Number(oActual.actualProfitCents)));
      var showSourcingCard = o.skuId !== 'store-pro' || oSources.length > 0 || oActual || hasOrderCost || hasOrderProfit || hasOrderUpstream;

      if (showSourcingCard) {
        var profitNum = hasOrderProfit ? Number(o.estimatedProfitCents) : null;
        var profitCls = profitNum === null ? '' : (profitNum < 0 ? ' is-danger' : (profitNum === 0 ? ' is-warn' : ' is-ok'));
        var actualProfitNum = hasActualProfit ? Number(oActual.actualProfitCents) : null;
        var actualProfitCls = actualProfitNum === null ? '' : (actualProfitNum < 0 ? ' is-danger' : (actualProfitNum === 0 ? ' is-warn' : ' is-ok'));

        var tilesHtml = '';
        if (oActual) {
          tilesHtml +=
            '<div class="order-profit-grid num">' +
              '<div class="order-profit-tile" style="border-color:var(--ok-border);background:var(--ok-bg)">' +
                '<div class="order-profit-tile-label">实际拿货成本（' + escapeHtml(oActual.sourceName || '已登记') + '）</div>' +
                '<div class="order-profit-tile-val">' + escapeHtml(formatYuanFromCents(oActual.actualCostCents)) + '</div>' +
              '</div>' +
              '<div class="order-profit-tile" style="border-color:var(--ok-border);background:var(--ok-bg)">' +
                '<div class="order-profit-tile-label">真实净赚毛利</div>' +
                '<div class="order-profit-tile-val' + actualProfitCls + '">' + (hasActualProfit ? escapeHtml(formatYuanFromCents(oActual.actualProfitCents)) : '—') + '</div>' +
              '</div>' +
            '</div>';
        }
        if (hasOrderCost || hasOrderProfit) {
          tilesHtml +=
            '<div class="order-profit-grid num">' +
              '<div class="order-profit-tile">' +
                '<div class="order-profit-tile-label">预估成本</div>' +
                '<div class="order-profit-tile-val">' + (hasOrderCost ? escapeHtml(formatYuanFromCents(o.estimatedCostCents)) : '—') + '</div>' +
              '</div>' +
              '<div class="order-profit-tile">' +
                '<div class="order-profit-tile-label">预估毛利</div>' +
                '<div class="order-profit-tile-val' + profitCls + '">' + (hasOrderProfit ? escapeHtml(formatYuanFromCents(o.estimatedProfitCents)) : '—') + '</div>' +
              '</div>' +
            '</div>';
        }
        var basisNoteHtml = o.estimatedProfitBasis === 'product'
          ? '<div class="form-hint" style="margin-top:0;margin-bottom:8px">按商品实付核算，已剔除加购会员年卡金额</div>'
          : '';

        var quickSourcesHtml = '';
        if (inStockSources.length > 0) {
          var rowsList = '';
          for (var qi = 0; qi < inStockSources.length; qi++) {
            var qs = inStockSources[qi];
            var qLink = isSafeHttpUrl(qs.url)
              ? '<a class="btn btn-xs btn-upstream" href="' + escapeHtml(qs.url.trim()) + '" target="_blank" rel="noopener noreferrer">前往采购 ↗</a>'
              : '<span class="badge badge-neutral">无链接</span>';
            rowsList +=
              '<div class="order-source-row' + (qs.isPrimary ? ' is-primary' : '') + '">' +
                '<div class="order-source-info">' +
                  (qs.isPrimary ? '<span class="badge badge-accent">主选</span>' : '<span class="badge badge-neutral">备选</span>') +
                  '<strong>' + escapeHtml(qs.name) + '</strong>' +
                  '<span class="num" style="color:var(--muted)">进价 ' + escapeHtml(formatYuanFromCents(qs.costCents)) + '</span>' +
                '</div>' +
                qLink +
              '</div>';
          }
          quickSourcesHtml =
            '<div style="font-size:12.5px;font-weight:700;color:var(--ink);margin-top:6px">多货源快捷直达（有货 ' + escapeHtml(inStockSources.length) + ' 家）</div>' +
            '<div class="order-sources-list">' + rowsList + '</div>';
        } else if (hasOrderUpstream) {
          quickSourcesHtml =
            '<div style="margin:8px 0 10px">' +
              '<a class="btn btn-primary btn-block" href="' + escapeHtml(oSourcing.upstreamUrl.trim()) + '" target="_blank" rel="noopener noreferrer">前往上游采购 ↗</a>' +
            '</div>';
        } else if (oSources.length > 0) {
          quickSourcesHtml = '<div class="alert alert-warn" style="margin:8px 0 10px;font-size:12.5px">该商品全部货源当前均已缺货/停用，可前往商品管理补录可用货源。</div>';
        }

        var orderQty = Math.max(1, Number(o.quantity) || 1);
        var defaultSelSourceId = '';
        var defaultCustomName = '';
        var defaultCostYuan = '';
        var defaultActualNote = '';
        if (oActual) {
          defaultActualNote = oActual.note || '';
          defaultCostYuan = String((Number(oActual.actualCostCents) || 0) / 100);
          if (oActual.sourceId && oSources.some(function (s) { return s.id === oActual.sourceId; })) {
            defaultSelSourceId = oActual.sourceId;
          } else {
            defaultSelSourceId = '__custom__';
            defaultCustomName = oActual.sourceName || '';
          }
        } else if (inStockSources.length > 0) {
          defaultSelSourceId = inStockSources[0].id;
          defaultCostYuan = String(((Number(inStockSources[0].costCents) || 0) * orderQty) / 100);
        } else if (oSources.length > 0) {
          defaultSelSourceId = oSources[0].id;
          defaultCostYuan = String(((Number(oSources[0].costCents) || 0) * orderQty) / 100);
        } else {
          defaultSelSourceId = '__custom__';
          defaultCustomName = (oSourcing && oSourcing.upstreamName) || '';
          defaultCostYuan = hasOrderCost ? String((Number(o.estimatedCostCents) || 0) / 100) : '';
        }

        var sourceOptsHtml = '';
        for (var si = 0; si < oSources.length; si++) {
          var srcOpt = oSources[si];
          var sTag = srcOpt.isPrimary ? '[主选] ' : (srcOpt.stockStatus === 'in_stock' ? '[备选] ' : '[缺货/停用] ');
          sourceOptsHtml += '<option value="' + escapeHtml(srcOpt.id) + '" data-unit-cost-cents="' + escapeHtml(srcOpt.costCents) + '" data-source-name="' + escapeHtml(srcOpt.name) + '"' + (defaultSelSourceId === srcOpt.id ? ' selected' : '') + '>' +
            escapeHtml(sTag + srcOpt.name + ' · 单价 ' + formatYuanFromCents(srcOpt.costCents)) +
          '</option>';
        }
        sourceOptsHtml += '<option value="__custom__"' + (defaultSelSourceId === '__custom__' ? ' selected' : '') + '>其他 / 手动填写渠道名称</option>';

        var actualFormHtml =
          '<div class="actual-sourcing-box">' +
            '<div style="font-size:13px;font-weight:700;color:var(--ink);margin-bottom:8px">实际拿货渠道与真实毛利</div>' +
            '<form id="form-order-actual-sourcing" data-order-id="' + escapeHtml(oid) + '" data-order-qty="' + escapeHtml(orderQty) + '" autocomplete="off">' +
              '<div class="form-grid-2">' +
                '<div class="form-row">' +
                  '<label class="field-label" for="oas-source-select">实际拿货渠道</label>' +
                  '<select id="oas-source-select" class="select">' + sourceOptsHtml + '</select>' +
                '</div>' +
                '<div class="form-row">' +
                  '<label class="field-label" for="oas-cost-yuan">实际整单拿货成本（元' + (orderQty > 1 ? '，共 ' + orderQty + ' 份' : '') + '）</label>' +
                  '<input id="oas-cost-yuan" class="input num" type="number" step="0.01" min="0" value="' + escapeHtml(defaultCostYuan) + '" required placeholder="如：92">' +
                '</div>' +
              '</div>' +
              '<div id="oas-custom-wrap" class="form-row' + (defaultSelSourceId === '__custom__' ? '' : ' hidden') + '">' +
                '<label class="field-label" for="oas-custom-name">自定义拿货渠道名称</label>' +
                '<input id="oas-custom-name" class="input" type="text" maxlength="64" value="' + escapeHtml(defaultCustomName) + '" placeholder="如：临时微信卡商">' +
              '</div>' +
              '<div class="form-row">' +
                '<label class="field-label" for="oas-note">拿货备注（选填）</label>' +
                '<input id="oas-note" class="input" type="text" maxlength="300" value="' + escapeHtml(defaultActualNote) + '" placeholder="如：备用渠道临时涨价 2 元">' +
              '</div>' +
              '<button type="submit" id="btn-save-actual-sourcing" class="btn btn-sm btn-primary btn-block">保存实际成本</button>' +
            '</form>' +
          '</div>';

        sections.push(
          '<div class="drawer-section sourcing-order-card" id="order-sourcing-card">' +
            '<h3 class="drawer-section-title">采购渠道与真实毛利 <span class="badge badge-neutral">仅后台可见</span></h3>' +
            tilesHtml +
            basisNoteHtml +
            quickSourcesHtml +
            actualFormHtml +
          '</div>'
        );
      }
    }

    /* 2. Linked Membership / Code */
    if (d.membership) {
      var m = d.membership;
      var mst = memberStatusMeta(m.status);
      if (source === 'site') {
        var codeShown = state.drawerRevealCode ? m.code : (m.maskedCode || m.code);
        sections.push(
          '<div class="drawer-section">' +
            '<h3 class="drawer-section-title">关联主站会员卡密 <span class="badge ' + mst.cls + '">' + escapeHtml(mst.text) + '</span></h3>' +
            '<div class="kv-list">' +
              '<div class="kv-row"><span class="kv-key">激活卡密</span><span class="kv-val">' +
                '<span class="code-chip">' + escapeHtml(codeShown) + '</span> ' +
                '<button type="button" class="btn btn-xs btn-ghost" data-drawer-toggle-code="1">' + (state.drawerRevealCode ? '隐藏' : '明文') + '</button> ' +
                '<button type="button" class="btn btn-xs" data-copy-text="' + escapeHtml(m.code) + '" data-copy-label="完整卡密">复制</button>' +
              '</span></div>' +
              '<div class="kv-row"><span class="kv-key">核销次数</span><span class="kv-val num">' + escapeHtml(m.redeemCount || 0) + ' 次</span></div>' +
              '<div class="kv-row"><span class="kv-key">签发时间</span><span class="kv-val num">' + escapeHtml(formatBeijingTime(m.issuedAt)) + '</span></div>' +
              '<div class="kv-row"><span class="kv-key">到期时间</span><span class="kv-val num">' + escapeHtml(m.expiresAt ? formatBeijingTime(m.expiresAt) : '永久有效') + '</span></div>' +
              (m.revokedAt ? '<div class="kv-row"><span class="kv-key">撤销记录</span><span class="kv-val" style="color:var(--danger)">' + escapeHtml(formatBeijingTime(m.revokedAt)) + (m.revokeReason ? ' · ' + escapeHtml(m.revokeReason) : '') + '</span></div>' : '') +
            '</div>' +
          '</div>'
        );
      } else {
        var dmst = storeMemberStatusMeta(m.membershipStatus || m.status);
        var dmQuota = formatMemberQuotaLabel(m);
        var dMid = m.membershipId || m.orderId || oid;
        var dRawSt = String(m.membershipStatus || m.status || '').toUpperCase();
        var dActBtn = '';
        if (dRawSt === 'ACTIVE') {
          dActBtn = '<button type="button" class="btn btn-xs btn-danger-outline" data-member-status-action="revoked" data-membership-id="' + escapeHtml(dMid) + '" data-member-contact="' + escapeHtml(buyerContact) + '">停权</button>';
        } else if (dRawSt === 'REVOKED') {
          dActBtn = '<button type="button" class="btn btn-xs btn-ok" data-member-status-action="active" data-membership-id="' + escapeHtml(dMid) + '" data-member-contact="' + escapeHtml(buyerContact) + '">恢复权益</button>';
        }
        sections.push(
          '<div class="drawer-section">' +
            '<h3 class="drawer-section-title">关联商店会员权益 <span class="member-actions-row"><span class="badge ' + dmst.cls + '">' + escapeHtml(dmst.text) + '</span>' + dActBtn + '</span></h3>' +
            '<div class="kv-list">' +
              '<div class="kv-row"><span class="kv-key">享权统计</span><span class="kv-val num"><span class="quota-stat-line' + (dmQuota.isFull ? ' is-full' : '') + '">' + escapeHtml(dmQuota.text) + '</span></span></div>' +
              '<div class="kv-row"><span class="kv-key">生效时间</span><span class="kv-val num">' + escapeHtml(formatBeijingTime(m.startsAt)) + '</span></div>' +
              '<div class="kv-row"><span class="kv-key">到期时间</span><span class="kv-val num">' + escapeHtml(formatBeijingTime(m.expiresAt)) + '</span></div>' +
              (m.revokedAt ? '<div class="kv-row"><span class="kv-key">停权记录</span><span class="kv-val" style="color:var(--danger)">' + escapeHtml(formatBeijingTime(m.revokedAt)) + (m.revokeReason ? ' · ' + escapeHtml(m.revokeReason) : '') + '</span></div>' : '') +
            '</div>' +
          '</div>'
        );
      }
    }

    /* 3. Smart Action Forms */
    var actionErrorBox = '<div id="drawer-action-error" class="alert alert-danger hidden" role="alert"></div>';
    var actionParts = [];

    /* 3a. Confirm Paid (store manual PENDING) */
    if (source === 'store' && o.kind === 'manual' && o.status === 'PENDING') {
      actionParts.push(
        '<div class="drawer-section" style="border-color:var(--accent-border)">' +
          '<h3 class="drawer-section-title">确认收款（人工核账）<span class="badge badge-warn">下一步</span></h3>' +
          '<form id="form-confirm-paid" data-order-id="' + escapeHtml(oid) + '">' +
            '<div class="form-grid-2">' +
              '<div class="form-row">' +
                '<label class="field-label" for="cp-amount">实收金额（元）</label>' +
                '<input id="cp-amount" class="input num" type="text" value="' + escapeHtml(formatMoney(o.amount)) + '" required>' +
              '</div>' +
              '<div class="form-row">' +
                '<label class="field-label" for="cp-channel">收款渠道</label>' +
                '<select id="cp-channel" class="select" required>' +
                  '<option value="wechat">微信收款 (wechat)</option>' +
                  '<option value="alipay">支付宝转账 (alipay)</option>' +
                  '<option value="bank">银行卡转账 (bank)</option>' +
                  '<option value="manual">其他人工核款 (manual)</option>' +
                '</select>' +
              '</div>' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="cp-ref">收款流水号 / 凭证号（必填且全库唯一）</label>' +
              '<input id="cp-ref" class="input mono" type="text" placeholder="如：微信/支付宝交易单号或回单号" required>' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="cp-note">核款备注（必填）</label>' +
              '<input id="cp-note" class="input" type="text" value="已核对收款到账" placeholder="输入核款凭据说明" required>' +
            '</div>' +
            '<button type="submit" class="btn btn-primary btn-block">确认收款并进入履约</button>' +
          '</form>' +
        '</div>'
      );
    }

    /* 3b. Start Fulfillment (single-line orders only; multi-line orders fulfill per line above) */
    if (!isMultiOrder && source === 'store' && o.status === 'PAID' &&
        (o.fulfillmentStatus === 'PENDING_FULFILLMENT' || o.fulfillmentStatus === 'WAIT_RESTOCK' || o.fulfillmentStatus === 'UNFULFILLED')) {
      var restockTip = o.fulfillmentStatus === 'WAIT_RESTOCK'
        ? '<div class="alert alert-warn" style="margin-bottom:10px">当前缺货待补，请先在「库存管理」导入 <span class="mono">' + escapeHtml(o.skuId) + '</span> 卡密，再点击开始履约自动分配。<div style="margin-top:8px"><button type="button" class="btn btn-xs" data-jump-restock="' + escapeHtml(o.skuId) + '">前往补货 →</button></div></div>'
        : '';
      actionParts.push(
        '<div class="drawer-section" style="border-color:var(--accent-border)">' +
          '<h3 class="drawer-section-title">开始履约 <span class="badge badge-accent">下一步</span></h3>' +
          restockTip +
          '<form id="form-start-fulfill" data-order-id="' + escapeHtml(oid) + '">' +
            '<div class="form-grid-2">' +
              '<div class="form-row">' +
                '<label class="field-label" for="sf-operator">履约人</label>' +
                '<input id="sf-operator" class="input" type="text" value="值班客服" placeholder="如：值班客服 / 运营A">' +
              '</div>' +
              '<div class="form-row">' +
                '<label class="field-label" for="sf-channel">履约渠道</label>' +
                '<input id="sf-channel" class="input" type="text" value="人工代充" placeholder="如：人工代充 / 微信交付">' +
              '</div>' +
            '</div>' +
            '<div class="form-row">' +
              '<label class="field-label" for="sf-note">补充说明（可选）</label>' +
              '<input id="sf-note" class="input" type="text" placeholder="记录接单安排或账号核对情况">' +
            '</div>' +
            '<button type="submit" class="btn btn-primary btn-block">开始履约（标记为履约中）</button>' +
          '</form>' +
        '</div>'
      );
    }

    /* 3c. Complete Delivery (single-line orders only; multi-line orders fulfill per line above) */
    if (!isMultiOrder && source === 'store' && o.status === 'PAID' && o.fulfillmentStatus === 'IN_PROGRESS') {
      actionParts.push(
        '<div class="drawer-section" style="border-color:var(--ok-border)">' +
          '<h3 class="drawer-section-title">完成发货 <span class="badge badge-ok">下一步</span></h3>' +
          '<form id="form-complete-fulfill" data-order-id="' + escapeHtml(oid) + '">' +
            '<div class="form-row">' +
              '<label class="field-label" for="cf-note">发货回执号 / 卡密交付说明</label>' +
              '<textarea id="cf-note" class="textarea" style="min-height:76px" placeholder="如：官方续费账单已发送至客户邮箱 / 回执单号 RCPT-2026..." required></textarea>' +
            '</div>' +
            '<button type="submit" class="btn btn-ok btn-block">确认完成发货</button>' +
          '</form>' +
        '</div>'
      );
    }

    /* 3c2. Reset Query PIN (store orders) */
    if (source === 'store') {
      actionParts.push(
        '<details class="collapsible-box" id="box-reset-pin">' +
          '<summary class="collapsible-summary"><span>重置买家查单密码</span><span style="font-size:12px;color:var(--muted)">展开 ▾</span></summary>' +
          '<div class="collapsible-inner">' +
            '<form id="form-reset-pin" data-order-id="' + escapeHtml(oid) + '" autocomplete="off">' +
              '<div class="form-grid-2">' +
                '<div class="form-row">' +
                  '<label class="field-label" for="rp-pin">新查单密码（4–6 位字母或数字）</label>' +
                  '<input id="rp-pin" class="input mono" type="text" maxlength="6" placeholder="如：Ab12 或 8899" autocomplete="off" required>' +
                '</div>' +
                '<div class="form-row">' +
                  '<label class="field-label" for="rp-contact">买家邮箱或 QQ 号（可选修正）</label>' +
                  '<input id="rp-contact" class="input" type="text" maxlength="120" value="' + escapeHtml(buyerContact) + '" placeholder="留空则沿用原联系方式">' +
                '</div>' +
              '</div>' +
              '<div class="form-hint" style="margin-bottom:10px">重置后旧密码立即失效，同时清除该买家的查单失败锁定；页面不留存明文密码。</div>' +
              '<button type="submit" class="btn btn-primary btn-block">确认重置查单密码</button>' +
            '</form>' +
          '</div>' +
        '</details>'
      );
    }

    /* 3d. After-sale */
    if (source === 'store' && o.status === 'PAID' && o.fulfillmentStatus !== 'AFTER_SALE' && o.fulfillmentStatus !== 'REVOKED') {
      actionParts.push(
        '<details class="collapsible-box" id="box-after-sale">' +
          '<summary class="collapsible-summary"><span>登记售后工单</span><span style="font-size:12px;color:var(--muted)">展开 ▾</span></summary>' +
          '<div class="collapsible-inner">' +
            '<form id="form-after-sale" data-order-id="' + escapeHtml(oid) + '">' +
              '<div class="form-grid-2">' +
                '<div class="form-row">' +
                  '<label class="field-label" for="as-type">售后类型</label>' +
                  '<select id="as-type" class="select">' +
                    '<option value="补发或换号">补发 / 换号</option>' +
                    '<option value="掉订阅排查">掉订阅排查</option>' +
                    '<option value="金额核对">金额核对</option>' +
                    '<option value="其他售后">其他售后</option>' +
                  '</select>' +
                '</div>' +
                '<div class="form-row">' +
                  '<label class="field-label" for="as-amount">涉及金额（元，可选）</label>' +
                  '<input id="as-amount" class="input num" type="text" placeholder="' + escapeHtml(formatMoney(o.amount)) + '">' +
                '</div>' +
              '</div>' +
              '<div class="form-row">' +
                '<label class="field-label" for="as-reason">售后原因（必填）</label>' +
                '<input id="as-reason" class="input" type="text" placeholder="详细描述客户反馈与处理计划" required>' +
              '</div>' +
              '<button type="submit" class="btn btn-block">提交售后登记</button>' +
              '<div class="form-hint">仅登记售后工单，不会自动退款或撤权。</div>' +
            '</form>' +
          '</div>' +
        '</details>'
      );
    }

    /* 3e. Close Unpaid Order */
    if (o.status === 'PENDING' && (source === 'site' || o.kind === 'manual')) {
      actionParts.push(
        '<details class="collapsible-box" id="box-close-order">' +
          '<summary class="collapsible-summary"><span>关闭未支付订单</span><span style="font-size:12px;color:var(--muted)">展开 ▾</span></summary>' +
          '<div class="collapsible-inner">' +
            '<form id="form-close-order" data-order-id="' + escapeHtml(oid) + '">' +
              '<div class="form-row">' +
                '<label class="field-label" for="cl-reason">关闭原因</label>' +
                '<input id="cl-reason" class="input" type="text" value="超时未支付 / 管理员手动关闭" placeholder="填写关闭原因">' +
              '</div>' +
              '<div class="form-hint" style="margin-bottom:10px">关闭后，该笔订单（总金额 <strong>¥' + escapeHtml(formatMoney(o.amount)) + '</strong>，共 <strong>' + escapeHtml(multiLineCount) + '</strong> 行商品）将标记为已关闭，无法再进行核款或支付。</div>' +
              '<button type="submit" class="btn btn-danger-outline btn-block">确认关闭未支付订单</button>' +
            '</form>' +
          '</div>' +
        '</details>'
      );
    }

    /* 3f. Refund & Revoke */
    var refundableBase = paidAmt !== null ? paidAmt : Number(o.amount || 0);
    var remainingRefundable = Math.max(0, Math.round((refundableBase - refundedAmt) * 100) / 100);
    if ((o.status === 'PAID' || o.status === 'PAID_WAIT_RESTOCK') && remainingRefundable > 0) {
      var last6 = oid.slice(-6).toUpperCase();
      actionParts.push(
        '<details class="danger-box" id="box-refund-order">' +
          '<summary class="danger-summary"><span>退款与撤权（高危操作）</span><span style="font-size:12px">展开确认 ▾</span></summary>' +
          '<div class="danger-inner">' +
            '<div class="alert alert-danger" style="margin-bottom:12px">' +
              '<strong>重要提示：</strong>本单总金额 <strong>¥' + escapeHtml(formatMoney(o.amount)) + '</strong>，共 <strong>' + escapeHtml(multiLineCount) + '</strong> 行商品。全额退款将同步原路退款并自动作废卡密/撤销会员权益' +
              (source === 'store' && o.kind === 'manual' ? '（商店人工单将登记线下退款并撤销商店会员权益）。' : '。') +
            '</div>' +
            '<form id="form-refund-order" data-order-id="' + escapeHtml(oid) + '" data-last6="' + escapeHtml(last6) + '" data-max-refund="' + escapeHtml(formatMoney(remainingRefundable)) + '">' +
              '<div class="form-row">' +
                '<label class="field-label" for="rf-amount">退款金额（元，当前可退 ¥' + escapeHtml(formatMoney(remainingRefundable)) + '）</label>' +
                '<input id="rf-amount" class="input num" type="text" value="' + escapeHtml(formatMoney(remainingRefundable)) + '" required>' +
              '</div>' +
              '<div class="form-row">' +
                '<label class="field-label" for="rf-reason">退款原因（必填）</label>' +
                '<input id="rf-reason" class="input" type="text" placeholder="请填写退款与撤权原因" required>' +
              '</div>' +
              '<div class="form-row">' +
                '<label class="field-label" for="rf-confirm6">二次防误点确认：请输入订单号后 6 位 <span class="code-chip">' + escapeHtml(last6) + '</span></label>' +
                '<input id="rf-confirm6" class="input mono" type="text" maxlength="12" placeholder="输入 ' + escapeHtml(last6) + ' 后解锁按钮" autocomplete="off" required>' +
              '</div>' +
              '<button id="rf-submit-btn" type="submit" class="btn btn-danger btn-block" disabled>确认执行退款与撤权</button>' +
            '</form>' +
          '</div>' +
        '</details>'
      );
    }

    if (actionParts.length > 0) {
      sections.push(actionErrorBox + actionParts.join(''));
    }

    /* 4. Site Refunds History */
    if (source === 'site' && Array.isArray(o.refunds) && o.refunds.length > 0) {
      var rfRows = '';
      for (var r = 0; r < o.refunds.length; r++) {
        var rf = o.refunds[r];
        rfRows +=
          '<div class="kv-row">' +
            '<span class="kv-key mono">' + escapeHtml(rf.outRequestNo || '') + '<br><span class="num" style="font-size:11.5px">' + escapeHtml(formatBeijingTime(rf.createdAt)) + '</span></span>' +
            '<span class="kv-val"><strong class="num" style="color:var(--danger)">¥' + escapeHtml(rf.amount || '') + '</strong> · ' + escapeHtml(rf.status || '') + (rf.reason ? '<br><span style="font-size:12px;color:var(--muted)">' + escapeHtml(rf.reason) + '</span>' : '') + '</span>' +
          '</div>';
      }
      sections.push('<div class="drawer-section"><h3 class="drawer-section-title">退款记录 (' + o.refunds.length + ')</h3><div class="kv-list">' + rfRows + '</div></div>');
    }

    /* 5. Event Timeline */
    var events = Array.isArray(d.events) ? d.events : [];
    if (events.length > 0) {
      var tlHtml = '';
      for (var e = events.length - 1; e >= 0; e--) {
        var ev = events[e];
        var dotCls = '';
        if (ev.action === 'complete' || ev.action === 'confirm_paid' || ev.action === 'membership_granted' || ev.action === 'reset_query_pin') dotCls = 'ok';
        else if (ev.action === 'refund' || ev.action === 'refund_partial' || ev.action === 'after_sale' || ev.action === 'revoke_membership') dotCls = 'danger';
        else if (ev.action === 'voucher_wait_restock' || ev.action === 'wait_restock') dotCls = 'warn';
        var trans = [];
        if (ev.fromStatus || ev.toStatus) trans.push((ev.fromStatus || '—') + ' → ' + (ev.toStatus || '—'));
        if (ev.fromFulfillment || ev.toFulfillment) trans.push((ev.fromFulfillment || '—') + ' → ' + (ev.toFulfillment || '—'));
        tlHtml +=
          '<div class="tl-item">' +
            '<span class="tl-dot ' + dotCls + '"></span>' +
            '<div class="tl-head">' +
              '<span class="tl-action">' + escapeHtml(eventActionLabel(ev.action)) + ' <span style="font-weight:400;color:var(--subtle)">(' + escapeHtml(ev.actor || 'system') + ')</span></span>' +
              '<span class="tl-time num">' + escapeHtml(formatBeijingTime(ev.createdAt)) + '</span>' +
            '</div>' +
            (trans.length ? '<div class="tl-note mono" style="font-size:11.5px">' + escapeHtml(trans.join(' | ')) + '</div>' : '') +
            (ev.note ? '<div class="tl-note">' + escapeHtml(ev.note) + '</div>' : '') +
          '</div>';
      }
      sections.push('<div class="drawer-section"><h3 class="drawer-section-title">事件时间线 (' + events.length + ')</h3><div class="timeline">' + tlHtml + '</div></div>');
    } else if (source === 'site') {
      sections.push('<div class="drawer-section"><h3 class="drawer-section-title">事件时间线</h3><div style="font-size:12.5px;color:var(--muted)">主站 KV 订单状态请以基础信息与关联卡密状态为准。</div></div>');
    }

    $('drawer-body').innerHTML = sections.join('');
    bindDrawerFormEvents();
  }

  function showDrawerActionError(msg) {
    var box = $('drawer-action-error');
    if (box) {
      box.textContent = msg;
      box.classList.remove('hidden');
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    showToast(msg, 'danger');
  }

  function afterWriteSuccess(orderId, toastMsg) {
    showToast(toastMsg, 'ok');
    Promise.all([
      loadOrderDetail(orderId),
      loadOrders(),
      loadSummary(),
      loadMemberships()
    ]);
  }

  function bindDrawerFormEvents() {
    var oasForm = $('form-order-actual-sourcing');
    if (oasForm) {
      var oasSel = $('oas-source-select');
      var oasCustomWrap = $('oas-custom-wrap');
      var oasCostInp = $('oas-cost-yuan');
      var oasQty = Math.max(1, parseInt(oasForm.getAttribute('data-order-qty'), 10) || 1);
      if (oasSel) {
        oasSel.addEventListener('change', function () {
          var val = oasSel.value;
          if (oasCustomWrap) oasCustomWrap.classList.toggle('hidden', val !== '__custom__');
          if (val !== '__custom__' && oasCostInp) {
            var opt = oasSel.options[oasSel.selectedIndex];
            var unitCents = opt ? Number(opt.getAttribute('data-unit-cost-cents') || 0) : 0;
            if (isFinite(unitCents) && unitCents >= 0) {
              oasCostInp.value = String((unitCents * oasQty) / 100);
            }
          }
        });
      }
      oasForm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var orderId = oasForm.getAttribute('data-order-id');
        var selVal = oasSel ? oasSel.value : '__custom__';
        var costRaw = oasCostInp ? String(oasCostInp.value || '').trim() : '';
        var costNum = Number(costRaw);
        if (costRaw === '' || !isFinite(costNum) || costNum < 0) {
          showDrawerActionError('请填写合法的实际拿货成本（元）');
          return;
        }
        var payload = {
          actualCostCents: Math.round(costNum * 100),
          note: $('oas-note') ? $('oas-note').value.trim() : ''
        };
        if (selVal && selVal !== '__custom__') {
          var opt = oasSel.options[oasSel.selectedIndex];
          payload.sourceId = selVal;
          payload.sourceName = opt ? (opt.getAttribute('data-source-name') || '') : '';
        } else {
          var customName = $('oas-custom-name') ? $('oas-custom-name').value.trim() : '';
          if (!customName) {
            showDrawerActionError('请填写实际拿货渠道名称');
            return;
          }
          payload.sourceName = customName;
        }
        var btn = $('btn-save-actual-sourcing');
        btn.disabled = true;
        btn.textContent = '保存实际成本中…';
        apiCall('/api/ai/orders/' + encodeURIComponent(orderId) + '/sourcing-actual', payload, { method: 'POST' }).then(function (res) {
          btn.disabled = false;
          btn.textContent = '保存实际成本';
          if (!res.ok || !res.json || !res.json.ok) {
            showDrawerActionError(res.error || '保存实际成本失败');
            return;
          }
          var savedActual = res.json.actualSourcing;
          var msg = savedActual && savedActual.actualProfitCents !== undefined
            ? ('实际成本已保存，真实净赚毛利 ' + formatYuanFromCents(savedActual.actualProfitCents))
            : '实际拿货成本已保存';
          showToast(msg, 'ok');
          Promise.all([loadOrderDetail(orderId), loadOrders(), loadAiBrief(true)]);
        });
      });
    }

    var lineStartBtns = document.querySelectorAll('[data-line-start]');
    for (var lsi = 0; lsi < lineStartBtns.length; lsi++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          var orderId = btn.getAttribute('data-order-id');
          var lineNo = parseInt(btn.getAttribute('data-line-start'), 10);
          if (!orderId || !isFinite(lineNo) || lineNo < 1) return;
          btn.disabled = true;
          btn.textContent = '处理中…';
          apiCall('/api/admin/orders/fulfill', {
            orderId: orderId,
            lineNo: lineNo,
            action: 'start',
            note: '开始处理第 ' + lineNo + ' 行商品',
            requestId: makeOpId('op_line_start')
          }).then(function (res) {
            btn.disabled = false;
            btn.textContent = '开始处理';
            if (!res.ok) {
              showDrawerActionError(res.error || '更新行状态失败');
              return;
            }
            afterWriteSuccess(orderId, '第 #' + lineNo + ' 行已开始处理');
          });
        });
      })(lineStartBtns[lsi]);
    }

    var lineFulfillForms = document.querySelectorAll('.form-line-fulfill');
    for (var lfi = 0; lfi < lineFulfillForms.length; lfi++) {
      (function (lfForm) {
        lfForm.addEventListener('submit', function (ev) {
          ev.preventDefault();
          var orderId = lfForm.getAttribute('data-order-id');
          var lineNo = parseInt(lfForm.getAttribute('data-line-no'), 10);
          if (!orderId || !isFinite(lineNo) || lineNo < 1) return;
          var codeInp = lfForm.querySelector('.lf-code-input');
          var noteInp = lfForm.querySelector('.lf-note-input');
          var submitBtn = lfForm.querySelector('.lf-submit-btn');
          var codeVal = codeInp ? String(codeInp.value || '').trim() : '';
          var noteVal = noteInp ? String(noteInp.value || '').trim() : '';
          var payload = {
            orderId: orderId,
            lineNo: lineNo,
            action: 'complete',
            note: noteVal || ('第 ' + lineNo + ' 行已交付完成'),
            requestId: makeOpId('op_line_fulfill')
          };
          if (codeVal) payload.deliveryCode = codeVal;
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = '发货中…';
          }
          apiCall('/api/admin/orders/fulfill', payload).then(function (res) {
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.textContent = '确认本行发货';
            }
            if (!res.ok) {
              showDrawerActionError(res.error || '按行发货失败');
              return;
            }
            afterWriteSuccess(orderId, '第 #' + lineNo + ' 行发货成功');
          });
        });
      })(lineFulfillForms[lfi]);
    }

    var cpForm = $('form-confirm-paid');
    if (cpForm) {
      cpForm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var orderId = cpForm.getAttribute('data-order-id');
        var btn = cpForm.querySelector('button[type="submit"]');
        var receivedAmount = $('cp-amount').value.trim();
        var channel = $('cp-channel').value;
        var reference = $('cp-ref').value.trim();
        var note = $('cp-note').value.trim();
        if (!reference || !note) {
          showDrawerActionError('请完整填写收款流水号与核款备注');
          return;
        }
        btn.disabled = true;
        btn.textContent = '提交核款中…';
        apiCall('/api/admin/orders/confirm-paid', {
          orderId: orderId,
          receivedAmount: receivedAmount,
          channel: channel,
          reference: reference,
          note: note,
          requestId: makeOpId('op_confirm')
        }).then(function (res) {
          btn.disabled = false;
          btn.textContent = '确认收款并进入履约';
          if (!res.ok) {
            showDrawerActionError(res.error);
            return;
          }
          afterWriteSuccess(orderId, '确认收款成功，订单已更新');
        });
      });
    }

    var sfForm = $('form-start-fulfill');
    if (sfForm) {
      sfForm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var orderId = sfForm.getAttribute('data-order-id');
        var btn = sfForm.querySelector('button[type="submit"]');
        var op = $('sf-operator').value.trim();
        var ch = $('sf-channel').value.trim();
        var ex = $('sf-note').value.trim();
        var noteParts = [];
        if (op) noteParts.push('履约人：' + op);
        if (ch) noteParts.push('渠道：' + ch);
        if (ex) noteParts.push(ex);
        btn.disabled = true;
        btn.textContent = '正在更新履约状态…';
        apiCall('/api/admin/orders/start', {
          orderId: orderId,
          note: noteParts.join('；') || '开始履约',
          requestId: makeOpId('op_start')
        }).then(function (res) {
          btn.disabled = false;
          btn.textContent = '开始履约（标记为履约中）';
          if (!res.ok) {
            showDrawerActionError(res.error);
            return;
          }
          afterWriteSuccess(orderId, '已开始履约处理');
        });
      });
    }

    var cfForm = $('form-complete-fulfill');
    if (cfForm) {
      cfForm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var orderId = cfForm.getAttribute('data-order-id');
        var btn = cfForm.querySelector('button[type="submit"]');
        var note = $('cf-note').value.trim();
        if (!note) {
          showDrawerActionError('请填写发货回执号或交付说明');
          return;
        }
        btn.disabled = true;
        btn.textContent = '提交发货中…';
        apiCall('/api/admin/orders/complete', {
          orderId: orderId,
          note: note,
          requestId: makeOpId('op_complete')
        }).then(function (res) {
          btn.disabled = false;
          btn.textContent = '确认完成发货';
          if (!res.ok) {
            showDrawerActionError(res.error);
            return;
          }
          afterWriteSuccess(orderId, '发货已完成，订单已办结');
        });
      });
    }

    var rpForm = $('form-reset-pin');
    if (rpForm) {
      rpForm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var orderId = rpForm.getAttribute('data-order-id');
        var btn = rpForm.querySelector('button[type="submit"]');
        var pinInput = $('rp-pin');
        var newPin = (pinInput.value || '').trim();
        var contactVal = ($('rp-contact').value || '').trim();
        if (!/^[A-Za-z0-9]{4,6}$/.test(newPin)) {
          showDrawerActionError('查单密码必须为 4–6 位数字或字母');
          return;
        }
        var payload = { orderId: orderId, newPin: newPin };
        if (contactVal) payload.contact = contactVal;
        btn.disabled = true;
        btn.textContent = '正在重置查单密码…';
        apiCall('/api/admin/orders/reset-pin', payload).then(function (res) {
          btn.disabled = false;
          btn.textContent = '确认重置查单密码';
          pinInput.value = '';
          if (!res.ok || !res.json || !res.json.ok) {
            showDrawerActionError(res.error || '重置查单密码失败');
            return;
          }
          afterWriteSuccess(orderId, '查单密码已重置并立即生效');
        });
      });
    }

    var asForm = $('form-after-sale');
    if (asForm) {
      asForm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var orderId = asForm.getAttribute('data-order-id');
        var btn = asForm.querySelector('button[type="submit"]');
        var type = $('as-type').value;
        var amt = $('as-amount').value.trim();
        var reason = $('as-reason').value.trim();
        if (!reason) {
          showDrawerActionError('请填写售后原因');
          return;
        }
        var note = '[售后类型:' + type + (amt ? ' | 涉及金额:¥' + amt : '') + '] ' + reason;
        btn.disabled = true;
        btn.textContent = '登记售后中…';
        apiCall('/api/admin/orders/after-sale', {
          orderId: orderId,
          note: note,
          requestId: makeOpId('op_aftersale')
        }).then(function (res) {
          btn.disabled = false;
          btn.textContent = '提交售后登记';
          if (!res.ok) {
            showDrawerActionError(res.error);
            return;
          }
          afterWriteSuccess(orderId, '售后工单已登记（未退款/未撤权）');
        });
      });
    }

    var clForm = $('form-close-order');
    if (clForm) {
      clForm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var orderId = clForm.getAttribute('data-order-id');
        var btn = clForm.querySelector('button[type="submit"]');
        var reason = $('cl-reason').value.trim();
        btn.disabled = true;
        btn.textContent = '正在关闭订单…';
        apiCall('/api/admin/orders/close', {
          orderNo: orderId,
          reason: reason
        }).then(function (res) {
          btn.disabled = false;
          btn.textContent = '确认关闭未支付订单';
          if (!res.ok) {
            showDrawerActionError(res.error);
            return;
          }
          afterWriteSuccess(orderId, '未支付订单已关闭');
        });
      });
    }

    var rfForm = $('form-refund-order');
    if (rfForm) {
      var confirmInp = $('rf-confirm6');
      var submitBtn = $('rf-submit-btn');
      var expectedLast6 = (rfForm.getAttribute('data-last6') || '').toUpperCase();
      var syncRefundLock = function () {
        var typed = (confirmInp.value || '').trim().toUpperCase();
        submitBtn.disabled = typed !== expectedLast6;
      };
      confirmInp.addEventListener('input', syncRefundLock);
      syncRefundLock();

      rfForm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var orderId = rfForm.getAttribute('data-order-id');
        var typed = (confirmInp.value || '').trim().toUpperCase();
        if (typed !== expectedLast6) {
          showDrawerActionError('二次确认不通过：请输入订单号后 6 位 ' + expectedLast6);
          return;
        }
        var refundAmount = $('rf-amount').value.trim();
        var reason = $('rf-reason').value.trim();
        if (!reason) {
          showDrawerActionError('请填写退款原因');
          return;
        }
        submitBtn.disabled = true;
        submitBtn.textContent = '正在执行退款与撤权…';
        apiCall('/api/admin/orders/refund', {
          orderNo: orderId,
          refundAmount: refundAmount,
          reason: reason,
          outRequestNo: makeOpId('RF')
        }).then(function (res) {
          submitBtn.disabled = false;
          submitBtn.textContent = '确认执行退款与撤权';
          if (!res.ok) {
            syncRefundLock();
            showDrawerActionError(res.error);
            return;
          }
          var msg = (res.json && res.json.status === 'REFUNDED')
            ? '全额退款成功，已同步作废卡密/撤销会员权益'
            : '部分退款登记成功';
          afterWriteSuccess(orderId, msg);
        });
      });
    }
  }

  /* ==================== Event Bindings ==================== */
  $('toggle-token-vis').addEventListener('click', function () {
    var inp = $('auth-token-input');
    var show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    $('eye-icon-show').classList.toggle('hidden', show);
    $('eye-icon-hide').classList.toggle('hidden', !show);
  });

  $('auth-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var token = ($('auth-token-input').value || '').trim();
    if (!token) {
      $('auth-error').textContent = '请输入管理员口令';
      $('auth-error').classList.remove('hidden');
      return;
    }
    var checked = document.querySelector('input[name="token-persist"]:checked');
    var persist = checked ? checked.value : 'session';
    verifyAndEnter(token, persist, false);
  });

  $('btn-refresh').addEventListener('click', function () {
    refreshAllData(false);
  });

  $('btn-logout').addEventListener('click', function () {
    clearAllCredentials();
    showAuthView('');
    showToast('已安全退出登录，本地凭证已清除', 'ok');
  });

  /* Quick search on Overview */
  $('quick-search-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var q = ($('quick-search-input').value || '').trim();
    state.orderFilter.source = 'all';
    state.orderFilter.status = '';
    state.orderFilter.search = q;
    setActiveTab('orders');
    loadOrders();
  });

  /* Order Search */
  var orderSearchTimer = null;
  $('order-search-input').addEventListener('input', function (ev) {
    state.orderFilter.search = ev.target.value.trim();
    $('order-search-clear').classList.toggle('hidden', !state.orderFilter.search);
    clearTimeout(orderSearchTimer);
    orderSearchTimer = setTimeout(function () { loadOrders(); }, 280);
  });
  $('order-search-input').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      clearTimeout(orderSearchTimer);
      state.orderFilter.search = ev.target.value.trim();
      loadOrders();
    }
  });
  $('order-search-clear').addEventListener('click', function () {
    $('order-search-input').value = '';
    state.orderFilter.search = '';
    loadOrders();
  });
  $('orders-reset-btn').addEventListener('click', function () {
    state.orderFilter = { source: 'all', status: '', search: '' };
    $('order-search-input').value = '';
    loadOrders();
  });

  /* Product Search & New */
  $('product-search-input').addEventListener('input', function (ev) {
    state.productFilter.search = ev.target.value.trim();
    renderProducts();
  });
  $('product-search-clear').addEventListener('click', function () {
    $('product-search-input').value = '';
    state.productFilter.search = '';
    renderProducts();
  });
  $('btn-new-product').addEventListener('click', function () {
    openProductDrawer('');
  });

  /* Coupon Search & New */
  $('coupon-search-input').addEventListener('input', function (ev) {
    state.couponFilter.search = ev.target.value.trim();
    renderCoupons();
  });
  $('coupon-search-clear').addEventListener('click', function () {
    $('coupon-search-input').value = '';
    state.couponFilter.search = '';
    renderCoupons();
  });
  $('btn-new-coupon').addEventListener('click', function () {
    openCouponDrawer('');
  });

  /* Tutorials Search / Refresh / New */
  $('tutorial-search-input').addEventListener('input', function (ev) {
    state.tutorialFilter.search = ev.target.value.trim();
    renderTutorials();
  });
  $('tutorial-search-clear').addEventListener('click', function () {
    $('tutorial-search-input').value = '';
    state.tutorialFilter.search = '';
    renderTutorials();
  });
  $('btn-refresh-tutorials').addEventListener('click', function () {
    var btn = $('btn-refresh-tutorials');
    btn.disabled = true;
    loadTutorials(false).then(function () {
      btn.disabled = false;
      if (state.tutorialsLoaded) showToast('教程列表已刷新', 'ok');
    });
  });
  $('btn-new-tutorial').addEventListener('click', function () {
    openTutorialDrawer('');
  });

  /* Tutorial Delete Confirm Modal */
  $('td-close-btn').addEventListener('click', closeTutorialDeleteModal);
  $('td-cancel-btn').addEventListener('click', closeTutorialDeleteModal);
  $('tutorial-delete-modal').addEventListener('click', function (ev) {
    if (ev.target === $('tutorial-delete-modal')) closeTutorialDeleteModal();
  });
  $('td-delete-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var ctx = state.tutorialDeleteModal;
    if (!ctx.open || !ctx.slug) return;
    var btn = $('td-confirm-btn');
    var errBox = $('td-modal-error');
    errBox.classList.add('hidden');
    errBox.textContent = '';
    btn.disabled = true;
    btn.textContent = '删除中…';
    apiCall('/api/admin/tutorials/delete', { slug: ctx.slug }).then(function (res) {
      btn.disabled = false;
      btn.textContent = '确认删除';
      if (!res.ok || !res.json || res.json.ok === false) {
        errBox.textContent = res.error || '删除教程失败';
        errBox.classList.remove('hidden');
        showToast(res.error || '删除教程失败', 'danger');
        return;
      }
      closeTutorialDeleteModal();
      showToast('教程已删除', 'ok');
      loadTutorials(true);
    });
  });

  /* Promo & Terms Settings Form */
  $('set-terms-content').addEventListener('input', updateTermsCharCounter);
  $('btn-reload-settings').addEventListener('click', function () {
    loadSettings().then(function () { showToast('已重新加载最新设置', 'ok'); });
  });
  $('settings-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var btn = $('btn-save-settings');
    var monthlyRaw = String($('set-member-monthly-limit').value || '').trim();
    var annualRaw = String($('set-member-annual-limit').value || '').trim();
    var monthlyLimit = Number(monthlyRaw);
    var annualLimit = Number(annualRaw);
    if (!monthlyRaw || !isFinite(monthlyLimit) || Math.floor(monthlyLimit) !== monthlyLimit || monthlyLimit < 0 || monthlyLimit > 10000) {
      showToast('每月限享单数必须为 0–10000 的整数（0 表示不限）', 'danger');
      $('set-member-monthly-limit').focus();
      return;
    }
    if (!annualRaw || !isFinite(annualLimit) || Math.floor(annualLimit) !== annualLimit || annualLimit < 0 || annualLimit > 10000) {
      showToast('全年上限单数必须为 0–10000 的整数（0 表示不限）', 'danger');
      $('set-member-annual-limit').focus();
      return;
    }
    var payload = {
      settings: {
        promoBanner: {
          enabled: $('set-banner-enabled').checked,
          text: $('set-banner-text').value.trim(),
          endsAt: localDatetimeToIso($('set-banner-ends').value),
          ctaText: $('set-banner-cta-text').value.trim(),
          ctaSku: $('set-banner-cta-sku').value.trim()
        },
        showSoldCount: $('set-show-sold').checked,
        showLowStockBadge: $('set-show-low-stock').checked,
        contactWechat: $('set-contact-wechat').value.trim(),
        afterSaleNotice: $('set-after-sale').value.trim(),
        memberMonthlyOrderLimit: monthlyLimit,
        memberAnnualOrderLimit: annualLimit,
        termsTitle: $('set-terms-title').value.trim(),
        termsContent: $('set-terms-content').value
      }
    };
    btn.disabled = true;
    btn.textContent = '正在保存…';
    apiCall('/api/admin/settings', payload, { method: 'PUT' }).then(function (res) {
      btn.disabled = false;
      btn.textContent = '保存全部促销与说明设置';
      if (!res.ok || !res.json || !res.json.ok) {
        showToast(res.error || '保存设置失败', 'danger');
        return;
      }
      state.settings = res.json.settings;
      renderSettingsForm();
      loadMemberships();
      showToast('促销与说明设置已保存生效', 'ok');
    });
  });

  /* Feishu Notify Config & Test Form */
  $('feishu-notify-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    showFeishuFeedback('', '');
    var btn = $('btn-feishu-save');
    var payload = {
      enabled: $('fn-enabled').checked,
      notifyOnPaid: $('fn-notify-paid').checked,
      notifyOnManualOrder: $('fn-notify-manual').checked,
      notifyOnLowStock: $('fn-notify-low-stock').checked,
      notifyOnAiHeartbeat: $('fn-notify-ai-heartbeat') ? $('fn-notify-ai-heartbeat').checked : true
    };
    var rawUrl = ($('fn-webhook-url').value || '').trim();
    if (rawUrl) payload.webhookUrl = rawUrl;
    var rawSecret = ($('fn-signing-secret').value || '').trim();
    if (rawSecret) payload.signingSecret = rawSecret;

    btn.disabled = true;
    btn.textContent = '正在保存…';
    apiCall('/api/admin/notify/config', payload, { method: 'PUT' }).then(function (res) {
      btn.disabled = false;
      btn.textContent = '保存推送配置';
      if (!res.ok || !res.json || !res.json.ok) {
        var msg = res.error || '保存飞书推送配置失败';
        showFeishuFeedback(msg, 'danger');
        showToast(msg, 'danger');
        return;
      }
      $('fn-webhook-url').value = '';
      $('fn-signing-secret').value = '';
      state.feishuConfig = res.json.config;
      renderFeishuSection();
      showFeishuFeedback('飞书推送配置已保存生效。', 'ok');
      showToast('飞书推送配置已保存', 'ok');
      loadFeishuConfig();
    });
  });

  $('btn-feishu-test').addEventListener('click', function () {
    showFeishuFeedback('', '');
    var btn = $('btn-feishu-test');
    btn.disabled = true;
    btn.textContent = '正在发送测试推送…';
    apiCall('/api/admin/notify/test', {}, { method: 'POST' }).then(function (res) {
      btn.disabled = false;
      btn.textContent = '发送测试推送';
      if (res.ok && res.json && res.json.ok) {
        var statusTxt = res.json.httpStatus ? ('HTTP ' + res.json.httpStatus) : 'HTTP 200';
        var msTxt = res.json.latencyMs !== undefined ? (' · 耗时 ' + res.json.latencyMs + ' ms') : '';
        var okMsg = '测试推送已发送成功（' + statusTxt + msTxt + '），请查看飞书群通知。';
        showFeishuFeedback(okMsg, 'ok');
        showToast('飞书测试推送发送成功', 'ok');
      } else {
        var failMsg = res.error || '测试推送发送失败';
        showFeishuFeedback(failMsg, 'danger');
        showToast(failMsg, 'danger');
      }
      loadFeishuConfig();
    });
  });

  $('btn-feishu-clear-webhook').addEventListener('click', function () {
    showFeishuFeedback('', '');
    var btn = $('btn-feishu-clear-webhook');
    btn.disabled = true;
    apiCall('/api/admin/notify/config', { clearWebhook: true }, { method: 'PUT' }).then(function (res) {
      btn.disabled = false;
      if (!res.ok || !res.json || !res.json.ok) {
        var msg = res.error || '清除 Webhook 地址失败';
        showFeishuFeedback(msg, 'danger');
        showToast(msg, 'danger');
        return;
      }
      $('fn-webhook-url').value = '';
      state.feishuConfig = res.json.config;
      renderFeishuSection();
      showFeishuFeedback('已清除后台保存的飞书 Webhook 地址。', 'warn');
      showToast('已清除 Webhook 地址', 'ok');
    });
  });

  $('btn-feishu-clear-secret').addEventListener('click', function () {
    showFeishuFeedback('', '');
    var btn = $('btn-feishu-clear-secret');
    btn.disabled = true;
    apiCall('/api/admin/notify/config', { clearSigningSecret: true }, { method: 'PUT' }).then(function (res) {
      btn.disabled = false;
      if (!res.ok || !res.json || !res.json.ok) {
        var msg = res.error || '清除加签密钥失败';
        showFeishuFeedback(msg, 'danger');
        showToast(msg, 'danger');
        return;
      }
      $('fn-signing-secret').value = '';
      state.feishuConfig = res.json.config;
      renderFeishuSection();
      showFeishuFeedback('已清除安全加签密钥。', 'warn');
      showToast('已清除加签密钥', 'ok');
    });
  });

  $('btn-feishu-refresh-logs').addEventListener('click', function () {
    var btn = $('btn-feishu-refresh-logs');
    btn.disabled = true;
    loadFeishuConfig().then(function () {
      btn.disabled = false;
      showToast('推送记录已刷新', 'ok');
    });
  });

  /* Membership Status Confirm Modal */
  function openMemberStatusModal(membershipId, targetStatus, contact) {
    if (!membershipId || (targetStatus !== 'revoked' && targetStatus !== 'active')) return;
    state.memberStatusModal = {
      open: true,
      membershipId: membershipId,
      targetStatus: targetStatus,
      contact: contact || ''
    };
    var isRevoke = targetStatus === 'revoked';
    $('ms-modal-title').textContent = isRevoke ? '停权商店会员' : '恢复商店会员权益';
    $('ms-modal-target').innerHTML =
      '<div>会员编号：<strong class="mono">' + escapeHtml(membershipId) + '</strong></div>' +
      (contact ? '<div style="margin-top:3px">联系方式：' + escapeHtml(contact) + '</div>' : '') +
      '<div style="margin-top:4px;color:' + (isRevoke ? 'var(--danger)' : 'var(--ok)') + '">' +
        (isRevoke ? '停权后前台将立即不再享受会员专享价，按非会员价结算。' : '恢复后在有效期内将立即恢复全店会员专享价。') +
      '</div>';
    $('ms-reason').value = '';
    $('ms-reason').placeholder = isRevoke ? '选填停权原因，如：共享账号' : '选填恢复原因，如：已核实本人自用';
    $('ms-modal-error').classList.add('hidden');
    $('ms-modal-error').textContent = '';
    var confirmBtn = $('ms-confirm-btn');
    confirmBtn.disabled = false;
    confirmBtn.textContent = isRevoke ? '确认停权' : '确认恢复权益';
    confirmBtn.className = 'btn btn-sm ' + (isRevoke ? 'btn-danger' : 'btn-ok');
    $('member-status-modal').classList.remove('hidden');
    setTimeout(function () { $('ms-reason').focus(); }, 60);
  }

  function closeMemberStatusModal() {
    state.memberStatusModal = { open: false, membershipId: '', targetStatus: '', contact: '' };
    var el = $('member-status-modal');
    if (el) el.classList.add('hidden');
  }

  $('ms-close-btn').addEventListener('click', closeMemberStatusModal);
  $('ms-cancel-btn').addEventListener('click', closeMemberStatusModal);
  $('member-status-modal').addEventListener('click', function (ev) {
    if (ev.target === $('member-status-modal')) closeMemberStatusModal();
  });
  $('ms-status-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var ctx = state.memberStatusModal;
    if (!ctx.open || !ctx.membershipId) return;
    var isRevoke = ctx.targetStatus === 'revoked';
    var reason = ($('ms-reason').value || '').trim();
    var btn = $('ms-confirm-btn');
    var errBox = $('ms-modal-error');
    errBox.classList.add('hidden');
    errBox.textContent = '';
    btn.disabled = true;
    btn.textContent = isRevoke ? '停权处理中…' : '恢复处理中…';
    apiCall(
      '/api/store/admin/memberships/' + encodeURIComponent(ctx.membershipId) + '/status',
      { status: ctx.targetStatus, reason: reason },
      { method: 'POST' }
    ).then(function (res) {
      btn.disabled = false;
      btn.textContent = isRevoke ? '确认停权' : '确认恢复权益';
      if (!res.ok || !res.json || !res.json.ok) {
        errBox.textContent = res.error || '操作失败，请稍后重试';
        errBox.classList.remove('hidden');
        showToast(res.error || '更新会员状态失败', 'danger');
        return;
      }
      var orderToRefresh = state.drawerMode === 'order' ? state.drawerOrderId : '';
      closeMemberStatusModal();
      showToast(isRevoke ? '已停权该商店会员，前台立即生效' : '已恢复该商店会员权益', 'ok');
      loadMemberships();
      loadSummary();
      if (orderToRefresh) loadOrderDetail(orderToRefresh);
    });
  });

  /* Member Search */
  var memberSearchTimer = null;
  $('member-search-input').addEventListener('input', function (ev) {
    state.memberFilter.search = ev.target.value.trim();
    $('member-search-clear').classList.toggle('hidden', !state.memberFilter.search);
    clearTimeout(memberSearchTimer);
    memberSearchTimer = setTimeout(function () { loadMemberships(); }, 280);
  });
  $('member-search-clear').addEventListener('click', function () {
    $('member-search-input').value = '';
    state.memberFilter.search = '';
    loadMemberships();
  });

  /* Stock Import */
  $('stock-codes-input').addEventListener('input', updateStockCounter);
  $('stock-import-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var skuId = $('stock-sku-select').value;
    var parsed = parseStockInputLines($('stock-codes-input').value);
    if (!skuId) {
      showToast('请先选择目标 SKU', 'warn');
      return;
    }
    if (parsed.codes.length === 0) {
      showToast('请至少输入一条有效卡密', 'warn');
      return;
    }
    var btn = $('stock-import-submit');
    btn.disabled = true;
    btn.textContent = '正在导入…';
    apiCall('/api/admin/stock/import', { skuId: skuId, codes: parsed.codes }).then(function (res) {
      btn.disabled = false;
      btn.textContent = '确认批量导入';
      if (!res.ok || !res.json) {
        showToast(res.error || '导入失败', 'danger');
        return;
      }
      var added = Number(res.json.added) || 0;
      var dups = Number(res.json.duplicates) || 0;
      var total = Number(res.json.total) || 0;
      $('stock-codes-input').value = '';
      updateStockCounter();
      showToast('导入成功：新增 ' + added + ' 条' + (dups > 0 ? '，跳过重复 ' + dups + ' 条' : '') + '，当前共 ' + total + ' 条', 'ok');
      loadSummary();
      loadProducts();
    });
  });

  /* ==================== AI Operations Center ==================== */
  function updateAiPendingBadges() {
    var count = (state.aiBrief && Number(state.aiBrief.pendingApprovalsCount)) || 0;
    var dBadge = $('desktop-ai-badge');
    var mBadge = $('mobile-ai-badge');
    [dBadge, mBadge].forEach(function (el) {
      if (!el) return;
      if (count > 0) {
        el.textContent = count > 99 ? '99+' : String(count);
        el.classList.remove('hidden');
      } else {
        el.classList.add('hidden');
      }
    });
  }

  function showAiSchemaAlert(msg) {
    var box = $('ai-ops-schema-alert');
    if (!box) return;
    if (!msg) {
      box.classList.add('hidden');
      box.textContent = '';
      return;
    }
    box.textContent = msg;
    box.classList.remove('hidden');
  }

  function loadAiBrief(silent) {
    return apiCall('/api/ai/brief', undefined, { method: 'GET' }).then(function (res) {
      if (!res.ok || !res.json) {
        if (res.code === 'OPS_SCHEMA_NOT_READY') {
          state.aiOpsSchemaNotReady = true;
          showAiSchemaAlert('数据库尚未应用 0009 迁移（store_sku_sources / store_ai_approvals 等），请先应用 0009 迁移后再启用 AI 运营中心。');
          return;
        }
        if (!silent && res.status !== 401 && res.status !== 429) {
          showToast(res.error || '加载 AI 经营简报失败', 'danger');
        }
        return;
      }
      state.aiOpsSchemaNotReady = false;
      showAiSchemaAlert('');
      state.aiBrief = res.json;
      updateAiPendingBadges();
      renderAiBrief();
    });
  }

  function loadAiApprovals(silent) {
    var st = state.aiApprovalFilter || 'pending';
    return apiCall('/api/admin/ai/approvals?status=' + encodeURIComponent(st), undefined, { method: 'GET' }).then(function (res) {
      if (!res.ok || !res.json) {
        if (!silent && res.code !== 'OPS_SCHEMA_NOT_READY' && res.status !== 401 && res.status !== 429) {
          showToast(res.error || '加载待审批提案失败', 'danger');
        }
        return;
      }
      state.aiApprovals = Array.isArray(res.json.approvals) ? res.json.approvals : [];
      renderAiApprovals();
    });
  }

  var SCOPED_TOKEN_ORDER = ['patrol', 'proposer', 'executor'];
  var SCOPED_TOKEN_META = {
    patrol: {
      scope: 'patrol',
      label: '巡检只读',
      envHint: 'STORE_AI_PATROL_TOKEN',
      desc: '仅允许只读查询、心跳上报与只读巡检，禁止任何写操作与提交提案。'
    },
    proposer: {
      scope: 'proposer',
      label: '提案员',
      envHint: 'STORE_AI_PROPOSER_TOKEN',
      desc: '允许只读查询、dryRun 预览与提交审批提案，禁止直接写库与执行提案。'
    },
    executor: {
      scope: 'executor',
      label: '执行员',
      envHint: 'STORE_AI_EXECUTOR_TOKEN',
      desc: '仅允许只读查询、心跳上报与执行老板已批准提案，禁止直接写库与提交提案。'
    }
  };

  function showAiScopedTokenAlert(msg) {
    var box = $('ai-scoped-token-alert');
    if (!box) return;
    if (!msg) {
      box.classList.add('hidden');
      box.textContent = '';
      return;
    }
    box.textContent = msg;
    box.classList.remove('hidden');
  }

  function loadLegacyAiTokenStatus(silent) {
    return apiCall('/api/admin/ai/token/status', undefined, { method: 'GET' }).then(function (res) {
      if (!res.ok || !res.json) {
        if (!silent && res.code !== 'OPS_SCHEMA_NOT_READY' && res.status !== 401 && res.status !== 429) {
          showToast(res.error || '加载 AI 令牌状态失败', 'danger');
        }
        return;
      }
      state.aiTokenStatus = res.json;
      renderAiTokenStatus();
    });
  }

  function loadAiTokenStatus(silent) {
    return apiCall('/api/admin/ai/scoped-tokens', undefined, { method: 'GET' }).then(function (res) {
      if (!res.ok || !res.json) {
        if (res.status === 404) {
          state.aiScopedTokens = null;
          state.aiScopedTokensError = '当前后端尚未提供 /api/admin/ai/scoped-tokens 接口，暂仅展示旧通用令牌状态。';
          state.aiScopedTokensSchemaNotReady = false;
          renderAiScopedTokens();
          return loadLegacyAiTokenStatus(silent);
        }
        if (res.code === 'OPS_SCHEMA_NOT_READY') {
          state.aiScopedTokens = null;
          state.aiScopedTokensSchemaNotReady = true;
          state.aiScopedTokensError = '数据库尚未应用 0013 迁移（ai_scoped_tokens），请先执行 0013 迁移后再签发分级令牌。';
          renderAiScopedTokens();
          return;
        }
        if (!silent && res.status !== 401 && res.status !== 429) {
          showToast(res.error || '加载分级令牌状态失败', 'danger');
        }
        return;
      }
      state.aiScopedTokensSchemaNotReady = false;
      state.aiScopedTokensError = '';
      state.aiScopedTokens = res.json.tokens && typeof res.json.tokens === 'object' ? res.json.tokens : null;
      state.aiTokenStatus = res.json.legacy && typeof res.json.legacy === 'object' ? res.json.legacy : null;
      renderAiScopedTokens();
      renderAiTokenStatus();
    });
  }

  function loadAiAuditLogs(silent) {
    return apiCall('/api/admin/ai/audit-logs', undefined, { method: 'GET' }).then(function (res) {
      if (!res.ok || !res.json) {
        if (!silent && res.code !== 'OPS_SCHEMA_NOT_READY' && res.status !== 401 && res.status !== 429) {
          showToast(res.error || '加载审计账本失败', 'danger');
        }
        return;
      }
      state.aiAuditLogs = Array.isArray(res.json.logs) ? res.json.logs : [];
      renderAiAuditLogs();
    });
  }

  function loadAiHeartbeats(silent) {
    return apiCall('/api/admin/ai/heartbeats', undefined, { method: 'GET' }).then(function (res) {
      if (!res.ok || !res.json) {
        if (res.code === 'STORE_SCHEMA_NOT_READY' || res.code === 'OPS_SCHEMA_NOT_READY') {
          state.aiHeartbeatSchemaNotReady = true;
          state.aiHeartbeats = [];
          state.aiHeartbeatSummary = { total: 0, online: 0, timedOut: 0 };
          renderAiHeartbeats();
          return;
        }
        if (!silent && res.status !== 401 && res.status !== 429) {
          showToast(res.error || '加载云端店长心跳失败', 'danger');
        }
        return;
      }
      state.aiHeartbeatSchemaNotReady = false;
      var list = Array.isArray(res.json.heartbeats)
        ? res.json.heartbeats
        : (Array.isArray(res.json.items) ? res.json.items : []);
      state.aiHeartbeats = list;
      state.aiHeartbeatSummary = {
        total: res.json.total !== undefined ? Number(res.json.total) || list.length : list.length,
        online: res.json.online !== undefined ? Number(res.json.online) || 0 : list.filter(function (x) { return !!x.online; }).length,
        timedOut: res.json.timedOut !== undefined ? Number(res.json.timedOut) || 0 : list.filter(function (x) { return !!x.timedOut; }).length
      };
      renderAiHeartbeats();
    });
  }

  function heartbeatStatusMeta(item) {
    if (item.timedOut) return { text: '已超时 / 离线', cls: 'badge-danger' };
    var st = String(item.status || 'online');
    if (st === 'error') return { text: '运行异常', cls: 'badge-danger' };
    if (st === 'degraded') return { text: '在线 · 降级', cls: 'badge-warn' };
    if (st === 'maintenance') return { text: '维护中', cls: 'badge-info' };
    if (item.online) return { text: '在线', cls: 'badge-ok' };
    return { text: '离线', cls: 'badge-neutral' };
  }

  function renderAiHeartbeats() {
    var badgesEl = $('ai-heartbeat-summary-badges');
    var listEl = $('ai-heartbeat-list');
    if (!badgesEl || !listEl) return;
    if (state.aiHeartbeatSchemaNotReady) {
      badgesEl.innerHTML = '<span class="badge badge-warn">待迁移 0011</span>';
      listEl.innerHTML = '<div class="empty-state" style="padding:18px 14px;grid-column:1 / -1"><div class="empty-title" style="font-size:13.5px">心跳表尚未就绪</div><div style="font-size:12.5px">请先应用 0011_inventory_mode_and_heartbeat.sql 迁移后再查看云端店长心跳。</div></div>';
      return;
    }
    var items = Array.isArray(state.aiHeartbeats) ? state.aiHeartbeats : [];
    var sum = state.aiHeartbeatSummary || { total: 0, online: 0, timedOut: 0 };
    badgesEl.innerHTML =
      '<span class="badge badge-neutral num">共 ' + escapeHtml(sum.total) + '</span>' +
      '<span class="badge ' + (sum.online > 0 ? 'badge-ok' : 'badge-neutral') + ' num">在线 ' + escapeHtml(sum.online) + '</span>' +
      '<span class="badge ' + (sum.timedOut > 0 ? 'badge-danger' : 'badge-ok') + ' num">超时 ' + escapeHtml(sum.timedOut) + '</span>';

    if (items.length === 0) {
      listEl.innerHTML = '<div class="empty-state" style="padding:18px 14px;grid-column:1 / -1"><div class="empty-title" style="font-size:13.5px">暂无云端店长心跳记录</div><div style="font-size:12.5px">云端 AI 店长首次调用心跳上报接口后，将在此实时显示在线状态与超时告警。</div></div>';
      return;
    }

    var html = '';
    for (var i = 0; i < items.length; i++) {
      var hb = items[i];
      var sm = heartbeatStatusMeta(hb);
      var cardCls = 'ai-heartbeat-item' + (hb.timedOut ? ' is-timeout' : (hb.online ? ' is-online' : ''));
      var alertBadge = hb.alertEnabled
        ? '<span class="badge badge-info">掉线告警已开</span>'
        : '<span class="badge badge-neutral">掉线告警已关</span>';
      var offlineTxt = hb.offlineMinutes !== undefined && hb.offlineMinutes !== null
        ? (hb.timedOut ? ('已离线 ' + hb.offlineMinutes + ' 分钟') : ('距上次 ' + hb.offlineMinutes + ' 分钟'))
        : '';
      html +=
        '<article class="' + cardCls + '" data-heartbeat-actor="' + escapeHtml(hb.actor || '') + '" data-heartbeat-state="' + (hb.timedOut ? 'timed_out' : (hb.online ? 'online' : 'offline')) + '">' +
          '<div class="ai-heartbeat-head">' +
            '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
              '<span class="code-chip">' + escapeHtml(hb.actor || 'unknown') + '</span>' +
              '<span class="badge ' + sm.cls + '"><span class="badge-dot"></span>' + escapeHtml(sm.text) + '</span>' +
              alertBadge +
            '</div>' +
            '<span class="num" style="font-size:11.5px;color:var(--subtle)">' + escapeHtml(hb.lastHeartbeatAt ? formatBeijingTime(hb.lastHeartbeatAt) : '—') + '</span>' +
          '</div>' +
          (hb.summary ? '<div class="ai-heartbeat-summary">' + escapeHtml(hb.summary) + '</div>' : '') +
          '<div class="ai-heartbeat-meta num">' +
            (offlineTxt ? '<span>' + escapeHtml(offlineTxt) + '</span>' : '') +
            '<span>超时阈值 ' + escapeHtml(hb.timeoutMinutes !== undefined ? hb.timeoutMinutes : 90) + ' 分钟</span>' +
            '<span>原始状态 ' + escapeHtml(hb.status || 'online') + '</span>' +
          '</div>' +
          (hb.alerted
            ? '<div class="ai-heartbeat-alert-line">已触发飞书掉线告警' +
                (hb.alertedAt ? ('（' + escapeHtml(formatBeijingTime(hb.alertedAt)) + '）') : '') +
                (hb.alertReason ? (' · ' + escapeHtml(hb.alertReason)) : '') +
              '</div>'
            : '') +
        '</article>';
    }
    listEl.innerHTML = html;
  }

  function loadAiOpsAll() {
    return Promise.all([
      loadAiBrief(false),
      loadAiHeartbeats(true),
      loadAiApprovals(true),
      loadAiTokenStatus(true),
      loadAiAuditLogs(true)
    ]);
  }

  function formatOptionalProfit(cents) {
    if (cents === null || cents === undefined || !isFinite(Number(cents))) return '—';
    return formatYuanFromCents(cents);
  }

  function renderAiCheckResultBox() {
    var box = $('ai-check-result-box');
    if (!box) return;
    var r = state.aiLastCheckResult;
    if (!r) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    var checks = Array.isArray(r.checks) ? r.checks : [];
    var okCnt = checks.filter(function (c) { return c.lastCheckStatus === 'ok'; }).length;
    var oosCnt = checks.filter(function (c) { return c.lastCheckStatus === 'out_of_stock'; }).length;
    var blkCnt = checks.filter(function (c) { return c.lastCheckStatus === 'challenge_blocked'; }).length;
    var errCnt = checks.filter(function (c) { return c.lastCheckStatus === 'error'; }).length;
    var detailRows = '';
    for (var i = 0; i < checks.length; i++) {
      var c = checks[i];
      var cm = sourceCheckMeta(c.lastCheckStatus);
      detailRows +=
        '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;margin-top:4px">' +
          '<span class="code-chip">' + escapeHtml(c.skuId) + '</span>' +
          '<span class="badge ' + cm.cls + '">' + escapeHtml(cm.text) + '</span>' +
          (c.costCents !== undefined ? '<span class="num">进价 ' + escapeHtml(formatYuanFromCents(c.costCents)) + '</span>' : '') +
          (c.lastCheckMessage ? '<span style="color:var(--muted)">' + escapeHtml(c.lastCheckMessage) + '</span>' : '') +
        '</div>';
    }
    box.classList.remove('hidden');
    box.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">' +
        '<div style="font-size:13.5px;font-weight:700;color:var(--ink)">最近一次合规巡检结果</div>' +
        '<span class="num" style="font-size:12px;color:var(--muted)">共巡检 ' + escapeHtml(r.checked || 0) + ' 家</span>' +
      '</div>' +
      '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">' +
        '<span class="badge badge-ok">正常 ' + escapeHtml(okCnt) + '</span>' +
        '<span class="badge badge-danger">缺货 ' + escapeHtml(oosCnt) + '</span>' +
        '<span class="badge badge-warn">人机验证中止 ' + escapeHtml(blkCnt) + '</span>' +
        '<span class="badge badge-neutral">异常 ' + escapeHtml(errCnt) + '</span>' +
      '</div>' +
      (checks.length === 0
        ? '<div style="font-size:12px;color:var(--muted);margin-top:6px">当前没有处于开启状态且配置为 API / 公开页巡检的合规货源（人工喂价渠道不会发起外网请求）。</div>'
        : detailRows);
  }

  function renderAiBrief() {
    var kpiEl = $('ai-brief-kpis');
    var riskEl = $('ai-brief-risks');
    if (!kpiEl || !riskEl) return;
    renderAiCheckResultBox();
    var b = state.aiBrief;
    if (!b) {
      kpiEl.innerHTML = '<div class="empty-state">加载经营简报中…</div>';
      riskEl.innerHTML = '';
      return;
    }
    var today = b.today || {};
    var last7 = b.last7Days || {};
    var pendingApprovals = Number(b.pendingApprovalsCount) || 0;
    var pendingFulfill = Number(b.pendingFulfillmentCount) || 0;
    var lowStock = Array.isArray(b.lowStockSkus) ? b.lowStockSkus : [];
    var outOfStock = Array.isArray(b.outOfStockSkus) ? b.outOfStockSkus : [];
    var autoOffline = Array.isArray(b.autoOfflineSkus) ? b.autoOfflineSkus : [];
    var lowMargin = Array.isArray(b.lowMarginSkus) ? b.lowMarginSkus : [];

    kpiEl.innerHTML =
      '<div class="kpi-card ' + (pendingApprovals > 0 ? 'highlight-warn' : '') + '">' +
        '<div class="kpi-top"><span class="kpi-label">待审批高危提案</span>' +
          (pendingApprovals > 0 ? '<span class="badge badge-danger">需老板处理</span>' : '<span class="badge badge-ok">已清空</span>') +
        '</div>' +
        '<div class="kpi-value num ' + (pendingApprovals > 0 ? 'warn' : '') + '">' + escapeHtml(pendingApprovals) + '</div>' +
        '<div class="kpi-foot">' + (pendingApprovals > 0 ? '请在下方待审批队列逐条核准或拒绝' : '暂无待审批提案') + '</div>' +
      '</div>' +

      '<button type="button" class="kpi-card clickable ' + (pendingFulfill > 0 ? 'highlight-warn' : '') + '" data-overview-action="pending_fulfillment">' +
        '<div class="kpi-top"><span class="kpi-label">待履约商店单</span>' +
          (pendingFulfill > 0 ? '<span class="badge badge-warn">待发货</span>' : '<span class="badge badge-ok">已清空</span>') +
        '</div>' +
        '<div class="kpi-value num ' + (pendingFulfill > 0 ? 'warn' : '') + '">' + escapeHtml(pendingFulfill) + '</div>' +
        '<div class="kpi-foot"><span class="kpi-cta">点击前往订单中心 →</span></div>' +
      '</button>' +

      '<div class="kpi-card">' +
        '<div class="kpi-top"><span class="kpi-label">今日营收 / 毛利</span><span class="badge badge-info">上海自然日</span></div>' +
        '<div class="kpi-value num accent">' + escapeHtml(formatYuanFromCents(today.revenueCents || 0)) + '</div>' +
        '<div class="kpi-foot num">单量 ' + escapeHtml(today.orderCount || 0) + ' · 估利 ' + escapeHtml(formatOptionalProfit(today.estimatedProfitCents)) + ' · 实利 ' + escapeHtml(formatOptionalProfit(today.actualProfitCents)) + '</div>' +
      '</div>' +

      '<div class="kpi-card">' +
        '<div class="kpi-top"><span class="kpi-label">近 7 日营收 / 毛利</span><span class="badge badge-ok">7日汇总</span></div>' +
        '<div class="kpi-value num ok">' + escapeHtml(formatYuanFromCents(last7.revenueCents || 0)) + '</div>' +
        '<div class="kpi-foot num">单量 ' + escapeHtml(last7.orderCount || 0) + ' · 估利 ' + escapeHtml(formatOptionalProfit(last7.estimatedProfitCents)) + ' · 实利 ' + escapeHtml(formatOptionalProfit(last7.actualProfitCents)) + '</div>' +
      '</div>';

    var renderSkuChips = function (arr, emptyTxt, suffixFn) {
      if (!arr.length) return '<span style="font-size:12px;color:var(--muted)">' + escapeHtml(emptyTxt) + '</span>';
      return '<div class="ai-sku-chip-list">' + arr.map(function (item) {
        var extra = suffixFn ? suffixFn(item) : '';
        var actionAttr = item.skuId === 'store-pro'
          ? ('data-edit-product="' + escapeHtml(item.skuId) + '"')
          : ('data-manage-sources="' + escapeHtml(item.skuId) + '"');
        return '<button type="button" class="btn btn-xs" ' + actionAttr + '>' +
          escapeHtml((item.name || item.skuId) + extra) +
        '</button>';
      }).join('') + '</div>';
    };

    var depletedMap = {};
    var depletedCombined = [];
    outOfStock.concat(autoOffline).forEach(function (s) {
      if (!depletedMap[s.skuId]) {
        depletedMap[s.skuId] = true;
        depletedCombined.push(s);
      }
    });

    riskEl.innerHTML =
      '<div class="ai-risk-card ' + (lowStock.length > 0 ? 'is-warn' : '') + '">' +
        '<div class="ai-risk-head"><span>低库存 SKU 告警</span><span class="badge ' + (lowStock.length > 0 ? 'badge-warn' : 'badge-ok') + ' num">' + escapeHtml(lowStock.length) + '</span></div>' +
        renderSkuChips(lowStock, '暂无低库存上架商品', function (s) { return ' (余' + s.stock + ')'; }) +
      '</div>' +

      '<div class="ai-risk-card ' + (depletedCombined.length > 0 ? 'is-danger' : '') + '">' +
        '<div class="ai-risk-head"><span>全断货 / 自动下架 SKU</span><span class="badge ' + (depletedCombined.length > 0 ? 'badge-danger' : 'badge-ok') + ' num">' + escapeHtml(depletedCombined.length) + '</span></div>' +
        renderSkuChips(depletedCombined, '所有配置货源均健康有货', function (s) { return s.autoOffline ? ' · 已自动下架' : ' · 全断货'; }) +
      '</div>' +

      '<div class="ai-risk-card ' + (lowMargin.length > 0 ? 'is-warn' : '') + '">' +
        '<div class="ai-risk-head"><span>低毛利（&lt;15%）告警 SKU</span><span class="badge ' + (lowMargin.length > 0 ? 'badge-warn' : 'badge-ok') + ' num">' + escapeHtml(lowMargin.length) + '</span></div>' +
        renderSkuChips(lowMargin, '暂无低于 15% 毛利率商品', function (s) { return ' (' + formatMarginPct(s.memberMarginPct) + ')'; }) +
      '</div>';
  }

  function approvalActionMeta(action) {
    var map = {
      product_upsert: { text: '商品新增/更新', cls: 'badge-accent' },
      spu_add_sku: { text: 'SPU 新增规格', cls: 'badge-accent' },
      product_delete: { text: '删除/下架商品', cls: 'badge-danger' },
      inventory_adjust: { text: '库存/名额调整', cls: 'badge-info' },
      reprice: { text: '调价', cls: 'badge-accent' },
      coupon_upsert: { text: '优惠券新增/更新', cls: 'badge-accent' },
      coupon_delete: { text: '删除优惠券', cls: 'badge-danger' },
      config_update: { text: '运营配置调整', cls: 'badge-warn' },
      terms_update: { text: '售后条款更新', cls: 'badge-info' },
      source_upsert: { text: '货源新增/更新', cls: 'badge-info' },
      sources_feed_quotes: { text: '录入货源报价', cls: 'badge-info' },
      stock_import: { text: '导入卡密库存', cls: 'badge-info' },
      order_fulfill: { text: '订单履约操作', cls: 'badge-info' },
      order_record_actual_sourcing: { text: '登记实际采购成本', cls: 'badge-info' },
      change_inventory_mode: { text: '切换库存/发货模式', cls: 'badge-warn' },
      change_checkout_mode: { text: '切换收款模式', cls: 'badge-info' },
      refund_order: { text: '原路退款', cls: 'badge-danger' },
      deep_price_drop: { text: '大幅降价', cls: 'badge-warn' },
      bulk_reprice: { text: '批量调价', cls: 'badge-accent' }
    };
    return map[action] || { text: action || '高危提案', cls: 'badge-neutral' };
  }

  function approvalStatusMeta(status) {
    if (status === 'pending') return { text: '待审批', cls: 'badge-warn' };
    if (status === 'approved') return { text: '已批准·待执行员执行', cls: 'badge-info' };
    if (status === 'executed') return { text: '已执行', cls: 'badge-ok' };
    if (status === 'rejected') return { text: '已拒绝', cls: 'badge-neutral' };
    if (status === 'failed') return { text: '执行失败', cls: 'badge-danger' };
    return { text: status || '未知', cls: 'badge-neutral' };
  }

  function renderApprovalDiffHtml(a) {
    var payload = a && a.payload && typeof a.payload === 'object' ? a.payload : {};
    var lines = [];
    if (a.action === 'change_inventory_mode' && Array.isArray(payload.changes) && payload.changes.length > 0) {
      for (var m = 0; m < payload.changes.length; m++) {
        var mc = payload.changes[m];
        var mbf = mc.before && typeof mc.before === 'object' ? mc.before : {};
        var maf = mc.after && typeof mc.after === 'object' ? mc.after : {};
        lines.push(
          '<div><span class="mono" style="font-weight:600">' + escapeHtml(mc.skuId) + '</span>：' +
          '模式 ' + escapeHtml(mbf.inventoryMode || '—') + ' → <strong>' + escapeHtml(maf.inventoryMode || '—') + '</strong>' +
          (maf.serviceQuota !== undefined && maf.serviceQuota !== mbf.serviceQuota
            ? ('，名额 ' + escapeHtml(mbf.serviceQuota) + ' → <strong>' + escapeHtml(maf.serviceQuota) + '</strong>')
            : '') +
          '</div>'
        );
      }
    } else if (Array.isArray(payload.changes) && payload.changes.length > 0) {
      for (var i = 0; i < payload.changes.length; i++) {
        var ch = payload.changes[i];
        var bf = ch.before;
        var af = ch.after;
        if (typeof bf === 'number' || typeof af === 'number') {
          lines.push(
            '<div><span class="mono" style="font-weight:600">' + escapeHtml(ch.skuId) + '</span>：' +
            escapeHtml(formatYuanFromCents(bf)) + ' → <strong>' + escapeHtml(formatYuanFromCents(af)) + '</strong>' +
            '</div>'
          );
        } else {
          bf = bf && typeof bf === 'object' ? bf : {};
          af = af && typeof af === 'object' ? af : {};
          lines.push(
            '<div><span class="mono" style="font-weight:600">' + escapeHtml(ch.skuId) + '</span>：' +
            '常规 ' + escapeHtml(formatYuanFromCents(bf.priceCents)) + ' → <strong>' + escapeHtml(formatYuanFromCents(af.priceCents)) + '</strong>' +
            '，会员 ' + escapeHtml(formatYuanFromCents(bf.memberPriceCents)) + ' → <strong>' + escapeHtml(formatYuanFromCents(af.memberPriceCents)) + '</strong>' +
            (ch.deepPriceDrop ? ' <span class="badge badge-danger" style="font-size:10.5px">降幅 &gt;25%</span>' : '') +
            '</div>'
          );
        }
      }
    } else if (a.action === 'refund_order') {
      lines.push('<div>订单号：<span class="mono">' + escapeHtml(payload.orderNo || a.targetId) + '</span> · 退款金额：<strong>' + escapeHtml(payload.refundAmount ? ('¥' + payload.refundAmount) : '全部剩余可退金额') + '</strong></div>');
    } else if (a.action === 'change_checkout_mode') {
      lines.push('<div>目标 SKU：<span class="mono">' + escapeHtml(payload.skuId || a.targetId) + '</span> · 新收款模式：<strong>' + escapeHtml(payload.checkoutMode || (payload.preview && payload.preview.checkoutMode) || '—') + '</strong></div>');
    } else if (a.action === 'stock_import') {
      var codeCount = payload.codeCount !== undefined ? payload.codeCount : (Array.isArray(payload.codes) ? payload.codes.length : 0);
      lines.push('<div>目标 SKU：<span class="mono">' + escapeHtml(payload.skuId || a.targetId) + '</span> · 导入数量：<strong>' + escapeHtml(codeCount) + ' 条</strong>（卡密明文已脱敏）</div>');
    } else if (a.action === 'coupon_upsert' || a.action === 'coupon_delete') {
      lines.push('<div>优惠券代码：<span class="mono"><strong>' + escapeHtml(payload.code || a.targetId) + '</strong></span>' +
        (payload.title ? (' · 标题：' + escapeHtml(payload.title)) : '') +
        (payload.discountValue !== undefined ? (' · 面额参数：' + escapeHtml(payload.discountValue)) : '') +
      '</div>');
    } else if (a.action === 'inventory_adjust' && Array.isArray(payload.items)) {
      lines.push('<div>调整项：' + payload.items.map(function (it) {
        var bits = [String(it.skuId || '')];
        if (it.inventoryMode) bits.push('模式=' + it.inventoryMode);
        if (it.setQuota !== undefined) bits.push('设名额=' + it.setQuota);
        if (it.delta !== undefined) bits.push('增减=' + it.delta);
        return '<span class="mono">' + escapeHtml(bits.join(' ')) + '</span>';
      }).join('；') + '</div>');
    } else if (a.action === 'order_fulfill') {
      lines.push('<div>订单号：<span class="mono">' + escapeHtml(payload.orderId || a.targetId) + '</span> · 履约动作：<strong>' + escapeHtml(payload.action || '—') + '</strong></div>');
    } else if (a.action === 'sources_feed_quotes' && Array.isArray(payload.quotes)) {
      lines.push('<div>待录入报价条数：<strong>' + escapeHtml(payload.quotes.length) + ' 条</strong></div>');
    } else if (a.action === 'config_update' && payload.configPatch && typeof payload.configPatch === 'object') {
      var cfgKeys = Object.keys(payload.configPatch);
      if (cfgKeys.length) {
        lines.push('<div>变更配置项：<span class="mono">' + escapeHtml(cfgKeys.join('、')) + '</span></div>');
      }
    }
    if (!lines.length) return '';
    return '<div class="approval-diff-list num">' + lines.join('') + '</div>';
  }

  function renderAiApprovals() {
    var filterBtns = document.querySelectorAll('[data-approval-filter]');
    for (var f = 0; f < filterBtns.length; f++) {
      filterBtns[f].classList.toggle('active', filterBtns[f].getAttribute('data-approval-filter') === state.aiApprovalFilter);
    }
    var listEl = $('ai-approvals-list');
    if (!listEl) return;
    var items = Array.isArray(state.aiApprovals) ? state.aiApprovals : [];
    if (items.length === 0) {
      var emptyTitle = state.aiApprovalFilter === 'pending'
        ? '当前无待审批高危提案'
        : (state.aiApprovalFilter === 'approved' ? '当前无待执行员执行的提案' : '暂无历史审批提案');
      listEl.innerHTML = '<div class="empty-state" style="padding:22px 14px"><div class="empty-title" style="font-size:13.5px">' +
        emptyTitle +
      '</div><div style="font-size:12.5px">当 AI 发起退款、降价超 25%、修改收款/库存模式或其他写操作提案时，会在此等待老板审批。</div></div>';
      return;
    }
    var html = '';
    for (var i = 0; i < items.length; i++) {
      var a = items[i];
      var am = approvalActionMeta(a.action);
      var sm = approvalStatusMeta(a.status);
      var isPending = a.status === 'pending';
      var isApproved = a.status === 'approved';
      var isExecuted = a.status === 'executed';
      var hasExecInfo = isExecuted && (a.executedBy || a.executedAt);
      html +=
        '<article class="approval-card' + (isPending ? ' is-pending' : (isApproved ? ' is-approved' : '')) + '" data-approval-id="' + escapeHtml(a.id) + '" data-approval-status="' + escapeHtml(a.status) + '">' +
          '<div class="approval-head">' +
            '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
              '<span class="badge ' + am.cls + '">' + escapeHtml(am.text) + '</span>' +
              '<span class="badge ' + sm.cls + '"><span class="badge-dot"></span>' + escapeHtml(sm.text) + '</span>' +
              '<span class="code-chip">' + escapeHtml(a.targetId) + '</span>' +
            '</div>' +
            '<span class="num" style="font-size:11.5px;color:var(--subtle)">' + escapeHtml(formatBeijingTime(a.createdAt)) + '</span>' +
          '</div>' +
          '<div class="approval-summary">' + escapeHtml(a.summary || '高危操作提案') + '</div>' +
          '<div class="approval-meta">' +
            '<span>发起者：<strong class="mono">' + escapeHtml(a.actor) + '</strong></span>' +
            (a.reason ? '<span>AI 说明：' + escapeHtml(a.reason) + '</span>' : '') +
          '</div>' +
          renderApprovalDiffHtml(a) +
          (a.reviewedAt
            ? '<div class="approval-meta" style="margin-top:6px">' +
                '<span>审批时间：' + escapeHtml(formatBeijingTime(a.reviewedAt)) + '</span>' +
                (a.reviewedBy ? '<span>审批人：<strong class="mono">' + escapeHtml(a.reviewedBy) + '</strong></span>' : '') +
                (a.reviewNote ? '<span>审批备注：' + escapeHtml(a.reviewNote) + '</span>' : '') +
              '</div>'
            : '') +
          (isApproved
            ? '<div class="approval-pending-exec-note">已通过老板审批，当前尚未执行写库，等待执行员（<span class="mono">executor</span>）调用执行接口完成变更。</div>'
            : '') +
          (hasExecInfo
            ? '<div class="approval-exec-line">' +
                (a.executedBy ? '<span>执行者：<strong class="mono">' + escapeHtml(a.executedBy) + '</strong></span>' : '') +
                (a.executedAt ? '<span>执行时间：<span class="num">' + escapeHtml(formatBeijingTime(a.executedAt)) + '</span></span>' : '') +
              '</div>'
            : '') +
          (isPending
            ? '<div class="approval-actions">' +
                '<button type="button" class="btn btn-xs btn-ok" data-approve-proposal="' + escapeHtml(a.id) + '" data-execution-mode="execute_now">批准并立即执行</button>' +
                '<button type="button" class="btn btn-xs btn-primary" data-approve-proposal="' + escapeHtml(a.id) + '" data-execution-mode="defer_to_executor">批准交执行员</button>' +
                '<button type="button" class="btn btn-xs btn-danger-outline" data-reject-proposal="' + escapeHtml(a.id) + '">拒绝</button>' +
              '</div>'
            : '') +
        '</article>';
    }
    listEl.innerHTML = html;
  }

  function renderAiScopedTokens() {
    var badgesEl = $('ai-scoped-token-badges');
    var gridEl = $('ai-scoped-token-grid');
    if (!badgesEl || !gridEl) return;
    showAiScopedTokenAlert(state.aiScopedTokensError || '');
    if (state.aiScopedTokensSchemaNotReady) {
      badgesEl.innerHTML = '<span class="badge badge-warn">待迁移 0013</span>';
      gridEl.innerHTML = '<div class="empty-state" style="padding:18px 14px;grid-column:1 / -1"><div class="empty-title" style="font-size:13.5px">分级令牌表尚未就绪</div><div style="font-size:12.5px">请先执行 0013_scoped_ai_tokens.sql 迁移后再签发三把角色令牌。</div></div>';
      return;
    }
    if (!state.aiScopedTokens) {
      badgesEl.innerHTML = '<span class="badge badge-neutral">暂不可用</span>';
      gridEl.innerHTML = '<div class="empty-state" style="padding:18px 14px;grid-column:1 / -1"><div class="empty-title" style="font-size:13.5px">暂未读取到分级令牌状态</div><div style="font-size:12.5px">请点击右上角「刷新状态」重试。</div></div>';
      return;
    }

    var tokensMap = state.aiScopedTokens;
    var enabledCount = 0;
    var html = '';
    for (var i = 0; i < SCOPED_TOKEN_ORDER.length; i++) {
      var scope = SCOPED_TOKEN_ORDER[i];
      var meta = SCOPED_TOKEN_META[scope];
      var rec = tokensMap[scope] && typeof tokensMap[scope] === 'object'
        ? tokensMap[scope]
        : { scope: scope, enabled: false, prefix: '', updatedAt: null, revokedAt: null };
      var enabled = !!rec.enabled;
      var revoked = !enabled && !!rec.revokedAt;
      if (enabled) enabledCount += 1;
      var cardCls = 'scoped-token-item' + (enabled ? ' is-enabled' : (revoked ? ' is-revoked' : ''));
      var stateKey = enabled ? 'enabled' : (revoked ? 'revoked' : 'unissued');
      var badgeHtml = enabled
        ? '<span class="badge badge-ok"><span class="badge-dot"></span>已启用</span>'
        : (revoked ? '<span class="badge badge-danger">已吊销</span>' : '<span class="badge badge-neutral">未签发</span>');
      var maskedPrefix = rec.prefix ? (rec.prefix + '••••••••') : '暂无';
      html +=
        '<article class="' + cardCls + '" data-scoped-token-card="' + escapeHtml(scope) + '" data-scoped-token-state="' + stateKey + '">' +
          '<div class="scoped-token-head">' +
            '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0">' +
              '<span class="scoped-token-title">' + escapeHtml(meta.label) + '</span>' +
              '<span class="code-chip">' + escapeHtml(scope) + '</span>' +
            '</div>' +
            badgeHtml +
          '</div>' +
          '<div class="scoped-token-desc">' + escapeHtml(meta.desc) + '</div>' +
          '<div class="scoped-token-kv">' +
            '<div class="scoped-token-kv-row"><span class="kv-key">脱敏前缀</span><span class="kv-val"><span class="token-prefix-chip" data-scoped-token-prefix="' + escapeHtml(scope) + '">' + escapeHtml(maskedPrefix) + '</span></span></div>' +
            '<div class="scoped-token-kv-row"><span class="kv-key">最近更新</span><span class="kv-val num">' + escapeHtml(rec.updatedAt ? formatBeijingTime(rec.updatedAt) : '—') + '</span></div>' +
            '<div class="scoped-token-kv-row"><span class="kv-key">吊销时间</span><span class="kv-val num">' + escapeHtml(rec.revokedAt ? formatBeijingTime(rec.revokedAt) : '—') + '</span></div>' +
          '</div>' +
          '<div class="scoped-token-actions">' +
            '<button type="button" class="btn btn-xs ' + (enabled ? '' : 'btn-primary') + '" data-scoped-token-rotate="' + escapeHtml(scope) + '">' + (enabled ? '轮换令牌' : '签发令牌') + '</button>' +
            (enabled
              ? '<button type="button" class="btn btn-xs btn-danger-outline" data-scoped-token-revoke="' + escapeHtml(scope) + '">吊销</button>'
              : '') +
          '</div>' +
        '</article>';
    }
    badgesEl.innerHTML =
      '<span class="badge ' + (enabledCount > 0 ? 'badge-ok' : 'badge-neutral') + ' num">已启用 ' + escapeHtml(enabledCount) + ' / 3</span>';
    gridEl.innerHTML = html;
  }

  function renderAiTokenStatus() {
    var badgesEl = $('ai-token-badges');
    var kvEl = $('ai-token-kv');
    var revokeBtn = $('btn-ai-token-revoke');
    if (!badgesEl || !kvEl) return;
    var st = state.aiTokenStatus;
    if (!st) {
      badgesEl.innerHTML = '<span class="badge badge-neutral">未读取</span>';
      kvEl.innerHTML = '';
      return;
    }
    var enabled = !!st.enabled;
    var srcLabel = st.source === 'settings' ? '后台签发（D1 摘要）' : (st.source === 'env' ? '环境变量回退' : '未配置');
    badgesEl.innerHTML =
      (enabled ? '<span class="badge badge-ok"><span class="badge-dot"></span>已启用</span>' : '<span class="badge badge-neutral">未启用 / 已吊销</span>') +
      '<span class="badge badge-info">' + escapeHtml(srcLabel) + '</span>';

    var maskedPrefix = st.prefix ? (st.prefix + '••••••••') : '暂无有效令牌';
    kvEl.innerHTML =
      '<div class="kv-row"><span class="kv-key">当前状态</span><span class="kv-val">' + (enabled ? '已启用（旧通用令牌仍可调用 /api/ai/*）' : '未启用 / 已吊销（建议保持停用，改用上方分级令牌）') + '</span></div>' +
      '<div class="kv-row"><span class="kv-key">配置来源</span><span class="kv-val">' + escapeHtml(srcLabel) + '</span></div>' +
      '<div class="kv-row"><span class="kv-key">脱敏前缀</span><span class="kv-val"><span class="token-prefix-chip" id="ai-token-prefix-chip">' + escapeHtml(maskedPrefix) + '</span></span></div>' +
      '<div class="kv-row"><span class="kv-key">最近更新</span><span class="kv-val num">' + escapeHtml(st.updatedAt ? formatBeijingTime(st.updatedAt) : '—') + '</span></div>';

    if (revokeBtn) {
      revokeBtn.classList.toggle('hidden', !enabled && st.source === 'none');
    }
  }

  function auditActionMeta(action) {
    var map = {
      auto_offline: { text: '自动下架', cls: 'badge-danger' },
      source_switch: { text: '自动切源', cls: 'badge-warn' },
      source_recovered: { text: '货源恢复', cls: 'badge-ok' },
      source_upsert: { text: '更新货源', cls: 'badge-info' },
      source_delete: { text: '删除货源', cls: 'badge-neutral' },
      source_check: { text: '合规巡检', cls: 'badge-info' },
      challenge_blocked: { text: '人机验证中止', cls: 'badge-warn' },
      feed_quotes: { text: '批量喂价', cls: 'badge-info' },
      sources_feed_quotes: { text: '录入货源报价', cls: 'badge-info' },
      reprice: { text: '调价', cls: 'badge-accent' },
      deep_price_drop: { text: '大幅降价', cls: 'badge-warn' },
      bulk_reprice: { text: '批量调价', cls: 'badge-accent' },
      product_upsert: { text: '商品变更', cls: 'badge-accent' },
      spu_add_sku: { text: 'SPU 新增规格', cls: 'badge-accent' },
      product_delete: { text: '删除/下架商品', cls: 'badge-danger' },
      inventory_adjust: { text: '库存/名额调整', cls: 'badge-info' },
      change_inventory_mode: { text: '切换库存/发货模式', cls: 'badge-warn' },
      change_checkout_mode: { text: '切换收款模式', cls: 'badge-info' },
      coupon_upsert: { text: '优惠券配置', cls: 'badge-accent' },
      coupon_delete: { text: '删除优惠券', cls: 'badge-danger' },
      config_update: { text: '运营配置调整', cls: 'badge-warn' },
      terms_update: { text: '售后条款更新', cls: 'badge-info' },
      heartbeat: { text: '云端店长心跳', cls: 'badge-ok' },
      rollback: { text: '回滚', cls: 'badge-ok' },
      sourcing_actual: { text: '实际拿货成本', cls: 'badge-info' },
      order_record_actual_sourcing: { text: '登记实际采购成本', cls: 'badge-info' },
      approval_submit: { text: '提交提案', cls: 'badge-warn' },
      approval_approve: { text: '批准提案', cls: 'badge-ok' },
      approval_execute: { text: '执行员执行提案', cls: 'badge-ok' },
      approval_reject: { text: '拒绝提案', cls: 'badge-neutral' },
      approval_failed: { text: '提案执行失败', cls: 'badge-danger' },
      token_rotate: { text: '轮换旧通用令牌', cls: 'badge-accent' },
      token_revoke: { text: '吊销旧通用令牌', cls: 'badge-danger' },
      scoped_token_rotate: { text: '签发/轮换分级令牌', cls: 'badge-accent' },
      scoped_token_revoke: { text: '吊销分级令牌', cls: 'badge-danger' },
      refund_order: { text: '订单退款', cls: 'badge-danger' },
      fulfill: { text: '订单履约', cls: 'badge-info' },
      order_fulfill: { text: '订单履约操作', cls: 'badge-info' },
      stock_import: { text: '导入卡密', cls: 'badge-info' },
      admin_write: { text: '管理写操作', cls: 'badge-neutral' },
      request: { text: '幂等请求', cls: 'badge-neutral' }
    };
    return map[action] || { text: action || '操作', cls: 'badge-neutral' };
  }

  function renderAiAuditLogs() {
    var listEl = $('ai-audit-list');
    if (!listEl) return;
    var logs = Array.isArray(state.aiAuditLogs) ? state.aiAuditLogs : [];
    if (logs.length === 0) {
      listEl.innerHTML = '<div class="empty-state" style="padding:22px 14px"><div class="empty-title" style="font-size:13.5px">暂无操作审计日志</div><div style="font-size:12.5px">货源切换、自动下架、调价、审批和回滚操作将在此留痕。</div></div>';
      return;
    }

    var rolledBackMap = {};
    for (var r = 0; r < logs.length; r++) {
      if (logs[r].action === 'rollback' && logs[r].targetId) {
        rolledBackMap[logs[r].targetId] = true;
      }
    }
    var rollbackableActions = {
      source_switch: true,
      auto_offline: true,
      reprice: true,
      product_upsert: true,
      inventory_adjust: true,
      coupon_upsert: true,
      coupon_delete: true,
      config_update: true,
      terms_update: true,
      product_delete: true
    };

    var html = '';
    for (var i = 0; i < logs.length; i++) {
      var lg = logs[i];
      var am = auditActionMeta(lg.action);
      var isRolledBack = !!rolledBackMap[lg.id];
      var canRollback = !!rollbackableActions[lg.action] && !isRolledBack;
      var beforeStr = '';
      var afterStr = '';
      try { beforeStr = JSON.stringify(lg.before || {}, null, 2); } catch (e) { beforeStr = '{}'; }
      try { afterStr = JSON.stringify(lg.after || {}, null, 2); } catch (e) { afterStr = '{}'; }

      html +=
        '<article class="audit-card" data-audit-log-id="' + escapeHtml(lg.id) + '" data-audit-action="' + escapeHtml(lg.action) + '">' +
          '<div class="audit-head">' +
            '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
              '<span class="badge ' + am.cls + '">' + escapeHtml(am.text) + '</span>' +
              '<span class="code-chip">' + escapeHtml((lg.targetType ? lg.targetType + ':' : '') + (lg.targetId || '—')) + '</span>' +
              '<span class="badge badge-neutral mono">' + escapeHtml(lg.actor || 'system') + '</span>' +
              (isRolledBack ? '<span class="badge badge-ok">已回滚</span>' : '') +
            '</div>' +
            '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
              '<span class="num" style="font-size:11.5px;color:var(--subtle)">' + escapeHtml(formatBeijingTime(lg.createdAt)) + '</span>' +
              (canRollback
                ? '<button type="button" class="btn btn-xs btn-danger-outline" data-rollback-log="' + escapeHtml(lg.id) + '">一键回滚</button>'
                : '') +
            '</div>' +
          '</div>' +
          (lg.reason ? '<div class="audit-meta" style="margin-bottom:4px"><span>原因：' + escapeHtml(lg.reason) + '</span></div>' : '') +
          '<details class="audit-json-details">' +
            '<summary>展开查看变更前后快照 JSON</summary>' +
            '<div class="audit-json-grid">' +
              '<div><div style="font-size:11.5px;color:var(--muted);margin-bottom:4px">变更前（before）</div><pre class="audit-json-pre">' + escapeHtml(beforeStr) + '</pre></div>' +
              '<div><div style="font-size:11.5px;color:var(--muted);margin-bottom:4px">变更后（after）</div><pre class="audit-json-pre">' + escapeHtml(afterStr) + '</pre></div>' +
            '</div>' +
          '</details>' +
        '</article>';
    }
    listEl.innerHTML = html;
  }

  /* ==================== AI Modals (Confirm & One-Time Token) ==================== */
  function openAiActionModal(opts) {
    state.aiActionModal = {
      open: true,
      kind: opts.kind,
      id: opts.id || '',
      extra: opts.extra || null
    };
    $('ai-modal-title').textContent = opts.title || '二次确认';
    $('ai-modal-target').innerHTML = opts.targetHtml || '';
    $('ai-modal-error').classList.add('hidden');
    $('ai-modal-error').textContent = '';
    var noteWrap = $('ai-modal-note-wrap');
    var noteInp = $('ai-modal-note');
    if (noteWrap && noteInp) {
      noteWrap.classList.toggle('hidden', !opts.showNote);
      noteInp.value = '';
      noteInp.placeholder = opts.notePlaceholder || '可选填写审批备注或原因';
    }
    var btn = $('ai-modal-confirm-btn');
    btn.disabled = false;
    btn.textContent = opts.confirmText || '确认执行';
    btn.className = 'btn btn-sm ' + (opts.confirmCls || 'btn-primary');
    $('ai-action-modal').classList.remove('hidden');
    if (opts.showNote && noteInp) {
      setTimeout(function () { noteInp.focus(); }, 50);
    }
  }

  function closeAiActionModal() {
    state.aiActionModal = { open: false, kind: '', id: '', extra: null };
    var el = $('ai-action-modal');
    if (el) el.classList.add('hidden');
  }

  function openAiTokenModal(plaintextToken, meta) {
    state.aiTokenModalValue = String(plaintextToken || '');
    state.aiTokenModalMeta = meta || null;
    var titleEl = $('ai-token-modal-title');
    var hintEl = $('ai-token-modal-hint');
    var copyBtn = $('btn-copy-ai-token');
    if (titleEl) {
      titleEl.textContent = (meta && meta.title) ? meta.title : '新 AI 运营令牌已生成（仅展示一次）';
    }
    if (hintEl) {
      var envName = (meta && meta.envHint) ? meta.envHint : 'STORE_AI_TOKEN';
      hintEl.innerHTML = '<strong>请立刻复制保存：</strong>本明文仅在此提示框中展示<strong>一次</strong>，关闭后无法再次查看，请立刻填入对应环境变量（<span class="mono">' + escapeHtml(envName) + '</span>）。';
    }
    if (copyBtn) {
      copyBtn.textContent = (meta && meta.copyText) ? meta.copyText : '一键复制新令牌';
    }
    var box = $('ai-token-plaintext');
    if (box) box.textContent = state.aiTokenModalValue;
    $('ai-token-modal').classList.remove('hidden');
  }

  function closeAiTokenModal() {
    state.aiTokenModalValue = '';
    state.aiTokenModalMeta = null;
    var box = $('ai-token-plaintext');
    if (box) box.textContent = '';
    var el = $('ai-token-modal');
    if (el) el.classList.add('hidden');
  }

  function executeScopedTokenRotate(scope) {
    var meta = SCOPED_TOKEN_META[scope];
    if (!meta) return Promise.resolve(false);
    var btn = document.querySelector('[data-scoped-token-rotate="' + scope + '"]');
    var origText = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = '签发中…';
    }
    return apiCall('/api/admin/ai/scoped-tokens/' + encodeURIComponent(scope) + '/rotate', {}, { method: 'POST' }).then(function (res) {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText;
      }
      if (!res.ok || !res.json || !res.json.ok || !res.json.token) {
        showToast((res && res.error) || ('签发 ' + meta.label + ' 令牌失败'), 'danger');
        return false;
      }
      openAiTokenModal(res.json.token, {
        title: meta.label + '（' + scope + '）令牌已生成（仅展示一次）',
        envHint: meta.envHint,
        copyLabel: meta.label + '令牌',
        copyText: '一键复制 ' + meta.label + ' 令牌'
      });
      loadAiTokenStatus(true);
      loadAiAuditLogs(true);
      return true;
    });
  }

  function executeTokenRotate() {
    var btn = $('btn-ai-token-rotate');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '生成中…';
    }
    return apiCall('/api/admin/ai/token/rotate', {}, { method: 'POST' }).then(function (res) {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '生成 / 轮换 AI 令牌';
      }
      if (!res.ok || !res.json || !res.json.ok || !res.json.token) {
        showToast((res && res.error) || '生成 AI 令牌失败', 'danger');
        return false;
      }
      openAiTokenModal(res.json.token, {
        title: '旧通用 AI_OPS_TOKEN 已生成（仅展示一次）',
        envHint: 'STORE_AI_TOKEN',
        copyLabel: 'AI 运营令牌',
        copyText: '一键复制旧通用令牌'
      });
      loadAiTokenStatus(true);
      loadAiAuditLogs(true);
      return true;
    });
  }

  $('ai-modal-close-btn').addEventListener('click', closeAiActionModal);
  $('ai-modal-cancel-btn').addEventListener('click', closeAiActionModal);
  $('ai-action-modal').addEventListener('click', function (ev) {
    if (ev.target === $('ai-action-modal')) closeAiActionModal();
  });

  $('ai-token-modal-close-btn').addEventListener('click', closeAiTokenModal);
  $('ai-token-modal-done-btn').addEventListener('click', closeAiTokenModal);
  $('ai-token-modal').addEventListener('click', function (ev) {
    if (ev.target === $('ai-token-modal')) closeAiTokenModal();
  });
  $('btn-copy-ai-token').addEventListener('click', function () {
    var label = (state.aiTokenModalMeta && state.aiTokenModalMeta.copyLabel) || 'AI 运营令牌';
    if (state.aiTokenModalValue) copyText(state.aiTokenModalValue, label);
  });

  $('ai-action-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var ctx = state.aiActionModal;
    if (!ctx.open) return;
    var btn = $('ai-modal-confirm-btn');
    var errBox = $('ai-modal-error');
    var note = $('ai-modal-note') ? $('ai-modal-note').value.trim() : '';
    errBox.classList.add('hidden');
    errBox.textContent = '';
    btn.disabled = true;
    var origText = btn.textContent;
    btn.textContent = '执行中…';

    var finishErr = function (msg) {
      btn.disabled = false;
      btn.textContent = origText;
      errBox.textContent = msg || '执行失败，请稍后重试';
      errBox.classList.remove('hidden');
      showToast(msg || '执行失败', 'danger');
    };

    if (ctx.kind === 'approve' || ctx.kind === 'reject') {
      var executionMode = (ctx.extra && ctx.extra.executionMode) || 'execute_now';
      var endpoint = '/api/admin/ai/approvals/' + encodeURIComponent(ctx.id) + '/' + (ctx.kind === 'approve' ? 'approve' : 'reject');
      var reqBody = ctx.kind === 'approve'
        ? { reviewNote: note, executionMode: executionMode }
        : { reviewNote: note };
      apiCall(endpoint, reqBody, { method: 'POST' }).then(function (res) {
        if (!res.ok || !res.json || !res.json.ok) {
          finishErr(res.error || '审批处理失败');
          return;
        }
        closeAiActionModal();
        var doneMsg = ctx.kind === 'reject'
          ? '提案已拒绝'
          : ((executionMode === 'defer_to_executor' || res.json.status === 'approved')
              ? '提案已批准，已转交执行员等待执行'
              : '高危提案已批准并立即执行生效');
        showToast(doneMsg, 'ok');
        Promise.all([loadAiOpsAll(), loadProducts(), loadOrders(), loadSummary()]);
      });
      return;
    }

    if (ctx.kind === 'rollback') {
      apiCall('/api/admin/ai/audit-logs/' + encodeURIComponent(ctx.id) + '/rollback', {}, { method: 'POST' }).then(function (res) {
        if (!res.ok || !res.json || !res.json.ok) {
          finishErr(res.error || '回滚失败');
          return;
        }
        closeAiActionModal();
        showToast('已成功回滚并还原变更前快照', 'ok');
        Promise.all([loadAiOpsAll(), loadProducts(), loadSummary()]);
      });
      return;
    }

    if (ctx.kind === 'scoped_token_rotate') {
      var rScope = (ctx.extra && ctx.extra.scope) || '';
      closeAiActionModal();
      executeScopedTokenRotate(rScope);
      return;
    }

    if (ctx.kind === 'scoped_token_revoke') {
      var revScope = (ctx.extra && ctx.extra.scope) || '';
      var revMeta = SCOPED_TOKEN_META[revScope] || { label: revScope };
      apiCall('/api/admin/ai/scoped-tokens/' + encodeURIComponent(revScope) + '/revoke', {}, { method: 'POST' }).then(function (res) {
        if (!res.ok || !res.json || !res.json.ok) {
          finishErr(res.error || '吊销分级令牌失败');
          return;
        }
        closeAiActionModal();
        showToast('已单独吊销「' + revMeta.label + '」令牌，其他角色与旧通用令牌不受影响', 'ok');
        loadAiTokenStatus(true);
        loadAiAuditLogs(true);
      });
      return;
    }

    if (ctx.kind === 'token_rotate') {
      closeAiActionModal();
      executeTokenRotate();
      return;
    }

    if (ctx.kind === 'token_revoke') {
      apiCall('/api/admin/ai/token/revoke', {}, { method: 'POST' }).then(function (res) {
        if (!res.ok || !res.json || !res.json.ok) {
          finishErr(res.error || '吊销令牌失败');
          return;
        }
        closeAiActionModal();
        showToast('旧通用 AI 运营令牌已吊销（不影响三把分级令牌）', 'ok');
        loadAiTokenStatus(true);
        loadAiAuditLogs(true);
      });
      return;
    }

    if (ctx.kind === 'source_delete') {
      var skuId = state.sourcesDrawerSku;
      apiCall('/api/ai/sources/' + encodeURIComponent(ctx.id), {}, { method: 'DELETE' }).then(function (res) {
        if (!res.ok || !res.json || !res.json.ok) {
          finishErr(res.error || '删除货源失败');
          return;
        }
        closeAiActionModal();
        if (state.sourcesDrawerEditId === ctx.id) state.sourcesDrawerEditId = '';
        state.sourcesDrawerList = Array.isArray(res.json.sources) ? res.json.sources : [];
        handleSourceMutationFeedback(res, '货源已删除');
        Promise.all([loadProducts(), loadSummary(), loadAiBrief(true)]).then(function () {
          if (state.drawerMode === 'sources' && state.sourcesDrawerSku === skuId) renderSourcesDrawer();
        });
      });
    }
  });

  $('btn-ai-refresh').addEventListener('click', function () {
    loadAiOpsAll().then(function () { showToast('AI 运营简报已刷新', 'ok'); });
  });
  var hbRefreshBtn = $('btn-ai-heartbeat-refresh');
  if (hbRefreshBtn) {
    hbRefreshBtn.addEventListener('click', function () {
      loadAiHeartbeats(false).then(function () { showToast('云端店长心跳已刷新', 'ok'); });
    });
  }
  var tokenRefreshBtn = $('btn-ai-token-refresh');
  if (tokenRefreshBtn) {
    tokenRefreshBtn.addEventListener('click', function () {
      loadAiTokenStatus(false).then(function () { showToast('令牌状态已刷新', 'ok'); });
    });
  }
  $('btn-ai-audit-refresh').addEventListener('click', function () {
    loadAiAuditLogs(false).then(function () { showToast('审计账本已刷新', 'ok'); });
  });
  $('btn-ai-check-all').addEventListener('click', function () {
    var btn = $('btn-ai-check-all');
    btn.disabled = true;
    btn.textContent = '巡检中…';
    apiCall('/api/ai/sources/check', {}, { method: 'POST' }).then(function (res) {
      btn.disabled = false;
      btn.textContent = '立即巡检全部合规货源';
      if (!res.ok || !res.json || !res.json.ok) {
        showToast(res.error || '合规巡检失败', 'danger');
        return;
      }
      state.aiLastCheckResult = res.json;
      renderAiCheckResultBox();
      showToast('全部合规货源巡检完成（共巡检 ' + (res.json.checked || 0) + ' 家）', 'ok');
      Promise.all([loadAiOpsAll(), loadProducts(), loadSummary()]);
    });
  });
  $('btn-ai-token-rotate').addEventListener('click', function () {
    var st = state.aiTokenStatus;
    if (st && st.enabled) {
      openAiActionModal({
        kind: 'token_rotate',
        title: '确认轮换 AI 运营令牌',
        targetHtml: '当前已存在启用中的 AI 令牌（前缀 <strong class="mono">' + escapeHtml(st.prefix || '—') + '</strong>）。<div style="margin-top:4px;color:var(--warn)">轮换后旧令牌将立即失效，已连接的 MCP 需替换为新令牌。</div>',
        confirmText: '确认轮换并生成新令牌',
        confirmCls: 'btn-primary'
      });
    } else {
      executeTokenRotate();
    }
  });
  $('btn-ai-token-revoke').addEventListener('click', function () {
    openAiActionModal({
      kind: 'token_revoke',
      title: '确认吊销旧通用 AI 运营令牌',
      targetHtml: '吊销后旧通用动态令牌与环境变量回退（<span class="mono">AI_OPS_TOKEN</span>）将<strong>立即失效</strong>。<div style="margin-top:4px;color:var(--ok)">上方三把分级角色令牌（patrol / proposer / executor）独立存储，不受此次吊销影响。</div>',
      confirmText: '确认吊销旧通用令牌',
      confirmCls: 'btn-danger'
    });
  });

  /* Drawer Close */
  $('drawer-close-btn').addEventListener('click', closeDrawer);
  $('drawer-backdrop').addEventListener('click', function (ev) {
    if (ev.target === $('drawer-backdrop')) closeDrawer();
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') {
      if (state.aiTokenModalValue) {
        closeAiTokenModal();
      } else if (state.aiActionModal.open) {
        closeAiActionModal();
      } else if (state.memberStatusModal.open) {
        closeMemberStatusModal();
      } else if (state.tutorialDeleteModal.open) {
        closeTutorialDeleteModal();
      } else if (state.drawerMode) {
        closeDrawer();
      }
    }
  });

  /* Global Delegated Click Handler */
  document.addEventListener('click', function (ev) {
    var target = ev.target;
    if (!target || !target.closest) return;

    var copyBtn = target.closest('[data-copy-text]');
    if (copyBtn) {
      ev.stopPropagation();
      copyText(copyBtn.getAttribute('data-copy-text'), copyBtn.getAttribute('data-copy-label'));
      return;
    }

    var tabBtn = target.closest('[data-tab]');
    if (tabBtn) {
      setActiveTab(tabBtn.getAttribute('data-tab'));
      return;
    }

    var manageSourcesBtn = target.closest('[data-manage-sources]');
    if (manageSourcesBtn) {
      ev.stopPropagation();
      openSourcesDrawer(manageSourcesBtn.getAttribute('data-manage-sources'));
      return;
    }

    var srcOutBtn = target.closest('[data-source-mark-out]');
    if (srcOutBtn) {
      submitSourceQuickPatch(srcOutBtn.getAttribute('data-source-mark-out'), { stockStatus: 'out_of_stock', isPrimary: false }, '已设为缺货');
      return;
    }

    var srcInBtn = target.closest('[data-source-mark-in]');
    if (srcInBtn) {
      submitSourceQuickPatch(srcInBtn.getAttribute('data-source-mark-in'), { stockStatus: 'in_stock' }, '已标为有货');
      return;
    }

    var srcPrimBtn = target.closest('[data-source-set-primary]');
    if (srcPrimBtn) {
      submitSourceQuickPatch(srcPrimBtn.getAttribute('data-source-set-primary'), { isPrimary: true }, '已设为主选货源');
      return;
    }

    var srcEditBtn = target.closest('[data-source-edit]');
    if (srcEditBtn) {
      state.sourcesDrawerEditId = srcEditBtn.getAttribute('data-source-edit');
      renderSourcesDrawer();
      var sec = $('source-upsert-section');
      if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }

    var srcDelBtn = target.closest('[data-source-delete]');
    if (srcDelBtn) {
      var delId = srcDelBtn.getAttribute('data-source-delete');
      var delName = srcDelBtn.getAttribute('data-source-name') || delId;
      openAiActionModal({
        kind: 'source_delete',
        id: delId,
        title: '确认删除货源',
        targetHtml: '确定删除货源 <strong>' + escapeHtml(delName) + '</strong>？<div style="margin-top:4px;color:var(--warn)">若这是最后一个有货渠道，删除后该商品将自动下架防卖超。</div>',
        confirmText: '确认删除货源',
        confirmCls: 'btn-danger'
      });
      return;
    }

    var appFilterBtn = target.closest('[data-approval-filter]');
    if (appFilterBtn) {
      state.aiApprovalFilter = appFilterBtn.getAttribute('data-approval-filter') || 'pending';
      loadAiApprovals(false);
      return;
    }

    var scopedRotateBtn = target.closest('[data-scoped-token-rotate]');
    if (scopedRotateBtn) {
      var srScope = scopedRotateBtn.getAttribute('data-scoped-token-rotate');
      var srMeta = SCOPED_TOKEN_META[srScope];
      var srRec = state.aiScopedTokens && state.aiScopedTokens[srScope];
      if (!srMeta) return;
      if (srRec && srRec.enabled) {
        openAiActionModal({
          kind: 'scoped_token_rotate',
          extra: { scope: srScope },
          title: '确认轮换「' + srMeta.label + '」令牌',
          targetHtml: '当前角色 <strong class="mono">' + escapeHtml(srScope) + '</strong> 已有启用中令牌（前缀 <strong class="mono">' + escapeHtml(srRec.prefix || '—') + '</strong>）。<div style="margin-top:4px;color:var(--warn)">轮换后该角色的旧令牌将立即失效；其余两个角色令牌与旧通用令牌不受影响。</div>',
          confirmText: '确认轮换并生成新令牌',
          confirmCls: 'btn-primary'
        });
      } else {
        executeScopedTokenRotate(srScope);
      }
      return;
    }

    var scopedRevokeBtn = target.closest('[data-scoped-token-revoke]');
    if (scopedRevokeBtn) {
      var svScope = scopedRevokeBtn.getAttribute('data-scoped-token-revoke');
      var svMeta = SCOPED_TOKEN_META[svScope];
      if (!svMeta) return;
      openAiActionModal({
        kind: 'scoped_token_revoke',
        extra: { scope: svScope },
        title: '确认吊销「' + svMeta.label + '」令牌',
        targetHtml: '确定单独吊销角色 <strong class="mono">' + escapeHtml(svScope) + '</strong> 的令牌？<div style="margin-top:4px;color:var(--ok)">吊销后仅该角色令牌立即失效（401），其余角色令牌与旧通用令牌不受影响。</div>',
        confirmText: '确认吊销该角色令牌',
        confirmCls: 'btn-danger'
      });
      return;
    }

    var approveBtn = target.closest('[data-approve-proposal]');
    if (approveBtn) {
      var appId = approveBtn.getAttribute('data-approve-proposal');
      var execMode = approveBtn.getAttribute('data-execution-mode') || 'execute_now';
      var isDefer = execMode === 'defer_to_executor';
      var prop = state.aiApprovals.find(function (x) { return x.id === appId; });
      openAiActionModal({
        kind: 'approve',
        id: appId,
        extra: { executionMode: execMode },
        title: isDefer ? '批准并交由执行员执行' : '批准并立即执行高危提案',
        targetHtml: '<div><strong>' + escapeHtml(prop ? prop.summary : appId) + '</strong></div>' +
          (prop && prop.reason ? '<div style="margin-top:4px">AI 说明：' + escapeHtml(prop.reason) + '</div>' : '') +
          (isDefer
            ? '<div style="margin-top:4px;color:var(--info)">批准后状态变为「已批准·待执行员执行」，暂不直接写库，由执行员令牌（<span class="mono">executor</span>）后续执行。</div>'
            : '<div style="margin-top:4px;color:var(--ok)">批准后将立即执行该项变更并写入操作审计账本。</div>'),
        showNote: true,
        notePlaceholder: isDefer ? '选填审批备注（如：准予交执行员按计划执行）' : '选填审批备注（如：已核对成本与活动价，同意执行）',
        confirmText: isDefer ? '批准交执行员' : '批准并立即执行',
        confirmCls: isDefer ? 'btn-primary' : 'btn-ok'
      });
      return;
    }

    var rejectBtn = target.closest('[data-reject-proposal]');
    if (rejectBtn) {
      var rejId = rejectBtn.getAttribute('data-reject-proposal');
      var rProp = state.aiApprovals.find(function (x) { return x.id === rejId; });
      openAiActionModal({
        kind: 'reject',
        id: rejId,
        title: '拒绝高危提案',
        targetHtml: '<div><strong>' + escapeHtml(rProp ? rProp.summary : rejId) + '</strong></div>' +
          '<div style="margin-top:4px;color:var(--muted)">拒绝后不会修改任何商品价格、收款模式或资金状态。</div>',
        showNote: true,
        notePlaceholder: '选填拒绝原因（如：降幅过大暂不参与）',
        confirmText: '确认拒绝提案',
        confirmCls: 'btn-danger'
      });
      return;
    }

    var rollbackBtn = target.closest('[data-rollback-log]');
    if (rollbackBtn) {
      var rbId = rollbackBtn.getAttribute('data-rollback-log');
      var rLog = state.aiAuditLogs.find(function (x) { return x.id === rbId; });
      var rMeta = rLog ? auditActionMeta(rLog.action) : { text: '操作' };
      openAiActionModal({
        kind: 'rollback',
        id: rbId,
        title: '确认一键回滚操作',
        targetHtml: '<div>操作类型：<strong>' + escapeHtml(rMeta.text) + '</strong> · 目标：<span class="mono">' + escapeHtml(rLog ? rLog.targetId : rbId) + '</span></div>' +
          '<div style="margin-top:4px;color:var(--warn)">将把目标恢复至变更前快照并新增一条回滚审计记录。若为自动下架回滚，也会恢复原货源状态，执行前请确认货源可售。</div>',
        confirmText: '确认一键回滚',
        confirmCls: 'btn-danger'
      });
      return;
    }

    var ovAction = target.closest('[data-overview-action], [data-quick-filter]');
    if (ovAction) {
      var act = ovAction.getAttribute('data-overview-action') || ovAction.getAttribute('data-quick-filter');
      if (act === 'pending_manual') {
        state.orderFilter = { source: 'store', status: 'PENDING', search: '' };
        setActiveTab('orders');
        loadOrders();
      } else if (act === 'pending_fulfillment') {
        state.orderFilter = { source: 'store', status: 'PENDING_FULFILLMENT', search: '' };
        setActiveTab('orders');
        loadOrders();
      } else if (act === 'in_progress') {
        state.orderFilter = { source: 'store', status: 'IN_PROGRESS', search: '' };
        setActiveTab('orders');
        loadOrders();
      } else if (act === 'after_sale') {
        state.orderFilter = { source: 'store', status: 'AFTER_SALE', search: '' };
        setActiveTab('orders');
        loadOrders();
      } else if (act === 'all_orders') {
        state.orderFilter = { source: 'all', status: '', search: '' };
        setActiveTab('orders');
        loadOrders();
      } else if (act === 'memberships') {
        state.memberTab = 'site';
        setActiveTab('memberships');
      } else if (act === 'stock') {
        state.memberTab = 'stock';
        setActiveTab('memberships');
      }
      return;
    }

    var srcBtn = target.closest('[data-order-source]');
    if (srcBtn) {
      state.orderFilter.source = srcBtn.getAttribute('data-order-source');
      loadOrders();
      return;
    }
    var stBtn = target.closest('[data-order-status]');
    if (stBtn) {
      state.orderFilter.status = stBtn.getAttribute('data-order-status');
      loadOrders();
      return;
    }

    var prodStatusBtn = target.closest('[data-product-status]');
    if (prodStatusBtn) {
      state.productFilter.status = prodStatusBtn.getAttribute('data-product-status');
      renderProducts();
      return;
    }

    var addSpuSkuBtn = target.closest('[data-add-spu-sku]');
    if (addSpuSkuBtn) {
      openAddSpuSkuDrawer(addSpuSkuBtn.getAttribute('data-add-spu-sku'));
      return;
    }

    var editSpuBtn = target.closest('[data-edit-spu]');
    if (editSpuBtn) {
      openEditSpuDrawer(editSpuBtn.getAttribute('data-edit-spu'));
      return;
    }

    var editProdBtn = target.closest('[data-edit-product]');
    if (editProdBtn) {
      openProductDrawer(editProdBtn.getAttribute('data-edit-product'));
      return;
    }

    var toggleProdBtn = target.closest('[data-toggle-product]');
    if (toggleProdBtn) {
      var tSku = toggleProdBtn.getAttribute('data-toggle-product');
      var targetProd = state.products.find(function (x) { return x.skuId === tSku; });
      if (!targetProd) return;
      toggleProdBtn.disabled = true;
      apiCall('/api/admin/products/upsert', { skuId: tSku, active: !targetProd.active }).then(function (res) {
        toggleProdBtn.disabled = false;
        if (!res.ok || !res.json || !res.json.ok) {
          showToast(res.error || '切换商品状态失败', 'danger');
          return;
        }
        showToast(res.json.product && res.json.product.active ? '商品已上架' : '商品已下架', 'ok');
        loadProducts();
      });
      return;
    }

    var editCouponBtn = target.closest('[data-edit-coupon]');
    if (editCouponBtn) {
      openCouponDrawer(editCouponBtn.getAttribute('data-edit-coupon'));
      return;
    }

    var toggleCouponBtn = target.closest('[data-toggle-coupon]');
    if (toggleCouponBtn) {
      var cCode = toggleCouponBtn.getAttribute('data-toggle-coupon');
      var targetCoupon = state.coupons.find(function (x) { return x.code === cCode; });
      if (!targetCoupon) return;
      toggleCouponBtn.disabled = true;
      apiCall('/api/admin/coupons/toggle', { code: cCode, active: !targetCoupon.active }).then(function (res) {
        toggleCouponBtn.disabled = false;
        if (!res.ok || !res.json || !res.json.ok) {
          showToast(res.error || '切换优惠券状态失败', 'danger');
          return;
        }
        showToast(res.json.active ? '优惠券已启用' : '优惠券已停用', 'ok');
        loadCoupons();
      });
      return;
    }

    var editTutBtn = target.closest('[data-edit-tutorial]');
    if (editTutBtn) {
      openTutorialDrawer(editTutBtn.getAttribute('data-edit-tutorial'));
      return;
    }

    var toggleTutBtn = target.closest('[data-toggle-tutorial]');
    if (toggleTutBtn) {
      var tutSlug = toggleTutBtn.getAttribute('data-toggle-tutorial');
      var targetTut = state.tutorials.find(function (x) { return x.slug === tutSlug; });
      if (!targetTut) return;
      toggleTutBtn.disabled = true;
      apiCall('/api/admin/tutorials/toggle', { slug: tutSlug, active: !targetTut.active }).then(function (res) {
        toggleTutBtn.disabled = false;
        if (!res.ok || !res.json || res.json.ok === false) {
          showToast(res.error || '切换教程状态失败', 'danger');
          return;
        }
        showToast(!targetTut.active ? '教程已启用' : '教程已停用', 'ok');
        loadTutorials(true);
      });
      return;
    }

    var deleteTutBtn = target.closest('[data-delete-tutorial]');
    if (deleteTutBtn) {
      openTutorialDeleteModal(deleteTutBtn.getAttribute('data-delete-tutorial'));
      return;
    }

    var memTab = target.closest('[data-member-tab]');
    if (memTab) {
      state.memberTab = memTab.getAttribute('data-member-tab');
      if (state.memberTab === 'store' && state.memberFilter.status === 'REDEEMED') {
        state.memberFilter.status = '';
        loadMemberships();
      } else {
        renderMembershipsSection();
      }
      return;
    }
    var memSt = target.closest('[data-member-status]');
    if (memSt) {
      state.memberFilter.status = memSt.getAttribute('data-member-status');
      loadMemberships();
      return;
    }

    var toggleCode = target.closest('[data-toggle-code]');
    if (toggleCode) {
      ev.stopPropagation();
      var code = toggleCode.getAttribute('data-toggle-code');
      state.revealedCodes[code] = !state.revealedCodes[code];
      renderMembershipsSection();
      return;
    }

    var drawerToggle = target.closest('[data-drawer-toggle-code]');
    if (drawerToggle) {
      state.drawerRevealCode = !state.drawerRevealCode;
      renderOrderDrawer();
      return;
    }

    var restockBtn = target.closest('[data-select-stock-sku]');
    if (restockBtn) {
      var sku = restockBtn.getAttribute('data-select-stock-sku');
      var sel = $('stock-sku-select');
      if (sel) sel.value = sku;
      var card = $('stock-import-card');
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      var ta = $('stock-codes-input');
      if (ta) setTimeout(function () { ta.focus(); }, 250);
      return;
    }

    var jumpRestock = target.closest('[data-jump-restock]');
    if (jumpRestock) {
      var targetSku = jumpRestock.getAttribute('data-jump-restock');
      closeDrawer();
      state.memberTab = 'stock';
      setActiveTab('memberships');
      var sel2 = $('stock-sku-select');
      if (sel2) sel2.value = targetSku;
      var ta2 = $('stock-codes-input');
      if (ta2) setTimeout(function () { ta2.focus(); }, 200);
      return;
    }

    var memStatusBtn = target.closest('[data-member-status-action]');
    if (memStatusBtn) {
      ev.stopPropagation();
      openMemberStatusModal(
        memStatusBtn.getAttribute('data-membership-id'),
        memStatusBtn.getAttribute('data-member-status-action'),
        memStatusBtn.getAttribute('data-member-contact')
      );
      return;
    }

    var openOrd = target.closest('[data-open-order]');
    if (openOrd) {
      openOrderDrawer(openOrd.getAttribute('data-open-order'));
      return;
    }
  });

  /* ==================== Init ==================== */
  if (TUTORIALS_UI_ENABLED) {
    var tutSection = $('tutorials-section');
    if (tutSection) tutSection.classList.remove('hidden');
  }
  var saved = readSavedToken();
  if (saved.token) {
    verifyAndEnter(saved.token, saved.persist, true);
  } else {
    showAuthView('');
  }
})();
</script>
</body>
</html>
`;
