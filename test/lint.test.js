'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readJsonFile } = require('../src/utils/helpers');
const { lintWorkflow } = require('../src/lint');

const EXAMPLES_DIR = path.join(__dirname, '..', 'examples');

test('lint SEC001: detects hardcoded API keys, Bearer tokens, Slack/AWS/GitHub/Google keys, and sensitive webhook headers', () => {
  const wf = {
    name: 'Secret Test',
    settings: { errorWorkflow: 'err-wf' },
    nodes: [
      {
        id: '1',
        name: 'HTTP Call',
        type: 'n8n-nodes-base.httpRequest',
        parameters: {
          headerParameters: {
            parameters: [
              { name: 'Authorization', value: 'Bearer sk-proj-abcdef1234567890abcdef1234' },
              { name: 'feishu_webhook_key', value: 'hook-secret-token-123456' },
              { name: 'wecom_webhook_key', value: 'wecom-secret-token-654321' },
            ],
          },
          awsKey: 'AKIAIOSFODNN7EXAMPLE',
          ghToken: 'ghp_1234567890abcdefghijklmnopqrstuv',
          googleKey: 'AIzaSyA1234567890abcdefghijklmnopqrstuvwx',
          // Built at runtime so the repo never contains a full token-shaped literal (avoids push-protection false positives).
          slackToken: ['xoxb', '123456789012', '1234567890123', 'abcdefghijklmnop'].join('-'),
        },
      },
    ],
    connections: {},
  };

  const res = lintWorkflow(wf);
  const secFindings = res.findings.filter((f) => f.ruleId === 'SEC001');
  assert.equal(res.passed, false);
  assert.ok(secFindings.length >= 7, `Expected >= 7 SEC001 findings, got ${secFindings.length}`);
});

test('lint SEC001: zero false positives on $env expressions and <YOUR_API_KEY> placeholders', () => {
  const cleanWf = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v2-clean.json'));
  const res = lintWorkflow(cleanWf);
  assert.equal(res.passed, true);
  assert.equal(res.errorCount, 0);
  assert.equal(res.warningCount, 0);

  const envWf = {
    settings: { errorWorkflow: 'err-wf' },
    nodes: [
      {
        id: '1',
        name: 'Safe Call',
        type: 'n8n-nodes-base.httpRequest',
        parameters: {
          url: '={{ $env.WEBHOOK_URL }}',
          apiKey: '={{ $env.OPENAI_API_KEY }}',
          headerParameters: {
            parameters: [
              { name: 'Authorization', value: '=Bearer {{ $env.API_TOKEN }}' },
              { name: 'X-API-Key', value: '<YOUR_API_KEY>' },
            ],
          },
        },
      },
    ],
    connections: {},
  };
  const envRes = lintWorkflow(envWf);
  assert.equal(envRes.findings.filter((f) => f.ruleId === 'SEC001').length, 0);
});

test('lint REF001: catches broken node references after node rename and suggests closest node name', () => {
  const buggyWf = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v2-buggy.json'));
  const res = lintWorkflow(buggyWf);
  const refErrors = res.findings.filter((f) => f.ruleId === 'REF001');

  assert.equal(refErrors.length, 2);
  for (const err of refErrors) {
    assert.match(err.message, /抓新闻/);
    assert.match(err.message, /疑似已重命名为 "抓取资讯"/);
  }
});

test('lint REF002: warns when referencing an existing node that is not an upstream ancestor', () => {
  const wf = {
    nodes: [
      { id: '1', name: 'StepA', type: 'n8n-nodes-base.set', parameters: { val: "={{ $('StepB').item.json.x }}" } },
      { id: '2', name: 'StepB', type: 'n8n-nodes-base.set', parameters: { x: 1 } },
    ],
    connections: {
      StepA: { main: [[{ node: 'StepB', type: 'main', index: 0 }]] },
    },
  };

  const res = lintWorkflow(wf);
  const refWarns = res.findings.filter((f) => f.ruleId === 'REF002');
  assert.equal(refWarns.length, 1);
  assert.equal(refWarns[0].nodeName, 'StepA');
});

test('lint LOOP001: flags unconditional infinite cycle with AI token-burn alert', () => {
  const buggyWf = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v2-buggy.json'));
  const res = lintWorkflow(buggyWf);
  const loopErrors = res.findings.filter((f) => f.ruleId === 'LOOP001');

  assert.equal(loopErrors.length, 1);
  assert.match(loopErrors[0].message, /死循环闭环/);
  assert.match(loopErrors[0].message, /Token\/额度烧穿高危预警/);
});

test('lint LOOP002 vs guarded loop: distinguishes unguarded AI retry loop from Limit-protected loop', () => {
  const aiLoopNoLimit = {
    nodes: [
      { id: '1', name: 'LLM Generate', type: '@n8n/n8n-nodes-langchain.openAi', parameters: { prompt: 'hi' } },
      { id: '2', name: 'Quality IF', type: 'n8n-nodes-base.if', parameters: {} },
    ],
    connections: {
      'LLM Generate': { main: [[{ node: 'Quality IF', type: 'main', index: 0 }]] },
      'Quality IF': { main: [[], [{ node: 'LLM Generate', type: 'main', index: 0 }]] },
    },
  };

  const resWarn = lintWorkflow(aiLoopNoLimit);
  assert.equal(resWarn.findings.filter((f) => f.ruleId === 'LOOP001').length, 0);
  assert.equal(resWarn.findings.filter((f) => f.ruleId === 'LOOP002').length, 1);

  const aiLoopWithLimit = {
    nodes: [
      { id: '1', name: 'LLM Generate', type: '@n8n/n8n-nodes-langchain.openAi', parameters: { prompt: 'hi' } },
      {
        id: '2',
        name: 'Quality IF',
        type: 'n8n-nodes-base.if',
        parameters: { conditions: { conditions: [{ leftValue: '={{ $json.retryCount }}', rightValue: 3 }] } },
      },
    ],
    connections: aiLoopNoLimit.connections,
  };

  const resClean = lintWorkflow(aiLoopWithLimit);
  assert.equal(resClean.findings.filter((f) => f.ruleId.startsWith('LOOP')).length, 0);
});

test('lint REL001 & REL002: detects missing errorWorkflow on cron trigger and orphan nodes (ignoring stickyNote)', () => {
  const wf = {
    nodes: [
      { id: 's1', name: 'Note', type: 'n8n-nodes-base.stickyNote', parameters: { content: 'note' } },
      { id: '1', name: 'Cron', type: 'n8n-nodes-base.scheduleTrigger', parameters: {} },
      { id: '2', name: 'DoWork', type: 'n8n-nodes-base.set', parameters: {} },
      { id: '3', name: 'AbandonedNode', type: 'n8n-nodes-base.code', parameters: { jsCode: 'return items;' } },
    ],
    connections: {
      Cron: { main: [[{ node: 'DoWork', type: 'main', index: 0 }]] },
    },
  };

  const res = lintWorkflow(wf);
  assert.equal(res.findings.filter((f) => f.ruleId === 'REL001').length, 1);
  const orphans = res.findings.filter((f) => f.ruleId === 'REL002');
  assert.equal(orphans.length, 1);
  assert.equal(orphans[0].nodeName, 'AbandonedNode');
});

test('lint strict mode: treats warnings as blocking failures when strict=true', () => {
  const wf = {
    nodes: [
      { id: '1', name: 'Cron', type: 'n8n-nodes-base.scheduleTrigger', parameters: {} },
      { id: '2', name: 'DoWork', type: 'n8n-nodes-base.set', parameters: {} },
    ],
    connections: {
      Cron: { main: [[{ node: 'DoWork', type: 'main', index: 0 }]] },
    },
  };

  const normalRes = lintWorkflow(wf, { strict: false });
  assert.equal(normalRes.passed, true);
  assert.ok(normalRes.warningCount >= 1);

  const strictRes = lintWorkflow(wf, { strict: true });
  assert.equal(strictRes.passed, false);
});
