'use strict';
// Turns receipts.jsonl into a summary and a self-contained HTML report you can share or archive.
const fs = require('fs');

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function load(file, sinceMs) {
  let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const cutoff = sinceMs ? Date.now() - sinceMs : 0;
  return text.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(r => r && r.ts >= cutoff);
}
const parseSince = s => { const m = /^(\d+)([hd])$/.exec(s || ''); return m ? Number(m[1]) * (m[2] === 'h' ? 3600e3 : 86400e3) : 0; };

function summarize(recs) {
  const s = { total: recs.length, auto: 0, approved: 0, blocked: 0, critical: 0, byTool: {}, flagged: [] };
  for (const r of recs) {
    if (String(r.status).startsWith('auto')) s.auto++; else if (r.status === 'approved') s.approved++; else s.blocked++;
    if (r.critical) { s.critical++; s.flagged.push(r); }
    const t = s.byTool[r.tool] = s.byTool[r.tool] || { calls: 0, approved: 0, blocked: 0, auto: 0 };
    t.calls++; if (String(r.status).startsWith('auto')) t.auto++; else if (r.status === 'approved') t.approved++; else t.blocked++;
  }
  return s;
}

function text(recs) {
  const s = summarize(recs);
  const rows = Object.entries(s.byTool).sort((a, b) => b[1].calls - a[1].calls).slice(0, 15).map(([n, t]) => `  ${n.padEnd(30)} ${String(t.calls).padStart(4)} calls  ${t.approved} approved  ${t.blocked} blocked  ${t.auto} auto`);
  return [`Mergen Gate report: ${s.total} tool calls`, `  ${s.auto} auto-allowed, ${s.approved} approved by you, ${s.blocked} blocked, ${s.critical} flagged critical`, '', ...rows].join('\n');
}

function html(recs) {
  const s = summarize(recs);
  const rows = recs.slice().reverse().slice(0, 500).map(r => `<tr class="${esc(r.status)}"><td>${esc(new Date(r.ts).toLocaleString())}</td><td>${esc(r.client || '')}</td><td><code>${esc(r.tool)}</code></td><td>${esc(r.status)}</td><td>${esc((r.flags || []).join('; '))}</td></tr>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Mergen Gate report</title><style>
body{font:15px system-ui,sans-serif;background:#05070b;color:#e8ecf2;margin:0;padding:24px}h1{margin:0 0 4px}.s{display:flex;gap:12px;margin:16px 0;flex-wrap:wrap}.s div{background:#0c0f15;border:1px solid #1c2330;border-radius:10px;padding:10px 16px}.s b{display:block;font-size:22px}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #1c2330;padding:6px 8px;text-align:left;font-size:13px}code{color:#28d9ec}.approved{color:#35e0a1}.rejected,.killed,.timeout,.cancelled,.denied-headless,.blocked-loop,.blocked-budget{color:#ff3056}.auto,.auto-remembered,.auto-relaxed{color:#a3acba}
</style></head><body><h1>Mergen Gate report</h1><div style="color:#a3acba">Generated ${esc(new Date().toLocaleString())}</div>
<div class="s"><div><b>${s.total}</b>tool calls</div><div><b>${s.auto}</b>read-only, auto</div><div><b>${s.approved}</b>approved</div><div><b>${s.blocked}</b>blocked</div><div><b>${s.critical}</b>flagged critical</div></div>
<table><tr><th>When</th><th>Agent</th><th>Tool</th><th>Decision</th><th>Warnings</th></tr>${rows}</table></body></html>`;
}

module.exports = { load, summarize, text, html, parseSince };
