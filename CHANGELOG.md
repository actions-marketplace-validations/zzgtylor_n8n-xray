# Changelog

All notable changes to **`n8n-xray`** are documented in this file.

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
