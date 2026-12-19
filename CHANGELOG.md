# Changelog

All notable changes to **`n8n-xray`** are documented in this file.

## [2.0.2] - 2026-12-19

### Fixed (Real-World GitHub Action PR Comment Hardening)
- **Clean Baseline Labels in PR Diff Comments (`src/prReport.js`, `src/cli.js`, `action.yml`, `src/index.d.ts`)**:
  - Added `--old-label <text>` (`--old-label=<text>`) to `n8n-xray pr-report` (and `oldLabel?: string` to `generatePrReport`) so CI runners comparing against temporary `git show` snapshots display meaningful repository paths instead of raw `mktemp` paths (`/tmp/tmp.xxx`).
  - Added system temporary-directory detection fallback (`isSystemTempPath`) covering `/tmp/`, `/var/folders/`, `/private/var/`, `/private/tmp/`, `C:\Users\...\AppData\Local\Temp\`, `/tmp/tmp.`, and `\Temp\` to suppress meaningless `vs <temp>` segments automatically.
  - Updated `action.yml` (and `n8n-xray init` workflow template) to pass `--old-label "$old_repo_path"`. In `generatePrReport`, same-path updates (`oldLabel === newPath`) omit redundant `X vs X` and display `（对比 base 分支版本）` / `(compared with the base branch version)`, while `git mv` renames (`oldLabel !== newPath`) clearly display `vs \`<old_repo_path>\``.
- **GitHub 65,536-Char PR Comment Limit Protection & Step Summary Backup (`src/prReport.js`, `src/cli.js`, `src/index.js`, `src/index.d.ts`, `action.yml`)**:
  - Added `n8n-xray truncate-report <in.md> --max <chars> [--lang zh|en] [-o <out.md>]` CLI subcommand and exported `truncateReport(markdown, { max, maxBytes, lang })` programmatic API.
  - Truncates oversized multi-workflow PR reports strictly on whole-line boundaries, auto-closes unclosed fenced code blocks (such as ```` ```mermaid ````), preserves whole Markdown table rows without leaving broken half-headers, and appends a bilingual remediation notice.
  - Updated `action.yml` to cap PR comment files at `60000` chars/bytes, archive the complete untruncated report to `${REPORT_FILE%.md}.full.md` (and Action logs), and publish the full report to `GITHUB_STEP_SUMMARY` (line-truncated safely at `900000` bytes if exceeding GitHub's 1 MiB step summary limit).

---

## [2.0.1] - 2026-12-19

### Fixed (Real-World 30-Workflow Stress-Test Hardening)
- **SEC001 Placeholder Recognition (`src/lint.js`)**: Eliminated false positives on template-author placeholders prefixed with n8n's `=` expression marker or wrapped in delimiters (e.g. `=YOUR_API_KEY_HERE`, `<your-api-key>`, `{{YOUR_TOKEN}}`, `REPLACE_ME`, `CHANGE_ME`, `xxx`, `***`, `TODO`, `INSERT_KEY_HERE`, `ENTER_YOUR_..._HERE`, `<token>`, `example`, `placeholder`, `dummy`, `changeme`) using a unified predicate shared identically across `scanValueForSecrets`, `sanitizeParametersDeep`, and `sanitizeStringValue`, while keeping real secrets (`=sk-proj-...`, `Bearer eyJ...`, etc.) strictly blocked.
- **REL001 Trigger Noise Reduction (`src/utils/graph.js`)**: Updated `isProductionTriggerNode` to exclude sub-workflow and interactive triggers (`executeWorkflowTrigger`, `.workflowTrigger`, `chatTrigger`, `manualChatTrigger`, `manualTrigger`, `errorTrigger`, `n8n-nodes-base.start`, `evaluationTrigger`) while continuing to alert on real unattended/endpoint triggers (`scheduleTrigger`, `cron`, `interval`, `webhook`, `formTrigger`, and external app `*Trigger` nodes, including mixed workflows).
- **REF002 Multi-Layer LangChain Sub-Node Context (`src/utils/graph.js`)**: Enhanced `buildWorkflowGraph().getAncestors()` to recursively ascend non-`main` `ai_*` host chains (e.g. `Recursive Character Text Splitter -> Default Data Loader -> Summarization Chain`) with cycle protection so sub-nodes referencing their host's `main` upstream nodes no longer trigger false `REF002` warnings.
- **Byte-Exact Sanitize Invariant & Multi-Line JSON Formatting (`src/lint.js`)**: `sanitizeStringValue` now returns raw JSON container strings (such as `outputParserStructured.jsonSchemaExample`) byte-for-byte unchanged when zero redactions occur, and uses path-aware lexical string patching when redacting secrets inside multi-line JSON strings so original indentation and newlines are preserved alongside valid `JSON.parse` output.
- **Actionable Firewall Replay Crash Hint (`src/replay.js`, `src/htmlReport.js`)**: When an outbound LLM/HTTP node is blocked by the firewall without a `mockResponses` entry and a downstream node crashes reading the echoed request payload (`_interceptedByDoctor: true`), `error.hint` now provides a bilingual remediation guide pointing directly to the intercepted upstream node across JSON, CLI text, Markdown, and HTML reports. Documented `mockResponses` usage in `README.md` and `README.en.md`.

---

## [2.0.0] - 2026-12-18

### Breaking / Rebrand
- **Official Brand Rename to `n8n-xray`**: Renamed package, CLI binary (`bin/n8n-xray.js`), GitHub Action (`action.yml`), and PR comment markers (`<!-- n8n-xray-pr-comment -->`) from the internal prototype name `n8n-doctor` to **`n8n-xray`** for global npm publication.
- Bundled `examples/` and `assets/` into `package.json` `files` so `npx n8n-xray demo` works out-of-the-box anywhere with zero setup.

### Added
- **Interactive 3-Act Live Showcase (`n8n-xray demo`)**: Zero-config demonstration command running Semantic Diff, Security/Loop X-Ray, and 3:00 AM Crash + 0-Token Firewall Replay on a bundled 12-node AI production workflow (with optional `-o demo.html` visual report export).
- **Single-File Self-Contained Visual HTML Reports (`--format html` / `src/htmlReport.js`)**:
  - Supported across `diff`, `check`/`lint` (single file & directory scan), `test`, `pr-report`, and `demo`.
  - Pure native inline `<svg>` directed workflow topology engine (cycle-safe layered BFS/DAG layout + cubic Bézier curves + color-coded badges for Added, Modified, Removed, Firewall-Blocked, AI Sub-node, and Skipped nodes) with **zero external CDN dependencies** and strict XSS HTML entity escaping.
- **End-to-End Bilingual Support (`--lang zh|en` & `N8N_XRAY_LANG`)**: Complete English and Simplified Chinese developer output across CLI `--help`, `diff`, `check`/`lint`, `test`, `pr-report`, `demo`, `init`, HTML reports, and programmatic APIs (`README.md` + `README.en.md`).
- **Recursive Directory Batch Audit (`n8n-xray check <dir>` / `scanDirectory`)**: Automatically discovers genuine n8n workflow JSONs (`Array.isArray(obj.nodes)`), skips `package.json`, `mock-*.json`, `execution-*.json`, `node_modules/`, and `.git/`, and generates a Repository Workflow Health Leaderboard.
- **One-Click Repository Guardian (`n8n-xray init` / `initRepository`)**: Installs an idempotent executable `.git/hooks/pre-commit` secret/loop guard (preserving existing user hooks) and generates `.github/workflows/n8n-xray.yml`.
- **Enterprise Open-Source Tooling**: Added complete TypeScript declarations (`src/index.d.ts`), vector terminal hero preview (`assets/demo-preview.svg`), `CONTRIBUTING.md`, `SECURITY.md`, and automated tag release workflow (`.github/workflows/release.yml`).

---

## [1.1.0] - 2026-12-18

### Added & Hardened
- **Diff Engine Hardening**: Path-granularity parameter coverage tracking (simultaneous Prompt + Model + Temperature + Headers edits never swallow changes), named-array alignment by `id`/`name`/`key` to eliminate index-shift diff avalanches, and LangChain `ai_*` sub-node host tracking.
- **Lint & Sanitize Hardening**: JS (`//`, `/* */`) & Python (`#`) lexical comment stripping before `$node` reference extraction, low-entropy configuration enum allowlisting, least-fixed-point control-flow termination analysis (`LOOP001` catches inescapable dual-branch `IF`/`Switch` cycles), expanded secret patterns (PEM keys, DB URIs, JWTs, Alibaba/Tencent Cloud keys), context-aware phone PII redaction, and raw `jsonBody` JSON syntax preservation.
- **Offline Replay Sandbox Hardening**: Synchronous `Worker` + `Atomics.wait` bridge and native `replayWorkflowAsync()` for top-level `await` in Code nodes, zero-dependency Luxon-compatible `DateTime`, `$getWorkflowStaticData`, `$jmespath`, multi-branch `Merge` convergence scheduler, and stateful `SplitInBatches` (`Loop Over Items` v1–v3) cursor execution.
- **GitHub Action Robustness**: Pure `--out` file separation from `--github-annotations` stdout stream, plus full support for filenames with spaces and `git mv` renamed workflows.

---

## [1.0.0] - 2026-12-17

### Initial Architecture
- Zero-dependency Node.js (`>= 18.0.0`) core implementing Semantic Diff (`diff`), Static Security/Broken-Ref/Loop Linter & Sanitizer (`check`, `sanitize`), Offline Sandbox Replay with Outbound Side-Effect Firewall (`test`, `extract-mock`), and GitHub Pull Request Gatekeeper (`pr-report`, `action.yml`).
