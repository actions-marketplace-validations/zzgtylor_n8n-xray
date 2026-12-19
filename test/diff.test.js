'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readJsonFile, deepClone } = require('../src/utils/helpers');
const { diffWorkflows, formatDiffReport } = require('../src/diff');

const EXAMPLES_DIR = path.join(__dirname, '..', 'examples');

test('diff: pure UI/canvas coordinate & metadata noise produces 0 logic changes', () => {
  const v1 = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v1.json'));
  const noisyCopy = deepClone(v1);

  noisyCopy.updatedAt = '2026-12-18T00:00:00.000Z';
  noisyCopy.versionId = 'v-noisy-999';
  noisyCopy.meta = { instanceId: 'another-instance', zoom: 1.25 };
  noisyCopy.pinData = { 抓新闻: [{ json: { debug: 1 } }] };
  noisyCopy.nodes[1].position = [999, 888];
  noisyCopy.nodes[4].position = [1234, 567];
  noisyCopy.nodes[0].parameters.content = 'Updated sticky note text only';

  const res = diffWorkflows(v1, noisyCopy);
  assert.equal(res.hasLogicChanges, false);
  assert.equal(res.logicChangeCount, 0);
  assert.equal(res.noise.movedNodes.length, 2);
  assert.ok(res.noise.totalFilteredCount >= 6);
  assert.match(res.overview, /未检测到任何业务逻辑变更/);
});

test('diff: 12-node v1 vs v2-clean extracts exact 2 logic changes & filters 3 moved nodes', () => {
  const v1 = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v1.json'));
  const v2Clean = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v2-clean.json'));

  const res = diffWorkflows(v1, v2Clean);
  assert.equal(res.hasLogicChanges, true);
  assert.equal(res.logicChangeCount, 2);
  assert.equal(res.noise.movedNodes.length, 3);
  assert.equal(res.modifiedNodes.length, 2);
  assert.equal(res.unchangedNodes.length, 10);

  const combined = res.humanSummaries.join(' | ');
  assert.match(combined, /\[IF 判断\].*0\.7.*0\.85/);
  assert.match(combined, /\[生成文案\].*Prompt.*严格限制在140字以内/);
});

test('diff: detects node rename by id alignment without false connection diff spam', () => {
  const oldWf = {
    nodes: [
      { id: '1', name: '抓新闻', type: 'n8n-nodes-base.httpRequest', position: [0, 0], parameters: {} },
      { id: '2', name: '清洗', type: 'n8n-nodes-base.code', position: [200, 0], parameters: { jsCode: 'return items;' } },
    ],
    connections: {
      抓新闻: { main: [[{ node: '清洗', type: 'main', index: 0 }]] },
    },
  };
  const newWf = {
    nodes: [
      { id: '1', name: '抓取资讯', type: 'n8n-nodes-base.httpRequest', position: [50, 20], parameters: {} },
      { id: '2', name: '清洗', type: 'n8n-nodes-base.code', position: [200, 0], parameters: { jsCode: 'return items;' } },
    ],
    connections: {
      抓取资讯: { main: [[{ node: '清洗', type: 'main', index: 0 }]] },
    },
  };

  const res = diffWorkflows(oldWf, newWf);
  assert.equal(res.addedNodes.length, 0);
  assert.equal(res.removedNodes.length, 0);
  assert.equal(res.addedConnections.length, 0);
  assert.equal(res.removedConnections.length, 0);
  assert.equal(res.modifiedNodes.length, 1);
  assert.match(res.humanSummaries[0], /节点重命名：\[抓新闻\] -> \[抓取资讯\]/);
});

test('diff: detects added/removed nodes, disabled toggle, and connection topology changes', () => {
  const oldWf = {
    nodes: [
      { id: 'a', name: 'Start', type: 'n8n-nodes-base.manualTrigger', parameters: {} },
      { id: 'b', name: 'OldStep', type: 'n8n-nodes-base.noOp', parameters: {} },
    ],
    connections: {
      Start: { main: [[{ node: 'OldStep', type: 'main', index: 0 }]] },
    },
  };
  const newWf = {
    nodes: [
      { id: 'a', name: 'Start', type: 'n8n-nodes-base.manualTrigger', disabled: true, parameters: {} },
      { id: 'c', name: 'NewStep', type: 'n8n-nodes-base.noOp', parameters: {} },
    ],
    connections: {
      Start: { main: [[{ node: 'NewStep', type: 'main', index: 0 }]] },
    },
  };

  const res = diffWorkflows(oldWf, newWf);
  assert.equal(res.addedNodes.length, 1);
  assert.equal(res.addedNodes[0].name, 'NewStep');
  assert.equal(res.removedNodes.length, 1);
  assert.equal(res.removedNodes[0].name, 'OldStep');
  assert.equal(res.addedConnections.length, 1);
  assert.equal(res.removedConnections.length, 1);
  assert.ok(res.humanSummaries.some((s) => s.includes('已禁用')));
});

test('diff: supports IF v1 conditions.number threshold summary and Code script line summary', () => {
  const oldWf = {
    nodes: [
      {
        id: 'if1',
        name: '老版IF',
        type: 'n8n-nodes-base.if',
        typeVersion: 1,
        parameters: {
          conditions: { number: [{ value1: '={{ $json.count }}', operation: 'larger', value2: 10 }] },
        },
      },
      {
        id: 'code1',
        name: '脚本处理',
        type: 'n8n-nodes-base.code',
        parameters: { jsCode: 'const a = 1;\nreturn [{ json: { a } }];' },
      },
    ],
    connections: {},
  };
  const newWf = deepClone(oldWf);
  newWf.nodes[0].parameters.conditions.number[0].value2 = 25;
  newWf.nodes[1].parameters.jsCode = 'const a = 1;\nconst b = 2;\nreturn [{ json: { a, b } }];';

  const res = diffWorkflows(oldWf, newWf);
  const text = res.humanSummaries.join('\n');
  assert.match(text, /\[老版IF\] 节点的判断阈值从 10 改为 25/);
  assert.match(text, /\[脚本处理\] 节点的 Code 脚本发生修改/);
});

test('diff: markdown format outputs valid Mermaid flowchart LR with quoted parentheses labels', () => {
  const v1 = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v1.json'));
  const v2Clean = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v2-clean.json'));
  const res = diffWorkflows(v1, v2Clean);
  const md = formatDiffReport(res, { format: 'markdown' });

  assert.match(md, /```mermaid\nflowchart LR/);
  assert.match(md, /\["发布到 X \(Twitter\)"\]/);
  assert.match(md, /\["\[~\] IF 判断"\]:::modified/);
});
