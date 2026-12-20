'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { resolveLang, createColorizer, deepClone, findBestNodeMatch } = require('./utils/helpers');
const {
  isStickyNote,
  isErrorTriggerNode,
  isProductionTriggerNode,
  isLoopGuardNode,
  isMaxLimitGuardNode,
  isAiOrLlmNode,
  isPaidOrExternalHttpNode,
  buildWorkflowGraph,
} = require('./utils/graph');
const { extractNodeReferencesFromParameters } = require('./utils/expression');
const { renderLintHtmlReport, renderDirectoryHtmlReport } = require('./htmlReport');
const {
  compileCustomSecretRegex,
  isAllowlistedValue,
  matchesIgnorePatterns,
  parseNodeIgnoreDirectives,
} = require('./config');
const pkg = require('../package.json');

const PLACEHOLDER_WORD_RE =
  /(?:your|here|replace|insert|enter|example|placeholder|dummy|changeme|change[_-\s]?me|todo|redacted|sanitized)/i;

const SENSITIVE_KEY_RE =
  /(?:^|[_-])(?:api[_-]?key|apikey|secret|secret[_-]?key|password|passwd|access[_-]?token|auth[_-]?token|private[_-]?key|client[_-]?secret|webhook[_-]?key|webhook[_-]?token)$|^(?:apiKey|secretKey|accessToken|authToken|privateKey|clientSecret|webhookKey|x-api-key|authorization)$/i;

const CONFIG_ENUM_ALLOWLIST = new Set([
  'header',
  'headers',
  'bearer',
  'query',
  'cookie',
  'cookies',
  'body',
  'basic',
  'digest',
  'oauth',
  'oauth1',
  'oauth2',
  'none',
  'null',
  'undefined',
  'true',
  'false',
  'custom',
  'default',
  'enabled',
  'disabled',
  'active',
  'inactive',
  'string',
  'number',
  'boolean',
  'object',
  'array',
  'json',
  'text',
  'form',
  'manual',
  'automatic',
  'auto',
  'predefined',
  'generic',
  'credentials',
  'credential',
  'env',
  'environment',
  'production',
  'staging',
  'development',
  'sha256',
  'hmac',
  'hs256',
  'rs256',
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'optional',
  'required',
]);

const PHONE_CONTEXT_KEY_RE =
  /(?:phone|mobile|tel|telephone|cell|contact|sms|whatsapp|手机|电话|联系方式|手机号)/i;

const PHONE_INLINE_CONTEXT_RE =
  /(?:phone|mobile|tel|contact|sms|手机|电话|联系方式|手机号)\s*[:=："'`\s]{0,6}$/i;

const SECRET_PATTERNS = [
  {
    kindZh: 'PEM 私钥明文块',
    kindEn: 'plaintext PEM private key block',
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/g,
    sanitizeAs: 'pem',
  },
  {
    kindZh: '数据库连接串明文密码 (DB Connection URI)',
    kindEn: 'database connection URI password',
    regex: /((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|mssql):\/\/[^:\s'"`]+:)(?!<YOUR_|\{\{)([^@\s'"`]+)(@[^\s'"`]+)/gi,
    sanitizeAs: 'db_uri',
  },
  {
    kindZh: '硬编码 JWT Token',
    kindEn: 'hardcoded JWT token',
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    sanitizeAs: 'token',
  },
  {
    kindZh: 'OpenAI / DeepSeek / Anthropic API Key',
    kindEn: 'OpenAI / DeepSeek / Anthropic API Key',
    regex: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g,
    sanitizeAs: 'token',
  },
  {
    kindZh: 'AWS Access Key ID',
    kindEn: 'AWS Access Key ID',
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
    sanitizeAs: 'token',
  },
  {
    kindZh: '阿里云 AccessKey ID',
    kindEn: 'Alibaba Cloud AccessKey ID',
    regex: /\bLTAI[A-Za-z0-9]{12,24}\b/g,
    sanitizeAs: 'token',
  },
  {
    kindZh: '腾讯云 SecretId',
    kindEn: 'Tencent Cloud SecretId',
    regex: /\bAKID[A-Za-z0-9]{16,32}\b/g,
    sanitizeAs: 'token',
  },
  {
    kindZh: 'GitHub Personal Access Token',
    kindEn: 'GitHub Personal Access Token',
    regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
    sanitizeAs: 'token',
  },
  {
    kindZh: 'Google API Key',
    kindEn: 'Google API Key',
    regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g,
    sanitizeAs: 'token',
  },
  {
    kindZh: 'Slack API Token',
    kindEn: 'Slack API Token',
    regex: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g,
    sanitizeAs: 'token',
  },
  {
    kindZh: '硬编码 Bearer Token',
    kindEn: 'hardcoded Bearer token',
    regex: /\bBearer\s+(?!\{\{|\$[A-Za-z_]|<YOUR_|YOUR_)[A-Za-z0-9._~+/=-]{16,}\b/g,
    sanitizeAs: 'bearer',
  },
];

const WEBHOOK_PATTERNS = [
  {
    kindZh: '飞书/Lark 机器人私密 Webhook',
    kindEn: 'Feishu/Lark private bot webhook URL',
    regex: /(?:https?:\/\/)?open\.(?:feishu|larksuite)\.cn\/open-apis\/bot\/v2\/hook\/(?!<YOUR_|\{\{)[A-Za-z0-9-]{8,}/g,
    replacement: 'https://open.feishu.cn/open-apis/bot/v2/hook/<YOUR_WEBHOOK_KEY>',
  },
  {
    kindZh: '企业微信机器人私密 Webhook',
    kindEn: 'WeCom private bot webhook URL',
    regex: /(?:https?:\/\/)?qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=(?!<YOUR_|\{\{)[A-Za-z0-9-]{8,}/g,
    replacement: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=<YOUR_WEBHOOK_KEY>',
  },
  {
    kindZh: '钉钉机器人私密 Webhook',
    kindEn: 'DingTalk private bot webhook URL',
    regex: /(?:https?:\/\/)?oapi\.dingtalk\.com\/robot\/send\?access_token=(?!<YOUR_|\{\{)[A-Za-z0-9_-]{8,}/g,
    replacement: 'https://oapi.dingtalk.com/robot/send?access_token=<YOUR_WEBHOOK_KEY>',
  },
  {
    kindZh: 'Slack 私密 Incoming Webhook',
    kindEn: 'Slack private incoming webhook URL',
    regex: /(?:https?:\/\/)?hooks\.slack\.com\/services\/(?!<YOUR_|\{\{)[A-Za-z0-9/_-]{12,}/g,
    replacement: 'https://hooks.slack.com/services/<YOUR_WEBHOOK_KEY>',
  },
  {
    kindZh: 'Discord 私密 Webhook',
    kindEn: 'Discord private webhook URL',
    regex: /(?:https?:\/\/)?(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/[0-9]+\/(?!<YOUR_|\{\{)[A-Za-z0-9_-]{12,}/g,
    replacement: 'https://discord.com/api/webhooks/<YOUR_WEBHOOK_ID>/<YOUR_WEBHOOK_TOKEN>',
  },
  {
    kindZh: 'Telegram Bot 私密 Token URL',
    kindEn: 'Telegram bot private token URL',
    regex: /(?:https?:\/\/)?api\.telegram\.org\/bot[0-9]{6,}:(?!<YOUR_|\{\{)[A-Za-z0-9_-]{20,}/g,
    replacement: 'https://api.telegram.org/bot<YOUR_BOT_TOKEN>',
  },
  {
    kindZh: 'URL 查询参数明文密钥',
    kindEn: 'URL query parameter plaintext secret',
    regex: /([?&](?:api_key|apikey|access_token|auth_token|secret|webhook_key)=)(?!<YOUR_|\{\{)[A-Za-z0-9._-]{12,}/gi,
    replacement: '$1<YOUR_API_KEY>',
  },
  {
    kindZh: '内网私有 IP 地址暴露',
    kindEn: 'internal private IP address exposure',
    regex: /https?:\/\/(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?::\d+)?/g,
    replacement: 'https://internal-api.example.com',
  },
];

function maskSecretPreview(raw) {
  const s = String(raw || '').replace(/\s+/g, ' ');
  if (s.length <= 12) return '***';
  return `${s.slice(0, 8)}...${s.slice(-4)}`;
}

function hasHighConfidenceSecretPattern(str) {
  if (typeof str !== 'string' || !str) return false;
  for (const pat of SECRET_PATTERNS) {
    if (pat.sanitizeAs !== 'token' && pat.sanitizeAs !== 'pem') continue;
    pat.regex.lastIndex = 0;
    if (pat.regex.test(str)) return true;
  }
  return false;
}

function isPureDynamicOrPlaceholder(val) {
  if (typeof val !== 'string') return true;
  const trimmed = val.trim();
  if (!trimmed) return true;
  if (hasHighConfidenceSecretPattern(trimmed)) return false;

  // Strip leading n8n expression '=' prefix(es) and optional 'Bearer ' prefix
  let body = trimmed.replace(/^=+/, '').trim();
  if (/^bearer\s+/i.test(body)) {
    body = body.replace(/^bearer\s+/i, '').trim();
  }
  if (!body) return true;

  // Pure n8n dynamic expression(s) such as `={{ $env.API_KEY }}` or `=Bearer {{ $json.token }}`
  if (/\{\{[\s\S]*\}\}/.test(body)) {
    const strippedExpr = body.replace(/\{\{[\s\S]*?\}\}/g, '').trim();
    if (strippedExpr === '') return true;
  }

  // Angle-bracket template tokens such as `<token>`, `<YOUR_API_KEY>`, `<your-api-key>`, `<REDACTED_PHONE>`
  if (/^<[A-Za-z0-9_.:/\s-]{1,80}>$/.test(body)) {
    return true;
  }

  // Strip outer wrapping delimiters (<...>, {{...}}, [...], (...), quotes)
  const unwrapped = body
    .replace(/^(?:<+|\{\{+|\(+|\[+|['"`]+)+/, '')
    .replace(/(?:>+|\}\}+|\)+|\]+|['"`]+)+$/, '')
    .trim();

  if (!unwrapped) return true;

  // Pure mask/filler runs composed solely of x, *, ., _, -
  if (/^[xX*._-]+$/.test(unwrapped)) {
    return true;
  }

  // Common template-author placeholder keywords (case-insensitive)
  if (PLACEHOLDER_WORD_RE.test(unwrapped)) {
    return true;
  }

  return false;
}

function isWebhookMatchPlaceholder(pat, rawMatch) {
  if (pat.replacement === 'https://internal-api.example.com') return false;
  const tailMatch = /[/:=]([^/:=?&]+)$/.exec(rawMatch);
  if (tailMatch && isPureDynamicOrPlaceholder(tailMatch[1])) {
    return true;
  }
  return false;
}

function isSecretPatternMatchPlaceholder(pat, matchArr) {
  if (pat.sanitizeAs === 'bearer') {
    const tokenPart = matchArr[0].replace(/^Bearer\s+/i, '');
    return isPureDynamicOrPlaceholder(tokenPart);
  }
  if (pat.sanitizeAs === 'db_uri') {
    return isPureDynamicOrPlaceholder(matchArr[2]);
  }
  return false;
}

function isLikelyPlaintextSecretValue(val) {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (isPureDynamicOrPlaceholder(trimmed)) return false;
  const clean = trimmed.replace(/^=+/, '').trim();
  if (CONFIG_ENUM_ALLOWLIST.has(clean.toLowerCase())) return false;
  if (clean.length < 8) return false;

  if (/^[A-Za-z]+$/.test(clean) && clean.length < 20) {
    return false;
  }
  if (/^[a-z]+(?:[_-][a-z]+)+$/i.test(clean) && !/\d/.test(clean) && clean.length < 16) {
    return false;
  }

  const hasDigitOrSymbol = /[0-9!@#$%^&*+=._/-]/.test(clean);
  const hasLetter = /[A-Za-z]/.test(clean);
  return clean.length >= 12 || (hasLetter && hasDigitOrSymbol);
}

function tryParseRawJsonContainer(str) {
  if (typeof str !== 'string') return null;
  const trimmed = str.trim();
  if (trimmed.startsWith('=')) return null;
  if (
    !(trimmed.startsWith('{') && trimmed.endsWith('}')) &&
    !(trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function scanValueForSecrets(
  value,
  { nodeName, locationPath, findings, isEn = false, customSecrets = [], allowlist = [] }
) {
  if (typeof value === 'string') {
    if (value.trim().length === 0) return false;

    const parsedJson = tryParseRawJsonContainer(value);
    if (parsedJson) {
      return scanValueForSecrets(parsedJson, {
        nodeName,
        locationPath: `${locationPath}(json)`,
        findings,
        isEn,
        customSecrets,
        allowlist,
      });
    }

    let matchedByPattern = false;

    for (const pat of WEBHOOK_PATTERNS) {
      pat.regex.lastIndex = 0;
      let m;
      while ((m = pat.regex.exec(value)) !== null) {
        if (isWebhookMatchPlaceholder(pat, m[0])) continue;
        if (isAllowlistedValue(m[0], allowlist)) continue;
        matchedByPattern = true;
        findings.push({
          ruleId: 'SEC001',
          severity: 'error',
          nodeName,
          path: locationPath,
          message: isEn
            ? `Hardcoded ${pat.kindEn} detected in configuration (${maskSecretPreview(m[0])})`
            : `检测到${pat.kindZh}写死在配置中 (${maskSecretPreview(m[0])})`,
          suggestion: isEn
            ? 'Use environment expression `={{ $env.WEBHOOK_URL }}` or run `n8n-xray check --sanitize` to scrub secrets'
            : '请改用环境变量 `={{ $env.WEBHOOK_URL }}` 或执行 `n8n-xray check --sanitize` 一键脱敏',
        });
      }
    }

    for (const pat of SECRET_PATTERNS) {
      pat.regex.lastIndex = 0;
      let m;
      while ((m = pat.regex.exec(value)) !== null) {
        if (pat.sanitizeAs === 'bearer' && (/\bsk-/.test(m[0]) || /\beyJ/.test(m[0]))) continue;
        if (isSecretPatternMatchPlaceholder(pat, m)) continue;
        if (isAllowlistedValue(m[0], allowlist)) continue;
        matchedByPattern = true;
        findings.push({
          ruleId: 'SEC001',
          severity: 'error',
          nodeName,
          path: locationPath,
          message: isEn
            ? `Hardcoded ${pat.kindEn} detected in plaintext (${maskSecretPreview(m[0])})`
            : `检测到${pat.kindZh}明文硬编码 (${maskSecretPreview(m[0])})`,
          suggestion: isEn
            ? 'Migrate to n8n Credentials store or reference `={{ $env.API_KEY }}`'
            : '请迁移至 n8n Credentials 凭证管理或使用 `={{ $env.API_KEY }}` 引用环境变量',
        });
      }
    }

    for (const custom of customSecrets) {
      const re = compileCustomSecretRegex(custom);
      if (!re) continue;
      let m;
      while ((m = re.exec(value)) !== null) {
        if (!m[0]) {
          re.lastIndex += 1;
          continue;
        }
        if (isPureDynamicOrPlaceholder(m[0])) continue;
        if (isAllowlistedValue(m[0], allowlist)) continue;
        matchedByPattern = true;
        findings.push({
          ruleId: 'SEC001',
          severity: 'error',
          nodeName,
          path: locationPath,
          message: isEn
            ? `Hardcoded custom secret (${custom.name}) detected in plaintext (${maskSecretPreview(m[0])})`
            : `检测到自定义敏感规则 (${custom.name}) 明文硬编码 (${maskSecretPreview(m[0])})`,
          suggestion: isEn
            ? 'Migrate to n8n Credentials store or run `n8n-xray check --sanitize` to replace with `<YOUR_CUSTOM_SECRET>`'
            : '请迁移至 n8n Credentials 或执行 `n8n-xray check --sanitize` 一键脱敏为 `<YOUR_CUSTOM_SECRET>`',
        });
      }
    }

    return matchedByPattern;
  }

  if (Array.isArray(value)) {
    value.forEach((item, idx) => {
      scanValueForSecrets(item, {
        nodeName,
        locationPath: `${locationPath}[${idx}]`,
        findings,
        isEn,
        customSecrets,
        allowlist,
      });
    });
    return false;
  }

  if (value && typeof value === 'object') {
    if (
      typeof value.name === 'string' &&
      typeof value.value === 'string' &&
      SENSITIVE_KEY_RE.test(value.name.trim())
    ) {
      const hitPattern = scanValueForSecrets(value.value, {
        nodeName,
        locationPath: `${locationPath}.value(${value.name})`,
        findings,
        isEn,
        customSecrets,
        allowlist,
      });
      if (!hitPattern && isLikelyPlaintextSecretValue(value.value) && !isAllowlistedValue(value.value, allowlist)) {
        findings.push({
          ruleId: 'SEC001',
          severity: 'error',
          nodeName,
          path: `${locationPath}.value(${value.name})`,
          message: isEn
            ? `Sensitive header/parameter "${value.name}" contains hardcoded plaintext secret (${maskSecretPreview(value.value)})`
            : `敏感请求头/参数 "${value.name}" 存在明文密钥硬编码 (${maskSecretPreview(value.value)})`,
          suggestion: isEn
            ? 'Use n8n Header Auth credentials or `={{ $env.API_KEY }}` environment variable'
            : '请改用 n8n Header Auth 凭证或 `={{ $env.API_KEY }}` 环境变量',
        });
      }
      return true;
    }

    for (const [k, v] of Object.entries(value)) {
      const nextPath = locationPath ? `${locationPath}.${k}` : k;
      if (typeof v === 'string' && SENSITIVE_KEY_RE.test(k)) {
        const hitPattern = scanValueForSecrets(v, {
          nodeName,
          locationPath: nextPath,
          findings,
          isEn,
          customSecrets,
          allowlist,
        });
        if (!hitPattern && isLikelyPlaintextSecretValue(v) && !isAllowlistedValue(v, allowlist)) {
          const envVarName = k.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
          findings.push({
            ruleId: 'SEC001',
            severity: 'error',
            nodeName,
            path: nextPath,
            message: isEn
              ? `Sensitive field "${k}" contains hardcoded plaintext credential (${maskSecretPreview(v)})`
              : `敏感属性 "${k}" 存在明文硬编码凭证 (${maskSecretPreview(v)})`,
            suggestion: isEn
              ? `Use \`={{ $env.${envVarName} }}\` or n8n Credentials store`
              : `请改用 \`={{ $env.${envVarName} }}\` 或 n8n Credentials`,
          });
        }
      } else {
        scanValueForSecrets(v, {
          nodeName,
          locationPath: nextPath,
          findings,
          isEn,
          customSecrets,
          allowlist,
        });
      }
    }
  }
  return false;
}

/**
 * Runs all static safety, integrity, loop, and production reliability checks on a workflow JSON.
 */
function lintWorkflow(workflow, { strict, lang, config } = {}) {
  const effectiveConfig = config && typeof config === 'object' ? config : {};
  const effectiveStrict = strict !== undefined ? Boolean(strict) : Boolean(effectiveConfig.strict);
  const resolvedLang = resolveLang(lang !== undefined ? lang : effectiveConfig.lang);
  const isEn = resolvedLang === 'en';
  const customSecrets = Array.isArray(effectiveConfig.customSecrets) ? effectiveConfig.customSecrets : [];
  const allowlist = Array.isArray(effectiveConfig.allowlist) ? effectiveConfig.allowlist : [];
  const ruleOverrides = effectiveConfig.rules && typeof effectiveConfig.rules === 'object' ? effectiveConfig.rules : {};
  const rawFindings = [];
  const findings = rawFindings;
  const graph = buildWorkflowGraph(workflow);
  const allNodes = graph.nodes;
  const executableNodes = allNodes.filter((n) => n && !isStickyNote(n));
  const existingNodeNames = executableNodes.map((n) => n.name).filter(Boolean);

  // 1. SEC001: Hardcoded Secrets & Private Webhooks
  for (const node of executableNodes) {
    scanValueForSecrets(node.parameters || {}, {
      nodeName: node.name,
      locationPath: 'parameters',
      findings,
      isEn,
      customSecrets,
      allowlist,
    });
  }
  if (workflow?.pinData && Object.keys(workflow.pinData).length > 0) {
    for (const [pinnedNodeName, pinnedVal] of Object.entries(workflow.pinData)) {
      scanValueForSecrets(pinnedVal, {
        nodeName: pinnedNodeName,
        locationPath: `pinData.${pinnedNodeName}`,
        findings,
        isEn,
        customSecrets,
        allowlist,
      });
    }
  }

  // 2. REF001 & REF002: Broken Node Rename References & Non-Upstream References
  for (const node of executableNodes) {
    const refs = extractNodeReferencesFromParameters(node.parameters || {}, 'parameters');
    const seenRefs = new Set();
    const ancestors = graph.getAncestors(node.name);

    for (const ref of refs) {
      const dedupKey = `${ref.refNodeName}::${ref.paramPath}`;
      if (seenRefs.has(dedupKey)) continue;
      seenRefs.add(dedupKey);

      if (!graph.nodesByName.has(ref.refNodeName)) {
        const match = findBestNodeMatch(ref.refNodeName, existingNodeNames);
        const renameHint = match
          ? isEn
            ? ` (likely renamed to "${match.name}")`
            : `（疑似已重命名为 "${match.name}"）`
          : '';
        findings.push({
          ruleId: 'REF001',
          severity: 'error',
          nodeName: node.name,
          path: ref.paramPath,
          message: isEn
            ? `References non-existent node "${ref.refNodeName}"${renameHint} in expression: \`${ref.rawMatch}\``
            : `引用了不存在的节点 "${ref.refNodeName}"${renameHint}，表达式片段: \`${ref.rawMatch}\``,
          suggestion: match
            ? isEn
              ? `Update node name in \`${ref.rawMatch}\` to "${match.name}"`
              : `请将 \`${ref.rawMatch}\` 中的节点名更新为 "${match.name}"`
            : isEn
            ? `Verify whether upstream node "${ref.refNodeName}" was deleted or renamed`
            : `请检查上游节点 "${ref.refNodeName}" 是否已被删除或改名`,
        });
      } else if (ref.refNodeName !== node.name && !ancestors.has(ref.refNodeName)) {
        findings.push({
          ruleId: 'REF002',
          severity: 'warning',
          nodeName: node.name,
          path: ref.paramPath,
          message: isEn
            ? `Referenced node "${ref.refNodeName}" is not an upstream ancestor of "${node.name}" (\`${ref.rawMatch}\`)`
            : `引用的节点 "${ref.refNodeName}" 并非当前节点的上游祖先节点 (\`${ref.rawMatch}\`)`,
          suggestion: isEn
            ? `Ensure "${ref.refNodeName}" executes upstream of "${node.name}" to avoid runtime unexecuted-node errors`
            : `请确认 "${ref.refNodeName}" 在执行拓扑中位于 "${node.name}" 之前，否则运行时可能报未执行错误`,
        });
      }
    }
  }

  // 3. LOOP001 & LOOP002: Directed Cycle, Inescapable Multi-Branch Trap & AI Token Burn Detection
  const cycles = graph.findCycles();
  const canTerminateMap = cycles.length > 0 ? graph.computeTerminationMap() : new Map();

  for (const cycle of cycles) {
    const uniqueNames = cycle.slice(0, -1);
    const cycleNodes = uniqueNames.map((name) => graph.nodesByName.get(name)).filter(Boolean);
    const hasGuardNode = cycleNodes.some(isLoopGuardNode);
    const canActuallyEscape =
      hasGuardNode && uniqueNames.every((nName) => canTerminateMap.get(nName) === true);

    const hasMaxLimit = cycleNodes.some(isMaxLimitGuardNode);
    const aiNodes = cycleNodes.filter(isAiOrLlmNode);
    const paidNodes = cycleNodes.filter(isPaidOrExternalHttpNode);
    const cycleDisplay = cycle.join(' -> ');

    if (!canActuallyEscape) {
      const trapReason = hasGuardNode
        ? isEn
          ? `Cycle [${cycleDisplay}] contains a branching node, but EVERY output branch loops back with zero terminating exit!`
          : `环路 [${cycleDisplay}] 虽包含分支节点，但所有输出分支最终均回流进环路无逃逸出口，构成 100% 死循环！`
        : isEn
        ? `Unconditional infinite loop detected with no exit condition: [${cycleDisplay}].`
        : `检测到无退出条件的死循环闭环: [${cycleDisplay}]。`;
      const burnTag =
        aiNodes.length > 0 || paidNodes.length > 0
          ? isEn
            ? ` 🔥 High-Risk Token/Quota Burn Alert (external/AI nodes inside loop: ${paidNodes.map((n) => n.name).join(', ')})!`
            : ` 🔥 Token/额度烧穿高危预警（环内含外部/AI节点: ${paidNodes.map((n) => n.name).join(', ')}）！`
          : '';
      findings.push({
        ruleId: 'LOOP001',
        severity: 'error',
        nodeName: uniqueNames[0],
        path: 'connections',
        message: `${trapReason}${burnTag}`,
        suggestion: isEn
          ? 'Ensure at least one IF / Switch / SplitInBatches branch exits the cycle and add a Limit / max-iteration guard'
          : '请确保环内 IF / Switch / SplitInBatches 至少有一条分支通向环外终止路径，并增加 Limit 最大循环次数保护',
      });
    } else if (aiNodes.length > 0 && !hasMaxLimit) {
      findings.push({
        ruleId: 'LOOP002',
        severity: 'warning',
        nodeName: aiNodes[0].name,
        path: 'connections',
        message: isEn
          ? `🔥 AI Loop Token-Burn Risk: Cycle [${cycleDisplay}] invokes LLM node(s) (${aiNodes.map((n) => n.name).join(', ')}) without a max iteration cap`
          : `🔥 AI 环路烧钱风险预警: 环路 [${cycleDisplay}] 包含大模型节点 (${aiNodes.map((n) => n.name).join(', ')}) 且未检测到最大循环次数限制`,
        suggestion: isEn
          ? 'Add a Limit node or retryCount cap (e.g. <= 3 attempts) to prevent runaway LLM API charges'
          : '建议在环路中增加 Limit 节点或 retryCount 最大重试上限（如 <= 3 次），防止条件恒真烧穿 API 额度',
      });
    }
  }

  // 4. REL001 & REL002: Production Stability & Orphan Nodes
  const prodTriggers = executableNodes.filter(isProductionTriggerNode);
  if (prodTriggers.length > 0) {
    const hasErrorWorkflow = Boolean(workflow?.settings?.errorWorkflow);
    const hasErrorTrigger = executableNodes.some(isErrorTriggerNode);
    const externalNodes = executableNodes.filter(isPaidOrExternalHttpNode);
    const hasNodeLevelFallback =
      externalNodes.length > 0 &&
      externalNodes.every((n) => (n.onError && n.onError !== 'stopWorkflow') || n.continueOnFail === true);

    if (!hasErrorWorkflow && !hasErrorTrigger && !hasNodeLevelFallback) {
      findings.push({
        ruleId: 'REL001',
        severity: 'warning',
        nodeName: prodTriggers[0].name,
        path: 'settings.errorWorkflow',
        message: isEn
          ? `Production workflow (trigger: "${prodTriggers[0].name}") has no Error Workflow alert or node-level fallback configured`
          : `线上自动触发工作流（触发器: "${prodTriggers[0].name}"）未配置 Error Workflow 报错告警通知或节点级容错兜底`,
        suggestion: isEn
          ? 'Bind `errorWorkflow` in Workflow Settings or configure `onError` fallback branches on external requests'
          : '建议在工作流 Settings 中绑定 `errorWorkflow` 告警工作流，或为关键外部请求配置 `onError` 错误分支',
      });
    }
  }

  const orphans = graph.findOrphanNodes();
  for (const orphan of orphans) {
    findings.push({
      ruleId: 'REL002',
      severity: 'warning',
      nodeName: orphan.name,
      path: 'connections',
      message: isEn
        ? `Node "${orphan.name}" (${orphan.type}) has zero incoming or outgoing connections (orphan node)`
        : `节点 "${orphan.name}" (${orphan.type}) 没有任何输入与输出连线，属于孤立废弃节点`,
      suggestion: isEn
        ? 'Remove unused orphan nodes or wire them into the active workflow graph'
        : '请清理无用废弃节点或将其接入主流程，保持工作流拓扑整洁',
    });
  }

  // 5. Apply node-level `@n8n-xray-ignore` directives and `.n8n-xrayrc.json` rule severity overrides
  const nodeIgnoreMap = new Map();
  for (const node of executableNodes) {
    if (node?.name && typeof node.notes === 'string' && node.notes.includes('@n8n-xray-ignore')) {
      nodeIgnoreMap.set(node.name, parseNodeIgnoreDirectives(node.notes));
    }
  }

  const finalFindings = [];
  for (const f of rawFindings) {
    const ruleKey = String(f.ruleId || '').toUpperCase();
    const override = ruleOverrides[ruleKey];
    if (override === 'off') continue;

    const ignoreDir = nodeIgnoreMap.get(f.nodeName);
    if (ignoreDir && (ignoreDir.ignoreAll || ignoreDir.ignoredRules.has(ruleKey))) {
      continue;
    }

    if (override === 'warn' || override === 'warning') {
      finalFindings.push({ ...f, severity: 'warning' });
    } else if (override === 'error') {
      finalFindings.push({ ...f, severity: 'error' });
    } else {
      finalFindings.push(f);
    }
  }

  const errors = finalFindings.filter((f) => f.severity === 'error');
  const warnings = finalFindings.filter((f) => f.severity === 'warning');
  const passed = effectiveStrict ? errors.length === 0 && warnings.length === 0 : errors.length === 0;

  return {
    passed,
    strict: effectiveStrict,
    workflowName: workflow?.name || 'Untitled Workflow',
    nodeCount: executableNodes.length,
    errorCount: errors.length,
    warningCount: warnings.length,
    findings: finalFindings,
  };
}

function getValueAtJsonPath(root, pathArr) {
  let curr = root;
  for (let i = 0; i < pathArr.length; i++) {
    if (curr === null || curr === undefined || typeof curr !== 'object') return undefined;
    curr = curr[pathArr[i]];
  }
  return curr;
}

function patchRawJsonStringPreservingFormat(rawJsonStr, origObj, cleanObj) {
  const out = [];
  const stack = [];
  const len = rawJsonStr.length;

  for (let i = 0; i < len; i++) {
    const ch = rawJsonStr[i];
    if (ch === '{') {
      stack.push({ type: 'obj', key: null });
      out.push(ch);
    } else if (ch === '[') {
      stack.push({ type: 'arr', index: 0 });
      out.push(ch);
    } else if (ch === '}' || ch === ']') {
      stack.pop();
      out.push(ch);
    } else if (ch === ',') {
      if (stack.length > 0) {
        const top = stack[stack.length - 1];
        if (top.type === 'arr') top.index += 1;
        else if (top.type === 'obj') top.key = null;
      }
      out.push(ch);
    } else if (ch === '"') {
      let j = i + 1;
      while (j < len) {
        if (rawJsonStr[j] === '\\') {
          j += 2;
        } else if (rawJsonStr[j] === '"') {
          break;
        } else {
          j += 1;
        }
      }
      const literal = rawJsonStr.slice(i, j + 1);
      let m = j + 1;
      while (
        m < len &&
        (rawJsonStr[m] === ' ' || rawJsonStr[m] === '\t' || rawJsonStr[m] === '\r' || rawJsonStr[m] === '\n')
      ) {
        m += 1;
      }
      const isKey = m < len && rawJsonStr[m] === ':';
      if (isKey) {
        if (stack.length > 0 && stack[stack.length - 1].type === 'obj') {
          try {
            stack[stack.length - 1].key = JSON.parse(literal);
          } catch {
            stack[stack.length - 1].key = null;
          }
        }
        out.push(literal);
      } else {
        const pathArr = stack.map((f) => (f.type === 'obj' ? f.key : f.index));
        const oldVal = getValueAtJsonPath(origObj, pathArr);
        const newVal = getValueAtJsonPath(cleanObj, pathArr);
        if (typeof newVal === 'string' && newVal !== oldVal) {
          out.push(JSON.stringify(newVal));
        } else {
          out.push(literal);
        }
      }
      i = j;
    } else {
      out.push(ch);
    }
  }

  const patched = out.join('');
  try {
    const reparsed = JSON.parse(patched);
    if (JSON.stringify(reparsed) === JSON.stringify(cleanObj)) {
      return patched;
    }
  } catch {
    // Fallback to formatted JSON.stringify below
  }

  if (/\r?\n/.test(rawJsonStr)) {
    const indentMatch = /\n([ \t]+)"/.exec(rawJsonStr);
    const indent = indentMatch ? indentMatch[1] : 2;
    return JSON.stringify(cleanObj, null, indent);
  }
  return JSON.stringify(cleanObj);
}

function sanitizeStringValue(
  str,
  { isCodeScript = false, usePlaceholderOnly = false, parentKey = '', stats, customSecrets = [], allowlist = [] }
) {
  if (typeof str !== 'string' || str.length === 0) return str;

  if (!isCodeScript && !usePlaceholderOnly) {
    const parsedJson = tryParseRawJsonContainer(str);
    if (parsedJson) {
      const subStats = {
        secretsRedacted: 0,
        webhooksRedacted: 0,
        piiRedacted: 0,
      };
      const cleanedJsonObj = sanitizeParametersDeep(parsedJson, subStats, parentKey, true, {
        customSecrets,
        allowlist,
      });
      const totalChanges =
        subStats.secretsRedacted + subStats.webhooksRedacted + subStats.piiRedacted;
      if (totalChanges === 0) {
        return str;
      }
      stats.secretsRedacted += subStats.secretsRedacted;
      stats.webhooksRedacted += subStats.webhooksRedacted;
      stats.piiRedacted += subStats.piiRedacted;
      return patchRawJsonStringPreservingFormat(str, parsedJson, cleanedJsonObj);
    }
  }

  const plainMode = isCodeScript || usePlaceholderOnly;
  let out = str;

  for (const pat of WEBHOOK_PATTERNS) {
    pat.regex.lastIndex = 0;
    if (pat.regex.test(out)) {
      pat.regex.lastIndex = 0;
      out = out.replace(pat.regex, (fullMatch) => {
        if (isWebhookMatchPlaceholder(pat, fullMatch) || isAllowlistedValue(fullMatch, allowlist)) return fullMatch;
        stats.webhooksRedacted++;
        return pat.replacement;
      });
    }
  }

  for (const pat of SECRET_PATTERNS) {
    if (pat.sanitizeAs === 'pem') {
      pat.regex.lastIndex = 0;
      if (pat.regex.test(out)) {
        pat.regex.lastIndex = 0;
        out = out.replace(pat.regex, (fullMatch) => {
          if (isAllowlistedValue(fullMatch, allowlist)) return fullMatch;
          stats.secretsRedacted++;
          return '<YOUR_PRIVATE_KEY_PEM>';
        });
      }
    } else if (pat.sanitizeAs === 'db_uri') {
      pat.regex.lastIndex = 0;
      if (pat.regex.test(out)) {
        pat.regex.lastIndex = 0;
        out = out.replace(pat.regex, (full, prefix, pwd, suffix) => {
          if (isPureDynamicOrPlaceholder(pwd) || isAllowlistedValue(full, allowlist)) return full;
          stats.secretsRedacted++;
          return `${prefix}<YOUR_DB_PASSWORD>${suffix}`;
        });
      }
    }
  }

  const bearerFullRe = /\bBearer\s+(?!\{\{|\$[A-Za-z_]|<YOUR_|YOUR_)[A-Za-z0-9._~+/=-]{16,}\b/g;
  if (bearerFullRe.test(out)) {
    bearerFullRe.lastIndex = 0;
    let replacedBearer = false;
    out = out.replace(bearerFullRe, (full) => {
      const tokenPart = full.replace(/^Bearer\s+/i, '');
      if (isPureDynamicOrPlaceholder(tokenPart) || isAllowlistedValue(full, allowlist)) return full;
      replacedBearer = true;
      stats.secretsRedacted++;
      if (plainMode) return 'Bearer <YOUR_API_KEY>';
      return 'Bearer {{ $env.API_KEY }}';
    });
    if (replacedBearer && !plainMode && !out.startsWith('=') && out.includes('{{ $env.API_KEY }}')) {
      out = '=' + out;
    }
  }

  for (const pat of SECRET_PATTERNS) {
    if (pat.sanitizeAs !== 'token') continue;
    pat.regex.lastIndex = 0;
    if (pat.regex.test(out)) {
      pat.regex.lastIndex = 0;
      let replacedToken = false;
      out = out.replace(pat.regex, (fullMatch) => {
        if (isAllowlistedValue(fullMatch, allowlist)) return fullMatch;
        replacedToken = true;
        stats.secretsRedacted++;
        return plainMode ? '<YOUR_API_KEY>' : '{{ $env.API_KEY }}';
      });
      if (replacedToken && !plainMode && !out.startsWith('=') && out.includes('{{ $env.API_KEY }}')) {
        out = '=' + out;
      }
    }
  }

  for (const custom of customSecrets) {
    const re = compileCustomSecretRegex(custom);
    if (!re) continue;
    out = out.replace(re, (fullMatch) => {
      if (!fullMatch || isPureDynamicOrPlaceholder(fullMatch) || isAllowlistedValue(fullMatch, allowlist)) {
        return fullMatch;
      }
      stats.secretsRedacted++;
      return '<YOUR_CUSTOM_SECRET>';
    });
  }

  const emailRe = /(?<!:\/\/)\b[A-Za-z0-9._%+-]+@(?!example\.(?:com|org|net)\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
  if (emailRe.test(out)) {
    emailRe.lastIndex = 0;
    out = out.replace(emailRe, (match, offset) => {
      const before = out.slice(Math.max(0, offset - 25), offset);
      if (/<YOUR_DB_PASSWORD>$/.test(before)) return match;
      stats.piiRedacted++;
      return 'user@example.com';
    });
  }

  const explicitCnPhoneRe = /(?<![0-9A-Za-z_-])(?:\+86[- ]?|86[- ])1[3-9]\d{9}(?![0-9A-Za-z_-])/g;
  if (explicitCnPhoneRe.test(out)) {
    explicitCnPhoneRe.lastIndex = 0;
    out = out.replace(explicitCnPhoneRe, () => {
      stats.piiRedacted++;
      return '<REDACTED_PHONE>';
    });
  }

  const hasPhoneKeyContext = PHONE_CONTEXT_KEY_RE.test(parentKey);
  const barePhoneRe = /(?<![0-9A-Za-z_/-])1[3-9]\d{9}(?![0-9A-Za-z_/-])/g;
  if (barePhoneRe.test(out)) {
    barePhoneRe.lastIndex = 0;
    out = out.replace(barePhoneRe, (match, offset) => {
      const prefixWindow = out.slice(Math.max(0, offset - 24), offset);
      if (hasPhoneKeyContext || PHONE_INLINE_CONTEXT_RE.test(prefixWindow)) {
        stats.piiRedacted++;
        return '<REDACTED_PHONE>';
      }
      return match;
    });
  }

  return out;
}

function sanitizeParametersDeep(value, stats, parentKey = '', insideJsonLiteral = false, opts = {}) {
  const isCodeKey = /^(?:jsCode|functionCode|pythonCode)$/i.test(parentKey);
  const customSecrets = opts.customSecrets || [];
  const allowlist = opts.allowlist || [];

  if (typeof value === 'string') {
    if (!isCodeKey && !insideJsonLiteral && tryParseRawJsonContainer(value)) {
      return sanitizeStringValue(value, {
        isCodeScript: false,
        usePlaceholderOnly: false,
        parentKey,
        stats,
        customSecrets,
        allowlist,
      });
    }

    if (
      SENSITIVE_KEY_RE.test(parentKey) &&
      isLikelyPlaintextSecretValue(value) &&
      !isAllowlistedValue(value, allowlist)
    ) {
      const prevCount = stats.secretsRedacted + stats.webhooksRedacted;
      const patternCleaned = sanitizeStringValue(value, {
        isCodeScript: isCodeKey,
        usePlaceholderOnly: insideJsonLiteral,
        parentKey,
        stats,
        customSecrets,
        allowlist,
      });
      if (stats.secretsRedacted + stats.webhooksRedacted > prevCount) {
        return patternCleaned;
      }
      stats.secretsRedacted++;
      if (insideJsonLiteral || isCodeKey) {
        return /^authorization$/i.test(parentKey) ? 'Bearer <YOUR_API_KEY>' : '<YOUR_API_KEY>';
      }
      return `={{ $env.${parentKey.toUpperCase().replace(/[^A-Z0-9_]/g, '_')} }}`;
    }

    return sanitizeStringValue(value, {
      isCodeScript: isCodeKey,
      usePlaceholderOnly: insideJsonLiteral,
      parentKey,
      stats,
      customSecrets,
      allowlist,
    });
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeParametersDeep(item, stats, parentKey, insideJsonLiteral, opts));
  }

  if (value && typeof value === 'object') {
    const out = {};
    if (
      typeof value.name === 'string' &&
      typeof value.value === 'string' &&
      SENSITIVE_KEY_RE.test(value.name.trim())
    ) {
      const cleanedVal = sanitizeStringValue(value.value, {
        isCodeScript: false,
        usePlaceholderOnly: insideJsonLiteral,
        parentKey: value.name.trim(),
        stats,
        customSecrets,
        allowlist,
      });
      out.name = value.name;
      if (cleanedVal !== value.value) {
        out.value = cleanedVal;
      } else if (isLikelyPlaintextSecretValue(value.value) && !isAllowlistedValue(value.value, allowlist)) {
        stats.secretsRedacted++;
        if (insideJsonLiteral) {
          out.value = /^authorization$/i.test(value.name.trim())
            ? 'Bearer <YOUR_API_KEY>'
            : '<YOUR_API_KEY>';
        } else {
          out.value = /^authorization$/i.test(value.name.trim())
            ? '=Bearer {{ $env.API_KEY }}'
            : '={{ $env.API_KEY }}';
        }
      } else {
        out.value = value.value;
      }
      for (const [k, v] of Object.entries(value)) {
        if (k !== 'name' && k !== 'value') {
          out[k] = sanitizeParametersDeep(v, stats, k, insideJsonLiteral, opts);
        }
      }
      return out;
    }

    for (const [k, v] of Object.entries(value)) {
      out[k] = sanitizeParametersDeep(v, stats, k, insideJsonLiteral, opts);
    }
    return out;
  }

  return value;
}

/**
 * Produces a sanitized copy of a workflow JSON safe for public sharing on GitHub / X.
 */
function sanitizeWorkflow(workflow, { config } = {}) {
  const effectiveConfig = config && typeof config === 'object' ? config : {};
  const sanitizeOpts = {
    customSecrets: Array.isArray(effectiveConfig.customSecrets) ? effectiveConfig.customSecrets : [],
    allowlist: Array.isArray(effectiveConfig.allowlist) ? effectiveConfig.allowlist : [],
  };
  const clean = deepClone(workflow);
  const stats = {
    secretsRedacted: 0,
    webhooksRedacted: 0,
    piiRedacted: 0,
    credentialsScrubbed: 0,
    pinDataCleared: false,
    staticDataCleared: false,
  };

  if (Array.isArray(clean.nodes)) {
    for (const node of clean.nodes) {
      if (node.parameters) {
        node.parameters = sanitizeParametersDeep(node.parameters, stats, 'parameters', false, sanitizeOpts);
      }
      if (node.credentials && typeof node.credentials === 'object') {
        for (const [credType, credVal] of Object.entries(node.credentials)) {
          if (credVal && typeof credVal === 'object') {
            if (credVal.id && credVal.id !== '<YOUR_CREDENTIAL_ID>') {
              credVal.id = '<YOUR_CREDENTIAL_ID>';
              stats.credentialsScrubbed++;
            }
            if (credVal.name && !credVal.name.startsWith('<YOUR_')) {
              credVal.name = `<YOUR_${credType.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}_CREDENTIAL>`;
            }
          }
        }
      }
      if (node.webhookId) {
        node.webhookId = '<YOUR_WEBHOOK_ID>';
      }
    }
  }

  if (clean.pinData && Object.keys(clean.pinData).length > 0) {
    clean.pinData = {};
    stats.pinDataCleared = true;
  }
  if (clean.staticData) {
    clean.staticData = null;
    stats.staticDataCleared = true;
  }
  if (clean.meta && typeof clean.meta === 'object' && clean.meta.instanceId) {
    clean.meta.instanceId = '<SANITIZED_INSTANCE_ID>';
  }

  return {
    sanitizedWorkflow: clean,
    stats,
  };
}

const IGNORED_SCAN_DIRS = new Set([
  'node_modules',
  '.git',
  '.gemini-task',
  'coverage',
  'dist',
  'build',
  '.next',
  '.cache',
]);

const KNOWN_NON_WORKFLOW_FILENAMES = new Set([
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'jsconfig.json',
  'composer.json',
  'renovate.json',
]);

/**
 * Determines whether a parsed JSON object is a genuine n8n workflow file
 * (top-level object with `Array.isArray(obj.nodes)`, excluding execution dumps & mock packs).
 */
function isN8nWorkflowObject(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  if (!Array.isArray(obj.nodes)) return false;
  if (obj.resultData || (obj.data && obj.data.resultData)) return false;
  return obj.nodes.every(
    (n) =>
      n &&
      typeof n === 'object' &&
      !Array.isArray(n) &&
      (typeof n.name === 'string' || typeof n.type === 'string')
  );
}

/**
 * Recursively scans a directory for genuine n8n workflow JSON files and runs `lintWorkflow` on each.
 */
function scanDirectory(dirPath, { strict, lang, config, _collectWorkflows = false } = {}) {
  const effectiveConfig = config && typeof config === 'object' ? config : {};
  const effectiveStrict = strict !== undefined ? Boolean(strict) : Boolean(effectiveConfig.strict);
  const resolvedLang = resolveLang(lang !== undefined ? lang : effectiveConfig.lang);
  const isEn = resolvedLang === 'en';
  const ignorePatterns = Array.isArray(effectiveConfig.ignore) ? effectiveConfig.ignore : [];
  const resolvedDir = path.resolve(dirPath);

  if (!fs.existsSync(resolvedDir)) {
    throw new Error(isEn ? `Directory not found: ${dirPath}` : `目录不存在: ${dirPath}`);
  }
  const stat = fs.statSync(resolvedDir);
  if (!stat.isDirectory()) {
    throw new Error(isEn ? `Not a directory: ${dirPath}` : `路径不是文件夹: ${dirPath}`);
  }

  const jsonFiles = [];
  const ignoredFiles = [];
  function walkDir(curr) {
    const entries = fs.readdirSync(curr, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      const fullPath = path.join(curr, ent.name);
      const relPosix = path.relative(resolvedDir, fullPath).split(path.sep).join('/');
      if (ent.isDirectory()) {
        if (IGNORED_SCAN_DIRS.has(ent.name) || ent.name.startsWith('.tmp-')) continue;
        if (ignorePatterns.length > 0 && matchesIgnorePatterns(`${relPosix}/`, ignorePatterns)) continue;
        walkDir(fullPath);
      } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.json')) {
        if (ignorePatterns.length > 0 && matchesIgnorePatterns(relPosix, ignorePatterns)) {
          ignoredFiles.push(relPosix);
          continue;
        }
        jsonFiles.push(fullPath);
      }
    }
  }
  walkDir(resolvedDir);

  const results = [];
  const skippedFiles = [...ignoredFiles];
  const workflowsByPath = new Map();

  for (const absFile of jsonFiles) {
    const relPath = path.relative(resolvedDir, absFile) || path.basename(absFile);
    const baseNameLower = path.basename(absFile).toLowerCase();
    if (KNOWN_NON_WORKFLOW_FILENAMES.has(baseNameLower)) {
      skippedFiles.push(relPath);
      continue;
    }

    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(absFile, 'utf8'));
    } catch {
      skippedFiles.push(relPath);
      continue;
    }

    if (!isN8nWorkflowObject(parsed)) {
      skippedFiles.push(relPath);
      continue;
    }

    const lintRes = lintWorkflow(parsed, { strict: effectiveStrict, lang: resolvedLang, config: effectiveConfig });
    if (_collectWorkflows) {
      workflowsByPath.set(absFile, parsed);
    }
    results.push({
      filePath: absFile,
      relativePath: relPath,
      workflowName: lintRes.workflowName,
      nodeCount: lintRes.nodeCount,
      passed: lintRes.passed,
      errorCount: lintRes.errorCount,
      warningCount: lintRes.warningCount,
      findings: lintRes.findings,
    });
  }

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.length - passedCount;
  const totalErrors = results.reduce((s, r) => s + r.errorCount, 0);
  const totalWarnings = results.reduce((s, r) => s + r.warningCount, 0);
  const passed = failedCount === 0;

  const summary = {
    passed,
    strict: effectiveStrict,
    directory: dirPath,
    totalWorkflows: results.length,
    passedCount,
    failedCount,
    totalErrors,
    totalWarnings,
    skippedFiles,
    ignoredFiles,
    results,
  };

  if (_collectWorkflows) {
    Object.defineProperty(summary, '_workflowsByPath', {
      value: workflowsByPath,
      enumerable: false,
    });
  }

  return summary;
}

const SARIF_RULES = [
  {
    id: 'SEC001',
    name: 'HardcodedSecret',
    shortDescription: { text: 'Hardcoded secret, API key, token, or private webhook URL' },
    defaultConfiguration: { level: 'error' },
  },
  {
    id: 'REF001',
    name: 'BrokenNodeReference',
    shortDescription: { text: 'Expression references a non-existent or renamed node' },
    defaultConfiguration: { level: 'error' },
  },
  {
    id: 'REF002',
    name: 'NonUpstreamNodeReference',
    shortDescription: { text: 'Expression references a node that is not an upstream ancestor' },
    defaultConfiguration: { level: 'warning' },
  },
  {
    id: 'LOOP001',
    name: 'UnconditionalInfiniteLoop',
    shortDescription: { text: 'Directed cycle with no terminating exit branch' },
    defaultConfiguration: { level: 'error' },
  },
  {
    id: 'LOOP002',
    name: 'UnguardedAiLoop',
    shortDescription: { text: 'LLM/AI node inside a cycle without max iteration guard' },
    defaultConfiguration: { level: 'warning' },
  },
  {
    id: 'REL001',
    name: 'MissingErrorWorkflow',
    shortDescription: { text: 'Production trigger workflow lacks errorWorkflow or node fallback' },
    defaultConfiguration: { level: 'warning' },
  },
  {
    id: 'REL002',
    name: 'OrphanNode',
    shortDescription: { text: 'Executable node has zero incoming or outgoing connections' },
    defaultConfiguration: { level: 'warning' },
  },
];

/**
 * Formats a single `lintWorkflow` result or directory `scanDirectory` result
 * as an OASIS SARIF 2.1.0 JSON string for GitHub Code Scanning / enterprise CI.
 */
function formatSarifReport(lintOrDirResult, { targetPath = 'workflow.json', version = pkg.version } = {}) {
  const toPosixUri = (p) => String(p || 'workflow.json').replace(/\\/g, '/').replace(/^\.\//, '');
  const sarifResults = [];

  if (Array.isArray(lintOrDirResult?.results)) {
    const baseDir = lintOrDirResult.directory ? String(lintOrDirResult.directory).replace(/\\/g, '/') : '';
    for (const entry of lintOrDirResult.results) {
      const uri = toPosixUri(
        baseDir && baseDir !== '.' ? path.posix.join(baseDir, String(entry.relativePath || '').replace(/\\/g, '/')) : entry.relativePath || entry.filePath
      );
      for (const f of entry.findings || []) {
        sarifResults.push({
          ruleId: f.ruleId,
          level: f.severity === 'error' ? 'error' : 'warning',
          message: {
            text: `[${f.nodeName}] (${f.path}): ${f.message}${f.suggestion ? ` | ${f.suggestion}` : ''}`,
          },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri },
              },
              logicalLocations: [
                {
                  name: f.nodeName,
                  fullyQualifiedName: `${entry.workflowName || uri} :: ${f.nodeName} :: ${f.path}`,
                  kind: 'node',
                },
              ],
            },
          ],
        });
      }
    }
  } else {
    const uri = toPosixUri(targetPath);
    for (const f of lintOrDirResult?.findings || []) {
      sarifResults.push({
        ruleId: f.ruleId,
        level: f.severity === 'error' ? 'error' : 'warning',
        message: {
          text: `[${f.nodeName}] (${f.path}): ${f.message}${f.suggestion ? ` | ${f.suggestion}` : ''}`,
        },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri },
            },
            logicalLocations: [
              {
                name: f.nodeName,
                fullyQualifiedName: `${lintOrDirResult?.workflowName || uri} :: ${f.nodeName} :: ${f.path}`,
                kind: 'node',
              },
            ],
          },
        ],
      });
    }
  }

  return JSON.stringify(
    {
      $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: {
              name: 'n8n-xray',
              version: String(version || pkg.version),
              informationUri: 'https://github.com/zzgtylor/n8n-xray',
              rules: SARIF_RULES,
            },
          },
          results: sarifResults,
        },
      ],
    },
    null,
    2
  );
}

function formatGithubAnnotations(lintResult, filePath = 'workflow.json', { lang } = {}) {
  const isEn = resolveLang(lang) === 'en';
  return lintResult.findings
    .map((f) => {
      const level = f.severity === 'error' ? 'error' : 'warning';
      const msg = isEn
        ? `[${f.ruleId}] Node "${f.nodeName}" (${f.path}): ${f.message} | Fix: ${f.suggestion}`
        : `[${f.ruleId}] 节点 "${f.nodeName}" (${f.path}): ${f.message} | 建议: ${f.suggestion}`;
      return `::${level} file=${filePath},title=n8n-xray ${f.ruleId}::${msg.replace(/\r?\n/g, ' ')}`;
    })
    .join('\n');
}

function formatDirectoryLintReport(scanResult, { format = 'text', color, lang } = {}) {
  const resolvedLang = resolveLang(lang);
  const isEn = resolvedLang === 'en';

  if (format === 'sarif') {
    return formatSarifReport(scanResult);
  }

  if (format === 'json') {
    return JSON.stringify(scanResult, null, 2);
  }

  if (format === 'html') {
    return renderDirectoryHtmlReport(scanResult, {
      workflowsByPath: scanResult._workflowsByPath || new Map(),
      lang: resolvedLang,
    });
  }

  if (format === 'markdown') {
    const md = [];
    md.push(
      isEn
        ? `## 🏆 n8n-xray Repository Workflow Health Leaderboard (\`${scanResult.directory}\`)`
        : `## 🏆 n8n-xray 仓库级工作流健康度汇总报告 (\`${scanResult.directory}\`)`
    );
    md.push('');
    md.push(
      isEn
        ? `- **Workflows Scanned**: **${scanResult.totalWorkflows}** (Passed: **${scanResult.passedCount}** · Blocked: **${scanResult.failedCount}** · Auto-skipped non-workflow JSONs: **${scanResult.skippedFiles.length}**)`
        : `- **扫描工作流总数**：**${scanResult.totalWorkflows}**（通过：**${scanResult.passedCount}** · 阻断：**${scanResult.failedCount}** · 自动跳过非工作流 JSON：**${scanResult.skippedFiles.length}**）`
    );
    md.push(
      isEn
        ? `- **Total Findings**: **${scanResult.totalErrors}** Error(s) · **${scanResult.totalWarnings}** Warning(s)`
        : `- **隐患统计**：累计 **${scanResult.totalErrors}** 个高危错误 · **${scanResult.totalWarnings}** 个警告`
    );
    md.push('');
    md.push(
      isEn
        ? '| Status | File | Workflow | Nodes | Errors | Warnings |'
        : '| 状态 | 文件路径 | 工作流名称 | 节点数 | Error | Warning |'
    );
    md.push('| :--- | :--- | :--- | :---: | :---: | :---: |');
    for (const r of scanResult.results) {
      const st = r.passed ? (isEn ? '✅ PASS' : '✅ 通过') : isEn ? '❌ BLOCKED' : '❌ 阻断';
      md.push(
        `| ${st} | \`${r.relativePath}\` | ${r.workflowName.replace(/\|/g, '\\|')} | ${r.nodeCount} | ${r.errorCount} | ${r.warningCount} |`
      );
    }
    for (const r of scanResult.results) {
      if (r.findings.length === 0) continue;
      md.push('');
      md.push(`### 📄 \`${r.relativePath}\` (${r.workflowName})`);
      for (const f of r.findings) {
        const icon = f.severity === 'error' ? '🔴' : '🟡';
        md.push(`- ${icon} **\`${f.ruleId}\`** [\`${f.nodeName}\`]: ${f.message}`);
      }
    }
    return md.join('\n');
  }

  const c = createColorizer(color);
  const out = [];
  out.push(
    c.bold(
      isEn
        ? `🏆 n8n-xray Repository Health Leaderboard — ${scanResult.directory}`
        : `🏆 n8n-xray 仓库级工作流批量体检汇总 — ${scanResult.directory}`
    )
  );
  out.push(c.gray('─'.repeat(72)));
  out.push(
    isEn
      ? `📂 Workflows: ${c.bold(String(scanResult.totalWorkflows))} | ${c.green(`${scanResult.passedCount} passed`)} | ${
          scanResult.failedCount > 0 ? c.red(`${scanResult.failedCount} blocked`) : c.gray('0 blocked')
        } | ${c.gray(`skipped ${scanResult.skippedFiles.length} non-workflow JSON(s)`)}`
      : `📂 识别工作流: ${c.bold(String(scanResult.totalWorkflows))} 个 | ${c.green(`${scanResult.passedCount} 通过`)} | ${
          scanResult.failedCount > 0 ? c.red(`${scanResult.failedCount} 阻断`) : c.gray('0 阻断')
        } | ${c.gray(`自动跳过 ${scanResult.skippedFiles.length} 个非工作流 JSON`)}`
  );
  out.push('');

  if (scanResult.results.length === 0) {
    out.push(
      c.yellow(
        isEn
          ? '⚠️  No n8n workflow JSON files found in target directory.'
          : '⚠️  目标目录下未找到包含 nodes 数组的 n8n 工作流 JSON 文件。'
      )
    );
    return out.join('\n');
  }

  for (const r of scanResult.results) {
    const icon = r.passed ? c.green('✔ PASS ') : c.red('✖ BLOCK');
    const counts = `${r.errorCount > 0 ? c.red(`${r.errorCount} err`) : c.green('0 err')} / ${
      r.warningCount > 0 ? c.yellow(`${r.warningCount} warn`) : c.gray('0 warn')
    }`;
    out.push(`  ${icon}  ${c.bold(r.relativePath)} ${c.gray(`(${r.nodeCount} nodes · ${r.workflowName})`)} — ${counts}`);
    for (const f of r.findings) {
      const fTag = f.severity === 'error' ? c.red(`[✖ ${f.ruleId}]`) : c.yellow(`[⚠ ${f.ruleId}]`);
      out.push(`           ${fTag} [${f.nodeName}] ${f.message}`);
    }
  }

  out.push(c.gray('─'.repeat(72)));
  out.push(
    scanResult.passed
      ? c.green(
          c.bold(
            isEn
              ? `✅ All ${scanResult.totalWorkflows} workflow(s) passed safety gatekeeper!`
              : `✅ 全部 ${scanResult.totalWorkflows} 个工作流均通过安全门禁检查！`
          )
        )
      : c.red(
          c.bold(
            isEn
              ? `❌ Gatekeeper blocked: ${scanResult.failedCount} workflow(s) contain critical safety issues (${scanResult.totalErrors} errors, ${scanResult.totalWarnings} warnings).`
              : `❌ 门禁拦截：检出 ${scanResult.failedCount} 个不合规工作流（共 ${scanResult.totalErrors} 个高危错误，${scanResult.totalWarnings} 个警告）。`
          )
        )
  );
  return out.join('\n');
}

function formatLintReport(lintResult, { format = 'text', color, sanitizeSummary, lang, workflow, targetPath } = {}) {
  const resolvedLang = resolveLang(lang);
  const isEn = resolvedLang === 'en';

  if (format === 'sarif') {
    return formatSarifReport(lintResult, { targetPath: targetPath || lintResult.workflowName || 'workflow.json' });
  }

  if (format === 'json') {
    return JSON.stringify(
      {
        ...lintResult,
        ...(sanitizeSummary ? { sanitize: sanitizeSummary } : {}),
      },
      null,
      2
    );
  }

  if (format === 'html') {
    return renderLintHtmlReport(lintResult, {
      workflow,
      sanitizeSummary,
      lang: resolvedLang,
    });
  }

  if (format === 'markdown') {
    const md = [];
    const statusBadge = lintResult.passed
      ? isEn
        ? '✅ **PASSED**'
        : '✅ **安检通过 (PASSED)**'
      : isEn
      ? `❌ **BLOCKED: ${lintResult.errorCount} critical error(s), ${lintResult.warningCount} warning(s)**`
      : `❌ **安检未通过：检出 ${lintResult.errorCount} 项高危隐患，${lintResult.warningCount} 项警告**`;
    md.push(
      isEn
        ? '## 🛡️ n8n-xray Workflow Security & Stability Inspection Report'
        : '## 🛡️ n8n-xray 工作流安全与稳定性体检报告'
    );
    md.push('');
    md.push(
      isEn
        ? `- **Workflow**: \`${lintResult.workflowName}\` (${lintResult.nodeCount} executable nodes)`
        : `- **工作流**：\`${lintResult.workflowName}\`（共 ${lintResult.nodeCount} 个执行节点）`
    );
    md.push(`- **${isEn ? 'Status' : '结论'}**: ${statusBadge}`);
    md.push('');

    if (lintResult.findings.length === 0) {
      md.push(
        isEn
          ? '> 🎉 Zero hardcoded secrets, broken node references, infinite loops, or reliability issues detected!'
          : '> 🎉 未检出任何密钥泄密、改名断链、死循环或稳定性隐患！'
      );
    } else {
      md.push(
        isEn
          ? '| Severity | Rule | Node | Finding | Remediation |'
          : '| 级别 | 规则码 | 所在节点 | 隐患详情 | 修复建议 |'
      );
      md.push('| :--- | :--- | :--- | :--- | :--- |');
      for (const f of lintResult.findings) {
        const icon = f.severity === 'error' ? '🔴 Error' : '🟡 Warn';
        md.push(
          `| ${icon} | \`${f.ruleId}\` | \`${f.nodeName}\` | ${f.message.replace(/\|/g, '\\|')} | ${f.suggestion.replace(/\|/g, '\\|')} |`
        );
      }
    }

    if (sanitizeSummary) {
      md.push('');
      md.push(
        isEn
          ? `> 🧼 **Sanitized Template Exported**: Saved to \`${sanitizeSummary.outputPath}\` (redacted ${sanitizeSummary.stats.secretsRedacted} secret(s), ${sanitizeSummary.stats.webhooksRedacted} private webhook(s), ${sanitizeSummary.stats.credentialsScrubbed} credential ID(s)${sanitizeSummary.stats.pinDataCleared ? ', cleared pinData' : ''}).`
          : `> 🧼 **脱敏导出完成**：已输出至 \`${sanitizeSummary.outputPath}\`（清理密钥 ${sanitizeSummary.stats.secretsRedacted} 处、私密 Webhook ${sanitizeSummary.stats.webhooksRedacted} 处、凭证 ID ${sanitizeSummary.stats.credentialsScrubbed} 处${sanitizeSummary.stats.pinDataCleared ? '、已清空 pinData' : ''}）。`
      );
    }

    return md.join('\n');
  }

  const c = createColorizer(color);
  const out = [];
  out.push(
    c.bold(
      isEn
        ? `🛡️  n8n-xray Security & Stability Report — ${lintResult.workflowName} (${lintResult.nodeCount} nodes)`
        : `🛡️  n8n-xray 上线与开源安检报告 — ${lintResult.workflowName} (${lintResult.nodeCount} 节点)`
    )
  );
  out.push(c.gray('─'.repeat(68)));

  if (lintResult.findings.length === 0) {
    out.push(
      c.green(
        isEn
          ? '✅ All checks passed! Zero hardcoded secrets, broken references, infinite loops, or orphan nodes.'
          : '✅ 体检全绿通过！未发现硬编码密钥、节点断链、死循环或孤立节点。'
      )
    );
  } else {
    for (const f of lintResult.findings) {
      const badge =
        f.severity === 'error' ? c.red(c.bold(`[✖ ${f.ruleId}]`)) : c.yellow(c.bold(`[⚠ ${f.ruleId}]`));
      out.push(`${badge} ${c.bold(`[${f.nodeName}]`)} ${c.gray(`(${f.path})`)}`);
      out.push(`   ${f.message}`);
      out.push(`   ${c.cyan(isEn ? '↳ Fix:' : '↳ 修复建议:')} ${f.suggestion}`);
      out.push('');
    }
    const summaryLine = isEn
      ? `📊 Summary: ${
          lintResult.errorCount > 0 ? c.red(`${lintResult.errorCount} critical error(s)`) : c.green('0 errors')
        } | ${
          lintResult.warningCount > 0 ? c.yellow(`${lintResult.warningCount} warning(s)`) : c.gray('0 warnings')
        }`
      : `📊 体检统计: ${
          lintResult.errorCount > 0 ? c.red(`${lintResult.errorCount} 个高危错误 (Error)`) : c.green('0 错误')
        } | ${
          lintResult.warningCount > 0 ? c.yellow(`${lintResult.warningCount} 个警告 (Warning)`) : c.gray('0 警告')
        }`;
    out.push(summaryLine);
    out.push(
      lintResult.passed
        ? c.green(
            isEn
              ? '✅ Verdict: Safe to ship (consider addressing warnings)'
              : '✅ 结论: 允许上线（建议择机优化警告项）'
          )
        : c.red(
            isEn
              ? '❌ Verdict: Blocking safety/stability risks found — fix before deploying or sharing!'
              : '❌ 结论: 检出阻断级安全/稳定性隐患，请修复后再上线或分享！'
          )
    );
  }

  if (sanitizeSummary) {
    out.push(c.gray('─'.repeat(68)));
    out.push(
      c.green(
        isEn
          ? `🧼 Sanitized template saved -> ${sanitizeSummary.outputPath}\n` +
              `   Redacted ${sanitizeSummary.stats.secretsRedacted} secret(s) | ${sanitizeSummary.stats.webhooksRedacted} private webhook(s) | ${sanitizeSummary.stats.piiRedacted} PII item(s) | ${sanitizeSummary.stats.credentialsScrubbed} credential ID(s)` +
              (sanitizeSummary.stats.pinDataCleared ? ' | cleared pinData' : '')
          : `🧼 一键脱敏成功 -> ${sanitizeSummary.outputPath}\n` +
              `   已替换明文密钥 ${sanitizeSummary.stats.secretsRedacted} 处 | 私密 Webhook ${sanitizeSummary.stats.webhooksRedacted} 处 | 个人隐私 ${sanitizeSummary.stats.piiRedacted} 处 | 脱敏凭证 ID ${sanitizeSummary.stats.credentialsScrubbed} 处` +
              (sanitizeSummary.stats.pinDataCleared ? ' | 已清空 pinData 测试残留' : '')
      )
    );
  }

  return out.join('\n');
}

module.exports = {
  lintWorkflow,
  sanitizeWorkflow,
  isLikelyPlaintextSecretValue,
  isN8nWorkflowObject,
  scanDirectory,
  formatLintReport,
  formatDirectoryLintReport,
  formatGithubAnnotations,
  formatSarifReport,
};
