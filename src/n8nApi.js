'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { resolveLang, writeJsonFile } = require('./utils/helpers');

function resolveApiCredentials({ baseUrl, apiKey, lang } = {}) {
  const isEn = resolveLang(lang) === 'en';
  const resolvedUrl = String(baseUrl || process.env.N8N_API_URL || process.env.N8N_BASE_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const resolvedKey = String(apiKey || process.env.N8N_API_KEY || '').trim();

  if (!resolvedUrl) {
    throw new Error(
      isEn
        ? 'Missing n8n base URL. Pass --url <n8nBaseUrl> or set N8N_API_URL / N8N_BASE_URL.'
        : '缺少 n8n 实例地址。请传入 --url <n8nBaseUrl> 或设置环境变量 N8N_API_URL / N8N_BASE_URL。'
    );
  }
  if (!resolvedKey) {
    throw new Error(
      isEn
        ? 'Missing n8n API key. Pass --api-key <key> or set N8N_API_KEY.'
        : '缺少 n8n API Key。请传入 --api-key <key> 或设置环境变量 N8N_API_KEY。'
    );
  }

  return { baseUrl: resolvedUrl, apiKey: resolvedKey };
}

function sanitizeWorkflowFilename(name, fallbackId = 'workflow') {
  const cleaned = String(name || '')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[._\s]+|[._\s]+$/g, '');
  if (cleaned) return cleaned.slice(0, 120);
  const safeId = String(fallbackId || 'workflow').replace(/[\\/:*?"<>|\r\n\t]+/g, '_').trim();
  return safeId || 'workflow';
}

function resolveFetchImpl(fetchImpl, isEn) {
  const fn = fetchImpl || globalThis.fetch;
  if (typeof fn !== 'function') {
    throw new Error(
      isEn
        ? 'Global fetch() is unavailable. Please upgrade to Node.js 18+ or pass options.fetchImpl.'
        : '当前运行环境不支持原生 fetch()，请升级至 Node.js 18+ 或传入 options.fetchImpl。'
    );
  }
  return fn;
}

async function requestN8nJson({ url, apiKey, fetchImpl, lang }) {
  const isEn = resolveLang(lang) === 'en';
  const fn = resolveFetchImpl(fetchImpl, isEn);

  let response;
  try {
    response = await fn(url, {
      method: 'GET',
      headers: {
        'X-N8N-API-KEY': apiKey,
        Accept: 'application/json',
      },
    });
  } catch (err) {
    throw new Error(
      isEn
        ? `Failed to connect to n8n API (${url}): ${err.message}`
        : `连接 n8n API 失败 (${url}): ${err.message}`
    );
  }

  if (!response.ok) {
    let bodySnippet = '';
    try {
      const text = await response.text();
      bodySnippet = text ? ` — ${text.slice(0, 200)}` : '';
    } catch {
      // ignore body read error
    }
    throw new Error(
      isEn
        ? `n8n API returned HTTP ${response.status} ${response.statusText || ''} for ${url}${bodySnippet}`
        : `n8n API 请求失败 HTTP ${response.status} ${response.statusText || ''} (${url})${bodySnippet}`
    );
  }

  try {
    return await response.json();
  } catch (err) {
    throw new Error(
      isEn
        ? `Invalid JSON returned from n8n API (${url}): ${err.message}`
        : `n8n API 返回了无效 JSON (${url}): ${err.message}`
    );
  }
}

/**
 * Pulls workflows from n8n Public REST API (`GET /api/v1/workflows`) with cursor pagination
 * and saves them safely into `outDir`. Never prints the API key.
 */
async function pullWorkflowsFromN8n({
  baseUrl,
  apiKey,
  outDir = './workflows',
  activeOnly = false,
  limit,
  fetchImpl,
  lang,
} = {}) {
  const resolvedLang = resolveLang(lang);
  const creds = resolveApiCredentials({ baseUrl, apiKey, lang: resolvedLang });
  const maxItems =
    limit !== undefined && limit !== null && Number.isFinite(Number(limit)) && Number(limit) > 0
      ? Math.floor(Number(limit))
      : Infinity;

  const collected = [];
  let cursor = null;
  let pagesFetched = 0;

  while (collected.length < maxItems) {
    const urlObj = new URL(`${creds.baseUrl}/api/v1/workflows`);
    const pageLimit = Number.isFinite(maxItems) ? Math.min(100, Math.max(1, maxItems - collected.length)) : 100;
    urlObj.searchParams.set('limit', String(pageLimit));
    if (activeOnly) {
      urlObj.searchParams.set('active', 'true');
    }
    if (cursor) {
      urlObj.searchParams.set('cursor', cursor);
    }

    const payload = await requestN8nJson({
      url: urlObj.toString(),
      apiKey: creds.apiKey,
      fetchImpl,
      lang: resolvedLang,
    });
    pagesFetched += 1;

    const batch = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : [];
    for (const wf of batch) {
      if (activeOnly && wf?.active === false) continue;
      collected.push(wf);
      if (collected.length >= maxItems) break;
    }

    const nextCursor = !Array.isArray(payload) && typeof payload?.nextCursor === 'string' && payload.nextCursor.trim()
      ? payload.nextCursor.trim()
      : null;

    if (!nextCursor || nextCursor === cursor || batch.length === 0) {
      break;
    }
    cursor = nextCursor;
  }

  const resolvedOutDir = path.resolve(outDir);
  fs.mkdirSync(resolvedOutDir, { recursive: true });

  const usedNames = new Set();
  const savedFiles = [];

  for (const wf of collected) {
    const baseName = sanitizeWorkflowFilename(wf?.name, wf?.id);
    let fileName = `${baseName}.json`;
    let counter = 2;
    while (usedNames.has(fileName.toLowerCase())) {
      fileName = `${baseName}-${counter}.json`;
      counter += 1;
    }
    usedNames.add(fileName.toLowerCase());

    const absPath = path.join(resolvedOutDir, fileName);
    writeJsonFile(absPath, wf);
    savedFiles.push({
      id: wf?.id ?? null,
      name: wf?.name || baseName,
      active: Boolean(wf?.active),
      nodeCount: Array.isArray(wf?.nodes) ? wf.nodes.length : 0,
      fileName,
      filePath: absPath,
    });
  }

  return {
    baseUrl: creds.baseUrl,
    outDir: resolvedOutDir,
    activeOnly: Boolean(activeOnly),
    pagesFetched,
    count: savedFiles.length,
    files: savedFiles,
  };
}

/**
 * Fetches a single execution snapshot including full runData from n8n Public REST API
 * (`GET /api/v1/executions/:id?includeData=true`).
 */
async function fetchExecutionFromN8n({
  baseUrl,
  apiKey,
  executionId,
  fetchImpl,
  lang,
} = {}) {
  const resolvedLang = resolveLang(lang);
  const isEn = resolvedLang === 'en';
  const creds = resolveApiCredentials({ baseUrl, apiKey, lang: resolvedLang });

  const execId = String(executionId ?? '').trim();
  if (!execId) {
    throw new Error(
      isEn
        ? 'Missing execution ID. Pass --execution-id <id>.'
        : '缺少执行 ID。请传入 --execution-id <id>。'
    );
  }

  const urlObj = new URL(`${creds.baseUrl}/api/v1/executions/${encodeURIComponent(execId)}`);
  urlObj.searchParams.set('includeData', 'true');

  return requestN8nJson({
    url: urlObj.toString(),
    apiKey: creds.apiKey,
    fetchImpl,
    lang: resolvedLang,
  });
}

module.exports = {
  resolveApiCredentials,
  sanitizeWorkflowFilename,
  pullWorkflowsFromN8n,
  fetchExecutionFromN8n,
};
