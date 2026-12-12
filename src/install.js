'use strict';
// `mergen-gate install claude-code`: wraps the stdio MCP servers in your Claude config and adds the
// PreToolUse hook for built-in tools. Dry run by default; --apply writes, always with a .mergen-gate.bak backup.
const fs = require('fs');
const os = require('os');
const path = require('path');

const MARK = 'mergen-gate';
const HOOK_MATCHER = 'Bash|Write|Edit|MultiEdit|NotebookEdit';
const HOOK_CMD = 'npx -y mergen-gate hook';

const readJson = f => { try { return { data: JSON.parse(fs.readFileSync(f, 'utf8')), exists: true }; } catch (e) { return { data: {}, exists: fs.existsSync(f), error: e.code === 'ENOENT' ? null : e.message }; } };
const isWrapped = s => JSON.stringify(s || {}).includes(MARK);

function wrapServer(s) {
  const inner = [s.command, ...(s.args || [])];
  const args = ['-y', MARK, '--shared', '--', ...inner];
  return process.platform === 'win32' ? { ...s, command: 'cmd', args: ['/c', 'npx', ...args] } : { ...s, command: 'npx', args };
}
function unwrapServer(s) {
  const a = s.args || []; const i = a.indexOf('--');
  const inner = i >= 0 ? a.slice(i + 1) : null;
  if (!inner || !inner.length) return s;
  const { command, args, ...rest } = s;
  return { ...rest, command: inner[0], args: inner.slice(1) };
}

function targets({ home, cwd }) {
  const desktop = process.platform === 'win32' ? path.join(home === os.homedir() && process.env.APPDATA ? process.env.APPDATA : path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')
    : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
      : path.join(home, '.config', 'Claude', 'claude_desktop_config.json');
  return {
    settings: path.join(home, '.claude', 'settings.json'),
    mcpFiles: [path.join(home, '.claude.json'), path.join(cwd, '.mcp.json'), desktop],
  };
}

// Returns { files: [{ path, before, after, notes }] }. Nothing is written.
function plan({ home = os.homedir(), cwd = process.cwd(), only = 'all', undo = false } = {}) {
  const t = targets({ home, cwd }); const files = [];
  if (only === 'all' || only === 'hook') {
    const { data, exists } = readJson(t.settings); const before = JSON.stringify(data);
    const hooks = data.hooks = data.hooks || {}; const list = hooks.PreToolUse = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : [];
    const has = list.some(e => JSON.stringify(e).includes(MARK + ' hook'));
    const notes = [];
    if (undo) {
      if (has) { hooks.PreToolUse = list.filter(e => !JSON.stringify(e).includes(MARK + ' hook')); if (!hooks.PreToolUse.length) delete hooks.PreToolUse; if (!Object.keys(hooks).length) delete data.hooks; notes.push('remove the Mergen Gate hook'); }
    } else if (!has) { list.push({ matcher: HOOK_MATCHER, hooks: [{ type: 'command', command: HOOK_CMD, timeout: 600 }] }); notes.push(`add a PreToolUse hook for ${HOOK_MATCHER}`); }
    if (notes.length) files.push({ path: t.settings, before: exists ? before : null, after: JSON.stringify(data), data, notes });
  }
  if (only === 'all' || only === 'mcp') {
    for (const f of t.mcpFiles) {
      const { data, exists, error } = readJson(f); if (!exists) continue;
      if (error) { files.push({ path: f, notes: [`skipped: cannot parse (${error})`], skip: true }); continue; }
      const servers = data.mcpServers; if (!servers || typeof servers !== 'object') continue;
      const before = JSON.stringify(data); const notes = [];
      for (const [name, s] of Object.entries(servers)) {
        if (!s || typeof s !== 'object') continue;
        if (undo) { if (isWrapped(s)) { servers[name] = unwrapServer(s); notes.push(`unwrap "${name}"`); } continue; }
        if (isWrapped(s)) continue;
        if (s.url || s.type === 'http' || s.type === 'sse') { notes.push(`skip "${name}": remote server, run \`mergen-gate http ${s.url || '<url>'}\` and point the client at it`); continue; }
        if (!s.command) continue;
        servers[name] = wrapServer(s); notes.push(`wrap "${name}"`);
      }
      const changed = JSON.stringify(data) !== before;
      if (notes.length) files.push({ path: f, before, after: JSON.stringify(data), data, notes, skip: !changed });
    }
  }
  return { files };
}

function apply(p) {
  const written = [];
  for (const f of p.files) {
    if (f.skip || !f.data) continue;
    if (fs.existsSync(f.path)) fs.copyFileSync(f.path, f.path + '.mergen-gate.bak');
    fs.mkdirSync(path.dirname(f.path), { recursive: true });
    fs.writeFileSync(f.path, JSON.stringify(f.data, null, 2) + '\n');
    written.push(f.path);
  }
  return written;
}

module.exports = { plan, apply, wrapServer, unwrapServer, HOOK_MATCHER };
