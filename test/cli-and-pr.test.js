'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runCli } = require('../src/cli');

const ROOT_DIR = path.join(__dirname, '..');
const BIN_PATH = path.join(ROOT_DIR, 'bin', 'n8n-xray.js');
const EXAMPLES_DIR = path.join(ROOT_DIR, 'examples');

test('pr-report: clean v1 -> v2-clean generates passing banner, Mermaid diagram, and returns exit code 0', () => {
  const out = [];
  const code = runCli(
    [
      'pr-report',
      path.join(EXAMPLES_DIR, 'workflow-v1.json'),
      path.join(EXAMPLES_DIR, 'workflow-v2-clean.json'),
    ],
    { stdout: (m) => out.push(m), stderr: (m) => out.push(m) }
  );

  const md = out.join('\n');
  assert.equal(code, 0);
  assert.match(md, /✅ 安全检查通过，允许合入/);
  assert.match(md, /```mermaid\nflowchart LR/);
  assert.match(md, /判断阈值从 0\.7 改为 0\.85/);
});

test('pr-report: buggy v1 -> v2-buggy generates blocking banner, security table, and returns exit code 1', () => {
  const out = [];
  const code = runCli(
    [
      'pr-report',
      path.join(EXAMPLES_DIR, 'workflow-v1.json'),
      path.join(EXAMPLES_DIR, 'workflow-v2-buggy.json'),
    ],
    { stdout: (m) => out.push(m), stderr: (m) => out.push(m) }
  );

  const md = out.join('\n');
  assert.equal(code, 1);
  assert.match(md, /❌ 检出 \d+ 项高危隐患，已拦截上线/);
  assert.match(md, /`SEC001`/);
  assert.match(md, /`REF001`/);
  assert.match(md, /`LOOP001`/);
});

test('pr-report: --new-only mode works for newly added single workflow JSON', () => {
  const out = [];
  const code = runCli(
    ['pr-report', '--new-only', path.join(EXAMPLES_DIR, 'workflow-v2-clean.json')],
    { stdout: (m) => out.push(m), stderr: (m) => out.push(m) }
  );

  const md = out.join('\n');
  assert.equal(code, 0);
  assert.match(md, /新增工作流/);
  assert.match(md, /```mermaid/);
});

test('CLI E2E binary: spawns bin/n8n-xray.js subprocess and verifies exit codes, JSON output, and GitHub annotations', () => {
  const cleanCheck = spawnSync(
    process.execPath,
    [BIN_PATH, 'check', path.join(EXAMPLES_DIR, 'workflow-v2-clean.json'), '--format', 'json'],
    { encoding: 'utf8' }
  );
  assert.equal(cleanCheck.status, 0);
  const parsedClean = JSON.parse(cleanCheck.stdout);
  assert.equal(parsedClean.passed, true);

  const buggyCheck = spawnSync(
    process.execPath,
    [BIN_PATH, 'lint', path.join(EXAMPLES_DIR, 'workflow-v2-buggy.json'), '--github-annotations', '--no-color'],
    { encoding: 'utf8' }
  );
  assert.equal(buggyCheck.status, 1);
  assert.match(buggyCheck.stdout, /::error file=/);

  const replayClean = spawnSync(
    process.execPath,
    [
      BIN_PATH,
      'test',
      path.join(EXAMPLES_DIR, 'workflow-v2-clean.json'),
      '--mock',
      path.join(EXAMPLES_DIR, 'mock-step10.json'),
      '--format',
      'json',
    ],
    { encoding: 'utf8' }
  );
  assert.equal(replayClean.status, 0);
  const parsedReplay = JSON.parse(replayClean.stdout);
  assert.equal(parsedReplay.passed, true);
  assert.equal(parsedReplay.interceptedSideEffects.length, 2);
});

test('CLI error handling: unknown subcommand or missing file returns exit code 1 cleanly', () => {
  const logs = [];
  const code1 = runCli(['unknown-cmd'], { stdout: (m) => logs.push(m), stderr: (m) => logs.push(m) });
  assert.equal(code1, 1);
  assert.match(logs.join('\n'), /未知子命令/);

  const logs2 = [];
  const code2 = runCli(['check', 'non-existent-file.json'], {
    stdout: (m) => logs2.push(m),
    stderr: (m) => logs2.push(m),
  });
  assert.equal(code2, 1);
  assert.match(logs2.join('\n'), /文件不存在/);
});
