'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { resolveLang } = require('./utils/helpers');

const CONFIG_FILENAME = '.n8n-xrayrc.json';
const VALID_RULE_SEVERITIES = new Set(['off', 'warn', 'warning', 'error']);

function defaultConfig() {
  return {
    configPath: null,
    lang: undefined,
    strict: undefined,
    rules: {},
    ignore: [],
    customSecrets: [],
    allowlist: [],
  };
}

function normalizeRuleSeverity(val) {
  if (val === undefined || val === null) return undefined;
  const s = String(val).trim().toLowerCase();
  if (!VALID_RULE_SEVERITIES.has(s)) return undefined;
  if (s === 'warning') return 'warn';
  return s;
}

function normalizeConfigObject(raw, configPath = null) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaultConfig();
  }

  const rules = {};
  if (raw.rules && typeof raw.rules === 'object' && !Array.isArray(raw.rules)) {
    for (const [k, v] of Object.entries(raw.rules)) {
      const norm = normalizeRuleSeverity(v);
      if (norm) {
        rules[k.trim().toUpperCase()] = norm;
      }
    }
  }

  const ignore = Array.isArray(raw.ignore)
    ? raw.ignore.filter((p) => typeof p === 'string' && p.trim().length > 0).map((p) => p.trim())
    : [];

  const customSecrets = Array.isArray(raw.customSecrets)
    ? raw.customSecrets
        .filter((item) => item && typeof item.pattern === 'string' && item.pattern.length > 0)
        .map((item, idx) => ({
          name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : `Custom Secret #${idx + 1}`,
          pattern: item.pattern,
          flags: typeof item.flags === 'string' ? item.flags : 'g',
        }))
    : [];

  const allowlist = Array.isArray(raw.allowlist)
    ? raw.allowlist
        .filter((item) => (typeof item === 'string' && item.length > 0) || item instanceof RegExp)
    : [];

  return {
    configPath,
    lang: typeof raw.lang === 'string' && raw.lang.trim() ? resolveLang(raw.lang) : undefined,
    strict: typeof raw.strict === 'boolean' ? raw.strict : undefined,
    rules,
    ignore,
    customSecrets,
    allowlist,
  };
}

function compileCustomSecretRegex(entry) {
  if (!entry || typeof entry.pattern !== 'string') return null;
  const baseFlags = typeof entry.flags === 'string' ? entry.flags : 'g';
  const flags = baseFlags.includes('g') ? baseFlags : `${baseFlags}g`;
  try {
    return new RegExp(entry.pattern, flags);
  } catch {
    return null;
  }
}

/**
 * Checks if a matched secret string matches any allowlist entry (string or regex).
 */
function isAllowlistedValue(value, allowlist = []) {
  if (!Array.isArray(allowlist) || allowlist.length === 0) return false;
  const s = String(value ?? '');
  for (const entry of allowlist) {
    if (entry instanceof RegExp) {
      entry.lastIndex = 0;
      if (entry.test(s)) return true;
    } else if (typeof entry === 'string' && entry.length > 0) {
      if (entry.startsWith('/') && entry.lastIndexOf('/') > 0) {
        const lastSlash = entry.lastIndexOf('/');
        const pat = entry.slice(1, lastSlash);
        const flags = entry.slice(lastSlash + 1);
        try {
          if (new RegExp(pat, flags).test(s)) return true;
          continue;
        } catch {
          // fall back to literal match
        }
      }
      if (s === entry || s.includes(entry)) return true;
    }
  }
  return false;
}

/**
 * Converts a lightweight glob pattern (*, **, ?) into a RegExp for relative POSIX paths.
 */
function globToRegExp(globPattern) {
  const norm = String(globPattern || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .trim();

  let regexStr = '^';
  let i = 0;
  while (i < norm.length) {
    const ch = norm[i];
    if (ch === '*') {
      if (norm[i + 1] === '*') {
        if (norm[i + 2] === '/') {
          regexStr += '(?:.*/)?';
          i += 3;
        } else {
          regexStr += '.*';
          i += 2;
        }
      } else {
        regexStr += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      regexStr += '[^/]';
      i += 1;
    } else if ('.+^${}()|[]\\'.includes(ch)) {
      regexStr += '\\' + ch;
      i += 1;
    } else {
      regexStr += ch;
      i += 1;
    }
  }
  regexStr += '$';
  return new RegExp(regexStr);
}

function matchesIgnorePatterns(relativePath, ignorePatterns = []) {
  if (!Array.isArray(ignorePatterns) || ignorePatterns.length === 0) return false;
  const posixPath = String(relativePath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const baseName = path.posix.basename(posixPath);

  for (const rawPattern of ignorePatterns) {
    if (typeof rawPattern !== 'string' || !rawPattern.trim()) continue;
    const pat = rawPattern.replace(/\\/g, '/').replace(/^\.\//, '').trim();
    const re = globToRegExp(pat);
    if (re.test(posixPath)) return true;
    if (!pat.includes('/') && re.test(baseName)) return true;
    if (pat.endsWith('/**')) {
      const dirPrefix = pat.slice(0, -3);
      if (posixPath === dirPrefix || posixPath.startsWith(dirPrefix + '/')) return true;
    }
  }
  return false;
}

/**
 * Loads `.n8n-xrayrc.json` config from an explicit path, or walks upward from `startDir`
 * until encountering `.git` or filesystem root.
 */
function loadConfig(startDir = process.cwd(), explicitConfigPath = null, { lang } = {}) {
  const isEn = resolveLang(lang) === 'en';

  if (explicitConfigPath) {
    const resolvedExplicit = path.resolve(explicitConfigPath);
    if (!fs.existsSync(resolvedExplicit)) {
      throw new Error(
        isEn
          ? `Config file not found: ${explicitConfigPath}`
          : `配置文件不存在: ${explicitConfigPath}`
      );
    }
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(resolvedExplicit, 'utf8'));
    } catch (err) {
      throw new Error(
        isEn
          ? `Failed to parse config JSON (${explicitConfigPath}): ${err.message}`
          : `配置文件 JSON 解析失败 (${explicitConfigPath}): ${err.message}`
      );
    }
    return normalizeConfigObject(parsed, resolvedExplicit);
  }

  let current = path.resolve(startDir || process.cwd());
  try {
    if (fs.existsSync(current) && !fs.statSync(current).isDirectory()) {
      current = path.dirname(current);
    }
  } catch {
    return defaultConfig();
  }

  while (true) {
    const candidate = path.join(current, CONFIG_FILENAME);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      } catch (err) {
        throw new Error(
          isEn
            ? `Failed to parse config JSON (${candidate}): ${err.message}`
            : `配置文件 JSON 解析失败 (${candidate}): ${err.message}`
        );
      }
      return normalizeConfigObject(parsed, candidate);
    }

    const gitMarker = path.join(current, '.git');
    if (fs.existsSync(gitMarker)) {
      break;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return defaultConfig();
}

/**
 * Parses inline `@n8n-xray-ignore` directives from a node's `notes` field.
 * Returns `{ ignoreAll: boolean, ignoredRules: Set<string> }`.
 */
function parseNodeIgnoreDirectives(notes) {
  const result = {
    ignoreAll: false,
    ignoredRules: new Set(),
  };
  if (typeof notes !== 'string' || !notes.includes('@n8n-xray-ignore')) {
    return result;
  }

  const lines = notes.split(/\r?\n/);
  for (const line of lines) {
    const idx = line.toLowerCase().indexOf('@n8n-xray-ignore');
    if (idx === -1) continue;
    const after = line.slice(idx + '@n8n-xray-ignore'.length).trim();
    if (!after) {
      result.ignoreAll = true;
      return result;
    }
    const tokens = after
      .split(/[\s,;]+/)
      .map((t) => t.trim().toUpperCase())
      .filter(Boolean);
    if (tokens.length === 0 || tokens.includes('ALL') || tokens.includes('*')) {
      result.ignoreAll = true;
      return result;
    }
    for (const token of tokens) {
      if (/^[A-Z]+\d+$/.test(token)) {
        result.ignoredRules.add(token);
      }
    }
    // If `@n8n-xray-ignore` was followed only by prose words (no rule codes), ignore all
    if (result.ignoredRules.size === 0) {
      result.ignoreAll = true;
      return result;
    }
  }
  return result;
}

module.exports = {
  CONFIG_FILENAME,
  defaultConfig,
  normalizeConfigObject,
  compileCustomSecretRegex,
  isAllowlistedValue,
  globToRegExp,
  matchesIgnorePatterns,
  loadConfig,
  parseNodeIgnoreDirectives,
};
