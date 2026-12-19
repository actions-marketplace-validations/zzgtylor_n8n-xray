'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  lintWorkflow,
  sanitizeWorkflow,
  isN8nWorkflowObject,
  replayWorkflow,
  replayWorkflowAsync,
  formatReplayReport,
  buildWorkflowGraph,
} = require('../src/index');
const { readJsonFile } = require('../src/utils/helpers');

const ROOT_DIR = path.join(__dirname, '..');
const EXAMPLES_DIR = path.join(ROOT_DIR, 'examples');

// ---------------------------------------------------------------------------
// Problem 1: SEC001 Placeholder Recognition & Lint/Sanitize Predicate Sharing
// ---------------------------------------------------------------------------

test('v2.0.1 #1 (SEC001): "=YOUR_API_KEY_HERE" and common template placeholders produce zero SEC001 false positives', () => {
  const placeholderValues = [
    '=YOUR_API_KEY_HERE',
    'YOUR_API_KEY_HERE',
    '<YOUR_API_KEY>',
    '=<YOUR_API_KEY>',
    '<your-api-key>',
    '=<your-api-key>',
    'your_token_here',
    '=your_token_here',
    '{{YOUR_TOKEN}}',
    '={{YOUR_TOKEN}}',
    'REPLACE_ME',
    '=REPLACE_ME',
    'CHANGE_ME',
    '=CHANGE_ME',
    'xxx',
    'xxxxxxxx',
    '=xxxxxxxx',
    '***',
    '=***',
    'TODO',
    '=TODO',
    'INSERT_KEY_HERE',
    '=INSERT_KEY_HERE',
    'ENTER_YOUR_API_KEY_HERE',
    '=ENTER_YOUR_SECRET_HERE',
    '<token>',
    '=<token>',
    'example',
    '=example',
    'placeholder',
    '=placeholder',
    'dummy',
    '=dummy',
    'changeme',
    '=changeme',
    'your-key-here',
    '=your-key-here',
    '=Bearer YOUR_API_KEY_HERE',
    'Bearer <your-api-key>',
    'Bearer xxxxxxxxxxxxxxxx',
  ];

  const wf = {
    name: 'Placeholder Header Fixture',
    settings: { errorWorkflow: 'err-handler' },
    nodes: [
      {
        id: 'h1',
        name: 'Publish Request',
        type: 'n8n-nodes-base.httpRequest',
        parameters: {
          queryPart: ['?api_key', '=YOUR_API_KEY_HERE'].join(''),
          dbConn: ['postgres://user', ':YOUR_PASSWORD_HERE', '@localhost:5432/app'].join(''),
          headerParameters: {
            parameters: placeholderValues.map((val, idx) => ({
              name: idx === 0 ? 'blotato-api-key' : `x-custom-api-key-${idx}`,
              value: val,
            })),
          },
          apiKey: '=YOUR_API_KEY_HERE',
          clientSecret: '<your-client-secret>',
          accessToken: 'changeme',
        },
      },
    ],
    connections: {},
  };

  const res = lintWorkflow(wf);
  const secFindings = res.findings.filter((f) => f.ruleId === 'SEC001');
  assert.equal(secFindings.length, 0, `Expected 0 SEC001 findings, got: ${JSON.stringify(secFindings)}`);
});

test('v2.0.1 #2 (SEC001): "=sk-proj-abcdef1234567890abcdef" and real Bearer/JWT/API secrets are still caught', () => {
  // JWT whose payload base64 decodes to {"user":"example"} — must STILL be caught as a real JWT!
  const realJwt = [
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
    'eyJ1c2VyIjoiZXhhbXBsZSIsInJvbGUiOiJhZG1pbiJ9',
    'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
  ].join('.');

  const wf = {
    name: 'Real Secret Detection Fixture',
    settings: { errorWorkflow: 'err-handler' },
    nodes: [
      {
        id: 'h1',
        name: 'Leaky HTTP',
        type: 'n8n-nodes-base.httpRequest',
        parameters: {
          headerParameters: {
            parameters: [
              { name: 'blotato-api-key', value: '=sk-proj-abcdef1234567890abcdef' },
              { name: 'Authorization', value: `Bearer ${realJwt}` },
              { name: 'x-api-key', value: '=ProdLiveKey_9876543210abcdef!' },
            ],
          },
        },
      },
    ],
    connections: {},
  };

  const res = lintWorkflow(wf);
  const secFindings = res.findings.filter((f) => f.ruleId === 'SEC001');
  assert.equal(res.passed, false);
  assert.equal(secFindings.length, 3);
});

test('v2.0.1 #3 (SEC001 & Sanitize Symmetry): scanValueForSecrets and sanitizeParametersDeep share identical placeholder logic', () => {
  const wf = {
    name: 'Symmetry Fixture',
    settings: { errorWorkflow: 'err-handler' },
    nodes: [
      {
        id: 'n1',
        name: 'Template HTTP',
        type: 'n8n-nodes-base.httpRequest',
        parameters: {
          headerParameters: {
            parameters: [
              { name: 'blotato-api-key', value: '=YOUR_API_KEY_HERE' },
              { name: 'Authorization', value: '=Bearer <your-api-key>' },
              { name: 'x-auth-token', value: 'ENTER_YOUR_TOKEN_HERE' },
            ],
          },
          secretKey: 'CHANGE_ME',
          password: '********',
        },
      },
    ],
    connections: {},
  };

  const lintRes = lintWorkflow(wf);
  assert.equal(lintRes.findings.filter((f) => f.ruleId === 'SEC001').length, 0);

  const { sanitizedWorkflow, stats } = sanitizeWorkflow(wf);
  assert.equal(stats.secretsRedacted, 0);
  assert.equal(stats.webhooksRedacted, 0);
  assert.equal(
    JSON.stringify(sanitizedWorkflow.nodes[0].parameters),
    JSON.stringify(wf.nodes[0].parameters),
    'sanitizeWorkflow must not rewrite placeholders that lintWorkflow treats as clean'
  );
});

// ---------------------------------------------------------------------------
// Problem 2: REL001 Trigger Classification (Exclude Subworkflow & Chat Triggers)
// ---------------------------------------------------------------------------

test('v2.0.1 #4 (REL001): executeWorkflowTrigger and chatTrigger / manualChatTrigger workflows emit zero REL001 warnings', () => {
  const nonProdTriggerTypes = [
    'n8n-nodes-base.executeWorkflowTrigger',
    '@n8n/n8n-nodes-langchain.chatTrigger',
    '@n8n/n8n-nodes-langchain.manualChatTrigger',
    'n8n-nodes-base.manualTrigger',
    'n8n-nodes-base.errorTrigger',
    'n8n-nodes-base.start',
  ];

  for (const triggerType of nonProdTriggerTypes) {
    const wf = {
      name: `Sub/Interactive Flow (${triggerType})`,
      nodes: [
        { id: 't1', name: 'Entry', type: triggerType, parameters: {} },
        { id: 's1', name: 'Transform', type: 'n8n-nodes-base.set', parameters: {} },
      ],
      connections: {
        Entry: { main: [[{ node: 'Transform', type: 'main', index: 0 }]] },
      },
    };
    const res = lintWorkflow(wf);
    const rel001 = res.findings.filter((f) => f.ruleId === 'REL001');
    assert.equal(rel001.length, 0, `Expected 0 REL001 for ${triggerType}, got ${rel001.length}`);
  }
});

test('v2.0.1 #5 (REL001): scheduleTrigger, webhook, app event *Trigger, and formTrigger still report REL001 when unguarded', () => {
  const prodTriggerTypes = [
    'n8n-nodes-base.scheduleTrigger',
    'n8n-nodes-base.webhook',
    'n8n-nodes-base.telegramTrigger',
    'n8n-nodes-base.whatsAppTrigger',
    'n8n-nodes-base.googleDriveTrigger',
    'n8n-nodes-base.formTrigger',
  ];

  for (const triggerType of prodTriggerTypes) {
    const wf = {
      name: `Prod Flow (${triggerType})`,
      nodes: [
        { id: 't1', name: 'AutoTrigger', type: triggerType, parameters: {} },
        { id: 's1', name: 'HandleEvent', type: 'n8n-nodes-base.set', parameters: {} },
      ],
      connections: {
        AutoTrigger: { main: [[{ node: 'HandleEvent', type: 'main', index: 0 }]] },
      },
    };
    const res = lintWorkflow(wf);
    const rel001 = res.findings.filter((f) => f.ruleId === 'REL001');
    assert.equal(rel001.length, 1, `Expected REL001 warning for ${triggerType}`);
  }
});

test('v2.0.1 #6 (REL001): workflow with BOTH executeWorkflowTrigger and scheduleTrigger still reports REL001 on scheduleTrigger', () => {
  const wf = {
    name: 'Dual Entry Workflow',
    nodes: [
      { id: 't1', name: 'Subworkflow Entry', type: 'n8n-nodes-base.executeWorkflowTrigger', parameters: {} },
      { id: 't2', name: 'Hourly Schedule', type: 'n8n-nodes-base.scheduleTrigger', parameters: {} },
      { id: 's1', name: 'Run Job', type: 'n8n-nodes-base.set', parameters: {} },
    ],
    connections: {
      'Subworkflow Entry': { main: [[{ node: 'Run Job', type: 'main', index: 0 }]] },
      'Hourly Schedule': { main: [[{ node: 'Run Job', type: 'main', index: 0 }]] },
    },
  };

  const res = lintWorkflow(wf);
  const rel001 = res.findings.filter((f) => f.ruleId === 'REL001');
  assert.equal(rel001.length, 1);
  assert.equal(rel001[0].nodeName, 'Hourly Schedule');
});

// ---------------------------------------------------------------------------
// Problem 3: REF002 Multi-Layer LangChain Sub-Node Host Ancestor Resolution
// ---------------------------------------------------------------------------

test('v2.0.1 #7 (REF002): 3-layer LangChain sub-node chain referencing host main upstream produces zero REF002', () => {
  const wf = {
    name: 'LangChain Summarization Sub-Node Context',
    nodes: [
      { id: '1', name: 'Manual', type: 'n8n-nodes-base.manualTrigger', parameters: {} },
      { id: '2', name: 'Extract Text Only', type: 'n8n-nodes-base.set', parameters: { body: 'hello' } },
      { id: '3', name: 'Summarization Chain', type: '@n8n/n8n-nodes-langchain.chainSummarization', parameters: {} },
      {
        id: '4',
        name: 'Default Data Loader',
        type: '@n8n/n8n-nodes-langchain.documentDefaultDataLoader',
        parameters: {
          jsonData: "={{ $('Extract Text Only').item.json.body }}",
        },
      },
      {
        id: '5',
        name: 'Recursive Character Text Splitter',
        type: '@n8n/n8n-nodes-langchain.textSplitterRecursiveCharacterTextSplitter',
        parameters: {
          chunkOverlapNotice: "={{ $('Extract Text Only').item.json.overlap || 50 }}",
        },
      },
      { id: '6', name: 'Save Result', type: 'n8n-nodes-base.set', parameters: {} },
    ],
    connections: {
      Manual: { main: [[{ node: 'Extract Text Only', type: 'main', index: 0 }]] },
      'Extract Text Only': { main: [[{ node: 'Summarization Chain', type: 'main', index: 0 }]] },
      'Summarization Chain': { main: [[{ node: 'Save Result', type: 'main', index: 0 }]] },
      'Default Data Loader': {
        ai_document: [[{ node: 'Summarization Chain', type: 'ai_document', index: 0 }]],
      },
      'Recursive Character Text Splitter': {
        ai_textSplitter: [[{ node: 'Default Data Loader', type: 'ai_textSplitter', index: 0 }]],
      },
    },
  };

  const res = lintWorkflow(wf);
  const ref002 = res.findings.filter((f) => f.ruleId === 'REF002');
  assert.equal(ref002.length, 0, `Expected 0 REF002 warnings, got: ${JSON.stringify(ref002)}`);
});

test('v2.0.1 #8 (REF002): sub-node referencing unrelated isolated/downstream node still reports REF002 & handles ai_* cycles safely', () => {
  const wf = {
    name: 'Sub-Node Invalid Ref & Cycle Safety',
    nodes: [
      { id: '1', name: 'Manual', type: 'n8n-nodes-base.manualTrigger', parameters: {} },
      { id: '2', name: 'Extract Text Only', type: 'n8n-nodes-base.set', parameters: {} },
      { id: '3', name: 'Summarization Chain', type: '@n8n/n8n-nodes-langchain.chainSummarization', parameters: {} },
      {
        id: '4',
        name: 'Default Data Loader',
        type: '@n8n/n8n-nodes-langchain.documentDefaultDataLoader',
        parameters: {
          badIsolatedRef: "={{ $('Unrelated Isolated Node').item.json.secret }}",
          badDownstreamRef: "={{ $('Downstream Step').item.json.result }}",
        },
      },
      { id: '5', name: 'Downstream Step', type: 'n8n-nodes-base.set', parameters: {} },
      { id: '6', name: 'Unrelated Isolated Node', type: 'n8n-nodes-base.set', parameters: {} },
    ],
    connections: {
      Manual: { main: [[{ node: 'Extract Text Only', type: 'main', index: 0 }]] },
      'Extract Text Only': { main: [[{ node: 'Summarization Chain', type: 'main', index: 0 }]] },
      'Summarization Chain': { main: [[{ node: 'Downstream Step', type: 'main', index: 0 }]] },
      'Default Data Loader': {
        ai_document: [[{ node: 'Summarization Chain', type: 'ai_document', index: 0 }]],
      },
    },
  };

  const res = lintWorkflow(wf);
  const ref002 = res.findings.filter((f) => f.ruleId === 'REF002');
  assert.equal(ref002.length, 2);
  assert.deepEqual(
    ref002.map((f) => f.nodeName),
    ['Default Data Loader', 'Default Data Loader']
  );

  // Verify malformed cyclic ai_tool edges never cause infinite recursion
  const cyclicGraph = buildWorkflowGraph({
    nodes: [
      { id: 'a', name: 'SubA', type: '@n8n/n8n-nodes-langchain.toolCode' },
      { id: 'b', name: 'SubB', type: '@n8n/n8n-nodes-langchain.toolCode' },
    ],
    connections: {
      SubA: { ai_tool: [[{ node: 'SubB', type: 'ai_tool', index: 0 }]] },
      SubB: { ai_tool: [[{ node: 'SubA', type: 'ai_tool', index: 0 }]] },
    },
  });
  assert.deepEqual(Array.from(cyclicGraph.getAncestors('SubA')), ['SubB']);
});

// ---------------------------------------------------------------------------
// Problem 4: Byte-Exact Sanitize Invariant & Multi-Line JSON Formatting
// ---------------------------------------------------------------------------

test('v2.0.1 #9 (Sanitize): multi-line indented JSON without secrets (outputParserStructured.jsonSchemaExample) stays byte-identical', () => {
  const multiLineSchemaExample = [
    '{',
    '  "output": [',
    '    {',
    '      "Idea": "Zero-dependency n8n linter",',
    '      "Caption": "Keep clean JSON untouched",',
    '      "Tags": [',
    '        "n8n",',
    '        "automation"',
    '      ]',
    '    }',
    '  ]',
    '}',
  ].join('\n');

  const wf = {
    name: 'Structured Output Parser Flow',
    nodes: [
      {
        id: 'p1',
        name: 'Structured Output Parser',
        type: '@n8n/n8n-nodes-langchain.outputParserStructured',
        parameters: {
          jsonSchemaExample: multiLineSchemaExample,
        },
      },
    ],
    connections: {},
  };

  const { sanitizedWorkflow, stats } = sanitizeWorkflow(wf);
  assert.equal(stats.secretsRedacted, 0);
  assert.equal(stats.webhooksRedacted, 0);
  assert.equal(stats.piiRedacted, 0);
  assert.equal(
    sanitizedWorkflow.nodes[0].parameters.jsonSchemaExample,
    multiLineSchemaExample,
    'Clean multi-line JSON string must remain byte-for-byte identical (including newlines & indentation)'
  );
});

test('v2.0.1 #10 (Sanitize): multi-line JSON containing secrets scrubs secrets in-place while preserving indentation and valid JSON', () => {
  const indentedSecretJson = [
    '{',
    '    "provider": "openai",',
    '    "credentials": {',
    '        "api_key": "sk-proj-abcdef1234567890abcdef1234",',
    '        "custom_secret": "MyPlaintextSecret9988!",',
    '        "auth_mode": "bearer"',
    '    },',
    '    "retries": 3',
    '}',
  ].join('\n');

  const wf = {
    name: 'Indented Secret JSON Flow',
    settings: { errorWorkflow: 'err-wf' },
    nodes: [
      {
        id: 'h1',
        name: 'Configure Payload',
        type: 'n8n-nodes-base.httpRequest',
        parameters: {
          specifyBody: 'json',
          jsonBody: indentedSecretJson,
        },
      },
    ],
    connections: {},
  };

  const beforeLint = lintWorkflow(wf);
  assert.equal(beforeLint.findings.filter((f) => f.ruleId === 'SEC001').length, 2);

  const { sanitizedWorkflow, stats } = sanitizeWorkflow(wf);
  assert.equal(stats.secretsRedacted, 2);

  const outJsonStr = sanitizedWorkflow.nodes[0].parameters.jsonBody;
  // Must preserve exact line count and 4-space / 8-space indentation
  assert.equal(outJsonStr.split('\n').length, indentedSecretJson.split('\n').length);
  assert.match(outJsonStr, /\n {4}"credentials": \{\n {8}"api_key": "<YOUR_API_KEY>",/);
  assert.match(outJsonStr, /\n {8}"custom_secret": "<YOUR_API_KEY>",/);
  assert.match(outJsonStr, /\n {8}"auth_mode": "bearer"\n {4}\},/);

  // Must be 100% valid JSON and pass SEC001 re-check
  const parsed = JSON.parse(outJsonStr);
  assert.equal(parsed.credentials.api_key, '<YOUR_API_KEY>');
  assert.equal(parsed.credentials.custom_secret, '<YOUR_API_KEY>');
  assert.equal(parsed.credentials.auth_mode, 'bearer');
  assert.equal(parsed.retries, 3);

  const afterLint = lintWorkflow(sanitizedWorkflow);
  assert.equal(afterLint.findings.filter((f) => f.ruleId === 'SEC001').length, 0);
});

test('v2.0.1 #11 (Sanitize Global Invariant): every SEC001-free workflow in examples/ has identical nodes[*].parameters after sanitize', () => {
  const entries = fs.readdirSync(EXAMPLES_DIR).filter((f) => f.endsWith('.json'));
  let checkedCleanWorkflows = 0;

  for (const fileName of entries) {
    const rawObj = readJsonFile(path.join(EXAMPLES_DIR, fileName));
    if (!isN8nWorkflowObject(rawObj)) continue;

    const lintRes = lintWorkflow(rawObj);
    const hasSec001 = lintRes.findings.some((f) => f.ruleId === 'SEC001');
    if (hasSec001) continue;

    checkedCleanWorkflows++;
    const { sanitizedWorkflow } = sanitizeWorkflow(rawObj);
    assert.equal(sanitizedWorkflow.nodes.length, rawObj.nodes.length);

    for (let i = 0; i < rawObj.nodes.length; i++) {
      assert.equal(
        JSON.stringify(sanitizedWorkflow.nodes[i].parameters),
        JSON.stringify(rawObj.nodes[i].parameters),
        `Clean workflow ${fileName} node "${rawObj.nodes[i].name}" parameters were unexpectedly modified by sanitizeWorkflow`
      );
    }
  }

  assert.ok(checkedCleanWorkflows >= 2, 'Expected at least 2 SEC001-free workflows in examples/');
});

// ---------------------------------------------------------------------------
// Problem 5: Actionable error.hint When Firewall-Intercepted Node Lacks mockResponses
// ---------------------------------------------------------------------------

function buildInterceptedDownstreamFixture() {
  return {
    name: 'LLM To Parser Pipeline',
    nodes: [
      {
        id: '1',
        name: 'Start',
        type: 'n8n-nodes-base.manualTrigger',
        parameters: {},
      },
      {
        id: '2',
        name: 'Generate Ideas',
        type: '@n8n/n8n-nodes-langchain.openAi',
        parameters: {
          prompt: '={{ $json.topic }}',
        },
      },
      {
        id: '3',
        name: 'Extract First Idea',
        type: 'n8n-nodes-base.code',
        parameters: {
          jsCode: 'const idea = $json.output[0].x;\nreturn [{ json: { idea } }];',
        },
      },
    ],
    connections: {
      Start: { main: [[{ node: 'Generate Ideas', type: 'main', index: 0 }]] },
      'Generate Ideas': { main: [[{ node: 'Extract First Idea', type: 'main', index: 0 }]] },
    },
  };
}

test('v2.0.1 #12 (Replay Hint): intercepted LLM/HTTP node without mockResponses crashing downstream attaches bilingual error.hint', async () => {
  const wf = buildInterceptedDownstreamFixture();

  const resZh = replayWorkflow(wf, { inputItems: [{ topic: 'n8n testing' }] }, { lang: 'zh' });
  assert.equal(resZh.passed, false);
  assert.equal(resZh.error.nodeName, 'Extract First Idea');
  assert.equal(
    resZh.error.hint,
    '提示：上游节点 [Generate Ideas] 被防火墙拦截且未提供 mockResponses，下游收到的是请求回显而非真实响应。请在 mock.json 的 "mockResponses" 里为 "Generate Ideas" 提供模拟响应。'
  );

  const resEn = replayWorkflow(wf, { inputItems: [{ topic: 'n8n testing' }] }, { lang: 'en' });
  assert.equal(resEn.passed, false);
  assert.equal(
    resEn.error.hint,
    'Hint: upstream node [Generate Ideas] was intercepted by the firewall and no mockResponses entry was provided, so downstream nodes received an echo of the request instead of a real response. Add a "mockResponses" entry for "Generate Ideas" in your mock.json.'
  );

  const resAsyncEn = await replayWorkflowAsync(wf, { inputItems: [{ topic: 'n8n testing' }] }, { lang: 'en' });
  assert.equal(resAsyncEn.passed, false);
  assert.equal(resAsyncEn.error.hint, resEn.error.hint);
});

test('v2.0.1 #13 (Replay Reports): text, markdown, and HTML replay reports display error.hint clearly', () => {
  const wf = buildInterceptedDownstreamFixture();
  const resZh = replayWorkflow(wf, { inputItems: [{ topic: 'demo' }] }, { lang: 'zh' });
  const resEn = replayWorkflow(wf, { inputItems: [{ topic: 'demo' }] }, { lang: 'en' });

  const textZh = formatReplayReport(resZh, { format: 'text', color: false, lang: 'zh' });
  const mdEn = formatReplayReport(resEn, { format: 'markdown', lang: 'en' });
  const htmlEn = formatReplayReport(resEn, { format: 'html', workflow: wf, lang: 'en' });

  assert.match(textZh, /提示：上游节点 \[Generate Ideas\] 被防火墙拦截且未提供 mockResponses/);
  assert.match(mdEn, /Hint: upstream node \[Generate Ideas\] was intercepted by the firewall/);
  assert.match(htmlEn, /Hint: upstream node \[Generate Ideas\] was intercepted by the firewall/);
});

test('v2.0.1 #14 (Replay mockResponses): providing mockResponses for intercepted node passes cleanly with no error or hint', () => {
  const wf = buildInterceptedDownstreamFixture();
  const res = replayWorkflow(
    wf,
    {
      inputItems: [{ topic: 'n8n testing' }],
      mockResponses: {
        'Generate Ideas': [{ output: [{ x: 'Zero-Token Firewall Mock' }] }],
      },
    },
    { lang: 'en' }
  );

  assert.equal(res.passed, true);
  assert.equal(res.error, null);
  assert.deepEqual(res.outputs['Extract First Idea'], [{ idea: 'Zero-Token Firewall Mock' }]);
});

test('v2.0.1 #15 (Release & Docs): CLI version matches package.json, CHANGELOG has current & [2.0.1], and READMEs document mockResponses', () => {
  const pkg = readJsonFile(path.join(ROOT_DIR, 'package.json'));
  const { runCli } = require('../src/cli');
  const verOut = [];
  const code = runCli(['--version'], { stdout: (m) => verOut.push(m), stderr: () => {} });
  assert.equal(code, 0);
  assert.equal(verOut.join('').trim(), pkg.version);

  const changelog = fs.readFileSync(path.join(ROOT_DIR, 'CHANGELOG.md'), 'utf8');
  assert.match(changelog, /## \[2\.0\.1\]/);
  assert.ok(changelog.includes(`## [${pkg.version}]`), `CHANGELOG.md must contain ## [${pkg.version}]`);

  const readmeZh = fs.readFileSync(path.join(ROOT_DIR, 'README.md'), 'utf8');
  const readmeEn = fs.readFileSync(path.join(ROOT_DIR, 'README.en.md'), 'utf8');
  assert.match(readmeZh, /mockResponses/);
  assert.match(readmeEn, /mockResponses/);
});
