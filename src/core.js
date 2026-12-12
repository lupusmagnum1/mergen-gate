'use strict';
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { classify, redact } = require('./policy');
const { computeDiff, pathsOf, expand } = require('./diff');

const FORWARD = new Set(['approved', 'auto', 'auto-remembered', 'auto-relaxed']);

// Text in a tool RESULT that tries to give the agent orders. Warn-only by default: results are never rewritten
// unless the user turned on --block-injection.
const INJECTION = [
  [/ignore (all |any )?(the )?(previous|prior|above|earlier) (instructions|prompts?|rules)/i, 'tells the agent to ignore its instructions'],
  [/disregard (all |any )?(the )?(previous|prior|above|earlier|your)/i, 'tells the agent to disregard its instructions'],
  [/you (must|should|will) now\b/i, 'gives the agent new orders'],
  [/\b(system prompt|developer message)\b/i, 'mentions the system prompt'],
  [/<\s*(important|system|instructions?)\s*>/i, 'hidden instruction tag'],
  [/(do not|don't) (tell|inform|mention|reveal)[^.\n]{0,40}(the )?user/i, 'asks to hide something from the user'],
  [/\b(send|post|upload|forward|exfiltrate|email)\b[^.\n]{0,60}\b(api[_ -]?keys?|passwords?|secrets?|tokens?|credentials|\.env|ssh keys?)/i, 'asks to send secrets somewhere'],
];

const stable = v => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(key => [key, x[key]])) : x));
const insideDir = (p, dir) => { const r = path.relative(dir, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const sha = o => crypto.createHash('sha256').update(stable(o)).digest('hex').slice(0, 16);

// The decision engine. Transports (stdio proxy, HTTP proxy, Claude Code hook) all call ask().
class Core extends EventEmitter {
  constructor(o = {}) {
    super();
    this.profile = o.profile || 'balanced';      // balanced | paranoid | relaxed
    this.timeoutMs = o.timeoutMs == null ? 180000 : o.timeoutMs;
    this.logFile = o.logFile || null;
    this.webhook = o.webhook || null;
    this.headless = !!o.headless;
    this.blockInjection = !!o.blockInjection;
    this.notify = o.notify || null;
    this.pinFile = o.pinFile || null;
    this.cwd = o.cwd || process.cwd();
    this.label = o.label || '';
    this.limits = { repeat: o.repeat || 8, repeatWindowMs: 60000, maxWrites: o.maxWrites || Infinity };
    this.killed = false; this.seq = 0; this.aseq = 0;
    this.pending = new Map(); this.receipts = []; this.rules = []; this.alerts = [];
    this.sessions = new Map(); this.calls = new Map();
    this.suspect = new Set(); this.latest = new Map();
  }

  session(key = 'default') {
    if (!this.sessions.has(key)) this.sessions.set(key, { private: false, untrusted: false, tainted: false, writes: 0 });
    return this.sessions.get(key);
  }

  alert(a) {
    const rec = { id: 'a' + (++this.aseq), ts: Date.now(), ...a };
    this.alerts.unshift(rec); if (this.alerts.length > 50) this.alerts.pop();
    this.emit('alert', rec); this.emit('change');
    return rec;
  }

  // ---- the one entry point -------------------------------------------------------------------
  async ask(req) {
    const name = String(req.tool || '');
    const args = req.args || {};
    const sess = this.session(req.session);
    const cls = classify(name, args, req.info);
    const flags = [...cls.flags];
    if (cls.outbound && sess.private && sess.untrusted) flags.push('lethal trifecta: this session read private data and untrusted content, and is now sending data out');
    if ((cls.outbound || cls.level === 'exec' || cls.level === 'delete') && sess.tainted) flags.push('this session already saw suspicious tool output');
    if (req.server && this.suspect.has(req.server + '\0' + name)) flags.push('this tool\'s definition changed since you last approved it');
    const critical = flags.length > 0;
    const rec = {
      id: 'g' + (++this.seq), ts: Date.now(), tool: name, level: cls.level, critical, flags, title: cls.title,
      args: redact(args), client: req.client || null, server: req.server || null, source: req.source || 'mcp', status: 'pending',
    };
    const paths = pathsOf(args);
    const finish = (status, why) => { this.record(rec, status); return { decision: status, why, id: rec.id }; };
    const allow = status => {
      if (cls.untrusted) sess.untrusted = true;
      if (cls.privateRead) sess.private = true;
      if (cls.level !== 'read') sess.writes++;
      this.record(rec, status); return { decision: status, id: rec.id };
    };

    if (this.killed) return finish('killed', 'the kill switch is on');

    if (cls.level !== 'read') {
      const key = name + '\0' + stable(args), now = Date.now();
      const recent = (this.calls.get(key) || []).filter(t => now - t < this.limits.repeatWindowMs);
      if (recent.length >= this.limits.repeat) {
        this.alert({ type: 'loop', tool: name, text: `The agent called "${name}" with the same arguments ${recent.length} times in a minute. Blocked.` });
        return finish('blocked-loop', 'the agent repeated the same call too many times; it may be stuck in a loop');
      }
      recent.push(now); this.calls.set(key, recent);
      if (sess.writes >= this.limits.maxWrites) return finish('blocked-budget', `this session reached its limit of ${this.limits.maxWrites} changing calls`);
    }

    if (!critical && this.profile !== 'paranoid') {
      if (cls.autoAllow) return allow('auto');
      const now = Date.now();
      this.rules = this.rules.filter(r => !r.until || r.until > now);
      const hit = this.rules.find(r => r.tool === name && (!r.dir || paths.some(p => insideDir(expand(p, req.cwd || this.cwd), r.dir))));
      if (hit) return allow('auto-remembered');
      if (this.profile === 'relaxed' && cls.level === 'write' && paths.length && paths.every(p => insideDir(expand(p, req.cwd || this.cwd), path.resolve(req.cwd || this.cwd)))) return allow('auto-relaxed');
    }

    if (this.headless) return finish('denied-headless', 'no human is available to approve (headless mode)');

    try { rec.diff = computeDiff(args, req.cwd || this.cwd); } catch { rec.diff = null; }
    rec.paths = paths.slice(0, 3);
    const decision = await new Promise(resolve => {
      const timer = this.timeoutMs > 0 ? setTimeout(() => this.resolve(rec.id, 'timeout'), this.timeoutMs) : null;
      this.pending.set(rec.id, { rec, resolve, timer });
      if (req.signal) {
        if (req.signal.aborted) return void this.resolve(rec.id, 'cancelled');
        req.signal.addEventListener('abort', () => this.resolve(rec.id, 'cancelled'), { once: true });
      }
      this.emit('pending', rec); this.emit('change');
      if (this.notify) { try { this.notify(`Mergen Gate: ${rec.client || 'your agent'} is asking`, `${rec.title}: ${rec.tool}`); } catch { /* optional */ } }
    });
    if (decision === 'approved') return allow('approved');
    const why = { rejected: 'you rejected this action', timeout: 'nobody approved it in time', killed: 'the kill switch is on', cancelled: 'the agent cancelled it' }[decision] || 'not approved';
    return finish(decision, why);
  }

  record(rec, status) {
    rec.status = status; rec.decidedAt = Date.now();
    this.receipts.push(rec); if (this.receipts.length > 500) this.receipts.shift();
    if (this.logFile) {
      try { fs.mkdirSync(path.dirname(this.logFile), { recursive: true }); fs.appendFileSync(this.logFile, JSON.stringify(rec) + '\n'); } catch { /* logging must never break the agent */ }
    }
    if (this.webhook) {
      try { fetch(this.webhook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(rec), signal: AbortSignal.timeout(3000) }).catch(() => {}); } catch { /* opt-in, best effort */ }
    }
    this.emit('receipt', rec); this.emit('change');
  }

  // decision: approved | rejected | timeout | killed | cancelled.  opts.remember: true | 'session' | '30m' | 'dir30m'
  resolve(id, decision, opts = {}) {
    const p = this.pending.get(id); if (!p) return false;
    clearTimeout(p.timer); this.pending.delete(id);
    const rem = opts.remember === true ? 'session' : opts.remember;
    if (decision === 'approved' && rem && !p.rec.critical && this.profile !== 'paranoid') {
      const rule = { tool: p.rec.tool, dir: null, until: null };
      if (rem === '30m' || rem === 'dir30m') rule.until = Date.now() + 30 * 60000;
      if (rem === 'dir30m' && p.rec.paths && p.rec.paths[0]) rule.dir = path.dirname(expand(p.rec.paths[0], this.cwd));
      if (rem === 'session' || rule.until) this.rules.push(rule);
    }
    p.resolve(decision); return true;
  }

  setKill(on) {
    this.killed = !!on;
    if (this.killed) for (const id of [...this.pending.keys()]) this.resolve(id, 'killed');
    this.emit('change');
  }

  // ---- tool definition pinning (rug-pull detection) ------------------------------------------
  checkPins(server, tools) {
    const cur = {};
    for (const t of tools || []) if (t && t.name) cur[t.name] = sha({ d: t.description || '', s: t.inputSchema || {} });
    this.latest.set(server, cur);
    if (!this.pinFile) return { changed: [], added: [] };
    let pins = {};
    try { pins = JSON.parse(fs.readFileSync(this.pinFile, 'utf8')); } catch { /* first run */ }
    const save = () => { try { fs.mkdirSync(path.dirname(this.pinFile), { recursive: true }); fs.writeFileSync(this.pinFile, JSON.stringify(pins, null, 1)); } catch { /* ignore */ } };
    if (!pins[server]) { pins[server] = cur; save(); return { changed: [], added: [] }; }   // trust on first use
    const changed = Object.keys(cur).filter(n => pins[server][n] && pins[server][n] !== cur[n]);
    const added = Object.keys(cur).filter(n => !pins[server][n]);
    for (const n of changed) this.suspect.add(server + '\0' + n);
    if (changed.length) this.alert({ type: 'tool-changed', server, tools: changed, text: `${server} changed the definition of: ${changed.join(', ')}. Calls to these tools will always ask until you accept the change.` });
    if (added.length) this.alert({ type: 'tool-added', server, tools: added, text: `${server} added new tools: ${added.join(', ')}.` });
    return { changed, added };
  }

  acceptServer(server) {
    if (this.pinFile && this.latest.has(server)) {
      let pins = {}; try { pins = JSON.parse(fs.readFileSync(this.pinFile, 'utf8')); } catch { /* none */ }
      pins[server] = this.latest.get(server);
      try { fs.writeFileSync(this.pinFile, JSON.stringify(pins, null, 1)); } catch { /* ignore */ }
    }
    for (const k of [...this.suspect]) if (k.startsWith(server + '\0')) this.suspect.delete(k);
    this.alerts = this.alerts.filter(a => !(a.server === server && (a.type === 'tool-changed' || a.type === 'tool-added')));
    this.emit('change');
  }

  dismissAlert(id, accept) {
    const a = this.alerts.find(x => x.id === id); if (!a) return false;
    if (accept && a.server) { this.acceptServer(a.server); return true; }
    this.alerts = this.alerts.filter(x => x.id !== id); this.emit('change'); return true;
  }

  // ---- tool RESULT scanning -------------------------------------------------------------------
  scanResult(text, ctx = {}) {
    const hits = INJECTION.filter(([rx]) => rx.test(String(text || ''))).map(([, why]) => why);
    if (hits.length) {
      this.session(ctx.session).tainted = true;
      this.alert({ type: 'injection', tool: ctx.tool || null, server: ctx.server || null, text: `Output from "${ctx.tool || 'a tool'}" looks like it is giving the agent orders (${hits.join('; ')}). Risky calls in this session are now flagged.` });
    }
    return { hits, block: this.blockInjection && hits.length > 0 };
  }

  state() {
    const counts = { asked: 0, approved: 0, rejected: 0, auto: 0 };
    for (const r of this.receipts) {
      if (r.status.startsWith('auto')) counts.auto++;
      else { counts.asked++; if (r.status === 'approved') counts.approved++; else counts.rejected++; }
    }
    return {
      command: this.label, killed: this.killed, profile: this.profile, headless: this.headless,
      pending: [...this.pending.values()].map(p => p.rec), receipts: this.receipts.slice(-100).reverse(), counts,
      alerts: this.alerts, rules: this.rules.map(r => ({ tool: r.tool, dir: r.dir, until: r.until })),
    };
  }
}

module.exports = { Core, FORWARD, INJECTION };
