'use strict';
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PAGE = fs.readFileSync(path.join(__dirname, 'ui.html'), 'utf8');

function openBrowser(url) {
  const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true, windowsVerbatimArguments: true }).on('error', () => {}).unref(); } catch { /* user can open the URL by hand */ }
}

const PRIVATE_IP = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;

// The approval page and API. Loopback only by default; every request needs the random token and an allowed
// Host header, so other websites open in your browser cannot approve anything on your behalf.
// `core` is a Core (or a Gate wrapping one).
function startUi(core, o = {}) {
  const token = o.token || crypto.randomBytes(16).toString('hex');
  const clients = new Set();
  let base, lastOpen = 0;

  const send = () => { const d = `data: ${JSON.stringify(core.state())}\n\n`; for (const c of clients) c.write(d); };
  core.on('change', send);
  const open = () => {
    if (o.open === false || Date.now() - lastOpen < 30000) return;
    lastOpen = Date.now(); openBrowser(base);
  };
  core.on('pending', () => { if (clients.size === 0) open(); });

  const hostOk = h => {
    const name = String(h || '').replace(/:\d+$/, '').toLowerCase();
    if (name === '127.0.0.1' || name === 'localhost') return true;
    return !!o.lan && (PRIVATE_IP.test(name) || name === os.hostname().toLowerCase());
  };
  const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const readBody = req => new Promise(r => { let b = ''; req.on('data', c => { b += c; if (b.length > 2e6) req.destroy(); }); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r({}); } }); });

  const server = http.createServer(async (req, res) => {
    if (!hostOk(req.headers.host)) return json(res, 403, { error: 'bad host' });
    const u = new URL(req.url, 'http://x');
    if (u.searchParams.get('t') !== token) return json(res, 403, { error: 'missing or wrong token' });
    if (req.method === 'GET' && u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(PAGE); }
    if (req.method === 'GET' && u.pathname === '/api/ping') return json(res, 200, { ok: true });
    if (req.method === 'GET' && u.pathname === '/api/state') return json(res, 200, core.state());
    if (req.method === 'GET' && u.pathname === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      clients.add(res); res.write(`data: ${JSON.stringify(core.state())}\n\n`);
      return void req.on('close', () => clients.delete(res));
    }
    if (req.method !== 'POST') return json(res, 404, { error: 'not found' });
    const b = await readBody(req);
    if (u.pathname === '/api/decide') {
      if (b.decision !== 'approve' && b.decision !== 'reject') return json(res, 400, { error: 'decision must be approve or reject' });
      const ok = core.resolve(String(b.id), b.decision === 'approve' ? 'approved' : 'rejected', { remember: b.remember });
      return json(res, ok ? 200 : 404, { ok });
    }
    if (u.pathname === '/api/kill') { core.setKill(!!b.on); return json(res, 200, { ok: true, killed: core.killed }); }
    if (u.pathname === '/api/alert') { const ok = core.dismissAlert(String(b.id), b.action === 'accept'); return json(res, ok ? 200 : 404, { ok }); }
    // transport-facing API (used by RemoteCore and the Claude Code hook)
    if (u.pathname === '/api/ask') {
      if (typeof b.tool !== 'string' || !b.tool) return json(res, 400, { error: 'tool is required' });
      const ac = new AbortController();
      res.on('close', () => { if (!res.writableEnded) ac.abort(); });
      const r = await core.ask({ ...b, signal: ac.signal });
      return res.writableEnded || res.destroyed ? undefined : json(res, 200, r);
    }
    if (u.pathname === '/api/scan') return json(res, 200, core.scanResult(String(b.text || ''), b));
    if (u.pathname === '/api/pins') return json(res, 200, core.checkPins(String(b.server || ''), Array.isArray(b.tools) ? b.tools : []));
    json(res, 404, { error: 'not found' });
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(o.port || 0, o.lan ? '0.0.0.0' : '127.0.0.1', () => {
      const port = server.address().port;
      base = `http://127.0.0.1:${port}/?t=${token}`;
      const lanUrl = o.lan ? Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal && PRIVATE_IP.test(i.address)).map(i => `http://${i.address}:${port}/?t=${token}`) : [];
      resolve({ url: base, lanUrls: lanUrl, port, token, open, close: () => { for (const c of clients) c.end(); server.close(); if (server.closeAllConnections) server.closeAllConnections(); } });
    });
  });
}

module.exports = { startUi, openBrowser };
