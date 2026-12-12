'use strict';
// Classifies a tool call by name, arguments and (optional) server annotations.
// Heuristic on purpose: when unsure, ask. Read-only calls pass; everything else waits for a human.

const tokens = name => String(name).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

const SETS = {
  delete: ['delete', 'remove', 'rm', 'rmdir', 'drop', 'destroy', 'truncate', 'wipe', 'purge', 'erase', 'kill', 'unlink'],
  exec: ['exec', 'execute', 'run', 'shell', 'bash', 'sh', 'cmd', 'command', 'eval', 'evaluate', 'spawn', 'terminal', 'powershell', 'script'],
  external: ['send', 'post', 'publish', 'email', 'mail', 'message', 'tweet', 'upload', 'deploy', 'pay', 'transfer', 'push', 'commit', 'invite', 'share', 'notify', 'sms', 'merge', 'reply', 'forward'],
  write: ['write', 'create', 'edit', 'update', 'move', 'rename', 'set', 'put', 'patch', 'append', 'save', 'mkdir', 'copy', 'install', 'add', 'insert', 'replace', 'modify', 'apply', 'chmod', 'reset', 'revert', 'rebase', 'checkout', 'clean', 'restore', 'stash', 'click', 'fill', 'fork', 'close', 'assign', 'label'],
  read: ['get', 'list', 'read', 'search', 'find', 'fetch', 'view', 'show', 'describe', 'query', 'stat', 'ls', 'cat', 'head', 'tail', 'status', 'info', 'check', 'count', 'inspect', 'lookup', 'resolve', 'tree', 'diff', 'ping', 'whoami', 'help',
    'log', 'glob', 'grep', 'open', 'navigate', 'goto', 'screenshot', 'snapshot', 'echo', 'time', 'now', 'date', 'convert', 'sequentialthinking', 'think', 'thinking', 'graph', 'nodes', 'tables', 'schema'],
};
const ORDER = ['delete', 'exec', 'external', 'write'];   // strictest first; the first hit wins

// Reading these brings text written by strangers into the agent's context (prompt-injection surface).
const UNTRUSTED = new Set(['fetch', 'browse', 'navigate', 'goto', 'web', 'http', 'https', 'url', 'scrape', 'crawl', 'page', 'email', 'emails', 'mail', 'message', 'messages', 'issue', 'issues', 'comment', 'comments', 'slack', 'thread', 'threads', 'pr', 'pull']);

const TITLES = {
  delete: 'Wants to delete something',
  exec: 'Wants to run a command',
  external: 'Wants to send or publish something',
  write: 'Wants to create or change something',
  unknown: "Wants to use a tool Mergen Gate can't classify",
  read: 'Wants to read something',
};

const FLAGS = [
  [/\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r|\brmdir\s+\/s|\bdel\s+\/[sq]|remove-item[^"]*-recurse/i, 'recursive delete command'],
  [/\bsudo\b/i, 'uses sudo'],
  [/\b(curl|wget)\b[^|"]*\|\s*(ba)?sh/i, 'pipes a download into a shell'],
  [/\.ssh|id_rsa|id_ed25519/i, 'touches SSH keys'],
  [/(^|[\\/\s"'])\.env\b/i, 'touches an .env file'],
  [/\bdrop\s+(table|database)\b|\btruncate\s+table\b/i, 'destructive SQL'],
  [/\bformat\s+[a-z]:|\bmkfs\./i, 'formats a disk'],
  [/\bgit\s+push\b[^"]*(--force|\s-f\b)/i, 'force push'],
];
const SQL_WRITE = /\b(insert\s+into|update\s+[\w."`]+\s+set|delete\s+from|alter\s+table|create\s+(table|index|database)|drop\s+\w+)\b/i;
const NET = /\b(curl|wget|nc|ncat|scp|sftp|ssh|ftp|rsync|invoke-webrequest|invoke-restmethod|iwr|irm)\b|https?:\/\//i;

function classify(name, args, info) {
  const t = tokens(name);
  let level = 'unknown';
  for (const lvl of ORDER) if (t.some(x => SETS[lvl].includes(x))) { level = lvl; break; }
  if (level === 'unknown' && t.some(x => SETS.read.includes(x))) level = 'read';
  const ann = (info && info.annotations) || {};
  if (level === 'unknown' && ann.readOnlyHint === true) level = 'read';
  let title = null;
  if (ann.destructiveHint === true) {
    if (level === 'write') title = 'Wants to overwrite or change something (the server marks this destructive)';
    else if (level === 'read' || level === 'unknown') level = 'delete';
  }
  let text = '';
  try { text = JSON.stringify(args || {}); } catch { text = ''; }
  if (level === 'read' && SQL_WRITE.test(text)) { level = 'write'; title = 'Wants to change data (the query writes)'; }
  const flags = FLAGS.filter(([rx]) => rx.test(text)).map(([, why]) => why);
  const critical = flags.length > 0;
  const untrusted = level === 'read' && t.some(x => UNTRUSTED.has(x));
  const privateRead = level === 'read' && !untrusted;
  const outbound = level === 'external' || (level === 'exec' && NET.test(text));
  return { level, flags, critical, title: title || TITLES[level], autoAllow: level === 'read' && !critical, untrusted, privateRead, outbound };
}

const SENSITIVE = /token|secret|passw|api[_-]?key|authorization|credential|private[_-]?key/i;
function redact(value, depth = 0) {
  if (depth > 6) return '[…]';
  if (typeof value === 'string') return value.length > 400 ? value.slice(0, 400) + `… (${value.length - 400} more chars)` : value;
  if (Array.isArray(value)) return value.slice(0, 50).map(v => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = SENSITIVE.test(k) ? '[hidden]' : redact(v, depth + 1);
    return out;
  }
  return value;
}

module.exports = { classify, redact, tokens };
