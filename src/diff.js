'use strict';
// Shows what a write would change, so "Approve" is an informed decision.
// Read-only: it only reads the target file, never writes, and never reads obviously sensitive paths.
const fs = require('fs');
const os = require('os');
const path = require('path');

const SENSITIVE_PATH = /(^|[\\/])(\.env[^\\/]*|id_rsa[^\\/]*|id_ed25519[^\\/]*|[^\\/]*\.(pem|key|p12|pfx)|\.ssh|\.aws|\.npmrc|\.netrc)([\\/]|$)/i;
const PATH_KEYS = ['file_path', 'path', 'filepath', 'filename', 'file', 'target', 'destination', 'dest', 'source'];
const CONTENT_KEYS = ['content', 'text', 'new_content', 'file_text', 'contents'];
const MAX_FILE = 512 * 1024;
const MAX_LINES = 160;

const pathsOf = args => {
  const out = [];
  if (args && typeof args === 'object') for (const k of PATH_KEYS) if (typeof args[k] === 'string' && args[k]) out.push(args[k]);
  return out;
};
const expand = (p, cwd) => path.resolve(cwd || process.cwd(), p.replace(/^~(?=$|[\\/])/, os.homedir()));

function lineDiff(oldText, newText) {
  const a = oldText.split(/\r?\n/), b = newText.split(/\r?\n/);
  const n = a.length, m = b.length;
  if (n * m > 4e6) return [`(large change: ${n} → ${m} lines; diff not shown)`];
  const w = m + 1, dp = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
  const ops = []; let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push([' ', a[i]]); i++; j++; }
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) { ops.push(['-', a[i]]); i++; }
    else { ops.push(['+', b[j]]); j++; }
  }
  while (i < n) ops.push(['-', a[i++]]);
  while (j < m) ops.push(['+', b[j++]]);
  if (!ops.some(o => o[0] !== ' ')) return ['(no changes)'];
  const keep = new Array(ops.length).fill(false);
  ops.forEach((o, k) => { if (o[0] !== ' ') for (let d = -2; d <= 2; d++) if (k + d >= 0 && k + d < ops.length) keep[k + d] = true; });
  const out = []; let gap = false;
  ops.forEach((o, k) => { if (keep[k]) { out.push(o[0] + ' ' + o[1]); gap = false; } else if (!gap) { out.push('…'); gap = true; } });
  return out;
}

function blocks(oldS, newS) {
  return [...String(oldS).split(/\r?\n/).map(l => '- ' + l), ...String(newS).split(/\r?\n/).map(l => '+ ' + l)];
}

// Returns a string (one line per row, first char is ' ', '+', '-' or '…') or null if there is nothing to show.
function computeDiff(args, cwd) {
  if (!args || typeof args !== 'object') return null;
  const p = pathsOf(args)[0];
  let lines = null;
  const content = CONTENT_KEYS.map(k => args[k]).find(v => typeof v === 'string');
  if (p && SENSITIVE_PATH.test(p)) return '(contents hidden: sensitive path)';
  if (p && typeof content === 'string') {
    const abs = expand(p, cwd);
    let old = null;
    try { const st = fs.statSync(abs); if (st.isFile()) old = st.size <= MAX_FILE ? fs.readFileSync(abs, 'utf8') : undefined; } catch { /* does not exist yet */ }
    if (old === undefined) lines = ['(existing file is large; diff not shown)'];
    else if (old === null) lines = ['(new file)', ...content.split(/\r?\n/).map(l => '+ ' + l)];
    else lines = lineDiff(old, content);
  } else if (Array.isArray(args.edits)) {
    lines = args.edits.flatMap(e => {
      const o = e && (e.oldText ?? e.old_string ?? e.old_text), n = e && (e.newText ?? e.new_string ?? e.new_text);
      return o != null && n != null ? [...blocks(o, n), '…'] : [];
    });
  } else {
    const o = args.old_string ?? args.old_text ?? args.oldText, n = args.new_string ?? args.new_text ?? args.newText;
    if (o != null && n != null) lines = blocks(o, n);
  }
  if (!lines || !lines.length) return null;
  const extra = lines.length - MAX_LINES;
  return (extra > 0 ? [...lines.slice(0, MAX_LINES), `… ${extra} more lines`] : lines).join('\n');
}

module.exports = { computeDiff, lineDiff, pathsOf, expand, SENSITIVE_PATH };
