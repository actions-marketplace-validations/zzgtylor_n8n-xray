'use strict';

function isStickyNote(node) {
  const t = String(node?.type || '').toLowerCase();
  return t.includes('stickynote');
}

function isErrorTriggerNode(node) {
  const t = String(node?.type || '').toLowerCase();
  return t.includes('errortrigger');
}

function isManualTriggerNode(node) {
  const t = String(node?.type || '').toLowerCase();
  return t.includes('manualtrigger') || t.endsWith('.start');
}

function isInteractiveOrSubworkflowTriggerNode(node) {
  const t = String(node?.type || '').toLowerCase();
  if (isManualTriggerNode(node) || isErrorTriggerNode(node)) return true;
  if (
    t.includes('executeworkflowtrigger') ||
    t.endsWith('.workflowtrigger') ||
    t.includes('chattrigger') ||
    t.includes('evaluationtrigger')
  ) {
    return true;
  }
  return false;
}

function isProductionTriggerNode(node) {
  if (!node || node.disabled) return false;
  const t = String(node.type || '').toLowerCase();
  if (isInteractiveOrSubworkflowTriggerNode(node) || isStickyNote(node)) {
    return false;
  }
  return (
    t.includes('scheduletrigger') ||
    t.endsWith('.cron') ||
    t.endsWith('.interval') ||
    (t.includes('webhook') && !t.includes('respondtowebhook')) ||
    t.includes('trigger')
  );
}

function isCodeConditionalStopNode(node) {
  if (!node) return false;
  const t = String(node.type || '').toLowerCase();
  if (t.endsWith('.code') || t.endsWith('.function')) {
    const code = String(node.parameters?.jsCode || node.parameters?.functionCode || '');
    if (/return\s*\[\s*\]/.test(code) && /\bif\s*\(/.test(code)) {
      return true;
    }
  }
  return false;
}

function isLoopGuardNode(node) {
  if (!node) return false;
  const t = String(node.type || '').toLowerCase();
  if (
    t.endsWith('.if') ||
    t.endsWith('.switch') ||
    t.includes('splitinbatches') ||
    t.endsWith('.filter')
  ) {
    return true;
  }
  return isCodeConditionalStopNode(node);
}

function isMaxLimitGuardNode(node) {
  if (!node) return false;
  const t = String(node.type || '').toLowerCase();
  if (t.endsWith('.limit') || t.includes('splitinbatches')) {
    return true;
  }
  const raw = JSON.stringify(node.parameters || {});
  if (/(?:\$runIndex|runIndex|retryCount|maxRetries|attempt|loopCount|iteration)/i.test(raw)) {
    return true;
  }
  return false;
}

function isAiOrLlmNode(node) {
  if (!node) return false;
  const t = String(node.type || '').toLowerCase();
  if (
    t.includes('openai') ||
    t.includes('anthropic') ||
    t.includes('langchain') ||
    t.includes('lmchat') ||
    t.includes('chainllm') ||
    t.includes('.agent') ||
    t.includes('deepseek') ||
    t.includes('gemini') ||
    t.includes('mistral') ||
    t.includes('ollama') ||
    t.includes('huggingface')
  ) {
    return true;
  }
  if (t.includes('httprequest')) {
    const url = String(node.parameters?.url || '').toLowerCase();
    if (
      url.includes('openai.com') ||
      url.includes('anthropic.com') ||
      url.includes('deepseek.com') ||
      url.includes('openrouter.ai') ||
      url.includes('generativelanguage.googleapis.com') ||
      url.includes('/chat/completions') ||
      url.includes('/v1/messages')
    ) {
      return true;
    }
  }
  return false;
}

function isPaidOrExternalHttpNode(node) {
  if (!node) return false;
  const t = String(node.type || '').toLowerCase();
  return t.includes('httprequest') || isAiOrLlmNode(node);
}

function isOutboundSideEffectNode(node) {
  if (!node) return false;
  if (isAiOrLlmNode(node)) return true;
  const t = String(node.type || '').toLowerCase();

  const sideEffectKeywords = [
    'httprequest',
    'twitter',
    '.x',
    'slack',
    'telegram',
    'discord',
    'gmail',
    'emailsend',
    'sendemail',
    'feishu',
    'lark',
    'wecom',
    'dingtalk',
    'mattermost',
    'microsoftteams',
    'whatsapp',
    'twilio',
    'postgres',
    'mysql',
    'mongodb',
    'redis',
    'supabase',
    'airtable',
    'notion',
    'googlesheets',
    'github',
    'gitlab',
    'jira',
    'stripe',
    'shopify',
    's3',
    'aws',
    'respondtowebhook',
  ];

  for (const kw of sideEffectKeywords) {
    if (kw === '.x') {
      if (t.endsWith('.x')) return true;
    } else if (t.includes(kw)) {
      return true;
    }
  }
  return false;
}

/**
 * Builds directed graph representations of an n8n workflow.
 */
function buildWorkflowGraph(workflow) {
  const nodes = Array.isArray(workflow?.nodes) ? workflow.nodes : [];
  const connections = workflow?.connections && typeof workflow.connections === 'object' ? workflow.connections : {};

  const nodesByName = new Map();
  const nodesById = new Map();
  for (const node of nodes) {
    if (node?.name) nodesByName.set(node.name, node);
    if (node?.id) nodesById.set(node.id, node);
  }

  const mainOutgoing = new Map();
  const mainIncoming = new Map();
  const nonMainOutgoing = new Map();
  const nonMainIncoming = new Map();
  const allConnectedNames = new Set();
  const edges = [];

  for (const node of nodes) {
    if (!node?.name) continue;
    mainOutgoing.set(node.name, []);
    mainIncoming.set(node.name, []);
    nonMainOutgoing.set(node.name, []);
    nonMainIncoming.set(node.name, []);
  }

  for (const [sourceName, connTypes] of Object.entries(connections)) {
    if (!connTypes || typeof connTypes !== 'object') continue;
    for (const [connType, branches] of Object.entries(connTypes)) {
      if (!Array.isArray(branches)) continue;
      branches.forEach((branchTargets, outputIndex) => {
        if (!Array.isArray(branchTargets)) return;
        for (const target of branchTargets) {
          if (!target || typeof target.node !== 'string') continue;
          const targetName = target.node;
          allConnectedNames.add(sourceName);
          allConnectedNames.add(targetName);

          const edge = {
            from: sourceName,
            to: targetName,
            connectionType: connType,
            outputIndex,
            inputIndex: target.index ?? 0,
          };
          edges.push(edge);

          if (connType === 'main') {
            if (!mainOutgoing.has(sourceName)) mainOutgoing.set(sourceName, []);
            if (!mainIncoming.has(targetName)) mainIncoming.set(targetName, []);
            mainOutgoing.get(sourceName).push(edge);
            mainIncoming.get(targetName).push(edge);
          } else {
            if (!nonMainOutgoing.has(sourceName)) nonMainOutgoing.set(sourceName, []);
            if (!nonMainIncoming.has(targetName)) nonMainIncoming.set(targetName, []);
            nonMainOutgoing.get(sourceName).push(edge);
            nonMainIncoming.get(targetName).push(edge);
          }
        }
      });
    }
  }

  function getAncestors(nodeName) {
    // Phase 1: If nodeName is a sub-node (has non-main outgoing edges such as ai_document,
    // ai_textSplitter, ai_tool, ai_languageModel, etc.), ascend its host chain recursively
    // (e.g. Splitter -> Loader -> Summarization Chain), guarding against cycles.
    const hostChainVisited = new Set([nodeName]);
    const hostStack = [nodeName];
    while (hostStack.length > 0) {
      const curr = hostStack.pop();
      const outHostEdges = nonMainOutgoing.get(curr) || [];
      for (const edge of outHostEdges) {
        if (!hostChainVisited.has(edge.to)) {
          hostChainVisited.add(edge.to);
          hostStack.push(edge.to);
        }
      }
    }

    // Phase 2: Union own main ancestors with every host node itself and all upstream
    // ancestors (main + attached sub-nodes) of those host nodes.
    const visited = new Set(hostChainVisited);
    const stack = Array.from(hostChainVisited);
    while (stack.length > 0) {
      const curr = stack.pop();
      const incoming = mainIncoming.get(curr) || [];
      for (const edge of incoming) {
        if (!visited.has(edge.from)) {
          visited.add(edge.from);
          stack.push(edge.from);
        }
      }
      const subIncoming = nonMainIncoming.get(curr) || [];
      for (const edge of subIncoming) {
        if (!visited.has(edge.from)) {
          visited.add(edge.from);
          stack.push(edge.from);
        }
      }
    }
    visited.delete(nodeName);
    return visited;
  }

  function getDescendants(nodeName) {
    const visited = new Set();
    const stack = [nodeName];
    while (stack.length > 0) {
      const curr = stack.pop();
      const outgoing = mainOutgoing.get(curr) || [];
      for (const edge of outgoing) {
        if (!visited.has(edge.to)) {
          visited.add(edge.to);
          stack.push(edge.to);
        }
      }
    }
    visited.delete(nodeName);
    return visited;
  }

  /**
   * Computes exact control-flow termination capability (`canTerminate`) for every active node
   * via least-fixed-point backward reachability.
   *
   * - Filter or Code node with conditional `return []`: can emit 0 items -> canTerminate = true.
   * - IF node (2 mutually exclusive outputs: 0=True, 1=False): canTerminate = branchCanTerminate(0) || branchCanTerminate(1).
   *   If BOTH True and False branches are wired back into the loop with no escape, BOTH are false -> canTerminate(IF) = false!
   * - Switch node: canTerminate if at least one possible rule branch (or unmatched drop / fallback branch) terminates.
   * - SplitInBatches: advances finite batch cursor to `done` port (0 for v3+, 1 for v1/v2); terminates iff `done` branch terminates.
   * - Normal single-output node: triggers ALL targets on its output -> terminates iff EVERY active target terminates.
   */
  function computeTerminationMap() {
    const activeNames = Array.from(nodesByName.keys()).filter((name) => {
      const n = nodesByName.get(name);
      return n && !n.disabled && !isStickyNote(n);
    });
    const activeSet = new Set(activeNames);
    const canTerminate = new Map(activeNames.map((n) => [n, false]));

    const branchTerminates = (nodeName, outIdx) => {
      const targets = (mainOutgoing.get(nodeName) || [])
        .filter((e) => e.outputIndex === outIdx && activeSet.has(e.to))
        .map((e) => e.to);
      // An unconnected branch (0 targets) terminates immediately when taken!
      return targets.every((t) => canTerminate.get(t) === true);
    };

    let changed = true;
    while (changed) {
      changed = false;
      for (const name of activeNames) {
        if (canTerminate.get(name)) continue;
        const node = nodesByName.get(name);
        const t = String(node.type || '').toLowerCase();
        let nextVal = false;

        if (t.endsWith('.filter') || isCodeConditionalStopNode(node)) {
          nextVal = true;
        } else if (t.includes('splitinbatches')) {
          const doneIdx = Number(node.typeVersion || 1) >= 3 ? 0 : 1;
          nextVal = branchTerminates(name, doneIdx);
        } else if (t.endsWith('.if')) {
          nextVal = branchTerminates(name, 0) || branchTerminates(name, 1);
        } else if (t.endsWith('.switch')) {
          const rules = node.parameters?.rules?.values || node.parameters?.rules?.rules || [];
          const hasExtraFallback = node.parameters?.options?.fallbackOutput === 'extra';
          const outEdges = (mainOutgoing.get(name) || []).filter((e) => activeSet.has(e.to));
          const maxOutIdx = outEdges.reduce((m, e) => Math.max(m, e.outputIndex), -1);
          const totalSlots = Math.max(rules.length + (hasExtraFallback ? 1 : 0), maxOutIdx + 1, 2);

          // If fallbackOutput is NOT 'extra' (default 'none'), unmatched items are dropped -> terminates unless rules are exhaustive,
          // wait: if user wired all defined rule slots + fallback slot back into the loop, check all slots 0..totalSlots-1:
          if (!hasExtraFallback && rules.length > 0 && maxOutIdx < rules.length) {
            // Unmatched items drop when no fallback is wired, OR check if any slot terminates
            let anySlotTerminates = false;
            for (let s = 0; s < totalSlots; s++) {
              if (branchTerminates(name, s)) anySlotTerminates = true;
            }
            nextVal = anySlotTerminates;
          } else {
            let anySlotTerminates = false;
            for (let s = 0; s < totalSlots; s++) {
              if (branchTerminates(name, s)) anySlotTerminates = true;
            }
            nextVal = anySlotTerminates;
          }
        } else {
          // Normal node: executes ALL outgoing main edges
          const allTargets = (mainOutgoing.get(name) || [])
            .filter((e) => activeSet.has(e.to))
            .map((e) => e.to);
          nextVal = allTargets.every((target) => canTerminate.get(target) === true);
        }

        if (nextVal) {
          canTerminate.set(name, true);
          changed = true;
        }
      }
    }

    return canTerminate;
  }

  /**
   * Finds elementary directed cycles in the main execution graph with cycle and step budgets
   * so large or dense cyclic workflows (250+ nodes) finish safely in milliseconds.
   */
  function findCycles(options = {}) {
    const maxCycles =
      Number.isFinite(Number(options.maxCycles)) && Number(options.maxCycles) > 0
        ? Number(options.maxCycles)
        : 50;
    const maxSteps =
      Number.isFinite(Number(options.maxSteps)) && Number(options.maxSteps) > 0
        ? Number(options.maxSteps)
        : 20000;

    const nodeList = Array.from(nodesByName.keys()).filter((name) => {
      const n = nodesByName.get(name);
      return n && !n.disabled && !isStickyNote(n);
    });
    const adj = new Map();
    for (const name of nodeList) {
      const nextSet = new Set();
      for (const e of mainOutgoing.get(name) || []) {
        const targetNode = nodesByName.get(e.to);
        if (targetNode && !targetNode.disabled) {
          nextSet.add(e.to);
        }
      }
      adj.set(name, Array.from(nextSet));
    }

    const seenSignatures = new Set();
    const cycles = [];
    let steps = 0;
    let budgetExhausted = false;

    function recordCycle(rawCycleNodes) {
      if (!rawCycleNodes || rawCycleNodes.length === 0) return;
      let minIdx = 0;
      for (let k = 1; k < rawCycleNodes.length; k++) {
        if (rawCycleNodes[k] < rawCycleNodes[minIdx]) minIdx = k;
      }
      const rotated = [...rawCycleNodes.slice(minIdx), ...rawCycleNodes.slice(0, minIdx)];
      const sig = rotated.join(' -> ');
      if (!seenSignatures.has(sig)) {
        seenSignatures.add(sig);
        cycles.push([...rotated, rotated[0]]);
        if (cycles.length >= maxCycles) {
          budgetExhausted = true;
        }
      }
    }

    for (let i = 0; i < nodeList.length; i++) {
      if (budgetExhausted || cycles.length >= maxCycles || steps >= maxSteps) {
        break;
      }
      const startNode = nodeList[i];
      const path = [startNode];
      const pathIndex = new Map([[startNode, 0]]);

      function dfs(curr) {
        if (budgetExhausted) return;
        steps += 1;
        if (steps >= maxSteps || cycles.length >= maxCycles) {
          budgetExhausted = true;
          return;
        }
        const neighbors = adj.get(curr) || [];
        for (const next of neighbors) {
          if (budgetExhausted) return;
          if (pathIndex.has(next)) {
            const idx = pathIndex.get(next);
            recordCycle(path.slice(idx));
            if (budgetExhausted) return;
          } else {
            pathIndex.set(next, path.length);
            path.push(next);
            dfs(next);
            path.pop();
            pathIndex.delete(next);
          }
        }
      }

      dfs(startNode);
    }

    return cycles;
  }

  function findOrphanNodes() {
    const executableNodes = nodes.filter((n) => n && !isStickyNote(n));
    if (executableNodes.length <= 1) return [];
    return executableNodes.filter((n) => !allConnectedNames.has(n.name));
  }

  return {
    nodes,
    nodesByName,
    nodesById,
    edges,
    mainOutgoing,
    mainIncoming,
    allConnectedNames,
    getAncestors,
    getDescendants,
    findCycles,
    computeTerminationMap,
    findOrphanNodes,
  };
}

module.exports = {
  isStickyNote,
  isErrorTriggerNode,
  isManualTriggerNode,
  isProductionTriggerNode,
  isCodeConditionalStopNode,
  isLoopGuardNode,
  isMaxLimitGuardNode,
  isAiOrLlmNode,
  isPaidOrExternalHttpNode,
  isOutboundSideEffectNode,
  buildWorkflowGraph,
};
