#!/usr/bin/env node
'use strict';
const os = require('os');
const path = require('path');
const { Gate } = require('../src/proxy');
const { startUi } = require('../src/server');

const HELP = `mergen-gate: an approval wall for AI agents (MCP, stdio)

Usage
  mergen-gate [options] -- <mcp-server-command> [args...]
  mergen-gate demo

Options
  --ask-all          ask for every tool call, even read-only ones
  --port <n>         fixed port for the approval page (default: random)
  --no-open          do not open the browser automatically
  --timeout <sec>    reject if nobody answers in time (default 180, 0 = wait forever)
  --log <file>       receipts file (default ~/.mergen-gate/receipts.jsonl)
  -h, --help         show this help

Example (Claude Code)
  claude mcp add files -- npx -y mergen-gate -- npx -y @modelcontextprotocol/server-filesystem ~/projects
`;

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === 'demo') { const { runDemo } = require('../src/demo'); return void (await runDemo()); }
  const dd = argv.indexOf('--');
  const own = dd === -1 ? argv : argv.slice(0, dd);
  const rest = dd === -1 ? [] : argv.slice(dd + 1);
  const val = f => { const i = own.indexOf(f); return i === -1 ? undefined : own[i + 1]; };
  if (own.includes('-h') || own.includes('--help') || !rest.length) { process.stderr.write(HELP); process.exit(rest.length ? 0 : 2); }

  const timeout = val('--timeout');
  const gate = new Gate({
    command: rest[0], args: rest.slice(1),
    mode: own.includes('--ask-all') ? 'ask-all' : 'smart',
    timeoutMs: timeout == null ? 180000 : Number(timeout) * 1000,
    logFile: val('--log') || path.join(os.homedir(), '.mergen-gate', 'receipts.jsonl'),
  });
  const ui = await startUi(gate, { port: Number(val('--port')) || 0, open: !own.includes('--no-open') });
  process.stderr.write(`mergen-gate: approval page ${ui.url}\n`);
  gate.on('exit', code => { ui.close(); process.exit(code); });
  gate.start();
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { gate.stop(); process.exit(0); });
}
main().catch(e => { process.stderr.write(`mergen-gate: ${e.message}\n`); process.exit(1); });
