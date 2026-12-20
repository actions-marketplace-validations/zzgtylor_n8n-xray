'use strict';

const { resolveLang, createColorizer, truncateText, canonicalJson } = require('./utils/helpers');
const { isStickyNote, isAiOrLlmNode } = require('./utils/graph');
const { renderDiffHtmlReport } = require('./htmlReport');

const TOP_LEVEL_NOISE_KEYS = [
  'meta',
  'updatedAt',
  'createdAt',
  'versionId',
  'pinData',
  'staticData',
  'tags',
  'id',
  'active',
];

const CIRCLED_NUMBERS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];

function formatCircledIndex(idx) {
  return CIRCLED_NUMBERS[idx] || `(${idx + 1})`;
}

/**
 * Extracts all prompt-like text fields from an AI/LLM or HTTP LLM node.
 */
function extractPrompts(node) {
  const params = node?.parameters || {};
  const results = [];

  function walk(obj, pathPrefix) {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      obj.forEach((item, i) => walk(item, `${pathPrefix}[${i}]`));
      return;
    }
    for (const [k, v] of Object.entries(obj)) {
      const currPath = pathPrefix ? `${pathPrefix}.${k}` : k;
      const keyLower = k.toLowerCase();
      if (
        typeof v === 'string' &&
        v.trim().length > 0 &&
        (keyLower === 'prompt' ||
          keyLower === 'systemmessage' ||
          keyLower === 'usermessage' ||
          keyLower === 'instructions' ||
          (keyLower === 'text' && (isAiOrLlmNode(node) || pathPrefix.includes('message') || pathPrefix.includes('prompt'))) ||
          (keyLower === 'content' && pathPrefix.toLowerCase().includes('message')))
      ) {
        results.push({ path: currPath, text: v });
      } else if (typeof v === 'string' && (keyLower === 'jsonbody' || keyLower === 'body') && isAiOrLlmNode(node)) {
        results.push({ path: currPath, text: v });
      } else if (typeof v === 'object' && v !== null) {
        walk(v, currPath);
      }
    }
  }

  walk(params, '');
  return results;
}

/**
 * Extracts AI/LLM core hyperparameter fields (model/modelId, temperature, maxTokens).
 */
function extractAiCoreParams(node) {
  const params = node?.parameters || {};
  const found = new Map();

  function unwrapRlValue(val) {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      if ('value' in val && (typeof val.value === 'string' || typeof val.value === 'number')) {
        return val.value;
      }
    }
    return val;
  }

  function walk(obj, pathPrefix) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    for (const [k, v] of Object.entries(obj)) {
      const currPath = pathPrefix ? `${pathPrefix}.${k}` : k;
      if (k === 'model' || k === 'modelId' || k === 'modelName') {
        const unwrapped = unwrapRlValue(v);
        if (typeof unwrapped === 'string' || typeof unwrapped === 'number') {
          found.set(currPath, { kind: 'model', key: k, value: unwrapped });
        }
      } else if (k === 'temperature') {
        if (typeof v === 'number' || typeof v === 'string') {
          found.set(currPath, { kind: 'temperature', key: k, value: v });
        }
      } else if (k === 'maxTokens' || k === 'max_tokens' || k === 'maxTokensToSample') {
        if (typeof v === 'number' || typeof v === 'string') {
          found.set(currPath, { kind: 'maxTokens', key: k, value: v });
        }
      } else if (k === 'topP' || k === 'top_p') {
        if (typeof v === 'number' || typeof v === 'string') {
          found.set(currPath, { kind: 'topP', key: k, value: v });
        }
      } else if (v && typeof v === 'object' && !Array.isArray(v) && !('__rl' in v)) {
        walk(v, currPath);
      }
    }
  }

  walk(params, '');
  return found;
}

function splitClauses(text) {
  return String(text || '')
    .split(/(?<=[。！？；.!?\n])|[，,]\s*/)
    .map((s) => s.replace(/^[，,。！？；.!?\s]+|[，,。！？；.!?\s]+$/g, '').trim())
    .filter(Boolean);
}

function summarizePromptDiff(nodeName, oldText, newText, isEn = false) {
  const oldClauses = splitClauses(oldText);
  const newClauses = splitClauses(newText);

  const oldSet = new Set(oldClauses);
  const newSet = new Set(newClauses);

  const removed = oldClauses.filter((c) => !newSet.has(c));
  const added = newClauses.filter((c) => !oldSet.has(c));

  if (removed.length > 0 && added.length === 0) {
    const snippet = truncateText(removed.join(isEn ? '; ' : '；'), 45);
    return isEn
      ? `[${nodeName}] Prompt modified (removed "${snippet}")`
      : `[${nodeName}] 节点的 Prompt 发生修改（删掉了“${snippet}”）`;
  }
  if (added.length > 0 && removed.length === 0) {
    const snippet = truncateText(added.join(isEn ? '; ' : '；'), 45);
    return isEn
      ? `[${nodeName}] Prompt modified (added "${snippet}")`
      : `[${nodeName}] 节点的 Prompt 发生修改（新增了“${snippet}”）`;
  }
  if (removed.length > 0 && added.length > 0) {
    const remSnippet = truncateText(removed[0], 30);
    const addSnippet = truncateText(added[0], 30);
    return isEn
      ? `[${nodeName}] Prompt modified (changed "${remSnippet}" to "${addSnippet}")`
      : `[${nodeName}] 节点的 Prompt 发生修改（将“${remSnippet}”改为“${addSnippet}”）`;
  }
  return isEn
    ? `[${nodeName}] Prompt text modified`
    : `[${nodeName}] 节点的 Prompt 文本发生修改`;
}

/**
 * Extracts normalized conditions from IF (v1 & v2) and Switch nodes.
 */
function extractNormalizedConditions(node) {
  const params = node?.parameters || {};
  const list = [];

  if (Array.isArray(params.conditions?.conditions)) {
    for (const c of params.conditions.conditions) {
      const op = typeof c.operator === 'object' ? c.operator?.operation : c.operator;
      list.push({
        left: c.leftValue,
        op: op || 'equals',
        right: c.rightValue,
      });
    }
  }

  for (const groupKey of ['number', 'string', 'boolean']) {
    const arr = params.conditions?.[groupKey];
    if (Array.isArray(arr)) {
      for (const c of arr) {
        list.push({
          left: c.value1,
          op: c.operation || 'equal',
          right: c.value2,
        });
      }
    }
  }

  if (Array.isArray(params.rules?.values)) {
    for (const r of params.rules.values) {
      const subConds = r.conditions?.conditions;
      if (Array.isArray(subConds)) {
        for (const c of subConds) {
          const op = typeof c.operator === 'object' ? c.operator?.operation : c.operator;
          list.push({
            left: c.leftValue,
            op: op || 'equals',
            right: c.rightValue,
            outputKey: r.outputKey,
          });
        }
      }
    }
  }

  return list;
}

function summarizeConditionDiff(nodeName, oldNode, newNode, isEn = false) {
  const oldConds = extractNormalizedConditions(oldNode);
  const newConds = extractNormalizedConditions(newNode);

  if (oldConds.length === 0 && newConds.length === 0) return null;

  const summaries = [];
  const minLen = Math.min(oldConds.length, newConds.length);
  for (let i = 0; i < minLen; i++) {
    const o = oldConds[i];
    const n = newConds[i];
    if (String(o.left) === String(n.left) && String(o.op) === String(n.op) && String(o.right) !== String(n.right)) {
      summaries.push(
        isEn
          ? `[${nodeName}] Condition threshold changed from ${o.right} to ${n.right}`
          : `[${nodeName}] 节点的判断阈值从 ${o.right} 改为 ${n.right}`
      );
    } else if (canonicalJson(o) !== canonicalJson(n)) {
      summaries.push(
        isEn
          ? `[${nodeName}] Condition rule changed from (${truncateText(o.left, 24)} ${o.op} ${o.right}) to (${truncateText(n.left, 24)} ${n.op} ${n.right})`
          : `[${nodeName}] 节点的判断条件从 (${truncateText(o.left, 24)} ${o.op} ${o.right}) 改为 (${truncateText(n.left, 24)} ${n.op} ${n.right})`
      );
    }
  }
  if (newConds.length > oldConds.length) {
    const diffCount = newConds.length - oldConds.length;
    summaries.push(
      isEn
        ? `[${nodeName}] Added ${diffCount} branch condition rule(s)`
        : `[${nodeName}] 节点新增了 ${diffCount} 条分支判断条件`
    );
  } else if (newConds.length < oldConds.length) {
    const diffCount = oldConds.length - newConds.length;
    summaries.push(
      isEn
        ? `[${nodeName}] Removed ${diffCount} branch condition rule(s)`
        : `[${nodeName}] 节点移除了 ${diffCount} 条分支判断条件`
    );
  }
  return summaries.length > 0 ? summaries : null;
}

/**
 * Zero-dependency LCS line-level unified diff generator (`@@ -a,b +c,d @@`).
 */
function buildUnifiedLineDiff(oldText, newText, { contextLines = 2, maxLines = 400 } = {}) {
  const oldLines = String(oldText ?? '').replace(/\r\n/g, '\n').split('\n');
  const newLines = String(newText ?? '').replace(/\r\n/g, '\n').split('\n');

  if (oldLines.length === newLines.length && oldLines.every((l, i) => l === newLines[i])) {
    return '';
  }

  // Fallback for very large texts to keep memory/CPU bounded
  const useSimpleDiff = oldLines.length > maxLines || newLines.length > maxLines;
  let ops = [];

  if (useSimpleDiff) {
    let prefix = 0;
    const minLen = Math.min(oldLines.length, newLines.length);
    while (prefix < minLen && oldLines[prefix] === newLines[prefix]) prefix++;
    let suffix = 0;
    while (
      suffix < minLen - prefix &&
      oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
    ) {
      suffix++;
    }
    for (let i = 0; i < prefix; i++) ops.push({ type: 'eq', line: oldLines[i], oldNo: i + 1, newNo: i + 1 });
    for (let i = prefix; i < oldLines.length - suffix; i++) ops.push({ type: 'del', line: oldLines[i], oldNo: i + 1 });
    for (let i = prefix; i < newLines.length - suffix; i++) ops.push({ type: 'add', line: newLines[i], newNo: i + 1 });
    for (let i = oldLines.length - suffix; i < oldLines.length; i++) {
      ops.push({ type: 'eq', line: oldLines[i], oldNo: i + 1, newNo: newLines.length - (oldLines.length - i) + 1 });
    }
  } else {
    const m = oldLines.length;
    const n = newLines.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (oldLines[i] === newLines[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (oldLines[i] === newLines[j]) {
        ops.push({ type: 'eq', line: oldLines[i], oldNo: i + 1, newNo: j + 1 });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: 'del', line: oldLines[i], oldNo: i + 1 });
        i++;
      } else {
        ops.push({ type: 'add', line: newLines[j], newNo: j + 1 });
        j++;
      }
    }
    while (i < m) {
      ops.push({ type: 'del', line: oldLines[i], oldNo: i + 1 });
      i++;
    }
    while (j < n) {
      ops.push({ type: 'add', line: newLines[j], newNo: j + 1 });
      j++;
    }
  }

  // Group into hunks with contextLines
  const changeIndices = [];
  ops.forEach((op, idx) => {
    if (op.type !== 'eq') changeIndices.push(idx);
  });
  if (changeIndices.length === 0) return '';

  const hunks = [];
  let start = Math.max(0, changeIndices[0] - contextLines);
  let end = Math.min(ops.length - 1, changeIndices[0] + contextLines);
  for (let k = 1; k < changeIndices.length; k++) {
    const nextStart = Math.max(0, changeIndices[k] - contextLines);
    const nextEnd = Math.min(ops.length - 1, changeIndices[k] + contextLines);
    if (nextStart <= end + 1) {
      end = Math.max(end, nextEnd);
    } else {
      hunks.push([start, end]);
      start = nextStart;
      end = nextEnd;
    }
  }
  hunks.push([start, end]);

  const outLines = [];
  for (const [hStart, hEnd] of hunks) {
    const slice = ops.slice(hStart, hEnd + 1);
    const firstOld = slice.find((o) => o.oldNo !== undefined)?.oldNo ?? 1;
    const firstNew = slice.find((o) => o.newNo !== undefined)?.newNo ?? 1;
    const oldCount = slice.filter((o) => o.type !== 'add').length;
    const newCount = slice.filter((o) => o.type !== 'del').length;
    outLines.push(`@@ -${firstOld},${oldCount} +${firstNew},${newCount} @@`);
    for (const op of slice) {
      const prefix = op.type === 'add' ? '+' : op.type === 'del' ? '-' : ' ';
      outLines.push(`${prefix}${op.line}`);
    }
  }
  return outLines.join('\n');
}

function summarizeCodeDiff(nodeName, oldCode, newCode, isEn = false) {
  const oldLines = String(oldCode || '').split('\n');
  const newLines = String(newCode || '').split('\n');
  const oldSet = new Set(oldLines.map((l) => l.trim()).filter(Boolean));
  const newSet = new Set(newLines.map((l) => l.trim()).filter(Boolean));

  const addedLines = [...newSet].filter((l) => !oldSet.has(l));
  const removedLines = [...oldSet].filter((l) => !newSet.has(l));

  const sample = addedLines[0] || removedLines[0] || '';
  if (isEn) {
    const hint = sample ? `, key change: \`${truncateText(sample, 42)}\`` : '';
    return `[${nodeName}] Code script modified (+${addedLines.length} / -${removedLines.length} lines${hint})`;
  }
  const hint = sample ? `，关键改动: \`${truncateText(sample, 42)}\`` : '';
  return `[${nodeName}] 节点的 Code 脚本发生修改（+${addedLines.length} / -${removedLines.length} 行${hint}）`;
}

function detectArrayAlignmentKey(oldArr, newArr) {
  const combined = [...oldArr, ...newArr];
  if (combined.length === 0) return null;
  if (!combined.every((el) => el && typeof el === 'object' && !Array.isArray(el))) {
    return null;
  }

  const hasUniqueKey = (arr, prop) => {
    const seen = new Set();
    for (const item of arr) {
      const val = item[prop];
      if ((typeof val !== 'string' && typeof val !== 'number') || String(val).trim() === '') {
        return false;
      }
      const strVal = String(val);
      if (seen.has(strVal)) return false;
      seen.add(strVal);
    }
    return true;
  };

  if (hasUniqueKey(oldArr, 'id') && hasUniqueKey(newArr, 'id')) {
    const oldIds = new Set(oldArr.map((x) => String(x.id)));
    const hasIdOverlap = newArr.some((x) => oldIds.has(String(x.id)));
    if (hasIdOverlap || oldArr.length === 0 || newArr.length === 0) {
      return 'id';
    }
  }
  if (hasUniqueKey(oldArr, 'name') && hasUniqueKey(newArr, 'name')) {
    return 'name';
  }
  if (hasUniqueKey(oldArr, 'key') && hasUniqueKey(newArr, 'key')) {
    return 'key';
  }
  if (hasUniqueKey(oldArr, 'id') && hasUniqueKey(newArr, 'id')) {
    return 'id';
  }
  return null;
}

function collectLeafDiffs(oldObj, newObj, pathPrefix = '') {
  const diffs = [];
  if (canonicalJson(oldObj) === canonicalJson(newObj)) return diffs;

  if (
    oldObj === null ||
    newObj === null ||
    typeof oldObj !== 'object' ||
    typeof newObj !== 'object' ||
    Array.isArray(oldObj) !== Array.isArray(newObj)
  ) {
    diffs.push({ path: pathPrefix || 'value', before: oldObj, after: newObj });
    return diffs;
  }

  if (Array.isArray(oldObj) && Array.isArray(newObj)) {
    const alignKey = detectArrayAlignmentKey(oldObj, newObj);
    if (alignKey) {
      const oldMap = new Map(oldObj.map((item) => [String(item[alignKey]), item]));
      const newMap = new Map(newObj.map((item) => [String(item[alignKey]), item]));

      for (const [k, newItem] of newMap.entries()) {
        const displayKey =
          alignKey === 'id' && typeof newItem.name === 'string' && newItem.name.trim()
            ? newItem.name
            : k;
        const itemPath = `${pathPrefix}[${displayKey}]`;
        if (!oldMap.has(k)) {
          diffs.push({ kind: 'added_item', path: itemPath, before: undefined, after: newItem });
        } else {
          const oldItem = oldMap.get(k);
          if (alignKey === 'name' && 'id' in oldItem && 'id' in newItem && oldItem.id !== newItem.id) {
            const { id: _oid, ...restOld } = oldItem;
            const { id: _nid, ...restNew } = newItem;
            diffs.push(...collectLeafDiffs(restOld, restNew, itemPath));
          } else {
            diffs.push(...collectLeafDiffs(oldItem, newItem, itemPath));
          }
        }
      }

      for (const [k, oldItem] of oldMap.entries()) {
        if (!newMap.has(k)) {
          const displayKey =
            alignKey === 'id' && typeof oldItem.name === 'string' && oldItem.name.trim()
              ? oldItem.name
              : k;
          diffs.push({
            kind: 'removed_item',
            path: `${pathPrefix}[${displayKey}]`,
            before: oldItem,
            after: undefined,
          });
        }
      }
      return diffs;
    }

    const maxLen = Math.max(oldObj.length, newObj.length);
    for (let i = 0; i < maxLen; i++) {
      diffs.push(...collectLeafDiffs(oldObj[i], newObj[i], `${pathPrefix}[${i}]`));
    }
    return diffs;
  }

  const allKeys = new Set([...Object.keys(oldObj), ...Object.keys(newObj)]);
  for (const key of allKeys) {
    const nextPath = pathPrefix ? `${pathPrefix}.${key}` : key;
    diffs.push(...collectLeafDiffs(oldObj[key], newObj[key], nextPath));
  }
  return diffs;
}

function isPathCovered(leafPath, coveredPaths) {
  for (const covered of coveredPaths) {
    if (
      leafPath === covered ||
      leafPath.startsWith(covered + '.') ||
      leafPath.startsWith(covered + '[')
    ) {
      return true;
    }
  }
  return false;
}

function summarizeNodeModification(oldNode, newNode, aiHosts = [], isEn = false) {
  const displayName = newNode.name;
  const hostSuffix =
    aiHosts.length > 0
      ? isEn
        ? ` (attached to host: [${aiHosts.join(', ')}])`
        : `（挂载于宿主节点: [${aiHosts.join(', ')}]）`
      : '';
  const summaries = [];
  const fieldChanges = [];
  const codeDiffs = [];

  // 1. Node rename
  if (oldNode.name !== newNode.name) {
    summaries.push(
      isEn
        ? `Node renamed: [${oldNode.name}] -> [${newNode.name}]${hostSuffix}`
        : `节点重命名：[${oldNode.name}] -> [${newNode.name}]${hostSuffix}`
    );
    fieldChanges.push({ field: 'name', before: oldNode.name, after: newNode.name });
  }

  // 2. Disabled status toggle
  if (Boolean(oldNode.disabled) !== Boolean(newNode.disabled)) {
    summaries.push(
      isEn
        ? `[${displayName}] Status changed to ${newNode.disabled ? 'disabled' : 'enabled'}`
        : `[${displayName}] 节点状态变更为 ${newNode.disabled ? '已禁用 (disabled)' : '已启用 (enabled)'}`
    );
    fieldChanges.push({ field: 'disabled', before: Boolean(oldNode.disabled), after: Boolean(newNode.disabled) });
  }

  // 3. Node type / typeVersion change
  if (oldNode.type !== newNode.type) {
    summaries.push(
      isEn
        ? `[${displayName}] Node type changed from ${oldNode.type} to ${newNode.type}`
        : `[${displayName}] 节点类型从 ${oldNode.type} 变更为 ${newNode.type}`
    );
    fieldChanges.push({ field: 'type', before: oldNode.type, after: newNode.type });
  } else if (oldNode.typeVersion !== newNode.typeVersion && oldNode.typeVersion !== undefined && newNode.typeVersion !== undefined) {
    summaries.push(
      isEn
        ? `[${displayName}] Node version changed from v${oldNode.typeVersion} to v${newNode.typeVersion}`
        : `[${displayName}] 节点版本从 v${oldNode.typeVersion} 升级为 v${newNode.typeVersion}`
    );
    fieldChanges.push({ field: 'typeVersion', before: oldNode.typeVersion, after: newNode.typeVersion });
  }

  // 4. Node parameters semantic analysis
  const oldParams = oldNode.parameters || {};
  const newParams = newNode.parameters || {};

  if (canonicalJson(oldParams) !== canonicalJson(newParams)) {
    const leafDiffs = collectLeafDiffs(oldParams, newParams);
    for (const d of leafDiffs) {
      fieldChanges.push({ field: `parameters.${d.path}`, before: d.before, after: d.after });
    }

    const typeLower = String(newNode.type || '').toLowerCase();
    const coveredPaths = new Set();

    // 4a. IF / Switch / Filter condition diff
    if (typeLower.endsWith('.if') || typeLower.endsWith('.switch') || typeLower.endsWith('.filter')) {
      const condSummaries = summarizeConditionDiff(displayName, oldNode, newNode, isEn);
      if (condSummaries) {
        summaries.push(...condSummaries);
        coveredPaths.add('conditions');
        coveredPaths.add('rules');
      }
    }

    // 4b. Code / Function node script diff
    if (typeLower.endsWith('.code') || typeLower.endsWith('.function') || typeLower.endsWith('.functionitem')) {
      for (const codeKey of ['jsCode', 'functionCode', 'pythonCode']) {
        const oldCodeVal = oldParams[codeKey] ?? '';
        const newCodeVal = newParams[codeKey] ?? '';
        if (oldCodeVal !== newCodeVal) {
          summaries.push(summarizeCodeDiff(displayName, oldCodeVal, newCodeVal, isEn));
          const unifiedDiff = buildUnifiedLineDiff(oldCodeVal, newCodeVal, { contextLines: 2 });
          if (unifiedDiff) {
            codeDiffs.push({ field: `parameters.${codeKey}`, unifiedDiff });
          }
          coveredPaths.add(codeKey);
        }
      }
    }

    // 4c. AI / LLM Prompt diff
    const oldPrompts = extractPrompts(oldNode);
    const newPrompts = extractPrompts(newNode);
    if (oldPrompts.length > 0 || newPrompts.length > 0) {
      const oldMap = new Map(oldPrompts.map((p) => [p.path, p.text]));
      const newMap = new Map(newPrompts.map((p) => [p.path, p.text]));
      const allPromptPaths = new Set([...oldMap.keys(), ...newMap.keys()]);
      for (const pPath of allPromptPaths) {
        const oText = oldMap.get(pPath) || '';
        const nText = newMap.get(pPath) || '';
        if (oText !== nText) {
          summaries.push(summarizePromptDiff(displayName, oText, nText, isEn) + hostSuffix);
          if (oText.includes('\n') || nText.includes('\n')) {
            const unifiedDiff = buildUnifiedLineDiff(oText, nText, { contextLines: 2 });
            if (unifiedDiff) {
              codeDiffs.push({ field: `parameters.${pPath}`, unifiedDiff });
            }
          }
          coveredPaths.add(pPath);
        }
      }
    }

    // 4c-2. AI / LLM Core Hyperparameters
    const oldAiParams = extractAiCoreParams(oldNode);
    const newAiParams = extractAiCoreParams(newNode);
    const allAiPaths = new Set([...oldAiParams.keys(), ...newAiParams.keys()]);
    for (const aPath of allAiPaths) {
      const oEntry = oldAiParams.get(aPath);
      const nEntry = newAiParams.get(aPath);
      const oVal = oEntry?.value;
      const nVal = nEntry?.value;
      if (oVal !== nVal) {
        const kind = (nEntry || oEntry).kind;
        const keyLabel = (nEntry || oEntry).key;
        const unsetStr = isEn ? '(unset)' : '(未设置)';
        const defStr = isEn ? 'default' : '默认';
        if (kind === 'model') {
          summaries.push(
            isEn
              ? `[${displayName}] Model changed from ${oVal ?? unsetStr} to ${nVal ?? unsetStr}${hostSuffix}`
              : `[${displayName}] 节点的模型从 ${oVal ?? unsetStr} 变更为 ${nVal ?? unsetStr}${hostSuffix}`
          );
        } else if (kind === 'temperature') {
          summaries.push(
            isEn
              ? `[${displayName}] Temperature changed from ${oVal ?? defStr} to ${nVal ?? defStr}${hostSuffix}`
              : `[${displayName}] 节点的温度参数 (temperature) 从 ${oVal ?? defStr} 改为 ${nVal ?? defStr}${hostSuffix}`
          );
        } else if (kind === 'maxTokens') {
          summaries.push(
            isEn
              ? `[${displayName}] Max tokens (${keyLabel}) changed from ${oVal ?? defStr} to ${nVal ?? defStr}${hostSuffix}`
              : `[${displayName}] 节点的最大 Token 数 (${keyLabel}) 从 ${oVal ?? defStr} 改为 ${nVal ?? defStr}${hostSuffix}`
          );
        } else if (kind === 'topP') {
          summaries.push(
            isEn
              ? `[${displayName}] Sampling parameter (${keyLabel}) changed from ${oVal ?? defStr} to ${nVal ?? defStr}${hostSuffix}`
              : `[${displayName}] 节点的采样参数 (${keyLabel}) 从 ${oVal ?? defStr} 改为 ${nVal ?? defStr}${hostSuffix}`
          );
        }
        coveredPaths.add(aPath);
      }
    }

    // 4d. HTTP Request URL / Method diff
    if (typeLower.includes('httprequest')) {
      const oldMethod = (oldParams.method || 'GET').toUpperCase();
      const newMethod = (newParams.method || 'GET').toUpperCase();
      if (oldMethod !== newMethod) {
        summaries.push(
          isEn
            ? `[${displayName}] HTTP method changed from ${oldMethod} to ${newMethod}`
            : `[${displayName}] HTTP 请求方法从 ${oldMethod} 改为 ${newMethod}`
        );
        coveredPaths.add('method');
      }
      if ((oldParams.url || '') !== (newParams.url || '')) {
        const emptyStr = isEn ? '(empty)' : '(空)';
        summaries.push(
          isEn
            ? `[${displayName}] HTTP URL changed from ${truncateText(oldParams.url || emptyStr, 36)} to ${truncateText(newParams.url || emptyStr, 36)}`
            : `[${displayName}] HTTP 请求 URL 从 ${truncateText(oldParams.url || emptyStr, 36)} 改为 ${truncateText(newParams.url || emptyStr, 36)}`
        );
        coveredPaths.add('url');
      }
    }

    // 4e. Schedule / Cron trigger diff
    if (typeLower.includes('scheduletrigger') || typeLower.endsWith('.cron')) {
      if (canonicalJson(oldParams.rule) !== canonicalJson(newParams.rule)) {
        summaries.push(
          isEn
            ? `[${displayName}] Schedule rule changed (${truncateText(JSON.stringify(oldParams.rule), 35)} -> ${truncateText(JSON.stringify(newParams.rule), 35)})`
            : `[${displayName}] 定时触发规则发生变更（${truncateText(JSON.stringify(oldParams.rule), 35)} -> ${truncateText(JSON.stringify(newParams.rule), 35)}）`
        );
        coveredPaths.add('rule');
      }
      if (canonicalJson(oldParams.triggerTimes) !== canonicalJson(newParams.triggerTimes)) {
        summaries.push(
          isEn
            ? `[${displayName}] Trigger times changed (${truncateText(JSON.stringify(oldParams.triggerTimes), 35)} -> ${truncateText(JSON.stringify(newParams.triggerTimes), 35)})`
            : `[${displayName}] 定时触发时间发生变更（${truncateText(JSON.stringify(oldParams.triggerTimes), 35)} -> ${truncateText(JSON.stringify(newParams.triggerTimes), 35)}）`
        );
        coveredPaths.add('triggerTimes');
      }
    }

    // 4f. Remaining uncovered parameter diffs
    const uncoveredDiffs = leafDiffs.filter((d) => !isPathCovered(d.path, coveredPaths));
    for (const d of uncoveredDiffs.slice(0, 5)) {
      if (d.kind === 'added_item') {
        const preview = d.after && typeof d.after === 'object' && 'value' in d.after ? d.after.value : d.after;
        summaries.push(
          isEn
            ? `[${displayName}] Added config \`${d.path}\` (value: ${truncateText(JSON.stringify(preview), 32)})${hostSuffix}`
            : `[${displayName}] 新增配置项 \`${d.path}\`（值: ${truncateText(JSON.stringify(preview), 32)}）${hostSuffix}`
        );
      } else if (d.kind === 'removed_item') {
        const preview = d.before && typeof d.before === 'object' && 'value' in d.before ? d.before.value : d.before;
        summaries.push(
          isEn
            ? `[${displayName}] Removed config \`${d.path}\` (was: ${truncateText(JSON.stringify(preview), 32)})${hostSuffix}`
            : `[${displayName}] 移除配置项 \`${d.path}\`（原值: ${truncateText(JSON.stringify(preview), 32)}）${hostSuffix}`
        );
      } else {
        summaries.push(
          isEn
            ? `[${displayName}] Parameter \`${d.path}\` changed from ${truncateText(JSON.stringify(d.before), 30)} to ${truncateText(JSON.stringify(d.after), 30)}${hostSuffix}`
            : `[${displayName}] 参数 \`${d.path}\` 从 ${truncateText(JSON.stringify(d.before), 30)} 改为 ${truncateText(JSON.stringify(d.after), 30)}${hostSuffix}`
        );
      }
    }
    if (uncoveredDiffs.length > 5) {
      summaries.push(
        isEn
          ? `[${displayName}] ${uncoveredDiffs.length - 5} additional parameter change(s)${hostSuffix}`
          : `[${displayName}] 另有 ${uncoveredDiffs.length - 5} 项参数变更${hostSuffix}`
      );
    }
  }

  // 5. Credentials type/name change
  const stripCredNoise = (creds) => {
    if (!creds || typeof creds !== 'object') return {};
    const out = {};
    for (const [k, v] of Object.entries(creds)) {
      out[k] = { name: v?.name || '' };
    }
    return out;
  };
  if (canonicalJson(stripCredNoise(oldNode.credentials)) !== canonicalJson(stripCredNoise(newNode.credentials))) {
    summaries.push(
      isEn ? `[${displayName}] Bound credentials changed` : `[${displayName}] 绑定的凭证配置发生变更`
    );
    fieldChanges.push({
      field: 'credentials',
      before: stripCredNoise(oldNode.credentials),
      after: stripCredNoise(newNode.credentials),
    });
  }

  // 6. Error handling policy change
  for (const policyKey of ['onError', 'continueOnFail', 'retryOnFail', 'maxTries']) {
    if ((oldNode[policyKey] ?? undefined) !== (newNode[policyKey] ?? undefined)) {
      const defStr = isEn ? 'default' : '默认';
      summaries.push(
        isEn
          ? `[${displayName}] Error policy \`${policyKey}\` changed from ${oldNode[policyKey] ?? defStr} to ${newNode[policyKey] ?? defStr}`
          : `[${displayName}] 错误处理策略 \`${policyKey}\` 从 ${oldNode[policyKey] ?? defStr} 改为 ${newNode[policyKey] ?? defStr}`
      );
      fieldChanges.push({ field: policyKey, before: oldNode[policyKey], after: newNode[policyKey] });
    }
  }

  return {
    isModified: summaries.length > 0,
    summaries,
    fieldChanges,
    codeDiffs,
  };
}

function extractNormalizedEdges(workflow, renameMap = new Map()) {
  const edges = new Map();
  const connections = workflow?.connections || {};
  for (const [rawFrom, connTypes] of Object.entries(connections)) {
    if (!connTypes || typeof connTypes !== 'object') continue;
    const from = renameMap.get(rawFrom) || rawFrom;
    for (const [connType, branches] of Object.entries(connTypes)) {
      if (!Array.isArray(branches)) continue;
      branches.forEach((targets, outputIndex) => {
        if (!Array.isArray(targets)) return;
        for (const t of targets) {
          if (!t?.node) continue;
          const to = renameMap.get(t.node) || t.node;
          const key = `${from}::${connType}::${outputIndex}::${to}::${t.index ?? 0}`;
          edges.set(key, {
            key,
            from,
            to,
            connType,
            outputIndex,
            inputIndex: t.index ?? 0,
          });
        }
      });
    }
  }
  return edges;
}

/**
 * Core Workflow Semantic Diff Engine.
 */
function diffWorkflows(oldWf, newWf, options = {}) {
  const lang = resolveLang(options.lang);
  const isEn = lang === 'en';

  const noise = {
    movedNodes: [],
    topLevelMetaChanges: [],
    stickyNoteChanges: 0,
    totalFilteredCount: 0,
  };

  for (const key of TOP_LEVEL_NOISE_KEYS) {
    if (canonicalJson(oldWf?.[key]) !== canonicalJson(newWf?.[key])) {
      noise.topLevelMetaChanges.push(key);
    }
  }

  const oldAllNodes = Array.isArray(oldWf?.nodes) ? oldWf.nodes : [];
  const newAllNodes = Array.isArray(newWf?.nodes) ? newWf.nodes : [];

  const oldStickies = oldAllNodes.filter(isStickyNote);
  const newStickies = newAllNodes.filter(isStickyNote);
  if (canonicalJson(oldStickies) !== canonicalJson(newStickies)) {
    noise.stickyNoteChanges = Math.max(1, Math.abs(newStickies.length - oldStickies.length) || 1);
  }

  const oldNodes = oldAllNodes.filter((n) => n && !isStickyNote(n));
  const newNodes = newAllNodes.filter((n) => n && !isStickyNote(n));

  const matchedOldIndices = new Set();
  const matchedNewIndices = new Set();
  const pairs = [];

  const oldIdMap = new Map();
  oldNodes.forEach((n, idx) => {
    if (n.id && !oldIdMap.has(n.id)) oldIdMap.set(n.id, idx);
  });

  newNodes.forEach((newNode, newIdx) => {
    if (newNode.id && oldIdMap.has(newNode.id)) {
      const oldIdx = oldIdMap.get(newNode.id);
      if (!matchedOldIndices.has(oldIdx)) {
        matchedOldIndices.add(oldIdx);
        matchedNewIndices.add(newIdx);
        pairs.push({ oldNode: oldNodes[oldIdx], newNode });
      }
    }
  });

  const unmatchedOldByName = new Map();
  oldNodes.forEach((n, idx) => {
    if (!matchedOldIndices.has(idx) && n.name) {
      unmatchedOldByName.set(n.name, idx);
    }
  });

  newNodes.forEach((newNode, newIdx) => {
    if (!matchedNewIndices.has(newIdx) && newNode.name && unmatchedOldByName.has(newNode.name)) {
      const oldIdx = unmatchedOldByName.get(newNode.name);
      matchedOldIndices.add(oldIdx);
      matchedNewIndices.add(newIdx);
      unmatchedOldByName.delete(newNode.name);
      pairs.push({ oldNode: oldNodes[oldIdx], newNode });
    }
  });

  const addedNodes = newNodes
    .filter((_, idx) => !matchedNewIndices.has(idx))
    .map((n) => ({ name: n.name, id: n.id, type: n.type }));

  const removedNodes = oldNodes
    .filter((_, idx) => !matchedOldIndices.has(idx))
    .map((n) => ({ name: n.name, id: n.id, type: n.type }));

  const renameMap = new Map();
  for (const { oldNode, newNode } of pairs) {
    if (oldNode.name !== newNode.name) {
      renameMap.set(oldNode.name, newNode.name);
    }
  }

  const oldEdges = extractNormalizedEdges(oldWf, renameMap);
  const newEdges = extractNormalizedEdges(newWf, new Map());

  const aiSubnodeHostMap = new Map();
  for (const edge of newEdges.values()) {
    if (edge.connType !== 'main') {
      if (!aiSubnodeHostMap.has(edge.from)) aiSubnodeHostMap.set(edge.from, new Set());
      aiSubnodeHostMap.get(edge.from).add(edge.to);
    }
  }

  const modifiedNodes = [];
  const unchangedNodes = [];

  for (const { oldNode, newNode } of pairs) {
    const posOld = Array.isArray(oldNode.position) ? oldNode.position : [];
    const posNew = Array.isArray(newNode.position) ? newNode.position : [];
    if (posOld[0] !== posNew[0] || posOld[1] !== posNew[1]) {
      noise.movedNodes.push({
        name: newNode.name,
        from: posOld,
        to: posNew,
      });
    }

    const aiHosts = aiSubnodeHostMap.has(newNode.name)
      ? Array.from(aiSubnodeHostMap.get(newNode.name))
      : [];
    const mod = summarizeNodeModification(oldNode, newNode, aiHosts, isEn);
    if (mod.isModified) {
      modifiedNodes.push({
        name: newNode.name,
        oldName: oldNode.name !== newNode.name ? oldNode.name : undefined,
        type: newNode.type,
        aiHosts: aiHosts.length > 0 ? aiHosts : undefined,
        summaries: mod.summaries,
        fieldChanges: mod.fieldChanges,
        ...(mod.codeDiffs.length > 0 ? { codeDiffs: mod.codeDiffs } : {}),
      });
    } else {
      unchangedNodes.push({
        name: newNode.name,
        type: newNode.type,
      });
    }
  }

  const addedConnections = [];
  const removedConnections = [];

  for (const [key, edge] of newEdges.entries()) {
    if (!oldEdges.has(key)) {
      addedConnections.push(edge);
    }
  }
  for (const [key, edge] of oldEdges.entries()) {
    if (!newEdges.has(key)) {
      removedConnections.push(edge);
    }
  }

  const settingsSummaries = [];
  if (canonicalJson(oldWf?.settings || {}) !== canonicalJson(newWf?.settings || {})) {
    const sDiffs = collectLeafDiffs(oldWf?.settings || {}, newWf?.settings || {});
    for (const d of sDiffs) {
      settingsSummaries.push(
        isEn
          ? `Workflow setting \`settings.${d.path}\` changed from ${JSON.stringify(d.before)} to ${JSON.stringify(d.after)}`
          : `工作流配置 \`settings.${d.path}\` 从 ${JSON.stringify(d.before)} 改为 ${JSON.stringify(d.after)}`
      );
    }
  }

  noise.totalFilteredCount =
    noise.movedNodes.length + noise.topLevelMetaChanges.length + noise.stickyNoteChanges;

  const humanSummaries = [];
  for (const n of addedNodes) {
    humanSummaries.push(isEn ? `Added node: [${n.name}] (${n.type})` : `新增节点：[${n.name}] (${n.type})`);
  }
  for (const n of removedNodes) {
    humanSummaries.push(isEn ? `Removed node: [${n.name}] (${n.type})` : `删除节点：[${n.name}] (${n.type})`);
  }
  for (const m of modifiedNodes) {
    humanSummaries.push(...m.summaries);
  }
  for (const c of addedConnections) {
    if (c.connType !== 'main') {
      humanSummaries.push(
        isEn
          ? `Attached AI sub-node: [${c.from}] --(${c.connType})--> [${c.to}]`
          : `挂载 AI 子节点：[${c.from}] --(${c.connType})--> [${c.to}]`
      );
    } else {
      const branchLabel =
        c.outputIndex > 0 ? (isEn ? ` (branch #${c.outputIndex})` : ` (分支 #${c.outputIndex})`) : '';
      humanSummaries.push(
        isEn
          ? `Added connection: [${c.from}]${branchLabel} -> [${c.to}]`
          : `新增连线：[${c.from}]${branchLabel} -> [${c.to}]`
      );
    }
  }
  for (const c of removedConnections) {
    if (c.connType !== 'main') {
      humanSummaries.push(
        isEn
          ? `Detached AI sub-node: [${c.from}] -x(${c.connType})x-> [${c.to}]`
          : `解除 AI 子节点挂载：[${c.from}] -x(${c.connType})x-> [${c.to}]`
      );
    } else {
      const branchLabel =
        c.outputIndex > 0 ? (isEn ? ` (branch #${c.outputIndex})` : ` (分支 #${c.outputIndex})`) : '';
      humanSummaries.push(
        isEn
          ? `Removed connection: [${c.from}]${branchLabel} -x-> [${c.to}]`
          : `移除连线：[${c.from}]${branchLabel} -x-> [${c.to}]`
      );
    }
  }
  humanSummaries.push(...settingsSummaries);

  const logicChangeCount = humanSummaries.length;

  let noiseNote = '';
  if (noise.totalFilteredCount > 0) {
    if (isEn) {
      const parts = [];
      if (noise.movedNodes.length > 0) parts.push(`${noise.movedNodes.length} moved node(s)`);
      if (noise.topLevelMetaChanges.length > 0) parts.push(`${noise.topLevelMetaChanges.length} canvas/version metadata field(s)`);
      if (noise.stickyNoteChanges > 0) parts.push('sticky note edits');
      noiseNote = ` (auto-filtered ${noise.totalFilteredCount} UI noise item(s): ${parts.join(', ')})`;
    } else {
      const parts = [];
      if (noise.movedNodes.length > 0) parts.push(`${noise.movedNodes.length} 个节点的坐标移动`);
      if (noise.topLevelMetaChanges.length > 0) parts.push(`${noise.topLevelMetaChanges.length} 项画布/版本元数据`);
      if (noise.stickyNoteChanges > 0) parts.push('便签调整');
      noiseNote = `（已自动过滤 ${parts.join('、')} 等共 ${noise.totalFilteredCount} 处 UI 噪音）`;
    }
  }

  let overview;
  if (logicChangeCount === 0) {
    overview = isEn
      ? `No business logic changes detected${noiseNote || ' (both workflows are semantically identical)'}.`
      : `未检测到任何业务逻辑变更${noiseNote || '（两份工作流逻辑完全一致）'}。`;
  } else {
    const sep = isEn ? '; ' : '；';
    const topItems = humanSummaries
      .slice(0, 4)
      .map((s, idx) => `${formatCircledIndex(idx)} ${s}`)
      .join(sep);
    if (isEn) {
      const moreSuffix = logicChangeCount > 4 ? ` (${logicChangeCount} total)` : '';
      overview = `Only ${logicChangeCount} logic change(s) detected${noiseNote}: ${topItems}${moreSuffix}.`;
    } else {
      const moreSuffix = logicChangeCount > 4 ? ` 等共 ${logicChangeCount} 处` : '';
      overview = `本次仅修改 ${logicChangeCount} 处逻辑${noiseNote}：${topItems}${moreSuffix}。`;
    }
  }

  const mermaid = buildDiffMermaid(
    {
      newWf,
      addedNodes,
      removedNodes,
      modifiedNodes,
      unchangedNodes,
      addedConnections,
      removedConnections,
      newEdges,
    },
    { lang }
  );

  return {
    hasLogicChanges: logicChangeCount > 0,
    logicChangeCount,
    overview,
    humanSummaries,
    noise,
    addedNodes,
    removedNodes,
    modifiedNodes,
    unchangedNodes,
    addedConnections,
    removedConnections,
    settingsSummaries,
    mermaid,
  };
}

function escapeMermaidLabel(str) {
  return String(str || '')
    .replace(/"/g, "'")
    .replace(/\r?\n/g, ' ');
}

function buildDiffMermaid(
  {
    addedNodes,
    removedNodes,
    modifiedNodes,
    unchangedNodes,
    addedConnections,
    removedConnections,
    newEdges,
  },
  options = {}
) {
  const isEn = resolveLang(options.lang) === 'en';
  const lines = ['flowchart LR'];
  const nodeIdMap = new Map();
  let seq = 1;

  const assignId = (name) => {
    if (!nodeIdMap.has(name)) {
      nodeIdMap.set(name, `N${seq++}`);
    }
    return nodeIdMap.get(name);
  };

  for (const n of unchangedNodes) {
    const id = assignId(n.name);
    lines.push(`  ${id}["${escapeMermaidLabel(n.name)}"]:::unchanged`);
  }
  for (const n of modifiedNodes) {
    const id = assignId(n.name);
    const renameHint = n.oldName ? (isEn ? ` (was: ${n.oldName})` : ` (原: ${n.oldName})`) : '';
    lines.push(`  ${id}["[~] ${escapeMermaidLabel(n.name + renameHint)}"]:::modified`);
  }
  for (const n of addedNodes) {
    const id = assignId(n.name);
    lines.push(`  ${id}["[+] ${escapeMermaidLabel(n.name)}"]:::added`);
  }
  for (const n of removedNodes) {
    const id = assignId(n.name);
    lines.push(`  ${id}["[-] ${escapeMermaidLabel(n.name)}"]:::removed`);
  }

  const addedEdgeKeys = new Set(addedConnections.map((e) => e.key));

  for (const [key, edge] of newEdges.entries()) {
    const fromId = assignId(edge.from);
    const toId = assignId(edge.to);
    if (edge.connType !== 'main') {
      const prefix = addedEdgeKeys.has(key) ? '+ ' : '';
      lines.push(`  ${fromId} -.->|"${escapeMermaidLabel(prefix + edge.connType)}"| ${toId}`);
    } else if (addedEdgeKeys.has(key)) {
      lines.push(`  ${fromId} ==>|"${isEn ? '+ added' : '+ 新增'}"| ${toId}`);
    } else if (edge.outputIndex > 0) {
      lines.push(`  ${fromId} -->|"${isEn ? `branch ${edge.outputIndex}` : `分支${edge.outputIndex}`}"| ${toId}`);
    } else {
      lines.push(`  ${fromId} --> ${toId}`);
    }
  }

  for (const edge of removedConnections) {
    const fromId = assignId(edge.from);
    const toId = assignId(edge.to);
    if (edge.connType !== 'main') {
      lines.push(`  ${fromId} -.->|"- ${escapeMermaidLabel(edge.connType)}"| ${toId}`);
    } else {
      lines.push(`  ${fromId} -.->|"${isEn ? '- removed' : '- 移除'}"| ${toId}`);
    }
  }

  lines.push('  classDef added fill:#dcfce7,stroke:#16a34a,stroke-width:2px,color:#14532d;');
  lines.push('  classDef modified fill:#fef3c7,stroke:#d97706,stroke-width:2px,color:#78350f;');
  lines.push('  classDef removed fill:#fee2e2,stroke:#dc2626,stroke-width:2px,stroke-dasharray: 5 5,color:#7f1d1d;');
  lines.push('  classDef unchanged fill:#f8fafc,stroke:#94a3b8,stroke-width:1px,color:#334155;');

  return lines.join('\n');
}

function formatDiffReport(diffResult, { format = 'text', color, lang, oldWf, newWf } = {}) {
  const resolvedLang = resolveLang(lang);
  const isEn = resolvedLang === 'en';

  if (format === 'json') {
    return JSON.stringify(diffResult, null, 2);
  }

  if (format === 'html') {
    return renderDiffHtmlReport(diffResult, { oldWf, newWf, lang: resolvedLang });
  }

  if (format === 'markdown') {
    const md = [];
    md.push(
      isEn
        ? '## 🔍 n8n-xray Workflow Logic Change Report (Semantic Diff)'
        : '## 🔍 n8n-xray 工作流逻辑变更报告 (Semantic Diff)'
    );
    md.push('');
    md.push(`> **${isEn ? 'Overview' : '总览'}**: ${diffResult.overview}`);
    md.push('');
    if (diffResult.noise.totalFilteredCount > 0) {
      const movedNames = diffResult.noise.movedNodes.map((n) => `\`${n.name}\``).join(', ');
      if (isEn) {
        md.push(
          `- 🧹 **Filtered UI/Metadata Noise**: **${diffResult.noise.totalFilteredCount}** item(s)` +
            (diffResult.noise.movedNodes.length > 0 ? ` (moved nodes: ${movedNames})` : '') +
            (diffResult.noise.topLevelMetaChanges.length > 0
              ? ` (metadata fields: \`${diffResult.noise.topLevelMetaChanges.join('`, `')}\`)`
              : '')
        );
      } else {
        md.push(
          `- 🧹 **已过滤 UI/元数据噪音**：共 **${diffResult.noise.totalFilteredCount}** 处` +
            (diffResult.noise.movedNodes.length > 0 ? `（坐标移动节点：${movedNames}）` : '') +
            (diffResult.noise.topLevelMetaChanges.length > 0
              ? `（元数据字段：\`${diffResult.noise.topLevelMetaChanges.join('`, `')}\`）`
              : '')
        );
      }
    }
    md.push(
      isEn
        ? `- 📊 **Node Stats**: Added **${diffResult.addedNodes.length}** | Modified **${diffResult.modifiedNodes.length}** | Removed **${diffResult.removedNodes.length}** | Unchanged **${diffResult.unchangedNodes.length}**`
        : `- 📊 **节点统计**：新增 **${diffResult.addedNodes.length}** | 修改 **${diffResult.modifiedNodes.length}** | 删除 **${diffResult.removedNodes.length}** | 未变 **${diffResult.unchangedNodes.length}**`
    );
    md.push('');

    if (diffResult.humanSummaries.length > 0) {
      md.push(isEn ? '### 📝 Real Logic Changes' : '### 📝 真实逻辑改动清单（人话摘要）');
      md.push('');
      diffResult.humanSummaries.forEach((item, idx) => {
        md.push(`${idx + 1}. ${item}`);
      });
      md.push('');
    }

    const allCodeDiffs = [];
    for (const m of diffResult.modifiedNodes || []) {
      for (const cd of m.codeDiffs || []) {
        allCodeDiffs.push({ nodeName: m.name, field: cd.field, unifiedDiff: cd.unifiedDiff });
      }
    }
    if (allCodeDiffs.length > 0) {
      md.push(isEn ? '### 🧩 Code & Prompt Unified Diff' : '### 🧩 脚本与 Prompt 逐行 Unified Diff');
      md.push('');
      for (const item of allCodeDiffs) {
        md.push(`#### \`[${item.nodeName}]\` · \`${item.field}\``);
        md.push('```diff');
        md.push(item.unifiedDiff);
        md.push('```');
        md.push('');
      }
    }

    md.push(isEn ? '### 🗺️ Logic Change Flowchart (Mermaid)' : '### 🗺️ 逻辑变更拓扑图 (Mermaid)');
    md.push('');
    md.push('```mermaid');
    md.push(diffResult.mermaid);
    md.push('```');
    return md.join('\n');
  }

  // Default: terminal colored text format
  const c = createColorizer(color);
  const out = [];
  out.push(
    c.bold(
      isEn
        ? '🩻 n8n-xray Semantic Workflow Diff Report'
        : '🩻 n8n-xray 语义级工作流对比报告 (Semantic Diff)'
    )
  );
  out.push(c.gray('─'.repeat(68)));

  if (diffResult.noise.totalFilteredCount > 0) {
    if (isEn) {
      const movedInfo =
        diffResult.noise.movedNodes.length > 0
          ? ` [moved: ${diffResult.noise.movedNodes.map((n) => n.name).join(', ')}]`
          : '';
      const metaInfo =
        diffResult.noise.topLevelMetaChanges.length > 0
          ? ` [meta: ${diffResult.noise.topLevelMetaChanges.join(', ')}]`
          : '';
      out.push(
        c.cyan(
          `🧹 Noise Stripped: Auto-filtered ${diffResult.noise.totalFilteredCount} canvas coordinate/metadata change(s)${movedInfo}${metaInfo}`
        )
      );
    } else {
      const movedInfo =
        diffResult.noise.movedNodes.length > 0
          ? ` [坐标移动: ${diffResult.noise.movedNodes.map((n) => n.name).join(', ')}]`
          : '';
      const metaInfo =
        diffResult.noise.topLevelMetaChanges.length > 0
          ? ` [元数据: ${diffResult.noise.topLevelMetaChanges.join(', ')}]`
          : '';
      out.push(
        c.cyan(`🧹 噪音剥离: 已自动过滤 ${diffResult.noise.totalFilteredCount} 处画布坐标/UI元数据噪音${movedInfo}${metaInfo}`)
      );
    }
  } else {
    out.push(
      c.gray(isEn ? '🧹 Noise Stripped: No canvas coordinate or metadata noise' : '🧹 噪音剥离: 无画布坐标或元数据噪音')
    );
  }

  out.push(
    isEn
      ? `📊 Node Stats: ${c.green(`+${diffResult.addedNodes.length} added`)} | ${c.yellow(`~${diffResult.modifiedNodes.length} modified`)} | ${c.red(`-${diffResult.removedNodes.length} removed`)} | ${c.gray(`${diffResult.unchangedNodes.length} unchanged`)}`
      : `📊 节点统计: ${c.green(`+${diffResult.addedNodes.length} 新增`)} | ${c.yellow(`~${diffResult.modifiedNodes.length} 修改`)} | ${c.red(`-${diffResult.removedNodes.length} 删除`)} | ${c.gray(`${diffResult.unchangedNodes.length} 未变`)}`
  );
  out.push('');
  out.push(c.bold(isEn ? '💡 Executive Overview:' : '💡 核心摘要:'));
  out.push(`   ${diffResult.hasLogicChanges ? c.yellow(diffResult.overview) : c.green(diffResult.overview)}`);

  if (diffResult.humanSummaries.length > 0) {
    out.push('');
    out.push(c.bold(isEn ? '📝 Logic Change Details:' : '📝 逻辑变更明细:'));
    diffResult.humanSummaries.forEach((item, idx) => {
      let badge = c.yellow('~');
      if (
        item.startsWith('新增') ||
        item.startsWith('挂载') ||
        item.startsWith('Added ') ||
        item.startsWith('Attached ')
      ) {
        badge = c.green('+');
      } else if (
        item.startsWith('删除') ||
        item.startsWith('移除') ||
        item.startsWith('解除') ||
        item.startsWith('Removed ') ||
        item.startsWith('Detached ')
      ) {
        badge = c.red('-');
      }
      out.push(`  ${badge} ${idx + 1}. ${item}`);
    });
  }

  return out.join('\n');
}

module.exports = {
  diffWorkflows,
  buildDiffMermaid,
  buildUnifiedLineDiff,
  formatDiffReport,
};
