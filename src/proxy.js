'use strict';
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const readline = require('readline');
const fs = require('fs');
const path = require('path');
const { classify, redact } = require('./policy');

const blocked = (msg, reason) => ({
  jsonrpc: '2.0', id: msg.id,
  result: { isError: true, content: [{ type: 'text', text: `Blocked by Mergen Gate: ${reason}` }] },
});

// A stdio MCP proxy. The agent talks to the Gate exactly as it would to the real server;
// every tools/call that is not plainly read-only waits for a human decision first.
class Gate extends EventEmitter {
  constructor(o) {
    super();
    this.command = o.command; this.args = o.args || [];
    this.input = o.input || process.stdin; this.output = o.output || process.stdout;
    this.errOut = o.stderr || process.stderr;
    this.mode = o.mode || 'smart';               // smart | ask-all
    this.timeoutMs = o.timeoutMs == null ? 180000 : o.timeoutMs;
    this.logFile = o.logFile || null;
    this.env = o.env || process.env; this.cwd = o.cwd;
    this.killed = false; this.seq = 0;
    this.pending = new Map(); this.receipts = []; this.always = new Set(); this.toolInfo = new Map();
  }

  start() {
    const needsShell = process.platform === 'win32' && /^(npx|npm|pnpm|yarn|uvx)(\.cmd)?$|\.(cmd|bat)$/i.test(this.command);
    this.child = spawn(this.command, this.args, { stdio: ['pipe', 'pipe', 'pipe'], shell: needsShell, env: this.env, cwd: this.cwd });
    this.child.stderr.pipe(this.errOut, { end: false });
    this.child.on('error', e => { this.errOut.write(`mergen-gate: cannot start "${this.command}": ${e.message}\n`); this.emit('exit', 127); });
    this.child.on('exit', code => this.emit('exit', code == null ? 1 : code));
    readline.createInterface({ input: this.child.stdout }).on('line', l => this.fromServer(l));
    readline.createInterface({ input: this.input }).on('line', l => this.fromClient(l)).on('close', () => { try { this.child.stdin.end(); } catch { /* gone */ } });
    return this;
  }

  toServer(line) { try { this.child.stdin.write(line + '\n'); } catch { /* server gone */ } }
  toClient(obj) { this.output.write((typeof obj === 'string' ? obj : JSON.stringify(obj)) + '\n'); }

  fromServer(line) {
    try {
      const m = JSON.parse(line);
      const tools = m && m.result && m.result.tools;
      if (Array.isArray(tools)) for (const t of tools) if (t && t.name) this.toolInfo.set(t.name, t);
    } catch { /* not JSON: relay untouched */ }
    this.toClient(line);
  }

  fromClient(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return this.toServer(line); }
    if (msg && msg.method === 'tools/call' && msg.id !== undefined) return void this.handleCall(msg, line);
    if (msg && msg.method === 'notifications/cancelled' && msg.params) {
      for (const p of this.pending.values()) if (p.msgId === msg.params.requestId) this.resolve(p.rec.id, 'cancelled');
    }
    this.toServer(line);
  }

  async handleCall(msg, line) {
    const p = msg.params || {};
    const name = String(p.name || '');
    const cls = classify(name, p.arguments, this.toolInfo.get(name));
    const rec = {
      id: 'g' + (++this.seq), ts: Date.now(), tool: name, level: cls.level, critical: cls.critical,
      flags: cls.flags, title: cls.title, args: redact(p.arguments || {}), status: 'pending',
    };
    if (this.killed) return this.finish(msg, rec, 'killed', 'the kill switch is on');
    if (this.mode !== 'ask-all' && !cls.critical && (cls.autoAllow || this.always.has(name))) {
      this.toServer(line); return this.record(rec, cls.autoAllow ? 'auto' : 'auto-remembered');
    }
    const decision = await new Promise(resolve => {
      const timer = this.timeoutMs > 0 ? setTimeout(() => this.resolve(rec.id, 'timeout'), this.timeoutMs) : null;
      this.pending.set(rec.id, { rec, msgId: msg.id, resolve, timer });
      this.emit('pending', rec); this.emit('change');
    });
    if (decision === 'approved') { this.toServer(line); return this.record(rec, 'approved'); }
    const why = { rejected: 'you rejected this action', timeout: 'nobody approved it in time', killed: 'the kill switch is on', cancelled: 'the agent cancelled it' }[decision] || 'not approved';
    this.finish(msg, rec, decision, why);
  }

  finish(msg, rec, decision, why) { this.toClient(blocked(msg, why)); this.record(rec, decision); }

  record(rec, decision) {
    rec.status = decision; rec.decidedAt = Date.now();
    this.receipts.push(rec); if (this.receipts.length > 500) this.receipts.shift();
    if (this.logFile) {
      try { fs.mkdirSync(path.dirname(this.logFile), { recursive: true }); fs.appendFileSync(this.logFile, JSON.stringify(rec) + '\n'); } catch { /* logging must never break the agent */ }
    }
    this.emit('receipt', rec); this.emit('change');
  }

  // decision: approved | rejected | timeout | killed | cancelled
  resolve(id, decision, opts = {}) {
    const p = this.pending.get(id); if (!p) return false;
    clearTimeout(p.timer); this.pending.delete(id);
    if (decision === 'approved' && opts.remember && !p.rec.critical) this.always.add(p.rec.tool);
    p.resolve(decision); return true;
  }

  setKill(on) {
    this.killed = !!on;
    if (this.killed) for (const id of [...this.pending.keys()]) this.resolve(id, 'killed');
    this.emit('change');
  }

  state() {
    const counts = { asked: 0, approved: 0, rejected: 0, auto: 0 };
    for (const r of this.receipts) {
      if (r.status === 'auto' || r.status === 'auto-remembered') counts.auto++;
      else { counts.asked++; if (r.status === 'approved') counts.approved++; else counts.rejected++; }
    }
    return {
      command: [path.basename(this.command).replace(/\.exe$/i, ''), ...this.args.map(a => (/[\\/]/.test(a) ? path.basename(a) : a))].join(' '), killed: this.killed, mode: this.mode,
      pending: [...this.pending.values()].map(p => p.rec), receipts: this.receipts.slice(-100).reverse(), counts,
    };
  }

  stop() { try { this.child.kill(); } catch { /* already gone */ } }
}

module.exports = { Gate };
