'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readJsonFile } = require('../src/utils/helpers');
const { lintWorkflow, sanitizeWorkflow } = require('../src/lint');
const { runCli } = require('../src/cli');

const EXAMPLES_DIR = path.join(__dirname, '..', 'examples');

test('sanitize: scrubbing workflow-v2-buggy eliminates all SEC001 leaks, clears pinData, and masks credential IDs', () => {
  const buggyWf = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v2-buggy.json'));
  const beforeLint = lintWorkflow(buggyWf);
  assert.ok(beforeLint.findings.filter((f) => f.ruleId === 'SEC001').length >= 4);

  const { sanitizedWorkflow, stats } = sanitizeWorkflow(buggyWf);
  assert.ok(stats.secretsRedacted >= 4);
  assert.ok(stats.credentialsScrubbed >= 2);
  assert.equal(stats.pinDataCleared, true);
  assert.deepEqual(sanitizedWorkflow.pinData, {});

  // Verify credential IDs are scrubbed while preserving credential types
  const aiScoringNode = sanitizedWorkflow.nodes.find((n) => n.name === 'AI 质量打分');
  assert.equal(aiScoringNode.credentials.openAiApi.id, '<YOUR_CREDENTIAL_ID>');

  // Re-run lintWorkflow to verify SEC001 count drops to 0!
  const afterLint = lintWorkflow(sanitizedWorkflow);
  const remainingSec = afterLint.findings.filter((f) => f.ruleId === 'SEC001');
  assert.equal(remainingSec.length, 0);
});

test('sanitize: redacts secrets and PII inside Code node jsCode without breaking JS syntax with leading "="', () => {
  const wf = {
    nodes: [
      {
        id: '1',
        name: 'CodeSecret',
        type: 'n8n-nodes-base.code',
        parameters: {
          jsCode:
            'const token = "sk-proj-1234567890abcdefghijklmnop";\nconst phone = "13987654321";\nreturn [{ json: { ok: true } }];',
        },
      },
    ],
    connections: {},
  };

  const { sanitizedWorkflow, stats } = sanitizeWorkflow(wf);
  const cleanCode = sanitizedWorkflow.nodes[0].parameters.jsCode;
  assert.equal(cleanCode.startsWith('='), false);
  assert.equal(cleanCode.includes('sk-proj-'), false);
  assert.equal(cleanCode.includes('13987654321'), false);
  assert.ok(cleanCode.includes('<YOUR_API_KEY>'));
  assert.ok(cleanCode.includes('<REDACTED_PHONE>'));
  assert.equal(stats.secretsRedacted, 1);
  assert.equal(stats.piiRedacted, 1);
});

test('sanitize: preserves node count and connection topology for direct n8n import', () => {
  const buggyWf = readJsonFile(path.join(EXAMPLES_DIR, 'workflow-v2-buggy.json'));
  const { sanitizedWorkflow } = sanitizeWorkflow(buggyWf);

  assert.equal(sanitizedWorkflow.nodes.length, buggyWf.nodes.length);
  assert.deepEqual(Object.keys(sanitizedWorkflow.connections), Object.keys(buggyWf.connections));
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(sanitizedWorkflow)));
});

test('sanitize CLI: check --sanitize writes sanitized output file and clears SEC001 on re-check', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'n8n-xray-sanitize-'));
  const outPath = path.join(tmpDir, 'clean-template.json');
  const buggyPath = path.join(EXAMPLES_DIR, 'workflow-v2-buggy.json');

  try {
    const logs = [];
    runCli(['sanitize', buggyPath, '-o', outPath, '--no-color'], {
      stdout: (m) => logs.push(m),
      stderr: (m) => logs.push(m),
    });

    assert.equal(fs.existsSync(outPath), true);
    const reRead = readJsonFile(outPath);
    const reLint = lintWorkflow(reRead);
    assert.equal(reLint.findings.filter((f) => f.ruleId === 'SEC001').length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
