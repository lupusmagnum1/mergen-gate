#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const { Gate } = require('../src/proxy');
const { startUi } = require('../src/server');
const { receiptsFile, pinsFile } = require('../src/home');

const HELP = `mergen-gate: an approval wall for AI agents

Usage
  mergen-gate [options] -- <mcp-server-command> [args...]   wrap a local (stdio) MCP server
  mergen-gate http <url> [--port n]                         wrap a remote MCP server (Streamable HTTP)
  mergen-gate install [claude-code] [--apply] [--undo]      wrap your Claude config + add the built-in-tools hook
  mergen-gate serve                                         run the shared approval page (one page for everything)
  mergen-gate hook                                          Claude Code PreToolUse hook (reads stdin)
  mergen-gate report [--since 24h] [--html file] [--json]   what did my agents do?
  mergen-gate bench                                         test the classifier against its labeled cases
  mergen-gate badge                                         print a README badge + integration snippets
  mergen-gate demo                                          scripted demo, nothing real is touched

Options
  --profile <p>      paranoid | balanced (default) | relaxed
  --ask-all          same as --profile paranoid
  --shared           send decisions to the shared page (mergen-gate serve), start it if needed
  --headless         never wait for a human: anything that is not read-only is denied (CI)
  --timeout <sec>    reject if nobody answers in time (default 180, 0 = wait forever)
  --repeat <n>       block the same changing call after n repeats in a minute (default 8)
  --max-writes <n>   block after n changing calls in one session
  --block-injection  refuse tool output that looks like a prompt injection (default: warn only)
  --pin-file <f>     where tool definitions are pinned (default ~/.mergen-gate/pins.json)
  --webhook <url>    POST every receipt to this URL
  --notify           desktop notification when something needs approval
  --lan              also listen on your private network so a phone can approve (token required)
  --port <n>         fixed port for the approval page
  --no-open          do not open the browser automatically
  --log <file>       receipts file (default ~/.mergen-gate/receipts.jsonl)
  -h, --help         show this help
`;

const out = s => process.stderr.write(s + '\n');
function phone(ui) {
  if (!ui.lanUrls.length) return;
  for (const u of ui.lanUrls) out(`  on your network (phone): ${u}`);
  try { out('\n' + require('../src/qr').toTerminal(ui.lanUrls[0]) + '\n  scan to open the approval page on your phone (same network)\n'); } catch { /* QR is a convenience */ }
}

function parse(argv) {
  const dd = argv.indexOf('--');
  const own = dd === -1 ? argv : argv.slice(0, dd);
  const rest = dd === -1 ? [] : argv.slice(dd + 1);
  const val = f => { const i = own.indexOf(f); return i === -1 ? undefined : own[i + 1]; };
  const has = f => own.includes(f);
  return { own, rest, val, has };
}

function coreOptions({ val, has }) {
  const t = val('--timeout');
  const profile = val('--profile') || (has('--ask-all') ? 'paranoid' : 'balanced');
  if (!['paranoid', 'balanced', 'relaxed'].includes(profile)) { out(`mergen-gate: unknown profile "${profile}" (paranoid | balanced | relaxed)`); process.exit(2); }
  return {
    profile, timeoutMs: t == null ? 180000 : Number(t) * 1000, headless: has('--headless'), blockInjection: has('--block-injection'),
    webhook: val('--webhook'), pinFile: val('--pin-file') || pinsFile(), logFile: val('--log') || receiptsFile(),
    repeat: val('--repeat') ? Number(val('--repeat')) : undefined, maxWrites: val('--max-writes') ? Number(val('--max-writes')) : undefined,
    notify: has('--notify') ? require('../src/notify').notify : null,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const p = parse(argv);

  if (cmd === 'demo') { const { runDemo } = require('../src/demo'); return void (await runDemo()); }

  if (cmd === 'hook') { const { runHook } = require('../src/hook'); process.exit(await runHook()); }

  if (cmd === 'serve') {
    const { runDaemon } = require('../src/daemon');
    const o = coreOptions(p);
    const { ui } = await runDaemon({ port: Number(p.val('--port')) || 0, open: !p.has('--no-open') && !p.has('--quiet'), lan: p.has('--lan'), core: o });
    if (!p.has('--quiet')) { out(`mergen-gate: shared approval page ${ui.url}`); phone(ui); }
    return;
  }

  if (cmd === 'install') {
    const inst = require('../src/install');
    const target = p.own[1] && !p.own[1].startsWith('--') ? p.own[1] : 'claude-code';
    if (target !== 'claude-code') { out(`mergen-gate: unknown target "${target}" (only claude-code for now)`); process.exit(2); }
    const only = p.has('--hook-only') ? 'hook' : p.has('--mcp-only') ? 'mcp' : 'all';
    const plan = inst.plan({ only, undo: p.has('--undo'), home: p.val('--home') || undefined });
    if (!plan.files.length) { out('Nothing to change.'); return; }
    for (const f of plan.files) { out(f.path); for (const n of f.notes) out('  - ' + n); }
    if (!p.has('--apply')) { out('\nDry run: nothing was written. Re-run with --apply to make these changes (a .mergen-gate.bak backup is kept).'); return; }
    for (const w of inst.apply(plan)) out('wrote ' + w);
    out('Restart Claude Code / Claude Desktop to pick this up. Undo any time with: mergen-gate install --undo --apply');
    return;
  }

  if (cmd === 'report') {
    const rep = require('../src/report');
    const recs = rep.load(p.val('--log') || receiptsFile(), rep.parseSince(p.val('--since')));
    if (p.val('--html')) { fs.writeFileSync(p.val('--html'), rep.html(recs)); out(`wrote ${p.val('--html')} (${recs.length} receipts)`); return; }
    if (p.has('--json')) { process.stdout.write(JSON.stringify({ summary: rep.summarize(recs), receipts: recs }, null, 2) + '\n'); return; }
    process.stdout.write(rep.text(recs) + '\n'); return;
  }

  if (cmd === 'bench') {
    const { runBench } = require('../bench/run');
    const r = runBench();
    process.stdout.write(r.text + '\n'); process.exit(r.accuracy >= 0.9 ? 0 : 1);
  }

  if (cmd === 'badge') {
    process.stdout.write(`[![Guarded by Mergen Gate](https://img.shields.io/badge/guarded%20by-Mergen%20Gate-28d9ec?style=flat&labelColor=05070b)](https://github.com/lupusmagnum1/mergen-gate)\n\nSee docs/INTEGRATIONS.md for Claude Code, Claude Desktop, Cursor and CI setups.\n`);
    return;
  }

  if (cmd === 'http') {
    const url = argv[1];
    if (!url || url.startsWith('--')) { process.stderr.write(HELP); process.exit(2); }
    const { startHttpProxy } = require('../src/http-proxy');
    const { Core } = require('../src/core');
    const core = new Core({ ...coreOptions(p), label: 'proxying: ' + url });
    const ui = await startUi(core, { port: 0, open: !p.has('--no-open'), lan: p.has('--lan') });
    const px = await startHttpProxy({ upstream: url, decider: core, port: Number(p.val('--port')) || 0 });
    out(`mergen-gate: point your client at ${px.url}`);
    out(`mergen-gate: approval page ${ui.url}`);
    phone(ui);
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
    return;
  }

  if (p.has('-h') || p.has('--help') || !p.rest.length) { process.stderr.write(HELP); process.exit(p.rest.length ? 0 : 2); }

  // ---- wrap a stdio server ----
  const o = coreOptions(p);
  let decider;
  let ui = null;
  if (p.has('--shared')) {
    const { ensureDaemon } = require('../src/daemon');
    const { RemoteCore } = require('../src/remote');
    const info = await ensureDaemon();
    decider = new RemoteCore(info);
    out(`mergen-gate: shared approval page http://127.0.0.1:${info.port}/?t=${info.token}`);
  }
  const gate = new Gate({ command: p.rest[0], args: p.rest.slice(1), decider, ...o });
  if (!decider) {
    ui = await startUi(gate, { port: Number(p.val('--port')) || 0, open: !p.has('--no-open') && !o.headless, lan: p.has('--lan') });
    out(`mergen-gate: approval page ${ui.url}`);
    phone(ui);
  }
  gate.on('exit', code => { if (ui) ui.close(); process.exit(code); });
  gate.start();
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { gate.stop(); process.exit(0); });
}
main().catch(e => { process.stderr.write(`mergen-gate: ${e.message}\n`); process.exit(1); });
