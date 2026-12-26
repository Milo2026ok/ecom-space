import { join, resolve } from 'node:path';
import { ensureArchive, writeFileAtomic } from './archive.js';
import { escapeHtml, safeJsonForScript } from './html-template.js';
import { rebuildGraphAnalysis } from './pm.js';
import type { GraphAnalysis, GraphNode } from './types.js';

interface PositionedNode extends GraphNode {
  x: number;
  y: number;
  r: number;
  labelY: number;
}

function distributeRowX(count: number, minX: number, maxX: number): number[] {
  if (count <= 0) return [];
  if (count === 1) return [Math.round((minX + maxX) / 2)];
  const step = (maxX - minX) / (count - 1);
  return Array.from({ length: count }, (_, idx) => Math.round(minX + step * idx));
}

function layoutGraphNodes(analysis: GraphAnalysis): PositionedNode[] {
  const width = 880;
  const height = 460;

  // Keep SVG uncluttered: prioritize highest-weight topics, articles, and tools
  const topicNodes = analysis.nodes.filter((n) => n.node_type === 'topic').slice(0, 12);
  const articleNodes = analysis.nodes.filter((n) => n.node_type === 'article').slice(0, 8);
  const toolNodes = analysis.nodes.filter((n) => n.node_type === 'tool').slice(0, 5);

  const positioned: PositionedNode[] = [];
  const maxTopicW = Math.max(1, ...topicNodes.map((n) => n.weight));

  // Band 1 (Top): Tool nodes
  const toolXs = distributeRowX(toolNodes.length, 130, width - 130);
  toolNodes.forEach((n, idx) => {
    const r = 11;
    const y = 44;
    positioned.push({
      ...n,
      x: toolXs[idx],
      y,
      r,
      labelY: y + r + 15,
    });
  });

  // Band 2 (Middle): Topic nodes in 1 or 2 spacious staggered rows so labels never collide
  const hasTools = toolNodes.length > 0;
  const hasArticles = articleNodes.length > 0;
  if (topicNodes.length <= 6) {
    const xs = distributeRowX(topicNodes.length, 100, width - 100);
    const baseY = hasTools && hasArticles ? 210 : hasArticles ? 165 : 225;
    topicNodes.forEach((n, idx) => {
      const r = Math.round(13 + (n.weight / maxTopicW) * 10);
      const y = baseY + (idx % 2 === 0 ? -24 : 26);
      positioned.push({
        ...n,
        x: xs[idx],
        y,
        r,
        labelY: y + r + 15,
      });
    });
  } else {
    const topCount = Math.ceil(topicNodes.length / 2);
    const topRow = topicNodes.slice(0, topCount);
    const botRow = topicNodes.slice(topCount);
    const topXs = distributeRowX(topRow.length, 92, width - 92);
    const botXs = distributeRowX(botRow.length, 126, width - 126);
    const yTop = hasTools ? 142 : 122;
    const yBot = hasArticles ? 256 : 272;

    topRow.forEach((n, idx) => {
      const r = Math.round(12 + (n.weight / maxTopicW) * 9);
      positioned.push({
        ...n,
        x: topXs[idx],
        y: yTop,
        r,
        labelY: yTop + r + 15,
      });
    });
    botRow.forEach((n, idx) => {
      const r = Math.round(12 + (n.weight / maxTopicW) * 9);
      positioned.push({
        ...n,
        x: botXs[idx],
        y: yBot,
        r,
        labelY: yBot + r + 15,
      });
    });
  }

  // Band 3 (Bottom): Article nodes with clear vertical margin
  if (articleNodes.length <= 4) {
    const artXs = distributeRowX(articleNodes.length, 130, width - 130);
    const y = 382;
    articleNodes.forEach((n, idx) => {
      const r = 10;
      positioned.push({
        ...n,
        x: artXs[idx],
        y,
        r,
        labelY: y + r + 16,
      });
    });
  } else {
    const artXs = distributeRowX(articleNodes.length, 96, width - 96);
    articleNodes.forEach((n, idx) => {
      const r = 9;
      const isUpper = idx % 2 === 0;
      const y = isUpper ? 356 : 410;
      positioned.push({
        ...n,
        x: artXs[idx],
        y,
        r,
        labelY: isUpper ? y + r + 14 : Math.min(height - 10, y + r + 15),
      });
    });
  }

  return positioned;
}

export function renderOfflineGraphHtml(analysis: GraphAnalysis): string {
  const nodes = layoutGraphNodes(analysis);
  const posMap = new Map(nodes.map((n) => [n.id, n]));

  const svgEdges = analysis.edges
    .map((e) => {
      const a = posMap.get(e.source);
      const b = posMap.get(e.target);
      if (!a || !b) return '';
      const stroke =
        e.relation === 'cooccurs' ? '#D97757' : e.relation === 'used_tool' ? '#5E7A64' : '#C9C2B2';
      const opacity = e.relation === 'cooccurs' ? '0.48' : '0.36';
      const sw = Math.min(3.2, Math.max(1, Number((0.8 + e.weight * 0.35).toFixed(1))));
      return `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${stroke}" stroke-width="${sw}" stroke-opacity="${opacity}"/>`;
    })
    .join('\n    ');

  const svgNodes = nodes
    .map((n) => {
      const fill =
        n.node_type === 'topic'
          ? n.kind === 'preference'
            ? '#B84B2A'
            : '#D97757'
          : n.node_type === 'tool'
            ? '#5E7A64'
            : '#E6DFD3';
      const stroke = n.node_type === 'article' ? '#8E887B' : '#FAF9F5';
      const maxChars = n.node_type === 'article' ? 8 : 9;
      const shortLabel = n.label.length > maxChars ? `${n.label.slice(0, maxChars - 1)}…` : n.label;
      return `<g class="g-node" data-id="${escapeHtml(n.id)}" tabindex="0" role="button" aria-label="${escapeHtml(n.label)}">
      <circle cx="${n.x}" cy="${n.y}" r="${n.r}" fill="${fill}" stroke="${stroke}" stroke-width="2"/>
      <text class="g-label" x="${n.x}" y="${n.labelY}" text-anchor="middle" fill="#141413" font-size="11.5">${escapeHtml(shortLabel)}</text>
    </g>`;
    })
    .join('\n    ');

  const maxWeekTotal = Math.max(1, ...analysis.weekly_trends.map((w) => w.total));
  const weekBars = analysis.weekly_trends
    .map((w) => {
      const pct = Math.round((w.total / maxWeekTotal) * 100);
      return `<div class="wk-col" title="${escapeHtml(w.week)}：文章 ${w.articles} / 笔记 ${w.notes} / 工具 ${w.tools}">
        <div class="wk-track"><div class="wk-fill" style="height:${Math.max(4, pct)}%"></div></div>
        <span class="wk-num">${w.total}</span>
        <span class="wk-lbl">${escapeHtml(w.week.slice(5))}</span>
      </div>`;
    })
    .join('');

  const topicCards =
    analysis.accumulated_topics.length > 0
      ? analysis.accumulated_topics
          .slice(0, 12)
          .map((t) => {
            const kindLabel =
              t.kind === 'preference' ? '显式偏好' : t.kind === 'mixed' ? '观察 + 偏好' : '客观观察';
            return `<button type="button" class="topic-pill" data-select-node="topic:${escapeHtml(t.topic)}">
              <strong>${escapeHtml(t.topic)}</strong>
              <span>${escapeHtml(kindLabel)} · 关联 ${t.article_count} 篇 · ${t.memory_count} 条记录</span>
            </button>`;
          })
          .join('')
      : '<p class="empty">还没有沉淀主题。归档一篇文章或记一条笔记后，图谱会自动生长。</p>';

  const risingList =
    analysis.rising_directions.length > 0
      ? analysis.rising_directions
          .map(
            (r) =>
              `<li><strong>${escapeHtml(r.topic)}</strong>：近半周期出现 ${r.recent_count} 次（较前半周期 +${r.delta}）</li>`,
          )
          .join('')
      : '<li>近期积累节奏平稳，继续按自己的节奏收藏即可。</li>';

  const extensionList =
    analysis.suggested_extensions.length > 0
      ? analysis.suggested_extensions
          .map(
            (s) =>
              `<li><strong>${escapeHtml(s.from_topic)} → ${escapeHtml(s.related_topic)}</strong>：${escapeHtml(s.reason)}</li>`,
          )
          .join('')
      : '<li>当多个主题产生交集时，这里会自动给出自然延伸线索。</li>';

  const obsList =
    analysis.observations.length > 0
      ? analysis.observations
          .slice(-8)
          .reverse()
          .map((o) => `<li><strong>${escapeHtml(o.title)}</strong><span class="muted"> · ${escapeHtml(o.created_at.slice(0, 10))}</span></li>`)
          .join('')
      : '<li>暂无客观观察记录。</li>';

  const prefList =
    analysis.preferences.length > 0
      ? analysis.preferences
          .slice(-8)
          .reverse()
          .map((p) => `<li><strong>${escapeHtml(p.title)}</strong><span class="muted"> · ${escapeHtml(p.created_at.slice(0, 10))}</span></li>`)
          .join('')
      : '<li>暂未声明显式偏好（可在偏好记录或笔记中随时补充）。</li>';

  const payload = {
    nodes: analysis.nodes,
    edges: analysis.edges,
    topics: analysis.accumulated_topics,
  };

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>个人知识积累与方向图谱 · 趣策库离线快照</title>
<style>
  :root {
    --bg: #FAF9F5;
    --surface: #F0EDE4;
    --card: #FFFFFF;
    --line: #DDD7C9;
    --line-strong: #C9C2B2;
    --ink: #141413;
    --ink-2: #57554E;
    --ink-3: #78756C;
    --clay: #D97757;
    --clay-deep: #B84B2A;
    --sage: #5E7A64;
    --oat: #E6DFD3;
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
    line-height: 1.6;
    padding: 24px 16px 56px;
  }
  .wrap { max-width: 1120px; margin: 0 auto; }
  .hero {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 16px;
    padding: 22px 26px;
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
  h1 { font-family: var(--font-serif); font-size: 26px; margin: 0 0 6px; }
  .subtitle { margin: 0; color: var(--ink-2); font-size: 14px; }
  .btn {
    border: 1px solid var(--clay-deep);
    background: var(--clay);
    color: #141413;
    font-weight: 600;
    font-size: 13px;
    padding: 7px 14px;
    border-radius: 8px;
    cursor: pointer;
    font-family: inherit;
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
    gap: 12px;
    margin-bottom: 18px;
  }
  .stat {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 14px 16px;
  }
  .stat-k { font-size: 12px; color: var(--ink-3); }
  .stat-v { font-size: 22px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }
  .panel {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 14px;
    padding: 18px 20px;
    margin-bottom: 18px;
  }
  .panel h2 { font-family: var(--font-serif); font-size: 18px; margin: 0 0 12px; }
  .graph-stage {
    display: grid;
    grid-template-columns: minmax(0, 2fr) minmax(260px, 1fr);
    gap: 16px;
    align-items: stretch;
  }
  @media (max-width: 820px) { .graph-stage { grid-template-columns: 1fr; } }
  .svg-box {
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 8px;
    overflow: hidden;
  }
  .svg-box svg { width: 100%; height: auto; display: block; }
  .g-node { cursor: pointer; outline: none; }
  .g-node:focus { outline: none; }
  .g-node:focus-visible circle { stroke: #141413; stroke-width: 3.5; filter: drop-shadow(0 0 4px rgba(184, 75, 42, 0.45)); }
  .g-node:hover circle, .g-node.active circle { stroke: #141413; stroke-width: 3; }
  .g-label {
    paint-order: stroke;
    stroke: #FAF9F5;
    stroke-width: 4px;
    stroke-linejoin: round;
    font-weight: 500;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    font-size: 12px;
    color: var(--ink-2);
    margin-top: 8px;
  }
  .dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 5px; vertical-align: middle; }
  .inspector {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 14px 16px;
    font-size: 13px;
  }
  .inspector h3 { font-family: var(--font-serif); font-size: 16px; margin: 0 0 8px; }
  .inspector ul { padding-left: 18px; margin: 8px 0 0; }
  .inspector li { margin-bottom: 5px; }
  .topic-grid { display: flex; flex-wrap: wrap; gap: 8px; }
  .topic-pill {
    border: 1px solid var(--line-strong);
    background: var(--bg);
    color: var(--ink);
    border-radius: 10px;
    padding: 8px 12px;
    cursor: pointer;
    text-align: left;
    font-family: inherit;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .topic-pill span { font-size: 11px; color: var(--ink-3); }
  .topic-pill:hover { border-color: var(--clay-deep); background: var(--surface); }
  .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 16px; }
  .wk-chart {
    display: flex;
    align-items: flex-end;
    gap: 8px;
    height: 120px;
    padding-top: 10px;
    overflow-x: auto;
  }
  .wk-col { flex: 1; min-width: 36px; display: flex; flex-direction: column; align-items: center; gap: 4px; }
  .wk-track { width: 100%; max-width: 28px; height: 76px; background: var(--surface); border-radius: 6px; display: flex; align-items: flex-end; overflow: hidden; }
  .wk-fill { width: 100%; background: var(--clay); border-radius: 6px 6px 0 0; }
  .wk-num { font-size: 11px; font-family: var(--font-mono); color: var(--ink-2); }
  .wk-lbl { font-size: 10px; color: var(--ink-3); }
  .muted { color: var(--ink-3); font-size: 12px; }
  .empty { color: var(--ink-3); font-size: 13px; margin: 0; }
  .footer { text-align: center; font-size: 12px; color: var(--ink-3); margin-top: 24px; }
  @media print {
    .no-print { display: none !important; }
    body { background: #FFFFFF; padding: 0; }
  }
</style>
</head>
<body>
<div class="wrap">
  <header class="hero">
    <div>
      <span class="badge">本机离线记忆图谱 · 零云端上传</span>
      <h1>个人知识积累与方向图谱</h1>
      <p class="subtitle">基于近 ${analysis.weeks} 周本机收藏与笔记自然整理，不打分、不催促</p>
    </div>
    <div class="no-print">
      <button class="btn" type="button" onclick="window.print()">打印 / 另存为 PDF</button>
    </div>
  </header>

  <section class="stats">
    <div class="stat"><div class="stat-k">本机归档文章</div><div class="stat-v">${analysis.totals.articles}</div></div>
    <div class="stat"><div class="stat-k">客观观察记忆</div><div class="stat-v">${analysis.totals.observations}</div></div>
    <div class="stat"><div class="stat-k">显式偏好记录</div><div class="stat-v">${analysis.totals.preferences}</div></div>
    <div class="stat"><div class="stat-k">本机工具运行</div><div class="stat-v">${analysis.totals.tools_run}</div></div>
  </section>

  <section class="panel">
    <h2>主题与文章关系图（点击节点反查本机关联资料）</h2>
    <div class="graph-stage">
      <div>
        <div class="svg-box">
          <svg viewBox="0 0 880 460" role="img" aria-label="个人知识关系图">
            ${svgEdges}
            ${svgNodes}
          </svg>
        </div>
        <div class="legend">
          <span><i class="dot" style="background:#D97757"></i>客观沉淀主题</span>
          <span><i class="dot" style="background:#B84B2A"></i>显式关注主题</span>
          <span><i class="dot" style="background:#E6DFD3;border:1px solid #8E887B"></i>本机文章</span>
          <span><i class="dot" style="background:#5E7A64"></i>常用工具</span>
        </div>
      </div>
      <aside class="inspector" id="node-inspector">
        <h3>节点详情</h3>
        <p class="muted">点击左侧任意节点或下方主题标签，查看它所连接的本机文章与相关主题。</p>
      </aside>
    </div>
  </section>

  <section class="panel">
    <h2>已沉淀主题</h2>
    <div class="topic-grid">${topicCards}</div>
  </section>

  <section class="panel">
    <h2>近 ${analysis.weeks} 周沉淀节奏</h2>
    <div class="wk-chart">${weekBars}</div>
  </section>

  <div class="grid-2">
    <section class="panel">
      <h2>近期上升方向</h2>
      <ul>${risingList}</ul>
      <h2 style="margin-top:16px">关联延伸建议</h2>
      <ul>${extensionList}</ul>
    </section>
    <section class="panel">
      <h2>客观观察 vs 显式偏好</h2>
      <p class="muted" style="margin-top:0">明确区分系统从本机文档提炼的「客观观察」与你亲口声明的「显式偏好」。</p>
      <h3 style="font-size:14px;margin:10px 0 6px">客观观察</h3>
      <ul>${obsList}</ul>
      <h3 style="font-size:14px;margin:12px 0 6px">显式偏好</h3>
      <ul>${prefList}</ul>
    </section>
  </div>

  <footer class="footer">离线单文件图谱 · 内容保存在你的电脑本机，断网可开（生成于 ${escapeHtml(analysis.generated_at)}）</footer>
</div>
<script id="quceku-graph-data" type="application/json">${safeJsonForScript(payload)}</script>
<script>
(function () {
  const el = document.getElementById('quceku-graph-data');
  const data = el ? JSON.parse(el.textContent || '{}') : { nodes: [], edges: [], topics: [] };
  const nodeMap = new Map((data.nodes || []).map((n) => [n.id, n]));
  const inspector = document.getElementById('node-inspector');

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function showNode(id) {
    const node = nodeMap.get(id);
    if (!node || !inspector) return;
    document.querySelectorAll('.g-node').forEach((g) => {
      g.classList.toggle('active', g.getAttribute('data-id') === id);
    });
    const linked = (data.edges || [])
      .filter((e) => e.source === id || e.target === id)
      .map((e) => {
        const otherId = e.source === id ? e.target : e.source;
        const other = nodeMap.get(otherId);
        return other ? { label: other.label, type: other.node_type, weight: e.weight, meta: other.meta || {} } : null;
      })
      .filter(Boolean);

    const typeName = node.node_type === 'topic' ? '主题节点' : node.node_type === 'article' ? '本机文章' : '常用工具';
    const typeLabel = (t) => (t === 'article' ? '文章' : t === 'topic' ? '主题' : t === 'tool' ? '工具' : t);
    const itemsHtml = linked.length
      ? '<ul>' + linked.map((l) => '<li>' + esc(l.label) + ' <span class="muted">（' + esc(typeLabel(l.type)) + '）</span></li>').join('') + '</ul>'
      : '<p class="muted">暂无直接连线节点。</p>';

    inspector.innerHTML =
      '<h3>' + esc(node.label) + '</h3>' +
      '<p class="muted">' + esc(typeName) + ' · 权重 ' + esc(node.weight) + '</p>' +
      itemsHtml;
  }

  document.querySelectorAll('.g-node').forEach((g) => {
    const id = g.getAttribute('data-id');
    g.addEventListener('click', () => id && showNode(id));
    g.addEventListener('keydown', (ev) => {
      if ((ev.key === 'Enter' || ev.key === ' ') && id) {
        ev.preventDefault();
        showNode(id);
      }
    });
  });

  document.querySelectorAll('[data-select-node]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-select-node');
      if (id) showNode(id);
    });
  });
})();
</script>
</body>
</html>`;
}

export function generateOfflineGraph(options?: {
  weeks?: number;
  outPath?: string;
  qucekuHome?: string;
}): {
  analysis: GraphAnalysis;
  archiveHtmlPath: string;
  outHtmlPath: string;
} {
  const archive = ensureArchive(options?.qucekuHome);
  const analysis = rebuildGraphAnalysis({
    weeks: options?.weeks ?? 12,
    qucekuHome: options?.qucekuHome,
  });
  const html = renderOfflineGraphHtml(analysis);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const archiveHtmlPath = join(archive.graphsDir, `graph-${stamp}.html`);
  writeFileAtomic(archiveHtmlPath, html);

  let outHtmlPath = archiveHtmlPath;
  if (options?.outPath) {
    outHtmlPath = resolve(options.outPath);
    writeFileAtomic(outHtmlPath, html);
  }

  return {
    analysis,
    archiveHtmlPath,
    outHtmlPath,
  };
}
