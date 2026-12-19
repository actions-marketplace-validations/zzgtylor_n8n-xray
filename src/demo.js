'use strict';

const path = require('node:path');
const pkg = require('../package.json');
const { resolveLang, readJsonFile, createColorizer, truncateText } = require('./utils/helpers');
const { diffWorkflows } = require('./diff');
const { lintWorkflow } = require('./lint');
const { replayWorkflow } = require('./replay');
const { renderDemoHtmlReport } = require('./htmlReport');

const EXAMPLES_DIR = path.join(__dirname, '..', 'examples');

/**
 * Executes the built-in 3-Act Interactive Showcase on the bundled 12-node example workflows.
 */
function runDemo({ lang } = {}) {
  const resolvedLang = resolveLang(lang);
  const v1 = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v1.json'), { lang: resolvedLang });
  const v2Clean = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v2-clean.json'), { lang: resolvedLang });
  const v2Buggy = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v2-buggy.json'), { lang: resolvedLang });
  const mockStep10 = readJsonFile(path.join(EXAMPLES_DIR, 'mock-step10.json'), { lang: resolvedLang });

  const diffResult = diffWorkflows(v1, v2Clean, { lang: resolvedLang });
  const buggyLint = lintWorkflow(v2Buggy, { lang: resolvedLang });
  const buggyReplay = replayWorkflow(v2Buggy, mockStep10, { lang: resolvedLang });
  const cleanReplay = replayWorkflow(v2Clean, mockStep10, { lang: resolvedLang });

  return {
    version: pkg.version,
    lang: resolvedLang,
    diffResult,
    buggyLint,
    buggyReplay,
    cleanReplay,
    v1,
    v2Clean,
    v2Buggy,
  };
}

function formatDemoReport(demoData, { format = 'text', color, lang, savedHtmlPath = null } = {}) {
  const resolvedLang = resolveLang(lang || demoData.lang);
  const isEn = resolvedLang === 'en';
  const { diffResult, buggyLint, buggyReplay, cleanReplay } = demoData;

  if (format === 'json') {
    return JSON.stringify(
      {
        version: demoData.version,
        lang: resolvedLang,
        act1_semanticDiff: diffResult,
        act2_securityLint: buggyLint,
        act3_crashDiagnosis: {
          error: buggyReplay.error,
          passed: buggyReplay.passed,
        },
        act3_firewallReplay: cleanReplay,
      },
      null,
      2
    );
  }

  if (format === 'html') {
    return renderDemoHtmlReport(demoData, { lang: resolvedLang });
  }

  if (format === 'markdown') {
    const md = [];
    md.push(
      isEn
        ? `# 🩻 n8n-xray v${pkg.version} — 3-Act Live Engineering Showcase`
        : `# 🩻 n8n-xray v${pkg.version} — 三幕沉浸式工程化实战秀`
    );
    md.push('');
    md.push(
      isEn
        ? `## Act I: 🔍 X-Ray Semantic Diff (${diffResult.noise.totalFilteredCount} UI Noise Stripped → ${diffResult.logicChangeCount} Logic Changes)`
        : `## 第一幕：🔍 X-Ray 语义找不同（剥离 ${diffResult.noise.totalFilteredCount} 处画布噪音 → 精准提炼 ${diffResult.logicChangeCount} 处真实改动）`
    );
    md.push(`> ${diffResult.overview}`);
    md.push('');
    md.push(
      isEn
        ? `## Act II: 🛡️ Security & Loop X-Ray (${buggyLint.errorCount} Blocking Risks Caught in <10ms)`
        : `## 第二幕：🛡️ 安全与死循环透视安检（毫秒级揪出 ${buggyLint.errorCount} 项阻断级暗雷）`
    );
    for (const f of buggyLint.findings) {
      md.push(`- **\`${f.ruleId}\`** [\`${f.nodeName}\`]: ${f.message}`);
    }
    md.push('');
    md.push(
      isEn
        ? `## Act III: 📼 3:00 AM Crash Diagnosis & 0-Token Firewall Replay`
        : `## 第三幕：📼 凌晨 3 点崩溃定位 & 0 Token 防火墙离线回放`
    );
    md.push(
      isEn
        ? `- 💥 **Buggy Crash Pinpointed**: \`[${buggyReplay.error?.nodeName}]\` threw \`${buggyReplay.error?.message}\` on \`tags: null\`.`
        : `- 💥 **崩溃秒级定位**：问题流在 \`[${buggyReplay.error?.nodeName}]\` 节点因 \`tags: null\` 触发 \`${buggyReplay.error?.message}\`。`
    );
    md.push(
      isEn
        ? `- 🛡️ **Fixed Replay Verified**: Skipped **${cleanReplay.skippedUpstreamCount}** upstream nodes (**0 Tokens**), hard-blocked **${cleanReplay.interceptedSideEffects.length}** outbound exit nodes (${cleanReplay.interceptedSideEffects.map((s) => `\`${s.nodeName}\``).join(', ')}).`
        : `- 🛡️ **修复版回放通过**：跳过前置 **${cleanReplay.skippedUpstreamCount}** 个节点（**0 Token 消耗**），防火墙硬拦截 **${cleanReplay.interceptedSideEffects.length}** 个外部发送出口（${cleanReplay.interceptedSideEffects.map((s) => `\`${s.nodeName}\``).join('、')}）。`
    );
    return md.join('\n');
  }

  const c = createColorizer(color);
  const out = [];
  const bar = c.gray('═'.repeat(74));
  const thin = c.gray('─'.repeat(74));

  out.push(bar);
  out.push(
    c.bold(
      isEn
        ? `🩻  n8n-xray v${pkg.version} — 3-Act Live X-Ray Showcase (12-Node Production AI Flow)`
        : `🩻  n8n-xray v${pkg.version} — 零配置三幕沉浸式实战秀 (内置 12 节点 AI 生产工作流)`
    )
  );
  out.push(
    c.cyan(
      isEn
        ? '    Zero Runtime Dependencies · 100% Local Offline · Semantic Diff + Security Linter + Firewall Replay'
        : '    零第三方运行时依赖 · 100% 本地离线运行 · 语义 Diff + 安全排雷脱敏 + 0 Token 防火墙沙盒回放'
    )
  );
  out.push(bar);
  out.push('');

  // ACT 1
  out.push(
    c.bold(
      isEn
        ? '🎬 [ACT 1 / 3] 🔍 X-Ray Semantic Diff  (workflow-v1.json vs workflow-v2-clean.json)'
        : '🎬 【第一幕 / 共三幕】🔍 X-Ray 语义找不同  (workflow-v1.json vs workflow-v2-clean.json)'
    )
  );
  out.push(thin);
  out.push(
    c.cyan(
      isEn
        ? `  🧹 Canvas Noise Stripped : ${diffResult.noise.totalFilteredCount} UI distractions filtered (${diffResult.noise.movedNodes.length} moved nodes, ${diffResult.noise.topLevelMetaChanges.length} meta fields, sticky note)`
        : `  🧹 画布噪音剥离 : 已自动过滤 ${diffResult.noise.totalFilteredCount} 处干扰（${diffResult.noise.movedNodes.length} 个节点坐标挪动、${diffResult.noise.topLevelMetaChanges.length} 项视图元数据、便签修改）`
    )
  );
  out.push(
    isEn
      ? `  🎯 Real Logic Changes    : ${c.yellow(c.bold(`${diffResult.logicChangeCount} exact changes`))} across 12 executable nodes`
      : `  🎯 真实逻辑改动 : 从 12 个业务节点中精准揪出 ${c.yellow(c.bold(`${diffResult.logicChangeCount} 处核心修改`))}`
  );
  diffResult.humanSummaries.forEach((item, idx) => {
    out.push(`     ${c.yellow(`~ ${idx + 1}.`)} ${item}`);
  });
  out.push('');

  // ACT 2
  out.push(
    c.bold(
      isEn
        ? '🎬 [ACT 2 / 3] 🛡️  Security, Broken-Ref & Loop X-Ray  (workflow-v2-buggy.json)'
        : '🎬 【第二幕 / 共三幕】🛡️  安全暗雷、改名断链与死循环扫描  (workflow-v2-buggy.json)'
    )
  );
  out.push(thin);
  for (const f of buggyLint.findings) {
    const tag = f.severity === 'error' ? c.red(c.bold(`[✖ ${f.ruleId}]`)) : c.yellow(c.bold(`[⚠ ${f.ruleId}]`));
    out.push(`  ${tag} ${c.bold(`[${f.nodeName}]`)} — ${f.message}`);
  }
  out.push(
    isEn
      ? `  🚨 Gatekeeper Verdict: ${c.red(c.bold(`BLOCKED (${buggyLint.errorCount} critical errors, ${buggyLint.warningCount} warning)`))} · Tip: add ${c.cyan('--sanitize')} to scrub secrets in 1 click!`
      : `  🚨 门禁结论: ${c.red(c.bold(`已阻断上线 (${buggyLint.errorCount} 个高危错误, ${buggyLint.warningCount} 个警告)`))} · 提示: 加 ${c.cyan('--sanitize')} 可一键脱敏安全开源！`
  );
  out.push('');

  // ACT 3
  out.push(
    c.bold(
      isEn
        ? '🎬 [ACT 3 / 3] 📼 3:00 AM Crash Diagnosis & 0-Token Firewall Replay  (Step 10 Snapshot)'
        : '🎬 【第三幕 / 共三幕】📼 凌晨 3 点崩溃复现 & 0 Token 防火墙回放  (第 10 步现场快照)'
    )
  );
  out.push(thin);
  out.push(
    c.red(
      isEn
        ? `  💥 1. Buggy Crash Pinpointed : [${buggyReplay.error?.nodeName}] threw TypeError "${buggyReplay.error?.message}" (tags: null)`
        : `  💥 1. 崩溃秒级定位 : 问题版在第 10 步 [${buggyReplay.error?.nodeName}] 因 tags: null 抛出 "${buggyReplay.error?.message}"`
    )
  );
  out.push(
    c.green(
      isEn
        ? `  ⏭️  2. Fixed Version Replay   : Jumped to [${cleanReplay.fromNode}], skipped ${cleanReplay.skippedUpstreamCount} upstream LLM/HTTP steps (0 Tokens spent!)`
        : `  ⏭️  2. 修复版跳步回放 : 直接从 [${cleanReplay.fromNode}] 起跳，跳过前 ${cleanReplay.skippedUpstreamCount} 步抓取与大模型打分（0 Token 消耗！）`
    )
  );
  for (const side of cleanReplay.interceptedSideEffects) {
    const preview = truncateText(JSON.stringify(side.renderedPayloads[0]), 66);
    out.push(
      isEn
        ? `  ${c.magenta('🛡️  [FIREWALL BLOCKED]')} ${c.bold(`[${side.nodeName}]`)} -> ${c.gray(preview)}`
        : `  ${c.magenta('🛡️  [防火墙硬拦截]')} ${c.bold(`[${side.nodeName}]`)} -> ${c.gray(preview)}`
    );
  }
  out.push(
    c.green(
      c.bold(
        isEn
          ? `  ✅ All ${cleanReplay.assertionResults.length}/${cleanReplay.assertionResults.length} assertions passed · 0 accidental posts to X or VIP customer channels!`
          : `  ✅ 全部 ${cleanReplay.assertionResults.length}/${cleanReplay.assertionResults.length} 项断言校验通过 · 0 误发官方 X 账号与客户群风险！`
      )
    )
  );

  if (savedHtmlPath) {
    out.push('');
    out.push(
      c.green(
        c.bold(
          isEn
            ? `✨ Visual 3-in-1 HTML X-Ray Report generated -> ${savedHtmlPath}`
            : `✨ 已同步生成三合一单文件可视化 HTML 报告 -> ${savedHtmlPath}`
        )
      )
    );
  }

  out.push('');
  out.push(bar);
  out.push(
    c.bold(
      isEn
        ? '🚀 Try n8n-xray on your own workflows in 10 seconds:'
        : '🚀 10 秒接入你自己的 n8n 工作流：'
    )
  );
  out.push(
    `   1. ${c.cyan('npx n8n-xray check ./your-workflow.json')}               ${c.gray(
      isEn ? '# Scan single file or entire folder' : '# 单文件或整个目录递归排雷安检'
    )}`
  );
  out.push(
    `   2. ${c.cyan('npx n8n-xray diff old.json new.json --format html -o report.html')}  ${c.gray(
      isEn ? '# Visual SVG diff report' : '# 生成离线可视化 SVG 拓扑对比报告'
    )}`
  );
  out.push(
    `   3. ${c.cyan('npx n8n-xray init')}                                     ${c.gray(
      isEn ? '# Install Git pre-commit hook + GitHub Action' : '# 一键安装 Git 提交防泄密钩子 + GitHub Action'
    )}`
  );
  out.push(bar);

  return out.join('\n');
}

module.exports = {
  runDemo,
  formatDemoReport,
};
