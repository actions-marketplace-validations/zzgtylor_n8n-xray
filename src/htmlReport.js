'use strict';

const pkg = require('../package.json');
const { resolveLang, escapeHtml, truncateText } = require('./utils/helpers');
const { isStickyNote, isOutboundSideEffectNode } = require('./utils/graph');

function shortNodeType(rawType) {
  const s = String(rawType || 'node');
  const parts = s.split('.');
  return parts[parts.length - 1] || s;
}

function visualWidthSlice(str, maxUnits = 20) {
  const chars = Array.from(String(str || ''));
  let units = 0;
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const w = ch.charCodeAt(0) > 255 ? 1.85 : 1;
    if (units + w > maxUnits) {
      return out + '…';
    }
    out += ch;
    units += w;
  }
  return out;
}

const NODE_THEMES = {
  added: {
    fill: 'rgba(16, 185, 129, 0.14)',
    stroke: '#10b981',
    badgeBg: '#059669',
    badgeFg: '#ecfdf5',
    dash: '',
  },
  modified: {
    fill: 'rgba(245, 158, 11, 0.14)',
    stroke: '#f59e0b',
    badgeBg: '#d97706',
    badgeFg: '#fffbeb',
    dash: '',
  },
  removed: {
    fill: 'rgba(239, 68, 68, 0.12)',
    stroke: '#ef4444',
    badgeBg: '#dc2626',
    badgeFg: '#fef2f2',
    dash: '6,4',
  },
  error: {
    fill: 'rgba(239, 68, 68, 0.16)',
    stroke: '#ef4444',
    badgeBg: '#dc2626',
    badgeFg: '#fef2f2',
    dash: '',
  },
  intercepted: {
    fill: 'rgba(168, 85, 247, 0.16)',
    stroke: '#a855f7',
    badgeBg: '#7e22ce',
    badgeFg: '#faf5ff',
    dash: '',
  },
  ai_subnode: {
    fill: 'rgba(56, 189, 248, 0.13)',
    stroke: '#38bdf8',
    badgeBg: '#0284c7',
    badgeFg: '#f0f9ff',
    dash: '5,3',
  },
  executed: {
    fill: 'rgba(16, 185, 129, 0.14)',
    stroke: '#10b981',
    badgeBg: '#059669',
    badgeFg: '#ecfdf5',
    dash: '',
  },
  skipped: {
    fill: 'rgba(100, 116, 139, 0.10)',
    stroke: '#64748b',
    badgeBg: '#475569',
    badgeFg: '#e2e8f0',
    dash: '4,4',
  },
  unchanged: {
    fill: 'rgba(148, 163, 184, 0.10)',
    stroke: '#64748b',
    badgeBg: '#334155',
    badgeFg: '#cbd5e1',
    dash: '',
  },
};

/**
 * Pure native inline SVG directed topology generator (zero external CDN / Mermaid dependency).
 * Uses cycle-safe BFS/DAG layered layout + cubic Bézier curves.
 */
function buildWorkflowTopologySvg({ nodes = [], edges = [], lang = 'zh', idPrefix = 'g0' } = {}) {
  const isEn = resolveLang(lang) === 'en';
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return `<div class="empty-note">${isEn ? 'No executable nodes in workflow.' : '该工作流暂无可执行节点。'}</div>`;
  }

  const nodeMap = new Map();
  for (const n of nodes) {
    if (n && n.name && !nodeMap.has(n.name)) {
      nodeMap.set(n.name, {
        name: String(n.name),
        type: String(n.type || 'node'),
        status: NODE_THEMES[n.status] ? n.status : 'unchanged',
        badge: n.badge || '',
        subtitle: n.subtitle || shortNodeType(n.type),
      });
    }
  }

  // Ensure endpoints referenced in edges exist
  for (const e of edges) {
    if (e?.from && !nodeMap.has(e.from)) {
      nodeMap.set(e.from, {
        name: String(e.from),
        type: 'node',
        status: e.status === 'removed' ? 'removed' : 'unchanged',
        badge: e.status === 'removed' ? '-' : '',
        subtitle: 'node',
      });
    }
    if (e?.to && !nodeMap.has(e.to)) {
      nodeMap.set(e.to, {
        name: String(e.to),
        type: 'node',
        status: e.status === 'removed' ? 'removed' : 'unchanged',
        badge: e.status === 'removed' ? '-' : '',
        subtitle: 'node',
      });
    }
  }

  const allNodes = Array.from(nodeMap.values());
  const outgoing = new Map(allNodes.map((n) => [n.name, []]));
  const inDegree = new Map(allNodes.map((n) => [n.name, 0]));
  const aiHostOf = new Map();

  for (const e of edges) {
    if (!e?.from || !e?.to) continue;
    if (e.connType && e.connType !== 'main') {
      aiHostOf.set(e.from, e.to);
      const sub = nodeMap.get(e.from);
      if (sub && sub.status === 'unchanged') {
        sub.status = 'ai_subnode';
        sub.badge = sub.badge || 'AI';
      }
      continue;
    }
    outgoing.get(e.from)?.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) || 0) + 1);
  }

  // Detect back-edges via DFS so cycles never cause infinite rank escalation
  const backEdges = new Set();
  const visitedDfs = new Set();
  const inStack = new Set();

  function dfsMark(u) {
    visitedDfs.add(u);
    inStack.add(u);
    for (const v of outgoing.get(u) || []) {
      if (inStack.has(v)) {
        backEdges.add(`${u}::${v}`);
      } else if (!visitedDfs.has(v)) {
        dfsMark(v);
      }
    }
    inStack.delete(u);
  }

  // Start DFS from zero-in-degree roots first, then any remaining cycle components
  for (const n of allNodes) {
    if ((inDegree.get(n.name) || 0) === 0 && !aiHostOf.has(n.name) && !visitedDfs.has(n.name)) {
      dfsMark(n.name);
    }
  }
  for (const n of allNodes) {
    if (!visitedDfs.has(n.name)) {
      dfsMark(n.name);
    }
  }

  // Assign layered column ranks along DAG edges
  const rank = new Map();
  for (const n of allNodes) {
    if (!aiHostOf.has(n.name)) rank.set(n.name, 0);
  }

  const maxPasses = Math.min(allNodes.length + 2, 40);
  for (let pass = 0; pass < maxPasses; pass++) {
    let updated = false;
    for (const e of edges) {
      if (!e?.from || !e?.to) continue;
      if (e.connType && e.connType !== 'main') continue;
      if (backEdges.has(`${e.from}::${e.to}`)) continue;
      const rFrom = rank.get(e.from) ?? 0;
      const rTo = rank.get(e.to) ?? 0;
      if (rFrom + 1 > rTo) {
        rank.set(e.to, rFrom + 1);
        updated = true;
      }
    }
    if (!updated) break;
  }

  // Align AI sub-nodes beneath their host column
  for (const [subName, hostName] of aiHostOf.entries()) {
    rank.set(subName, rank.get(hostName) ?? 0);
  }

  const columns = new Map();
  let maxRank = 0;
  for (const n of allNodes) {
    const r = rank.get(n.name) ?? 0;
    if (r > maxRank) maxRank = r;
    if (!columns.has(r)) columns.set(r, []);
    columns.get(r).push(n);
  }

  const NODE_W = 192;
  const NODE_H = 62;
  const GAP_X = 76;
  const GAP_Y = 28;
  const PAD_X = 36;
  const PAD_Y = 38;

  let maxRows = 1;
  for (const list of columns.values()) {
    if (list.length > maxRows) maxRows = list.length;
  }

  const hasBackEdges = backEdges.size > 0;
  const contentHeight = maxRows * NODE_H + (maxRows - 1) * GAP_Y;
  const svgWidth = Math.max(540, PAD_X * 2 + (maxRank + 1) * NODE_W + maxRank * GAP_X);
  const svgHeight = Math.max(170, PAD_Y * 2 + contentHeight + (hasBackEdges ? 58 : 10));

  const coords = new Map();
  for (let col = 0; col <= maxRank; col++) {
    const colNodes = columns.get(col) || [];
    const colH = colNodes.length * NODE_H + Math.max(0, colNodes.length - 1) * GAP_Y;
    const startY = PAD_Y + (contentHeight - colH) / 2;
    const x = PAD_X + col * (NODE_W + GAP_X);
    colNodes.forEach((n, idx) => {
      coords.set(n.name, {
        x,
        y: Math.round(startY + idx * (NODE_H + GAP_Y)),
      });
    });
  }

  const svgParts = [];
  svgParts.push(
    `<svg class="xray-topology-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgWidth} ${svgHeight}" width="100%" role="img" aria-label="${escapeHtml(
      isEn ? 'n8n Workflow Directed Topology' : 'n8n 工作流有向拓扑图'
    )}">`
  );

  // Defs: grid & arrow markers
  svgParts.push(`  <defs>
    <pattern id="${idPrefix}-grid" width="20" height="20" patternUnits="userSpaceOnUse">
      <circle cx="2" cy="2" r="1" fill="rgba(148, 163, 184, 0.16)" />
    </pattern>
    <marker id="${idPrefix}-arrow-default" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#64748b" />
    </marker>
    <marker id="${idPrefix}-arrow-added" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#10b981" />
    </marker>
    <marker id="${idPrefix}-arrow-removed" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#ef4444" />
    </marker>
    <marker id="${idPrefix}-arrow-ai" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#38bdf8" />
    </marker>
    <marker id="${idPrefix}-arrow-loop" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#f59e0b" />
    </marker>
  </defs>`);

  svgParts.push(`  <rect width="${svgWidth}" height="${svgHeight}" rx="14" fill="url(#${idPrefix}-grid)" />`);

  // Render edges
  for (const e of edges) {
    const pFrom = coords.get(e.from);
    const pTo = coords.get(e.to);
    if (!pFrom || !pTo) continue;

    const isAiEdge = Boolean(e.connType && e.connType !== 'main');
    const isBack = !isAiEdge && backEdges.has(`${e.from}::${e.to}`);

    let stroke = '#64748b';
    let strokeWidth = 1.8;
    let dash = '';
    let marker = `url(#${idPrefix}-arrow-default)`;

    if (e.status === 'added') {
      stroke = '#10b981';
      strokeWidth = 2.4;
      marker = `url(#${idPrefix}-arrow-added)`;
    } else if (e.status === 'removed') {
      stroke = '#ef4444';
      strokeWidth = 2;
      dash = '5,4';
      marker = `url(#${idPrefix}-arrow-removed)`;
    } else if (isAiEdge) {
      stroke = '#38bdf8';
      strokeWidth = 1.8;
      dash = '4,4';
      marker = `url(#${idPrefix}-arrow-ai)`;
    } else if (isBack) {
      stroke = '#f59e0b';
      strokeWidth = 2.2;
      dash = '6,4';
      marker = `url(#${idPrefix}-arrow-loop)`;
    }

    let pathD;
    let labelX = 0;
    let labelY = 0;

    if (isAiEdge && pFrom.x === pTo.x) {
      const xMid = pFrom.x + NODE_W / 2;
      const y1 = pFrom.y > pTo.y ? pFrom.y : pFrom.y + NODE_H;
      const y2 = pFrom.y > pTo.y ? pTo.y + NODE_H : pTo.y;
      pathD = `M ${xMid} ${y1} L ${xMid} ${y2}`;
      labelX = xMid + 8;
      labelY = (y1 + y2) / 2;
    } else if (isBack) {
      const x1 = pFrom.x + NODE_W / 2;
      const y1 = pFrom.y + NODE_H;
      const x2 = pTo.x + NODE_W / 2;
      const y2 = pTo.y + NODE_H;
      const arcBottom = PAD_Y + contentHeight + 44;
      pathD = `M ${x1} ${y1} C ${x1} ${arcBottom}, ${x2} ${arcBottom}, ${x2} ${y2 + 2}`;
      labelX = (x1 + x2) / 2;
      labelY = arcBottom - 10;
    } else {
      const x1 = pFrom.x + NODE_W;
      const y1 = pFrom.y + NODE_H / 2 + (e.outputIndex > 0 ? 10 : 0);
      const x2 = pTo.x - 2;
      const y2 = pTo.y + NODE_H / 2;
      const dx = Math.max(32, Math.abs(x2 - x1) * 0.45);
      pathD = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
      labelX = (x1 + x2) / 2;
      labelY = (y1 + y2) / 2 - 6;
    }

    const dashAttr = dash ? ` stroke-dasharray="${dash}"` : '';
    svgParts.push(
      `  <path d="${pathD}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"${dashAttr} marker-end="${marker}" />`
    );

    const edgeLabel =
      e.label ||
      (isAiEdge
        ? e.connType
        : isBack
        ? isEn
          ? 'loopback'
          : '回环'
        : e.outputIndex > 0
        ? `#${e.outputIndex}`
        : '');

    if (edgeLabel) {
      svgParts.push(
        `  <text x="${Math.round(labelX)}" y="${Math.round(labelY)}" text-anchor="middle" font-size="10.5" fill="${stroke}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeHtml(
          truncateText(edgeLabel, 22)
        )}</text>`
      );
    }
  }

  // Render node cards
  for (const n of allNodes) {
    const pos = coords.get(n.name);
    if (!pos) continue;
    const theme = NODE_THEMES[n.status] || NODE_THEMES.unchanged;
    const dashAttr = theme.dash ? ` stroke-dasharray="${theme.dash}"` : '';
    const opacityAttr = n.status === 'skipped' ? ' opacity="0.68"' : '';
    const titleShort = visualWidthSlice(n.name, 19);
    const subShort = truncateText(n.subtitle || shortNodeType(n.type), 25);

    svgParts.push(`  <g class="wf-node wf-node-${escapeHtml(n.status)}" transform="translate(${pos.x}, ${pos.y})"${opacityAttr}>`);
    svgParts.push(`    <title>${escapeHtml(n.name)} (${escapeHtml(n.type)})</title>`);
    svgParts.push(
      `    <rect width="${NODE_W}" height="${NODE_H}" rx="11" ry="11" fill="${theme.fill}" stroke="${theme.stroke}" stroke-width="1.8"${dashAttr} />`
    );

    if (n.badge) {
      const badgeStr = truncateText(n.badge, 10);
      const badgeW = Math.max(24, Math.min(72, badgeStr.length * 7 + 12));
      svgParts.push(
        `    <rect x="${NODE_W - badgeW - 8}" y="8" width="${badgeW}" height="18" rx="9" fill="${theme.badgeBg}" />`
      );
      svgParts.push(
        `    <text x="${NODE_W - badgeW / 2 - 8}" y="20.5" text-anchor="middle" font-size="10" font-weight="700" fill="${theme.badgeFg}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeHtml(
          badgeStr
        )}</text>`
      );
    }

    svgParts.push(
      `    <text class="svg-node-title" x="12" y="25" font-size="12.5" font-weight="600" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif">${escapeHtml(
        titleShort
      )}</text>`
    );
    svgParts.push(
      `    <text class="svg-node-sub" x="12" y="45" font-size="10.5" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeHtml(
        subShort
      )}</text>`
    );
    svgParts.push(`  </g>`);
  }

  svgParts.push('</svg>');
  return svgParts.join('\n');
}

function extractWorkflowEdgesList(workflow) {
  const list = [];
  const connections = workflow?.connections || {};
  for (const [from, connTypes] of Object.entries(connections)) {
    if (!connTypes || typeof connTypes !== 'object') continue;
    for (const [connType, branches] of Object.entries(connTypes)) {
      if (!Array.isArray(branches)) continue;
      branches.forEach((targets, outputIndex) => {
        if (!Array.isArray(targets)) return;
        for (const t of targets) {
          if (!t?.node) continue;
          list.push({
            from,
            to: t.node,
            connType,
            outputIndex,
            inputIndex: t.index ?? 0,
            status: 'unchanged',
          });
        }
      });
    }
  }
  return list;
}

function buildDiffTopologySpec(diffResult, newWf, lang = 'zh') {
  const isEn = resolveLang(lang) === 'en';
  const nodes = [];

  for (const n of diffResult.unchangedNodes || []) {
    nodes.push({
      name: n.name,
      type: n.type,
      status: 'unchanged',
      badge: '',
      subtitle: shortNodeType(n.type),
    });
  }
  for (const n of diffResult.modifiedNodes || []) {
    nodes.push({
      name: n.name,
      type: n.type,
      status: 'modified',
      badge: '~ MOD',
      subtitle: n.oldName
        ? `${isEn ? 'was' : '原'}: ${n.oldName}`
        : shortNodeType(n.type),
    });
  }
  for (const n of diffResult.addedNodes || []) {
    nodes.push({
      name: n.name,
      type: n.type,
      status: 'added',
      badge: '+ NEW',
      subtitle: shortNodeType(n.type),
    });
  }
  for (const n of diffResult.removedNodes || []) {
    nodes.push({
      name: n.name,
      type: n.type,
      status: 'removed',
      badge: '- DEL',
      subtitle: shortNodeType(n.type),
    });
  }

  const addedKeys = new Set((diffResult.addedConnections || []).map((e) => e.key));
  const edges = [];

  if (newWf && newWf.connections) {
    for (const e of extractWorkflowEdgesList(newWf)) {
      const key = `${e.from}::${e.connType}::${e.outputIndex}::${e.to}::${e.inputIndex}`;
      const isAdded = addedKeys.has(key);
      edges.push({
        ...e,
        status: isAdded ? 'added' : 'unchanged',
        label: isAdded ? (isEn ? '+ added' : '+ 新增') : '',
      });
    }
  } else {
    for (const e of diffResult.addedConnections || []) {
      edges.push({
        from: e.from,
        to: e.to,
        connType: e.connType,
        outputIndex: e.outputIndex,
        status: 'added',
        label: isEn ? '+ added' : '+ 新增',
      });
    }
  }

  for (const e of diffResult.removedConnections || []) {
    edges.push({
      from: e.from,
      to: e.to,
      connType: e.connType,
      outputIndex: e.outputIndex,
      status: 'removed',
      label: isEn ? '- removed' : '- 移除',
    });
  }

  return { nodes, edges, lang };
}

function buildLintTopologySpec(lintResult, workflow, lang = 'zh') {
  const execNodes = Array.isArray(workflow?.nodes)
    ? workflow.nodes.filter((n) => n && !isStickyNote(n))
    : [];
  const findingsByNode = new Map();
  for (const f of lintResult.findings || []) {
    if (!findingsByNode.has(f.nodeName)) findingsByNode.set(f.nodeName, []);
    findingsByNode.get(f.nodeName).push(f);
  }

  const nodes = execNodes.map((n) => {
    const list = findingsByNode.get(n.name) || [];
    const hasErr = list.some((f) => f.severity === 'error');
    const hasWarn = list.some((f) => f.severity === 'warning');
    let status = 'unchanged';
    let badge = 'OK';
    if (hasErr) {
      status = 'error';
      badge = list.find((f) => f.severity === 'error').ruleId;
    } else if (hasWarn) {
      status = 'modified';
      badge = list[0].ruleId;
    }
    return {
      name: n.name,
      type: n.type,
      status,
      badge,
      subtitle: shortNodeType(n.type),
    };
  });

  const edges = extractWorkflowEdgesList(workflow);
  return { nodes, edges, lang };
}

function buildReplayTopologySpec(replayResult, workflow, lang = 'zh') {
  const execNodes = Array.isArray(workflow?.nodes)
    ? workflow.nodes.filter((n) => n && !isStickyNote(n))
    : [];

  const skippedSet = new Set(replayResult.skippedUpstreamNodes || []);
  const interceptedSet = new Set((replayResult.interceptedSideEffects || []).map((s) => s.nodeName));
  const executedSet = new Set((replayResult.executedNodes || []).map((s) => s.nodeName));
  const crashNode = replayResult.error?.nodeName || null;

  const nodes =
    execNodes.length > 0
      ? execNodes.map((n) => {
          if (crashNode === n.name) {
            return { name: n.name, type: n.type, status: 'error', badge: 'CRASH', subtitle: shortNodeType(n.type) };
          }
          if (interceptedSet.has(n.name)) {
            return {
              name: n.name,
              type: n.type,
              status: 'intercepted',
              badge: 'BLOCKED',
              subtitle: shortNodeType(n.type),
            };
          }
          if (executedSet.has(n.name)) {
            return { name: n.name, type: n.type, status: 'executed', badge: 'RUN', subtitle: shortNodeType(n.type) };
          }
          if (skippedSet.has(n.name)) {
            return { name: n.name, type: n.type, status: 'skipped', badge: '0-TOK', subtitle: shortNodeType(n.type) };
          }
          if (isOutboundSideEffectNode(n)) {
            return {
              name: n.name,
              type: n.type,
              status: 'unchanged',
              badge: 'IDLE',
              subtitle: shortNodeType(n.type),
            };
          }
          return { name: n.name, type: n.type, status: 'unchanged', badge: '', subtitle: shortNodeType(n.type) };
        })
      : (replayResult.executedNodes || []).map((s) => ({
          name: s.nodeName,
          type: s.nodeType,
          status: s.mode === 'intercepted' ? 'intercepted' : 'executed',
          badge: s.mode === 'intercepted' ? 'BLOCKED' : 'RUN',
          subtitle: shortNodeType(s.nodeType),
        }));

  const edges =
    execNodes.length > 0
      ? extractWorkflowEdgesList(workflow)
      : (replayResult.executedNodes || [])
          .slice(0, -1)
          .map((s, idx) => ({
            from: s.nodeName,
            to: replayResult.executedNodes[idx + 1].nodeName,
            connType: 'main',
            outputIndex: 0,
            status: 'added',
          }));

  return { nodes, edges, lang };
}

function wrapSelfContainedHtml({ title, subtitle, badgeHtml, bodyHtml, lang = 'zh' }) {
  const isEn = resolveLang(lang) === 'en';
  const htmlLang = isEn ? 'en' : 'zh-CN';
  const toggleLabel = isEn ? 'Toggle Theme' : '切换明暗主题';
  const footerNote = isEn
    ? `Generated offline by n8n-xray v${pkg.version} · Zero Runtime Dependencies · 100% Self-Contained Single HTML`
    : `由 n8n-xray v${pkg.version} 本地离线生成 · 零第三方依赖 · 100% 单文件自包含可视化报告`;

  return `<!DOCTYPE html>
<html lang="${htmlLang}" data-theme="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)} — n8n-xray v${escapeHtml(pkg.version)}</title>
  <style>
    :root {
      --bg: #0b1120;
      --bg-card: #111827;
      --bg-elevated: #1e293b;
      --bg-code: #090d16;
      --text: #f1f5f9;
      --text-muted: #94a3b8;
      --border: #1e293b;
      --accent: #38bdf8;
      --green: #10b981;
      --amber: #f59e0b;
      --red: #ef4444;
      --purple: #a855f7;
      --svg-title: #f8fafc;
      --svg-sub: #94a3b8;
    }
    html[data-theme="light"] {
      --bg: #f8fafc;
      --bg-card: #ffffff;
      --bg-elevated: #f1f5f9;
      --bg-code: #0f172a;
      --text: #0f172a;
      --text-muted: #475569;
      --border: #e2e8f0;
      --accent: #0284c7;
      --svg-title: #0f172a;
      --svg-sub: #475569;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      line-height: 1.55;
    }
    .container {
      max-width: 1180px;
      margin: 0 auto;
      padding: 28px 20px 56px;
    }
    .topbar {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      padding: 22px 26px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 16px;
      margin-bottom: 22px;
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.18);
    }
    .brand-tag {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--accent);
      margin-bottom: 6px;
    }
    .topbar h1 {
      margin: 0;
      font-size: 22px;
      font-weight: 700;
    }
    .subtitle {
      margin: 4px 0 0;
      font-size: 13.5px;
      color: var(--text-muted);
    }
    .topbar-actions {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .theme-btn {
      background: var(--bg-elevated);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 8px 14px;
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .theme-btn:hover { border-color: var(--accent); }
    .status-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 7px 14px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 700;
    }
    .pill-pass { background: rgba(16, 185, 129, 0.16); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.4); }
    .pill-fail { background: rgba(239, 68, 68, 0.16); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.4); }
    .pill-info { background: rgba(56, 189, 248, 0.16); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.4); }
    html[data-theme="light"] .pill-pass { color: #047857; }
    html[data-theme="light"] .pill-fail { color: #b91c1c; }
    html[data-theme="light"] .pill-info { color: #0369a1; }

    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
      gap: 14px;
      margin-bottom: 22px;
    }
    .kpi-card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 16px 18px;
    }
    .kpi-label {
      font-size: 12px;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .kpi-val {
      font-size: 26px;
      font-weight: 800;
      margin-top: 4px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .kpi-sub { font-size: 12px; color: var(--text-muted); margin-top: 2px; }
    .c-green { color: var(--green); }
    .c-amber { color: var(--amber); }
    .c-red { color: var(--red); }
    .c-purple { color: var(--purple); }
    .c-cyan { color: var(--accent); }

    .card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 20px 24px;
      margin-bottom: 20px;
    }
    .card h2 {
      margin: 0 0 14px;
      font-size: 16.5px;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .overview-banner {
      padding: 14px 16px;
      border-radius: 12px;
      background: var(--bg-elevated);
      border-left: 4px solid var(--accent);
      font-size: 14px;
      margin-bottom: 14px;
    }
    .svg-scroll {
      width: 100%;
      overflow-x: auto;
      border-radius: 12px;
      border: 1px solid var(--border);
      background: rgba(15, 23, 42, 0.35);
      padding: 8px;
    }
    html[data-theme="light"] .svg-scroll { background: #f8fafc; }
    .svg-node-title { fill: var(--svg-title); }
    .svg-node-sub { fill: var(--svg-sub); }
    .legend {
      display: flex;
      flex-wrap: wrap;
      gap: 14px;
      margin-top: 10px;
      font-size: 12px;
      color: var(--text-muted);
    }
    .legend-item { display: inline-flex; align-items: center; gap: 6px; }
    .dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; }

    .change-list { list-style: none; padding: 0; margin: 0; }
    .change-list li {
      padding: 10px 14px;
      border-bottom: 1px solid var(--border);
      font-size: 14px;
      display: flex;
      align-items: flex-start;
      gap: 10px;
    }
    .change-list li:last-child { border-bottom: none; }
    .diff-box {
      margin-top: 12px;
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12.5px;
    }
    .diff-head {
      background: var(--bg-elevated);
      padding: 7px 12px;
      font-weight: 600;
      color: var(--text-muted);
    }
    .diff-del {
      background: rgba(239, 68, 68, 0.12);
      color: #fca5a5;
      padding: 6px 12px;
      white-space: pre-wrap;
      word-break: break-all;
    }
    .diff-add {
      background: rgba(16, 185, 129, 0.12);
      color: #6ee7b7;
      padding: 6px 12px;
      white-space: pre-wrap;
      word-break: break-all;
    }
    html[data-theme="light"] .diff-del { color: #991b1b; }
    html[data-theme="light"] .diff-add { color: #065f46; }
    .diff-hunk {
      background: rgba(56, 189, 248, 0.12);
      color: #7dd3fc;
      padding: 4px 12px;
      font-weight: 600;
    }
    .diff-ctx {
      color: var(--text-muted);
      padding: 3px 12px;
      white-space: pre-wrap;
      word-break: break-all;
    }
    html[data-theme="light"] .diff-hunk { color: #0369a1; }

    table.xray-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13.5px;
    }
    table.xray-table th, table.xray-table td {
      text-align: left;
      padding: 11px 12px;
      border-bottom: 1px solid var(--border);
      vertical-align: top;
    }
    table.xray-table th {
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-muted);
      background: var(--bg-elevated);
    }
    code.inline-code {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      padding: 2px 6px;
      border-radius: 5px;
      background: var(--bg-elevated);
    }
    pre.code-block {
      margin: 8px 0 0;
      padding: 14px;
      border-radius: 10px;
      background: var(--bg-code);
      color: #e2e8f0;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12.5px;
      overflow-x: auto;
    }
    details.payload-drawer {
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 10px 14px;
      margin-bottom: 10px;
      background: var(--bg-elevated);
    }
    details.payload-drawer summary {
      cursor: pointer;
      font-weight: 600;
      font-size: 13.5px;
    }
    .empty-note {
      padding: 18px;
      color: var(--text-muted);
      font-size: 14px;
    }
    .footer {
      text-align: center;
      margin-top: 32px;
      font-size: 12.5px;
      color: var(--text-muted);
    }
  </style>
</head>
<body>
  <div class="container">
    <header class="topbar">
      <div>
        <div class="brand-tag">🩻 n8n-xray v${escapeHtml(pkg.version)} · X-Ray Engineering Suite</div>
        <h1>${escapeHtml(title)}</h1>
        ${subtitle ? `<p class="subtitle">${escapeHtml(subtitle)}</p>` : ''}
      </div>
      <div class="topbar-actions">
        ${badgeHtml || ''}
        <button class="theme-btn" type="button" onclick="var h=document.documentElement;h.setAttribute('data-theme',h.getAttribute('data-theme')==='dark'?'light':'dark')">${escapeHtml(
          toggleLabel
        )}</button>
      </div>
    </header>
    ${bodyHtml}
    <footer class="footer">${escapeHtml(footerNote)}</footer>
  </div>
</body>
</html>`;
}

function renderDiffSectionBody(diffResult, { newWf, lang = 'zh', idPrefix = 'diff' } = {}) {
  const isEn = resolveLang(lang) === 'en';
  const topoSpec = buildDiffTopologySpec(diffResult, newWf, lang);
  const svgHtml = buildWorkflowTopologySvg({ ...topoSpec, idPrefix });

  const fieldDiffCards = [];
  for (const mod of diffResult.modifiedNodes || []) {
    const codeDiffFields = new Set((mod.codeDiffs || []).map((cd) => cd.field));
    for (const cd of mod.codeDiffs || []) {
      const diffLinesHtml = String(cd.unifiedDiff || '')
        .split('\n')
        .map((line) => {
          const escaped = escapeHtml(line);
          if (line.startsWith('@@')) {
            return `<div class="diff-hunk">${escaped}</div>`;
          }
          if (line.startsWith('+')) {
            return `<div class="diff-add">${escaped}</div>`;
          }
          if (line.startsWith('-')) {
            return `<div class="diff-del">${escaped}</div>`;
          }
          return `<div class="diff-ctx">${escaped}</div>`;
        })
        .join('');
      fieldDiffCards.push(`<div class="diff-box">
        <div class="diff-head">[${escapeHtml(mod.name)}] · ${escapeHtml(cd.field)} (Unified Diff)</div>
        ${diffLinesHtml}
      </div>`);
    }
    for (const fc of (mod.fieldChanges || []).filter((x) => !codeDiffFields.has(x.field)).slice(0, 6)) {
      fieldDiffCards.push(`<div class="diff-box">
        <div class="diff-head">[${escapeHtml(mod.name)}] · ${escapeHtml(fc.field)}</div>
        <div class="diff-del">- ${escapeHtml(JSON.stringify(fc.before))}</div>
        <div class="diff-add">+ ${escapeHtml(JSON.stringify(fc.after))}</div>
      </div>`);
    }
  }

  return `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">${isEn ? 'Real Logic Changes' : '真实逻辑变更'}</div>
        <div class="kpi-val c-amber">${diffResult.logicChangeCount}</div>
        <div class="kpi-sub">${isEn ? 'Semantic parameter & edge diffs' : '剥离画布干扰后的核心改动'}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${isEn ? 'UI Noise Filtered' : '已剥离 UI 噪音'}</div>
        <div class="kpi-val c-cyan">${diffResult.noise.totalFilteredCount}</div>
        <div class="kpi-sub">${
          isEn
            ? `${diffResult.noise.movedNodes.length} moved nodes · ${diffResult.noise.topLevelMetaChanges.length} meta fields`
            : `${diffResult.noise.movedNodes.length} 个坐标移动 · ${diffResult.noise.topLevelMetaChanges.length} 项元数据`
        }</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${isEn ? 'Added / Modified' : '新增 / 修改节点'}</div>
        <div class="kpi-val c-green">+${diffResult.addedNodes.length} / ~${diffResult.modifiedNodes.length}</div>
        <div class="kpi-sub">${
          isEn
            ? `-${diffResult.removedNodes.length} removed · ${diffResult.unchangedNodes.length} unchanged`
            : `-${diffResult.removedNodes.length} 删除 · ${diffResult.unchangedNodes.length} 未变`
        }</div>
      </div>
    </div>

    <section class="card">
      <h2>🗺️ ${isEn ? 'Directed Logic Diff Topology (Inline SVG)' : '工作流逻辑变更拓扑图 (纯原生内联 SVG)'}</h2>
      <div class="overview-banner">${escapeHtml(diffResult.overview)}</div>
      <div class="svg-scroll">${svgHtml}</div>
      <div class="legend">
        <span class="legend-item"><span class="dot" style="background:#10b981"></span>${isEn ? 'Added (+)' : '新增节点 (+)'}</span>
        <span class="legend-item"><span class="dot" style="background:#f59e0b"></span>${isEn ? 'Modified (~)' : '修改节点 (~)'}</span>
        <span class="legend-item"><span class="dot" style="background:#ef4444"></span>${isEn ? 'Removed (-)' : '删除节点 (-)'}</span>
        <span class="legend-item"><span class="dot" style="background:#38bdf8"></span>${isEn ? 'AI Sub-node' : 'AI 挂载子节点'}</span>
        <span class="legend-item"><span class="dot" style="background:#64748b"></span>${isEn ? 'Unchanged' : '未变节点'}</span>
      </div>
    </section>

    <section class="card">
      <h2>📝 ${isEn ? 'Human-Readable Change Summary & Parameter Diffs' : '人话逻辑改动清单与参数前后对比'}</h2>
      ${
        diffResult.humanSummaries.length === 0
          ? `<div class="empty-note">${
              isEn ? 'No semantic logic changes found (canvas/metadata noise only).' : '无真实业务逻辑改动（仅包含画布排版或元数据变更）。'
            }</div>`
          : `<ul class="change-list">${diffResult.humanSummaries
              .map((s, idx) => `<li><code class="inline-code">#${idx + 1}</code><span>${escapeHtml(s)}</span></li>`)
              .join('')}</ul>`
      }
      ${fieldDiffCards.join('\n')}
    </section>
  `;
}

function renderLintSectionBody(lintResult, { workflow, sanitizeSummary, lang = 'zh', idPrefix = 'lint' } = {}) {
  const isEn = resolveLang(lang) === 'en';
  const topoHtml =
    workflow && Array.isArray(workflow.nodes)
      ? `<section class="card">
          <h2>🗺️ ${isEn ? 'Security & Loop X-Ray Topology (Inline SVG)' : '工作流安全与环路透视拓扑图 (内联 SVG)'}</h2>
          <div class="svg-scroll">${buildWorkflowTopologySvg({
            ...buildLintTopologySpec(lintResult, workflow, lang),
            idPrefix,
          })}</div>
        </section>`
      : '';

  const sanitizeBanner = sanitizeSummary
    ? `<div class="overview-banner" style="border-left-color:#10b981">🧼 ${escapeHtml(
        isEn
          ? `Sanitized template exported to ${sanitizeSummary.outputPath} (secrets: ${sanitizeSummary.stats.secretsRedacted}, webhooks: ${sanitizeSummary.stats.webhooksRedacted}, credentials: ${sanitizeSummary.stats.credentialsScrubbed})`
          : `已导出脱敏模板至 ${sanitizeSummary.outputPath}（清理明文密钥 ${sanitizeSummary.stats.secretsRedacted} 处、私密 Webhook ${sanitizeSummary.stats.webhooksRedacted} 处、凭证 ID ${sanitizeSummary.stats.credentialsScrubbed} 处）`
      )}</div>`
    : '';

  return `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">${isEn ? 'Executable Nodes' : '执行节点数'}</div>
        <div class="kpi-val">${lintResult.nodeCount}</div>
        <div class="kpi-sub">${escapeHtml(lintResult.workflowName)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${isEn ? 'Blocking Errors' : '高危阻断错误 (Error)'}</div>
        <div class="kpi-val ${lintResult.errorCount > 0 ? 'c-red' : 'c-green'}">${lintResult.errorCount}</div>
        <div class="kpi-sub">SEC001 · REF001 · LOOP001</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${isEn ? 'Warnings' : '稳定性警告 (Warning)'}</div>
        <div class="kpi-val ${lintResult.warningCount > 0 ? 'c-amber' : 'c-green'}">${lintResult.warningCount}</div>
        <div class="kpi-sub">REF002 · LOOP002 · REL001/002</div>
      </div>
    </div>
    ${sanitizeBanner}
    ${topoHtml}
    <section class="card">
      <h2>🛡️ ${isEn ? 'Security, Reference & Loop Findings' : '安全、断链与死循环排雷明细'}</h2>
      ${
        lintResult.findings.length === 0
          ? `<div class="empty-note">✅ ${
              isEn
                ? 'All clear! Zero hardcoded secrets, broken node references, infinite loops, or orphan nodes.'
                : '体检全绿通过！未发现硬编码密钥、节点改名断链、死循环或孤立废弃节点。'
            }</div>`
          : `<table class="xray-table">
              <thead>
                <tr>
                  <th>${isEn ? 'Severity' : '级别'}</th>
                  <th>${isEn ? 'Rule' : '规则'}</th>
                  <th>${isEn ? 'Node & Path' : '节点与位置'}</th>
                  <th>${isEn ? 'Finding' : '隐患详情'}</th>
                  <th>${isEn ? 'Remediation' : '修复建议'}</th>
                </tr>
              </thead>
              <tbody>
                ${lintResult.findings
                  .map(
                    (f) => `<tr>
                    <td><span class="status-pill ${f.severity === 'error' ? 'pill-fail' : 'pill-info'}">${
                      f.severity === 'error' ? 'ERROR' : 'WARN'
                    }</span></td>
                    <td><code class="inline-code">${escapeHtml(f.ruleId)}</code></td>
                    <td><strong>${escapeHtml(f.nodeName)}</strong><br/><span style="font-size:11.5px;color:var(--text-muted)">${escapeHtml(
                      f.path
                    )}</span></td>
                    <td>${escapeHtml(f.message)}</td>
                    <td>${escapeHtml(f.suggestion)}</td>
                  </tr>`
                  )
                  .join('')}
              </tbody>
            </table>`
      }
    </section>
  `;
}

function renderReplaySectionBody(replayResult, { workflow, lang = 'zh', idPrefix = 'replay' } = {}) {
  const isEn = resolveLang(lang) === 'en';
  const topoSpec = buildReplayTopologySpec(replayResult, workflow, lang);
  const svgHtml = buildWorkflowTopologySvg({ ...topoSpec, idPrefix });

  const errorCard = replayResult.error
    ? `<section class="card" style="border-color:rgba(239,68,68,0.5)">
        <h2 class="c-red">💥 ${isEn ? 'Crash Site Diagnostics' : '崩溃现场诊断'}</h2>
        <p><strong>${isEn ? 'Failed Node' : '报错节点'}:</strong> <code class="inline-code">${escapeHtml(
        replayResult.error.nodeName
      )}</code> (${escapeHtml(replayResult.error.nodeType || 'unknown')})</p>
        <p><strong>${isEn ? 'Exception' : '异常原因'}:</strong> <code class="inline-code">${escapeHtml(
        replayResult.error.message
      )}</code></p>
        ${
          replayResult.error.hint
            ? `<div class="overview-banner" style="border-left-color:#f59e0b;margin-top:10px">💡 ${escapeHtml(
                replayResult.error.hint
              )}</div>`
            : ''
        }
        ${
          replayResult.error.inputSnapshot
            ? `<pre class="code-block">${escapeHtml(JSON.stringify(replayResult.error.inputSnapshot, null, 2))}</pre>`
            : ''
        }
      </section>`
    : '';

  const interceptedDrawerHtml =
    (replayResult.interceptedSideEffects || []).length > 0
      ? `<section class="card">
          <h2>🛡️ ${
            isEn
              ? 'Outbound Firewall Intercepted Payloads (0 Accidental Send Risk)'
              : '外部副作用防火墙硬拦截记录 (0 误发风险)'
          }</h2>
          ${replayResult.interceptedSideEffects
            .map(
              (item) => `<details class="payload-drawer" open>
              <summary>🔒 [${escapeHtml(item.nodeName)}] (${escapeHtml(item.nodeType)}) — ${
                isEn ? `Blocked ${item.itemCount} outbound call(s)` : `已硬拦截 ${item.itemCount} 次真实外发请求`
              }</summary>
              <pre class="code-block">${escapeHtml(JSON.stringify(item.renderedPayloads[0], null, 2))}</pre>
            </details>`
            )
            .join('')}
        </section>`
      : '';

  return `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">${isEn ? 'Replay Entry Node' : '回放起始节点'}</div>
        <div class="kpi-val c-cyan" style="font-size:19px">${escapeHtml(replayResult.fromNode)}</div>
        <div class="kpi-sub">${escapeHtml(replayResult.workflowName || '')}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${isEn ? 'Skipped Upstream (0 Token)' : '跳过上游节点 (0 Token)'}</div>
        <div class="kpi-val c-green">${replayResult.skippedUpstreamCount}</div>
        <div class="kpi-sub">${isEn ? 'Zero LLM / API cost spent' : '无需重跑前置抓取与大模型节点'}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${isEn ? 'Outbound Calls Blocked' : '防火墙硬拦截出口'}</div>
        <div class="kpi-val c-purple">${(replayResult.interceptedSideEffects || []).length}</div>
        <div class="kpi-sub">${isEn ? 'Rendered & quarantined safely' : '动态渲染报文并阻断真实外发'}</div>
      </div>
    </div>

    <section class="card">
      <h2>🗺️ ${isEn ? 'Offline Sandbox Replay & Firewall Topology (Inline SVG)' : '离线沙盒回放轨迹与防火墙拓扑图 (内联 SVG)'}</h2>
      <div class="svg-scroll">${svgHtml}</div>
      <div class="legend">
        <span class="legend-item"><span class="dot" style="background:#64748b"></span>${isEn ? 'Skipped (0-TOK)' : '已跳过上游 (0-TOK)'}</span>
        <span class="legend-item"><span class="dot" style="background:#10b981"></span>${isEn ? 'Executed Locally' : '本地沙盒执行 (RUN)'}</span>
        <span class="legend-item"><span class="dot" style="background:#a855f7"></span>${isEn ? 'Firewall Blocked' : '防火墙硬拦截 (BLOCKED)'}</span>
        <span class="legend-item"><span class="dot" style="background:#ef4444"></span>${isEn ? 'Crash Site' : '崩溃节点 (CRASH)'}</span>
      </div>
    </section>

    ${errorCard}
    ${interceptedDrawerHtml}
  `;
}

function renderDiffHtmlReport(diffResult, { oldWf, newWf, lang = 'zh' } = {}) {
  const isEn = resolveLang(lang) === 'en';
  const wfTitle = newWf?.name || oldWf?.name || (isEn ? 'n8n Workflow' : 'n8n 工作流');
  return wrapSelfContainedHtml({
    title: isEn ? `Semantic Diff Report — ${wfTitle}` : `语义级工作流变更报告 — ${wfTitle}`,
    subtitle: isEn
      ? 'Canvas noise stripped · ID-aligned parameters · Native SVG topology'
      : '画布坐标与元数据噪音剥离 · 参数路径级精准对比 · 纯内联 SVG 拓扑',
    badgeHtml: `<span class="status-pill pill-info">${
      isEn ? `${diffResult.logicChangeCount} Logic Change(s)` : `${diffResult.logicChangeCount} 处逻辑变更`
    }</span>`,
    bodyHtml: renderDiffSectionBody(diffResult, { newWf, lang, idPrefix: 'diff0' }),
    lang,
  });
}

function renderLintHtmlReport(lintResult, { workflow, sanitizeSummary, lang = 'zh' } = {}) {
  const isEn = resolveLang(lang) === 'en';
  const badgeHtml = lintResult.passed
    ? `<span class="status-pill pill-pass">✅ ${isEn ? 'PASSED' : '安检通过'}</span>`
    : `<span class="status-pill pill-fail">❌ ${
        isEn ? `${lintResult.errorCount} Blocking Error(s)` : `${lintResult.errorCount} 项高危阻断`
      }</span>`;

  return wrapSelfContainedHtml({
    title: isEn
      ? `Security & Stability X-Ray — ${lintResult.workflowName}`
      : `安全与稳定性体检报告 — ${lintResult.workflowName}`,
    subtitle: isEn
      ? 'Static zero-eval secret scanner, broken node reference detector & loop termination prover'
      : '零执行纯静态密钥扫描、改名断链智能纠错与死循环逃逸不动点分析',
    badgeHtml,
    bodyHtml: renderLintSectionBody(lintResult, { workflow, sanitizeSummary, lang, idPrefix: 'lint0' }),
    lang,
  });
}

function renderDirectoryHtmlReport(scanResult, { workflowsByPath = new Map(), lang = 'zh' } = {}) {
  const isEn = resolveLang(lang) === 'en';
  const badgeHtml = scanResult.passed
    ? `<span class="status-pill pill-pass">✅ ${isEn ? 'ALL PASSED' : '全仓通过'}</span>`
    : `<span class="status-pill pill-fail">❌ ${
        isEn ? `${scanResult.failedCount} Blocked` : `${scanResult.failedCount} 个工作流阻断`
      }</span>`;

  const rowsHtml = scanResult.results
    .map(
      (r) => `<tr>
      <td><span class="status-pill ${r.passed ? 'pill-pass' : 'pill-fail'}">${
        r.passed ? (isEn ? 'PASS' : '通过') : isEn ? 'BLOCKED' : '阻断'
      }</span></td>
      <td><code class="inline-code">${escapeHtml(r.relativePath)}</code></td>
      <td>${escapeHtml(r.workflowName)}</td>
      <td>${r.nodeCount}</td>
      <td class="${r.errorCount > 0 ? 'c-red' : ''}"><strong>${r.errorCount}</strong></td>
      <td class="${r.warningCount > 0 ? 'c-amber' : ''}">${r.warningCount}</td>
    </tr>`
    )
    .join('');

  const perWfSections = scanResult.results
    .map((r, idx) => {
      const wfObj = workflowsByPath.get(r.filePath);
      const svgBlock = wfObj
        ? `<div class="svg-scroll" style="margin-bottom:12px">${buildWorkflowTopologySvg({
            ...buildLintTopologySpec(r, wfObj, lang),
            idPrefix: `dirwf${idx}`,
          })}</div>`
        : '';
      const findingsList =
        r.findings.length === 0
          ? `<div class="empty-note">✅ ${isEn ? '0 issues detected.' : '0 隐患，全绿通过。'}</div>`
          : `<ul class="change-list">${r.findings
              .map(
                (f) =>
                  `<li><code class="inline-code">${escapeHtml(f.ruleId)}</code><span><strong>[${escapeHtml(
                    f.nodeName
                  )}]</strong> ${escapeHtml(f.message)} — <em>${escapeHtml(f.suggestion)}</em></span></li>`
              )
              .join('')}</ul>`;
      return `<section class="card">
        <h2>📄 ${escapeHtml(r.relativePath)} — ${escapeHtml(r.workflowName)}</h2>
        ${svgBlock}
        ${findingsList}
      </section>`;
    })
    .join('\n');

  const bodyHtml = `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">${isEn ? 'Workflows Scanned' : '扫描工作流总数'}</div>
        <div class="kpi-val c-cyan">${scanResult.totalWorkflows}</div>
        <div class="kpi-sub">${
          isEn
            ? `Auto-skipped ${scanResult.skippedFiles.length} non-workflow JSON(s)`
            : `已自动跳过 ${scanResult.skippedFiles.length} 个非工作流 JSON`
        }</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${isEn ? 'Passed / Blocked' : '通过 / 阻断数'}</div>
        <div class="kpi-val"><span class="c-green">${scanResult.passedCount}</span> / <span class="${
    scanResult.failedCount > 0 ? 'c-red' : ''
  }">${scanResult.failedCount}</span></div>
        <div class="kpi-sub">${escapeHtml(scanResult.directory)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${isEn ? 'Total Errors / Warnings' : '累计错误 / 警告'}</div>
        <div class="kpi-val"><span class="${scanResult.totalErrors > 0 ? 'c-red' : 'c-green'}">${
    scanResult.totalErrors
  }</span> / <span class="c-amber">${scanResult.totalWarnings}</span></div>
        <div class="kpi-sub">${scanResult.strict ? 'Strict Mode' : 'Standard Gatekeeper'}</div>
      </div>
    </div>

    <section class="card">
      <h2>🏆 ${isEn ? 'Repository Workflow Health Leaderboard' : '仓库级工作流健康度排行榜'}</h2>
      <table class="xray-table">
        <thead>
          <tr>
            <th>${isEn ? 'Status' : '状态'}</th>
            <th>${isEn ? 'File' : '文件路径'}</th>
            <th>${isEn ? 'Workflow Name' : '工作流名称'}</th>
            <th>${isEn ? 'Nodes' : '节点数'}</th>
            <th>Errors</th>
            <th>Warnings</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </section>

    ${perWfSections}
  `;

  return wrapSelfContainedHtml({
    title: isEn
      ? `Repository Health Leaderboard — ${scanResult.directory}`
      : `仓库级工作流批量体检报告 — ${scanResult.directory}`,
    subtitle: isEn
      ? `Scanned ${scanResult.totalWorkflows} n8n workflow(s) recursively`
      : `递归识别并体检 ${scanResult.totalWorkflows} 个 n8n 工作流文件`,
    badgeHtml,
    bodyHtml,
    lang,
  });
}

function renderReplayHtmlReport(replayResult, { workflow, lang = 'zh' } = {}) {
  const isEn = resolveLang(lang) === 'en';
  const badgeHtml = replayResult.passed
    ? `<span class="status-pill pill-pass">✅ ${isEn ? 'REPLAY PASSED' : '回放验证通过'}</span>`
    : `<span class="status-pill pill-fail">❌ ${isEn ? 'REPLAY FAILED' : '回放捕获崩溃/失败'}</span>`;

  return wrapSelfContainedHtml({
    title: isEn
      ? `Offline Sandbox Firewall Replay — ${replayResult.workflowName}`
      : `离线沙盒录像回放报告 — ${replayResult.workflowName}`,
    subtitle: isEn
      ? `Started from [${replayResult.fromNode}] · Skipped ${replayResult.skippedUpstreamCount} upstream nodes (0 Tokens)`
      : `从 [${replayResult.fromNode}] 起跳 · 跳过上游 ${replayResult.skippedUpstreamCount} 个节点 (0 Token 消耗)`,
    badgeHtml,
    bodyHtml: renderReplaySectionBody(replayResult, { workflow, lang, idPrefix: 'rep0' }),
    lang,
  });
}

function renderPrHtmlReport(prReport, { oldWf, newWf, lang = 'zh' } = {}) {
  const isEn = resolveLang(lang) === 'en';
  const badgeHtml = prReport.passed
    ? `<span class="status-pill pill-pass">✅ ${isEn ? 'GATEKEEPER PASSED' : '门禁通过，允许合入'}</span>`
    : `<span class="status-pill pill-fail">❌ ${isEn ? 'GATEKEEPER BLOCKED' : '高危隐患，阻断合入'}</span>`;

  const diffHtml = prReport.diffResult
    ? renderDiffSectionBody(prReport.diffResult, { newWf, lang, idPrefix: 'prdiff' })
    : '';
  const lintHtml = renderLintSectionBody(prReport.lintResult, { workflow: newWf, lang, idPrefix: 'prlint' });

  return wrapSelfContainedHtml({
    title: isEn
      ? `PR Gatekeeper X-Ray — ${prReport.lintResult.workflowName}`
      : `PR 自动体检门禁报告 — ${prReport.lintResult.workflowName}`,
    subtitle: isEn
      ? 'Combined Semantic Diff + Static Security & Loop Gatekeeper'
      : '语义变更透视 Diff + 静态安全与死循环门禁二合一报告',
    badgeHtml,
    bodyHtml: `${diffHtml}\n${lintHtml}`,
    lang,
  });
}

function renderDemoHtmlReport({ diffResult, buggyLint, buggyReplay, cleanReplay, v2Clean, v2Buggy }, { lang = 'zh' } = {}) {
  const isEn = resolveLang(lang) === 'en';
  const bodyHtml = `
    <section class="card" style="border-color:rgba(56,189,248,0.45)">
      <h2>🎬 ${
        isEn
          ? 'Act I — Semantic X-Ray Diff (7 UI Noise Filtered → 2 Real Logic Changes)'
          : '第一幕 — 语义找不同 X-Ray Diff（剥离 7 处画布噪音 → 精准提炼 2 处真实改动）'
      }</h2>
      ${renderDiffSectionBody(diffResult, { newWf: v2Clean, lang, idPrefix: 'demo1' })}
    </section>

    <section class="card" style="border-color:rgba(239,68,68,0.45)">
      <h2>🛡️ ${
        isEn
          ? 'Act II — Security & Loop X-Ray (Instant Secret, Broken-Ref & Token-Burn Catch)'
          : '第二幕 — 上线排雷安检仪（1 秒抓出硬编码密钥、改名断链与死循环烧穿预警）'
      }</h2>
      ${renderLintSectionBody(buggyLint, { workflow: v2Buggy, lang, idPrefix: 'demo2' })}
    </section>

    <section class="card" style="border-color:rgba(168,85,247,0.45)">
      <h2>📼 ${
        isEn
          ? 'Act III — 3:00 AM Crash Diagnosis & 0-Token Firewall Replay'
          : '第三幕 — 凌晨 3 点崩溃定位 & 0 Token 防火墙离线沙盒回放'
      }</h2>
      <div class="overview-banner" style="border-left-color:#ef4444">
        💥 ${escapeHtml(
          isEn
            ? `3:00 AM Crash Pinpointed on Buggy Workflow: Node [${buggyReplay.error?.nodeName}] threw "${buggyReplay.error?.message}" when upstream returned tags: null.`
            : `问题版工作流凌晨 3 点崩溃秒级复现：节点 [${buggyReplay.error?.nodeName}] 在 tags: null 时触发 "${buggyReplay.error?.message}"！`
        )}
      </div>
      ${renderReplaySectionBody(cleanReplay, { workflow: v2Clean, lang, idPrefix: 'demo3' })}
    </section>
  `;

  return wrapSelfContainedHtml({
    title: isEn
      ? 'n8n-xray 3-Act Interactive Engineering Showcase'
      : 'n8n-xray 三幕沉浸式工程化实战全景报告',
    subtitle: isEn
      ? 'Act I: Semantic Diff · Act II: Secret/Ref/Loop Linter · Act III: 0-Token Firewall Sandbox Replay'
      : '第一幕：语义级 Diff · 第二幕：密钥/断链/死循环安检 · 第三幕：0 Token 防火墙沙盒回放',
    badgeHtml: `<span class="status-pill pill-pass">🩻 ${isEn ? '3-IN-1 LIVE DEMO' : '三合一全景演示'}</span>`,
    bodyHtml,
    lang,
  });
}

function renderHtmlReport(kind, payload, options = {}) {
  switch (kind) {
    case 'diff':
      return renderDiffHtmlReport(payload, options);
    case 'lint':
    case 'check':
      return renderLintHtmlReport(payload, options);
    case 'directory':
      return renderDirectoryHtmlReport(payload, options);
    case 'replay':
    case 'test':
      return renderReplayHtmlReport(payload, options);
    case 'pr-report':
      return renderPrHtmlReport(payload, options);
    case 'demo':
      return renderDemoHtmlReport(payload, options);
    default:
      throw new Error(`Unsupported HTML report kind: ${kind}`);
  }
}

module.exports = {
  buildWorkflowTopologySvg,
  renderDiffHtmlReport,
  renderLintHtmlReport,
  renderDirectoryHtmlReport,
  renderReplayHtmlReport,
  renderPrHtmlReport,
  renderDemoHtmlReport,
  renderHtmlReport,
};
