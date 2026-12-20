# 🩻 `n8n-xray` (v2.1.0) — X-Ray Vision for Black-Box n8n Workflows

**[简体中文](./README.md)** | **English**

<p>
  <img src="./assets/badge-version.svg" alt="n8n-xray v2.1.0" />
  <img src="./assets/badge-deps.svg" alt="zero runtime dependencies" />
  <img src="./assets/badge-node.svg" alt="Node.js >= 18.0.0" />
  <img src="./assets/badge-types.svg" alt="TypeScript declarations included" />
  <img src="./assets/badge-license.svg" alt="MIT License" />
</p>

> **Stop reviewing 3,000-line `.json` diffs blindfolded.** `n8n-xray` brings software-engineering rigor to n8n workflows: **Semantic Logic Diff** + **Static Secret, Broken-Reference & Infinite-Loop Linter / Sanitizer** + **0-Token Offline Sandbox Firewall Replay** + **Self-Contained Inline-SVG HTML Reports**.  
> ⚡ **100% Zero Runtime Dependencies** · Built strictly on Node.js (`>= 18.0.0`) core modules · Sub-50ms startup · Zero supply-chain risk · 100% offline execution.

<p align="center">
  <img src="./assets/demo-preview.svg" width="100%" alt="npx n8n-xray demo 3-act interactive terminal preview" />
</p>

---

## ⚡ Try It in 3 Seconds (No `workflow.json` Needed!)

Don't have an exported workflow handy right now? Run the bundled **3-Act Live Showcase** powered by a realistic 12-node AI production pipeline included inside the package:

```bash
# Run the interactive 3-act terminal showcase in English
npx n8n-xray demo --lang en

# Export a self-contained visual HTML X-Ray report (with native inline SVG topology diagrams!)
npx n8n-xray demo --lang en --out xray-demo.html
```

---

## 😩 Why Teams Outgrowing 10+ Nodes Need `n8n-xray`

Once an n8n workflow grows past 10 nodes and runs mission-critical production pipelines (LLM scoring, multi-agent tool calls, automated X/Slack/Webhook publishing, billing syncs), three black-box engineering nightmares hit every team:

| The Black-Box n8n Pain | How `n8n-xray` Solves It |
| :--- | :--- |
| **1. Unreadable 600-Line `git diff` Noise**<br>You nudged 3 nodes on the canvas, zoomed out, and tweaked one LLM prompt and one `IF` threshold—yet `git diff` explodes with hundreds of `position: [360, 260]` and `meta` lines. | **`n8n-xray diff [--format html]`**<br>Strips canvas coordinates, `meta`, `updatedAt`, `pinData`, and sticky-note noise; aligns renamed nodes by ID and named parameter arrays without index-shift avalanches; tracks LangChain `ai_*` sub-nodes; outputs crisp human summaries + **native inline-SVG topology reports**. |
| **2. Silent Production Breakage & Secret Leaks**<br>Renaming `Fetch News` to `Fetch Articles` silently breaks `$node["Fetch News"].json.title` 8 steps downstream. Hardcoded `Bearer sk-proj-...` keys, DB URIs, or private Slack/Discord/Feishu webhooks slip into Git. Dual-branch `IF` loops burn $500 of LLM tokens overnight. | **`n8n-xray check <file\|dir> [--sanitize]`**<br>Catches **hardcoded secrets (`SEC001`)**, **broken node references with fuzzy rename suggestions (`REF001/002`)**, **infinite cycles & inescapable multi-branch traps (`LOOP001/002`)**, and **missing error alerts (`REL001`)** in milliseconds. Includes **recursive folder health leaderboards** and 1-click `--sanitize` scrubbing. |
| **3. 3:00 AM Step-10 Crashes You Can't Safely Re-Run**<br>Your 12-node pipeline crashes at Step 10 on `tags: null`. Re-running from Step 1 burns upstream LLM tokens—and worse, risks firing test spam to your official X account or customer webhooks at Steps 11 & 12! | **`n8n-xray test` (0-Token Firewall Sandbox)**<br>Jump straight into **Step 10** offline inside `node:vm` using a crash snapshot (supports top-level `await`, Luxon `DateTime`, `$getWorkflowStaticData`, `$jmespath`, `Merge` convergence, and `SplitInBatches` loops at **0 Token cost**), while the **Outbound Side-Effect Firewall** quarantines all external API/social/webhook exits (**0 accidental sends**)! |

---

## 🛠️ Feature Tour

### 1️⃣ Semantic Workflow Diff & Self-Contained Visual HTML Reports

```bash
# Terminal Semantic Diff
npx n8n-xray diff examples/workflow-v1.json examples/workflow-v2-clean.json --lang en

# Single-file self-contained HTML report (100% offline, zero external CDNs, native inline SVG graph, dark/light toggle)
npx n8n-xray diff examples/workflow-v1.json examples/workflow-v2-clean.json --lang en --format html -o diff.html
```

**Sample English CLI Output:**

```text
🩻 n8n-xray Semantic Workflow Diff Report
────────────────────────────────────────────────────────────────────
🧹 Noise Stripped: Auto-filtered 7 canvas coordinate/metadata change(s) [moved: 抓新闻, AI 质量打分, 日志归档] [meta: meta, updatedAt, versionId]
📊 Node Stats: +0 added | ~2 modified | -0 removed | 10 unchanged

💡 Executive Overview:
   Only 2 logic change(s) detected (auto-filtered 7 UI noise item(s): 3 moved node(s), 3 canvas/version metadata field(s), sticky note edits): ① [IF 判断] Condition threshold changed from 0.7 to 0.85; ② [生成文案] Prompt modified (removed "严格限制在140字以内").
```

---

### 2️⃣ Single-File & Recursive Directory Security Audit + Sanitizer

```bash
# Audit a single workflow and export a sanitized template safe for GitHub / X sharing
npx n8n-xray check examples/workflow-v2-buggy.json --sanitize --lang en

# Audit an entire repository folder recursively (auto-detects real n8n workflows & skips package.json / mocks / execution dumps!)
npx n8n-xray check ./examples --lang en
npx n8n-xray check ./workflows --lang en --format html -o leaderboard.html
```

#### Static Inspection Rule Matrix

| Rule ID | Severity | What It Catches |
| :--- | :--- | :--- |
| `SEC001` | 🔴 Error | Hardcoded API keys (`sk-...`, `AKIA...`, `ghp_...`, `AIza...`, `xoxb-...`, `LTAI...`, `AKID...`), plaintext `Bearer` / `JWT` tokens, DB connection URI passwords, PEM private keys, private Slack/Discord/Telegram/Feishu/WeCom/DingTalk webhooks, and private internal IPs (zero false positives on `={{ $env.XXX }}` or config enums like `header`/`bearer`/`disabled`). |
| `REF001` | 🔴 Error | Broken `$node["X"]` / `$('X')` / `$items("X")` references (after stripping JS `//` `/* */` and Python `#` comments) with similarity-ranked rename suggestions. |
| `REF002` | 🟡 Warn | Referencing a node that exists in the canvas but is not an upstream ancestor in the execution graph. |
| `LOOP001` | 🔴 Error | Directed graph cycles & least-fixed-point control-flow escape analysis—catches both unguarded cycles and **trapped `IF`/`Switch` cycles where every branch loops back with zero exit**, plus **🔥 High-Risk AI Token-Burn Alerts**. |
| `LOOP002` | 🟡 Warn | Guarded cycles containing AI/LLM nodes without a `Limit` node or `retryCount` iteration cap. |
| `REL001` | 🟡 Warn | Production Cron/Webhook workflows missing `settings.errorWorkflow`, `errorTrigger`, or node-level `onError` fallbacks. |
| `REL002` | 🟡 Warn | Disconnected orphan nodes (automatically ignoring canvas `stickyNote` annotations). |

---

### 3️⃣ 0-Token Offline Sandbox Replay & Outbound Firewall (`extract-mock` & `test`)

```bash
# 1. Extract a portable local mock pack from a failed n8n Execution JSON (with exact multi-branch IF routing)
npx n8n-xray extract-mock examples/execution-3am-failed.json --node "格式化发帖报文" -o step10.mock.json --lang en

# 2. Reproduce the 3:00 AM null.map TypeError in 5ms locally (Exit Code: 1)
npx n8n-xray test examples/workflow-v2-buggy.json --mock examples/mock-step10.json --lang en

# 3. Verify the fixed workflow from Step 10 (skips 7 upstream LLM steps, blocks real X & webhook calls, Exit Code: 0)
npx n8n-xray test examples/workflow-v2-clean.json --mock examples/mock-step10.json --lang en
```

**💡 Mocking Mid-Pipeline LLM / HTTP Nodes with `mockResponses`**: During offline replay, all outbound HTTP and AI/LLM nodes are automatically blocked by the firewall. When a blocked node sits **mid-pipeline** and downstream nodes parse its API response (e.g. `$json.output[0].Idea` or `choices[0].message.content`), supply a `"mockResponses"` entry in your `mock.json` so downstream nodes receive a simulated payload instead of the echoed request:

```json
{
  "fromNode": "Generate Ideas",
  "inputItems": [{ "topic": "n8n workflow reliability" }],
  "mockResponses": {
    "Generate Ideas": [
      { "output": [{ "Idea": "0-Token offline sandbox replay" }] }
    ]
  }
}
```

---

### 4️⃣ One-Click Repository Guardian (`n8n-xray init`) & GitHub Action Gatekeeper

Protect your team's workflow repository in one command:

```bash
npx n8n-xray init --lang en
```

1. **Idempotent Git Pre-commit Hook (`.git/hooks/pre-commit`)**: Appends/updates a fenced `# >>> n8n-xray pre-commit >>>` block (**preserving any existing pre-commit hooks untouched**) that inspects staged n8n workflow JSONs before every commit and blocks leaked secrets, broken refs, or infinite loops locally.
2. **GitHub Action PR Gatekeeper (`.github/workflows/n8n-xray.yml`)**: Automatically posts a rich PR comment with the gatekeeper verdict, semantic diff summary, Mermaid flowchart, and security matrix while emitting `::error` line annotations on `Files Changed` (or use our bundled Composite Action `action.yml`; see [`examples/github-workflow-n8n-xray.yml`](./examples/github-workflow-n8n-xray.yml)). Oversized PR comments are automatically truncated on clean line and code-fence boundaries—see the GitHub Actions Step Summary (or run logs) for the full report.

---

### 5️⃣ Programmatic Node.js & TypeScript API

`n8n-xray` ships complete TypeScript declarations (`src/index.d.ts`) out of the box:

```ts
import {
  diffWorkflows,
  lintWorkflow,
  scanDirectory,
  sanitizeWorkflow,
  replayWorkflow,
  replayWorkflowAsync,
  renderHtmlReport,
} from 'n8n-xray';

const diff = diffWorkflows(oldWf, newWf, { lang: 'en' });
const html = renderHtmlReport('diff', diff, { newWf, lang: 'en' });
const scan = scanDirectory('./workflows', { strict: true, lang: 'en' });
```

### 6️⃣ Enterprise Capabilities (v2.1.0)

- **Configuration & Node-Level Ignores**: Add `.n8n-xrayrc.json` (or pass `--config <path>`) to configure `rules` overrides (`off`/`warn`/`error`), directory `ignore` globs, `customSecrets` detection/redaction (`<YOUR_CUSTOM_SECRET>`), `allowlist` exemptions, and default `lang`/`strict`. Suppress alerts on individual nodes via `node.notes` with `@n8n-xray-ignore` or `@n8n-xray-ignore REL001, REF002`.
- **n8n Public REST API Integration**:
  ```bash
  # Pull workflows with cursor pagination (falls back to N8N_API_URL / N8N_BASE_URL and N8N_API_KEY)
  npx n8n-xray pull --url https://n8n.example.com --api-key $N8N_API_KEY --out ./workflows --active-only

  # Extract a mock replay bundle directly by execution ID
  npx n8n-xray extract-mock --execution-id 12345 --url https://n8n.example.com --api-key $N8N_API_KEY -o step.mock.json
  ```
- **Git-Native Diff & Unified Line Diffs**: Compare against any Git ref via `npx n8n-xray diff --git HEAD~1 path/to/workflow.json`. Changes to `Code` scripts and multi-line `Prompt` fields include zero-dependency LCS unified diffs (Markdown ```` ```diff ```` blocks and XSS-escaped HTML red/green lines).
- **SARIF 2.1.0 & Expanded Replay Nodes**: Emit OASIS SARIF 2.1.0 reports via `npx n8n-xray check ./workflows --format sarif -o n8n-xray.sarif`. Offline replay now supports `Split Out`, `Aggregate`, `Remove Duplicates`, `Sort`, `Summarize`, and `Respond to Webhook` interception.

---

## 🔒 Security Model

- **100% Zero-Eval Static Guarantee (`diff`, `check`, `lint`, `sanitize`, `pr-report`, `action.yml`)**: Pure JSON parsing, lexical state machines, and graph theory—**zero dynamic expression evaluation and zero code execution**. Completely safe to run on untrusted public Fork Pull Requests in CI.
- **Offline Replay Sandbox Boundary (`test`)**: `n8n-xray test` executes `Code` node JavaScript and expressions inside Node's `node:vm` with outbound side-effect nodes intercepted and timeouts enforced. Because `node:vm` is not a hardened security boundary against untrusted hostile code, run `test` only on trusted team workflows or inside isolated ephemeral containers. See [`SECURITY.md`](./SECURITY.md) for details.

## 🤝 Contributing & License

Contributions are welcome! Check out [`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`CHANGELOG.md`](./CHANGELOG.md). Released under the [MIT License](./LICENSE).
