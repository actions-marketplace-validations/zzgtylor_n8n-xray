'use strict';

const path = require('node:path');
const vm = require('node:vm');
const { Worker, MessageChannel, receiveMessageOnPort } = require('node:worker_threads');
const { resolveLang, createColorizer, deepClone, findBestNodeMatch, truncateText } = require('./utils/helpers');
const { isStickyNote, isOutboundSideEffectNode, buildWorkflowGraph } = require('./utils/graph');
const {
  normalizeItems,
  buildN8nSandboxGlobals,
  evaluateStringParameter,
  evaluateParametersDeep,
} = require('./utils/expression');
const { renderReplayHtmlReport } = require('./htmlReport');

const EXPRESSION_MODULE_PATH = path.join(__dirname, 'utils', 'expression.js');

const ASYNC_CODE_WORKER_SOURCE = `
'use strict';
const vm = require('node:vm');
const { workerData } = require('node:worker_threads');
const { normalizeItems, buildN8nSandboxGlobals } = require(workerData.expressionModulePath);

(async () => {
  const {
    sab,
    port,
    code,
    mode,
    typeLower,
    nodeName,
    items,
    nodeOutputsEntries,
    nodeContextsEntries,
    staticDataStore,
    env,
    nowIso,
    timeoutMs,
  } = workerData;

  const signal = new Int32Array(sab);
  const logs = [];
  const sandboxConsole = {
    log: (...args) => logs.push(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')),
    warn: (...args) => logs.push('[WARN] ' + args.map(String).join(' ')),
    error: (...args) => logs.push('[ERROR] ' + args.map(String).join(' ')),
  };

  const nodeOutputs = new Map(nodeOutputsEntries);
  const nodeContexts = new Map(nodeContextsEntries);

  try {
    let outItems = [];
    if (mode === 'runOnceForEachItem') {
      for (let idx = 0; idx < items.length; idx++) {
        const clonedItem = JSON.parse(JSON.stringify(items[idx]));
        const itemArg = typeLower.endsWith('.functionitem') ? clonedItem.json : clonedItem;
        const globals = buildN8nSandboxGlobals({
          currentItem: clonedItem,
          inputItems: items,
          itemIndex: idx,
          nodeOutputs,
          nodeContexts,
          staticDataStore,
          currentNodeName: nodeName,
          env,
          nowIso,
          extraGlobals: { item: itemArg, console: sandboxConsole },
        });
        const ctx = vm.createContext(globals);
        const script = new vm.Script('(async function() {\\n' + code + '\\n})()', {
          filename: nodeName + '.code.js',
        });
        const res = await script.runInContext(ctx, { timeout: timeoutMs });
        if (res !== undefined && res !== null) {
          outItems.push(...normalizeItems([res]));
        }
      }
    } else {
      const clonedItems = JSON.parse(JSON.stringify(items));
      const globals = buildN8nSandboxGlobals({
        currentItem: clonedItems[0] || { json: {} },
        inputItems: clonedItems,
        itemIndex: 0,
        nodeOutputs,
        nodeContexts,
        staticDataStore,
        currentNodeName: nodeName,
        env,
        nowIso,
        extraGlobals: { items: clonedItems, console: sandboxConsole },
      });
      const ctx = vm.createContext(globals);
      const script = new vm.Script('(async function() {\\n' + code + '\\n})()', {
        filename: nodeName + '.code.js',
      });
      const res = await script.runInContext(ctx, { timeout: timeoutMs });
      outItems = res === undefined ? [] : normalizeItems(res);
    }

    port.postMessage({
      ok: true,
      outItems,
      logs,
      staticDataStore,
    });
  } catch (err) {
    port.postMessage({
      ok: false,
      error: {
        message: err && err.message ? err.message : String(err),
        stack: err && err.stack ? err.stack : '',
      },
      logs,
      staticDataStore,
    });
  } finally {
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0, 1);
    port.close();
  }
})();
`;

function runAsyncCodeViaWorkerSync(node, items, runtimeState, isEn = false) {
  const params = node.parameters || {};
  const code = params.jsCode ?? params.functionCode ?? '';
  const typeLower = String(node.type || '').toLowerCase();
  const mode =
    params.mode || (typeLower.endsWith('.functionitem') ? 'runOnceForEachItem' : 'runOnceForAllItems');
  const timeoutMs = 3000;

  const sab = new SharedArrayBuffer(4);
  const signal = new Int32Array(sab);
  const { port1, port2 } = new MessageChannel();

  const worker = new Worker(ASYNC_CODE_WORKER_SOURCE, {
    eval: true,
    workerData: {
      expressionModulePath: EXPRESSION_MODULE_PATH,
      sab,
      port: port1,
      code,
      mode,
      typeLower,
      nodeName: node.name,
      items,
      nodeOutputsEntries: Array.from(runtimeState.nodeOutputs.entries()),
      nodeContextsEntries: Array.from(runtimeState.nodeContexts.entries()),
      staticDataStore: runtimeState.staticDataStore,
      env: runtimeState.env,
      nowIso: runtimeState.nowIso,
      timeoutMs,
    },
    transferList: [port1],
  });

  try {
    const waitStatus = Atomics.wait(signal, 0, 0, timeoutMs + 1000);
    if (waitStatus === 'timed-out') {
      throw new Error(
        isEn
          ? `Async Code node "${node.name}" timed out (${timeoutMs}ms)`
          : `异步 Code 节点 "${node.name}" 执行超时 (${timeoutMs}ms)`
      );
    }
    const packet = receiveMessageOnPort(port2);
    const payload = packet?.message;
    if (!payload) {
      throw new Error(
        isEn
          ? `Async Code node "${node.name}" returned no execution payload`
          : `异步 Code 节点 "${node.name}" 未返回执行结果`
      );
    }

    if (payload.staticDataStore && typeof payload.staticDataStore === 'object') {
      for (const [k, v] of Object.entries(payload.staticDataStore)) {
        runtimeState.staticDataStore[k] = v;
      }
    }

    if (!payload.ok) {
      const err = new Error(payload.error?.message || 'Code execution failed');
      if (payload.error?.stack) err.stack = payload.error.stack;
      throw err;
    }

    return {
      outputBranches: [normalizeItems(payload.outItems)],
      logs: payload.logs || [],
    };
  } finally {
    port2.close();
    worker.terminate();
  }
}

function setByDotPath(target, dotPath, val) {
  const parts = String(dotPath).split('.');
  let curr = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (!curr[k] || typeof curr[k] !== 'object') {
      curr[k] = {};
    }
    curr = curr[k];
  }
  curr[parts[parts.length - 1]] = val;
}

function coerceSetType(val, type) {
  if (!type) return val;
  const t = String(type).toLowerCase();
  if (t === 'number') return typeof val === 'number' ? val : Number(val);
  if (t === 'boolean') {
    if (typeof val === 'boolean') return val;
    if (val === 'true' || val === '1' || val === 1) return true;
    if (val === 'false' || val === '0' || val === 0) return false;
    return Boolean(val);
  }
  if (t === 'string') return val === undefined || val === null ? '' : String(val);
  if ((t === 'object' || t === 'array') && typeof val === 'string') {
    try {
      return JSON.parse(val);
    } catch {
      return val;
    }
  }
  return val;
}

function evaluateSingleCondition({ left, op, right, type }) {
  const operation = String(op || 'equals').toLowerCase();
  const valueType = String(type || '').toLowerCase();

  if (operation === 'empty' || operation === 'isempty') {
    return (
      left === undefined ||
      left === null ||
      left === '' ||
      (Array.isArray(left) && left.length === 0) ||
      (typeof left === 'object' && Object.keys(left).length === 0)
    );
  }
  if (operation === 'notempty' || operation === 'isnotempty') {
    return !(
      left === undefined ||
      left === null ||
      left === '' ||
      (Array.isArray(left) && left.length === 0) ||
      (typeof left === 'object' && Object.keys(left).length === 0)
    );
  }
  if (operation === 'exists') return left !== undefined && left !== null;
  if (operation === 'notexists') return left === undefined || left === null;
  if (operation === 'true') return Boolean(left) === true;
  if (operation === 'false') return Boolean(left) === false;

  if (
    valueType === 'number' ||
    ['gt', 'gte', 'lt', 'lte', 'larger', 'largerequal', 'smaller', 'smallerequal'].includes(operation)
  ) {
    const a = Number(left);
    const b = Number(right);
    switch (operation) {
      case 'gt':
      case 'larger':
        return a > b;
      case 'gte':
      case 'largerequal':
        return a >= b;
      case 'lt':
      case 'smaller':
        return a < b;
      case 'lte':
      case 'smallerequal':
        return a <= b;
      case 'noteequal':
      case 'notequals':
      case 'notequal':
        return a !== b;
      case 'equal':
      case 'equals':
      default:
        return a === b;
    }
  }

  if (valueType === 'boolean') {
    const a = Boolean(left);
    const b = right === 'true' ? true : right === 'false' ? false : Boolean(right);
    return operation.includes('not') ? a !== b : a === b;
  }

  const sLeft = left === undefined || left === null ? '' : String(left);
  const sRight = right === undefined || right === null ? '' : String(right);

  switch (operation) {
    case 'contains':
      return sLeft.includes(sRight);
    case 'notcontains':
      return !sLeft.includes(sRight);
    case 'startswith':
      return sLeft.startsWith(sRight);
    case 'endswith':
      return sLeft.endsWith(sRight);
    case 'regex':
      return new RegExp(sRight).test(sLeft);
    case 'notequal':
    case 'notequals':
      return sLeft !== sRight;
    case 'equal':
    case 'equals':
    default:
      return left == right || sLeft === sRight;
  }
}

function evaluateConditionBlock(conditionsParam, runtimeOpts) {
  if (!conditionsParam || typeof conditionsParam !== 'object') return true;

  const evalVal = (v) => (typeof v === 'string' ? evaluateStringParameter(v, runtimeOpts) : v);

  if (Array.isArray(conditionsParam.conditions)) {
    const combinator = String(conditionsParam.combinator || 'and').toLowerCase();
    if (conditionsParam.conditions.length === 0) return true;
    const results = conditionsParam.conditions.map((c) => {
      const left = evalVal(c.leftValue);
      const right = evalVal(c.rightValue);
      const op = typeof c.operator === 'object' ? c.operator?.operation : c.operator;
      const type = typeof c.operator === 'object' ? c.operator?.type : undefined;
      return evaluateSingleCondition({ left, op, right, type });
    });
    return combinator === 'or' ? results.some(Boolean) : results.every(Boolean);
  }

  const checks = [];
  for (const typeKey of ['number', 'string', 'boolean']) {
    const list = conditionsParam[typeKey];
    if (Array.isArray(list)) {
      for (const c of list) {
        checks.push(
          evaluateSingleCondition({
            left: evalVal(c.value1),
            op: c.operation,
            right: evalVal(c.value2),
            type: typeKey,
          })
        );
      }
    }
  }
  if (checks.length === 0) return true;
  const combineOp = String(conditionsParam.combineOperation || 'ALL').toUpperCase();
  return combineOp === 'ANY' ? checks.some(Boolean) : checks.every(Boolean);
}

function isThenable(v) {
  return Boolean(v && (typeof v === 'object' || typeof v === 'function') && typeof v.then === 'function');
}

function executeCodeNodeSync(node, items, runtimeState, isEn = false) {
  const params = node.parameters || {};
  const code = params.jsCode ?? params.functionCode ?? '';
  const typeLower = String(node.type || '').toLowerCase();
  const mode =
    params.mode || (typeLower.endsWith('.functionitem') ? 'runOnceForEachItem' : 'runOnceForAllItems');

  let syncScript;
  try {
    syncScript = new vm.Script(`(function() {\n${code}\n})()`, {
      filename: `${node.name}.code.js`,
    });
  } catch (compileErr) {
    if (compileErr instanceof SyntaxError && /\bawait\b/.test(code)) {
      return runAsyncCodeViaWorkerSync(node, items, runtimeState, isEn);
    }
    throw compileErr;
  }

  const logs = [];
  const sandboxConsole = {
    log: (...args) => logs.push(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')),
    warn: (...args) => logs.push('[WARN] ' + args.map(String).join(' ')),
    error: (...args) => logs.push('[ERROR] ' + args.map(String).join(' ')),
  };

  if (mode === 'runOnceForEachItem') {
    const outItems = [];
    for (let idx = 0; idx < items.length; idx++) {
      const clonedItem = deepClone(items[idx]);
      const itemArg = typeLower.endsWith('.functionitem') ? clonedItem.json : clonedItem;
      const globals = buildN8nSandboxGlobals({
        currentItem: clonedItem,
        inputItems: items,
        itemIndex: idx,
        nodeOutputs: runtimeState.nodeOutputs,
        nodeContexts: runtimeState.nodeContexts,
        staticDataStore: runtimeState.staticDataStore,
        currentNodeName: node.name,
        env: runtimeState.env,
        nowIso: runtimeState.nowIso,
        extraGlobals: {
          item: itemArg,
          console: sandboxConsole,
        },
      });
      const ctx = vm.createContext(globals);
      const res = syncScript.runInContext(ctx, { timeout: 2500 });
      if (isThenable(res)) {
        return runAsyncCodeViaWorkerSync(node, items, runtimeState, isEn);
      }
      if (res !== undefined && res !== null) {
        outItems.push(...normalizeItems([res]));
      }
    }
    return { outputBranches: [outItems], logs };
  }

  const clonedItems = deepClone(items);
  const globals = buildN8nSandboxGlobals({
    currentItem: clonedItems[0] || { json: {} },
    inputItems: clonedItems,
    itemIndex: 0,
    nodeOutputs: runtimeState.nodeOutputs,
    nodeContexts: runtimeState.nodeContexts,
    staticDataStore: runtimeState.staticDataStore,
    currentNodeName: node.name,
    env: runtimeState.env,
    nowIso: runtimeState.nowIso,
    extraGlobals: {
      items: clonedItems,
      console: sandboxConsole,
    },
  });
  const ctx = vm.createContext(globals);
  const res = syncScript.runInContext(ctx, { timeout: 2500 });
  if (isThenable(res)) {
    return runAsyncCodeViaWorkerSync(node, items, runtimeState, isEn);
  }
  const normalized = res === undefined ? [] : normalizeItems(res);
  return { outputBranches: [normalized], logs };
}

async function executeCodeNodeAsync(node, items, runtimeState) {
  const params = node.parameters || {};
  const code = params.jsCode ?? params.functionCode ?? '';
  const typeLower = String(node.type || '').toLowerCase();
  const mode =
    params.mode || (typeLower.endsWith('.functionitem') ? 'runOnceForEachItem' : 'runOnceForAllItems');

  const logs = [];
  const sandboxConsole = {
    log: (...args) => logs.push(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')),
    warn: (...args) => logs.push('[WARN] ' + args.map(String).join(' ')),
    error: (...args) => logs.push('[ERROR] ' + args.map(String).join(' ')),
  };

  const asyncScript = new vm.Script(`(async function() {\n${code}\n})()`, {
    filename: `${node.name}.code.js`,
  });

  if (mode === 'runOnceForEachItem') {
    const outItems = [];
    for (let idx = 0; idx < items.length; idx++) {
      const clonedItem = deepClone(items[idx]);
      const itemArg = typeLower.endsWith('.functionitem') ? clonedItem.json : clonedItem;
      const globals = buildN8nSandboxGlobals({
        currentItem: clonedItem,
        inputItems: items,
        itemIndex: idx,
        nodeOutputs: runtimeState.nodeOutputs,
        nodeContexts: runtimeState.nodeContexts,
        staticDataStore: runtimeState.staticDataStore,
        currentNodeName: node.name,
        env: runtimeState.env,
        nowIso: runtimeState.nowIso,
        extraGlobals: { item: itemArg, console: sandboxConsole },
      });
      const ctx = vm.createContext(globals);
      const res = await asyncScript.runInContext(ctx, { timeout: 2500 });
      if (res !== undefined && res !== null) {
        outItems.push(...normalizeItems([res]));
      }
    }
    return { outputBranches: [outItems], logs };
  }

  const clonedItems = deepClone(items);
  const globals = buildN8nSandboxGlobals({
    currentItem: clonedItems[0] || { json: {} },
    inputItems: clonedItems,
    itemIndex: 0,
    nodeOutputs: runtimeState.nodeOutputs,
    nodeContexts: runtimeState.nodeContexts,
    staticDataStore: runtimeState.staticDataStore,
    currentNodeName: node.name,
    env: runtimeState.env,
    nowIso: runtimeState.nowIso,
    extraGlobals: { items: clonedItems, console: sandboxConsole },
  });
  const ctx = vm.createContext(globals);
  const res = await asyncScript.runInContext(ctx, { timeout: 2500 });
  const normalized = res === undefined ? [] : normalizeItems(res);
  return { outputBranches: [normalized], logs };
}

function executeSetNode(node, items, runtimeState) {
  const params = node.parameters || {};
  const includeOther =
    params.includeOtherFields !== undefined
      ? Boolean(params.includeOtherFields)
      : params.keepOnlySet
      ? false
      : true;

  const outItems = items.map((item, idx) => {
    const runtimeOpts = {
      currentItem: item,
      inputItems: items,
      itemIndex: idx,
      nodeOutputs: runtimeState.nodeOutputs,
      nodeContexts: runtimeState.nodeContexts,
      staticDataStore: runtimeState.staticDataStore,
      currentNodeName: node.name,
      env: runtimeState.env,
      nowIso: runtimeState.nowIso,
    };
    const baseJson = includeOther ? deepClone(item.json) : {};

    if (Array.isArray(params.assignments?.assignments)) {
      for (const assign of params.assignments.assignments) {
        if (!assign?.name) continue;
        const rawVal = evaluateParametersDeep(assign.value, runtimeOpts);
        const finalVal = coerceSetType(rawVal, assign.type);
        setByDotPath(baseJson, assign.name, finalVal);
      }
    }

    if (params.values && typeof params.values === 'object') {
      for (const [valType, list] of Object.entries(params.values)) {
        if (!Array.isArray(list)) continue;
        for (const entry of list) {
          if (!entry?.name) continue;
          const rawVal = evaluateParametersDeep(entry.value, runtimeOpts);
          setByDotPath(baseJson, entry.name, coerceSetType(rawVal, valType));
        }
      }
    }

    return { json: baseJson };
  });

  return { outputBranches: [outItems], logs: [] };
}

function executeIfNode(node, items, runtimeState) {
  const params = node.parameters || {};
  const condBlock = params.conditions ? { ...params.conditions, combineOperation: params.combineOperation } : {};
  const trueItems = [];
  const falseItems = [];

  items.forEach((item, idx) => {
    const matched = evaluateConditionBlock(condBlock, {
      currentItem: item,
      inputItems: items,
      itemIndex: idx,
      nodeOutputs: runtimeState.nodeOutputs,
      nodeContexts: runtimeState.nodeContexts,
      staticDataStore: runtimeState.staticDataStore,
      currentNodeName: node.name,
      env: runtimeState.env,
      nowIso: runtimeState.nowIso,
    });
    if (matched) trueItems.push(deepClone(item));
    else falseItems.push(deepClone(item));
  });

  return { outputBranches: [trueItems, falseItems], logs: [] };
}

function executeSwitchNode(node, items, runtimeState) {
  const params = node.parameters || {};
  const rules = params.rules?.values || params.rules?.rules || [];
  const hasFallback = params.options?.fallbackOutput === 'extra';
  const branchCount = rules.length + (hasFallback ? 1 : 0);
  const branches = Array.from({ length: Math.max(1, branchCount) }, () => []);

  items.forEach((item, idx) => {
    let matchedAny = false;
    rules.forEach((rule, rIdx) => {
      if (matchedAny && params.options?.allMatchingOutputs !== true) return;
      const condBlock = rule.conditions || rule;
      const ok = evaluateConditionBlock(condBlock, {
        currentItem: item,
        inputItems: items,
        itemIndex: idx,
        nodeOutputs: runtimeState.nodeOutputs,
        nodeContexts: runtimeState.nodeContexts,
        staticDataStore: runtimeState.staticDataStore,
        currentNodeName: node.name,
        env: runtimeState.env,
        nowIso: runtimeState.nowIso,
      });
      if (ok) {
        matchedAny = true;
        branches[rIdx].push(deepClone(item));
      }
    });
    if (!matchedAny && hasFallback) {
      branches[rules.length].push(deepClone(item));
    }
  });

  return { outputBranches: branches, logs: [] };
}

function executeMergeNode(node, portItemsMap) {
  const params = node.parameters || {};
  const mode = String(params.mode || 'append').toLowerCase();
  const sortedPorts = Array.from(portItemsMap.keys()).sort((a, b) => a - b);

  if (mode === 'choosebranch') {
    const chosenInput = Number(params.useDataOfInput ?? params.output ?? 1) - 1;
    const chosen = portItemsMap.get(Math.max(0, chosenInput)) || portItemsMap.get(sortedPorts[0]) || [];
    return { outputBranches: [deepClone(chosen)], logs: [] };
  }

  if (
    mode === 'combine' ||
    mode === 'mergebyposition' ||
    mode === 'combinebyposition' ||
    mode === 'mergebyfields'
  ) {
    const port0 = portItemsMap.get(0) || [];
    const port1 = portItemsMap.get(1) || [];
    if (port0.length === 0) return { outputBranches: [deepClone(port1)], logs: [] };
    if (port1.length === 0) return { outputBranches: [deepClone(port0)], logs: [] };

    const combineBy = String(params.combineBy || params.joinMode || 'combineByPosition').toLowerCase();
    if (mode === 'mergebyfields' || combineBy.includes('field')) {
      const f1 = params.propertyName1 || params.fieldsToMatch?.values?.[0]?.field1;
      const f2 = params.propertyName2 || params.fieldsToMatch?.values?.[0]?.field2 || f1;
      if (f1 && f2) {
        const merged = [];
        for (const a of port0) {
          for (const b of port1) {
            if (a.json?.[f1] !== undefined && a.json?.[f1] === b.json?.[f2]) {
              merged.push({ json: { ...deepClone(a.json), ...deepClone(b.json) } });
            }
          }
        }
        return { outputBranches: [merged], logs: [] };
      }
    }

    const maxLen = Math.max(port0.length, port1.length);
    const combined = [];
    for (let i = 0; i < maxLen; i++) {
      const leftJson = port0[i]?.json ? deepClone(port0[i].json) : {};
      const rightJson = port1[i]?.json ? deepClone(port1[i].json) : {};
      combined.push({ json: { ...leftJson, ...rightJson } });
    }
    return { outputBranches: [combined], logs: [] };
  }

  const appended = [];
  for (const pIdx of sortedPorts) {
    const list = portItemsMap.get(pIdx) || [];
    appended.push(...deepClone(list));
  }
  return { outputBranches: [appended], logs: [] };
}

function executeSplitInBatchesNode(node, items, splitStates, nodeContexts) {
  const params = node.parameters || {};
  const batchSize = Math.max(1, Number(params.batchSize ?? params.options?.batchSize ?? 1));
  const reset = Boolean(params.options?.reset);
  const isV3 = Number(node.typeVersion || 1) >= 3;
  const doneIdx = isV3 ? 0 : 1;
  const loopIdx = isV3 ? 1 : 0;

  const branches = [[], []];
  let state = splitStates.get(node.name);

  if (!state || !state.active || reset) {
    const sourceItems = deepClone(items);
    if (sourceItems.length === 0) {
      nodeContexts.set(node.name, { noItemsLeft: true, currentRunIndex: 0, maxRunIndex: 0 });
      splitStates.set(node.name, { active: false, sourceItems: [], cursor: 0, runIndex: 0, accumulated: [] });
      return { outputBranches: branches, logs: [], cursorAdvanced: true };
    }

    const firstBatch = sourceItems.slice(0, batchSize);
    const nextCursor = firstBatch.length;
    const maxRunIndex = Math.ceil(sourceItems.length / batchSize);

    state = {
      active: true,
      sourceItems,
      cursor: nextCursor,
      runIndex: 0,
      maxRunIndex,
      accumulated: [],
    };
    splitStates.set(node.name, state);
    nodeContexts.set(node.name, {
      noItemsLeft: false,
      currentRunIndex: 0,
      maxRunIndex,
    });
    branches[loopIdx] = firstBatch;
    return { outputBranches: branches, logs: [], cursorAdvanced: true };
  }

  state.accumulated.push(...deepClone(items));
  state.runIndex += 1;

  if (state.cursor < state.sourceItems.length) {
    const nextBatch = state.sourceItems.slice(state.cursor, state.cursor + batchSize);
    state.cursor += nextBatch.length;
    nodeContexts.set(node.name, {
      noItemsLeft: false,
      currentRunIndex: state.runIndex,
      maxRunIndex: state.maxRunIndex,
    });
    branches[loopIdx] = nextBatch;
    return { outputBranches: branches, logs: [], cursorAdvanced: true };
  }

  const finalDoneItems = state.accumulated;
  state.active = false;
  nodeContexts.set(node.name, {
    noItemsLeft: true,
    currentRunIndex: state.runIndex,
    maxRunIndex: state.maxRunIndex,
  });
  branches[doneIdx] = finalDoneItems;
  return { outputBranches: branches, logs: [], cursorAdvanced: true };
}

function getByDotPath(obj, dotPath) {
  if (obj === null || obj === undefined || !dotPath) return undefined;
  const parts = String(dotPath).split('.').filter(Boolean);
  let curr = obj;
  for (const part of parts) {
    if (curr === null || curr === undefined || typeof curr !== 'object') return undefined;
    curr = curr[part];
  }
  return curr;
}

function executeSplitOutNode(node, items) {
  const params = node.parameters || {};
  const fieldToSplit = String(params.fieldToSplitOut || '').trim();
  const includeMode = String(params.include || 'noOtherFields');
  const destField = String(params.destinationFieldName || '').trim();
  const selectedRaw = params.fieldsToInclude;
  const selectedFields = Array.isArray(selectedRaw)
    ? selectedRaw.map((f) => String(f).trim()).filter(Boolean)
    : typeof selectedRaw === 'string'
    ? selectedRaw.split(',').map((f) => f.trim()).filter(Boolean)
    : [];

  const outItems = [];
  for (const item of items) {
    const srcJson = item?.json && typeof item.json === 'object' ? item.json : {};
    const targetVal = fieldToSplit ? getByDotPath(srcJson, fieldToSplit) : srcJson;
    if (!Array.isArray(targetVal)) {
      if (targetVal !== undefined && params.options?.disableDotNotation !== true) {
        continue;
      }
      continue;
    }

    const baseOther = {};
    if (includeMode === 'allOtherFields') {
      const rootKey = fieldToSplit.split('.')[0];
      for (const [k, v] of Object.entries(srcJson)) {
        if (k === rootKey && !fieldToSplit.includes('.')) continue;
        baseOther[k] = deepClone(v);
      }
    } else if (includeMode === 'selectedOtherFields') {
      for (const f of selectedFields) {
        const val = getByDotPath(srcJson, f);
        if (val !== undefined) {
          setByDotPath(baseOther, f, deepClone(val));
        }
      }
    }

    for (const el of targetVal) {
      if (destField) {
        const nextJson = deepClone(baseOther);
        setByDotPath(nextJson, destField, deepClone(el));
        outItems.push({ json: nextJson });
      } else if (el && typeof el === 'object' && !Array.isArray(el)) {
        outItems.push({ json: { ...deepClone(baseOther), ...deepClone(el) } });
      } else {
        const fallbackKey = fieldToSplit.split('.').pop() || 'value';
        const nextJson = deepClone(baseOther);
        nextJson[fallbackKey] = deepClone(el);
        outItems.push({ json: nextJson });
      }
    }
  }
  return { outputBranches: [outItems], logs: [] };
}

function executeAggregateNode(node, items) {
  const params = node.parameters || {};
  const mode = String(params.aggregate || 'aggregateIndividualFields');

  if (mode === 'aggregateAllItemData') {
    const destField = String(params.destinationFieldName || 'data').trim() || 'data';
    const includeFields = Array.isArray(params.fieldsToInclude)
      ? params.fieldsToInclude
      : typeof params.fieldsToInclude === 'string' && params.fieldsToInclude.trim()
      ? params.fieldsToInclude.split(',').map((s) => s.trim()).filter(Boolean)
      : null;

    const aggregated = items.map((item) => {
      const src = item?.json || {};
      if (!includeFields || includeFields.length === 0) return deepClone(src);
      const picked = {};
      for (const f of includeFields) {
        const val = getByDotPath(src, f);
        if (val !== undefined) setByDotPath(picked, f, deepClone(val));
      }
      return picked;
    });
    const out = {};
    setByDotPath(out, destField, aggregated);
    return { outputBranches: [[{ json: out }]], logs: [] };
  }

  const fieldsList = Array.isArray(params.fieldsToAggregate?.fieldToAggregate)
    ? params.fieldsToAggregate.fieldToAggregate
    : [];
  const out = {};
  for (const entry of fieldsList) {
    const srcField = String(entry?.fieldToAggregate || '').trim();
    if (!srcField) continue;
    const renameTo = entry?.renameField && entry?.outputFieldName ? String(entry.renameField ? entry.outputFieldName : srcField).trim() : srcField;
    const values = [];
    for (const item of items) {
      const val = getByDotPath(item?.json, srcField);
      if (val !== undefined) {
        values.push(deepClone(val));
      }
    }
    setByDotPath(out, renameTo, values);
  }
  return { outputBranches: [[{ json: out }]], logs: [] };
}

function stableStringify(val) {
  if (val === null || val === undefined) return String(val);
  if (typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(stableStringify).join(',') + ']';
  const keys = Object.keys(val).sort();
  return '{' + keys.map((k) => `${JSON.stringify(k)}:${stableStringify(val[k])}`).join(',') + '}';
}

function executeRemoveDuplicatesNode(node, items) {
  const params = node.parameters || {};
  const compareMode = String(params.compare || 'allFields');
  let selectedFields = [];
  if (compareMode === 'selectedFields') {
    const raw = params.fieldsToCompare;
    if (Array.isArray(raw)) {
      selectedFields = raw.map((f) => (typeof f === 'object' ? f.fieldName : f)).filter(Boolean);
    } else if (Array.isArray(raw?.fieldsToCompare)) {
      selectedFields = raw.fieldsToCompare
        .map((f) => (typeof f === 'object' ? f.fieldName : f))
        .filter(Boolean);
    } else if (typeof raw === 'string' && raw.trim()) {
      selectedFields = raw.split(',').map((s) => s.trim()).filter(Boolean);
    }
  }

  const seen = new Set();
  const kept = [];
  for (const item of items) {
    const srcJson = item?.json || {};
    let sig;
    if (compareMode === 'selectedFields' && selectedFields.length > 0) {
      sig = stableStringify(selectedFields.map((f) => getByDotPath(srcJson, f)));
    } else {
      sig = stableStringify(srcJson);
    }
    if (!seen.has(sig)) {
      seen.add(sig);
      kept.push(deepClone(item));
    }
  }
  return { outputBranches: [kept], logs: [] };
}

function executeSortNode(node, items) {
  const params = node.parameters || {};
  const sortFields = Array.isArray(params.sortFieldsUi?.sortField)
    ? params.sortFieldsUi.sortField
    : [];
  const sorted = deepClone(items);
  if (sortFields.length === 0) {
    return { outputBranches: [sorted], logs: [] };
  }

  sorted.sort((a, b) => {
    for (const rule of sortFields) {
      const fieldName = String(rule?.fieldName || '').trim();
      if (!fieldName) continue;
      const dir = String(rule?.order || 'ascending').toLowerCase() === 'descending' ? -1 : 1;
      const va = getByDotPath(a?.json, fieldName);
      const vb = getByDotPath(b?.json, fieldName);
      if (va === vb) continue;
      if (va === undefined || va === null) return 1;
      if (vb === undefined || vb === null) return -1;
      const na = typeof va === 'number' ? va : Number.isFinite(Number(va)) && va !== '' ? Number(va) : NaN;
      const nb = typeof vb === 'number' ? vb : Number.isFinite(Number(vb)) && vb !== '' ? Number(vb) : NaN;
      if (!Number.isNaN(na) && !Number.isNaN(nb)) {
        if (na < nb) return -1 * dir;
        if (na > nb) return 1 * dir;
      } else {
        const cmp = String(va).localeCompare(String(vb));
        if (cmp !== 0) return cmp * dir;
      }
    }
    return 0;
  });

  return { outputBranches: [sorted], logs: [] };
}

function computeSummarizeMetric(groupItems, field, aggregation, options = {}) {
  const vals = groupItems
    .map((item) => getByDotPath(item?.json, field))
    .filter((v) => v !== undefined && v !== null);
  const agg = String(aggregation || 'count').toLowerCase();

  if (agg === 'count') {
    return vals.length;
  }
  if (agg === 'concatenate' || agg === 'concat') {
    const sep = options.separateBy ?? ', ';
    return vals.map((v) => String(v)).join(sep);
  }
  const nums = vals.map((v) => Number(v)).filter((n) => Number.isFinite(n));
  if (nums.length === 0) return 0;
  if (agg === 'sum') {
    return nums.reduce((acc, n) => acc + n, 0);
  }
  if (agg === 'average' || agg === 'avg') {
    return nums.reduce((acc, n) => acc + n, 0) / nums.length;
  }
  if (agg === 'min') {
    return Math.min(...nums);
  }
  if (agg === 'max') {
    return Math.max(...nums);
  }
  return vals.length;
}

function executeSummarizeNode(node, items) {
  const params = node.parameters || {};
  const specs = Array.isArray(params.fieldsToSummarize?.values)
    ? params.fieldsToSummarize.values
    : [];
  const splitRaw = params.fieldsToSplitBy;
  const splitFields = Array.isArray(splitRaw)
    ? splitRaw.map((s) => String(s).trim()).filter(Boolean)
    : typeof splitRaw === 'string' && splitRaw.trim()
    ? splitRaw.split(',').map((s) => s.trim()).filter(Boolean)
    : [];

  const groups = new Map();
  if (splitFields.length === 0) {
    groups.set('__all__', { keyObj: {}, items });
  } else {
    for (const item of items) {
      const keyObj = {};
      for (const f of splitFields) {
        keyObj[f] = getByDotPath(item?.json, f);
      }
      const sig = stableStringify(keyObj);
      if (!groups.has(sig)) {
        groups.set(sig, { keyObj, items: [] });
      }
      groups.get(sig).items.push(item);
    }
  }

  const outItems = [];
  for (const group of groups.values()) {
    const row = deepClone(group.keyObj);
    for (const spec of specs) {
      const field = String(spec?.field || '').trim();
      const aggregation = String(spec?.aggregation || 'count').toLowerCase();
      if (!field) continue;
      const metricKey = `${aggregation}_${field}`;
      row[metricKey] = computeSummarizeMetric(group.items, field, aggregation, spec);
    }
    outItems.push({ json: row });
  }

  return { outputBranches: [outItems], logs: [] };
}

function subsetMatches(actual, expected) {
  if (expected === actual) return true;
  if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
    if (!actual || typeof actual !== 'object') return false;
    return Object.entries(expected).every(([k, v]) => subsetMatches(actual[k], v));
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length < expected.length) return false;
    return expected.every((v, i) => subsetMatches(actual[i], v));
  }
  if (typeof expected === 'string' && typeof actual === 'string') {
    return actual === expected || actual.includes(expected);
  }
  return false;
}

function evaluateReplayAssertions(state, assertions, isEn = false) {
  if (!assertions || typeof assertions !== 'object') {
    return [];
  }
  const results = [];

  if (assertions.expectSuccess !== undefined) {
    const ok = state.executionSuccess === Boolean(assertions.expectSuccess);
    results.push({
      name: `expectSuccess === ${assertions.expectSuccess}`,
      passed: ok,
      message: ok
        ? isEn
          ? `Replay execution status matched (${state.executionSuccess})`
          : `回放执行状态符合预期 (${state.executionSuccess})`
        : isEn
        ? `Expected expectSuccess=${assertions.expectSuccess}, got ${state.executionSuccess}${state.error ? ` (${state.error.message})` : ''}`
        : `期望执行结果 expectSuccess=${assertions.expectSuccess}，实际为 ${state.executionSuccess}${state.error ? ` (${state.error.message})` : ''}`,
    });
  }

  if (assertions.expectErrorContains) {
    const errMsg = state.error?.message || '';
    const ok = errMsg.includes(assertions.expectErrorContains);
    results.push({
      name: `expectErrorContains("${assertions.expectErrorContains}")`,
      passed: ok,
      message: ok
        ? isEn
          ? `Captured expected exception "${assertions.expectErrorContains}"`
          : `成功捕获预期异常信息 "${assertions.expectErrorContains}"`
        : isEn
        ? `Exception mismatch, actual: "${errMsg || 'none'}"`
        : `异常信息不匹配，实际异常: "${errMsg || '无异常'}"`,
    });
  }

  if (Array.isArray(assertions.expectExecutedNodes)) {
    const execSet = new Set(state.executedNodes.map((n) => n.nodeName));
    for (const target of assertions.expectExecutedNodes) {
      const ok = execSet.has(target);
      results.push({
        name: `expectExecutedNodes: [${target}]`,
        passed: ok,
        message: ok
          ? isEn
            ? `Node "${target}" executed`
            : `节点 "${target}" 已执行`
          : isEn
          ? `Expected node "${target}" to execute, but it did not run`
          : `期望节点 "${target}" 被执行，但实际未执行`,
      });
    }
  }

  if (Array.isArray(assertions.expectSkippedNodes)) {
    const execSet = new Set(state.executedNodes.map((n) => n.nodeName));
    for (const target of assertions.expectSkippedNodes) {
      const ok = !execSet.has(target);
      results.push({
        name: `expectSkippedNodes: [${target}]`,
        passed: ok,
        message: ok
          ? isEn
            ? `Upstream node "${target}" skipped cleanly (0 Token cost)`
            : `上游节点 "${target}" 已成功跳过 (0 Token 消耗)`
          : isEn
          ? `Expected node "${target}" to be skipped, but it executed`
          : `期望节点 "${target}" 被跳过，但实际被执行了`,
      });
    }
  }

  if (Array.isArray(assertions.expectInterceptedNodes)) {
    const intSet = new Set(state.interceptedSideEffects.map((s) => s.nodeName));
    for (const target of assertions.expectInterceptedNodes) {
      const ok = intSet.has(target);
      results.push({
        name: `expectInterceptedNodes: [${target}]`,
        passed: ok,
        message: ok
          ? isEn
            ? `Outbound side-effect node "${target}" blocked by safety firewall`
            : `外部副作用节点 "${target}" 已被安全防火墙硬拦截`
          : isEn
          ? `Expected outbound node "${target}" to be intercepted, but not found`
          : `期望外部节点 "${target}" 被拦截，但未出现在拦截记录中`,
      });
    }
  }

  if (assertions.expectNodeOutput && typeof assertions.expectNodeOutput === 'object') {
    for (const [nodeName, expectedSubset] of Object.entries(assertions.expectNodeOutput)) {
      const items = state.nodeOutputsMap.get(nodeName);
      const firstJson = items?.[0]?.json;
      const ok = firstJson !== undefined && subsetMatches(firstJson, expectedSubset);
      results.push({
        name: `expectNodeOutput: [${nodeName}]`,
        passed: ok,
        message: ok
          ? isEn
            ? `Node "${nodeName}" output fields verified`
            : `节点 "${nodeName}" 输出字段校验通过`
          : isEn
          ? `Node "${nodeName}" output failed assertion, actual: ${truncateText(JSON.stringify(firstJson), 100)}`
          : `节点 "${nodeName}" 输出不满足断言，实际输出: ${truncateText(JSON.stringify(firstJson), 100)}`,
      });
    }
  }

  if (assertions.expectInterceptedPayload && typeof assertions.expectInterceptedPayload === 'object') {
    for (const [nodeName, expectedVal] of Object.entries(assertions.expectInterceptedPayload)) {
      const record = state.interceptedSideEffects.find((s) => s.nodeName === nodeName);
      const payload = record?.renderedPayloads?.[0];
      const payloadStr = JSON.stringify(payload || {});
      const ok =
        record !== undefined &&
        (typeof expectedVal === 'string'
          ? payloadStr.includes(expectedVal)
          : subsetMatches(payload, expectedVal));
      results.push({
        name: `expectInterceptedPayload: [${nodeName}]`,
        passed: ok,
        message: ok
          ? isEn
            ? `Node "${nodeName}" intercepted payload verified`
            : `节点 "${nodeName}" 拦截报文内容校验通过`
          : isEn
          ? `Node "${nodeName}" intercepted payload mismatch, actual: ${truncateText(payloadStr, 100)}`
          : `节点 "${nodeName}" 拦截报文不匹配，实际报文: ${truncateText(payloadStr, 100)}`,
      });
    }
  }

  return results;
}

function initStaticDataStore(workflow, mockPack) {
  const raw = deepClone(mockPack?.staticData ?? workflow?.staticData ?? {});
  if (!raw || typeof raw !== 'object') {
    return { global: {} };
  }
  if (raw.global && typeof raw.global === 'object') {
    return raw;
  }
  return { global: { ...raw } };
}

function prepareReplaySession(workflow, mockPack = {}, options = {}) {
  const isEn = resolveLang(options.lang) === 'en';
  const graph = buildWorkflowGraph(workflow);
  const executableNodes = graph.nodes.filter((n) => n && !isStickyNote(n));
  const existingNames = executableNodes.map((n) => n.name);

  let fromNode = options.fromNode || mockPack.fromNode;
  if (!fromNode) {
    const root = executableNodes.find((n) => (graph.mainIncoming.get(n.name) || []).length === 0);
    fromNode = root ? root.name : executableNodes[0]?.name;
  }

  if (!fromNode || !graph.nodesByName.has(fromNode)) {
    const match = fromNode ? findBestNodeMatch(fromNode, existingNames) : null;
    const hint = match
      ? isEn
        ? ` (did you mean "${match.name}"?)`
        : `（您是否想指定 "${match.name}"？）`
      : '';
    return {
      earlyFailure: {
        passed: false,
        executionSuccess: false,
        fromNode: fromNode || (isEn ? '(unspecified)' : '(未指定)'),
        skippedUpstreamCount: 0,
        executedNodes: [],
        interceptedSideEffects: [],
        assertionResults: [],
        error: {
          nodeName: fromNode || (isEn ? '(unknown)' : '(未知)'),
          message: isEn
            ? `Replay entry node "${fromNode}" does not exist in workflow${hint}`
            : `起始回放节点 "${fromNode}" 在工作流中不存在${hint}`,
        },
      },
    };
  }

  const env = { ...(mockPack.env || {}) };
  const nowIso = mockPack.now || '2026-12-17T03:00:05.000Z';
  const nodeOutputs = new Map();
  const nodeContexts = new Map();
  const staticDataStore = initStaticDataStore(workflow, mockPack);

  if (workflow?.pinData && typeof workflow.pinData === 'object') {
    for (const [k, v] of Object.entries(workflow.pinData)) {
      nodeOutputs.set(k, normalizeItems(v));
    }
  }
  if (mockPack?.nodeOutputs && typeof mockPack.nodeOutputs === 'object') {
    for (const [k, v] of Object.entries(mockPack.nodeOutputs)) {
      nodeOutputs.set(k, normalizeItems(v));
    }
  }

  let initialItems;
  if (mockPack.inputItems !== undefined) {
    initialItems = normalizeItems(mockPack.inputItems);
  } else {
    const incomingEdges = graph.mainIncoming.get(fromNode) || [];
    const collected = [];
    for (const edge of incomingEdges) {
      if (nodeOutputs.has(edge.from)) {
        collected.push(...normalizeItems(nodeOutputs.get(edge.from)));
      }
    }
    initialItems = collected.length > 0 ? collected : [{ json: {} }];
  }

  return {
    isEn,
    graph,
    fromNode,
    initialItems,
    ancestorsOfStart: graph.getAncestors(fromNode),
    runtimeState: {
      env,
      nowIso,
      nodeOutputs,
      nodeContexts,
      staticDataStore,
    },
  };
}

function buildInterceptedUpstreamHint({ items, nodeName, graph, interceptedSideEffects, mockPack, isEn }) {
  if (!Array.isArray(items) || items.length === 0) return undefined;
  const interceptedItem = items.find(
    (it) => it && it.json && typeof it.json === 'object' && it.json._interceptedByDoctor === true
  );
  if (!interceptedItem) return undefined;

  let upstreamName =
    typeof interceptedItem.json._node === 'string' && interceptedItem.json._node.trim()
      ? interceptedItem.json._node.trim()
      : null;

  if (!upstreamName) {
    const incoming = graph?.mainIncoming?.get(nodeName) || [];
    const interceptedNames = new Set((interceptedSideEffects || []).map((s) => s.nodeName));
    const matchedEdge = incoming.find(
      (e) => interceptedNames.has(e.from) && !(mockPack?.mockResponses && mockPack.mockResponses[e.from] !== undefined)
    );
    if (matchedEdge) {
      upstreamName = matchedEdge.from;
    } else if (Array.isArray(interceptedSideEffects) && interceptedSideEffects.length > 0) {
      upstreamName = interceptedSideEffects[interceptedSideEffects.length - 1].nodeName;
    } else {
      upstreamName = isEn ? 'unknown' : '未知节点';
    }
  }

  return isEn
    ? `Hint: upstream node [${upstreamName}] was intercepted by the firewall and no mockResponses entry was provided, so downstream nodes received an echo of the request instead of a real response. Add a "mockResponses" entry for "${upstreamName}" in your mock.json.`
    : `提示：上游节点 [${upstreamName}] 被防火墙拦截且未提供 mockResponses，下游收到的是请求回显而非真实响应。请在 mock.json 的 "mockResponses" 里为 "${upstreamName}" 提供模拟响应。`;
}

function finalizeReplayResult({
  workflow,
  fromNode,
  ancestorsOfStart,
  executedNodes,
  interceptedSideEffects,
  executionError,
  runtimeState,
  mockPack,
  isEn = false,
}) {
  const executionSuccess = executionError === null;
  const assertionResults = evaluateReplayAssertions(
    {
      executionSuccess,
      error: executionError,
      executedNodes,
      interceptedSideEffects,
      nodeOutputsMap: runtimeState.nodeOutputs,
    },
    mockPack.assertions,
    isEn
  );

  const assertionsPassed = assertionResults.every((a) => a.passed);
  const expectsFailure = mockPack.assertions?.expectSuccess === false;
  const passed = expectsFailure ? assertionsPassed : executionSuccess && assertionsPassed;

  const serializedOutputs = {};
  for (const [k, v] of runtimeState.nodeOutputs.entries()) {
    serializedOutputs[k] = deepClone(v.map((i) => i.json));
  }

  return {
    passed,
    executionSuccess,
    workflowName: workflow?.name || 'Untitled Workflow',
    fromNode,
    skippedUpstreamCount: ancestorsOfStart.size,
    skippedUpstreamNodes: Array.from(ancestorsOfStart),
    executedNodes,
    interceptedSideEffects,
    assertionResults,
    error: executionError,
    outputs: serializedOutputs,
    staticData: deepClone(runtimeState.staticDataStore),
  };
}

/**
 * Core Synchronous Offline Replay & Side-Effect Firewall Engine.
 */
function replayWorkflow(workflow, mockPack = {}, options = {}) {
  const session = prepareReplaySession(workflow, mockPack, options);
  if (session.earlyFailure) return session.earlyFailure;

  const { isEn, graph, fromNode, initialItems, ancestorsOfStart, runtimeState } = session;
  const queue = [{ nodeName: fromNode, items: initialItems, inputIndex: 0, isDeferredFlush: false }];
  const visitCounts = new Map();
  const mergeBuffers = new Map();
  const splitStates = new Map();

  let maxSteps = options.maxSteps || 300;
  const maxVisitsPerNode = options.maxVisitsPerNode || 20;

  const executedNodes = [];
  const interceptedSideEffects = [];
  let executionError = null;
  let stepCounter = 0;

  while (queue.length > 0) {
    const task = queue.shift();
    const { nodeName, items, inputIndex = 0, isDeferredFlush = false } = task;
    const node = graph.nodesByName.get(nodeName);
    if (!node || isStickyNote(node)) continue;

    const typeLower = String(node.type || '').toLowerCase();
    const isMerge = typeLower.endsWith('.merge');

    let mergePortMap = null;
    if (isMerge && !node.disabled) {
      if (!isDeferredFlush) {
        if (!items || items.length === 0) continue;
        if (!mergeBuffers.has(nodeName)) mergeBuffers.set(nodeName, new Map());
        const portMap = mergeBuffers.get(nodeName);
        const existingPortItems = portMap.get(inputIndex) || [];
        portMap.set(inputIndex, [...existingPortItems, ...items]);
      }

      const buffered = mergeBuffers.get(nodeName);
      if (!buffered || buffered.size === 0) continue;

      const mergeAncestors = graph.getAncestors(nodeName);
      const hasPendingUpstream = queue.some(
        (q) =>
          (q.nodeName === nodeName && !q.isDeferredFlush) ||
          (!q.isDeferredFlush && mergeAncestors.has(q.nodeName))
      );

      if (hasPendingUpstream) {
        if (!queue.some((q) => q.nodeName === nodeName)) {
          queue.push({ nodeName, items: [], inputIndex: 0, isDeferredFlush: true });
        }
        continue;
      }

      mergePortMap = buffered;
      mergeBuffers.delete(nodeName);
    } else if (!items || items.length === 0) {
      continue;
    }

    stepCounter++;
    const visits = (visitCounts.get(nodeName) || 0) + 1;
    visitCounts.set(nodeName, visits);

    if (stepCounter > maxSteps || visits > maxVisitsPerNode) {
      executionError = {
        nodeName,
        nodeType: node.type,
        message: isEn
          ? `Infinite-loop circuit breaker triggered: node "${nodeName}" executed more than ${maxVisitsPerNode} times, aborting replay!`
          : `死循环熔断保护触发：节点 "${nodeName}" 已被重复执行超过 ${maxVisitsPerNode} 次，已强制终止回放！`,
        inputSnapshot: (items || []).slice(0, 2).map((i) => i.json),
      };
      break;
    }

    if (node.disabled) {
      runtimeState.nodeOutputs.set(nodeName, items);
      const nextEdges = (graph.mainOutgoing.get(nodeName) || []).filter((e) => e.outputIndex === 0);
      for (const edge of nextEdges) {
        queue.push({ nodeName: edge.to, items, inputIndex: edge.inputIndex ?? 0 });
      }
      continue;
    }

    try {
      const forceExecuteLocally = Array.isArray(mockPack.allowLocalNodes) && mockPack.allowLocalNodes.includes(nodeName);
      if (isOutboundSideEffectNode(node) && !forceExecuteLocally) {
        const renderedPayloads = items.map((item, idx) => {
          const payload = evaluateParametersDeep(node.parameters || {}, {
            currentItem: item,
            inputItems: items,
            itemIndex: idx,
            nodeOutputs: runtimeState.nodeOutputs,
            nodeContexts: runtimeState.nodeContexts,
            staticDataStore: runtimeState.staticDataStore,
            currentNodeName: node.name,
            env: runtimeState.env,
            nowIso: runtimeState.nowIso,
          });
          if (typeLower.includes('respondtowebhook')) {
            return {
              ...payload,
              responseCode: payload.responseCode !== undefined ? Number(payload.responseCode) : 200,
              respondWith: payload.respondWith ?? 'firstIncomingItem',
            };
          }
          return payload;
        });

        interceptedSideEffects.push({
          nodeName: node.name,
          nodeType: node.type,
          itemCount: items.length,
          renderedPayloads,
        });

        let mockOutItems;
        if (mockPack.mockResponses && mockPack.mockResponses[node.name] !== undefined) {
          mockOutItems = normalizeItems(mockPack.mockResponses[node.name]);
        } else {
          mockOutItems = items.map((item, idx) => ({
            json: {
              ...deepClone(item.json),
              _interceptedByXray: true,
              _interceptedByDoctor: true,
              _node: node.name,
              _renderedPayload: renderedPayloads[idx],
            },
          }));
        }

        runtimeState.nodeOutputs.set(node.name, mockOutItems);
        executedNodes.push({
          nodeName: node.name,
          nodeType: node.type,
          mode: 'intercepted',
          inputCount: items.length,
          outputCount: mockOutItems.length,
          outputPreview: mockOutItems.slice(0, 2).map((i) => i.json),
        });

        const nextEdges = (graph.mainOutgoing.get(node.name) || []).filter((e) => e.outputIndex === 0);
        for (const edge of nextEdges) {
          queue.push({ nodeName: edge.to, items: mockOutItems, inputIndex: edge.inputIndex ?? 0 });
        }
        continue;
      }

      let execResult;
      let effectiveInputCount = items.length;

      if (isMerge && mergePortMap) {
        effectiveInputCount = Array.from(mergePortMap.values()).reduce((sum, arr) => sum + arr.length, 0);
        execResult = executeMergeNode(node, mergePortMap);
      } else if (typeLower.includes('splitinbatches')) {
        execResult = executeSplitInBatchesNode(node, items, splitStates, runtimeState.nodeContexts);
        if (execResult.cursorAdvanced) {
          visitCounts.clear();
          maxSteps += 20;
        }
      } else if (typeLower.endsWith('.code') || typeLower.endsWith('.function') || typeLower.endsWith('.functionitem')) {
        execResult = executeCodeNodeSync(node, items, runtimeState, isEn);
      } else if (typeLower.endsWith('.if')) {
        execResult = executeIfNode(node, items, runtimeState);
      } else if (typeLower.endsWith('.switch')) {
        execResult = executeSwitchNode(node, items, runtimeState);
      } else if (typeLower.endsWith('.set')) {
        execResult = executeSetNode(node, items, runtimeState);
      } else if (typeLower.endsWith('.filter')) {
        const ifRes = executeIfNode(node, items, runtimeState);
        execResult = { outputBranches: [ifRes.outputBranches[0]], logs: [] };
      } else if (typeLower.endsWith('.limit')) {
        const maxItems = Math.max(1, Number(node.parameters?.maxItems || 1));
        execResult = { outputBranches: [deepClone(items.slice(0, maxItems))], logs: [] };
      } else if (typeLower.endsWith('.splitout')) {
        execResult = executeSplitOutNode(node, items);
      } else if (typeLower.endsWith('.aggregate')) {
        execResult = executeAggregateNode(node, items);
      } else if (typeLower.endsWith('.removeduplicates')) {
        execResult = executeRemoveDuplicatesNode(node, items);
      } else if (typeLower.endsWith('.sort')) {
        execResult = executeSortNode(node, items);
      } else if (typeLower.endsWith('.summarize')) {
        execResult = executeSummarizeNode(node, items);
      } else {
        items.forEach((item, idx) => {
          evaluateParametersDeep(node.parameters || {}, {
            currentItem: item,
            inputItems: items,
            itemIndex: idx,
            nodeOutputs: runtimeState.nodeOutputs,
            nodeContexts: runtimeState.nodeContexts,
            staticDataStore: runtimeState.staticDataStore,
            currentNodeName: node.name,
            env: runtimeState.env,
            nowIso: runtimeState.nowIso,
          });
        });
        execResult = { outputBranches: [deepClone(items)], logs: [] };
      }

      const flattenedOutputs = execResult.outputBranches.flat();
      runtimeState.nodeOutputs.set(node.name, flattenedOutputs);

      const branchSummary =
        execResult.outputBranches.length > 1
          ? execResult.outputBranches
              .map((b, bIdx) => (isEn ? `branch #${bIdx} (${b.length})` : `分支#${bIdx}(${b.length}条)`))
              .join(', ')
          : undefined;

      executedNodes.push({
        nodeName: node.name,
        nodeType: node.type,
        mode: 'executed',
        inputCount: effectiveInputCount,
        outputCount: flattenedOutputs.length,
        branchSummary,
        logs: execResult.logs,
        outputPreview: flattenedOutputs.slice(0, 2).map((i) => i.json),
      });

      const outgoing = graph.mainOutgoing.get(node.name) || [];
      execResult.outputBranches.forEach((branchItems, branchIdx) => {
        if (!branchItems || branchItems.length === 0) return;
        const branchEdges = outgoing.filter((e) => e.outputIndex === branchIdx);
        for (const edge of branchEdges) {
          queue.push({ nodeName: edge.to, items: branchItems, inputIndex: edge.inputIndex ?? 0 });
        }
      });
    } catch (err) {
      if (node.continueOnFail === true || node.onError === 'continueRegularOutput') {
        const fallbackItems = [{ json: { error: err.message } }];
        runtimeState.nodeOutputs.set(node.name, fallbackItems);
        executedNodes.push({
          nodeName: node.name,
          nodeType: node.type,
          mode: 'recovered_error',
          inputCount: items.length,
          outputCount: 1,
          warning: err.message,
          outputPreview: fallbackItems.map((i) => i.json),
        });
        const nextEdges = (graph.mainOutgoing.get(node.name) || []).filter((e) => e.outputIndex === 0);
        for (const edge of nextEdges) {
          queue.push({ nodeName: edge.to, items: fallbackItems, inputIndex: edge.inputIndex ?? 0 });
        }
        continue;
      }

      const effectiveCrashItems =
        isMerge && mergePortMap ? Array.from(mergePortMap.values()).flat() : items || [];
      const hint = buildInterceptedUpstreamHint({
        items: effectiveCrashItems,
        nodeName: node.name,
        graph,
        interceptedSideEffects,
        mockPack,
        isEn,
      });
      const stackLines = String(err.stack || '')
        .split('\n')
        .slice(0, 4)
        .map((l) => l.trim());
      executionError = {
        nodeName: node.name,
        nodeType: node.type,
        message: err.message,
        ...(hint ? { hint } : {}),
        stack: stackLines.join('\n'),
        inputSnapshot: effectiveCrashItems.slice(0, 2).map((i) => i.json),
      };
      break;
    }
  }

  return finalizeReplayResult({
    workflow,
    fromNode,
    ancestorsOfStart,
    executedNodes,
    interceptedSideEffects,
    executionError,
    runtimeState,
    mockPack,
    isEn,
  });
}

/**
 * Native Asynchronous Offline Replay Engine (`await replayWorkflowAsync(...)`).
 */
async function replayWorkflowAsync(workflow, mockPack = {}, options = {}) {
  const session = prepareReplaySession(workflow, mockPack, options);
  if (session.earlyFailure) return session.earlyFailure;

  const { isEn, graph, fromNode, initialItems, ancestorsOfStart, runtimeState } = session;
  const queue = [{ nodeName: fromNode, items: initialItems, inputIndex: 0, isDeferredFlush: false }];
  const visitCounts = new Map();
  const mergeBuffers = new Map();
  const splitStates = new Map();

  let maxSteps = options.maxSteps || 300;
  const maxVisitsPerNode = options.maxVisitsPerNode || 20;

  const executedNodes = [];
  const interceptedSideEffects = [];
  let executionError = null;
  let stepCounter = 0;

  while (queue.length > 0) {
    const task = queue.shift();
    const { nodeName, items, inputIndex = 0, isDeferredFlush = false } = task;
    const node = graph.nodesByName.get(nodeName);
    if (!node || isStickyNote(node)) continue;

    const typeLower = String(node.type || '').toLowerCase();
    const isMerge = typeLower.endsWith('.merge');

    let mergePortMap = null;
    if (isMerge && !node.disabled) {
      if (!isDeferredFlush) {
        if (!items || items.length === 0) continue;
        if (!mergeBuffers.has(nodeName)) mergeBuffers.set(nodeName, new Map());
        const portMap = mergeBuffers.get(nodeName);
        const existingPortItems = portMap.get(inputIndex) || [];
        portMap.set(inputIndex, [...existingPortItems, ...items]);
      }

      const buffered = mergeBuffers.get(nodeName);
      if (!buffered || buffered.size === 0) continue;

      const mergeAncestors = graph.getAncestors(nodeName);
      const hasPendingUpstream = queue.some(
        (q) =>
          (q.nodeName === nodeName && !q.isDeferredFlush) ||
          (!q.isDeferredFlush && mergeAncestors.has(q.nodeName))
      );

      if (hasPendingUpstream) {
        if (!queue.some((q) => q.nodeName === nodeName)) {
          queue.push({ nodeName, items: [], inputIndex: 0, isDeferredFlush: true });
        }
        continue;
      }

      mergePortMap = buffered;
      mergeBuffers.delete(nodeName);
    } else if (!items || items.length === 0) {
      continue;
    }

    stepCounter++;
    const visits = (visitCounts.get(nodeName) || 0) + 1;
    visitCounts.set(nodeName, visits);

    if (stepCounter > maxSteps || visits > maxVisitsPerNode) {
      executionError = {
        nodeName,
        nodeType: node.type,
        message: isEn
          ? `Infinite-loop circuit breaker triggered: node "${nodeName}" executed more than ${maxVisitsPerNode} times, aborting replay!`
          : `死循环熔断保护触发：节点 "${nodeName}" 已被重复执行超过 ${maxVisitsPerNode} 次，已强制终止回放！`,
        inputSnapshot: (items || []).slice(0, 2).map((i) => i.json),
      };
      break;
    }

    if (node.disabled) {
      runtimeState.nodeOutputs.set(nodeName, items);
      const nextEdges = (graph.mainOutgoing.get(nodeName) || []).filter((e) => e.outputIndex === 0);
      for (const edge of nextEdges) {
        queue.push({ nodeName: edge.to, items, inputIndex: edge.inputIndex ?? 0 });
      }
      continue;
    }

    try {
      const forceExecuteLocally = Array.isArray(mockPack.allowLocalNodes) && mockPack.allowLocalNodes.includes(nodeName);
      if (isOutboundSideEffectNode(node) && !forceExecuteLocally) {
        const renderedPayloads = items.map((item, idx) => {
          const payload = evaluateParametersDeep(node.parameters || {}, {
            currentItem: item,
            inputItems: items,
            itemIndex: idx,
            nodeOutputs: runtimeState.nodeOutputs,
            nodeContexts: runtimeState.nodeContexts,
            staticDataStore: runtimeState.staticDataStore,
            currentNodeName: node.name,
            env: runtimeState.env,
            nowIso: runtimeState.nowIso,
          });
          if (typeLower.includes('respondtowebhook')) {
            return {
              ...payload,
              responseCode: payload.responseCode !== undefined ? Number(payload.responseCode) : 200,
              respondWith: payload.respondWith ?? 'firstIncomingItem',
            };
          }
          return payload;
        });

        interceptedSideEffects.push({
          nodeName: node.name,
          nodeType: node.type,
          itemCount: items.length,
          renderedPayloads,
        });

        let mockOutItems;
        if (mockPack.mockResponses && mockPack.mockResponses[node.name] !== undefined) {
          mockOutItems = normalizeItems(mockPack.mockResponses[node.name]);
        } else {
          mockOutItems = items.map((item, idx) => ({
            json: {
              ...deepClone(item.json),
              _interceptedByXray: true,
              _interceptedByDoctor: true,
              _node: node.name,
              _renderedPayload: renderedPayloads[idx],
            },
          }));
        }

        runtimeState.nodeOutputs.set(node.name, mockOutItems);
        executedNodes.push({
          nodeName: node.name,
          nodeType: node.type,
          mode: 'intercepted',
          inputCount: items.length,
          outputCount: mockOutItems.length,
          outputPreview: mockOutItems.slice(0, 2).map((i) => i.json),
        });

        const nextEdges = (graph.mainOutgoing.get(node.name) || []).filter((e) => e.outputIndex === 0);
        for (const edge of nextEdges) {
          queue.push({ nodeName: edge.to, items: mockOutItems, inputIndex: edge.inputIndex ?? 0 });
        }
        continue;
      }

      let execResult;
      let effectiveInputCount = items.length;

      if (isMerge && mergePortMap) {
        effectiveInputCount = Array.from(mergePortMap.values()).reduce((sum, arr) => sum + arr.length, 0);
        execResult = executeMergeNode(node, mergePortMap);
      } else if (typeLower.includes('splitinbatches')) {
        execResult = executeSplitInBatchesNode(node, items, splitStates, runtimeState.nodeContexts);
        if (execResult.cursorAdvanced) {
          visitCounts.clear();
          maxSteps += 20;
        }
      } else if (typeLower.endsWith('.code') || typeLower.endsWith('.function') || typeLower.endsWith('.functionitem')) {
        execResult = await executeCodeNodeAsync(node, items, runtimeState);
      } else if (typeLower.endsWith('.if')) {
        execResult = executeIfNode(node, items, runtimeState);
      } else if (typeLower.endsWith('.switch')) {
        execResult = executeSwitchNode(node, items, runtimeState);
      } else if (typeLower.endsWith('.set')) {
        execResult = executeSetNode(node, items, runtimeState);
      } else if (typeLower.endsWith('.filter')) {
        const ifRes = executeIfNode(node, items, runtimeState);
        execResult = { outputBranches: [ifRes.outputBranches[0]], logs: [] };
      } else if (typeLower.endsWith('.limit')) {
        const maxItems = Math.max(1, Number(node.parameters?.maxItems || 1));
        execResult = { outputBranches: [deepClone(items.slice(0, maxItems))], logs: [] };
      } else if (typeLower.endsWith('.splitout')) {
        execResult = executeSplitOutNode(node, items);
      } else if (typeLower.endsWith('.aggregate')) {
        execResult = executeAggregateNode(node, items);
      } else if (typeLower.endsWith('.removeduplicates')) {
        execResult = executeRemoveDuplicatesNode(node, items);
      } else if (typeLower.endsWith('.sort')) {
        execResult = executeSortNode(node, items);
      } else if (typeLower.endsWith('.summarize')) {
        execResult = executeSummarizeNode(node, items);
      } else {
        items.forEach((item, idx) => {
          evaluateParametersDeep(node.parameters || {}, {
            currentItem: item,
            inputItems: items,
            itemIndex: idx,
            nodeOutputs: runtimeState.nodeOutputs,
            nodeContexts: runtimeState.nodeContexts,
            staticDataStore: runtimeState.staticDataStore,
            currentNodeName: node.name,
            env: runtimeState.env,
            nowIso: runtimeState.nowIso,
          });
        });
        execResult = { outputBranches: [deepClone(items)], logs: [] };
      }

      const flattenedOutputs = execResult.outputBranches.flat();
      runtimeState.nodeOutputs.set(node.name, flattenedOutputs);

      const branchSummary =
        execResult.outputBranches.length > 1
          ? execResult.outputBranches
              .map((b, bIdx) => (isEn ? `branch #${bIdx} (${b.length})` : `分支#${bIdx}(${b.length}条)`))
              .join(', ')
          : undefined;

      executedNodes.push({
        nodeName: node.name,
        nodeType: node.type,
        mode: 'executed',
        inputCount: effectiveInputCount,
        outputCount: flattenedOutputs.length,
        branchSummary,
        logs: execResult.logs,
        outputPreview: flattenedOutputs.slice(0, 2).map((i) => i.json),
      });

      const outgoing = graph.mainOutgoing.get(node.name) || [];
      execResult.outputBranches.forEach((branchItems, branchIdx) => {
        if (!branchItems || branchItems.length === 0) return;
        const branchEdges = outgoing.filter((e) => e.outputIndex === branchIdx);
        for (const edge of branchEdges) {
          queue.push({ nodeName: edge.to, items: branchItems, inputIndex: edge.inputIndex ?? 0 });
        }
      });
    } catch (err) {
      if (node.continueOnFail === true || node.onError === 'continueRegularOutput') {
        const fallbackItems = [{ json: { error: err.message } }];
        runtimeState.nodeOutputs.set(node.name, fallbackItems);
        executedNodes.push({
          nodeName: node.name,
          nodeType: node.type,
          mode: 'recovered_error',
          inputCount: items.length,
          outputCount: 1,
          warning: err.message,
          outputPreview: fallbackItems.map((i) => i.json),
        });
        const nextEdges = (graph.mainOutgoing.get(node.name) || []).filter((e) => e.outputIndex === 0);
        for (const edge of nextEdges) {
          queue.push({ nodeName: edge.to, items: fallbackItems, inputIndex: edge.inputIndex ?? 0 });
        }
        continue;
      }

      const effectiveCrashItems =
        isMerge && mergePortMap ? Array.from(mergePortMap.values()).flat() : items || [];
      const hint = buildInterceptedUpstreamHint({
        items: effectiveCrashItems,
        nodeName: node.name,
        graph,
        interceptedSideEffects,
        mockPack,
        isEn,
      });
      const stackLines = String(err.stack || '')
        .split('\n')
        .slice(0, 4)
        .map((l) => l.trim());
      executionError = {
        nodeName: node.name,
        nodeType: node.type,
        message: err.message,
        ...(hint ? { hint } : {}),
        stack: stackLines.join('\n'),
        inputSnapshot: effectiveCrashItems.slice(0, 2).map((i) => i.json),
      };
      break;
    }
  }

  return finalizeReplayResult({
    workflow,
    fromNode,
    ancestorsOfStart,
    executedNodes,
    interceptedSideEffects,
    executionError,
    runtimeState,
    mockPack,
    isEn,
  });
}

function extractMockFromExecution(sourceJson, { nodeName, lang } = {}) {
  const isEn = resolveLang(lang) === 'en';
  const runData =
    sourceJson?.data?.resultData?.runData ||
    sourceJson?.resultData?.runData ||
    null;

  const embeddedWorkflow =
    sourceJson?.workflowData ||
    sourceJson?.data?.workflowData ||
    (Array.isArray(sourceJson?.nodes) ? sourceJson : null);

  let targetNode = nodeName;
  if (!targetNode) {
    targetNode =
      sourceJson?.data?.resultData?.lastNodeExecuted ||
      sourceJson?.resultData?.lastNodeExecuted ||
      null;
  }

  if (!targetNode) {
    throw new Error(
      isEn
        ? 'Specify the target crash/replay node name via --node <nodeName>'
        : '请通过 --node <节点名称> 指定要提取报错现场的目标回放节点'
    );
  }

  const graph = embeddedWorkflow ? buildWorkflowGraph(embeddedWorkflow) : null;
  const preferredBranchByNode = new Map();

  if (runData && typeof runData === 'object') {
    for (const [, runs] of Object.entries(runData)) {
      if (!Array.isArray(runs) || runs.length === 0) continue;
      const lastRun = runs[runs.length - 1];
      if (Array.isArray(lastRun?.source)) {
        for (const src of lastRun.source) {
          if (src?.previousNode && typeof src.previousNodeOutput === 'number') {
            preferredBranchByNode.set(src.previousNode, src.previousNodeOutput);
          }
        }
      }
    }
  }

  if (graph && graph.nodesByName.has(targetNode)) {
    const ancestors = graph.getAncestors(targetNode);
    ancestors.add(targetNode);
    for (const edge of graph.edges) {
      if (edge.connectionType === 'main' && ancestors.has(edge.from) && ancestors.has(edge.to)) {
        const runs = runData?.[edge.from];
        const lastRun = Array.isArray(runs) ? runs[runs.length - 1] : null;
        const branchItems = lastRun?.data?.main?.[edge.outputIndex];
        if (!runData || (Array.isArray(branchItems) && branchItems.length > 0)) {
          preferredBranchByNode.set(edge.from, edge.outputIndex);
        } else if (!preferredBranchByNode.has(edge.from)) {
          preferredBranchByNode.set(edge.from, edge.outputIndex);
        }
      }
    }
  }

  const nodeOutputs = {};
  let inputItems = [];

  if (runData && typeof runData === 'object') {
    const targetRuns = runData[targetNode];
    const targetLastRun = Array.isArray(targetRuns) && targetRuns.length > 0 ? targetRuns[targetRuns.length - 1] : null;
    if (Array.isArray(targetLastRun?.inputOverride?.main?.[0])) {
      inputItems = normalizeItems(targetLastRun.inputOverride.main[0]).map((i) => i.json);
    } else if (Array.isArray(targetLastRun?.source)) {
      for (const src of targetLastRun.source) {
        if (!src?.previousNode) continue;
        const prevRuns = runData[src.previousNode];
        const prevLast = Array.isArray(prevRuns) ? prevRuns[prevRuns.length - 1] : null;
        const branchIdx = src.previousNodeOutput ?? 0;
        const branchData = prevLast?.data?.main?.[branchIdx];
        if (Array.isArray(branchData)) {
          inputItems.push(...normalizeItems(branchData).map((i) => i.json));
        }
      }
    }

    for (const [nName, runs] of Object.entries(runData)) {
      if (!Array.isArray(runs) || runs.length === 0) continue;
      const lastRun = runs[runs.length - 1];
      if (nName === targetNode && lastRun.error) {
        continue;
      }

      const mainBranches = lastRun?.data?.main;
      if (Array.isArray(mainBranches)) {
        let chosenBranch = null;
        if (preferredBranchByNode.has(nName)) {
          const prefIdx = preferredBranchByNode.get(nName);
          if (Array.isArray(mainBranches[prefIdx]) && mainBranches[prefIdx].length > 0) {
            chosenBranch = mainBranches[prefIdx];
          }
        }
        if (!chosenBranch) {
          chosenBranch = mainBranches.find((b) => Array.isArray(b) && b.length > 0) || mainBranches[0] || [];
        }
        nodeOutputs[nName] = normalizeItems(chosenBranch).map((i) => i.json);
      }
    }
  } else if (sourceJson?.pinData && typeof sourceJson.pinData === 'object') {
    for (const [nName, pinned] of Object.entries(sourceJson.pinData)) {
      nodeOutputs[nName] = normalizeItems(pinned).map((i) => i.json);
    }
  } else {
    throw new Error(
      isEn
        ? 'No valid Execution runData or Workflow pinData found in input JSON'
        : '输入 JSON 中未找到有效的 Execution runData 或 Workflow pinData 数据'
    );
  }

  if (inputItems.length === 0 && graph) {
    const incoming = graph.mainIncoming.get(targetNode) || [];
    for (const edge of incoming) {
      if (runData?.[edge.from]) {
        const prevRuns = runData[edge.from];
        const prevLast = prevRuns[prevRuns.length - 1];
        const branchItems = prevLast?.data?.main?.[edge.outputIndex];
        if (Array.isArray(branchItems) && branchItems.length > 0) {
          inputItems.push(...normalizeItems(branchItems).map((i) => i.json));
        }
      } else if (nodeOutputs[edge.from]) {
        inputItems.push(...nodeOutputs[edge.from]);
      }
    }
  }

  if (inputItems.length === 0 && nodeOutputs[targetNode]) {
    inputItems = nodeOutputs[targetNode];
  }

  return {
    description: isEn
      ? `Portable offline replay mock extracted from execution snapshot (target node: ${targetNode})`
      : `从报错/执行现场自动提取的本地离线回放包 (目标节点: ${targetNode})`,
    fromNode: targetNode,
    extractedAt: new Date().toISOString(),
    env: {
      API_KEY: 'mock-local-api-key',
    },
    inputItems: inputItems.length > 0 ? inputItems : [{}],
    nodeOutputs,
  };
}

function formatReplayReport(result, { format = 'text', color, lang, workflow } = {}) {
  const resolvedLang = resolveLang(lang);
  const isEn = resolvedLang === 'en';

  if (format === 'json') {
    return JSON.stringify(result, null, 2);
  }

  if (format === 'html') {
    return renderReplayHtmlReport(result, { workflow, lang: resolvedLang });
  }

  if (format === 'markdown') {
    const md = [];
    md.push(
      isEn
        ? '## 📼 n8n-xray Offline Sandbox Firewall Replay Report'
        : '## 📼 n8n-xray 离线录像回放报告 (Offline Sandbox Replay)'
    );
    md.push('');
    md.push(`- **${isEn ? 'Workflow' : '工作流'}**: \`${result.workflowName}\``);
    md.push(
      isEn
        ? `- **Replay Entry**: Started from \`${result.fromNode}\` (⏭️ skipped **${result.skippedUpstreamCount}** upstream nodes, **0 Token cost**)`
        : `- **回放起点**：从 \`${result.fromNode}\` 开始执行（⏭️ 已跳过上游 **${result.skippedUpstreamCount}** 个节点，**0 Token 消耗**）`
    );
    md.push(
      `- **${isEn ? 'Verdict' : '执行结论'}**: ${
        result.passed
          ? isEn
            ? '✅ **REPLAY PASSED**'
            : '✅ **回放通过**'
          : isEn
          ? '❌ **REPLAY FAILED / EXCEPTION CAPTURED**'
          : '❌ **回放失败 / 捕获异常**'
      }`
    );
    md.push('');

    if (result.executedNodes.length > 0) {
      md.push(isEn ? '### ⚙️ Node Execution Trace' : '### ⚙️ 节点执行轨迹');
      md.push('');
      for (const step of result.executedNodes) {
        const icon =
          step.mode === 'intercepted'
            ? isEn
              ? '🛡️ Firewall Blocked'
              : '🛡️ 拦截'
            : isEn
            ? '▶️ Local Sandbox'
            : '▶️ 本地执行';
        const branchInfo = step.branchSummary ? ` (${step.branchSummary})` : '';
        md.push(
          isEn
            ? `- **${icon}** \`${step.nodeName}\` (\`${step.nodeType}\`): in ${step.inputCount} -> out ${step.outputCount}${branchInfo}`
            : `- **${icon}** \`${step.nodeName}\` (\`${step.nodeType}\`): 输入 ${step.inputCount} 条 -> 输出 ${step.outputCount} 条${branchInfo}`
        );
      }
      md.push('');
    }

    if (result.error) {
      md.push(isEn ? '### 💥 Crash Site Diagnostics' : '### 💥 崩溃现场诊断');
      md.push('');
      md.push(`- **${isEn ? 'Failed Node' : '报错节点'}**: \`${result.error.nodeName}\` (\`${result.error.nodeType || ''}\`)`);
      md.push(`- **${isEn ? 'Exception' : '异常原因'}**: \`${result.error.message}\``);
      if (result.error.hint) {
        md.push(`- 💡 **${result.error.hint}**`);
      }
      if (result.error.inputSnapshot) {
        md.push(isEn ? '- **Input Snapshot**:' : '- **输入数据快照**：');
        md.push('```json');
        md.push(JSON.stringify(result.error.inputSnapshot, null, 2));
        md.push('```');
      }
      md.push('');
    }

    if (result.interceptedSideEffects.length > 0) {
      md.push(
        isEn
          ? '### 🛡️ Intercepted Outbound Calls (0 Accidental Send Risk)'
          : '### 🛡️ 已拦截外部发送记录 (Intercepted Side Effects — 0 误发风险)'
      );
      md.push('');
      for (const item of result.interceptedSideEffects) {
        md.push(
          isEn
            ? `#### 🔒 \`${item.nodeName}\` (\`${item.nodeType}\`) — Blocked ${item.itemCount} outbound call(s)`
            : `#### 🔒 \`${item.nodeName}\` (\`${item.nodeType}\`) — 拦截 ${item.itemCount} 次外部调用`
        );
        md.push('```json');
        md.push(JSON.stringify(item.renderedPayloads[0], null, 2));
        md.push('```');
      }
    }

    if (result.assertionResults.length > 0) {
      md.push(isEn ? '### 🧪 Automated Assertions' : '### 🧪 自动化断言结果');
      md.push('');
      for (const a of result.assertionResults) {
        md.push(`- ${a.passed ? '✅' : '❌'} \`${a.name}\`: ${a.message}`);
      }
    }

    return md.join('\n');
  }

  const c = createColorizer(color);
  const out = [];
  out.push(
    c.bold(
      isEn
        ? `📼 n8n-xray Offline Sandbox Firewall Replay — ${result.workflowName}`
        : `📼 n8n-xray 离线沙盒录像回放报告 — ${result.workflowName}`
    )
  );
  out.push(c.gray('─'.repeat(68)));
  out.push(
    isEn
      ? `🎯 Entry Node: ${c.cyan(c.bold(`[${result.fromNode}]`))} ` +
          c.green(`(⏭️ Skipped ${result.skippedUpstreamCount} upstream nodes · 0 LLM Tokens · 0 Network Calls)`)
      : `🎯 回放起点: ${c.cyan(c.bold(`[${result.fromNode}]`))} ` +
          c.green(`(⏭️ 已跳过上游 ${result.skippedUpstreamCount} 个节点，0 Token 消耗 / 0 网络请求)`)
  );
  out.push('');

  if (result.executedNodes.length > 0) {
    out.push(c.bold(isEn ? '⚙️  Execution Trace:' : '⚙️  执行轨迹:'));
    for (const step of result.executedNodes) {
      if (step.mode === 'intercepted') {
        out.push(
          isEn
            ? `  ${c.magenta('🛡️  [FIREWALL BLOCK]')} ${c.bold(step.nodeName)} ${c.gray(`(${step.nodeType})`)} — Dynamic payload rendered & real outbound call blocked`
            : `  ${c.magenta('🛡️  [防火墙拦截]')} ${c.bold(step.nodeName)} ${c.gray(`(${step.nodeType})`)} — 已渲染动态参数并阻断真实外发`
        );
      } else {
        const branchNote = step.branchSummary ? ` [${step.branchSummary}]` : '';
        out.push(
          isEn
            ? `  ${c.green('✔  [LOCAL SANDBOX]')} ${c.bold(step.nodeName)} ${c.gray(`(${step.nodeType})`)} — in ${step.inputCount} -> out ${step.outputCount}${branchNote}`
            : `  ${c.green('✔  [本地沙盒]')}   ${c.bold(step.nodeName)} ${c.gray(`(${step.nodeType})`)} — 输入 ${step.inputCount} 条 -> 输出 ${step.outputCount} 条${branchNote}`
        );
        if (Array.isArray(step.logs) && step.logs.length > 0) {
          for (const logLine of step.logs) {
            out.push(c.gray(`       console: ${logLine}`));
          }
        }
      }
    }
    out.push('');
  }

  if (result.error) {
    out.push(
      c.red(
        c.bold(
          isEn
            ? `💥 Node Crash Captured: [${result.error.nodeName}] (${result.error.nodeType || 'unknown'})`
            : `💥 节点执行崩溃: [${result.error.nodeName}] (${result.error.nodeType || 'unknown'})`
        )
      )
    );
    out.push(c.red(`   ${isEn ? 'Reason' : '原因'}: ${result.error.message}`));
    if (result.error.hint) {
      out.push(c.yellow(`   💡 ${result.error.hint}`));
    }
    if (result.error.stack) {
      out.push(c.gray(`   ${isEn ? 'Stack' : '堆栈'}: ${result.error.stack.split('\n').join('\n         ')}`));
    }
    if (result.error.inputSnapshot) {
      out.push(c.yellow(isEn ? '   Input Payload Snapshot at Crash:' : '   崩溃时输入数据快照:'));
      const prettySnap = JSON.stringify(result.error.inputSnapshot, null, 2)
        .split('\n')
        .map((l) => `     ${l}`)
        .join('\n');
      out.push(c.gray(prettySnap));
    }
    out.push('');
  }

  if (result.interceptedSideEffects.length > 0) {
    out.push(
      c.bold(
        isEn
          ? `🛡️  Intercepted Outbound Side Effects (${result.interceptedSideEffects.length} exit node(s) blocked, 0 accidental send risk):`
          : `🛡️  已拦截外部发送记录 (Intercepted Side Effects: ${result.interceptedSideEffects.length} 个出口节点，0 误发风险):`
      )
    );
    for (const item of result.interceptedSideEffects) {
      out.push(
        isEn
          ? `  ${c.cyan('🔒')} ${c.bold(`[${item.nodeName}]`)} ${c.gray(`(${item.nodeType})`)} Rendered outbound payload preview:`
          : `  ${c.cyan('🔒')} ${c.bold(`[${item.nodeName}]`)} ${c.gray(`(${item.nodeType})`)} 即将发出的真实渲染报文预览:`
      );
      const previewJson = JSON.stringify(item.renderedPayloads[0], null, 2)
        .split('\n')
        .map((l) => `     ${l}`)
        .join('\n');
      out.push(previewJson);
    }
    out.push('');
  }

  if (result.assertionResults.length > 0) {
    out.push(c.bold(isEn ? '🧪 Automated Assertions:' : '🧪 自动化断言校验:'));
    for (const a of result.assertionResults) {
      const icon = a.passed ? c.green('✔') : c.red('✖');
      out.push(`  ${icon} ${a.name} — ${a.message}`);
    }
    out.push('');
  }

  out.push(c.gray('─'.repeat(68)));
  out.push(
    result.passed
      ? c.green(
          c.bold(
            isEn
              ? '✅ Replay passed! Logic verified offline and outbound side effects safely intercepted (Exit Code: 0)'
              : '✅ 回放验证通过！逻辑跑通且外部发送内容已安全核验 (Exit Code: 0)'
          )
        )
      : c.red(
          c.bold(
            isEn
              ? '❌ Replay failed! Inspect the crash diagnostics or failed assertions above (Exit Code: 1)'
              : '❌ 回放验证未通过！请根据上方崩溃现场或失败断言修复工作流 (Exit Code: 1)'
          )
        )
  );

  return out.join('\n');
}

module.exports = {
  replayWorkflow,
  replayWorkflowAsync,
  extractMockFromExecution,
  formatReplayReport,
};
