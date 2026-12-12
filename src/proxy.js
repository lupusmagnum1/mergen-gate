'use strict';
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const readline = require('readline');
const path = require('path');
const { Core, FORWARD } = require('./core');

const blocked = (msg, reason) => ({
  jsonrpc: '2.0', id: msg.id,
  result: { isError: true, content: [{ type: 'text', text: `Blocked by Mergen Gate: ${reason}` }] },
});
const resultText = m => (m && m.result && Array.isArray(m.result.content) ? m.result.content.filter(c => c && typeof c.text === 'string').map(c => c.text).join('\n') : '');

// A stdio MCP proxy. The agent talks to the Gate exactly as it would to the real server;
// every tools/call that is not plainly read-only waits for a human decision first.
// `decider` is a Core (in-process) or a RemoteCore (shared daemon); both expose ask/scanResult/checkPins.
class Gate extends EventEmitter {
  constructor(o) {
    super();
    this.command = o.command; this.args = o.args || [];
    this.input = o.input || process.stdin; this.output = o.output || process.stdout;
    this.errOut = o.stderr || process.stderr;
    this.env = o.env || process.env; this.cwd = o.cwd;
    this.server = o.serverName || [path.basename(this.command).replace(/\.exe$/i, ''), ...this.args.map(a => (/[\\/]/.test(a) ? path.basename(a) : a))].join(' ');
    this.core = o.decider || new Core({
      profile: o.profile || (o.mode === 'ask-all' ? 'paranoid' : 'balanced'), timeoutMs: o.timeoutMs, logFile: o.logFile,
      label: 'wrapping: ' + this.server, headless: o.headless, blockInjection: o.blockInjection, webhook: o.webhook,
      pinFile: o.pinFile, notify: o.notify, repeat: o.repeat, maxWrites: o.maxWrites,
    });
    if (typeof this.core.on === 'function') for (const ev of ['change', 'pending', 'receipt', 'alert']) this.core.on(ev, (...a) => this.emit(ev, ...a));
    this.client = null; this.sessionKey = 'mcp:' + process.pid + ':' + this.server;
    this.toolInfo = new Map(); this.inflight = new Map(); this.callNames = new Map(); this.q = Promise.resolve();
  }

  get killed() { return this.core.killed; }
  resolve(...a) { return this.core.resolve(...a); }
  setKill(on) { return this.core.setKill(on); }
  state() { return this.core.state(); }

  start() {
    const needsShell = process.platform === 'win32' && /^(npx|npm|pnpm|yarn|uvx)(\.cmd)?$|\.(cmd|bat)$/i.test(this.command);
    this.child = spawn(this.command, this.args, { stdio: ['pipe', 'pipe', 'pipe'], shell: needsShell, env: this.env, cwd: this.cwd });
    this.child.stderr.pipe(this.errOut, { end: false });
    this.child.on('error', e => { this.errOut.write(`mergen-gate: cannot start "${this.command}": ${e.message}\n`); this.emit('exit', 127); });
    this.child.on('exit', code => this.emit('exit', code == null ? 1 : code));
    readline.createInterface({ input: this.child.stdout }).on('line', l => { this.q = this.q.then(() => this.fromServer(l)).catch(() => {}); });
    readline.createInterface({ input: this.input }).on('line', l => this.fromClient(l)).on('close', () => { try { this.child.stdin.end(); } catch { /* gone */ } });
    return this;
  }

  toServer(line) { try { this.child.stdin.write(line + '\n'); } catch { /* server gone */ } }
  toClient(obj) { this.output.write((typeof obj === 'string' ? obj : JSON.stringify(obj)) + '\n'); }

  async fromServer(line) {
    let m = null;
    try { m = JSON.parse(line); } catch { /* not JSON: relay untouched */ }
    if (m && m.result) {
      const tools = m.result.tools;
      if (Array.isArray(tools)) {
        for (const t of tools) if (t && t.name) this.toolInfo.set(t.name, t);
        try { await this.core.checkPins(this.server, tools); } catch { /* pinning is advisory */ }
      } else if (m.id !== undefined && this.callNames.has(m.id)) {
        const tool = this.callNames.get(m.id); this.callNames.delete(m.id);
        const text = resultText(m);
        if (text) {
          try {
            const r = await this.core.scanResult(text, { tool, server: this.server, session: this.sessionKey });
            if (r && r.block) return this.toClient(blocked(m, `the output of "${tool}" looked like a prompt-injection attempt (${r.hits.join('; ')})`));
          } catch { /* scanning is advisory */ }
        }
      }
    }
    this.toClient(line);
  }

  fromClient(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return this.toServer(line); }
    if (msg && msg.method === 'initialize' && msg.params && msg.params.clientInfo) this.client = String(msg.params.clientInfo.name || '').slice(0, 60) || null;
    if (msg && msg.method === 'tools/call' && msg.id !== undefined) return void this.handleCall(msg, line);
    if (msg && msg.method === 'notifications/cancelled' && msg.params) { const ac = this.inflight.get(msg.params.requestId); if (ac) ac.abort(); }
    this.toServer(line);
  }

  async handleCall(msg, line) {
    const p = msg.params || {};
    const name = String(p.name || '');
    const ac = new AbortController(); this.inflight.set(msg.id, ac);
    let r;
    try {
      r = await this.core.ask({ source: 'mcp', client: this.client, server: this.server, session: this.sessionKey, tool: name, args: p.arguments || {}, info: this.toolInfo.get(name), cwd: process.cwd(), signal: ac.signal });
    } catch (e) { r = { decision: 'rejected', why: 'the approval engine failed: ' + e.message }; }
    this.inflight.delete(msg.id);
    if (FORWARD.has(r.decision)) { this.callNames.set(msg.id, name); this.toServer(line); }
    else this.toClient(blocked(msg, r.why));
  }

  stop() { try { this.child.kill(); } catch { /* already gone */ } }
}

module.exports = { Gate, blocked, resultText };
