'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { tracingEnabled, traceRun } = require('../src/tracing');

test('tracing off by default, no fetch attempted', async () => {
  assert.equal(tracingEnabled({}), false);
  let called = false;
  const ok = await traceRun({ name: 'x', startTime: new Date(), endTime: new Date() }, {}, async () => { called = true; });
  assert.equal(ok, false); assert.equal(called, false);
});

test('tracing posts metadata-only run when enabled', async () => {
  let sent;
  const env = { LANGSMITH_TRACING: 'true', LANGSMITH_API_KEY: 'test-key', LANGSMITH_PROJECT: 'n8n-xray' };
  const ok = await traceRun(
    { name: 'n8n-xray.lint', inputs: { command: 'lint' }, outputs: { exit_code: 0 }, startTime: new Date(), endTime: new Date() },
    env, async (url, opts) => { sent = { url, opts }; return { ok: true }; });
  assert.equal(ok, true);
  assert.equal(sent.url, 'https://api.smith.langchain.com/runs');
  const body = JSON.parse(sent.opts.body);
  assert.equal(body.session_name, 'n8n-xray');
  assert.deepEqual(body.inputs, { command: 'lint' });
});
