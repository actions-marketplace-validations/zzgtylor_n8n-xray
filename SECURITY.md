# Security Policy & Architecture Boundaries

## Security Model of `n8n-xray`

`n8n-xray` separates **100% zero-execution static inspection** from **local sandbox replay** so teams can safely run automated checks in public CI pipelines while enjoying high-fidelity local debugging.

| Capability / Command | Execution Mode | Safe on Untrusted Fork PRs? | Architectural Guarantee |
| :--- | :--- | :---: | :--- |
| `diff` | Pure Static JSON & Graph Analysis | **Yes** | Parses JSON via `JSON.parse()` only; never evaluates expressions or code. |
| `check` / `lint` (File & Directory) | Pure Static Lexical & Graph Analysis | **Yes** | Scans AST/lexical tokens and directed graph topology; zero code evaluation. |
| `sanitize` | Pure Static Redaction | **Yes** | Scrubs secrets, private webhooks, PII, and credential IDs via deterministic transforms. |
| `pr-report` & `action.yml` | Pure Static Gatekeeper | **Yes** | Combines static `diff` + `lint`; emits clean Markdown/HTML with `escapeHtml` XSS protection. |
| `extract-mock` | Pure Static Snapshot Extraction | **Yes** | Extracts `runData` / `pinData` items via pure JSON traversal. |
| `test` & `demo` | Local `node:vm` Sandbox + Outbound Firewall | **Trusted Workflows / Isolated Containers Only** | Executes `Code` / `Function` JavaScript and `={{ ... }}` expressions inside `node:vm` with timeout limits and blocks outbound network side-effect nodes (`httpRequest`, `twitter`, `slack`, DBs, etc.). |

### Important Note on `node:vm` (`n8n-xray test`)

Per official Node.js documentation, `node:vm` provides context isolation for debugging and testing workflow scripts, **not** a hardened security boundary against intentionally malicious JavaScript escaping the VM.

- **Safe everywhere (including untrusted public Fork PRs)**: `n8n-xray diff`, `n8n-xray check`, `n8n-xray lint`, `n8n-xray sanitize`, `n8n-xray pr-report`, and the bundled GitHub Action (`action.yml`).
- **Trusted workflows or ephemeral containers**: Run `n8n-xray test` only on workflows authored/reviewed by your team, or inside an isolated ephemeral container (Docker / ephemeral GitHub Actions runner without production secrets).

### HTML Report XSS Hardening (`--format html`)

All `--format html` reports escape every dynamic string (workflow names, node titles, Prompt templates containing `<YOUR_API_KEY>` or raw HTML tags, parameter diffs, and intercepted payloads) via `escapeHtml()` and embed zero third-party scripts or external CDN resources.

---

## Reporting a Vulnerability

If you discover a security issue (such as a secret-scanner bypass, HTML report XSS vector, or pre-commit hook injection):

1. **Please do NOT open a public GitHub issue** with exploit details before a patch is released.
2. Report it privately via GitHub Security Advisories (**Security → Report a vulnerability**) on the repository, including:
   - Affected `n8n-xray` version and command;
   - A minimal anonymized `workflow.json` reproduction;
   - Expected vs. actual behavior.
3. Maintainers will acknowledge receipt within **48 hours** and coordinate a patched release and advisory credit.
