'use strict';

const { diffWorkflows, buildDiffMermaid, formatDiffReport } = require('./diff');
const {
  lintWorkflow,
  sanitizeWorkflow,
  isLikelyPlaintextSecretValue,
  isN8nWorkflowObject,
  scanDirectory,
  formatLintReport,
  formatDirectoryLintReport,
  formatGithubAnnotations,
} = require('./lint');
const { replayWorkflow, replayWorkflowAsync, extractMockFromExecution, formatReplayReport } = require('./replay');
const { generatePrReport, truncateReport } = require('./prReport');
const { runDemo, formatDemoReport } = require('./demo');
const { initRepository, formatInitReport } = require('./init');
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
  formatDiffReport,
  lintWorkflow,
  sanitizeWorkflow,
  isLikelyPlaintextSecretValue,
  isN8nWorkflowObject,
  scanDirectory,
  formatLintReport,
  formatDirectoryLintReport,
  formatGithubAnnotations,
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
