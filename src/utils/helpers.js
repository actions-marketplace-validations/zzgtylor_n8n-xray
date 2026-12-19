'use strict';

const fs = require('node:fs');
const path = require('node:path');

function resolveLang(lang) {
  const raw = String(lang || process.env.N8N_XRAY_LANG || 'zh')
    .trim()
    .toLowerCase();
  return raw.startsWith('en') ? 'en' : 'zh';
}

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function createColorizer(enabled = process.stdout.isTTY && !process.env.NO_COLOR) {
  const wrap = (open, close) => (str) => (enabled ? `\x1b[${open}m${str}\x1b[${close}m` : String(str));
  return {
    enabled,
    bold: wrap(1, 22),
    dim: wrap(2, 22),
    red: wrap(31, 39),
    green: wrap(32, 39),
    yellow: wrap(33, 39),
    blue: wrap(34, 39),
    magenta: wrap(35, 39),
    cyan: wrap(36, 39),
    gray: wrap(90, 39),
    bgRed: wrap(41, 49),
    bgGreen: wrap(42, 49),
  };
}

function readJsonFile(filePath, { lang } = {}) {
  const isEn = resolveLang(lang) === 'en';
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(isEn ? `File not found: ${filePath}` : `文件不存在: ${filePath}`);
  }
  const raw = fs.readFileSync(resolved, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(
      isEn
        ? `Failed to parse JSON (${filePath}): ${err.message}`
        : `JSON 解析失败 (${filePath}): ${err.message}`
    );
  }
}

function writeJsonFile(filePath, data) {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, JSON.stringify(data, null, 2) + '\n', 'utf8');
  return resolved;
}

function deepClone(obj) {
  return obj === undefined ? undefined : JSON.parse(JSON.stringify(obj));
}

function levenshteinDistance(a, b) {
  const s = Array.from(a);
  const t = Array.from(b);
  const m = s.length;
  const n = t.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function computeNameSimilarity(target, candidate) {
  if (!target || !candidate) return 0;
  const a = String(target).trim().toLowerCase();
  const b = String(candidate).trim().toLowerCase();
  if (a === b) return 1;

  const charsA = Array.from(a);
  const charsB = Array.from(b);
  const maxLen = Math.max(charsA.length, charsB.length);
  if (maxLen === 0) return 0;

  const levScore = 1 - levenshteinDistance(a, b) / maxLen;

  const freqB = new Map();
  for (const ch of charsB) {
    if (/\s/.test(ch)) continue;
    freqB.set(ch, (freqB.get(ch) || 0) + 1);
  }
  let overlap = 0;
  let countA = 0;
  let countB = 0;
  for (const ch of charsB) {
    if (!/\s/.test(ch)) countB++;
  }
  for (const ch of charsA) {
    if (/\s/.test(ch)) continue;
    countA++;
    const rem = freqB.get(ch) || 0;
    if (rem > 0) {
      overlap++;
      freqB.set(ch, rem - 1);
    }
  }
  const diceScore = countA + countB > 0 ? (2 * overlap) / (countA + countB) : 0;

  let prefixLen = 0;
  const minLen = Math.min(charsA.length, charsB.length);
  while (prefixLen < minLen && charsA[prefixLen] === charsB[prefixLen]) {
    prefixLen++;
  }
  const prefixBonus = prefixLen > 0 ? Math.min(0.3, 0.18 + (prefixLen / maxLen) * 0.2) : 0;

  const substringBonus = a.includes(b) || b.includes(a) ? 0.2 : 0;

  return Math.min(0.99, levScore * 0.35 + diceScore * 0.45 + prefixBonus + substringBonus);
}

function findBestNodeMatch(missingName, existingNames, threshold = 0.32) {
  let bestName = null;
  let bestScore = 0;
  for (const candidate of existingNames) {
    const score = computeNameSimilarity(missingName, candidate);
    if (score > bestScore) {
      bestScore = score;
      bestName = candidate;
    }
  }
  return bestScore >= threshold ? { name: bestName, score: Number(bestScore.toFixed(2)) } : null;
}

function truncateText(str, maxLen = 80) {
  const s = String(str ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen - 3) + '...';
}

function normalizeEmptyObject(val) {
  if (Array.isArray(val)) {
    return val.map(normalizeEmptyObject);
  }
  if (val && typeof val === 'object') {
    const sortedKeys = Object.keys(val).sort();
    const out = {};
    for (const k of sortedKeys) {
      const v = val[k];
      if (v === undefined) continue;
      if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) {
        continue;
      }
      out[k] = normalizeEmptyObject(v);
    }
    return out;
  }
  return val;
}

function canonicalJson(val) {
  return JSON.stringify(normalizeEmptyObject(val));
}

module.exports = {
  resolveLang,
  escapeHtml,
  createColorizer,
  readJsonFile,
  writeJsonFile,
  deepClone,
  levenshteinDistance,
  computeNameSimilarity,
  findBestNodeMatch,
  truncateText,
  normalizeEmptyObject,
  canonicalJson,
};
