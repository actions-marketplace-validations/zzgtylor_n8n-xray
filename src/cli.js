'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const pkg = require('../package.json');
const { resolveLang, readJsonFile, writeJsonFile, createColorizer } = require('./utils/helpers');
const { loadConfig } = require('./config');
const { pullWorkflowsFromN8n, fetchExecutionFromN8n } = require('./n8nApi');
const { diffWorkflows, formatDiffReport } = require('./diff');
const {
  lintWorkflow,
  sanitizeWorkflow,
  scanDirectory,
  formatLintReport,
  formatDirectoryLintReport,
  formatGithubAnnotations,
  formatSarifReport,
} = require('./lint');
const { replayWorkflow, extractMockFromExecution, formatReplayReport } = require('./replay');
const { generatePrReport, truncateReport } = require('./prReport');
const { runDemo, formatDemoReport } = require('./demo');
const { initRepository, formatInitReport } = require('./init');

function buildHelpText(lang = 'zh') {
  if (resolveLang(lang) === 'en') {
    return `
🩻 n8n-xray v${pkg.version} — X-Ray Engineering CLI & GitHub Action for n8n Workflows (Zero Dependencies)

Usage:
  n8n-xray <command> [arguments] [options]

Commands:
  demo [--out <demo.html>]                   Run zero-config 3-act interactive showcase on bundled 12-node AI workflows
  diff <old.json> <new.json>                 Strip canvas coordinates/metadata noise & generate semantic diff + topology
  diff --git <ref> <workflow.json>           Compare a local workflow JSON directly against a Git ref (e.g. HEAD~1)
  check <file.json|dir> [--sanitize [out]]   Static security, broken-ref & infinite-loop audit (file or recursive folder)
  lint <file.json|dir>                       Alias for check
  sanitize <in.json> [-o <out.json>]         Scrub API keys, private webhooks, PII & credential IDs for public sharing
  test <workflow.json> --mock <mock.json>    0-Token offline sandbox replay from any node with outbound side-effect firewall
  extract-mock <exec.json> --node <name>     Extract portable local replay mock from failed Execution JSON or pinData
  extract-mock --execution-id <id>           Fetch execution snapshot directly from n8n REST API & extract mock.json
  pull --url <baseUrl> --api-key <key>       Pull workflows from n8n REST API (paginated) into local directory
  pr-report <old.json> <new.json>            Generate GitHub Pull Request Gatekeeper Markdown/HTML report (non-zero on errors)
  pr-report --new-only <new.json>            Generate PR Gatekeeper report for a newly added workflow file
  truncate-report <in.md> --max <chars>      Safely truncate oversized PR Markdown report on whole lines & close code fences
  init [--dir <repo>] [--workflows <dir>]    Install idempotent Git pre-commit guard hook & GitHub Action PR Gatekeeper

Options:
  --format <text|markdown|json|html|sarif>   Output format (default: text; pr-report default: markdown; sarif: SARIF 2.1.0)
  --config <path>                            Explicit .n8n-xrayrc.json config file path
  --lang <zh|en>                             Output language (default: zh, or N8N_XRAY_LANG=en)
  --git <ref>                                Git revision to diff against in diff command (e.g. HEAD~1, origin/main)
  --url <n8nBaseUrl>                         n8n instance base URL for pull / extract-mock (env: N8N_API_URL / N8N_BASE_URL)
  --api-key <key>                            n8n Public REST API key (env: N8N_API_KEY)
  --active-only                              Pull only active workflows in pull command
  --limit <N>                                Max number of workflows to fetch in pull command
  --execution-id <id>                        Execution ID to fetch from n8n REST API in extract-mock command
  --sanitize [out.json]                      Export sanitized copy after check (default: <name>.sanitized.json)
  --mock <mock.json>                         Local mock snapshot path for test replay
  --from <nodeName>                          Override starting node name for test replay
  --node <nodeName>                          Target node name for extract-mock
  -o, --out <file>                           Write report or generated output to file (never polluted by ::error annotations)
  --strict                                   Treat warnings as blocking failures (exit code 1)
  --github-annotations                       Emit GitHub Actions ::error / ::warning annotations to stdout
  --new-only                                 Single-file new-workflow mode for pr-report
  --old-label <text>                         Override old-version display path/label in pr-report (does not affect file read)
  --max <chars>                              Maximum character count for truncate-report (default: 60000)
  --dir <repoDir>                            Target repository root for init (default: current directory)
  --workflows <dir>                          Workflow directory glob for init CI template (default: workflows)
  --hooks-only / --ci-only / --force         Control init pre-commit hook vs GitHub Action file generation
  --no-color                                 Disable ANSI terminal colors
  -h, --help                                 Show help guide
  -v, --version                              Show version number

Quick Examples:
  npx n8n-xray demo --lang en
  npx n8n-xray diff --git HEAD~1 examples/workflow-v2-clean.json --format markdown --lang en
  npx n8n-xray check examples/ --format sarif -o results.sarif --lang en
  npx n8n-xray pull --url https://n8n.example.com --api-key $N8N_API_KEY --out ./workflows --active-only
  npx n8n-xray test examples/workflow-v2-clean.json --mock examples/mock-step10.json --lang en
  npx n8n-xray init --lang en
`.trim();
  }

  return `
🩻 n8n-xray v${pkg.version} — 给黑盒 n8n 工作流拍 X 光 (零依赖 CLI & GitHub Action)

用法:
  n8n-xray <command> [arguments] [options]

核心命令:
  demo [--out <demo.html>]                   零配置跑完三幕沉浸式实战秀（语义 Diff + 安全排雷 + 0 Token 防火墙回放）
  diff <old.json> <new.json>                 剥离画布坐标/元数据噪音，生成人话逻辑变更摘要、Mermaid 与内联 SVG HTML
  diff --git <ref> <workflow.json>           直接对比本地工作流 JSON 与指定 Git 版本（如 HEAD~1）
  check <file.json|dir> [--sanitize [out]]   单文件或目录递归安检 (密钥泄密/改名断链/死循环烧钱/报错通知)，可选一键脱敏
  lint <file.json|dir>                       check 命令别名
  sanitize <in.json> [-o <out.json>]         一键脱敏导出可安全开源分享的干净工作流模板
  test <workflow.json> --mock <mock.json>    从指定节点离线沙盒回放 (0 Token 消耗 + 外部发送硬拦截防火墙)
  extract-mock <exec.json> --node <节点名>   从失败 Execution JSON 或 pinData 提取本地回放假数据包
  extract-mock --execution-id <id>           直连 n8n REST API 拉取执行现场并直接导出离线 mock.json
  pull --url <baseUrl> --api-key <key>       直连 n8n REST API 分页一键拉取工作流到本地目录
  pr-report <old.json> <new.json>            生成 GitHub Pull Request 门禁体检评论 (发现高危隐患返回非 0)
  pr-report --new-only <new.json>            针对新增工作流单文件生成 PR 门禁体检报告
  truncate-report <in.md> --max <chars>      按行安全截断超长 PR 评论报告（自动闭合代码块、保持完整表格行）
  init [--dir <repo>] [--workflows <dir>]    一键安装 Git pre-commit 防泄密钩子与 GitHub Action 自动体检流水线

常用选项:
  --format <text|markdown|json|html|sarif>   输出格式 (默认: text; sarif 为 OASIS SARIF 2.1.0 企业级安全报告)
  --config <path>                            显式指定 .n8n-xrayrc.json 配置文件路径
  --lang <zh|en>                             界面与报告语言 (默认: zh，也可设置环境变量 N8N_XRAY_LANG=en)
  --git <ref>                                diff 命令直接对比的历史 Git ref（如 HEAD~1、origin/main）
  --url <n8nBaseUrl>                         n8n 实例地址 (未传则读取 N8N_API_URL / N8N_BASE_URL)
  --api-key <key>                            n8n Public REST API Key (未传则读取 N8N_API_KEY)
  --active-only                              pull 仅拉取已激活工作流
  --limit <N>                                pull 最多拉取的工作流数量
  --execution-id <id>                        extract-mock 直连 API 拉取的执行 ID
  --sanitize [out.json]                      在 check 后输出脱敏副本 (默认生成 <原文件名>.sanitized.json)
  --mock <mock.json>                         指定 test 回放使用的本地 Mock 数据包路径
  --from <nodeName>                          覆盖 test 回放的起始节点名称
  --node <nodeName>                          extract-mock 指定提取现场的目标报错节点名称
  -o, --out <file>                           将报告或生成的 JSON/HTML/SARIF 写入指定文件 (不含 ::error 注解污染)
  --strict                                   严格模式：存在 Warning 警告也返回退出码 1
  --github-annotations                       向 stdout 输出 GitHub Actions ::error / ::warning 行级注解
  --new-only                                 pr-report 单文件新增工作流模式
  --old-label <text>                         覆盖 pr-report 中显示的旧版本路径/名称（仅影响展示，不影响读取文件）
  --max <chars>                              truncate-report 最大字符上限 (默认: 60000)
  --dir <repoDir>                            init 目标仓库根目录 (默认当前目录)
  --workflows <dir>                          init 监控的工作流子目录名 (默认: workflows)
  --hooks-only / --ci-only / --force         init 仅装钩子 / 仅生成 CI / 强制覆盖已有 workflow 文件
  --no-color                                 禁用终端 ANSI 颜色输出
  -h, --help                                 查看帮助说明
  -v, --version                              查看版本号

快速示例:
  npx n8n-xray demo
  npx n8n-xray diff --git HEAD~1 examples/workflow-v2-clean.json --format markdown
  npx n8n-xray check examples/ --format sarif -o results.sarif
  npx n8n-xray pull --url https://n8n.example.com --api-key $N8N_API_KEY --out ./workflows --active-only
  npx n8n-xray test examples/workflow-v2-clean.json --mock examples/mock-step10.json
  npx n8n-xray init
`.trim();
}

function preScanLangFromArgv(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--lang' && argv[i + 1]) return resolveLang(argv[i + 1]);
    if (typeof argv[i] === 'string' && argv[i].startsWith('--lang=')) {
      return resolveLang(argv[i].slice('--lang='.length));
    }
  }
  return resolveLang();
}

function parseCliArgs(argv) {
  const hintLang = preScanLangFromArgv(argv);
  const isEn = hintLang === 'en';
  const positionals = [];
  const flags = {
    format: null,
    formatExplicit: false,
    config: null,
    lang: hintLang,
    langExplicit: false,
    git: null,
    url: null,
    apiKey: null,
    activeOnly: false,
    limit: null,
    executionId: null,
    sanitize: false,
    sanitizeOut: null,
    mock: null,
    from: null,
    node: null,
    out: null,
    strict: false,
    strictExplicit: false,
    githubAnnotations: false,
    newOnly: false,
    oldLabel: null,
    max: null,
    maxBytes: null,
    dir: null,
    workflows: 'workflows',
    hooksOnly: false,
    ciOnly: false,
    force: false,
    noColor: false,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      flags.help = true;
    } else if (arg === '-v' || arg === '--version') {
      flags.version = true;
    } else if (arg === '--strict') {
      flags.strict = true;
      flags.strictExplicit = true;
    } else if (arg === '--active-only') {
      flags.activeOnly = true;
    } else if (arg === '--github-annotations') {
      flags.githubAnnotations = true;
    } else if (arg === '--new-only') {
      flags.newOnly = true;
    } else if (arg === '--hooks-only') {
      flags.hooksOnly = true;
    } else if (arg === '--ci-only') {
      flags.ciOnly = true;
    } else if (arg === '--force') {
      flags.force = true;
    } else if (arg === '--no-color') {
      flags.noColor = true;
    } else if (arg === '--config') {
      if (i + 1 >= argv.length) {
        throw new Error(isEn ? 'Missing value for --config' : '--config 缺少参数值');
      }
      flags.config = argv[++i];
    } else if (arg.startsWith('--config=')) {
      flags.config = arg.slice('--config='.length) || null;
    } else if (arg === '--git') {
      if (i + 1 >= argv.length) {
        throw new Error(isEn ? 'Missing value for --git' : '--git 缺少参数值');
      }
      flags.git = argv[++i];
    } else if (arg.startsWith('--git=')) {
      flags.git = arg.slice('--git='.length) || null;
    } else if (arg === '--url') {
      if (i + 1 >= argv.length) {
        throw new Error(isEn ? 'Missing value for --url' : '--url 缺少参数值');
      }
      flags.url = argv[++i];
    } else if (arg.startsWith('--url=')) {
      flags.url = arg.slice('--url='.length) || null;
    } else if (arg === '--api-key') {
      if (i + 1 >= argv.length) {
        throw new Error(isEn ? 'Missing value for --api-key' : '--api-key 缺少参数值');
      }
      flags.apiKey = argv[++i];
    } else if (arg.startsWith('--api-key=')) {
      flags.apiKey = arg.slice('--api-key='.length) || null;
    } else if (arg === '--limit') {
      if (i + 1 >= argv.length) {
        throw new Error(isEn ? 'Missing value for --limit' : '--limit 缺少参数值');
      }
      flags.limit = argv[++i];
    } else if (arg.startsWith('--limit=')) {
      flags.limit = arg.slice('--limit='.length) || null;
    } else if (arg === '--execution-id') {
      if (i + 1 >= argv.length) {
        throw new Error(isEn ? 'Missing value for --execution-id' : '--execution-id 缺少参数值');
      }
      flags.executionId = argv[++i];
    } else if (arg.startsWith('--execution-id=')) {
      flags.executionId = arg.slice('--execution-id='.length) || null;
    } else if (arg === '--lang') {
      flags.lang = resolveLang(argv[++i]);
      flags.langExplicit = true;
    } else if (arg.startsWith('--lang=')) {
      flags.lang = resolveLang(arg.slice('--lang='.length));
      flags.langExplicit = true;
    } else if (arg === '--dir') {
      flags.dir = argv[++i] || null;
    } else if (arg.startsWith('--dir=')) {
      flags.dir = arg.slice('--dir='.length) || null;
    } else if (arg === '--workflows') {
      flags.workflows = argv[++i] || 'workflows';
    } else if (arg.startsWith('--workflows=')) {
      flags.workflows = arg.slice('--workflows='.length) || 'workflows';
    } else if (arg === '--sanitize') {
      flags.sanitize = true;
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        flags.sanitizeOut = next;
        i++;
      }
    } else if (arg.startsWith('--sanitize=')) {
      flags.sanitize = true;
      flags.sanitizeOut = arg.slice('--sanitize='.length) || null;
    } else if (arg === '--format' || arg === '-f') {
      flags.format = argv[++i] || 'text';
      flags.formatExplicit = true;
    } else if (arg.startsWith('--format=')) {
      flags.format = arg.slice('--format='.length) || 'text';
      flags.formatExplicit = true;
    } else if (arg === '--mock' || arg === '-m') {
      flags.mock = argv[++i] || null;
    } else if (arg.startsWith('--mock=')) {
      flags.mock = arg.slice('--mock='.length);
    } else if (arg === '--from') {
      flags.from = argv[++i] || null;
    } else if (arg.startsWith('--from=')) {
      flags.from = arg.slice('--from='.length);
    } else if (arg === '--node') {
      flags.node = argv[++i] || null;
    } else if (arg.startsWith('--node=')) {
      flags.node = arg.slice('--node='.length);
    } else if (arg === '--old-label') {
      if (i + 1 >= argv.length) {
        throw new Error(isEn ? 'Missing value for --old-label' : '--old-label 缺少参数值');
      }
      flags.oldLabel = argv[++i];
    } else if (arg.startsWith('--old-label=')) {
      flags.oldLabel = arg.slice('--old-label='.length);
    } else if (arg === '--max') {
      if (i + 1 >= argv.length) {
        throw new Error(isEn ? 'Missing value for --max' : '--max 缺少参数值');
      }
      flags.max = argv[++i];
    } else if (arg.startsWith('--max=')) {
      flags.max = arg.slice('--max='.length);
    } else if (arg === '--max-bytes') {
      if (i + 1 >= argv.length) {
        throw new Error(isEn ? 'Missing value for --max-bytes' : '--max-bytes 缺少参数值');
      }
      flags.maxBytes = argv[++i];
    } else if (arg.startsWith('--max-bytes=')) {
      flags.maxBytes = arg.slice('--max-bytes='.length);
    } else if (arg === '-o' || arg === '--out') {
      flags.out = argv[++i] || null;
    } else if (arg.startsWith('--out=')) {
      flags.out = arg.slice('--out='.length);
    } else if (arg.startsWith('-')) {
      throw new Error(
        isEn
          ? `Unknown CLI option: ${arg} (use --help to view supported flags)`
          : `未知命令行选项: ${arg}（使用 --help 查看支持参数）`
      );
    } else {
      positionals.push(arg);
    }
  }

  if (!flags.format) {
    flags.format = 'text';
  }

  return { positionals, flags };
}

function defaultSanitizedPath(inputPath) {
  const parsed = path.parse(inputPath);
  const ext = parsed.ext || '.json';
  return path.join(parsed.dir || '.', `${parsed.name}.sanitized${ext}`);
}

function writeOptionalOutput(outPath, content) {
  if (!outPath) return null;
  const resolved = path.resolve(outPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, content.endsWith('\n') ? content : content + '\n', 'utf8');
  return resolved;
}

function readWorkflowFromGitRef(gitRef, filePath, { lang } = {}) {
  const isEn = resolveLang(lang) === 'en';
  const absFile = path.resolve(filePath);
  if (!fs.existsSync(absFile)) {
    throw new Error(isEn ? `File not found: ${filePath}` : `文件不存在: ${filePath}`);
  }
  let repoRoot;
  try {
    repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: path.dirname(absFile),
      encoding: 'utf8',
    }).trim();
  } catch (err) {
    throw new Error(
      isEn
        ? `Failed to locate Git repository root for ${filePath}: ${err.message}`
        : `无法定位 ${filePath} 所属的 Git 仓库根目录: ${err.message}`
    );
  }
  const realpath = fs.realpathSync.native || fs.realpathSync;
  const realRepoRoot = realpath(repoRoot);
  const realAbsFile = realpath(absFile);
  const relPosix = path.relative(realRepoRoot, realAbsFile).split(path.sep).join('/');
  let rawJson;
  try {
    rawJson = execFileSync('git', ['show', `${gitRef}:${relPosix}`], {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024,
    });
  } catch (err) {
    throw new Error(
      isEn
        ? `Failed to read "${gitRef}:${relPosix}" from Git history: ${err.message}`
        : `无法从 Git 历史读取 "${gitRef}:${relPosix}": ${err.message}`
    );
  }
  try {
    return JSON.parse(rawJson);
  } catch (err) {
    throw new Error(
      isEn
        ? `Git revision "${gitRef}:${relPosix}" is not valid JSON: ${err.message}`
        : `Git 历史版本 "${gitRef}:${relPosix}" 不是合法 JSON: ${err.message}`
    );
  }
}

function runCli(argv = process.argv.slice(2), io = { stdout: console.log, stderr: console.error }) {
  const hintLang = preScanLangFromArgv(argv);
  let parsed;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    io.stderr(hintLang === 'en' ? `❌ Invalid arguments: ${err.message}` : `❌ 参数错误: ${err.message}`);
    return 1;
  }

  const { positionals, flags } = parsed;
  const lang = flags.lang;
  const isEn = lang === 'en';
  const useColor = flags.noColor ? false : process.stdout.isTTY && !process.env.NO_COLOR;

  if (flags.version) {
    io.stdout(pkg.version);
    return 0;
  }

  if (flags.help || positionals.length === 0) {
    io.stdout(buildHelpText(lang));
    return 0;
  }

  const command = positionals[0];
  const args = positionals.slice(1);

  try {
    switch (command) {
      case 'demo': {
        const demoData = runDemo({ lang });
        if (flags.format === 'html') {
          const html = formatDemoReport(demoData, { format: 'html', lang });
          if (flags.out) writeOptionalOutput(flags.out, html);
          io.stdout(html);
          return 0;
        }

        let savedHtmlPath = null;
        if (flags.out && !flags.formatExplicit) {
          const html = formatDemoReport(demoData, { format: 'html', lang });
          savedHtmlPath = writeOptionalOutput(flags.out, html);
        }

        const formatted = formatDemoReport(demoData, {
          format: flags.format,
          color: useColor,
          lang,
          savedHtmlPath,
        });
        if (flags.out && flags.formatExplicit) {
          writeOptionalOutput(flags.out, formatted);
        }
        io.stdout(formatted);
        return 0;
      }

      case 'diff': {
        let oldWf;
        let newWf;
        if (flags.git) {
          if (args.length < 1) {
            throw new Error(
              isEn
                ? 'Usage: n8n-xray diff --git <ref> <workflow.json> [--format text|markdown|json|html]'
                : '用法: n8n-xray diff --git <ref> <workflow.json> [--format text|markdown|json|html]'
            );
          }
          oldWf = readWorkflowFromGitRef(flags.git, args[0], { lang });
          newWf = readJsonFile(args[0], { lang });
        } else {
          if (args.length < 2) {
            throw new Error(
              isEn
                ? 'Usage: n8n-xray diff <old.json> <new.json> [--format text|markdown|json|html]'
                : '用法: n8n-xray diff <old.json> <new.json> [--format text|markdown|json|html]'
            );
          }
          oldWf = readJsonFile(args[0], { lang });
          newWf = readJsonFile(args[1], { lang });
        }
        const diffRes = diffWorkflows(oldWf, newWf, { lang });
        const formatted = formatDiffReport(diffRes, {
          format: flags.format,
          color: useColor,
          lang,
          oldWf,
          newWf,
        });
        if (flags.out) writeOptionalOutput(flags.out, formatted);
        io.stdout(formatted);
        return 0;
      }

      case 'check':
      case 'lint': {
        if (args.length < 1) {
          throw new Error(
            isEn
              ? `Usage: n8n-xray ${command} <workflow.json|dir> [--sanitize [out.json]] [--format text|markdown|json|html|sarif]`
              : `用法: n8n-xray ${command} <workflow.json|dir> [--sanitize [out.json]] [--format text|markdown|json|html|sarif]`
          );
        }
        const targetPath = args[0];
        const resolvedTarget = path.resolve(targetPath);
        const config = loadConfig(resolvedTarget, flags.config, { lang });
        const effLang = flags.langExplicit ? lang : config.lang || lang;
        const effStrict = flags.strictExplicit ? flags.strict : Boolean(config.strict);

        if (fs.existsSync(resolvedTarget) && fs.statSync(resolvedTarget).isDirectory()) {
          const scanRes = scanDirectory(targetPath, {
            strict: effStrict,
            lang: effLang,
            config,
            _collectWorkflows: flags.format === 'html',
          });
          const formatted =
            flags.format === 'sarif'
              ? formatSarifReport(scanRes)
              : formatDirectoryLintReport(scanRes, {
                  format: flags.format,
                  color: useColor,
                  lang: effLang,
                });
          if (flags.out) {
            writeOptionalOutput(flags.out, formatted);
          }
          if (!flags.out || !flags.githubAnnotations) {
            io.stdout(formatted);
          }
          if (flags.githubAnnotations) {
            const annotations = scanRes.results
              .filter((r) => r.findings.length > 0)
              .map((r) => formatGithubAnnotations(r, path.join(targetPath, r.relativePath), { lang: effLang }))
              .join('\n');
            if (annotations) io.stdout(annotations);
          }
          return scanRes.passed ? 0 : 1;
        }

        const wf = readJsonFile(targetPath, { lang: effLang });
        const lintRes = lintWorkflow(wf, { strict: effStrict, lang: effLang, config });

        let sanitizeSummary = null;
        if (flags.sanitize) {
          const targetOut = flags.sanitizeOut || defaultSanitizedPath(targetPath);
          const { sanitizedWorkflow, stats } = sanitizeWorkflow(wf, { config });
          writeJsonFile(targetOut, sanitizedWorkflow);
          sanitizeSummary = {
            outputPath: targetOut,
            stats,
          };
        }

        const formatted =
          flags.format === 'sarif'
            ? formatSarifReport(lintRes, { targetPath })
            : formatLintReport(lintRes, {
                format: flags.format,
                color: useColor,
                sanitizeSummary,
                lang: effLang,
                workflow: wf,
                targetPath,
              });

        if (flags.out) {
          writeOptionalOutput(flags.out, formatted);
        }
        if (!flags.out || !flags.githubAnnotations) {
          io.stdout(formatted);
        }
        if (flags.githubAnnotations && lintRes.findings.length > 0) {
          io.stdout(formatGithubAnnotations(lintRes, targetPath, { lang: effLang }));
        }

        return lintRes.passed ? 0 : 1;
      }

      case 'sanitize': {
        if (args.length < 1) {
          throw new Error(
            isEn
              ? 'Usage: n8n-xray sanitize <in.json> [-o <out.json>] [--config <path>]'
              : '用法: n8n-xray sanitize <in.json> [-o <out.json>] [--config <path>]'
          );
        }
        const inPath = args[0];
        const outPath = flags.out || args[1] || defaultSanitizedPath(inPath);
        const config = loadConfig(path.resolve(inPath), flags.config, { lang });
        const effLang = flags.langExplicit ? lang : config.lang || lang;
        const effEn = effLang === 'en';
        const wf = readJsonFile(inPath, { lang: effLang });
        const { sanitizedWorkflow, stats } = sanitizeWorkflow(wf, { config });
        writeJsonFile(outPath, sanitizedWorkflow);
        const c = createColorizer(useColor);
        io.stdout(
          c.green(
            effEn
              ? `🧼 Sanitization complete: ${outPath}\n` +
                  `   Redacted ${stats.secretsRedacted} secret(s) | ${stats.webhooksRedacted} private webhook(s) | ${stats.piiRedacted} PII item(s) | ${stats.credentialsScrubbed} credential ID(s)` +
                  (stats.pinDataCleared ? ' | cleared pinData' : '')
              : `🧼 脱敏完成: ${outPath}\n` +
                  `   已清理明文密钥 ${stats.secretsRedacted} 处 | 私密 Webhook ${stats.webhooksRedacted} 处 | 隐私数据 ${stats.piiRedacted} 处 | 脱敏凭证 ID ${stats.credentialsScrubbed} 处` +
                  (stats.pinDataCleared ? ' | 已清空 pinData' : '')
          )
        );
        return 0;
      }

      case 'pull': {
        return (async () => {
          try {
            const res = await pullWorkflowsFromN8n({
              baseUrl: flags.url || undefined,
              apiKey: flags.apiKey || undefined,
              outDir: flags.out || './workflows',
              activeOnly: flags.activeOnly,
              limit: flags.limit !== null ? Number(flags.limit) : undefined,
              lang,
            });
            if (flags.format === 'json') {
              io.stdout(JSON.stringify(res, null, 2));
            } else {
              const c = createColorizer(useColor);
              const lines = [];
              lines.push(
                c.green(
                  isEn
                    ? `📥 Pulled ${res.count} workflow(s) from ${res.baseUrl} (${res.pagesFetched} page(s)) -> ${res.outDir}`
                    : `📥 已从 ${res.baseUrl} 拉取 ${res.count} 个工作流（共 ${res.pagesFetched} 页）-> ${res.outDir}`
                )
              );
              for (const f of res.files) {
                lines.push(
                  `  - ${f.fileName} (${f.nodeCount} nodes${f.active ? ', active' : ''})`
                );
              }
              io.stdout(lines.join('\n'));
            }
            return 0;
          } catch (err) {
            io.stderr(isEn ? `❌ Execution failed: ${err.message}` : `❌ 执行失败: ${err.message}`);
            return 1;
          }
        })();
      }

      case 'test': {
        if (args.length < 1 || !flags.mock) {
          throw new Error(
            isEn
              ? 'Usage: n8n-xray test <workflow.json> --mock <mock.json> [--from <nodeName>]'
              : '用法: n8n-xray test <workflow.json> --mock <mock.json> [--from <nodeName>]'
          );
        }
        const wf = readJsonFile(args[0], { lang });
        const mockPack = readJsonFile(flags.mock, { lang });
        const replayRes = replayWorkflow(wf, mockPack, {
          fromNode: flags.from || undefined,
          lang,
        });
        const formatted = formatReplayReport(replayRes, {
          format: flags.format,
          color: useColor,
          lang,
          workflow: wf,
        });
        if (flags.out) writeOptionalOutput(flags.out, formatted);
        io.stdout(formatted);
        return replayRes.passed ? 0 : 1;
      }

      case 'extract-mock': {
        if (flags.executionId) {
          return (async () => {
            try {
              const execJson = await fetchExecutionFromN8n({
                baseUrl: flags.url || undefined,
                apiKey: flags.apiKey || undefined,
                executionId: flags.executionId,
                lang,
              });
              const mockObj = extractMockFromExecution(execJson, { nodeName: flags.node, lang });
              const outPath = flags.out || `execution-${flags.executionId}.mock.json`;
              writeJsonFile(outPath, mockObj);
              const c = createColorizer(useColor);
              io.stdout(
                c.green(
                  isEn
                    ? `📦 Extracted offline replay mock pack from execution #${flags.executionId} -> ${outPath}\n` +
                        `   Entry node: [${mockObj.fromNode}] | Input items: ${mockObj.inputItems.length} | Upstream node snapshots: ${Object.keys(mockObj.nodeOutputs).length}`
                    : `📦 已从执行记录 #${flags.executionId} 提取报错现场 Mock 回放包 -> ${outPath}\n` +
                        `   起始节点: [${mockObj.fromNode}] | 输入条数: ${mockObj.inputItems.length} | 上游快照节点数: ${Object.keys(mockObj.nodeOutputs).length}`
                )
              );
              return 0;
            } catch (err) {
              io.stderr(isEn ? `❌ Execution failed: ${err.message}` : `❌ 执行失败: ${err.message}`);
              return 1;
            }
          })();
        }

        if (args.length < 1) {
          throw new Error(
            isEn
              ? 'Usage: n8n-xray extract-mock <execution-or-workflow.json> --node <nodeName> [-o <mock.json>] (or --execution-id <id>)'
              : '用法: n8n-xray extract-mock <execution-or-workflow.json> --node <目标节点名> [-o <mock.json>]（或使用 --execution-id <id>）'
          );
        }
        const sourcePath = args[0];
        const sourceJson = readJsonFile(sourcePath, { lang });
        const mockObj = extractMockFromExecution(sourceJson, { nodeName: flags.node, lang });
        const outPath =
          flags.out ||
          path.join(
            path.dirname(sourcePath),
            `${path.parse(sourcePath).name}.mock.json`
          );
        writeJsonFile(outPath, mockObj);
        const c = createColorizer(useColor);
        io.stdout(
          c.green(
            isEn
              ? `📦 Extracted offline replay mock pack -> ${outPath}\n` +
                  `   Entry node: [${mockObj.fromNode}] | Input items: ${mockObj.inputItems.length} | Upstream node snapshots: ${Object.keys(mockObj.nodeOutputs).length}`
              : `📦 已提取报错现场 Mock 回放包 -> ${outPath}\n` +
                  `   起始节点: [${mockObj.fromNode}] | 输入条数: ${mockObj.inputItems.length} | 上游快照节点数: ${Object.keys(mockObj.nodeOutputs).length}`
          )
        );
        return 0;
      }

      case 'pr-report': {
        let oldWf = null;
        let newWf = null;
        let oldPath = '';
        let newPath = '';

        if (flags.newOnly) {
          if (args.length < 1) {
            throw new Error(
              isEn
                ? 'Usage: n8n-xray pr-report --new-only <new.json> [--out <report.md>]'
                : '用法: n8n-xray pr-report --new-only <new.json> [--out <report.md>]'
            );
          }
          newPath = args[0];
          newWf = readJsonFile(newPath, { lang });
        } else {
          if (args.length < 2) {
            throw new Error(
              isEn
                ? 'Usage: n8n-xray pr-report <old.json> <new.json> [--out <report.md>] (or use --new-only <new.json>)'
                : '用法: n8n-xray pr-report <old.json> <new.json> [--out <report.md>]（或使用 --new-only <new.json>）'
            );
          }
          oldPath = args[0];
          newPath = args[1];
          oldWf = readJsonFile(oldPath, { lang });
          newWf = readJsonFile(newPath, { lang });
        }

        const prFormat = flags.formatExplicit ? flags.format : 'markdown';
        const report = generatePrReport({
          oldWf,
          newWf,
          newOnly: flags.newOnly,
          oldPath,
          oldLabel: flags.oldLabel ?? '',
          newPath,
          strict: flags.strict,
          lang,
          format: prFormat,
        });

        const rendered =
          prFormat === 'html'
            ? report.html
            : prFormat === 'json'
            ? JSON.stringify(report, null, 2)
            : report.markdown;

        if (flags.out) {
          writeOptionalOutput(flags.out, rendered);
        }
        if (!flags.out || !flags.githubAnnotations) {
          io.stdout(rendered);
        }
        if (flags.githubAnnotations && report.lintResult.findings.length > 0) {
          io.stdout(formatGithubAnnotations(report.lintResult, newPath, { lang }));
        }

        return report.passed ? 0 : 1;
      }

      case 'truncate-report': {
        if (args.length < 1) {
          throw new Error(
            isEn
              ? 'Usage: n8n-xray truncate-report <in.md> --max <chars> [--lang zh|en] [-o <out.md>]'
              : '用法: n8n-xray truncate-report <in.md> --max <chars> [--lang zh|en] [-o <out.md>]'
          );
        }
        const inPath = path.resolve(args[0]);
        if (!fs.existsSync(inPath)) {
          throw new Error(
            isEn ? `File does not exist: ${args[0]}` : `文件不存在: ${args[0]}`
          );
        }
        const rawMd = fs.readFileSync(inPath, 'utf8');
        const maxChars = flags.max !== null ? Number(flags.max) : 60000;
        const maxBytes = flags.maxBytes !== null ? Number(flags.maxBytes) : undefined;
        const truncated = truncateReport(rawMd, {
          max: maxChars,
          maxBytes,
          lang,
        });
        if (flags.out) {
          const resolvedOut = path.resolve(flags.out);
          fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
          fs.writeFileSync(resolvedOut, truncated, 'utf8');
        }
        io.stdout(truncated);
        return 0;
      }

      case 'init': {
        const targetDir = flags.dir || args[0] || process.cwd();
        const initRes = initRepository({
          dir: targetDir,
          workflowsDir: flags.workflows,
          hooksOnly: flags.hooksOnly,
          ciOnly: flags.ciOnly,
          force: flags.force,
          lang,
        });
        const formatted =
          flags.format === 'json'
            ? JSON.stringify(initRes, null, 2)
            : formatInitReport(initRes, { color: useColor, lang });
        if (flags.out) writeOptionalOutput(flags.out, formatted);
        io.stdout(formatted);
        return 0;
      }

      default:
        throw new Error(
          isEn
            ? `Unknown subcommand: "${command}" (run n8n-xray --help to see available commands)`
            : `未知子命令: "${command}"（执行 n8n-xray --help 查看可用命令）`
        );
    }
  } catch (err) {
    io.stderr(isEn ? `❌ Execution failed: ${err.message}` : `❌ 执行失败: ${err.message}`);
    return 1;
  }
}

module.exports = {
  runCli,
  parseCliArgs,
  buildHelpText,
};
