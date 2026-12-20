'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const { generatePrReport, truncateReport } = require('../src/index');
const { runCli } = require('../src/cli');
const { readJsonFile } = require('../src/utils/helpers');

const ROOT_DIR = path.join(__dirname, '..');
const BIN_PATH = path.join(ROOT_DIR, 'bin', 'n8n-xray.js');
const EXAMPLES_DIR = path.join(ROOT_DIR, 'examples');

const EXPECTED_NOTICE_ZH =
  '> ⚠️ 报告过长已被截断。完整结果请查看本次 Action 运行日志，或在本地运行 `npx n8n-xray check <dir>`。';
const EXPECTED_NOTICE_EN =
  "> ⚠️ Report truncated because it exceeds GitHub's comment size limit. See the Action run logs for full results, or run `npx n8n-xray check <dir>` locally.";

function makeLocalTempDir(prefix) {
  const dir = path.join(__dirname, `.tmp-v202-${prefix}-${process.pid}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function extractActionBashScript() {
  const actionYml = fs.readFileSync(path.join(ROOT_DIR, 'action.yml'), 'utf8').replace(/\r\n/g, '\n');
  const runBlockMatch = /run:\s*\|\n([\s\S]+)$/.exec(actionYml);
  assert.ok(runBlockMatch, 'Could not extract run script from action.yml');
  return runBlockMatch[1]
    .split('\n')
    .map((l) => l.replace(/^ {8}/, ''))
    .join('\n');
}

// ---------------------------------------------------------------------------
// Problem A: Clean Baseline Display Labels & System Temp-Path Suppression
// ---------------------------------------------------------------------------

test('v2.0.2 #1 (PR Report --old-label): CLI --old-label & --old-label= override display label without affecting file read', () => {
  const tmpDir = makeLocalTempDir('old-label-cli');
  try {
    const v1Raw = fs.readFileSync(path.join(EXAMPLES_DIR, 'workflow-v1.json'), 'utf8');
    const v2Raw = fs.readFileSync(path.join(EXAMPLES_DIR, 'workflow-v2-clean.json'), 'utf8');

    const uglyBaselineFile = path.join(tmpDir, 'tmp.89ZnwghByb.baseline.json');
    const newRepoFile = path.join(tmpDir, 'AI News Daily v2.json');
    fs.writeFileSync(uglyBaselineFile, v1Raw, 'utf8');
    fs.writeFileSync(newRepoFile, v2Raw, 'utf8');

    // Space-separated --old-label
    const out1 = [];
    const code1 = runCli(
      ['pr-report', uglyBaselineFile, newRepoFile, '--old-label', 'workflows/AI News Daily.json'],
      { stdout: (m) => out1.push(m), stderr: (m) => out1.push(m) }
    );
    const md1 = out1.join('\n');
    assert.equal(code1, 0);
    assert.ok(md1.includes('vs `workflows/AI News Daily.json`'), 'Expected custom --old-label in report');
    assert.equal(md1.includes('tmp.89ZnwghByb'), false, 'Must not leak temporary baseline filename');
    assert.match(md1, /判断阈值从 0\.7 改为 0\.85/, 'Must still read actual baseline JSON from oldPath');

    // Equals-form --old-label=<text>
    const out2 = [];
    const code2 = runCli(
      ['pr-report', uglyBaselineFile, newRepoFile, '--old-label=workflows/Legacy Feed.json', '--lang', 'en'],
      { stdout: (m) => out2.push(m), stderr: (m) => out2.push(m) }
    );
    const md2 = out2.join('\n');
    assert.equal(code2, 0);
    assert.ok(md2.includes('vs `workflows/Legacy Feed.json`'));
    assert.equal(md2.includes('tmp.89ZnwghByb'), false);
    assert.match(md2, /Condition threshold changed from 0\.7 to 0\.85/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v2.0.2 #2 (PR Report Temp Fallback): suppresses meaningless "vs <temp>" when oldPath is in system temp dirs without oldLabel', () => {
  const oldWf = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v1.json'));
  const newWf = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v2-clean.json'));

  const tempPaths = [
    '/tmp/tmp.89ZnwghByb',
    '/tmp/n8n-base-12345.json',
    '/var/folders/zz/zyxvpxvq6csfxvn_n0000000/T/tmp.X1y2Z3',
    '/private/var/folders/ab/cd1234/T/base.json',
    'C:\\Users\\runneradmin\\AppData\\Local\\Temp\\tmp9988.json',
    'D:\\Temp\\baseline.json',
  ];

  for (const tempOldPath of tempPaths) {
    const resZh = generatePrReport({
      oldWf,
      newWf,
      oldPath: tempOldPath,
      newPath: 'workflows/AI News Daily.json',
      lang: 'zh',
    });
    assert.equal(resZh.markdown.includes(tempOldPath), false, `Leaked temp path in zh: ${tempOldPath}`);
    assert.equal(resZh.markdown.includes('/tmp/'), false);
    assert.ok(resZh.markdown.includes('(`workflows/AI News Daily.json`) · **节点总数**'));

    const resEn = generatePrReport({
      oldWf,
      newWf,
      oldPath: tempOldPath,
      newPath: 'workflows/AI News Daily.json',
      lang: 'en',
    });
    assert.equal(resEn.markdown.includes(tempOldPath), false, `Leaked temp path in en: ${tempOldPath}`);
    assert.ok(resEn.markdown.includes('(`workflows/AI News Daily.json`) · **Executable Nodes**'));
  }
});

test('v2.0.2 #3 (PR Report Bilingual Rename vs Same-Path): renders base-branch comparison note on same path and old repo path on rename (zh & en)', () => {
  const oldWf = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v1.json'));
  const newWf = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v2-clean.json'));

  // 1. Same path (normal modified file in PR): oldLabel === newPath -> no redundant "X vs X"
  const sameZh = generatePrReport({
    oldWf,
    newWf,
    oldPath: '/tmp/tmp.89ZnwghByb',
    oldLabel: 'workflows/AI News Daily.json',
    newPath: 'workflows/AI News Daily.json',
    lang: 'zh',
  });
  assert.equal(sameZh.markdown.includes('/tmp/'), false);
  assert.equal(sameZh.markdown.includes('vs `workflows/AI News Daily.json`'), false);
  assert.ok(sameZh.markdown.includes('(`workflows/AI News Daily.json`)（对比 base 分支版本）'));

  const sameEn = generatePrReport({
    oldWf,
    newWf,
    oldPath: '/tmp/tmp.89ZnwghByb',
    oldLabel: 'workflows/AI News Daily.json',
    newPath: 'workflows/AI News Daily.json',
    lang: 'en',
  });
  assert.equal(sameEn.markdown.includes('/tmp/'), false);
  assert.equal(sameEn.markdown.includes('vs `workflows/AI News Daily.json`'), false);
  assert.ok(sameEn.markdown.includes('(`workflows/AI News Daily.json`) (compared with the base branch version)'));

  // 2. Renamed path (git mv in PR): oldLabel !== newPath -> shows old repo path
  const renameZh = generatePrReport({
    oldWf,
    newWf,
    oldPath: '/tmp/tmp.89ZnwghByb',
    oldLabel: 'workflows/AI News Daily (v1).json',
    newPath: 'workflows/AI News Daily (v2).json',
    lang: 'zh',
  });
  assert.equal(renameZh.markdown.includes('/tmp/'), false);
  assert.ok(
    renameZh.markdown.includes('(`workflows/AI News Daily (v2).json` vs `workflows/AI News Daily (v1).json`)')
  );

  const renameEn = generatePrReport({
    oldWf,
    newWf,
    oldPath: '/tmp/tmp.89ZnwghByb',
    oldLabel: 'workflows/AI News Daily (v1).json',
    newPath: 'workflows/AI News Daily (v2).json',
    lang: 'en',
  });
  assert.equal(renameEn.markdown.includes('/tmp/'), false);
  assert.ok(
    renameEn.markdown.includes('(`workflows/AI News Daily (v2).json` vs `workflows/AI News Daily (v1).json`)')
  );
});

test('v2.0.2 #4 (Action E2E --old-label): action.yml passes --old-label for both modified (M) and renamed (R) workflows without leaking mktemp paths', (t) => {
  if (process.platform === 'win32') {
    t.skip('action.yml bash runner script is verified on Linux/macOS CI runners');
    return;
  }
  const tmpRepo = makeLocalTempDir('action-old-label');
  const wfDir = path.join(tmpRepo, 'workflows');
  const mockBinDir = path.join(tmpRepo, '.mock-bin');
  const localTmpSys = path.join(tmpRepo, '.local-tmp');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.mkdirSync(mockBinDir, { recursive: true });
  fs.mkdirSync(localTmpSys, { recursive: true });

  try {
    const v1Raw = fs.readFileSync(path.join(EXAMPLES_DIR, 'workflow-v1.json'), 'utf8');
    const v2Raw = fs.readFileSync(path.join(EXAMPLES_DIR, 'workflow-v2-clean.json'), 'utf8');

    const modPath = 'workflows/AI News Daily.json';
    const renOldPath = 'workflows/Old Digest.json';
    const renNewPath = 'workflows/New Digest.json';

    const baseSnap = path.join(tmpRepo, '.base.json');
    fs.writeFileSync(baseSnap, v1Raw, 'utf8');
    fs.writeFileSync(path.join(tmpRepo, modPath), v2Raw, 'utf8');
    fs.writeFileSync(path.join(tmpRepo, renNewPath), v2Raw, 'utf8');

    const mockGit = path.join(mockBinDir, 'git');
    fs.writeFileSync(
      mockGit,
      [
        '#!/usr/bin/env bash',
        'if [ "$1" = "cat-file" ]; then',
        '  exit 0',
        'elif [ "$1" = "diff" ]; then',
        `  printf 'M\\t%s\\n' "${modPath}"`,
        `  printf 'R090\\t%s\\t%s\\n' "${renOldPath}" "${renNewPath}"`,
        '  exit 0',
        'elif [ "$1" = "show" ]; then',
        `  cat "${baseSnap}"`,
        '  exit 0',
        'fi',
        'exit 0',
      ].join('\n'),
      { mode: 0o755 }
    );

    const bashScript = extractActionBashScript();
    const nodeBinDir = path.dirname(process.execPath);
    const reportFile = path.join(tmpRepo, 'n8n-xray-pr-report.md');
    const ghOutput = path.join(tmpRepo, 'gh-out.txt');
    fs.writeFileSync(ghOutput, '', 'utf8');

    execFileSync('bash', ['-c', bashScript], {
      cwd: tmpRepo,
      env: {
        ...process.env,
        TMPDIR: localTmpSys,
        PATH: `${mockBinDir}:${nodeBinDir}:${process.env.PATH || '/usr/bin:/bin'}`,
        INPUT_DIR: 'workflows',
        BASE_REF: 'base123',
        STRICT_MODE: 'false',
        REPORT_LANG: 'zh',
        REPORT_FILE: reportFile,
        ACTION_DIR: ROOT_DIR,
        GITHUB_OUTPUT: ghOutput,
      },
      encoding: 'utf8',
    });

    const md = fs.readFileSync(reportFile, 'utf8');
    assert.equal(md.includes(localTmpSys), false, 'Must not leak TMPDIR mktemp path');
    assert.equal(/\/tmp\/tmp\./.test(md), false, 'Must not contain /tmp/tmp.xxx');
    assert.ok(md.includes('(`workflows/AI News Daily.json`)（对比 base 分支版本）'));
    assert.ok(md.includes('(`workflows/New Digest.json` vs `workflows/Old Digest.json`)'));
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('v2.0.2 #5 (Help & TypeScript Sync): bilingual --help and src/index.d.ts document --old-label and truncate-report / truncateReport', () => {
  const zhHelp = [];
  const enHelp = [];
  assert.equal(runCli(['--help', '--lang', 'zh'], { stdout: (m) => zhHelp.push(m), stderr: () => {} }), 0);
  assert.equal(runCli(['--help', '--lang', 'en'], { stdout: (m) => enHelp.push(m), stderr: () => {} }), 0);

  assert.match(zhHelp.join('\n'), /--old-label <text>/);
  assert.match(zhHelp.join('\n'), /truncate-report <in\.md> --max <chars>/);
  assert.match(enHelp.join('\n'), /--old-label <text>/);
  assert.match(enHelp.join('\n'), /truncate-report <in\.md> --max <chars>/);

  const dts = fs.readFileSync(path.join(ROOT_DIR, 'src', 'index.d.ts'), 'utf8');
  assert.match(dts, /oldLabel\?:\s*string;/);
  assert.match(dts, /export interface TruncateReportOptions/);
  assert.match(dts, /export function truncateReport\(markdown:\s*string,\s*options\?:\s*TruncateReportOptions\):\s*string;/);
});

// ---------------------------------------------------------------------------
// Problem B: Safe Line-Boundary & Code-Fence PR Comment Truncation
// ---------------------------------------------------------------------------

test('v2.0.2 #6 (truncateReport Short Identity): returns short reports completely unchanged', () => {
  const shortMd = [
    '## 🩻 `n8n-xray` 工作流 PR 自动体检报告',
    '',
    '```mermaid',
    'flowchart LR',
    '  A["Start"] --> B["End"]',
    '```',
    '',
  ].join('\n');

  assert.equal(truncateReport(shortMd, { max: 5000, lang: 'zh' }), shortMd);
  assert.equal(truncateReport(shortMd, { max: shortMd.length, lang: 'en' }), shortMd);
});

test('v2.0.2 #7 (truncateReport Max Limit & Suffix): truncates oversized report within max chars and ends with notice', () => {
  const sections = [];
  for (let i = 1; i <= 40; i++) {
    sections.push(`### Section ${i}\n- Logic change item ${i}: updated prompt parameters and threshold rules.`);
  }
  const longMd = sections.join('\n\n');
  const max = 800;

  const out = truncateReport(longMd, { max, lang: 'zh' });
  assert.ok(out.length <= max, `Expected truncated length <= ${max}, got ${out.length}`);
  assert.equal(out.endsWith(EXPECTED_NOTICE_ZH), true);
  assert.ok(out.includes('### Section 1'));
});

test('v2.0.2 #8 (truncateReport Mermaid Code Fence Closure): closes unclosed ```mermaid block so ``` count is strictly even', () => {
  const mermaidLines = ['flowchart LR'];
  for (let i = 1; i <= 60; i++) {
    mermaidLines.push(`  N${i}["Node_${i}_Long_Workflow_Step"] --> N${i + 1}["Node_${i + 1}_Long_Workflow_Step"]`);
  }
  const mdWithGiantMermaid = [
    '## 🩻 `n8n-xray` Workflow PR Gatekeeper Report',
    '',
    '### 2️⃣ Mermaid Logic Diff Flowchart',
    '',
    '```mermaid',
    ...mermaidLines,
    '```',
    '',
    '### 3️⃣ Security Matrix',
  ].join('\n');

  // Pick a max that lands squarely inside the ```mermaid block
  const out = truncateReport(mdWithGiantMermaid, { max: 750, lang: 'en' });
  assert.ok(out.length <= 750, `Expected length <= 750, got ${out.length}`);
  assert.ok(out.includes('```mermaid'), 'Should retain start of mermaid block');
  const fenceMatches = out.match(/```/g) || [];
  assert.equal(fenceMatches.length % 2, 0, `Expected even number of \`\`\` fences, got ${fenceMatches.length}`);
  assert.ok(fenceMatches.length >= 2);
  assert.equal(out.endsWith(EXPECTED_NOTICE_EN), true);
});

test('v2.0.2 #9 (truncateReport Markdown Table Row Integrity): never slices in the middle of a Markdown table row', () => {
  const rows = [
    '| 级别 | 规则 | 节点 | 问题详情 | 修复建议 |',
    '| :--- | :--- | :--- | :--- | :--- |',
  ];
  for (let i = 1; i <= 40; i++) {
    rows.push(
      `| 🔴 Error | \`SEC001\` | \`Node_${i}\` | 检出第 ${i} 处硬编码敏感 API 密钥 | 改用 \`$env.API_KEY_${i}\` 环境变量 |`
    );
  }
  const tableMd = ['## PR Report', '', '#### 🚨 检出问题清单与修复指引', '', ...rows].join('\n');
  const originalRowSet = new Set(rows);

  // Test across multiple cut budgets inside the table to verify zero mid-row cuts
  for (const max of [360, 420, 550, 900]) {
    const out = truncateReport(tableMd, { max, lang: 'zh' });
    assert.ok(out.length <= max, `Expected length <= ${max}, got ${out.length}`);
    assert.equal(out.endsWith(EXPECTED_NOTICE_ZH), true);

    const outTableLines = out.split('\n').filter((l) => l.trimStart().startsWith('|'));
    for (const line of outTableLines) {
      assert.equal(
        originalRowSet.has(line),
        true,
        `Table row was sliced mid-line instead of whole-line retention/discard: ${line}`
      );
    }
    // If any table lines remain, there must be at least header + separator + 1 data row (never a lone half-header)
    if (outTableLines.length > 0) {
      assert.ok(outTableLines.length >= 3, `Expected complete table with >=1 row, got ${outTableLines.length} lines`);
    }
  }
});

test('v2.0.2 #10 (truncateReport Bilingual Notices): emits exact Chinese and English truncation notices', () => {
  const oversized = Array.from({ length: 100 }, (_, i) => `- Finding line #${i + 1} with details`).join('\n');

  const zhRes = truncateReport(oversized, { max: 500, lang: 'zh' });
  const enRes = truncateReport(oversized, { max: 500, lang: 'en' });

  assert.ok(zhRes.length <= 500);
  assert.ok(enRes.length <= 500);
  assert.equal(zhRes.endsWith(EXPECTED_NOTICE_ZH), true);
  assert.equal(enRes.endsWith(EXPECTED_NOTICE_EN), true);
});

test('v2.0.2 #11 (CLI truncate-report): binary subcommand exits 0 and writes truncated output file within --max', () => {
  const tmpDir = makeLocalTempDir('cli-truncate');
  try {
    const inFile = path.join(tmpDir, 'input-report.md');
    const outFile = path.join(tmpDir, 'output-report.md');

    const lines = ['## Multi-Workflow PR Report', '', '```mermaid', 'flowchart LR'];
    for (let i = 1; i <= 80; i++) {
      lines.push(`  Step${i}["Step ${i}"] --> Step${i + 1}["Step ${i + 1}"]`);
    }
    lines.push('```');
    fs.writeFileSync(inFile, lines.join('\n'), 'utf8');

    const res = spawnSync(
      process.execPath,
      [BIN_PATH, 'truncate-report', inFile, '--max', '650', '--lang', 'en', '-o', outFile],
      { encoding: 'utf8' }
    );

    assert.equal(res.status, 0, `Expected exit code 0, stderr: ${res.stderr}`);
    assert.equal(fs.existsSync(outFile), true);
    const written = fs.readFileSync(outFile, 'utf8');
    assert.ok(written.length <= 650, `Expected written length <= 650, got ${written.length}`);
    assert.equal((written.match(/```/g) || []).length % 2, 0);
    assert.equal(written.endsWith(EXPECTED_NOTICE_EN), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v2.0.2 #12 (Action E2E >60000 Truncation): truncates report_file <=60000, saves .full.md, and appends full report to GITHUB_STEP_SUMMARY', (t) => {
  if (process.platform === 'win32') {
    t.skip('action.yml bash runner script is verified on Linux/macOS CI runners');
    return;
  }
  const tmpRepo = makeLocalTempDir('action-truncate-60k');
  const wfDir = path.join(tmpRepo, 'workflows');
  const mockBinDir = path.join(tmpRepo, '.mock-bin');
  const localTmpSys = path.join(tmpRepo, '.local-tmp');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.mkdirSync(mockBinDir, { recursive: true });
  fs.mkdirSync(localTmpSys, { recursive: true });

  try {
    const v1Raw = fs.readFileSync(path.join(EXAMPLES_DIR, 'workflow-v1.json'), 'utf8');
    const v2CleanObj = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v2-clean.json'));
    const baseSnap = path.join(tmpRepo, '.base.json');
    fs.writeFileSync(baseSnap, v1Raw, 'utf8');

    // Generate 28 workflows so combined report easily exceeds 65,000 chars (~85,000+ bytes)
    const diffLines = [];
    for (let i = 1; i <= 28; i++) {
      const rel = `workflows/pipeline-${String(i).padStart(2, '0')}.json`;
      const wfCopy = { ...v2CleanObj, name: `Production Pipeline #${i} (12-Node Multi-Channel Flow)` };
      fs.writeFileSync(path.join(tmpRepo, rel), JSON.stringify(wfCopy), 'utf8');
      diffLines.push(`  printf 'M\\t%s\\n' "${rel}"`);
    }

    const mockGit = path.join(mockBinDir, 'git');
    fs.writeFileSync(
      mockGit,
      [
        '#!/usr/bin/env bash',
        'if [ "$1" = "cat-file" ]; then',
        '  exit 0',
        'elif [ "$1" = "diff" ]; then',
        ...diffLines,
        '  exit 0',
        'elif [ "$1" = "show" ]; then',
        `  cat "${baseSnap}"`,
        '  exit 0',
        'fi',
        'exit 0',
      ].join('\n'),
      { mode: 0o755 }
    );

    const bashScript = extractActionBashScript();
    const nodeBinDir = path.dirname(process.execPath);
    const reportFile = path.join(tmpRepo, 'n8n-xray-pr-report.md');
    const fullReportFile = path.join(tmpRepo, 'n8n-xray-pr-report.full.md');
    const stepSummaryFile = path.join(tmpRepo, 'step-summary.md');
    const ghOutput = path.join(tmpRepo, 'gh-out.txt');
    fs.writeFileSync(stepSummaryFile, '', 'utf8');
    fs.writeFileSync(ghOutput, '', 'utf8');

    execFileSync('bash', ['-c', bashScript], {
      cwd: tmpRepo,
      env: {
        ...process.env,
        TMPDIR: localTmpSys,
        PATH: `${mockBinDir}:${nodeBinDir}:${process.env.PATH || '/usr/bin:/bin'}`,
        INPUT_DIR: 'workflows',
        BASE_REF: 'base123',
        STRICT_MODE: 'false',
        REPORT_LANG: 'en',
        REPORT_FILE: reportFile,
        ACTION_DIR: ROOT_DIR,
        GITHUB_OUTPUT: ghOutput,
        GITHUB_STEP_SUMMARY: stepSummaryFile,
      },
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
    });

    assert.equal(fs.existsSync(reportFile), true);
    assert.equal(fs.existsSync(fullReportFile), true, 'Expected .full.md backup when report exceeds 60000');

    const commentReport = fs.readFileSync(reportFile, 'utf8');
    const fullReport = fs.readFileSync(fullReportFile, 'utf8');
    const stepSummary = fs.readFileSync(stepSummaryFile, 'utf8');

    assert.ok(fullReport.length > 60000, `Expected full report > 60000 chars, got ${fullReport.length}`);
    assert.ok(fullReport.includes('Production Pipeline #28'), 'Full report must include the last workflow');

    assert.ok(commentReport.length <= 60000, `Expected truncated report <= 60000 chars, got ${commentReport.length}`);
    assert.ok(
      Buffer.byteLength(commentReport, 'utf8') <= 60000,
      `Expected truncated report <= 60000 bytes, got ${Buffer.byteLength(commentReport, 'utf8')}`
    );
    assert.equal((commentReport.match(/```/g) || []).length % 2, 0, 'Fences in truncated PR comment must be balanced');
    assert.equal(commentReport.endsWith(EXPECTED_NOTICE_EN), true);

    // Step summary has a 1 MiB limit, so this ~90KB full report should appear in full in GITHUB_STEP_SUMMARY
    assert.equal(stepSummary, fullReport);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('v2.0.2 #13 (Action E2E >900KB Step Summary Cap): line-truncates GITHUB_STEP_SUMMARY when full report exceeds 900,000 bytes', () => {
  const tmpDir = makeLocalTempDir('summary-900k');
  try {
    const chunk = [
      '## 🩻 `n8n-xray` 工作流 PR 自动体检报告',
      '',
      '```mermaid',
      'flowchart LR',
      '  A["抓新闻"] --> B["AI 质量打分"] --> C["生成文案"]',
      '```',
      '',
      '| 安检维度 | 状态 | 检出数 | 说明 |',
      '| :--- | :--- | :--- | :--- |',
      '| 🔐 密钥与私密 Webhook 防线 (`SEC001`) | ✅ 通过 | 0 | 排查明文 API Key |',
      '',
    ].join('\n');

    // ~1.05 MB raw Markdown (> 900,000 bytes)
    const hugeMd = Array.from({ length: 3200 }, (_, i) => `<!-- wf-${i} -->\n${chunk}`).join('\n---\n\n');
    assert.ok(Buffer.byteLength(hugeMd, 'utf8') > 950000);

    const summaryMd = truncateReport(hugeMd, { max: 900000, maxBytes: 900000, lang: 'zh' });
    const summaryBytes = Buffer.byteLength(summaryMd, 'utf8');
    assert.ok(summaryBytes <= 900000, `Expected step summary <= 900000 bytes, got ${summaryBytes}`);
    assert.equal((summaryMd.match(/```/g) || []).length % 2, 0);
    assert.equal(summaryMd.endsWith(EXPECTED_NOTICE_ZH), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v2.0.2 #14 (Release & Docs): package.json is >=2.0.2, CHANGELOG & bilingual READMEs document truncation, and test/ has zero hardcoded version literals', () => {
  const pkg = readJsonFile(path.join(ROOT_DIR, 'package.json'));
  const parts = pkg.version.split('.').map(Number);
  assert.equal(parts[0], 2);
  assert.ok(parts[1] > 0 || parts[2] >= 2, `Expected version >= 2.0.2, got ${pkg.version}`);

  const changelog = fs.readFileSync(path.join(ROOT_DIR, 'CHANGELOG.md'), 'utf8');
  assert.match(changelog, /## \[2\.0\.2\]/);

  const readmeZh = fs.readFileSync(path.join(ROOT_DIR, 'README.md'), 'utf8');
  const readmeEn = fs.readFileSync(path.join(ROOT_DIR, 'README.en.md'), 'utf8');
  assert.match(readmeZh, /评论过长会自动截断/);
  assert.match(readmeZh, /Actions 运行摘要/);
  assert.match(readmeEn, /automatically truncated/i);
  assert.match(readmeEn, /Step Summary/i);

  // Ensure no test file hardcodes `assert.equal(pkg.version, '...')`
  const testFiles = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js'));
  for (const file of testFiles) {
    const src = fs.readFileSync(path.join(__dirname, file), 'utf8');
    assert.equal(
      /assert\.equal\(\s*pkg\.version\s*,\s*['"]\d+\.\d+\.\d+['"]/.test(src),
      false,
      `Found hardcoded pkg.version equality assertion in test/${file}`
    );
  }
});
