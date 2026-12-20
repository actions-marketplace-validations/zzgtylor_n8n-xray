'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const api = require('../src/index');
const { runCli } = require('../src/cli');
const { readJsonFile } = require('../src/utils/helpers');

const ROOT_DIR = path.join(__dirname, '..');
const BIN_PATH = path.join(ROOT_DIR, 'bin', 'n8n-xray.js');
const EXAMPLES_DIR = path.join(ROOT_DIR, 'examples');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `n8n-xray-v2-${prefix}-`));
}

/**
 * Strict zero-dependency XML/SVG tag-balance & unescaped-entity validator.
 */
function assertWellFormedXmlSvg(svgSource, label = 'svg') {
  assert.match(svgSource, /<svg\b[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, `${label}: missing <svg xmlns>`);
  assert.equal(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/.test(svgSource), false, `${label}: contains unescaped '&'`);

  const cleaned = svgSource
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?xml[\s\S]*?\?>/g, '');

  const tagRe = /<\/?([A-Za-z_][\w:.-]*)(\s[^<>]*?)?(\/?)>/g;
  const stack = [];
  let match;
  let sawRootSvg = false;

  while ((match = tagRe.exec(cleaned)) !== null) {
    const full = match[0];
    const tagName = match[1];
    const selfClosing = match[3] === '/';
    const isClosing = full.startsWith('</');

    if (tagName === 'svg') sawRootSvg = true;

    if (isClosing) {
      assert.ok(stack.length > 0, `${label}: unexpected closing tag </${tagName}>`);
      const top = stack.pop();
      assert.equal(top, tagName, `${label}: mismatched closing tag </${tagName}>, expected </${top}>`);
    } else if (!selfClosing) {
      stack.push(tagName);
    }
  }

  assert.equal(sawRootSvg, true, `${label}: no <svg> element found`);
  assert.deepEqual(stack, [], `${label}: unclosed XML tags remaining: ${stack.join(', ')}`);
}

// ---------------------------------------------------------------------------
// 1. Brand Switch & Package Metadata Verification
// ---------------------------------------------------------------------------

test('v2.0 Brand #1: package.json, bin/n8n-xray.js, action.yml, and workflow templates are 100% unified under n8n-xray', () => {
  const pkg = readJsonFile(path.join(ROOT_DIR, 'package.json'));
  assert.equal(pkg.name, 'n8n-xray');
  assert.match(pkg.version, /^2\.\d+\.\d+$/);
  // npm normalizes bin paths to the "bin/x.js" form on publish; accept both equivalent spellings.
  assert.equal(path.posix.normalize(pkg.bin['n8n-xray']), 'bin/n8n-xray.js');
  assert.equal(pkg.types, './src/index.d.ts');
  assert.equal(pkg.dependencies, undefined, 'Must preserve 100% zero runtime dependencies');
  assert.ok(pkg.files.includes('examples/'), 'package.json files must bundle examples/ for npx n8n-xray demo');
  assert.ok(pkg.files.includes('assets/'), 'package.json files must bundle assets/');
  assert.ok(pkg.files.includes('README.en.md'));

  assert.equal(fs.existsSync(BIN_PATH), true);
  assert.equal(fs.existsSync(path.join(ROOT_DIR, 'bin', 'n8n-doctor.js')), false);
  if (process.platform !== 'win32') {
    const binStat = fs.statSync(BIN_PATH);
    assert.ok((binStat.mode & 0o111) !== 0, 'bin/n8n-xray.js must be executable (chmod +x)');
  }

  const actionYml = fs.readFileSync(path.join(ROOT_DIR, 'action.yml'), 'utf8');
  assert.match(actionYml, /bin\/n8n-xray\.js/);
  assert.match(actionYml, /n8n-xray-pr-report\.md/);

  const exampleActionPath = path.join(EXAMPLES_DIR, 'github-workflow-n8n-xray.yml');
  assert.equal(fs.existsSync(exampleActionPath), true);
  assert.equal(fs.existsSync(path.join(EXAMPLES_DIR, 'github-workflow-n8n-doctor.yml')), false);
  assert.match(fs.readFileSync(exampleActionPath, 'utf8'), /<!-- n8n-xray-pr-comment -->/);
});

// ---------------------------------------------------------------------------
// 2. Interactive 3-Act Live Showcase (`n8n-xray demo`)
// ---------------------------------------------------------------------------

test('v2.0 Demo #2: `n8n-xray demo` (Chinese default) runs 3-act showcase and exits with code 0', () => {
  const pkg = readJsonFile(path.join(ROOT_DIR, 'package.json'));
  const logs = [];
  const code = runCli(['demo', '--no-color'], {
    stdout: (m) => logs.push(m),
    stderr: (m) => logs.push(m),
  });
  const output = logs.join('\n');

  assert.equal(code, 0);
  assert.ok(output.includes(`n8n-xray v${pkg.version}`), `Expected demo banner to include v${pkg.version}`);
  assert.match(output, /第一幕/);
  assert.match(output, /过滤 7 处/);
  assert.match(output, /2 处核心修改/);
  assert.match(output, /第二幕/);
  assert.match(output, /SEC001/);
  assert.match(output, /REF001/);
  assert.match(output, /LOOP001/);
  assert.match(output, /第三幕/);
  assert.match(output, /Cannot read properties of null \(reading 'map'\)/);
  assert.match(output, /发布到 X \(Twitter\)/);
  assert.match(output, /推送客户群通知/);
  assert.match(output, /npx n8n-xray init/);
});

test('v2.0 Demo #3: `n8n-xray demo --lang en` outputs idiomatic English 3-act showcase and supports --out HTML export', () => {
  const tmpDir = makeTempDir('demo-en');
  const htmlOut = path.join(tmpDir, 'showcase.html');

  try {
    const res = spawnSync(process.execPath, [BIN_PATH, 'demo', '--lang', 'en', '--no-color', '--out', htmlOut], {
      encoding: 'utf8',
    });
    assert.equal(res.status, 0);
    assert.match(res.stdout, /\[ACT 1 \/ 3\].*X-Ray Semantic Diff/);
    assert.match(res.stdout, /7 UI distractions filtered/);
    assert.match(res.stdout, /\[ACT 2 \/ 3\].*Security, Broken-Ref & Loop X-Ray/);
    assert.match(res.stdout, /\[ACT 3 \/ 3\].*3:00 AM Crash Diagnosis & 0-Token Firewall Replay/);
    assert.match(res.stdout, /\[FIREWALL BLOCKED\]/);

    assert.equal(fs.existsSync(htmlOut), true);
    const html = fs.readFileSync(htmlOut, 'utf8');
    assert.match(html, /<!DOCTYPE html>/);
    assert.match(html, /Act I — Semantic X-Ray Diff/);
    const svgMatches = html.match(/<svg class="xray-topology-svg"/g) || [];
    assert.equal(svgMatches.length, 3, '3-in-1 demo HTML must embed 3 inline SVG topology diagrams');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3. Self-Contained HTML Reports & XSS Escaping (`--format html`)
// ---------------------------------------------------------------------------

test('v2.0 HTML #4: `--format html` generates self-contained HTML with inline <svg> topology for diff, check, directory check, test, and pr-report', () => {
  const v1Path = path.join(EXAMPLES_DIR, 'workflow-v1.json');
  const v2CleanPath = path.join(EXAMPLES_DIR, 'workflow-v2-clean.json');
  const v2BuggyPath = path.join(EXAMPLES_DIR, 'workflow-v2-buggy.json');
  const mockPath = path.join(EXAMPLES_DIR, 'mock-step10.json');

  const cases = [
    { args: ['diff', v1Path, v2CleanPath, '--format', 'html'], expectCode: 0 },
    { args: ['check', v2BuggyPath, '--format', 'html'], expectCode: 1 },
    { args: ['check', EXAMPLES_DIR, '--format', 'html', '--lang', 'en'], expectCode: 1 },
    { args: ['test', v2CleanPath, '--mock', mockPath, '--format', 'html'], expectCode: 0 },
    { args: ['pr-report', v1Path, v2CleanPath, '--format', 'html', '--lang', 'en'], expectCode: 0 },
  ];

  for (const c of cases) {
    const out = [];
    const code = runCli(c.args, { stdout: (m) => out.push(m), stderr: () => {} });
    const html = out.join('\n');
    assert.equal(code, c.expectCode, `Unexpected exit code for: ${c.args.join(' ')}`);
    assert.match(html, /^<!DOCTYPE html>/);
    assert.match(html, /<svg class="xray-topology-svg"/);
    // Must be 100% zero external CDN / network assets
    assert.equal(/<(?:script|link|img)\b[^>]*(?:src|href)="https?:\/\//i.test(html), false, 'HTML report must have zero external CDN dependencies');
  }
});

test('v2.0 HTML Security #5: strictly escapes XSS vectors (<script>, onerror, <YOUR_API_KEY>) across node names, prompts, and payloads', () => {
  const xssOld = {
    name: 'XSS <script>alert("title")</script>',
    nodes: [
      {
        id: 'x1',
        name: 'Inject<img src=x onerror=alert(1)>',
        type: '@n8n/n8n-nodes-langchain.openAi',
        parameters: {
          prompt: 'Use <YOUR_API_KEY> and never run <script>window.pwned=1</script>',
        },
      },
    ],
    connections: {},
  };
  const xssNew = {
    name: 'XSS <script>alert("title")</script>',
    nodes: [
      {
        id: 'x1',
        name: 'Inject<img src=x onerror=alert(1)>',
        type: '@n8n/n8n-nodes-langchain.openAi',
        parameters: {
          prompt: 'Updated <YOUR_API_KEY> prompt with </script><svg onload=alert(2)>',
          apiKey: 'sk-proj-1234567890abcdefghijklmnop',
        },
      },
    ],
    connections: {},
  };

  const diffRes = api.diffWorkflows(xssOld, xssNew, { lang: 'en' });
  const diffHtml = api.formatDiffReport(diffRes, { format: 'html', oldWf: xssOld, newWf: xssNew, lang: 'en' });
  const lintRes = api.lintWorkflow(xssNew, { lang: 'en' });
  const lintHtml = api.formatLintReport(lintRes, { format: 'html', workflow: xssNew, lang: 'en' });

  const replayRes = api.replayWorkflow(
    {
      name: 'Replay <script>alert(9)</script>',
      nodes: [
        {
          id: 'r1',
          name: 'Send<img src=x onerror=alert(9)>',
          type: 'n8n-nodes-base.httpRequest',
          parameters: { url: 'https://api.example.com', headerToken: '<YOUR_API_KEY>' },
        },
      ],
      connections: {},
    },
    { fromNode: 'Send<img src=x onerror=alert(9)>', inputItems: [{ tag: '<script>bad()</script>' }] },
    { lang: 'en' }
  );
  const replayHtml = api.formatReplayReport(replayRes, { format: 'html', lang: 'en' });

  for (const html of [diffHtml, lintHtml, replayHtml]) {
    assert.equal(html.includes('<script>alert('), false);
    assert.equal(html.includes('<script>window.pwned'), false);
    assert.equal(html.includes('<script>bad()'), false);
    assert.equal(html.includes('<img src=x onerror='), false);
    assert.equal(html.includes('<svg onload='), false);
    assert.equal(html.includes('<YOUR_API_KEY>'), false, '<YOUR_API_KEY> must be escaped so browser renders it literally');
    assert.ok(html.includes('&lt;img src=x onerror=alert('));
  }
  assert.ok(diffHtml.includes('&lt;YOUR_API_KEY&gt;'));
  assert.ok(replayHtml.includes('&lt;YOUR_API_KEY&gt;'));
  assert.ok(lintHtml.includes('&lt;script&gt;alert(&quot;title&quot;)&lt;/script&gt;'));
});

// ---------------------------------------------------------------------------
// 4. Full End-to-End Bilingual Support (`--lang en` & `N8N_XRAY_LANG`)
// ---------------------------------------------------------------------------

test('v2.0 Bilingual #6: `--lang en` translates --help, diff, check, test, and pr-report with zero untranslated Chinese report headers', () => {
  const v1Path = path.join(EXAMPLES_DIR, 'workflow-v1.json');
  const v2CleanPath = path.join(EXAMPLES_DIR, 'workflow-v2-clean.json');
  const v2BuggyPath = path.join(EXAMPLES_DIR, 'workflow-v2-buggy.json');
  const mockPath = path.join(EXAMPLES_DIR, 'mock-step10.json');

  // 1. --help
  const helpLogs = [];
  assert.equal(runCli(['--help', '--lang', 'en'], { stdout: (m) => helpLogs.push(m), stderr: () => {} }), 0);
  const helpOut = helpLogs.join('\n');
  assert.match(helpOut, /Usage:\s+n8n-xray <command>/);
  assert.equal(/核心命令|常用选项/.test(helpOut), false);

  // 2. diff --lang en
  const diffLogs = [];
  assert.equal(
    runCli(['diff', v1Path, v2CleanPath, '--lang', 'en', '--no-color'], {
      stdout: (m) => diffLogs.push(m),
      stderr: () => {},
    }),
    0
  );
  const diffOut = diffLogs.join('\n');
  assert.match(diffOut, /Semantic Workflow Diff Report/);
  assert.match(diffOut, /Condition threshold changed from 0\.7 to 0\.85/);
  assert.match(diffOut, /Prompt modified/);
  assert.equal(/语义级工作流对比报告|核心摘要/.test(diffOut), false);

  // 3. check --lang en
  const checkLogs = [];
  assert.equal(
    runCli(['check', v2BuggyPath, '--lang', 'en', '--no-color'], {
      stdout: (m) => checkLogs.push(m),
      stderr: () => {},
    }),
    1
  );
  const checkOut = checkLogs.join('\n');
  assert.match(checkOut, /Security & Stability Report/);
  assert.match(checkOut, /likely renamed to "抓取资讯"/);
  assert.match(checkOut, /High-Risk Token\/Quota Burn Alert/);
  assert.equal(/上线与开源安检报告|修复建议/.test(checkOut), false);

  // 4. test --lang en
  const testLogs = [];
  assert.equal(
    runCli(['test', v2CleanPath, '--mock', mockPath, '--lang', 'en', '--no-color'], {
      stdout: (m) => testLogs.push(m),
      stderr: () => {},
    }),
    0
  );
  const testOut = testLogs.join('\n');
  assert.match(testOut, /Offline Sandbox Firewall Replay/);
  assert.match(testOut, /Skipped 7 upstream nodes/);
  assert.match(testOut, /\[FIREWALL BLOCK\]/);
  assert.equal(/离线沙盒录像回放报告|执行轨迹/.test(testOut), false);

  // 5. pr-report --lang en
  const prLogs = [];
  assert.equal(
    runCli(['pr-report', v1Path, v2CleanPath, '--lang', 'en'], {
      stdout: (m) => prLogs.push(m),
      stderr: () => {},
    }),
    0
  );
  const prOut = prLogs.join('\n');
  assert.match(prOut, /Workflow PR Gatekeeper Report/);
  assert.match(prOut, /Safety Gatekeeper Passed — Ready to Merge/);
  assert.match(prOut, /Security & Stability Gatekeeper Matrix/);
  assert.equal(/工作流 PR 自动体检报告|安检维度/.test(prOut), false);
});

test('v2.0 Bilingual #7: N8N_XRAY_LANG=en environment variable switches language automatically when --lang flag is omitted', () => {
  const res = spawnSync(
    process.execPath,
    [BIN_PATH, 'check', path.join(EXAMPLES_DIR, 'workflow-v2-clean.json'), '--no-color'],
    {
      encoding: 'utf8',
      env: { ...process.env, N8N_XRAY_LANG: 'en' },
    }
  );
  assert.equal(res.status, 0);
  assert.match(res.stdout, /All checks passed! Zero hardcoded secrets/);
});

// ---------------------------------------------------------------------------
// 5. Recursive Directory Batch Scanning (`n8n-xray check <dir>` & `scanDirectory`)
// ---------------------------------------------------------------------------

test('v2.0 Directory Scan #8: `check examples/` identifies exact 3 workflows and skips execution-3am-failed.json & mock-step10.json', () => {
  const scanRes = api.scanDirectory(EXAMPLES_DIR, { lang: 'en' });
  assert.equal(scanRes.totalWorkflows, 3);
  assert.equal(scanRes.passedCount, 2);
  assert.equal(scanRes.failedCount, 1);
  assert.equal(scanRes.passed, false);
  assert.equal(scanRes.skippedFiles.length, 2);
  assert.ok(scanRes.skippedFiles.includes('execution-3am-failed.json'));
  assert.ok(scanRes.skippedFiles.includes('mock-step10.json'));

  // Verify CLI directory check exit code & GitHub annotations
  const logs = [];
  const code = runCli(['check', EXAMPLES_DIR, '--lang', 'en', '--github-annotations', '--no-color'], {
    stdout: (m) => logs.push(m),
    stderr: () => {},
  });
  assert.equal(code, 1);
  const text = logs.join('\n');
  assert.match(text, /Repository Health Leaderboard/);
  assert.match(text, /::error file=.*workflow-v2-buggy\.json,title=n8n-xray SEC001::/);
});

test('v2.0 Directory Scan #9: recursive nested folder scan ignores package.json, node_modules, and .git, returning 0 when all clean', () => {
  const tmpDir = makeTempDir('dir-scan');
  try {
    fs.mkdirSync(path.join(tmpDir, 'nested', 'team-a'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'node_modules', 'some-pkg'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, '.git'), { recursive: true });

    const cleanWf = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v2-clean.json'));
    const buggyWf = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v2-buggy.json'));

    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'my-repo', nodes: [] }));
    fs.writeFileSync(path.join(tmpDir, 'nested', 'team-a', 'clean-flow.json'), JSON.stringify(cleanWf));
    // Put a buggy workflow inside node_modules to verify node_modules is strictly ignored!
    fs.writeFileSync(path.join(tmpDir, 'node_modules', 'some-pkg', 'ignored-buggy.json'), JSON.stringify(buggyWf));

    const out = [];
    const code = runCli(['check', tmpDir, '--format', 'json'], {
      stdout: (m) => out.push(m),
      stderr: () => {},
    });
    assert.equal(code, 0);
    const parsed = JSON.parse(out.join('\n'));
    assert.equal(parsed.totalWorkflows, 1);
    assert.equal(parsed.passedCount, 1);
    assert.equal(parsed.failedCount, 0);
    assert.ok(parsed.skippedFiles.includes('package.json'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6. One-Click Repository Guardian (`n8n-xray init` & `initRepository`)
// ---------------------------------------------------------------------------

test('v2.0 Init #10: `n8n-xray init` creates executable pre-commit hook and GitHub Action workflow idempotently', () => {
  const tmpRepo = makeTempDir('init-fresh');
  try {
    fs.mkdirSync(path.join(tmpRepo, '.git', 'hooks'), { recursive: true });

    const logs1 = [];
    const code1 = runCli(['init', '--dir', tmpRepo, '--workflows', 'automations', '--lang', 'en', '--no-color'], {
      stdout: (m) => logs1.push(m),
      stderr: () => {},
    });
    assert.equal(code1, 0);

    const hookPath = path.join(tmpRepo, '.git', 'hooks', 'pre-commit');
    const ciPath = path.join(tmpRepo, '.github', 'workflows', 'n8n-xray.yml');
    assert.equal(fs.existsSync(hookPath), true);
    assert.equal(fs.existsSync(ciPath), true);

    if (process.platform !== 'win32') {
      const hookStat = fs.statSync(hookPath);
      assert.ok((hookStat.mode & 0o111) !== 0, 'pre-commit hook must have chmod +x executable permission');
    }

    const hookContent1 = fs.readFileSync(hookPath, 'utf8');
    assert.match(hookContent1, /# >>> n8n-xray pre-commit >>>/);
    assert.match(hookContent1, /# <<< n8n-xray pre-commit <<</);
    assert.match(hookContent1, /npx --no-install n8n-xray/);

    const ciContent1 = fs.readFileSync(ciPath, 'utf8');
    assert.match(ciContent1, /automations\/\*\*\/\*\.json/);
    assert.match(ciContent1, /<!-- n8n-xray-pr-comment -->/);

    // Re-run `init` to verify idempotency (no duplicate marker blocks, existing CI file not overwritten without --force)
    fs.writeFileSync(ciPath, ciContent1 + '\n# custom-user-comment\n', 'utf8');
    const code2 = runCli(['init', '--dir', tmpRepo, '--lang', 'en', '--no-color'], {
      stdout: () => {},
      stderr: () => {},
    });
    assert.equal(code2, 0);

    const hookContent2 = fs.readFileSync(hookPath, 'utf8');
    const startOccurrences = (hookContent2.match(/# >>> n8n-xray pre-commit >>>/g) || []).length;
    assert.equal(startOccurrences, 1, 'Idempotent init must never duplicate pre-commit blocks');

    const ciContent2 = fs.readFileSync(ciPath, 'utf8');
    assert.match(ciContent2, /# custom-user-comment/, 'Existing CI workflow must not be overwritten unless --force');
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('v2.0 Init #11: `n8n-xray init` preserves existing custom pre-commit hook scripts (including before trailing exit 0)', () => {
  const tmpRepo = makeTempDir('init-existing-hook');
  try {
    const hooksDir = path.join(tmpRepo, '.git', 'hooks');
    fs.mkdirSync(hooksDir, { recursive: true });
    const hookPath = path.join(hooksDir, 'pre-commit');
    const legacyHook = [
      '#!/bin/sh',
      'echo "Running legacy team lint-staged check..."',
      'npm run custom-lint',
      'exit 0',
    ].join('\n');
    fs.writeFileSync(hookPath, legacyHook, { encoding: 'utf8', mode: 0o755 });

    const res = api.initRepository({ dir: tmpRepo, hooksOnly: true, lang: 'en' });
    assert.equal(res.hookStatus, 'appended');
    assert.equal(res.ciStatus, 'skipped');

    const merged = fs.readFileSync(hookPath, 'utf8');
    assert.match(merged, /Running legacy team lint-staged check/);
    assert.match(merged, /npm run custom-lint/);
    assert.match(merged, /# >>> n8n-xray pre-commit >>>/);
    // Verify n8n-xray block was placed BEFORE trailing `exit 0` so it actually runs!
    const blockIdx = merged.indexOf('# >>> n8n-xray pre-commit >>>');
    const exitIdx = merged.lastIndexOf('exit 0');
    assert.ok(blockIdx < exitIdx, 'n8n-xray hook block must appear before trailing exit 0');
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 7. SVG Assets, TypeScript Declarations & Open-Source Governance Suite
// ---------------------------------------------------------------------------

test('v2.0 SVG #12: assets/demo-preview.svg, badge SVGs, and buildWorkflowTopologySvg output are 100% valid well-formed XML/SVG', () => {
  const svgFiles = [
    'demo-preview.svg',
    'badge-version.svg',
    'badge-deps.svg',
    'badge-node.svg',
    'badge-types.svg',
    'badge-license.svg',
  ];

  for (const name of svgFiles) {
    const abs = path.join(ROOT_DIR, 'assets', name);
    assert.equal(fs.existsSync(abs), true, `Missing asset: assets/${name}`);
    const content = fs.readFileSync(abs, 'utf8');
    assertWellFormedXmlSvg(content, `assets/${name}`);
  }

  const previewContent = fs.readFileSync(path.join(ROOT_DIR, 'assets', 'demo-preview.svg'), 'utf8');
  assert.match(previewContent, /npx n8n-xray demo/);
  assert.match(previewContent, /SEC001/);
  assert.match(previewContent, /REF001/);
  assert.match(previewContent, /LOOP001/);
  assert.match(previewContent, /FIREWALL BLOCKED/);

  // Also validate dynamic inline SVG topology generator on cyclic buggy workflow
  const buggyWf = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v2-buggy.json'));
  const lintRes = api.lintWorkflow(buggyWf, { lang: 'en' });
  const lintHtml = api.renderLintHtmlReport(lintRes, { workflow: buggyWf, lang: 'en' });
  const svgExtract = /<svg class="xray-topology-svg"[\s\S]*?<\/svg>/.exec(lintHtml);
  assert.ok(svgExtract, 'Expected inline SVG topology inside lint HTML report');
  assertWellFormedXmlSvg(svgExtract[0], 'inline-topology-svg');
});

test('v2.0 TypeScript #13: src/index.d.ts declares every function exported by src/index.js plus XrayLang options', () => {
  const dtsPath = path.join(ROOT_DIR, 'src', 'index.d.ts');
  assert.equal(fs.existsSync(dtsPath), true);
  const dts = fs.readFileSync(dtsPath, 'utf8');

  assert.match(dts, /export type XrayLang = 'zh' \| 'en'/);

  const exportedKeys = Object.keys(api);
  assert.ok(exportedKeys.length >= 20);
  for (const fnName of exportedKeys) {
    assert.equal(typeof api[fnName], 'function');
    assert.match(
      dts,
      new RegExp(`export function ${fnName}\\b`),
      `src/index.d.ts is missing declaration for exported function: ${fnName}`
    );
  }
});

test('v2.0 Docs & Governance #14: README.md, README.en.md, CHANGELOG.md, CONTRIBUTING.md, SECURITY.md, and release.yml are complete', () => {
  const requiredFiles = [
    'README.md',
    'README.en.md',
    'CHANGELOG.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    '.github/workflows/release.yml',
  ];

  for (const rel of requiredFiles) {
    const abs = path.join(ROOT_DIR, rel);
    assert.equal(fs.existsSync(abs), true, `Missing required governance/doc file: ${rel}`);
    const content = fs.readFileSync(abs, 'utf8');
    assert.ok(content.trim().length > 300, `${rel} appears unexpectedly short`);
  }

  const readmeZh = fs.readFileSync(path.join(ROOT_DIR, 'README.md'), 'utf8');
  const readmeEn = fs.readFileSync(path.join(ROOT_DIR, 'README.en.md'), 'utf8');

  assert.match(readmeZh, /\[English\]\(\.\/README\.en\.md\)/);
  assert.match(readmeZh, /\.\/assets\/demo-preview\.svg/);
  assert.match(readmeZh, /npx n8n-xray demo/);

  assert.match(readmeEn, /\[简体中文\]\(\.\/README\.md\)/);
  assert.match(readmeEn, /\.\/assets\/demo-preview\.svg/);
  assert.match(readmeEn, /npx n8n-xray demo --lang en/);

  const changelog = fs.readFileSync(path.join(ROOT_DIR, 'CHANGELOG.md'), 'utf8');
  assert.match(changelog, /\[2\.0\.0\]/);
  assert.match(changelog, /\[1\.1\.0\]/);
  assert.match(changelog, /\[1\.0\.0\]/);

  const releaseYml = fs.readFileSync(path.join(ROOT_DIR, '.github', 'workflows', 'release.yml'), 'utf8');
  assert.match(releaseYml, /tags:\s*\n\s*-\s*'v\*'/);
  assert.match(releaseYml, /npm test/);
  assert.match(releaseYml, /npm publish/);
});

test('v2.0 Bilingual API #15: programmatic diffWorkflows, lintWorkflow, and replayWorkflow honor { lang: "en" } across complex cases', () => {
  const oldWf = {
    nodes: [
      { id: '1', name: 'OldFetch', type: 'n8n-nodes-base.httpRequest', parameters: { method: 'GET', url: 'https://a.example.com' } },
      { id: '2', name: 'Script', type: 'n8n-nodes-base.code', parameters: { jsCode: 'return items;' } },
    ],
    connections: {
      OldFetch: { main: [[{ node: 'Script', type: 'main', index: 0 }]] },
    },
  };
  const newWf = {
    nodes: [
      { id: '1', name: 'NewFetch', type: 'n8n-nodes-base.httpRequest', disabled: true, parameters: { method: 'POST', url: 'https://b.example.com' } },
      { id: '2', name: 'Script', type: 'n8n-nodes-base.code', parameters: { jsCode: 'const x = 1;\nreturn items;' } },
    ],
    connections: {
      NewFetch: { main: [[{ node: 'Script', type: 'main', index: 0 }]] },
    },
  };

  const diffEn = api.diffWorkflows(oldWf, newWf, { lang: 'en' });
  const joined = diffEn.humanSummaries.join(' | ');
  assert.match(joined, /Node renamed: \[OldFetch\] -> \[NewFetch\]/);
  assert.match(joined, /Status changed to disabled/);
  assert.match(joined, /HTTP method changed from GET to POST/);
  assert.match(joined, /Code script modified/);

  const replayMissing = api.replayWorkflow(newWf, { fromNode: 'NonExistentNode' }, { lang: 'en' });
  assert.equal(replayMissing.passed, false);
  assert.match(replayMissing.error.message, /Replay entry node "NonExistentNode" does not exist/);
});
