#!/usr/bin/env node
'use strict';

const { runCli } = require('../src/cli');

const result = runCli(process.argv.slice(2));
if (result && typeof result.then === 'function') {
  result
    .then((code) => {
      process.exitCode = typeof code === 'number' ? code : 0;
    })
    .catch((err) => {
      console.error(err && err.message ? err.message : String(err));
      process.exitCode = 1;
    });
} else {
  process.exitCode = result;
}
