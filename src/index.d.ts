export type XrayLang = 'zh' | 'en';
export type ReportFormat = 'text' | 'markdown' | 'json' | 'html' | 'sarif';
export type RuleSeverityOverride = 'off' | 'warn' | 'warning' | 'error';

export interface CustomSecretRule {
  name?: string;
  pattern: string;
  flags?: string;
}

export interface XrayConfig {
  configPath?: string | null;
  lang?: XrayLang;
  strict?: boolean;
  rules?: Record<string, RuleSeverityOverride>;
  ignore?: string[];
  customSecrets?: CustomSecretRule[];
  allowlist?: Array<string | RegExp>;
}

export interface NodeIgnoreDirectives {
  ignoreAll: boolean;
  ignoredRules: Set<string>;
}

export interface CodeDiffEntry {
  field: string;
  unifiedDiff: string;
}

export interface N8nNode {
  id?: string;
  name: string;
  type: string;
  typeVersion?: number;
  position?: [number, number];
  disabled?: boolean;
  parameters?: Record<string, unknown>;
  credentials?: Record<string, { id?: string; name?: string }>;
  webhookId?: string;
  onError?: string;
  continueOnFail?: boolean;
  retryOnFail?: boolean;
  maxTries?: number;
  [key: string]: unknown;
}

export interface N8nConnectionTarget {
  node: string;
  type?: string;
  index?: number;
}

export interface N8nWorkflow {
  id?: string;
  name?: string;
  active?: boolean;
  nodes: N8nNode[];
  connections?: Record<string, Record<string, N8nConnectionTarget[][]>>;
  settings?: Record<string, unknown>;
  pinData?: Record<string, unknown>;
  staticData?: Record<string, unknown> | null;
  meta?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface DiffNoiseSummary {
  movedNodes: Array<{ name: string; from: number[]; to: number[] }>;
  topLevelMetaChanges: string[];
  stickyNoteChanges: number;
  totalFilteredCount: number;
}

export interface DiffFieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

export interface DiffModifiedNode {
  name: string;
  oldName?: string;
  type: string;
  aiHosts?: string[];
  summaries: string[];
  fieldChanges: DiffFieldChange[];
  codeDiffs?: CodeDiffEntry[];
}

export interface DiffEdge {
  key: string;
  from: string;
  to: string;
  connType: string;
  outputIndex: number;
  inputIndex: number;
}

export interface DiffOptions {
  lang?: XrayLang;
}

export interface DiffResult {
  hasLogicChanges: boolean;
  logicChangeCount: number;
  overview: string;
  humanSummaries: string[];
  noise: DiffNoiseSummary;
  addedNodes: Array<{ name: string; id?: string; type: string }>;
  removedNodes: Array<{ name: string; id?: string; type: string }>;
  modifiedNodes: DiffModifiedNode[];
  unchangedNodes: Array<{ name: string; type: string }>;
  addedConnections: DiffEdge[];
  removedConnections: DiffEdge[];
  settingsSummaries: string[];
  mermaid: string;
}

export interface FormatDiffOptions {
  format?: ReportFormat;
  color?: boolean;
  lang?: XrayLang;
  oldWf?: N8nWorkflow;
  newWf?: N8nWorkflow;
}

export type LintRuleId = 'SEC001' | 'REF001' | 'REF002' | 'LOOP001' | 'LOOP002' | 'REL001' | 'REL002';

export interface LintFinding {
  ruleId: LintRuleId | string;
  severity: 'error' | 'warning';
  nodeName: string;
  path: string;
  message: string;
  suggestion: string;
}

export interface LintOptions {
  strict?: boolean;
  lang?: XrayLang;
  config?: XrayConfig;
}

export interface SanitizeOptions {
  config?: XrayConfig;
}

export interface LintResult {
  passed: boolean;
  strict: boolean;
  workflowName: string;
  nodeCount: number;
  errorCount: number;
  warningCount: number;
  findings: LintFinding[];
}

export interface SanitizeStats {
  secretsRedacted: number;
  webhooksRedacted: number;
  piiRedacted: number;
  credentialsScrubbed: number;
  pinDataCleared: boolean;
  staticDataCleared: boolean;
}

export interface SanitizeResult {
  sanitizedWorkflow: N8nWorkflow;
  stats: SanitizeStats;
}

export interface SanitizeSummary {
  outputPath: string;
  stats: SanitizeStats;
}

export interface FormatLintOptions {
  format?: ReportFormat;
  color?: boolean;
  sanitizeSummary?: SanitizeSummary | null;
  lang?: XrayLang;
  workflow?: N8nWorkflow;
  targetPath?: string;
}

export interface SarifReportOptions {
  targetPath?: string;
  version?: string;
}

export interface PullWorkflowsOptions {
  baseUrl?: string;
  apiKey?: string;
  outDir?: string;
  activeOnly?: boolean;
  limit?: number;
  fetchImpl?: typeof fetch;
  lang?: XrayLang;
}

export interface PulledWorkflowFile {
  id: string | null;
  name: string;
  active: boolean;
  nodeCount: number;
  fileName: string;
  filePath: string;
}

export interface PullWorkflowsResult {
  baseUrl: string;
  outDir: string;
  activeOnly: boolean;
  pagesFetched: number;
  count: number;
  files: PulledWorkflowFile[];
}

export interface FetchExecutionOptions {
  baseUrl?: string;
  apiKey?: string;
  executionId: string | number;
  fetchImpl?: typeof fetch;
  lang?: XrayLang;
}

export interface DirectoryFileResult {
  filePath: string;
  relativePath: string;
  workflowName: string;
  nodeCount: number;
  passed: boolean;
  errorCount: number;
  warningCount: number;
  findings: LintFinding[];
}

export interface DirectoryScanResult {
  passed: boolean;
  strict: boolean;
  directory: string;
  totalWorkflows: number;
  passedCount: number;
  failedCount: number;
  totalErrors: number;
  totalWarnings: number;
  skippedFiles: string[];
  results: DirectoryFileResult[];
}

export interface ReplayAssertions {
  expectSuccess?: boolean;
  expectErrorContains?: string;
  expectExecutedNodes?: string[];
  expectSkippedNodes?: string[];
  expectInterceptedNodes?: string[];
  expectNodeOutput?: Record<string, Record<string, unknown>>;
  expectInterceptedPayload?: Record<string, string | Record<string, unknown>>;
}

export interface ReplayMockPack {
  description?: string;
  fromNode?: string;
  now?: string;
  env?: Record<string, string>;
  staticData?: Record<string, unknown>;
  inputItems?: unknown[];
  nodeOutputs?: Record<string, unknown[]>;
  mockResponses?: Record<string, unknown[]>;
  allowLocalNodes?: string[];
  assertions?: ReplayAssertions;
}

export interface ReplayOptions {
  fromNode?: string;
  maxSteps?: number;
  maxVisitsPerNode?: number;
  lang?: XrayLang;
}

export interface ExecutedNodeTrace {
  nodeName: string;
  nodeType: string;
  mode: 'executed' | 'intercepted' | 'recovered_error';
  inputCount: number;
  outputCount: number;
  branchSummary?: string;
  logs?: string[];
  warning?: string;
  outputPreview: unknown[];
}

export interface InterceptedSideEffect {
  nodeName: string;
  nodeType: string;
  itemCount: number;
  renderedPayloads: unknown[];
}

export interface ReplayAssertionResult {
  name: string;
  passed: boolean;
  message: string;
}

export interface ReplayErrorInfo {
  nodeName: string;
  nodeType?: string;
  message: string;
  hint?: string;
  stack?: string;
  inputSnapshot?: unknown[];
}

export interface ReplayResult {
  passed: boolean;
  executionSuccess: boolean;
  workflowName?: string;
  fromNode: string;
  skippedUpstreamCount: number;
  skippedUpstreamNodes?: string[];
  executedNodes: ExecutedNodeTrace[];
  interceptedSideEffects: InterceptedSideEffect[];
  assertionResults: ReplayAssertionResult[];
  error: ReplayErrorInfo | null;
  outputs?: Record<string, unknown[]>;
  staticData?: Record<string, unknown>;
}

export interface FormatReplayOptions {
  format?: ReportFormat;
  color?: boolean;
  lang?: XrayLang;
  workflow?: N8nWorkflow;
}

export interface ExtractMockOptions {
  nodeName?: string;
  lang?: XrayLang;
}

export interface PrReportOptions {
  oldWf?: N8nWorkflow | null;
  newWf: N8nWorkflow;
  newOnly?: boolean;
  oldPath?: string;
  /** Optional display label overriding `oldPath` in report output (does not affect file reading). */
  oldLabel?: string;
  newPath?: string;
  strict?: boolean;
  lang?: XrayLang;
  format?: 'markdown' | 'html' | 'json';
}

export interface TruncateReportOptions {
  max?: number;
  maxBytes?: number;
  lang?: XrayLang;
}

export interface PrReportResult {
  passed: boolean;
  errorCount: number;
  warningCount: number;
  markdown: string;
  html?: string;
  diffResult: DiffResult | null;
  lintResult: LintResult;
}

export interface DemoData {
  version: string;
  lang: XrayLang;
  diffResult: DiffResult;
  buggyLint: LintResult;
  buggyReplay: ReplayResult;
  cleanReplay: ReplayResult;
  v1: N8nWorkflow;
  v2Clean: N8nWorkflow;
  v2Buggy: N8nWorkflow;
}

export interface InitOptions {
  dir?: string;
  workflowsDir?: string;
  hooksOnly?: boolean;
  ciOnly?: boolean;
  force?: boolean;
  lang?: XrayLang;
}

export interface InitResult {
  targetDir: string;
  workflowsDir: string;
  hookStatus: 'created' | 'updated' | 'appended' | 'no_git_dir' | 'skipped';
  hookPath: string | null;
  ciStatus: 'created' | 'overwritten' | 'skipped_existing' | 'skipped';
  ciPath: string | null;
}

export interface TopologyNodeSpec {
  name: string;
  type?: string;
  status?: 'added' | 'modified' | 'removed' | 'error' | 'intercepted' | 'ai_subnode' | 'executed' | 'skipped' | 'unchanged';
  badge?: string;
  subtitle?: string;
}

export interface TopologyEdgeSpec {
  from: string;
  to: string;
  connType?: string;
  outputIndex?: number;
  inputIndex?: number;
  status?: 'added' | 'removed' | 'unchanged';
  label?: string;
}

export interface WorkflowGraph {
  nodes: N8nNode[];
  nodesByName: Map<string, N8nNode>;
  nodesById: Map<string, N8nNode>;
  edges: Array<{
    from: string;
    to: string;
    connectionType: string;
    outputIndex: number;
    inputIndex: number;
  }>;
  mainOutgoing: Map<string, Array<{ from: string; to: string; outputIndex: number; inputIndex: number }>>;
  mainIncoming: Map<string, Array<{ from: string; to: string; outputIndex: number; inputIndex: number }>>;
  allConnectedNames: Set<string>;
  getAncestors(nodeName: string): Set<string>;
  getDescendants(nodeName: string): Set<string>;
  findCycles(options?: { maxCycles?: number; maxSteps?: number }): string[][];
  computeTerminationMap(): Map<string, boolean>;
  findOrphanNodes(): N8nNode[];
}

export function diffWorkflows(oldWf: N8nWorkflow, newWf: N8nWorkflow, options?: DiffOptions): DiffResult;
export function buildDiffMermaid(spec: Record<string, unknown>, options?: DiffOptions): string;
export function buildUnifiedLineDiff(
  oldText: string,
  newText: string,
  options?: { contextLines?: number; maxLines?: number }
): string;
export function formatDiffReport(diffResult: DiffResult, options?: FormatDiffOptions): string;

export function lintWorkflow(workflow: N8nWorkflow, options?: LintOptions): LintResult;
export function sanitizeWorkflow(workflow: N8nWorkflow, options?: SanitizeOptions): SanitizeResult;
export function isLikelyPlaintextSecretValue(val: unknown): boolean;
export function isN8nWorkflowObject(obj: unknown): obj is N8nWorkflow;
export function scanDirectory(dirPath: string, options?: LintOptions): DirectoryScanResult;
export function formatLintReport(lintResult: LintResult, options?: FormatLintOptions): string;
export function formatDirectoryLintReport(
  scanResult: DirectoryScanResult,
  options?: { format?: ReportFormat; color?: boolean; lang?: XrayLang }
): string;
export function formatGithubAnnotations(
  lintResult: Pick<LintResult, 'findings'>,
  filePath?: string,
  options?: { lang?: XrayLang }
): string;
export function formatSarifReport(
  lintOrDirResult: LintResult | DirectoryScanResult,
  options?: SarifReportOptions
): string;

export function loadConfig(
  startDir?: string,
  explicitConfigPath?: string | null,
  options?: { lang?: XrayLang }
): XrayConfig;
export function parseNodeIgnoreDirectives(notes?: string): NodeIgnoreDirectives;
export function matchesIgnorePatterns(relativePath: string, ignorePatterns?: string[]): boolean;
export function isAllowlistedValue(value: unknown, allowlist?: Array<string | RegExp>): boolean;

export function pullWorkflowsFromN8n(options?: PullWorkflowsOptions): Promise<PullWorkflowsResult>;
export function fetchExecutionFromN8n(options: FetchExecutionOptions): Promise<Record<string, unknown>>;
export function sanitizeWorkflowFilename(name?: string, fallbackId?: string): string;

export function replayWorkflow(
  workflow: N8nWorkflow,
  mockPack?: ReplayMockPack,
  options?: ReplayOptions
): ReplayResult;
export function replayWorkflowAsync(
  workflow: N8nWorkflow,
  mockPack?: ReplayMockPack,
  options?: ReplayOptions
): Promise<ReplayResult>;
export function extractMockFromExecution(sourceJson: Record<string, unknown>, options?: ExtractMockOptions): ReplayMockPack;
export function formatReplayReport(result: ReplayResult, options?: FormatReplayOptions): string;

export function generatePrReport(options: PrReportOptions): PrReportResult;
export function truncateReport(markdown: string, options?: TruncateReportOptions): string;

export function runDemo(options?: { lang?: XrayLang }): DemoData;
export function formatDemoReport(
  demoData: DemoData,
  options?: { format?: ReportFormat; color?: boolean; lang?: XrayLang; savedHtmlPath?: string | null }
): string;

export function initRepository(options?: InitOptions): InitResult;
export function formatInitReport(initResult: InitResult, options?: { color?: boolean; lang?: XrayLang }): string;

export function buildWorkflowTopologySvg(options: {
  nodes: TopologyNodeSpec[];
  edges?: TopologyEdgeSpec[];
  lang?: XrayLang;
  idPrefix?: string;
}): string;
export function renderDiffHtmlReport(diffResult: DiffResult, options?: { oldWf?: N8nWorkflow; newWf?: N8nWorkflow; lang?: XrayLang }): string;
export function renderLintHtmlReport(lintResult: LintResult, options?: { workflow?: N8nWorkflow; sanitizeSummary?: SanitizeSummary | null; lang?: XrayLang }): string;
export function renderDirectoryHtmlReport(scanResult: DirectoryScanResult, options?: { workflowsByPath?: Map<string, N8nWorkflow>; lang?: XrayLang }): string;
export function renderReplayHtmlReport(replayResult: ReplayResult, options?: { workflow?: N8nWorkflow; lang?: XrayLang }): string;
export function renderPrHtmlReport(prReport: PrReportResult, options?: { oldWf?: N8nWorkflow; newWf?: N8nWorkflow; lang?: XrayLang }): string;
export function renderDemoHtmlReport(demoData: DemoData, options?: { lang?: XrayLang }): string;
export function renderHtmlReport(
  kind: 'diff' | 'lint' | 'check' | 'directory' | 'replay' | 'test' | 'pr-report' | 'demo',
  payload: unknown,
  options?: Record<string, unknown>
): string;

export function buildWorkflowGraph(workflow: N8nWorkflow): WorkflowGraph;
export function resolveLang(lang?: string): XrayLang;
export function escapeHtml(val: unknown): string;
