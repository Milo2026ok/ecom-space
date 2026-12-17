/**
 * 管理后台控制台 HTML（隐藏路径 /c/<CONSOLE_PATH> 返回的唯一页面）
 * ---------------------------------------------------------------------------
 * Stage 1 仅提供最小占位壳：不请求任何外部资源，内联脚本仅用于显示健康状态占位，
 * 满足 CSP（default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'）。
 * Stage 2 将由前端专项实现替换本文件内容（保持导出名 CONSOLE_HTML 不变）。
 */
export const CONSOLE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="referrer" content="no-referrer">
<title>管理后台</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; padding: 32px 20px; font: 15px/1.6 system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
  main { max-width: 720px; margin: 0 auto; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  p { margin: 8px 0; opacity: .85; }
  .card { border: 1px solid rgba(127,127,127,.35); border-radius: 12px; padding: 16px 18px; margin-top: 16px; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; }
  #status { font-weight: 600; }
</style>
</head>
<body>
<main>
  <h1>电商策库 · 管理后台</h1>
  <p>Stage 1 占位页面：后端管理接口与鉴权已就绪，完整界面将在后续阶段替换。</p>
  <div class="card">
    <p>服务状态：<span id="status">检测中…</span></p>
    <p>接口入口：<code>POST /api/admin/auth/verify</code> · <code>POST /api/admin/console/summary</code></p>
  </div>
</main>
<script>
(function () {
  var el = document.getElementById('status');
  if (!el) return;
  fetch('/api/health', { credentials: 'same-origin', cache: 'no-store' })
    .then(function (r) { return r.json(); })
    .then(function (h) { el.textContent = (h && h.ok ? '在线' : '异常') + (h && h.mode ? '（' + h.mode + '）' : ''); })
    .catch(function () { el.textContent = '无法连接'; });
})();
</script>
</body>
</html>
`;
