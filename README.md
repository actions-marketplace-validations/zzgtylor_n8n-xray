# 🩻 `n8n-xray` (v2.1.0) — 给黑盒 n8n 工作流拍 X 光

**简体中文** | **[English](./README.en.md)**

<p>
  <img src="./assets/badge-version.svg" alt="n8n-xray v2.1.0" />
  <img src="./assets/badge-deps.svg" alt="zero runtime dependencies" />
  <img src="./assets/badge-node.svg" alt="Node.js >= 18.0.0" />
  <img src="./assets/badge-types.svg" alt="TypeScript declarations included" />
  <img src="./assets/badge-license.svg" alt="MIT License" />
</p>

> **给动辄几千行 `.json` 天书的黑盒 n8n 工作流拍一张高清 X 光：透视真实逻辑变更 (Semantic Diff) + 扫描密钥泄密/断链/死循环暗雷 (Lint & Sanitize) + 0 Token 离线沙盒防火墙回放 (Offline Replay) + 单文件自包含 SVG 可视化报告 (`--format html`)。**  
> ⚡ **100% 零第三方运行时依赖 (Zero Runtime Dependencies)** · 纯 Node.js 原生内置模块实现 · 毫秒级启动 · 零供应链投毒风险 · 中英双语 (`--lang zh|en`) · 100% 本地离线运行。

<p align="center">
  <img src="./assets/demo-preview.svg" width="100%" alt="npx n8n-xray demo 终端三幕实战预览" />
</p>

---

## ⚡ 3 秒零门槛体验（手头没 `workflow.json` 也能即刻开玩！）

环境要求：**Node.js `>= 18.0.0`**（无需安装任何第三方依赖）。随包内置完整的 **12 节点 AI 生产工作流实战演示集**，敲一行命令立刻观看三幕沉浸式秀场：

```bash
# 终端三幕实战大片（第一幕：语义 Diff | 第二幕：安全排雷 | 第三幕：凌晨 3 点崩溃 & 0 Token 防火墙回放）
npx n8n-xray demo

# 英文开发者模式 + 同步生成单文件离线可视化 SVG 拓扑 HTML 报告
npx n8n-xray demo --lang en --out xray-demo.html
```

---

## 😩 为什么每个重度 n8n 团队都需要 `n8n-xray`？

当你的 n8n 工作流超过 **10 个节点** 并开始承担核心自动化业务（AI 资讯抓取、多 Agent 协作、自动发 X / 飞书企微客户群推送、账单同步）时，一定会撞上这三大黑盒工程灾难：

| 传统 n8n 黑盒痛点 | `n8n-xray` X 光透视方案 |
| :--- | :--- |
| **1. 改了哪根本看不出 (`git diff` 灾难)**<br>画布上随手挪了 3 个节点对齐排版、缩放了一下画布，只改了一句 Prompt、一个模型和 IF 阈值，`git diff` 却刷出 600 行 `position: [360, 260]` 噪音。 | **`n8n-xray diff [--format html]` 语义找不同**<br>自动剥离画布坐标、`meta`、`updatedAt`、`pinData` 等 UI 噪音，按 ID 智能对齐重命名节点与具名参数数组，感知 LangChain `ai_*` 子节点挂载，直接输出**人话改动摘要**与**纯原生内联 SVG 变更拓扑图**。 |
| **2. 上线怕炸锅、开源分享怕泄密**<br>把 `抓新闻` 改名成 `抓取资讯`，第 12 步还写着 `$node["抓新闻"].json.title`；随手写死 `Bearer sk-proj-...`、数据库连接串、PEM 私钥或飞书/企微/Slack 私密 Webhook；`IF` 双分支误连回上游构成真死循环一夜烧穿 API 额度。 | **`n8n-xray check <file\|dir> [--sanitize]` 排雷与脱敏**<br>毫秒级排查 **硬编码密钥 (`SEC001`)**、**改名断链智能纠错 (`REF001/002`)**、**死循环与双分支无逃逸陷阱 (`LOOP001/002`)**、**无告警裸奔 (`REL001`)**；支持**整个目录递归体检排行榜**与 `--sanitize` 一键脱敏导出。 |
| **3. 凌晨 3 点第 10 步崩了不敢重跑**<br>12 步流程在第 10 步因 `tags: null` 崩了。白天修好第 10 步想验证，从第 1 步重跑既慢又烧前面 3 个大模型节点 Token，更怕第 11、12 步把测试废话真发到官方 X 账号和 VIP 客户群！ | **`n8n-xray test` 0 Token 离线沙盒防火墙回放**<br>直接用报错现场快照从**第 10 步**起跳本地 `node:vm` 沙盒回放（支持顶层 `await`、Luxon `DateTime`、`$getWorkflowStaticData`、`$jmespath`、`Merge` 多路汇聚与 `SplitInBatches` 循环，**0 Token 消耗**），出口节点由**副作用防火墙硬拦截**（**0 误发风险**）！ |

---

## 🛠️ 核心功能全景指南

### 1️⃣ 语义级 Diff + 单文件离线 HTML 可视化报告 (`diff` & `--format html`)

```bash
# 终端彩色人话 Diff
npx n8n-xray diff examples/workflow-v1.json examples/workflow-v2-clean.json

# 生成 100% 零外网依赖、断网秒开的单文件可视化 HTML 报告（含纯原生内联 SVG 拓扑图 + 红绿参数 Diff 卡片 + 明暗主题切换）
npx n8n-xray diff examples/workflow-v1.json examples/workflow-v2-clean.json --format html -o diff-report.html
```

**终端真实输出：**

```text
🩻 n8n-xray 语义级工作流对比报告 (Semantic Diff)
────────────────────────────────────────────────────────────────────
🧹 噪音剥离: 已自动过滤 7 处画布坐标/UI元数据噪音 [坐标移动: 抓新闻, AI 质量打分, 日志归档] [元数据: meta, updatedAt, versionId]
📊 节点统计: +0 新增 | ~2 修改 | -0 删除 | 10 未变

💡 核心摘要:
   本次仅修改 2 处逻辑（已自动过滤 3 个节点的坐标移动、3 项画布/版本元数据、便签调整 等共 7 处 UI 噪音）：① [IF 判断] 节点的判断阈值从 0.7 改为 0.85；② [生成文案] 节点的 Prompt 发生修改（删掉了“严格限制在140字以内”）。
```

- **100% 单文件自包含 HTML (`--format html`)**：在 `diff`、`check`（单文件与目录）、`test`、`pr-report`、`demo` 中全面支持！内置分层 DAG/BFS 有向图布局与三次贝塞尔曲线原生 `<svg>` 渲染器（绿=新增、黄=修改、红虚线=删除、紫盾=防火墙拦截、蓝虚线=AI 子节点），不依赖任何外部 Mermaid / CSS CDN，且对全部节点名、Prompt（如 `<YOUR_API_KEY>`）与报文执行严格 HTML 实体防 XSS 转义。

---

### 2️⃣ 单文件与仓库目录批量排雷 + 一键脱敏 (`check` / `lint` / `sanitize`)

```bash
# 单文件安检 + 一键生成可安全发 GitHub / X 的脱敏副本 (*.sanitized.json)
npx n8n-xray check examples/workflow-v2-buggy.json --sanitize

# 目录级递归批量体检：自动识别含 nodes 数组的真实 n8n 工作流，自动跳过 package.json / mock-*.json / execution-*.json！
npx n8n-xray check ./examples
npx n8n-xray check ./workflows --format html -o repo-health.html
```

#### 内置静态安检规则矩阵

| 规则码 | 级别 | 检查内容 |
| :--- | :--- | :--- |
| `SEC001` | 🔴 Error | 硬编码 API Key (`sk-...` / `AKIA...` / 阿里云 `LTAI...` / 腾讯云 `AKID...` / `ghp_...` / `AIza...` / `xoxb-...`)、明文 `Bearer` / `JWT` Token、数据库连接串 URI 密码、PEM 私钥块、飞书/企微/钉钉/Slack/Discord/Telegram 私密 Webhook、内网私有 IP（对 `={{ $env.XXX }}` 与低熵配置枚举词零误报） |
| `REF001` | 🔴 Error | 自动剥离 JS `//` `/* */` 与 Python `#` 注释后，扫描 `$node["X"]` / `$('X')` / `$items("X")` 断链引用，并基于字符相似度智能推荐重命名后的新节点名 |
| `REF002` | 🟡 Warn | 引用的节点虽然存在，但在有向连接图中并非当前节点的上游祖先节点 |
| `LOOP001` | 🔴 Error | 有向图死循环与控制流不动点逃逸分析（精准识破无守卫闭环，以及 **`IF`/`Switch` 全部分支最终回流进环路无逃逸出口**的伪装死循环）；含 AI / HTTP 节点附加 **🔥 Token/额度烧穿高危预警** |
| `LOOP002` | 🟡 Warn | 环内虽有可退出的条件分支，但包含 AI 大模型节点且无 `Limit` / 最大重试上限保护 |
| `REL001` | 🟡 Warn | 含定时 Cron / Webhook 生产触发器，但未配置 `settings.errorWorkflow`、`errorTrigger` 或节点级 `onError` 容错兜底 |
| `REL002` | 🟡 Warn | 没有任何连线接入和接出的孤立废弃节点（自动排除 `stickyNote` 画布便签） |

---

### 3️⃣ 离线沙盒录像回放与副作用防火墙 (`extract-mock` & `test`)

```bash
# 1. 从失败 Execution JSON（支持多分支 IF False 分支精确溯源）或 pinData 提取便携回放包
npx n8n-xray extract-mock examples/execution-3am-failed.json --node "格式化发帖报文" -o step10.mock.json

# 2. 在问题工作流上秒级复现凌晨 3 点 null.map 崩溃现场 (Exit Code: 1)
npx n8n-xray test examples/workflow-v2-buggy.json --mock examples/mock-step10.json

# 3. 在修复版工作流上跳步验证：跳过前 7 步 (0 Token) + 硬拦截发 X 与客户群通知 (Exit Code: 0)
npx n8n-xray test examples/workflow-v2-clean.json --mock examples/mock-step10.json --format html -o replay.html
```

**💡 为被拦截的中间 LLM / HTTP 节点配置 `mockResponses`**：回放时，所有外部 HTTP / AI 节点都会被防火墙自动拦截。若被拦截节点位于流程**中间**（下游节点还需读取它的 API 响应字段，如 `$json.output[0].Idea` 或 `choices[0].message.content`），请在 `mock.json` 中通过 `"mockResponses"` 注入模拟返回，避免下游收到请求回显而报错：

```json
{
  "fromNode": "调用大模型生成",
  "inputItems": [{ "topic": "n8n 自动化测试" }],
  "mockResponses": {
    "调用大模型生成": [
      { "output": [{ "Idea": "0 Token 离线沙盒回放" }] }
    ]
  }
}
```

---

### 4️⃣ 一键仓库守护安装器 (`n8n-xray init`) & GitHub Action PR 门禁

在你们团队的工作流 Git 仓库根目录执行一行命令：

```bash
npx n8n-xray init
```

自动为你完成两道防线配置：
1. **本地 Git Pre-commit 防泄密钩子 (`.git/hooks/pre-commit`)**：幂等写入标记区块（**100% 保留你原有的其他 pre-commit 脚本不覆盖**），每次 `git commit` 自动对暂存区新增/修改的 n8n 工作流执行 `n8n-xray check`，一旦检出明文密钥、断链或死循环当场阻断提交！
2. **云端 GitHub Action PR 守门员 (`.github/workflows/n8n-xray.yml`)**：每次提 PR 修改工作流时，自动向 PR 评论区贴出 **门禁结论 + 人话语义 Diff + Mermaid 变更拓扑图 + 安全体检表**，并在 Files Changed 打上 `::error` 行级注解（也可直接使用本仓库内置的 Composite Action `action.yml`，参考 [`examples/github-workflow-n8n-xray.yml`](./examples/github-workflow-n8n-xray.yml)）。评论过长会自动截断（按整行安全截断并自动闭合 Mermaid 代码块），完整报告见 Actions 运行摘要（Step Summary）或运行日志。

---

### 5️⃣ 全链路中英双语切换 (`--lang zh|en`) & TypeScript 编程式 API

所有 CLI 子命令均支持 `--lang en`（或设置环境变量 `N8N_XRAY_LANG=en`），同时提供带完整 TypeScript 类型声明 (`src/index.d.ts`) 的 Node.js API：

```js
const {
  diffWorkflows,
  lintWorkflow,
  scanDirectory,
  sanitizeWorkflow,
  replayWorkflow,
  replayWorkflowAsync,
  renderHtmlReport,
} = require('n8n-xray');

const diff = diffWorkflows(oldWorkflow, newWorkflow, { lang: 'en' });
const html = renderHtmlReport('diff', diff, { newWf: newWorkflow, lang: 'en' });
const repoScan = scanDirectory('./workflows', { strict: true, lang: 'en' });
```

### 6️⃣ 企业级进阶能力（v2.1.0）

- **自定义配置与节点级忽略**：在项目根目录放置 `.n8n-xrayrc.json`（或传 `--config <path>`），支持 `rules` 级别覆盖（`off`/`warn`/`error`）、`ignore` 目录 glob、`customSecrets` 正则检测与脱敏（替换为 `<YOUR_CUSTOM_SECRET>`）、`allowlist` 白名单及默认 `lang`/`strict`。单个节点可通过 `node.notes` 中的 `@n8n-xray-ignore` 或 `@n8n-xray-ignore REL001, REF002` 精确抑制告警。
- **n8n Public REST API 直连**：
  ```bash
  # 分页拉取线上工作流（支持 N8N_API_URL / N8N_BASE_URL 与 N8N_API_KEY 环境变量）
  npx n8n-xray pull --url https://n8n.example.com --api-key $N8N_API_KEY --out ./workflows --active-only

  # 直接按执行 ID 提取报错快照为本地 mock
  npx n8n-xray extract-mock --execution-id 12345 --url https://n8n.example.com --api-key $N8N_API_KEY -o step.mock.json
  ```
- **Git 原生 Diff 与行级 Unified Diff**：`npx n8n-xray diff --git HEAD~1 path/to/workflow.json` 直接对比 Git 历史版本；`Code` 节点脚本与多行 `Prompt` 自动生成零依赖 LCS Unified Diff（Markdown ```` ```diff ```` / HTML 红绿高亮防 XSS）。
- **SARIF 2.1.0 安全报告与回放节点扩展**：`npx n8n-xray check ./workflows --format sarif -o n8n-xray.sarif` 直出 GitHub Code Scanning 兼容报告；离线回放新增 `Split Out`、`Aggregate`、`Remove Duplicates`、`Sort`、`Summarize` 与 `Respond to Webhook` 拦截。

---

## 🔒 安全模型与边界说明（Security Model）

- **100% 纯静态零执行保证（`diff` / `check` / `lint` / `sanitize` / `pr-report` / `action.yml`）**：纯 JSON 解析、词法状态机与有向图拓扑分析，**绝不求值任何表达式，也绝不执行工作流内任何脚本代码**，可完全放心地在公有仓库与外部 Fork PR CI 门禁中直接运行。
- **离线沙盒回放边界（`test` 命令）**：`n8n-xray test` 会在本地 `node:vm` 中执行工作流 `Code` 节点脚本与表达式（虽已硬拦截外部网络发送节点并设执行超时，但 Node.js 官方声明 `node:vm` 并非针对恶意不受信任代码的安全沙盒）。请仅对团队受信任的工作流或在一次性隔离容器（Docker / Ephemeral Runner）中运行 `test`。详见 [`SECURITY.md`](./SECURITY.md)。

---

## 🏗️ 项目结构

```text
n8n-xray/
├── bin/
│   └── n8n-xray.js                   # CLI 可执行入口 (#!/usr/bin/env node)
├── src/
│   ├── index.js                      # Node.js 编程式 API 统一导出
│   ├── index.d.ts                    # 完整 TypeScript 类型声明
│   ├── cli.js                        # 零依赖双语 CLI 路由与参数解析器
│   ├── diff.js                       # 语义 Diff 引擎（路径覆盖追踪、具名数组对齐、AI 子节点感知）
│   ├── lint.js                       # 静态排雷、目录批量扫描 (scanDirectory) 与语法保护脱敏引擎
│   ├── replay.js                     # 离线沙盒回放引擎（顶层 await、Luxon DateTime、Merge、SplitInBatches）
│   ├── htmlReport.js                 # 零外网依赖单文件 HTML 报告与纯内联 SVG 拓扑图生成器
│   ├── demo.js                       # 零配置三幕沉浸式实战演示引擎
│   ├── init.js                       # 幂等 Git pre-commit 钩子与 GitHub Action 安装器
│   ├── prReport.js                   # GitHub Pull Request 门禁评论生成器
│   └── utils/                        # 着色/转义工具、有向图不动点逃逸分析、沙盒表达式求值器
├── assets/                           # 首屏高清矢量终端预览图 (demo-preview.svg) 与离线徽章
├── examples/                         # 内置 12 节点 AI 生产流演示集 + 凌晨 3 点崩溃快照 + Action 模板
├── test/                             # 基于 node:test 的 60+ 项全链路单元与 CLI E2E 自动化测试
├── action.yml                        # GitHub Composite Action PR 守门员定义
└── README.en.md                      # 全球英文社区旗舰文档
```

## 🤝 参与贡献与开源协议

欢迎提交 Issue 与 PR！请参阅 [`CONTRIBUTING.md`](./CONTRIBUTING.md) 与 [`CHANGELOG.md`](./CHANGELOG.md)。基于 [MIT License](./LICENSE) 开源发布。
