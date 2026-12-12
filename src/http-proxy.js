'use strict';
// Approval wall for REMOTE MCP servers (Streamable HTTP, including servers that answer with an SSE stream).
// The client is pointed at http://127.0.0.1:<port>/mcp; this proxy asks before forwarding tools/call upstream.
// Not supported: the legacy two-endpoint SSE transport, and JSON-RPC batches containing tool calls are all-or-nothing.
const http = require('http');
const { Readable } = require('stream');
const { FORWARD } = require('./core');
const { blocked, resultText } = require('./proxy');

const DROP_REQ = new Set(['host', 'connection', 'content-length', 'accept-encoding', 'transfer-encoding', 'origin']);
const DROP_RES = new Set(['content-encoding', 'transfer-encoding', 'content-length', 'connection', 'keep-alive']);
const LOOPBACK = new Set(['127.0.0.1', 'localhost']);

function startHttpProxy({ upstream, decider, port = 0, serverName }) {
  const up = new URL(upstream);
  const server = serverName || up.host + up.pathname;
  const toolInfo = new Map(); const callNames = new Map();
  let client = null;
  const sessionKey = 'http:' + up.host;

  const sendJson = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

  // Look at a server->client JSON-RPC message: pin tool definitions, scan tool results.
  async function inspect(m) {
    if (!m || !m.result) return null;
    if (Array.isArray(m.result.tools)) {
      for (const t of m.result.tools) if (t && t.name) toolInfo.set(t.name, t);
      try { await decider.checkPins(server, m.result.tools); } catch { /* advisory */ }
    } else if (m.id !== undefined && callNames.has(m.id)) {
      const tool = callNames.get(m.id); callNames.delete(m.id);
      const text = resultText(m);
      if (text) { try { return await decider.scanResult(text, { tool, server, session: sessionKey }); } catch { /* advisory */ } }
    }
    return null;
  }

  const srv = http.createServer(async (req, res) => {
    const host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
    if (!LOOPBACK.has(host)) return sendJson(res, 403, { error: 'bad host' });
    if (req.headers.origin) {   // a browser page is calling us; real MCP clients send no Origin header
      try { if (!LOOPBACK.has(new URL(req.headers.origin).hostname)) return sendJson(res, 403, { error: 'cross-origin requests are not allowed' }); } catch { return sendJson(res, 403, { error: 'bad origin' }); }
    }
    let body = null, raw = null;
    if (req.method === 'POST') {
      raw = await new Promise(r => { const c = []; let n = 0; req.on('data', d => { n += d.length; if (n < 5e6) c.push(d); }); req.on('end', () => r(Buffer.concat(c))); });
      try { body = JSON.parse(raw.toString('utf8')); } catch { body = null; }
    }

    // ---- approval step (only for tools/call) ----
    if (body) {
      const msgs = Array.isArray(body) ? body : [body];
      for (const m of msgs) if (m && m.method === 'initialize' && m.params && m.params.clientInfo) client = String(m.params.clientInfo.name || '').slice(0, 60) || null;
      const calls = msgs.filter(m => m && m.method === 'tools/call' && m.id !== undefined);
      if (calls.length) {
        const ac = new AbortController(); req.on('close', () => { if (!res.writableEnded && !req.complete) ac.abort(); }); res.on('close', () => { if (!res.writableEnded) ac.abort(); });
        const verdicts = [];
        for (const m of calls) {
          const p = m.params || {}; const name = String(p.name || '');
          let r; try { r = await decider.ask({ source: 'http', client, server, session: sessionKey, tool: name, args: p.arguments || {}, info: toolInfo.get(name), cwd: process.cwd(), signal: ac.signal }); } catch (e) { r = { decision: 'rejected', why: e.message }; }
          verdicts.push([m, r]);
          if (!FORWARD.has(r.decision)) break;
        }
        const bad = verdicts.find(([, r]) => !FORWARD.has(r.decision));
        if (bad) {
          const out = calls.map(m => blocked(m, bad[1].why));
          return sendJson(res, 200, Array.isArray(body) ? out : out[0]);
        }
        for (const m of calls) callNames.set(m.id, String((m.params || {}).name || ''));
      }
    }

    // ---- forward upstream ----
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (!DROP_REQ.has(k)) headers[k] = v;
    headers['accept-encoding'] = 'identity';
    let r;
    try {
      r = await fetch(upstream, { method: req.method, headers, body: raw && raw.length ? raw : undefined, redirect: 'manual', signal: AbortSignal.timeout(3600e3) });
    } catch (e) { return sendJson(res, 502, { error: 'upstream unreachable: ' + e.message }); }
    const out = {};
    r.headers.forEach((v, k) => { if (!DROP_RES.has(k)) out[k] = v; });
    const ct = String(r.headers.get('content-type') || '');

    if (ct.includes('text/event-stream') && r.body) {
      res.writeHead(r.status, out);
      let buf = '';
      const stream = Readable.fromWeb(r.body);
      stream.on('data', chunk => {
        res.write(chunk); buf += chunk.toString('utf8');
        let i; while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
          if (line.startsWith('data:')) { try { inspect(JSON.parse(line.slice(5))).catch(() => {}); } catch { /* not JSON */ } }
        }
      });
      stream.on('end', () => res.end()); stream.on('error', () => res.end());
      res.on('close', () => stream.destroy());
      return;
    }
    const buf = Buffer.from(await r.arrayBuffer());
    if (ct.includes('application/json')) {
      try {
        const m = JSON.parse(buf.toString('utf8'));
        const list = Array.isArray(m) ? m : [m]; let blockMsg = null;
        for (const x of list) { const s = await inspect(x); if (s && s.block) blockMsg = [x, s]; }
        if (blockMsg) return sendJson(res, 200, blocked(blockMsg[0], `the output looked like a prompt-injection attempt (${blockMsg[1].hits.join('; ')})`));
      } catch { /* relay as is */ }
    }
    res.writeHead(r.status, out); res.end(buf);
  });

  return new Promise((resolve, reject) => {
    srv.on('error', reject);
    srv.listen(port, '127.0.0.1', () => {
      const p = srv.address().port;
      resolve({ url: `http://127.0.0.1:${p}/mcp`, port: p, close: () => srv.close() });
    });
  });
}

module.exports = { startHttpProxy };
