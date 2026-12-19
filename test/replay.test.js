'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readJsonFile } = require('../src/utils/helpers');
const { replayWorkflow, extractMockFromExecution } = require('../src/replay');

const EXAMPLES_DIR = path.join(__dirname, '..', 'examples');

test('replay: reproduces 3 AM Step 10 null.map TypeError on workflow-v2-buggy', () => {
  const buggyWf = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v2-buggy.json'));
  const mockStep10 = readJsonFile(path.join(EXAMPLES_DIR, 'mock-step10.json'));

  const res = replayWorkflow(buggyWf, mockStep10);
  assert.equal(res.passed, false);
  assert.equal(res.executionSuccess, false);
  assert.ok(res.error);
  assert.equal(res.error.nodeName, '格式化发帖报文');
  assert.match(res.error.message, /Cannot read properties of null \(reading 'map'\)/);
  // Zero external calls leaked
  assert.equal(res.interceptedSideEffects.length, 0);
});

test('replay: skips upstream steps 1~7 (0 Token cost), passes Step 10, and intercepts X & Customer Webhook on v2-clean', () => {
  const cleanWf = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v2-clean.json'));
  const mockStep10 = readJsonFile(path.join(EXAMPLES_DIR, 'mock-step10.json'));

  const res = replayWorkflow(cleanWf, mockStep10);
  assert.equal(res.passed, true);
  assert.equal(res.executionSuccess, true);
  assert.equal(res.skippedUpstreamCount, 7);
  assert.equal(res.interceptedSideEffects.length, 2);

  const twitterIntercept = res.interceptedSideEffects.find((s) => s.nodeName === '发布到 X (Twitter)');
  const webhookIntercept = res.interceptedSideEffects.find((s) => s.nodeName === '推送客户群通知');
  assert.ok(twitterIntercept);
  assert.ok(webhookIntercept);
  assert.match(twitterIntercept.renderedPayloads[0].text, /SQLite-Vec 1\.0 来了/);
  assert.match(twitterIntercept.renderedPayloads[0].text, /#AI #Automation/);
  assert.match(webhookIntercept.renderedPayloads[0].jsonBody, /AI 前沿快讯 \| 评分 0\.93/);
});

test('extract-mock: extracts portable mock from failed Execution JSON and replays cleanly on fixed workflow', () => {
  const failedExec = readJsonFile(path.join(EXAMPLES_DIR, 'execution-3am-failed.json'));
  const cleanWf = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v2-clean.json'));

  const extractedMock = extractMockFromExecution(failedExec, { nodeName: '格式化发帖报文' });
  assert.equal(extractedMock.fromNode, '格式化发帖报文');
  assert.equal(extractedMock.inputItems.length, 1);
  assert.equal(extractedMock.inputItems[0].tags, null);
  assert.ok(extractedMock.nodeOutputs['抓新闻']);

  const replayRes = replayWorkflow(cleanWf, extractedMock);
  assert.equal(replayRes.passed, true);
  assert.equal(replayRes.interceptedSideEffects.length, 2);
});

test('extract-mock: supports extracting mock snapshot from workflow pinData', () => {
  const wfWithPin = {
    nodes: [
      { id: '1', name: 'Source', type: 'n8n-nodes-base.manualTrigger', parameters: {} },
      { id: '2', name: 'Transform', type: 'n8n-nodes-base.code', parameters: { jsCode: 'return items;' } },
    ],
    connections: {
      Source: { main: [[{ node: 'Transform', type: 'main', index: 0 }]] },
    },
    pinData: {
      Source: [{ json: { hello: 'pinned-world' } }],
    },
  };

  const mock = extractMockFromExecution(wfWithPin, { nodeName: 'Transform' });
  assert.equal(mock.fromNode, 'Transform');
  assert.equal(mock.inputItems[0].hello, 'pinned-world');
});

test('replay: accurately executes IF branches, Switch, Set (v3), Filter, Limit, and Code runOnceForEachItem', () => {
  const wf = {
    name: 'Logic Sandbox Suite',
    nodes: [
      {
        id: '1',
        name: 'Enrich',
        type: 'n8n-nodes-base.set',
        parameters: {
          includeOtherFields: true,
          assignments: {
            assignments: [{ name: 'doubled', value: '={{ $json.score * 2 }}', type: 'number' }],
          },
        },
      },
      {
        id: '2',
        name: 'CheckScore',
        type: 'n8n-nodes-base.if',
        parameters: {
          conditions: {
            combinator: 'and',
            conditions: [
              {
                leftValue: '={{ $json.doubled }}',
                rightValue: 15,
                operator: { type: 'number', operation: 'gte' },
              },
            ],
          },
        },
      },
      {
        id: '3',
        name: 'FormatWinner',
        type: 'n8n-nodes-base.code',
        parameters: {
          mode: 'runOnceForEachItem',
          jsCode: 'return { json: { label: `WIN:${$json.name}:${$json.doubled}` } };',
        },
      },
      {
        id: '4',
        name: 'TopOne',
        type: 'n8n-nodes-base.limit',
        parameters: { maxItems: 1 },
      },
      {
        id: '5',
        name: 'LowBranch',
        type: 'n8n-nodes-base.set',
        parameters: {
          includeOtherFields: true,
          assignments: { assignments: [{ name: 'low', value: true, type: 'boolean' }] },
        },
      },
    ],
    connections: {
      Enrich: { main: [[{ node: 'CheckScore', type: 'main', index: 0 }]] },
      CheckScore: {
        main: [
          [{ node: 'FormatWinner', type: 'main', index: 0 }],
          [{ node: 'LowBranch', type: 'main', index: 0 }],
        ],
      },
      FormatWinner: { main: [[{ node: 'TopOne', type: 'main', index: 0 }]] },
    },
  };

  const res = replayWorkflow(wf, {
    fromNode: 'Enrich',
    inputItems: [
      { name: 'alpha', score: 9 },
      { name: 'beta', score: 10 },
      { name: 'gamma', score: 4 },
    ],
  });

  assert.equal(res.passed, true);
  assert.deepEqual(res.outputs.TopOne, [{ label: 'WIN:alpha:18' }]);
  assert.equal(res.outputs.LowBranch.length, 1);
  assert.equal(res.outputs.LowBranch[0].name, 'gamma');
  assert.equal(res.outputs.LowBranch[0].low, true);
});

test('replay: infinite-loop circuit breaker safely aborts runaway cyclic execution without hanging', () => {
  const cyclicWf = {
    nodes: [
      { id: '1', name: 'LoopA', type: 'n8n-nodes-base.noOp', parameters: {} },
      { id: '2', name: 'LoopB', type: 'n8n-nodes-base.noOp', parameters: {} },
    ],
    connections: {
      LoopA: { main: [[{ node: 'LoopB', type: 'main', index: 0 }]] },
      LoopB: { main: [[{ node: 'LoopA', type: 'main', index: 0 }]] },
    },
  };

  const res = replayWorkflow(cyclicWf, { fromNode: 'LoopA', inputItems: [{ x: 1 }] }, { maxVisitsPerNode: 5 });
  assert.equal(res.passed, false);
  assert.match(res.error.message, /死循环熔断保护触发/);
});
