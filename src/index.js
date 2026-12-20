'use strict';

const { diffWorkflows, buildDiffMermaid, buildUnifiedLineDiff, formatDiffReport } = require('./diff');
const {
  lintWorkflow,
  sanitizeWorkflow,
  isLikelyPlaintextSecretValue,
  isN8nWorkflowObject,
  scanDirectory,
  formatLintReport,
  formatDirectoryLintReport,
  formatGithubAnnotations,
  formatSarifReport,
} = require('./lint');
const { replayWorkflow, replayWorkflowAsync, extractMockFromExecution, formatReplayReport } = require('./replay');
const { generatePrReport, truncateReport } = require('./prReport');
const { runDemo, formatDemoReport } = require('./demo');
const { initRepository, formatInitReport } = require('./init');
const {
  loadConfig,
  parseNodeIgnoreDirectives,
  matchesIgnorePatterns,
  isAllowlistedValue,
} = require('./config');
const {
  pullWorkflowsFromN8n,
  fetchExecutionFromN8n,
  sanitizeWorkflowFilename,
} = require('./n8nApi');
const {
  buildWorkflowTopologySvg,
  renderDiffHtmlReport,
  renderLintHtmlReport,
  renderDirectoryHtmlReport,
  renderReplayHtmlReport,
  renderPrHtmlReport,
  renderDemoHtmlReport,
  renderHtmlReport,
} = require('./htmlReport');
const { buildWorkflowGraph } = require('./utils/graph');
const { resolveLang, escapeHtml } = require('./utils/helpers');

module.exports = {
  diffWorkflows,
  buildDiffMermaid,
  buildUnifiedLineDiff,
  formatDiffReport,
  lintWorkflow,
  sanitizeWorkflow,
  isLikelyPlaintextSecretValue,
  isN8nWorkflowObject,
  scanDirectory,
  formatLintReport,
  formatDirectoryLintReport,
  formatGithubAnnotations,
  formatSarifReport,
  replayWorkflow,
  replayWorkflowAsync,
  extractMockFromExecution,
  formatReplayReport,
  generatePrReport,
  truncateReport,
  runDemo,
  formatDemoReport,
  initRepository,
  formatInitReport,
  loadConfig,
  parseNodeIgnoreDirectives,
  matchesIgnorePatterns,
  isAllowlistedValue,
  pullWorkflowsFromN8n,
  fetchExecutionFromN8n,
  sanitizeWorkflowFilename,
  buildWorkflowTopologySvg,
  renderDiffHtmlReport,
  renderLintHtmlReport,
  renderDirectoryHtmlReport,
  renderReplayHtmlReport,
  renderPrHtmlReport,
  renderDemoHtmlReport,
  renderHtmlReport,
  buildWorkflowGraph,
  resolveLang,
  escapeHtml,
};
