'use strict';

const { resolveLang } = require('./utils/helpers');
const { diffWorkflows } = require('./diff');
const { lintWorkflow } = require('./lint');
const { isStickyNote } = require('./utils/graph');
const { renderPrHtmlReport } = require('./htmlReport');

function buildSingleWorkflowMermaid(workflow, lang) {
  const nodes = (workflow?.nodes || []).filter((n) => n && !isStickyNote(n));
  const emptyOld = { nodes: [], connections: {} };
  return diffWorkflows(emptyOld, { ...workflow, nodes }, { lang }).mermaid;
}

function isSystemTempPath(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  const s = filePath.trim();
  if (!s) return false;
  if (/^\/(?:tmp|var\/folders|private\/var|private\/tmp)(?:\/|$)/i.test(s)) return true;
  if (/\/tmp\/tmp\./i.test(s)) return true;
  if (/^[A-Za-z]:\\Users\\[^\\]+\\AppData\\Local\\Temp(?:\\|$)/i.test(s)) return true;
  if (/\\Temp\\/i.test(s)) return true;
  if (/\/AppData\/Local\/Temp(?:\/|$)/i.test(s)) return true;
  return false;
}

function buildTruncationNotice(lang) {
  return resolveLang(lang) === 'en'
    ? "> ⚠️ Report truncated because it exceeds GitHub's comment size limit. See the Action run logs for full results, or run `npx n8n-xray check <dir>` locally."
    : '> ⚠️ 报告过长已被截断。完整结果请查看本次 Action 运行日志，或在本地运行 `npx n8n-xray check <dir>`。';
}

function isMarkdownTableRow(line) {
  return /^\s*\|.*\|\s*$/.test(line);
}

function isMarkdownTableSeparator(line) {
  return /^\s*\|[\s:-]+(?:\|[\s:-]+)+\|?\s*$/.test(line);
}

function advanceFenceState(line, inFence, fenceTicks) {
  const match = /^\s*(`{3,})(.*)$/.exec(line);
  if (!match) return { inFence, fenceTicks };
  const ticks = match[1];
  const rest = match[2];
  if (!inFence) {
    if (!rest.includes('`')) {
      return { inFence: true, fenceTicks: ticks };
    }
    return { inFence: false, fenceTicks: '' };
  }
  if (ticks.length >= fenceTicks.length && /^\s*$/.test(rest)) {
    return { inFence: false, fenceTicks: '' };
  }
  return { inFence, fenceTicks };
}

/**
 * Truncates a Markdown report on whole-line boundaries so it never exceeds `max` characters
 * (and optional `maxBytes` UTF-8 bytes), auto-closing unclosed fenced code blocks (such as
 * ```mermaid) and avoiding mid-row or broken header-only Markdown tables.
 */
function truncateReport(markdown, { max = 60000, maxBytes, lang } = {}) {
  const resolvedLang = resolveLang(lang);
  const isEn = resolvedLang === 'en';
  const raw = typeof markdown === 'string' ? markdown : String(markdown ?? '');

  let charLimit = null;
  if (max !== undefined && max !== null) {
    charLimit = Number(max);
    if (!Number.isFinite(charLimit) || charLimit <= 0) {
      throw new Error(
        isEn
          ? `Invalid max length "${max}": expected a positive integer`
          : `无效的最大长度参数 "${max}"：需为正整数`
      );
    }
    charLimit = Math.floor(charLimit);
  }

  let byteLimit = null;
  if (maxBytes !== undefined && maxBytes !== null) {
    byteLimit = Number(maxBytes);
    if (!Number.isFinite(byteLimit) || byteLimit <= 0) {
      throw new Error(
        isEn
          ? `Invalid maxBytes length "${maxBytes}": expected a positive integer`
          : `无效的最大字节数参数 "${maxBytes}"：需为正整数`
      );
    }
    byteLimit = Math.floor(byteLimit);
  }

  const fitsLimits = (str) => {
    if (charLimit !== null && str.length > charLimit) return false;
    if (byteLimit !== null && Buffer.byteLength(str, 'utf8') > byteLimit) return false;
    return true;
  };

  if (fitsLimits(raw)) {
    return raw;
  }

  const notice = buildTruncationNotice(resolvedLang);
  const noticeChars = notice.length;
  const noticeBytes = Buffer.byteLength(notice, 'utf8');

  if (!fitsLimits(notice)) {
    let out = '';
    for (const cp of notice) {
      const next = out + cp;
      if (!fitsLimits(next)) break;
      out = next;
    }
    return out;
  }

  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  let inFence = false;
  let fenceTicks = '';
  let bodyChars = 0;
  let bodyBytes = 0;

  let bestCount = 0;
  let bestInFence = false;
  let bestFenceTicks = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i > 0) {
      bodyChars += 1;
      bodyBytes += 1;
    }
    bodyChars += line.length;
    bodyBytes += Buffer.byteLength(line, 'utf8');

    const nextFence = advanceFenceState(line, inFence, fenceTicks);
    inFence = nextFence.inFence;
    fenceTicks = nextFence.fenceTicks;

    const closeLen = inFence ? 1 + fenceTicks.length : 0;
    const suffixChars = closeLen + 2 + noticeChars;
    const suffixBytes = closeLen + 2 + noticeBytes;

    const okChars = charLimit === null || bodyChars + suffixChars <= charLimit;
    const okBytes = byteLimit === null || bodyBytes + suffixBytes <= byteLimit;

    if (okChars && okBytes) {
      bestCount = i + 1;
      bestInFence = inFence;
      bestFenceTicks = fenceTicks;
    } else {
      const minFutureChars = bodyChars + 2 + noticeChars;
      const minFutureBytes = bodyBytes + 2 + noticeBytes;
      if (
        (charLimit !== null && minFutureChars > charLimit) ||
        (byteLimit !== null && minFutureBytes > byteLimit)
      ) {
        break;
      }
    }
  }

  if (bestCount === 0) {
    return notice;
  }

  const kept = lines.slice(0, bestCount);

  if (!bestInFence) {
    if (
      kept.length >= 3 &&
      isMarkdownTableSeparator(kept[kept.length - 1]) &&
      isMarkdownTableRow(kept[kept.length - 2]) &&
      !isMarkdownTableRow(kept[kept.length - 3])
    ) {
      kept.pop();
      kept.pop();
    } else if (
      kept.length >= 2 &&
      isMarkdownTableRow(kept[kept.length - 1]) &&
      !isMarkdownTableRow(kept[kept.length - 2])
    ) {
      kept.pop();
    }

    while (kept.length > 0 && kept[kept.length - 1].trim() === '') {
      kept.pop();
    }
  }

  if (kept.length === 0) {
    return notice;
  }

  let result = kept.join('\n');
  if (bestInFence) {
    result += `\n${bestFenceTicks}`;
  }
  result += `\n\n${notice}`;
  return result;
}

/**
 * Generates a complete GitHub Pull Request Gatekeeper report (Markdown + optional HTML).
 */
function generatePrReport({
  oldWf,
  newWf,
  newOnly = false,
  oldPath = '',
  oldLabel = '',
  newPath = '',
  strict = false,
  lang,
  format = 'markdown',
}) {
  const resolvedLang = resolveLang(lang);
  const isEn = resolvedLang === 'en';

  const lintResult = lintWorkflow(newWf, { strict, lang: resolvedLang });
  const diffResult = newOnly ? null : diffWorkflows(oldWf, newWf, { lang: resolvedLang });

  const passed = lintResult.passed;
  const md = [];

  // 1. Gatekeeper Banner
  md.push(
    isEn
      ? '## 🩻 `n8n-xray` Workflow PR Gatekeeper Report'
      : '## 🩻 `n8n-xray` 工作流 PR 自动体检报告'
  );
  md.push('');
  if (passed) {
    if (isEn) {
      const warnNote =
        lintResult.warningCount > 0
          ? `(${lintResult.warningCount} non-blocking warning(s))`
          : '(0 errors / 0 warnings)';
      md.push(`> ### ✅ Safety Gatekeeper Passed — Ready to Merge ${warnNote}`);
    } else {
      const warnNote =
        lintResult.warningCount > 0
          ? `（另有 ${lintResult.warningCount} 项优化建议警告）`
          : '（0 错误 / 0 警告）';
      md.push(`> ### ✅ 安全检查通过，允许合入 ${warnNote}`);
    }
  } else {
    const blockCount = strict ? lintResult.errorCount + lintResult.warningCount : lintResult.errorCount;
    md.push(
      isEn
        ? `> ### ❌ Gatekeeper Blocked — ${blockCount} Critical Risk(s) Detected`
        : `> ### ❌ 检出 ${blockCount} 项高危隐患，已拦截上线`
    );
  }
  md.push('');

  if (newPath) {
    const hasExplicitLabel = typeof oldLabel === 'string' && oldLabel.trim() !== '';
    const candidateOld = hasExplicitLabel
      ? oldLabel.trim()
      : typeof oldPath === 'string'
      ? oldPath.trim()
      : '';
    const cleanNew = String(newPath).trim();

    let pathDisplay;
    if (newOnly || !candidateOld || isSystemTempPath(candidateOld)) {
      pathDisplay = `(\`${newPath}\`)`;
    } else if (candidateOld === cleanNew) {
      pathDisplay = isEn
        ? `(\`${newPath}\`) (compared with the base branch version)`
        : `(\`${newPath}\`)（对比 base 分支版本）`;
    } else {
      pathDisplay = `(\`${newPath}\` vs \`${candidateOld}\`)`;
    }

    md.push(
      isEn
        ? `**Target Workflow**: \`${lintResult.workflowName}\` ${pathDisplay} · **Executable Nodes**: ${lintResult.nodeCount}`
        : `**目标工作流**：\`${lintResult.workflowName}\` ${pathDisplay} · **节点总数**：${lintResult.nodeCount}`
    );
    md.push('');
  }

  // 2. Human-Readable Change Summary
  md.push(isEn ? '### 1️⃣ Semantic Logic Change Summary' : '### 1️⃣ 人话变更摘要（Semantic Diff）');
  md.push('');
  if (newOnly) {
    md.push(
      isEn
        ? `- 🆕 Newly added workflow \`${lintResult.workflowName}\` containing **${lintResult.nodeCount}** executable nodes.`
        : `- 🆕 本次 PR 新增工作流 \`${lintResult.workflowName}\`，共包含 **${lintResult.nodeCount}** 个执行节点。`
    );
  } else {
    md.push(`> ${diffResult.overview}`);
    md.push('');
    if (diffResult.noise.totalFilteredCount > 0) {
      if (isEn) {
        const movedList =
          diffResult.noise.movedNodes.length > 0
            ? ` (moved: ${diffResult.noise.movedNodes.map((n) => `\`${n.name}\``).join(', ')})`
            : '';
        md.push(
          `- 🧹 **Auto-Filtered UI Noise**: **${diffResult.noise.totalFilteredCount}** canvas coordinate/metadata change(s)${movedList}`
        );
      } else {
        const movedList =
          diffResult.noise.movedNodes.length > 0
            ? `（含 ${diffResult.noise.movedNodes.map((n) => `\`${n.name}\``).join('、')} 坐标移动）`
            : '';
        md.push(`- 🧹 **已自动过滤 UI 噪音**：**${diffResult.noise.totalFilteredCount}** 处画布坐标/元数据噪音${movedList}`);
      }
    }
    if (diffResult.humanSummaries.length === 0) {
      md.push(
        isEn
          ? '- ✨ **Real Logic Changes**: None (pure canvas layout or metadata update)'
          : '- ✨ **真实逻辑改动**：无（纯画布排版或元数据更新）'
      );
    } else {
      for (let i = 0; i < diffResult.humanSummaries.length; i++) {
        md.push(`${i + 1}. ${diffResult.humanSummaries[i]}`);
      }
    }
  }
  md.push('');

  // 3. Mermaid Logic Change Flowchart
  md.push(isEn ? '### 2️⃣ Mermaid Logic Diff Flowchart' : '### 2️⃣ Mermaid 逻辑变更流程图');
  md.push('');
  md.push('```mermaid');
  md.push(newOnly ? buildSingleWorkflowMermaid(newWf, resolvedLang) : diffResult.mermaid);
  md.push('```');
  md.push('');

  // 4. Security & Stability Inspection Summary
  md.push(isEn ? '### 3️⃣ Security & Stability Gatekeeper Matrix' : '### 3️⃣ 安全与稳定性安检明细');
  md.push('');

  const byRulePrefix = (prefix) => lintResult.findings.filter((f) => f.ruleId.startsWith(prefix));
  const secIssues = byRulePrefix('SEC');
  const refIssues = byRulePrefix('REF');
  const loopIssues = byRulePrefix('LOOP');
  const relIssues = byRulePrefix('REL');

  if (isEn) {
    md.push('| Gatekeeper Dimension | Status | Count | Scope |');
    md.push('| :--- | :--- | :--- | :--- |');
    md.push(
      `| 🔐 Secrets & Private Webhooks (\`SEC001\`) | ${secIssues.length === 0 ? '✅ Pass' : '❌ Blocked'} | ${secIssues.length} | Hardcoded API keys, Bearer/JWT tokens, DB URIs, Slack/Feishu/WeCom webhooks |`
    );
    md.push(
      `| 🔗 Node Reference Integrity (\`REF001/002\`) | ${
        refIssues.some((f) => f.severity === 'error')
          ? '❌ Blocked'
          : refIssues.length > 0
          ? '⚠️ Warn'
          : '✅ Pass'
      } | ${refIssues.length} | Broken \`$node["..."]\` / \`$('...')\` references after node renames & non-upstream refs |`
    );
    md.push(
      `| 🔄 Infinite Loops & Token Burn (\`LOOP001/002\`) | ${
        loopIssues.some((f) => f.severity === 'error')
          ? '❌ Blocked'
          : loopIssues.length > 0
          ? '⚠️ Warn'
          : '✅ Pass'
      } | ${loopIssues.length} | Directed graph cycle detection, inescapable IF/Switch traps & unguarded LLM loops |`
    );
    md.push(
      `| 🏥 Production Reliability & Orphans (\`REL001/002\`) | ${
        relIssues.length === 0 ? '✅ Pass' : '⚠️ Warn'
      } | ${relIssues.length} | Missing \`errorWorkflow\` alerts on production triggers & disconnected orphan nodes |`
    );
  } else {
    md.push('| 安检维度 | 状态 | 检出数 | 说明 |');
    md.push('| :--- | :--- | :--- | :--- |');
    md.push(
      `| 🔐 密钥与私密 Webhook 防线 (\`SEC001\`) | ${secIssues.length === 0 ? '✅ 通过' : '❌ 阻断'} | ${secIssues.length} | 排查明文 API Key、Bearer Token、飞书/企微/Slack 私密 Webhook |`
    );
    md.push(
      `| 🔗 节点改名与引用完整性 (\`REF001/002\`) | ${
        refIssues.some((f) => f.severity === 'error')
          ? '❌ 阻断'
          : refIssues.length > 0
          ? '⚠️ 警告'
          : '✅ 通过'
      } | ${refIssues.length} | 排查 \`$node["..."]\` / \`$('...')\` 改名断链与非上游引用 |`
    );
    md.push(
      `| 🔄 死循环与 Token 烧穿防线 (\`LOOP001/002\`) | ${
        loopIssues.some((f) => f.severity === 'error')
          ? '❌ 阻断'
          : loopIssues.length > 0
          ? '⚠️ 警告'
          : '✅ 通过'
      } | ${loopIssues.length} | 有向图环路检测与大模型无限重试烧钱预警 |`
    );
    md.push(
      `| 🏥 生产报错通知与拓扑整洁 (\`REL001/002\`) | ${relIssues.length === 0 ? '✅ 通过' : '⚠️ 警告'} | ${relIssues.length} | 排查线上定时/Webhook 缺失 \`errorWorkflow\` 告警及孤立废弃节点 |`
    );
  }
  md.push('');

  if (lintResult.findings.length > 0) {
    md.push(isEn ? '#### 🚨 Detailed Findings & Remediation' : '#### 🚨 检出问题清单与修复指引');
    md.push('');
    md.push(
      isEn
        ? '| Severity | Rule | Node | Finding | Remediation |'
        : '| 级别 | 规则 | 节点 | 问题详情 | 修复建议 |'
    );
    md.push('| :--- | :--- | :--- | :--- | :--- |');
    for (const f of lintResult.findings) {
      const sev = f.severity === 'error' ? '🔴 Error' : '🟡 Warn';
      md.push(
        `| ${sev} | \`${f.ruleId}\` | \`${f.nodeName}\` | ${f.message.replace(/\|/g, '\\|')} | ${f.suggestion.replace(/\|/g, '\\|')} |`
      );
    }
    md.push('');
  }

  md.push('_Generated by **n8n-xray** (Zero-Dependency Workflow X-Ray & Engineering Gatekeeper)_');

  const markdown = md.join('\n');
  const resultObj = {
    passed,
    errorCount: lintResult.errorCount,
    warningCount: lintResult.warningCount,
    markdown,
    diffResult,
    lintResult,
  };

  if (format === 'html') {
    resultObj.html = renderPrHtmlReport(resultObj, { oldWf, newWf, lang: resolvedLang });
  }

  return resultObj;
}

module.exports = {
  generatePrReport,
  truncateReport,
};
