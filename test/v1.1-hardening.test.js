'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { runCli } = require('../src/cli');
const { diffWorkflows } = require('../src/diff');
const { lintWorkflow, sanitizeWorkflow } = require('../src/lint');
const { replayWorkflow, replayWorkflowAsync, extractMockFromExecution } = require('../src/replay');

const ROOT_DIR = path.join(__dirname, '..');
const BIN_PATH = path.join(ROOT_DIR, 'bin', 'n8n-xray.js');
const EXAMPLES_DIR = path.join(ROOT_DIR, 'examples');

function makeLocalTempDir(prefix) {
  const base = path.join(__dirname, `.tmp-${prefix}-${process.pid}-${Date.now()}`);
  fs.mkdirSync(base, { recursive: true });
  return base;
}

// ---------------------------------------------------------------------------
// 1 & 2. GitHub Action & CLI (--out vs --github-annotations, spaces & git mv)
// ---------------------------------------------------------------------------

test('v1.1 CLI/Action #1: --out + --github-annotations keeps output file 100% pure while emitting ::error only to stdout', () => {
  const tmpDir = makeLocalTempDir('annotations');
  const prReportFile = path.join(tmpDir, 'pr-comment.md');
  const checkReportFile = path.join(tmpDir, 'check-report.md');

  try {
    const prStdout = [];
    const code1 = runCli(
      [
        'pr-report',
        path.join(EXAMPLES_DIR, 'workflow-v1.json'),
        path.join(EXAMPLES_DIR, 'workflow-v2-buggy.json'),
        '--out',
        prReportFile,
        '--github-annotations',
      ],
      { stdout: (m) => prStdout.push(m), stderr: () => {} }
    );

    assert.equal(code1, 1);
    const savedPrMd = fs.readFileSync(prReportFile, 'utf8');
    assert.match(savedPrMd, /n8n-xray/);
    assert.equal(savedPrMd.includes('::error '), false, '--out Markdown must NOT contain ::error annotations');
    assert.equal(savedPrMd.includes('::warning '), false, '--out Markdown must NOT contain ::warning annotations');
    assert.match(prStdout.join('\n'), /::error file=.*SEC001/);

    const checkStdout = [];
    const code2 = runCli(
      [
        'check',
        path.join(EXAMPLES_DIR, 'workflow-v2-buggy.json'),
        '--format',
        'markdown',
        '--out',
        checkReportFile,
        '--github-annotations',
      ],
      { stdout: (m) => checkStdout.push(m), stderr: () => {} }
    );

    assert.equal(code2, 1);
    const savedCheckMd = fs.readFileSync(checkReportFile, 'utf8');
    assert.equal(savedCheckMd.includes('::error '), false);
    assert.match(checkStdout.join('\n'), /::error file=/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v1.1 Action #2: handles workflow filenames with spaces/parentheses and git mv rename semantic diff', (t) => {
  if (process.platform === 'win32') {
    t.skip('action.yml bash runner script is verified on Linux/macOS CI runners');
    return;
  }
  const tmpRepo = makeLocalTempDir('git-action');
  const wfDir = path.join(tmpRepo, 'workflows');
  const mockBinDir = path.join(tmpRepo, '.mock-bin');
  fs.mkdirSync(wfDir, { recursive: true });
  fs.mkdirSync(mockBinDir, { recursive: true });

  try {
    const v1Raw = fs.readFileSync(path.join(EXAMPLES_DIR, 'workflow-v1.json'), 'utf8');
    const v2Raw = fs.readFileSync(path.join(EXAMPLES_DIR, 'workflow-v2-clean.json'), 'utf8');

    const oldRelPath = 'workflows/My AI News Flow (v1).json';
    const newRelPath = 'workflows/My Renamed AI Flow (v2) 中文.json';
    const baseSnapshotFile = path.join(tmpRepo, '.base-snapshot.json');

    fs.writeFileSync(baseSnapshotFile, v1Raw);
    fs.writeFileSync(path.join(tmpRepo, newRelPath), v2Raw);

    // Portable local git shim so tests run 100% deterministically even without Xcode CLT installed
    const mockGitPath = path.join(mockBinDir, 'git');
    fs.writeFileSync(
      mockGitPath,
      [
        '#!/usr/bin/env bash',
        'if [ "$1" = "cat-file" ]; then',
        '  exit 0',
        'elif [ "$1" = "diff" ]; then',
        `  printf 'R088\\t%s\\t%s\\n' "${oldRelPath}" "${newRelPath}"`,
        '  exit 0',
        'elif [ "$1" = "show" ]; then',
        `  if [ "$2" = "base123:${oldRelPath}" ]; then`,
        `    cat "${baseSnapshotFile}"`,
        '    exit 0',
        '  fi',
        '  exit 1',
        'fi',
        'exit 0',
      ].join('\n'),
      { mode: 0o755 }
    );

    // Extract and run the exact bash script from action.yml!
    const actionYml = fs.readFileSync(path.join(ROOT_DIR, 'action.yml'), 'utf8');
    const runBlockMatch = /run:\s*\|\n([\s\S]+)$/.exec(actionYml);
    assert.ok(runBlockMatch, 'Could not extract run script from action.yml');
    const bashScript = runBlockMatch[1]
      .split('\n')
      .map((l) => l.replace(/^ {8}/, ''))
      .join('\n');

    const nodeBinDir = path.dirname(process.execPath);
    const reportFile = path.join(tmpRepo, 'pr-report.md');
    const ghOutputFile = path.join(tmpRepo, 'gh-output.txt');
    fs.writeFileSync(ghOutputFile, '');

    // 1. Test BASE_REF mode with R088 rename + spaces/parentheses/Chinese characters
    execFileSync('bash', ['-c', bashScript], {
      cwd: tmpRepo,
      env: {
        ...process.env,
        PATH: `${mockBinDir}:${nodeBinDir}:${process.env.PATH || '/usr/bin:/bin'}`,
        INPUT_DIR: 'workflows',
        BASE_REF: 'base123',
        STRICT_MODE: 'false',
        REPORT_FILE: reportFile,
        ACTION_DIR: ROOT_DIR,
        GITHUB_OUTPUT: ghOutputFile,
      },
      encoding: 'utf8',
    });

    const reportMd = fs.readFileSync(reportFile, 'utf8');
    const ghOut = fs.readFileSync(ghOutputFile, 'utf8');
    assert.match(ghOut, /passed=true/);
    // Must have performed semantic diff across rename (not degraded to --new-only!)
    assert.match(reportMd, /判断阈值从 0\.7 改为 0\.85/);
    assert.equal(reportMd.includes('::error'), false);

    // 2. Test empty BASE_REF fallback (`find -print0`) on spaced/Chinese filename
    const reportFileFallback = path.join(tmpRepo, 'pr-report-fallback.md');
    const ghOutputFallback = path.join(tmpRepo, 'gh-output-fallback.txt');
    fs.writeFileSync(ghOutputFallback, '');

    execFileSync('bash', ['-c', bashScript], {
      cwd: tmpRepo,
      env: {
        ...process.env,
        PATH: `${mockBinDir}:${nodeBinDir}:${process.env.PATH || '/usr/bin:/bin'}`,
        INPUT_DIR: 'workflows',
        BASE_REF: '',
        STRICT_MODE: 'false',
        REPORT_FILE: reportFileFallback,
        ACTION_DIR: ROOT_DIR,
        GITHUB_OUTPUT: ghOutputFallback,
      },
      encoding: 'utf8',
    });

    const fallbackMd = fs.readFileSync(reportFileFallback, 'utf8');
    assert.match(fallbackMd, /新增工作流/);
    assert.equal(fallbackMd.includes('::error'), false);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3, 4 & 5. Diff Engine Hardening
// ---------------------------------------------------------------------------

test('v1.1 Diff #3: modifying Prompt + Model + Temperature + extra option on same AI node reports ALL changes without swallowing', () => {
  const oldWf = {
    nodes: [
      {
        id: 'ai-1',
        name: 'AI 生成',
        type: '@n8n/n8n-nodes-langchain.openAi',
        parameters: {
          modelId: { __rl: true, value: 'gpt-4o', mode: 'list' },
          prompt: '请生成摘要，严格限制50字以内。',
          options: {
            temperature: 0.2,
            maxTokens: 500,
            frequencyPenalty: 0,
          },
        },
      },
    ],
    connections: {},
  };

  const newWf = {
    nodes: [
      {
        id: 'ai-1',
        name: 'AI 生成',
        type: '@n8n/n8n-nodes-langchain.openAi',
        parameters: {
          modelId: { __rl: true, value: 'gpt-3.5-turbo', mode: 'list' },
          prompt: '请生成摘要。',
          options: {
            temperature: 0.8,
            maxTokens: 1200,
            frequencyPenalty: 0.5,
          },
        },
      },
    ],
    connections: {},
  };

  const res = diffWorkflows(oldWf, newWf);
  const joined = res.humanSummaries.join('\n');
  assert.match(joined, /Prompt 发生修改/);
  assert.match(joined, /模型从 gpt-4o 变更为 gpt-3\.5-turbo/);
  assert.match(joined, /温度参数 \(temperature\) 从 0\.2 改为 0\.8/);
  assert.match(joined, /最大 Token 数 \(maxTokens\) 从 500 改为 1200/);
  assert.match(joined, /frequencyPenalty/);
  assert.equal(res.humanSummaries.length, 5);
});

test('v1.1 Diff #4: inserting 1 item at start of Set assignments or HTTP headers causes 1 diff, zero index-shift avalanche', () => {
  const baseAssignments = Array.from({ length: 10 }, (_, i) => ({
    name: `field_${i + 1}`,
    value: `val_${i + 1}`,
    type: 'string',
  }));
  const baseHeaders = Array.from({ length: 8 }, (_, i) => ({
    name: `X-Header-${i + 1}`,
    value: `hval-${i + 1}`,
  }));

  const oldWf = {
    nodes: [
      {
        id: 's1',
        name: 'EditFields',
        type: 'n8n-nodes-base.set',
        parameters: { assignments: { assignments: baseAssignments } },
      },
      {
        id: 'h1',
        name: 'HttpReq',
        type: 'n8n-nodes-base.httpRequest',
        parameters: { headerParameters: { parameters: baseHeaders } },
      },
    ],
    connections: {},
  };

  const newWf = {
    nodes: [
      {
        id: 's1',
        name: 'EditFields',
        type: 'n8n-nodes-base.set',
        parameters: {
          assignments: {
            assignments: [{ name: 'inserted_top', value: 'new_val', type: 'string' }, ...baseAssignments],
          },
        },
      },
      {
        id: 'h1',
        name: 'HttpReq',
        type: 'n8n-nodes-base.httpRequest',
        parameters: {
          headerParameters: {
            parameters: [{ name: 'X-Trace-Id', value: 'trace-001' }, ...baseHeaders],
          },
        },
      },
    ],
    connections: {},
  };

  const res = diffWorkflows(oldWf, newWf);
  assert.equal(res.logicChangeCount, 2, `Expected exactly 2 additions, got: ${res.humanSummaries.join(' | ')}`);
  assert.match(res.humanSummaries[0], /新增配置项.*assignments\[inserted_top\]/);
  assert.match(res.humanSummaries[1], /新增配置项.*parameters\[X-Trace-Id\]/);
});

test('v1.1 Diff #5: tracks LangChain AI Agent sub-node connections (ai_languageModel, ai_tool) in summaries and Mermaid', () => {
  const oldWf = {
    nodes: [
      { id: '1', name: 'AI Agent', type: '@n8n/n8n-nodes-langchain.agent', parameters: { text: 'hello' } },
      {
        id: '2',
        name: 'OpenAI Chat Model',
        type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
        parameters: { model: 'gpt-4o-mini' },
      },
    ],
    connections: {
      'OpenAI Chat Model': {
        ai_languageModel: [[{ node: 'AI Agent', type: 'ai_languageModel', index: 0 }]],
      },
    },
  };

  const newWf = {
    nodes: [
      { id: '1', name: 'AI Agent', type: '@n8n/n8n-nodes-langchain.agent', parameters: { text: 'hello' } },
      {
        id: '2',
        name: 'OpenAI Chat Model',
        type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
        parameters: { model: 'gpt-4o' },
      },
      { id: '3', name: 'Calculator Tool', type: '@n8n/n8n-nodes-langchain.toolCalculator', parameters: {} },
    ],
    connections: {
      'OpenAI Chat Model': {
        ai_languageModel: [[{ node: 'AI Agent', type: 'ai_languageModel', index: 0 }]],
      },
      'Calculator Tool': {
        ai_tool: [[{ node: 'AI Agent', type: 'ai_tool', index: 0 }]],
      },
    },
  };

  const res = diffWorkflows(oldWf, newWf);
  const summaries = res.humanSummaries.join('\n');
  assert.match(summaries, /\[OpenAI Chat Model\] 节点的模型从 gpt-4o-mini 变更为 gpt-4o（挂载于宿主节点: \[AI Agent\]）/);
  assert.match(summaries, /挂载 AI 子节点：\[Calculator Tool\] --\(ai_tool\)--> \[AI Agent\]/);
  assert.match(res.mermaid, /-\.->\|"ai_languageModel"\|/);
  assert.match(res.mermaid, /-\.->\|"\+ ai_tool"\|/);
});

// ---------------------------------------------------------------------------
// 6, 7 & 8. Lint & Sanitize Hardening
// ---------------------------------------------------------------------------

test('v1.1 Lint #6a: strips JS //, /* */ and Python # comments before extracting node references while preserving strings/regexes', () => {
  const wf = {
    settings: { errorWorkflow: 'err-wf' },
    nodes: [
      { id: '1', name: 'Upstream', type: 'n8n-nodes-base.manualTrigger', parameters: {} },
      {
        id: '2',
        name: 'JsProcessor',
        type: 'n8n-nodes-base.code',
        parameters: {
          jsCode: [
            '// const legacy = $node["DeletedOldNode"].json.title;',
            '/* Multi-line comment:',
            '   const old2 = $(\'AnotherRemovedNode\').first().json;',
            '*/',
            'const urlPattern = /https?:\\/\\/example\\.com\\/*test\\/*/i;',
            'const str = "keep /* not a comment */ and // not a comment";',
            'const valid = $node["Upstream"].json;',
            'return [{ json: { valid, ok: urlPattern.test(str) } }];',
          ].join('\n'),
        },
      },
      {
        id: '3',
        name: 'PyProcessor',
        type: 'n8n-nodes-base.code',
        parameters: {
          pythonCode: '# old_val = $node["DeletedPythonRef"].json\nreturn items',
        },
      },
    ],
    connections: {
      Upstream: { main: [[{ node: 'JsProcessor', type: 'main', index: 0 }]] },
      JsProcessor: { main: [[{ node: 'PyProcessor', type: 'main', index: 0 }]] },
    },
  };

  const res = lintWorkflow(wf);
  assert.equal(res.findings.filter((f) => f.ruleId === 'REF001').length, 0);
});

test('v1.1 Lint #6b: low-entropy config enum values (header, bearer, disabled, manual, oauth2) do not trigger SEC001 or sanitize corruption', () => {
  const wf = {
    settings: { errorWorkflow: 'err-wf' },
    nodes: [
      {
        id: '1',
        name: 'AuthConfigNode',
        type: 'n8n-nodes-base.httpRequest',
        parameters: {
          auth_token: 'header',
          token_type: 'bearer',
          secret: 'disabled',
          passwordMode: 'manual',
          api_key_location: 'query',
          oauth_secret: 'oauth2',
        },
      },
    ],
    connections: {},
  };

  const lintRes = lintWorkflow(wf);
  assert.equal(lintRes.findings.filter((f) => f.ruleId === 'SEC001').length, 0);

  const { sanitizedWorkflow, stats } = sanitizeWorkflow(wf);
  assert.equal(stats.secretsRedacted, 0);
  assert.equal(sanitizedWorkflow.nodes[0].parameters.auth_token, 'header');
  assert.equal(sanitizedWorkflow.nodes[0].parameters.secret, 'disabled');
});

test('v1.1 Lint #7a: LOOP001 catches IF node whose True AND False branches both loop back without escape', () => {
  const trappedIfLoopWf = {
    settings: { errorWorkflow: 'err-wf' },
    nodes: [
      { id: '1', name: 'Entry', type: 'n8n-nodes-base.manualTrigger', parameters: {} },
      { id: '2', name: 'StepA', type: 'n8n-nodes-base.set', parameters: {} },
      { id: '3', name: 'TrappedIF', type: 'n8n-nodes-base.if', parameters: {} },
      { id: '4', name: 'BranchTrue', type: 'n8n-nodes-base.set', parameters: {} },
      { id: '5', name: 'BranchFalse', type: 'n8n-nodes-base.set', parameters: {} },
    ],
    connections: {
      Entry: { main: [[{ node: 'StepA', type: 'main', index: 0 }]] },
      StepA: { main: [[{ node: 'TrappedIF', type: 'main', index: 0 }]] },
      TrappedIF: {
        main: [
          [{ node: 'BranchTrue', type: 'main', index: 0 }],
          [{ node: 'BranchFalse', type: 'main', index: 0 }],
        ],
      },
      BranchTrue: { main: [[{ node: 'StepA', type: 'main', index: 0 }]] },
      BranchFalse: { main: [[{ node: 'StepA', type: 'main', index: 0 }]] },
    },
  };

  const trappedRes = lintWorkflow(trappedIfLoopWf);
  const loopErrors = trappedRes.findings.filter((f) => f.ruleId === 'LOOP001');
  assert.ok(loopErrors.length >= 1, 'Expected LOOP001 error when both IF branches loop back');
  assert.match(loopErrors[0].message, /所有输出分支最终均回流进环路无逃逸出口/);

  // Now connect BranchFalse to an Exit node -> loop now has a valid escape!
  trappedIfLoopWf.nodes.push({ id: '6', name: 'ExitDone', type: 'n8n-nodes-base.noOp', parameters: {} });
  trappedIfLoopWf.connections.BranchFalse = {
    main: [[{ node: 'ExitDone', type: 'main', index: 0 }]],
  };
  const escapedRes = lintWorkflow(trappedIfLoopWf);
  assert.equal(escapedRes.findings.filter((f) => f.ruleId === 'LOOP001').length, 0);
});

test('v1.1 Lint & Sanitize #7b: detects and sanitizes DB connection URIs, JWTs, PEM private keys, and Alibaba/Tencent Cloud keys', () => {
  const dbUri = ['postgres://dbadmin', ':MySup3rS3cretDbPwd99', '@db-internal.local:5432/orders'].join('');
  const jwt =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6Ikphc29uIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
  const pem = [
    '-----BEGIN RSA PRIVATE KEY-----',
    'MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHB7Mhg5',
    '-----END RSA PRIVATE KEY-----',
  ].join('\n');

  const wf = {
    settings: { errorWorkflow: 'err-wf' },
    nodes: [
      {
        id: '1',
        name: 'InfraSecrets',
        type: 'n8n-nodes-base.set',
        parameters: {
          conn: dbUri,
          authJwt: jwt,
          sshKey: pem,
          aliyunKey: 'LTAI5t9aBcDeFgHiJkLmNoPq',
          tencentKey: 'AKID1234567890abcdefABCDEF123456',
        },
      },
    ],
    connections: {},
  };

  const before = lintWorkflow(wf);
  assert.equal(before.findings.filter((f) => f.ruleId === 'SEC001').length, 5);

  const { sanitizedWorkflow } = sanitizeWorkflow(wf);
  assert.match(sanitizedWorkflow.nodes[0].parameters.conn, /postgres:\/\/dbadmin:<YOUR_DB_PASSWORD>@db-internal\.local:5432\/orders/);
  assert.equal(sanitizedWorkflow.nodes[0].parameters.sshKey, '<YOUR_PRIVATE_KEY_PEM>');

  const after = lintWorkflow(sanitizedWorkflow);
  assert.equal(after.findings.filter((f) => f.ruleId === 'SEC001').length, 0);
});

test('v1.1 Sanitize #8a: preserves 11-digit timestamps & business order IDs while redacting contextual/+86 phone numbers', () => {
  const wf = {
    nodes: [
      {
        id: '1',
        name: 'OrderNode',
        type: 'n8n-nodes-base.set',
        parameters: {
          orderId: '13800138000',
          timestampSec: '17974764010',
          endpointPath: '/v1/orders/13912345678/items',
          contactPhone: '13812345678',
          intlNumber: '+86 13987654321',
          alertText: '紧急联系人手机号: 13711223344 请及时处理',
        },
      },
    ],
    connections: {},
  };

  const { sanitizedWorkflow, stats } = sanitizeWorkflow(wf);
  const p = sanitizedWorkflow.nodes[0].parameters;
  assert.equal(p.orderId, '13800138000');
  assert.equal(p.timestampSec, '17974764010');
  assert.equal(p.endpointPath, '/v1/orders/13912345678/items');
  assert.equal(p.contactPhone, '<REDACTED_PHONE>');
  assert.equal(p.intlNumber, '<REDACTED_PHONE>');
  assert.match(p.alertText, /<REDACTED_PHONE>/);
  assert.equal(stats.piiRedacted, 3);
});

test('v1.1 Sanitize #8b: raw JSON string in jsonBody remains valid parseable JSON after secret redaction and passes SEC001', () => {
  const wf = {
    settings: { errorWorkflow: 'err-wf' },
    nodes: [
      {
        id: '1',
        name: 'JsonBodyHttp',
        type: 'n8n-nodes-base.httpRequest',
        parameters: {
          specifyBody: 'json',
          jsonBody: JSON.stringify({
            api_key: 'sk-proj-1234567890abcdefghijklmnop',
            custom_secret: 'MyPlaintextSecret9988!',
            auth_mode: 'bearer',
            count: 5,
          }),
        },
      },
    ],
    connections: {},
  };

  const before = lintWorkflow(wf);
  assert.equal(before.findings.filter((f) => f.ruleId === 'SEC001').length, 2);

  const { sanitizedWorkflow } = sanitizeWorkflow(wf);
  const rawBody = sanitizedWorkflow.nodes[0].parameters.jsonBody;
  assert.equal(rawBody.startsWith('='), false, 'Raw JSON body should remain pure JSON without leading "="');
  const parsed = JSON.parse(rawBody);
  assert.equal(parsed.api_key, '<YOUR_API_KEY>');
  assert.equal(parsed.custom_secret, '<YOUR_API_KEY>');
  assert.equal(parsed.auth_mode, 'bearer');
  assert.equal(parsed.count, 5);

  const after = lintWorkflow(sanitizedWorkflow);
  assert.equal(after.findings.filter((f) => f.ruleId === 'SEC001').length, 0);
});

// ---------------------------------------------------------------------------
// 9, 10 & 11. Replay Sandbox Fidelity Hardening
// ---------------------------------------------------------------------------

test('v1.1 Replay #9a: supports top-level await, Promise.all, and setTimeout in Code nodes (both sync & async APIs)', async () => {
  const wf = {
    name: 'Async Await Code Workflow',
    nodes: [
      {
        id: '1',
        name: 'AsyncStep',
        type: 'n8n-nodes-base.code',
        parameters: {
          mode: 'runOnceForAllItems',
          jsCode: [
            'const sd = $getWorkflowStaticData("global");',
            'sd.asyncRuns = (sd.asyncRuns || 0) + 1;',
            'const [a, b] = await Promise.all([',
            '  Promise.resolve($json.base * 2),',
            '  new Promise((resolve) => setTimeout(() => resolve(7), 15)),',
            ']);',
            'return [{ json: { total: a + b, runCount: sd.asyncRuns } }];',
          ].join('\n'),
        },
      },
    ],
    connections: {},
  };

  // 1. Synchronous replayWorkflow() via Worker + Atomics.wait
  const syncRes = replayWorkflow(wf, {
    fromNode: 'AsyncStep',
    inputItems: [{ base: 10 }],
    staticData: { asyncRuns: 4 },
  });
  assert.equal(syncRes.passed, true);
  assert.deepEqual(syncRes.outputs.AsyncStep, [{ total: 27, runCount: 5 }]);
  assert.equal(syncRes.staticData.global.asyncRuns, 5);

  // 2. Native asynchronous replayWorkflowAsync()
  const asyncRes = await replayWorkflowAsync(wf, {
    fromNode: 'AsyncStep',
    inputItems: [{ base: 20 }],
  });
  assert.equal(asyncRes.passed, true);
  assert.deepEqual(asyncRes.outputs.AsyncStep, [{ total: 47, runCount: 1 }]);
});

test('v1.1 Replay #9b: provides Luxon DateTime, $now/$today arithmetic, $getWorkflowStaticData, and $jmespath', () => {
  const wf = {
    name: 'Builtins Workflow',
    nodes: [
      {
        id: '1',
        name: 'ComputeMeta',
        type: 'n8n-nodes-base.set',
        parameters: {
          includeOtherFields: false,
          assignments: {
            assignments: [
              {
                name: 'yesterday',
                value: '={{ DateTime.now().minus({ days: 1 }).toISODate() }}',
                type: 'string',
              },
              {
                name: 'plusTwoHours',
                value: "={{ $now.plus({ hours: 2 }).toFormat('yyyy-MM-dd HH:mm') }}",
                type: 'string',
              },
              {
                name: 'todayStart',
                value: '={{ $today.toISO() }}',
                type: 'string',
              },
              {
                name: 'topTitles',
                value: '={{ $jmespath($json, "articles[?score >= `0.85`].title") }}',
                type: 'array',
              },
            ],
          },
        },
      },
      {
        id: '2',
        name: 'UpdateStaticCache',
        type: 'n8n-nodes-base.code',
        parameters: {
          jsCode: [
            'const cache = $getWorkflowStaticData("global");',
            'cache.lastProcessedDate = $json.yesterday;',
            'const b64 = btoa("n8n-doctor");',
            'return [{ json: { ...$json, decoded: atob(b64), tokenFromCache: cache.seedToken } }];',
          ].join('\n'),
        },
      },
    ],
    connections: {
      ComputeMeta: { main: [[{ node: 'UpdateStaticCache', type: 'main', index: 0 }]] },
    },
  };

  const res = replayWorkflow(wf, {
    fromNode: 'ComputeMeta',
    now: '2026-12-18T03:30:00.000Z',
    staticData: { seedToken: 'cached-xyz' },
    inputItems: [
      {
        articles: [
          { title: 'High A', score: 0.91 },
          { title: 'Low B', score: 0.5 },
          { title: 'High C', score: 0.85 },
        ],
      },
    ],
  });

  assert.equal(res.passed, true);
  const out = res.outputs.UpdateStaticCache[0];
  assert.equal(out.yesterday, '2026-12-17');
  assert.equal(out.plusTwoHours, '2026-12-18 05:30');
  assert.equal(out.todayStart, '2026-12-18T00:00:00.000Z');
  assert.deepEqual(out.topTitles, ['High A', 'High C']);
  assert.equal(out.decoded, 'n8n-doctor');
  assert.equal(out.tokenFromCache, 'cached-xyz');
  assert.equal(res.staticData.global.lastProcessedDate, '2026-12-17');
});

test('v1.1 Replay #10a: Merge node waits for multi-branch convergence and executes downstream node ONLY ONCE', () => {
  const wf = {
    name: 'Diamond Merge Workflow',
    nodes: [
      { id: '1', name: 'Start', type: 'n8n-nodes-base.noOp', parameters: {} },
      {
        id: '2',
        name: 'FastBranch',
        type: 'n8n-nodes-base.code',
        parameters: { jsCode: 'return [{ json: { branch: "fast", val: 1 } }];' },
      },
      { id: '3', name: 'SlowStep1', type: 'n8n-nodes-base.noOp', parameters: {} },
      {
        id: '4',
        name: 'SlowStep2',
        type: 'n8n-nodes-base.code',
        parameters: { jsCode: 'return [{ json: { branch: "slow", val: 2 } }];' },
      },
      {
        id: '5',
        name: 'ConvergeMerge',
        type: 'n8n-nodes-base.merge',
        parameters: { mode: 'append' },
      },
      {
        id: '6',
        name: 'AfterMerge',
        type: 'n8n-nodes-base.code',
        parameters: {
          jsCode: [
            'const sd = $getWorkflowStaticData("global");',
            'sd.afterMergeExecCount = (sd.afterMergeExecCount || 0) + 1;',
            'return [{ json: { count: items.length, branches: items.map(i => i.json.branch) } }];',
          ].join('\n'),
        },
      },
    ],
    connections: {
      Start: {
        main: [
          [
            { node: 'FastBranch', type: 'main', index: 0 },
            { node: 'SlowStep1', type: 'main', index: 0 },
          ],
        ],
      },
      FastBranch: { main: [[{ node: 'ConvergeMerge', type: 'main', index: 0 }]] },
      SlowStep1: { main: [[{ node: 'SlowStep2', type: 'main', index: 0 }]] },
      SlowStep2: { main: [[{ node: 'ConvergeMerge', type: 'main', index: 1 }]] },
      ConvergeMerge: { main: [[{ node: 'AfterMerge', type: 'main', index: 0 }]] },
    },
  };

  const res = replayWorkflow(wf, { fromNode: 'Start', inputItems: [{ init: true }] });
  assert.equal(res.passed, true);
  assert.equal(res.staticData.global.afterMergeExecCount, 1, 'Downstream of Merge must execute exactly ONCE');
  assert.deepEqual(res.outputs.AfterMerge, [{ count: 2, branches: ['fast', 'slow'] }]);
});

test('v1.1 Replay #10a-2: Merge node combine-by-position mode & pruned IF branch do not deadlock', () => {
  const wf = {
    nodes: [
      { id: '1', name: 'Start', type: 'n8n-nodes-base.noOp', parameters: {} },
      {
        id: '2',
        name: 'ActiveBranch',
        type: 'n8n-nodes-base.code',
        parameters: { jsCode: 'return [{ json: { a: 10 } }];' },
      },
      {
        id: '3',
        name: 'PrunedIF',
        type: 'n8n-nodes-base.if',
        parameters: {
          conditions: {
            combinator: 'and',
            conditions: [{ leftValue: 1, rightValue: 999, operator: { type: 'number', operation: 'equals' } }],
          },
        },
      },
      {
        id: '4',
        name: 'MergeCombine',
        type: 'n8n-nodes-base.merge',
        parameters: { mode: 'combine' },
      },
    ],
    connections: {
      Start: {
        main: [
          [
            { node: 'ActiveBranch', type: 'main', index: 0 },
            { node: 'PrunedIF', type: 'main', index: 0 },
          ],
        ],
      },
      ActiveBranch: { main: [[{ node: 'MergeCombine', type: 'main', index: 0 }]] },
      PrunedIF: { main: [[{ node: 'MergeCombine', type: 'main', index: 1 }], []] },
    },
  };

  const res = replayWorkflow(wf, { fromNode: 'Start', inputItems: [{}] });
  assert.equal(res.passed, true);
  assert.deepEqual(res.outputs.MergeCombine, [{ a: 10 }]);
});

test('v1.1 Replay #10b: SplitInBatches (v3 Loop Over Items) loops 5 items with batchSize=2 across 3 batches and exits via done port', () => {
  const wf = {
    name: 'Loop Over Items v3',
    nodes: [
      {
        id: '1',
        name: 'LoopItems',
        type: 'n8n-nodes-base.splitInBatches',
        typeVersion: 3,
        parameters: { batchSize: 2 },
      },
      {
        id: '2',
        name: 'ProcessBatch',
        type: 'n8n-nodes-base.code',
        parameters: {
          jsCode: [
            'const sd = $getWorkflowStaticData("global");',
            'sd.batchSizes = sd.batchSizes || [];',
            'sd.batchSizes.push(items.length);',
            'return items.map(i => ({ json: { id: i.json.id, squared: i.json.id * i.json.id } }));',
          ].join('\n'),
        },
      },
      {
        id: '3',
        name: 'FinalizeDone',
        type: 'n8n-nodes-base.code',
        parameters: {
          jsCode: [
            'const doneFlag = $node["LoopItems"].context.noItemsLeft;',
            'return [{ json: { totalProcessed: items.length, results: items.map(i => i.json.squared), doneFlag } }];',
          ].join('\n'),
        },
      },
    ],
    connections: {
      LoopItems: {
        main: [
          [{ node: 'FinalizeDone', type: 'main', index: 0 }], // output 0 = done (v3)
          [{ node: 'ProcessBatch', type: 'main', index: 0 }], // output 1 = loop (v3)
        ],
      },
      ProcessBatch: {
        main: [[{ node: 'LoopItems', type: 'main', index: 0 }]],
      },
    },
  };

  const res = replayWorkflow(wf, {
    fromNode: 'LoopItems',
    inputItems: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }],
  });

  assert.equal(res.passed, true);
  assert.deepEqual(res.staticData.global.batchSizes, [2, 2, 1]);
  assert.deepEqual(res.outputs.FinalizeDone, [
    {
      totalProcessed: 5,
      results: [1, 4, 9, 16, 25],
      doneFlag: true,
    },
  ]);
});

test('v1.1 Extract-Mock #11a: extracts exact items from IF False branch (main[1]) rather than confusing with main[0]', () => {
  const execJson = {
    workflowData: {
      nodes: [
        { id: '1', name: 'RouteIF', type: 'n8n-nodes-base.if', parameters: {} },
        { id: '2', name: 'TrueHandler', type: 'n8n-nodes-base.set', parameters: {} },
        { id: '3', name: 'FalseHandler', type: 'n8n-nodes-base.code', parameters: {} },
      ],
      connections: {
        RouteIF: {
          main: [
            [{ node: 'TrueHandler', type: 'main', index: 0 }],
            [{ node: 'FalseHandler', type: 'main', index: 0 }],
          ],
        },
      },
    },
    data: {
      resultData: {
        lastNodeExecuted: 'FalseHandler',
        runData: {
          RouteIF: [
            {
              data: {
                main: [
                  [{ json: { branch: 'TRUE_BRANCH_WRONG', score: 0.95 } }],
                  [{ json: { branch: 'FALSE_BRANCH_EXPECTED', score: 0.42 } }],
                ],
              },
            },
          ],
          FalseHandler: [
            {
              error: { message: 'Failed on false branch item' },
            },
          ],
        },
      },
    },
  };

  const mock = extractMockFromExecution(execJson, { nodeName: 'FalseHandler' });
  assert.equal(mock.fromNode, 'FalseHandler');
  assert.deepEqual(mock.inputItems, [{ branch: 'FALSE_BRANCH_EXPECTED', score: 0.42 }]);
  assert.deepEqual(mock.nodeOutputs.RouteIF, [{ branch: 'FALSE_BRANCH_EXPECTED', score: 0.42 }]);
});
