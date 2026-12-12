'use strict';
// Claude Code PreToolUse hook: puts the same approval card in front of the agent's BUILT-IN tools
// (Bash, Write, Edit, ...), which MCP wrapping cannot see.
// Protocol: JSON on stdin {hook_event_name, tool_name, tool_input, session_id, cwd};
// answer on stdout {hookSpecificOutput:{hookEventName:"PreToolUse", permissionDecision:"allow|deny|ask", permissionDecisionReason}}.
// No output + exit 0 means "no opinion": Claude Code's normal permission flow applies.
const { ensureDaemon } = require('./daemon');

const readAll = stream => new Promise(resolve => { let b = ''; stream.setEncoding('utf8'); stream.on('data', c => b += c); stream.on('end', () => resolve(b)); });

async function runHook({ input = process.stdin, output = process.stdout, ensure = ensureDaemon } = {}) {
  let ev;
  try { ev = JSON.parse(await readAll(input)); } catch { return 0; }
  if (!ev || (ev.hook_event_name && ev.hook_event_name !== 'PreToolUse') || !ev.tool_name) return 0;
  const say = (permissionDecision, permissionDecisionReason) => output.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason } }) + '\n');
  let r;
  try {
    const info = await ensure();
    const res = await fetch(`http://127.0.0.1:${info.port}/api/ask?t=${info.token}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'hook', client: 'Claude Code', server: 'built-in tools', session: ev.session_id || 'claude', tool: ev.tool_name, args: ev.tool_input || {}, cwd: ev.cwd }),
    });
    if (!res.ok) throw new Error('daemon answered ' + res.status);
    r = await res.json();
  } catch (e) {
    say('ask', 'Mergen Gate could not be reached (' + e.message + '); falling back to Claude Code\'s own prompt.');
    return 0;
  }
  if (r.decision === 'auto') return 0;                       // plainly read-only: stay out of the way
  if (['approved', 'auto-remembered', 'auto-relaxed'].includes(r.decision)) say('allow', 'Approved in Mergen Gate');
  else say('deny', 'Blocked by Mergen Gate: ' + (r.why || r.decision));
  return 0;
}

module.exports = { runHook };
