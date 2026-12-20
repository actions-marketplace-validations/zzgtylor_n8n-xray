'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const {
  loadConfig,
  parseNodeIgnoreDirectives,
  matchesIgnorePatterns,
  isAllowlistedValue,
  lintWorkflow,
  sanitizeWorkflow,
  scanDirectory,
  formatSarifReport,
  diffWorkflows,
  buildUnifiedLineDiff,
  formatDiffReport,
  renderHtmlReport,
  replayWorkflow,
  extractMockFromExecution,
  pullWorkflowsFromN8n,
  fetchExecutionFromN8n,
} = require('../src/index');

const { buildWorkflowGraph } = require('../src/utils/graph');

const REPO_ROOT = path.resolve(__dirname, '..');
const BIN_PATH = path.join(REPO_ROOT, 'bin', 'n8n-xray.js');

function makeTempDir(prefix = 'n8n-xray-v21-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function hasWorkingGit() {
  const probe = spawnSync('git', ['--version'], { encoding: 'utf8' });
  return probe.status === 0;
}

// ---------------------------------------------------------------------------
// 1. Config & Inline Node Ignore
// ---------------------------------------------------------------------------

test('loadConfig discovers .n8n-xrayrc.json and supports explicit --config override', () => {
  const dir = makeTempDir();
  try {
    const subDir = path.join(dir, 'nested', 'workflows');
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.n8n-xrayrc.json'),
      JSON.stringify({
        lang: 'en',
        strict: true,
        rules: { REL001: 'off', REF002: 'error' },
        ignore: ['archive/**', '*.draft.json'],
        customSecrets: [{ name: 'Acme Internal Token', pattern: 'ACME_TOK_[A-Za-z0-9]{12,}' }],
        allowlist: ['ACME_TOK_ALLOWEDDEMO00'],
      })
    );

    const discovered = loadConfig(subDir);
    assert.equal(discovered.lang, 'en');
    assert.equal(discovered.strict, true);
    assert.equal(discovered.rules.REL001, 'off');
    assert.equal(discovered.rules.REF002, 'error');
    assert.equal(discovered.customSecrets.length, 1);
    assert.equal(isAllowlistedValue('ACME_TOK_ALLOWEDDEMO00', discovered.allowlist), true);

    const explicitPath = path.join(dir, 'custom.rc.json');
    fs.writeFileSync(explicitPath, JSON.stringify({ lang: 'zh', strict: false, rules: { REL002: 'off' } }));
    const explicit = loadConfig(subDir, explicitPath);
    assert.equal(explicit.lang, 'zh');
    assert.equal(explicit.strict, false);
    assert.equal(explicit.rules.REL002, 'off');
  } finally {
    cleanupDir(dir);
  }
});

test('config rules override severities and ignore globs filter scanDirectory', () => {
  const dir = makeTempDir();
  try {
    fs.mkdirSync(path.join(dir, 'archive'), { recursive: true });
    const wfRel = {
      name: 'Schedule No Error Handler',
      nodes: [
        { id: '1', name: 'Cron', type: 'n8n-nodes-base.scheduleTrigger', parameters: {} },
        { id: '2', name: 'Orphan', type: 'n8n-nodes-base.set', parameters: {} },
      ],
      connections: {},
    };
    fs.writeFileSync(path.join(dir, 'active.json'), JSON.stringify(wfRel));
    fs.writeFileSync(path.join(dir, 'ignored.draft.json'), JSON.stringify(wfRel));
    fs.writeFileSync(path.join(dir, 'archive', 'old.json'), JSON.stringify(wfRel));

    const config = {
      rules: { REL001: 'off', REL002: 'error' },
      ignore: ['archive/**', '*.draft.json'],
      customSecrets: [],
      allowlist: [],
    };

    assert.equal(matchesIgnorePatterns('archive/old.json', config.ignore), true);
    assert.equal(matchesIgnorePatterns('ignored.draft.json', config.ignore), true);
    assert.equal(matchesIgnorePatterns('active.json', config.ignore), false);

    const scan = scanDirectory(dir, { config, lang: 'en' });
    assert.equal(scan.totalWorkflows, 1);
    assert.ok(scan.ignoredFiles.length >= 1);
    const result = scan.results[0];
    assert.ok(!result.findings.some((f) => f.ruleId === 'REL001'), 'REL001 should be disabled by config');
    const rel002 = result.findings.find((f) => f.ruleId === 'REL002');
    assert.ok(rel002, 'REL002 should be present');
    assert.equal(rel002.severity, 'error');
  } finally {
    cleanupDir(dir);
  }
});

test('customSecrets detected as SEC001, redacted to <YOUR_CUSTOM_SECRET>, and allowlist exempted', () => {
  const wf = {
    name: 'Custom Secret Flow',
    nodes: [
      {
        id: '1',
        name: 'HTTP',
        type: 'n8n-nodes-base.httpRequest',
        parameters: {
          url: ['https:', '', 'api.example.org'].join('/'),
          headers: {
            'x-real-token': 'INTERNAL_KEY_1234567890ABCDEF',
            'x-safe-token': 'INTERNAL_KEY_ALLOWLISTED12345',
          },
        },
      },
    ],
    connections: {},
  };
  const config = {
    rules: {},
    ignore: [],
    customSecrets: [{ name: 'Internal Key', pattern: 'INTERNAL_KEY_[A-Z0-9]{12,}' }],
    allowlist: ['INTERNAL_KEY_ALLOWLISTED12345'],
  };

  const lint = lintWorkflow(wf, { config, lang: 'en' });
  const secFindings = lint.findings.filter((f) => f.ruleId === 'SEC001');
  assert.equal(secFindings.length, 1);
  assert.match(JSON.stringify(secFindings[0]), /Internal Key|x-real-token/);

  const sanitized = sanitizeWorkflow(wf, { config });
  const headers = sanitized.sanitizedWorkflow.nodes[0].parameters.headers;
  assert.equal(headers['x-real-token'], '<YOUR_CUSTOM_SECRET>');
  assert.equal(headers['x-safe-token'], 'INTERNAL_KEY_ALLOWLISTED12345');
});

test('node.notes @n8n-xray-ignore supports ignore-all and targeted rule suppression', () => {
  const parsedAll = parseNodeIgnoreDirectives('Legacy note\n@n8n-xray-ignore');
  assert.equal(parsedAll.ignoreAll, true);

  const parsedTarget = parseNodeIgnoreDirectives('@n8n-xray-ignore REL002, REF001');
  assert.equal(parsedTarget.ignoreAll, false);
  assert.equal(parsedTarget.ignoredRules.has('REL002'), true);
  assert.equal(parsedTarget.ignoredRules.has('REF001'), true);

  const wf = {
    name: 'Ignore Directives',
    nodes: [
      {
        id: '1',
        name: 'Cron',
        type: 'n8n-nodes-base.scheduleTrigger',
        notes: '@n8n-xray-ignore REL001',
        parameters: {},
      },
      {
        id: '2',
        name: 'IgnoredOrphan',
        type: 'n8n-nodes-base.set',
        notes: '@n8n-xray-ignore REL002',
        parameters: { value: '={{ $node["Missing"].json.x }}' },
      },
      {
        id: '3',
        name: 'IgnoreAllNode',
        type: 'n8n-nodes-base.set',
        notes: '@n8n-xray-ignore',
        parameters: { value: '={{ $node["AlsoMissing"].json.y }}' },
      },
    ],
    connections: {
      Cron: { main: [[{ node: 'IgnoreAllNode', type: 'main', index: 0 }]] },
    },
  };

  const res = lintWorkflow(wf, { lang: 'en' });
  assert.ok(!res.findings.some((f) => f.ruleId === 'REL001' && f.nodeName === 'Cron'));
  assert.ok(!res.findings.some((f) => f.ruleId === 'REL002' && f.nodeName === 'IgnoredOrphan'));
  assert.ok(res.findings.some((f) => f.ruleId === 'REF001' && f.nodeName === 'IgnoredOrphan'), 'Non-ignored rule must still fire');
  assert.ok(!res.findings.some((f) => f.nodeName === 'IgnoreAllNode'), 'IgnoreAllNode should have all findings suppressed');
});

// ---------------------------------------------------------------------------
// 2. n8n Public REST API (injectable fetchImpl for sandbox-safe offline tests)
// ---------------------------------------------------------------------------

test('pullWorkflowsFromN8n paginates via nextCursor, filters activeOnly, sends X-N8N-API-KEY', async () => {
  const seenHeaders = [];
  const seenUrls = [];
  const mockHost = ['https:', '', 'n8n.example.org'].join('/');

  const fetchImpl = async (url, init) => {
    seenHeaders.push(init.headers['X-N8N-API-KEY']);
    seenUrls.push(url);
    const u = new URL(url);
    assert.equal(u.pathname, '/api/v1/workflows');
    assert.equal(u.searchParams.get('active'), 'true');
    const cursor = u.searchParams.get('cursor');
    const payload = !cursor
      ? {
          data: [{ id: '1', name: 'Alpha / Flow', active: true, nodes: [], connections: {} }],
          nextCursor: 'page-2',
        }
      : {
          data: [{ id: '2', name: 'Beta Flow', active: true, nodes: [], connections: {} }],
          nextCursor: null,
        };
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => payload,
    };
  };

  const outDir = makeTempDir();
  try {
    const result = await pullWorkflowsFromN8n({
      baseUrl: mockHost,
      apiKey: 'secret-test-key-xyz',
      outDir,
      activeOnly: true,
      fetchImpl,
      lang: 'en',
    });
    assert.equal(result.pagesFetched, 2);
    assert.equal(result.count, 2);
    assert.deepEqual(seenHeaders, ['secret-test-key-xyz', 'secret-test-key-xyz']);
    assert.equal(seenUrls.length, 2);
    assert.ok(fs.existsSync(path.join(outDir, 'Alpha _ Flow.json')));
    assert.ok(fs.existsSync(path.join(outDir, 'Beta Flow.json')));
  } finally {
    cleanupDir(outDir);
  }
});

test('fetchExecutionFromN8n + extractMockFromExecution completes offline API mock extraction loop', async () => {
  const execPayload = {
    id: '99',
    data: {
      resultData: {
        error: { node: { name: 'Step B' }, message: 'boom' },
        runData: {
          'Step A': [{ data: { main: [[{ json: { user: 'alice', score: 42 } }]] } }],
          'Step B': [{ source: [{ previousNode: 'Step A', previousNodeOutput: 0 }], error: { message: 'boom' } }],
        },
      },
    },
  };

  let calledUrl = '';
  let calledHeaders = {};
  const mockHost = ['https:', '', 'n8n.example.org', ''].join('/');
  const fetched = await fetchExecutionFromN8n({
    baseUrl: mockHost,
    apiKey: 'api-key-no-leak',
    executionId: '99',
    fetchImpl: async (url, init) => {
      calledUrl = url;
      calledHeaders = init.headers;
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => execPayload,
      };
    },
  });

  assert.equal(calledUrl, `${mockHost}api/v1/executions/99?includeData=true`);
  assert.equal(calledHeaders['X-N8N-API-KEY'], 'api-key-no-leak');

  const mock = extractMockFromExecution(fetched, { nodeName: 'Step B' });
  assert.equal(mock.fromNode, 'Step B');
  assert.deepEqual(mock.inputItems, [{ user: 'alice', score: 42 }]);
});

test('CLI pull & extract-mock --execution-id validate missing credentials without leaking secrets', () => {
  const env = { ...process.env, N8N_API_URL: '', N8N_BASE_URL: '', N8N_API_KEY: '' };
  const pullRes = spawnSync(process.execPath, [BIN_PATH, 'pull', '--lang', 'en'], {
    env,
    encoding: 'utf8',
  });
  assert.equal(pullRes.status, 1);
  assert.match(pullRes.stderr, /Missing n8n base URL/i);

  const mockRes = spawnSync(process.execPath, [BIN_PATH, 'extract-mock', '--execution-id', '42', '--lang', 'en'], {
    env,
    encoding: 'utf8',
  });
  assert.equal(mockRes.status, 1);
  assert.match(mockRes.stderr, /Missing n8n base URL/i);
});

// ---------------------------------------------------------------------------
// 3. Diff --git & Unified Line Diff (Markdown & HTML XSS-escaped)
// ---------------------------------------------------------------------------

test('buildUnifiedLineDiff produces compact unified diff with context', () => {
  const oldText = 'line1\nline2\nconst threshold = 0.7;\nline4\nline5';
  const newText = 'line1\nline2\nconst threshold = 0.85;\nline4\nline5';
  const patch = buildUnifiedLineDiff(oldText, newText, { contextLines: 1 });
  assert.match(patch, /^@@/m);
  assert.match(patch, /-const threshold = 0\.7;/);
  assert.match(patch, /\+const threshold = 0\.85;/);
});

test('diffWorkflows mounts codeDiffs for Code & multi-line Prompt and escapes HTML', () => {
  const oldWf = {
    name: 'Diff Code',
    nodes: [
      {
        id: 'c1',
        name: 'Script',
        type: 'n8n-nodes-base.code',
        parameters: { jsCode: 'const a = 1;\nreturn [{ json: { a } }];' },
      },
      {
        id: 'p1',
        name: 'LLM',
        type: '@n8n/n8n-nodes-langchain.chainLlm',
        parameters: { text: 'Line 1\nOld <script>alert(1)</script>\nLine 3' },
      },
    ],
    connections: {},
  };
  const newWf = {
    name: 'Diff Code',
    nodes: [
      {
        id: 'c1',
        name: 'Script',
        type: 'n8n-nodes-base.code',
        parameters: { jsCode: 'const a = 2;\nreturn [{ json: { a } }];' },
      },
      {
        id: 'p1',
        name: 'LLM',
        type: '@n8n/n8n-nodes-langchain.chainLlm',
        parameters: { text: 'Line 1\nNew <b>safe</b>\nLine 3' },
      },
    ],
    connections: {},
  };

  const diff = diffWorkflows(oldWf, newWf, { lang: 'en' });
  const scriptMod = diff.modifiedNodes.find((n) => n.name === 'Script');
  const llmMod = diff.modifiedNodes.find((n) => n.name === 'LLM');
  assert.ok(scriptMod.codeDiffs.length >= 1);
  assert.ok(llmMod.codeDiffs.length >= 1);

  const md = formatDiffReport(diff, { format: 'markdown', lang: 'en' });
  assert.match(md, /```diff/);
  assert.match(md, /\+const a = 2;/);

  const html = renderHtmlReport('diff', diff, { oldWf, newWf, lang: 'en' });
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'HTML diff must escape XSS tags');
  assert.ok(!html.includes('<script>alert(1)</script>'), 'Raw script tag must not appear in HTML');
  assert.match(html, /class="diff-add"|class="diff-del"/);
});

test('CLI diff --git compares against Git ref including filenames with spaces', (t) => {
  if (!hasWorkingGit()) {
    t.skip('git executable unavailable in this environment (verified in CI)');
    return;
  }
  const repoDir = makeTempDir('n8n-xray-git-');
  try {
    execFileSync('git', ['init'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir });

    const wfName = 'my flow v1.json';
    const wfPath = path.join(repoDir, wfName);
    fs.writeFileSync(
      wfPath,
      JSON.stringify({
        name: 'Git Flow',
        nodes: [{ id: '1', name: 'Code', type: 'n8n-nodes-base.code', parameters: { jsCode: 'return 1;' } }],
        connections: {},
      })
    );
    execFileSync('git', ['add', wfName], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    fs.writeFileSync(
      wfPath,
      JSON.stringify({
        name: 'Git Flow',
        nodes: [{ id: '1', name: 'Code', type: 'n8n-nodes-base.code', parameters: { jsCode: 'return 2;' } }],
        connections: {},
      })
    );

    const res = spawnSync(process.execPath, [BIN_PATH, 'diff', '--git', 'HEAD', wfName, '--format', 'json'], {
      cwd: repoDir,
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, res.stderr);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.modifiedNodes.length, 1);
    assert.equal(parsed.modifiedNodes[0].codeDiffs.length, 1);
  } finally {
    cleanupDir(repoDir);
  }
});

// ---------------------------------------------------------------------------
// 4. Replay Engine Expansion (5 new nodes + Respond to Webhook)
// ---------------------------------------------------------------------------

test('replayWorkflow executes Split Out, Sort, Remove Duplicates, Aggregate, Summarize', () => {
  const wf = {
    name: 'Data Transform Replay',
    nodes: [
      { id: '1', name: 'Start', type: 'n8n-nodes-base.manualTrigger', parameters: {} },
      {
        id: '2',
        name: 'Split Out',
        type: 'n8n-nodes-base.splitOut',
        parameters: { fieldToSplitOut: 'tags' },
      },
      {
        id: '3',
        name: 'Dedupe',
        type: 'n8n-nodes-base.removeDuplicates',
        parameters: { compare: 'selectedFields', fieldsToCompare: 'tag' },
      },
      {
        id: '4',
        name: 'Sort',
        type: 'n8n-nodes-base.sort',
        parameters: { sortFieldsUi: { sortField: [{ fieldName: 'score', order: 'descending' }] } },
      },
      {
        id: '5',
        name: 'Aggregate',
        type: 'n8n-nodes-base.aggregate',
        parameters: {
          aggregate: 'aggregateIndividualFields',
          fieldsToAggregate: { fieldToAggregate: [{ fieldToAggregate: 'tag', renameField: true, outputFieldName: 'tags' }] },
        },
      },
      {
        id: '6',
        name: 'Summarize',
        type: 'n8n-nodes-base.summarize',
        parameters: {
          fieldsToSummarize: { values: [{ field: 'score', aggregation: 'sum' }] },
        },
      },
    ],
    connections: {
      Start: { main: [[{ node: 'Split Out', type: 'main', index: 0 }]] },
      'Split Out': { main: [[{ node: 'Dedupe', type: 'main', index: 0 }]] },
      Dedupe: { main: [[{ node: 'Sort', type: 'main', index: 0 }]] },
      Sort: {
        main: [
          [
            { node: 'Aggregate', type: 'main', index: 0 },
            { node: 'Summarize', type: 'main', index: 0 },
          ],
        ],
      },
    },
  };

  const replay = replayWorkflow(wf, {
    fromNode: 'Split Out',
    inputItems: [
      {
        tags: [
          { tag: 'ai', score: 10 },
          { tag: 'n8n', score: 30 },
          { tag: 'ai', score: 20 },
        ],
      },
    ],
  });

  assert.equal(replay.executionSuccess, true, replay.error?.message || 'replay failed');
  const splitOut = replay.outputs['Split Out'];
  assert.equal(splitOut.length, 3);
  const dedupe = replay.outputs.Dedupe;
  assert.equal(dedupe.length, 2);
  const sorted = replay.outputs.Sort;
  assert.equal(sorted[0].score, 30);
  assert.equal(sorted[1].score, 10);
  const agg = replay.outputs.Aggregate;
  assert.deepEqual(agg[0].tags, ['n8n', 'ai']);
  const sum = replay.outputs.Summarize;
  assert.equal(sum[0].sum_score, 40);
});

test('replayWorkflow intercepts Respond to Webhook node with default responseCode 200', () => {
  const wf = {
    name: 'Webhook Response',
    nodes: [
      { id: '1', name: 'Webhook', type: 'n8n-nodes-base.webhook', parameters: {} },
      {
        id: '2',
        name: 'Respond to Webhook',
        type: 'n8n-nodes-base.respondToWebhook',
        parameters: { respondWith: 'json', responseBody: '={"ok": true}' },
      },
    ],
    connections: {
      Webhook: { main: [[{ node: 'Respond to Webhook', type: 'main', index: 0 }]] },
    },
  };

  const replay = replayWorkflow(wf, {
    fromNode: 'Respond to Webhook',
    inputItems: [{ hello: 'world' }],
  });
  assert.equal(replay.executionSuccess, true, replay.error?.message || 'replay failed');
  assert.equal(replay.interceptedSideEffects.length, 1);
  assert.equal(replay.interceptedSideEffects[0].nodeName, 'Respond to Webhook');
  assert.equal(replay.interceptedSideEffects[0].renderedPayloads[0].responseCode, 200);
});

// ---------------------------------------------------------------------------
// 5. SARIF 2.1.0, Cycle Budget Protection & GitHub Actions Node 24
// ---------------------------------------------------------------------------

test('formatSarifReport outputs valid OASIS SARIF 2.1.0 for single file and directory scans', () => {
  const wf = {
    name: 'SARIF Test',
    nodes: [
      {
        id: '1',
        name: 'HTTP',
        type: 'n8n-nodes-base.httpRequest',
        parameters: { headers: { Authorization: 'Bearer sk-1234567890abcdefghijklmnop' } },
      },
    ],
    connections: {},
  };
  const lint = lintWorkflow(wf, { lang: 'en' });
  const sarif = JSON.parse(formatSarifReport(lint, { targetPath: 'wf.json', version: '2.1.0' }));
  assert.equal(sarif.version, '2.1.0');
  assert.match(sarif.$schema, /sarif.*2\.1\.0\.json/);
  assert.equal(sarif.runs[0].tool.driver.name, 'n8n-xray');
  assert.equal(sarif.runs[0].tool.driver.version, '2.1.0');
  assert.ok(sarif.runs[0].results.some((r) => r.ruleId === 'SEC001' && r.level === 'error'));

  const dir = makeTempDir();
  try {
    fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify(wf));
    const dirRes = scanDirectory(dir, { lang: 'en' });
    const dirSarif = JSON.parse(formatSarifReport(dirRes, { targetPath: dir, version: '2.1.0' }));
    assert.equal(dirSarif.version, '2.1.0');
    assert.ok(dirSarif.runs[0].results.length >= 1);
  } finally {
    cleanupDir(dir);
  }
});

test('CLI check --format sarif returns valid SARIF JSON', () => {
  const res = spawnSync(
    process.execPath,
    [BIN_PATH, 'check', path.join(REPO_ROOT, 'examples', 'workflow-v2-buggy.json'), '--format', 'sarif'],
    { encoding: 'utf8' }
  );
  assert.equal(res.status, 1);
  const sarif = JSON.parse(res.stdout);
  assert.equal(sarif.version, '2.1.0');
  assert.ok(sarif.runs[0].results.length > 0);
});

test('findCycles and lintWorkflow finish 250-node dense cyclic workflow in < 500ms', () => {
  const N = 250;
  const nodes = [];
  const connections = {};
  for (let i = 0; i < N; i += 1) {
    nodes.push({ id: String(i), name: `N${i}`, type: 'n8n-nodes-base.set', parameters: {} });
    const targets = [
      { node: `N${(i + 1) % N}`, type: 'main', index: 0 },
      { node: `N${(i + 2) % N}`, type: 'main', index: 0 },
      { node: `N${(i + 5) % N}`, type: 'main', index: 0 },
    ];
    connections[`N${i}`] = { main: [targets] };
  }
  const wf = { name: 'Dense 250 Cyclic', nodes, connections };

  const graph = buildWorkflowGraph(wf);
  const t0 = Date.now();
  const cycles = graph.findCycles({ maxCycles: 50, maxSteps: 20000 });
  const lint = lintWorkflow(wf, { lang: 'en' });
  const elapsed = Date.now() - t0;

  assert.ok(cycles.length > 0);
  assert.ok(cycles.length <= 50);
  assert.ok(lint.findings.some((f) => f.ruleId === 'LOOP001'));
  assert.ok(elapsed < 500, `Expected < 500ms on 250-node dense graph, took ${elapsed}ms`);
});

test('CI, release, action.yml, example workflow, and init template use Node 24 action majors', () => {
  const files = [
    '.github/workflows/ci.yml',
    '.github/workflows/release.yml',
    'action.yml',
    'examples/github-workflow-n8n-xray.yml',
    'src/init.js',
  ];
  for (const rel of files) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.ok(!content.includes('actions/checkout@v4'), `${rel} still uses actions/checkout@v4`);
    assert.ok(!content.includes('actions/setup-node@v4'), `${rel} still uses actions/setup-node@v4`);
    assert.ok(!content.includes('actions/github-script@v7'), `${rel} still uses actions/github-script@v7`);
  }

  const ci = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
  assert.match(ci, /ubuntu-latest/);
  assert.match(ci, /macos-latest/);
  assert.match(ci, /windows-latest/);
  assert.match(ci, /20\.x/);
  assert.match(ci, /22\.x/);
});
