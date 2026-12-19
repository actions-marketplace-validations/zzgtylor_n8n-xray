'use strict';

const vm = require('node:vm');

/**
 * Regex patterns for extracting node references across n8n expressions and Code scripts:
 * - $node["Node Name"] / $node['Node Name'] / $node[`Node Name`]
 * - $('Node Name') / $("Node Name") / $(`Node Name`)
 * - $items("Node Name") / $items('Node Name') / $items(`Node Name`)
 */
const NODE_REF_PATTERNS = [
  /\$node\[\s*(['"`])((?:\\.|(?!\1).)+)\1\s*\]/g,
  /\$\(\s*(['"`])((?:\\.|(?!\1).)+)\1\s*\)/g,
  /\$items\(\s*(['"`])((?:\\.|(?!\1).)+)\1(?:\s*,[^)]*)?\)/g,
];

const JS_REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'typeof',
  'void',
  'delete',
  'in',
  'of',
  'instanceof',
  'new',
  'yield',
  'await',
  'else',
  'do',
]);

/**
 * Safely strips JavaScript single-line (//...) and multi-line (/*...*\/) comments
 * using a character-level lexical state machine that preserves string literals ('', "", ``)
 * and RegExp literals (/.../) so URLs like "https://..." or regexes like /foo\/*bar/ are never corrupted.
 */
function stripJsComments(code) {
  if (typeof code !== 'string' || code.length === 0) return '';
  const len = code.length;
  let out = '';
  let i = 0;

  let lastSigChar = '';
  let lastWord = '';

  const isRegexAllowed = () => {
    if (!lastSigChar) return true;
    if ('(,=:[!&|?{};~^%+-*<>'.includes(lastSigChar)) return true;
    if (JS_REGEX_PREFIX_KEYWORDS.has(lastWord)) return true;
    return false;
  };

  while (i < len) {
    const ch = code[i];
    const next = code[i + 1];

    // 1. Single-line comment //
    if (ch === '/' && next === '/') {
      out += '  ';
      i += 2;
      while (i < len && code[i] !== '\n') {
        out += ' ';
        i++;
      }
      continue;
    }

    // 2. Block comment /* ... */
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < len && !(code[i] === '*' && code[i + 1] === '/')) {
        out += code[i] === '\n' ? '\n' : ' ';
        i++;
      }
      if (i < len) {
        out += '  ';
        i += 2;
      }
      continue;
    }

    // 3. Single or double quoted string
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += ch;
      i++;
      while (i < len) {
        const c = code[i];
        out += c;
        if (c === '\\' && i + 1 < len) {
          out += code[i + 1];
          i += 2;
          continue;
        }
        i++;
        if (c === quote) break;
      }
      lastSigChar = quote;
      lastWord = '';
      continue;
    }

    // 4. Template literal `...` (recursively strips comments inside ${ ... } expressions!)
    if (ch === '`') {
      out += '`';
      i++;
      while (i < len) {
        const c = code[i];
        if (c === '\\' && i + 1 < len) {
          out += c + code[i + 1];
          i += 2;
          continue;
        }
        if (c === '`') {
          out += '`';
          i++;
          break;
        }
        if (c === '$' && code[i + 1] === '{') {
          out += '${';
          i += 2;
          // Find matching '}' accounting for nested braces, strings, and comments
          let depth = 1;
          const exprStart = i;
          while (i < len && depth > 0) {
            const ec = code[i];
            const en = code[i + 1];
            if (ec === '/' && en === '/') {
              i += 2;
              while (i < len && code[i] !== '\n') i++;
              continue;
            }
            if (ec === '/' && en === '*') {
              i += 2;
              while (i < len && !(code[i] === '*' && code[i + 1] === '/')) i++;
              i += 2;
              continue;
            }
            if (ec === "'" || ec === '"' || ec === '`') {
              const q = ec;
              i++;
              while (i < len) {
                if (code[i] === '\\') {
                  i += 2;
                  continue;
                }
                if (code[i++] === q) break;
              }
              continue;
            }
            if (ec === '{') depth++;
            else if (ec === '}') depth--;
            if (depth > 0) i++;
          }
          const innerExpr = code.slice(exprStart, i);
          out += stripJsComments(innerExpr);
          if (i < len && code[i] === '}') {
            out += '}';
            i++;
          }
          continue;
        }
        out += c;
        i++;
      }
      lastSigChar = '`';
      lastWord = '';
      continue;
    }

    // 5. RegExp literal /.../flags
    if (ch === '/' && isRegexAllowed()) {
      out += ch;
      i++;
      let inCharClass = false;
      while (i < len) {
        const c = code[i];
        out += c;
        if (c === '\\' && i + 1 < len) {
          out += code[i + 1];
          i += 2;
          continue;
        }
        if (c === '[') inCharClass = true;
        else if (c === ']') inCharClass = false;
        else if (c === '/' && !inCharClass) {
          i++;
          while (i < len && /[a-z]/i.test(code[i])) {
            out += code[i];
            i++;
          }
          break;
        } else if (c === '\n') {
          i++;
          break;
        }
        i++;
      }
      lastSigChar = '/';
      lastWord = '';
      continue;
    }

    // 6. Identifiers / keywords tracking for regex disambiguation
    if (/[A-Za-z_$]/.test(ch)) {
      let word = '';
      while (i < len && /[A-Za-z0-9_$]/.test(code[i])) {
        word += code[i];
        out += code[i];
        i++;
      }
      lastWord = word;
      lastSigChar = word[word.length - 1];
      continue;
    }

    out += ch;
    if (!/\s/.test(ch)) {
      lastSigChar = ch;
      lastWord = '';
    }
    i++;
  }

  return out;
}

/**
 * Safely strips Python #... comments while preserving single, double, and triple-quoted strings.
 */
function stripPythonComments(code) {
  if (typeof code !== 'string' || code.length === 0) return '';
  const len = code.length;
  let out = '';
  let i = 0;

  while (i < len) {
    const ch = code[i];
    if ((ch === "'" || ch === '"') && code[i + 1] === ch && code[i + 2] === ch) {
      const triple = ch + ch + ch;
      out += triple;
      i += 3;
      while (i < len) {
        if (code[i] === '\\' && i + 1 < len) {
          out += code[i] + code[i + 1];
          i += 2;
          continue;
        }
        if (code.slice(i, i + 3) === triple) {
          out += triple;
          i += 3;
          break;
        }
        out += code[i++];
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      const q = ch;
      out += q;
      i++;
      while (i < len) {
        if (code[i] === '\\' && i + 1 < len) {
          out += code[i] + code[i + 1];
          i += 2;
          continue;
        }
        const c = code[i++];
        out += c;
        if (c === q) break;
      }
      continue;
    }
    if (ch === '#') {
      while (i < len && code[i] !== '\n') {
        out += ' ';
        i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function unescapeStringLiteral(str) {
  return str.replace(/\\(['"`\\])/g, '$1');
}

function extractReferencesFromString(str, paramPath = '') {
  if (typeof str !== 'string' || str.length === 0) return [];

  let targetText = str;
  if (/(?:^|\.)(?:jsCode|functionCode)$/.test(paramPath)) {
    targetText = stripJsComments(str);
  } else if (/(?:^|\.)pythonCode$/.test(paramPath)) {
    targetText = stripPythonComments(str);
  } else if (str.includes('{{') && str.includes('}}')) {
    // Strip JS comments inside {{ ... }} expression blocks only
    const { segments } = parseTemplateSegments(str);
    targetText = segments
      .map((seg) => (seg.type === 'expr' ? `{{ ${stripJsComments(seg.value)} }}` : seg.value))
      .join('');
  }

  const results = [];
  for (const regex of NODE_REF_PATTERNS) {
    regex.lastIndex = 0;
    let match;
    while ((match = regex.exec(targetText)) !== null) {
      const refNodeName = unescapeStringLiteral(match[2]);
      results.push({
        refNodeName,
        rawMatch: match[0],
        paramPath,
      });
    }
  }
  return results;
}

function extractNodeReferencesFromParameters(value, currentPath = 'parameters') {
  const refs = [];
  if (typeof value === 'string') {
    refs.push(...extractReferencesFromString(value, currentPath));
  } else if (Array.isArray(value)) {
    value.forEach((item, idx) => {
      refs.push(...extractNodeReferencesFromParameters(item, `${currentPath}[${idx}]`));
    });
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      refs.push(...extractNodeReferencesFromParameters(v, `${currentPath}.${k}`));
    }
  }
  return refs;
}

/**
 * Extracts {{ ... }} blocks from an n8n parameter string.
 * Supports balanced braces inside JS objects within {{ ... }}.
 */
function parseTemplateSegments(rawStr) {
  const str = rawStr.startsWith('=') ? rawStr.slice(1) : rawStr;
  const segments = [];
  let cursor = 0;

  while (cursor < str.length) {
    const start = str.indexOf('{{', cursor);
    if (start === -1) {
      if (cursor < str.length) {
        segments.push({ type: 'text', value: str.slice(cursor) });
      }
      break;
    }
    if (start > cursor) {
      segments.push({ type: 'text', value: str.slice(cursor, start) });
    }

    let i = start + 2;
    let braceDepth = 0;
    let quote = null;
    let foundEnd = -1;

    while (i < str.length) {
      const ch = str[i];
      if (quote) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === quote) {
          quote = null;
        }
        i++;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
        i++;
        continue;
      }
      if (ch === '{') {
        braceDepth++;
        i++;
        continue;
      }
      if (ch === '}') {
        if (braceDepth === 0 && str[i + 1] === '}') {
          foundEnd = i;
          break;
        }
        if (braceDepth > 0) braceDepth--;
        i++;
        continue;
      }
      i++;
    }

    if (foundEnd === -1) {
      segments.push({ type: 'text', value: str.slice(start) });
      break;
    }

    const expr = str.slice(start + 2, foundEnd).trim();
    segments.push({ type: 'expr', value: expr });
    cursor = foundEnd + 2;
  }

  return {
    isExpressionPrefixed: rawStr.startsWith('='),
    segments,
  };
}

function normalizeItems(rawItems) {
  if (!rawItems) return [];
  const arr = Array.isArray(rawItems) ? rawItems : [rawItems];
  return arr.map((entry) => {
    if (entry && typeof entry === 'object' && 'json' in entry && typeof entry.json === 'object' && entry.json !== null) {
      return { json: entry.json, ...(entry.pairedItem ? { pairedItem: entry.pairedItem } : {}) };
    }
    return { json: entry && typeof entry === 'object' ? entry : { value: entry } };
  });
}

/**
 * Zero-dependency Luxon-compatible DateTime implementation anchored to deterministic replay `nowIso`.
 */
class SandboxDateTime {
  constructor(ms) {
    this._ms = Number.isFinite(ms) ? ms : NaN;
  }

  get isValid() {
    return Number.isFinite(this._ms);
  }

  get _date() {
    return new Date(this._ms);
  }

  get year() {
    return this._date.getUTCFullYear();
  }

  get month() {
    return this._date.getUTCMonth() + 1;
  }

  get day() {
    return this._date.getUTCDate();
  }

  get hour() {
    return this._date.getUTCHours();
  }

  get minute() {
    return this._date.getUTCMinutes();
  }

  get second() {
    return this._date.getUTCSeconds();
  }

  get millisecond() {
    return this._date.getUTCMilliseconds();
  }

  get weekday() {
    const d = this._date.getUTCDay();
    return d === 0 ? 7 : d;
  }

  plus(dur = {}) {
    return this._shift(dur, 1);
  }

  minus(dur = {}) {
    return this._shift(dur, -1);
  }

  _shift(dur, sign) {
    if (typeof dur === 'number') {
      return new SandboxDateTime(this._ms + sign * dur);
    }
    const d = new Date(this._ms);
    const years = (dur.years ?? dur.year ?? 0) * sign;
    const quarters = (dur.quarters ?? dur.quarter ?? 0) * sign;
    const months = ((dur.months ?? dur.month ?? 0) + quarters * 3) * sign / (sign || 1) * sign;
    if (years) d.setUTCFullYear(d.getUTCFullYear() + years);
    if (dur.months || dur.month || dur.quarters || dur.quarter) {
      const mDelta = ((dur.months ?? dur.month ?? 0) + (dur.quarters ?? dur.quarter ?? 0) * 3) * sign;
      d.setUTCMonth(d.getUTCMonth() + mDelta);
    }
    const msDelta =
      ((dur.weeks ?? dur.week ?? 0) * 7 * 86400000 +
        (dur.days ?? dur.day ?? 0) * 86400000 +
        (dur.hours ?? dur.hour ?? 0) * 3600000 +
        (dur.minutes ?? dur.minute ?? 0) * 60000 +
        (dur.seconds ?? dur.second ?? 0) * 1000 +
        (dur.milliseconds ?? dur.millisecond ?? 0)) *
      sign;
    return new SandboxDateTime(d.getTime() + msDelta);
  }

  set(values = {}) {
    const d = new Date(this._ms);
    if (values.year !== undefined) d.setUTCFullYear(values.year);
    if (values.month !== undefined) d.setUTCMonth(values.month - 1);
    if (values.day !== undefined) d.setUTCDate(values.day);
    if (values.hour !== undefined) d.setUTCHours(values.hour);
    if (values.minute !== undefined) d.setUTCMinutes(values.minute);
    if (values.second !== undefined) d.setUTCSeconds(values.second);
    if (values.millisecond !== undefined) d.setUTCMilliseconds(values.millisecond);
    return new SandboxDateTime(d.getTime());
  }

  startOf(unit = 'day') {
    const u = String(unit).toLowerCase().replace(/s$/, '');
    const d = new Date(this._ms);
    if (u === 'year') {
      return new SandboxDateTime(Date.UTC(d.getUTCFullYear(), 0, 1, 0, 0, 0, 0));
    }
    if (u === 'month') {
      return new SandboxDateTime(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 0, 0, 0, 0));
    }
    if (u === 'week') {
      const dayOfWeek = d.getUTCDay() === 0 ? 6 : d.getUTCDay() - 1;
      return new SandboxDateTime(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dayOfWeek, 0, 0, 0, 0));
    }
    if (u === 'day') {
      return new SandboxDateTime(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0));
    }
    if (u === 'hour') {
      return new SandboxDateTime(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), 0, 0, 0));
    }
    if (u === 'minute') {
      return new SandboxDateTime(
        Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), 0, 0)
      );
    }
    if (u === 'second') {
      return new SandboxDateTime(
        Date.UTC(
          d.getUTCFullYear(),
          d.getUTCMonth(),
          d.getUTCDate(),
          d.getUTCHours(),
          d.getUTCMinutes(),
          d.getUTCSeconds(),
          0
        )
      );
    }
    return new SandboxDateTime(this._ms);
  }

  endOf(unit = 'day') {
    const u = String(unit).toLowerCase().replace(/s$/, '');
    if (u === 'year') return this.startOf('year').plus({ years: 1 }).minus({ milliseconds: 1 });
    if (u === 'month') return this.startOf('month').plus({ months: 1 }).minus({ milliseconds: 1 });
    if (u === 'week') return this.startOf('week').plus({ weeks: 1 }).minus({ milliseconds: 1 });
    if (u === 'day') return this.startOf('day').plus({ days: 1 }).minus({ milliseconds: 1 });
    if (u === 'hour') return this.startOf('hour').plus({ hours: 1 }).minus({ milliseconds: 1 });
    if (u === 'minute') return this.startOf('minute').plus({ minutes: 1 }).minus({ milliseconds: 1 });
    if (u === 'second') return this.startOf('second').plus({ seconds: 1 }).minus({ milliseconds: 1 });
    return new SandboxDateTime(this._ms);
  }

  diff(other, unit = 'milliseconds') {
    const otherMs = other instanceof SandboxDateTime ? other._ms : Number(other);
    const diffMs = this._ms - otherMs;
    const convert = (u) => {
      const norm = String(u || 'milliseconds').toLowerCase().replace(/s$/, '');
      if (norm === 'day') return diffMs / 86400000;
      if (norm === 'hour') return diffMs / 3600000;
      if (norm === 'minute') return diffMs / 60000;
      if (norm === 'second') return diffMs / 1000;
      return diffMs;
    };
    const primary = convert(unit);
    return {
      milliseconds: diffMs,
      seconds: diffMs / 1000,
      minutes: diffMs / 60000,
      hours: diffMs / 3600000,
      days: diffMs / 86400000,
      as: convert,
      toObject: () => ({ [Array.isArray(unit) ? unit[0] : unit]: primary }),
      valueOf: () => diffMs,
    };
  }

  toISO() {
    return this.isValid ? this._date.toISOString() : null;
  }

  toISODate() {
    return this.isValid ? this._date.toISOString().slice(0, 10) : null;
  }

  toMillis() {
    return this._ms;
  }

  toSeconds() {
    return this._ms / 1000;
  }

  toUnixInteger() {
    return Math.floor(this._ms / 1000);
  }

  toJSDate() {
    return new Date(this._ms);
  }

  toFormat(fmt) {
    if (!this.isValid) return 'Invalid DateTime';
    const d = this._date;
    const yyyy = String(d.getUTCFullYear());
    const yy = yyyy.slice(-2);
    const MM = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const HH = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    const ss = String(d.getUTCSeconds()).padStart(2, '0');
    const SSS = String(d.getUTCMilliseconds()).padStart(3, '0');
    if (!fmt) return this.toISO();
    return String(fmt)
      .replace(/yyyy/g, yyyy)
      .replace(/yy/g, yy)
      .replace(/MM/g, MM)
      .replace(/dd/g, dd)
      .replace(/HH/g, HH)
      .replace(/mm/g, mm)
      .replace(/ss/g, ss)
      .replace(/SSS/g, SSS);
  }

  toJSON() {
    return this.toISO();
  }

  toString() {
    return this.toISO() || 'Invalid DateTime';
  }

  valueOf() {
    return this._ms;
  }
}

function createDateTimeNamespace(fixedIso) {
  const baseMs = fixedIso ? Date.parse(fixedIso) : Date.now();
  return {
    now: () => new SandboxDateTime(baseMs),
    local: (...args) =>
      args.length === 0
        ? new SandboxDateTime(baseMs)
        : new SandboxDateTime(
            Date.UTC(args[0], (args[1] || 1) - 1, args[2] || 1, args[3] || 0, args[4] || 0, args[5] || 0, args[6] || 0)
          ),
    utc: (...args) =>
      args.length === 0
        ? new SandboxDateTime(baseMs)
        : new SandboxDateTime(
            Date.UTC(args[0], (args[1] || 1) - 1, args[2] || 1, args[3] || 0, args[4] || 0, args[5] || 0, args[6] || 0)
          ),
    fromISO: (str) => new SandboxDateTime(Date.parse(str)),
    fromMillis: (ms) => new SandboxDateTime(Number(ms)),
    fromSeconds: (sec) => new SandboxDateTime(Number(sec) * 1000),
    fromJSDate: (d) => new SandboxDateTime(d instanceof Date ? d.getTime() : Date.parse(d)),
    isDateTime: (o) => o instanceof SandboxDateTime,
  };
}

/**
 * Lightweight zero-dependency JMESPath subset evaluator for n8n `$jmespath(data, query)`.
 * Supports dot paths (`a.b.c`), indices (`items[0]`, `items[-1]`), wildcard projections (`items[*].name`),
 * slices (`items[0:2]`), basic filters (`items[?score > `0.8`].name`), and `length(@)`.
 */
function evaluateJmespath(data, query) {
  if (typeof query !== 'string' || !query.trim()) return data;
  const q = query.trim();
  if (q === '@') return data;

  const lenMatch = /^length\((.+)\)$/.exec(q);
  if (lenMatch) {
    const inner = evaluateJmespath(data, lenMatch[1]);
    if (Array.isArray(inner) || typeof inner === 'string') return inner.length;
    if (inner && typeof inner === 'object') return Object.keys(inner).length;
    return 0;
  }

  // Split top-level dot segments while respecting [...] brackets
  const tokens = [];
  let buf = '';
  let bracketDepth = 0;
  for (let i = 0; i < q.length; i++) {
    const ch = q[i];
    if (ch === '[') {
      if (bracketDepth === 0 && buf) {
        tokens.push({ kind: 'prop', key: buf });
        buf = '';
      }
      bracketDepth++;
      buf += ch;
    } else if (ch === ']') {
      bracketDepth--;
      buf += ch;
      if (bracketDepth === 0) {
        tokens.push({ kind: 'bracket', expr: buf.slice(1, -1).trim() });
        buf = '';
      }
    } else if (ch === '.' && bracketDepth === 0) {
      if (buf) {
        tokens.push({ kind: 'prop', key: buf });
        buf = '';
      }
    } else {
      buf += ch;
    }
  }
  if (buf) tokens.push({ kind: 'prop', key: buf });

  function applyTokens(curr, idx) {
    if (curr === undefined || curr === null || idx >= tokens.length) return curr;
    const tok = tokens[idx];

    if (tok.kind === 'prop') {
      const key = tok.key.replace(/^["']|["']$/g, '');
      if (Array.isArray(curr)) return undefined;
      return applyTokens(curr[key], idx + 1);
    }

    const expr = tok.expr;
    // Wildcard projection [*]
    if (expr === '*') {
      if (!Array.isArray(curr)) return undefined;
      return curr
        .map((el) => applyTokens(el, idx + 1))
        .filter((v) => v !== undefined);
    }

    // Filter [?field op value]
    if (expr.startsWith('?')) {
      if (!Array.isArray(curr)) return undefined;
      const condStr = expr.slice(1).trim();
      const m = /^([A-Za-z0-9_.]+)\s*(==|!=|>=|<=|>|<)\s*(.+)$/.exec(condStr);
      let filtered = curr;
      if (m) {
        const [, lhsPath, op, rawRhs] = m;
        let rhs = rawRhs.trim().replace(/^`|`$/g, '');
        if (rhs === 'true') rhs = true;
        else if (rhs === 'false') rhs = false;
        else if (rhs === 'null') rhs = null;
        else if (/^-?\d+(?:\.\d+)?$/.test(rhs)) rhs = Number(rhs);
        else rhs = rhs.replace(/^['"]|['"]$/g, '');

        filtered = curr.filter((item) => {
          const lhs = evaluateJmespath(item, lhsPath);
          if (op === '==') return lhs === rhs;
          if (op === '!=') return lhs !== rhs;
          if (op === '>') return Number(lhs) > Number(rhs);
          if (op === '>=') return Number(lhs) >= Number(rhs);
          if (op === '<') return Number(lhs) < Number(rhs);
          if (op === '<=') return Number(lhs) <= Number(rhs);
          return false;
        });
      } else {
        filtered = curr.filter((item) => Boolean(evaluateJmespath(item, condStr)));
      }
      if (idx + 1 >= tokens.length) return filtered;
      return filtered.map((el) => applyTokens(el, idx + 1)).filter((v) => v !== undefined);
    }

    // Slice [start:end]
    if (expr.includes(':')) {
      if (!Array.isArray(curr)) return undefined;
      const [sStr, eStr] = expr.split(':');
      const start = sStr ? Number(sStr) : 0;
      const end = eStr ? Number(eStr) : curr.length;
      const sliced = curr.slice(start, end);
      if (idx + 1 >= tokens.length) return sliced;
      return sliced.map((el) => applyTokens(el, idx + 1)).filter((v) => v !== undefined);
    }

    // Numeric index [0], [-1]
    if (/^-?\d+$/.test(expr)) {
      if (!Array.isArray(curr)) return undefined;
      const n = Number(expr);
      const picked = n < 0 ? curr[curr.length + n] : curr[n];
      return applyTokens(picked, idx + 1);
    }

    return undefined;
  }

  return applyTokens(data, 0);
}

/**
 * Creates a sandboxed n8n runtime context object for node:vm expression and Code node execution.
 */
function buildN8nSandboxGlobals({
  currentItem = { json: {} },
  inputItems = [],
  itemIndex = 0,
  nodeOutputs = new Map(),
  nodeContexts = new Map(),
  staticDataStore = { global: {} },
  currentNodeName = 'Code',
  env = {},
  nowIso,
  extraGlobals = {},
}) {
  const normalizedInputs = normalizeItems(inputItems.length > 0 ? inputItems : [currentItem]);
  const activeItem = normalizedInputs[itemIndex] || normalizeItems([currentItem])[0] || { json: {} };

  const getNodeItems = (nodeName) => {
    if (!nodeOutputs.has(nodeName)) {
      throw new Error(`节点 "${nodeName}" 尚未执行或未在 mock.nodeOutputs 中提供快照数据`);
    }
    return normalizeItems(nodeOutputs.get(nodeName));
  };

  const getNodeContext = (nodeName) => {
    if (!nodeContexts.has(nodeName)) {
      nodeContexts.set(nodeName, {});
    }
    return nodeContexts.get(nodeName);
  };

  const $node = new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop !== 'string') return undefined;
        const ctx = getNodeContext(prop);
        const items = nodeOutputs.has(prop) ? getNodeItems(prop) : [];
        const picked = items[itemIndex] || items[0] || { json: {} };
        return {
          json: picked.json,
          data: picked.json,
          context: ctx,
        };
      },
    }
  );

  const $ = (nodeName) => {
    const items = getNodeItems(nodeName);
    const picked = items[itemIndex] || items[0] || { json: {} };
    return {
      item: picked,
      first: () => items[0] || { json: {} },
      last: () => items[items.length - 1] || { json: {} },
      all: () => items,
      context: getNodeContext(nodeName),
    };
  };

  const $items = (nodeName) => {
    if (!nodeName) return normalizedInputs;
    return getNodeItems(nodeName);
  };

  const $input = {
    item: activeItem,
    first: () => normalizedInputs[0] || { json: {} },
    last: () => normalizedInputs[normalizedInputs.length - 1] || { json: {} },
    all: () => normalizedInputs,
  };

  const $getWorkflowStaticData = (type = 'global') => {
    const key = type === 'node' ? `node:${currentNodeName}` : 'global';
    if (!staticDataStore[key] || typeof staticDataStore[key] !== 'object') {
      staticDataStore[key] = {};
    }
    return staticDataStore[key];
  };

  const DateTime = createDateTimeNamespace(nowIso);
  const nowInstance = DateTime.now();
  const todayInstance = nowInstance.startOf('day');

  return {
    $json: activeItem.json,
    $binary: activeItem.binary || {},
    $itemIndex: itemIndex,
    $runIndex: 0,
    $env: Object.freeze({ ...env }),
    $node,
    $,
    $items,
    $input,
    $now: nowInstance,
    $today: todayInstance,
    DateTime,
    $getWorkflowStaticData,
    $jmespath: evaluateJmespath,
    JSON,
    Math,
    Date,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    TypeError,
    RangeError,
    URIError,
    Map,
    Set,
    Promise,
    queueMicrotask,
    setTimeout,
    clearTimeout,
    TextEncoder,
    TextDecoder,
    structuredClone,
    atob: typeof atob === 'function' ? atob : (b64) => Buffer.from(String(b64), 'base64').toString('binary'),
    btoa: typeof btoa === 'function' ? btoa : (bin) => Buffer.from(String(bin), 'binary').toString('base64'),
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
    encodeURI,
    decodeURI,
    Buffer,
    URL,
    URLSearchParams,
    ...extraGlobals,
  };
}

function evaluateSingleExpression(exprCode, sandboxContext) {
  const script = new vm.Script(`(${exprCode})`, { filename: 'n8n-expression.js' });
  return script.runInContext(sandboxContext, { timeout: 1500 });
}

/**
 * Evaluates an n8n string parameter (either `={{ expr }}`, `=Hello {{ name }}`, or `Hello {{ name }}`).
 */
function evaluateStringParameter(rawStr, runtimeOpts) {
  if (typeof rawStr !== 'string') return rawStr;
  const hasMustache = rawStr.includes('{{') && rawStr.includes('}}');
  const isPrefixed = rawStr.startsWith('=');

  if (!isPrefixed && !hasMustache) {
    return rawStr;
  }
  if (isPrefixed && !hasMustache) {
    return rawStr.slice(1);
  }

  const { segments } = parseTemplateSegments(rawStr);
  if (segments.length === 0) return '';

  const globals = buildN8nSandboxGlobals(runtimeOpts);
  const vmContext = vm.createContext(globals);

  const nonEmptySegments = segments.filter((s) => !(s.type === 'text' && s.value.trim() === ''));
  if (
    nonEmptySegments.length === 1 &&
    nonEmptySegments[0].type === 'expr' &&
    segments.every((s) => s.type === 'expr' || s.value.trim() === '')
  ) {
    return evaluateSingleExpression(nonEmptySegments[0].value, vmContext);
  }

  let output = '';
  for (const seg of segments) {
    if (seg.type === 'text') {
      output += seg.value;
    } else {
      const val = evaluateSingleExpression(seg.value, vmContext);
      if (val === undefined || val === null) {
        output += '';
      } else if (val instanceof SandboxDateTime) {
        output += val.toISO();
      } else if (typeof val === 'object') {
        output += JSON.stringify(val);
      } else {
        output += String(val);
      }
    }
  }
  return output;
}

function evaluateParametersDeep(value, runtimeOpts) {
  if (typeof value === 'string') {
    return evaluateStringParameter(value, runtimeOpts);
  }
  if (Array.isArray(value)) {
    return value.map((item) => evaluateParametersDeep(item, runtimeOpts));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = evaluateParametersDeep(v, runtimeOpts);
    }
    return out;
  }
  return value;
}

module.exports = {
  stripJsComments,
  stripPythonComments,
  extractReferencesFromString,
  extractNodeReferencesFromParameters,
  parseTemplateSegments,
  normalizeItems,
  SandboxDateTime,
  createDateTimeNamespace,
  evaluateJmespath,
  buildN8nSandboxGlobals,
  evaluateStringParameter,
  evaluateParametersDeep,
};
