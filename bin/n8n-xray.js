#!/usr/bin/env node
'use strict';

const { runCli } = require('../src/cli');
const { traceRun } = require('../src/tracing');

const startTime = new Date();
const command = process.argv[2] || 'help';

function report(exitCode, error) {
  // Fire-and-forget; no-op unless LANGSMITH_TRACING=true with an API key.
  traceRun({
    name: `n8n-xray.${command}`,
    inputs: { command },
    outputs: { exit_code: exitCode },
    error, startTime, endTime: new Date(),
  }).catch(() => {});
}

const result = runCli(process.argv.slice(2));
if (result && typeof result.then === 'function') {
  result
    .then((code) => {
      process.exitCode = typeof code === 'number' ? code : 0;
      report(process.exitCode);
    })
    .catch((err) => {
      console.error(err && err.message ? err.message : String(err));
      process.exitCode = 1;
      report(1, err);
    });
} else {
  process.exitCode = result;
  report(result);
}
