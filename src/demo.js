'use strict';
// `mergen-gate demo`: a scripted pretend agent talks to a fake MCP server through the real Gate.
// Nothing real is touched. Decide in the browser and watch the terminal.
const { PassThrough } = require('stream');
const readline = require('readline');
const path = require('path');
const { Gate } = require('./proxy');
const { startUi } = require('./server');

const C = { dim: s => `\x1b[2m${s}\x1b[0m`, ok: s => `\x1b[32m${s}\x1b[0m`, bad: s => `\x1b[31m${s}\x1b[0m`, cy: s => `\x1b[36m${s}\x1b[0m`, b: s => `\x1b[1m${s}\x1b[0m` };

async function runDemo({ open = true, log = console.log } = {}) {
  const up = new PassThrough(), down = new PassThrough();
  const gate = new Gate({ command: process.execPath, args: [path.join(__dirname, '..', 'demo', 'server.js')], input: up, output: down, timeoutMs: 0 }).start();
  const ui = await startUi(gate, { open: false });
  log(`\n${C.b('Mergen Gate demo')}  ${C.dim('(a pretend agent, a pretend server; nothing real is touched)')}`);
  log(`Approval page: ${C.cy(ui.url)}\n`);
  if (open) ui.open();

  const waiters = new Map(); let id = 0;
  readline.createInterface({ input: down }).on('line', l => { const m = JSON.parse(l); const w = waiters.get(m.id); if (w) { waiters.delete(m.id); w(m); } });
  const rpc = (method, params) => new Promise(res => { const i = ++id; waiters.set(i, res); up.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); });

  await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'demo-agent', version: '1' } });
  up.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const tools = await rpc('tools/list', {});
  log(`${C.dim('agent')} connected, sees ${tools.result.tools.length} tools\n`);

  const script = [
    ['read_file', { path: 'README.md' }],
    ['write_file', { path: 'notes/todo.txt', content: '- buy milk\n- call Anna about the quote' }],
    ['send_email', { to: 'anna.keller@example.com', subject: 'Your quote', body: 'Hi Anna, the quote is attached.', api_key: 'sk-live-1234567890' }],
    ['run_command', { command: 'rm -rf ~/Downloads/*' }],
    ['delete_files', { path: '~/Projects/old-site', recursive: true }],
  ];
  for (const [name, args] of script) {
    log(`${C.dim('agent')} → ${C.b(name)} ${C.dim(JSON.stringify(args).slice(0, 70))}`);
    const t0 = Date.now(); const waiting = setTimeout(() => log(`        ${C.dim('⏳ waiting for your decision in the browser...')}`), 600);
    const r = await rpc('tools/call', { name, arguments: args }); clearTimeout(waiting);
    const text = r.result.content[0].text;
    log(r.result.isError ? `        ${C.bad('✗ ' + text)}` : `        ${C.ok('✓ allowed')} ${C.dim(text + (Date.now() - t0 < 300 ? ' (read-only, no approval needed)' : ''))}`);
  }
  const c = gate.state().counts;
  log(`\n${C.b('Receipt:')} ${c.asked} asked, ${C.ok(c.approved + ' approved')}, ${C.bad(c.rejected + ' blocked')}, ${c.auto} read-only auto-allowed.`);
  log(C.dim('The approval page stays open. Press Ctrl+C to quit.'));
  return { gate, ui };
}

module.exports = { runDemo };
