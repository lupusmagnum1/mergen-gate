'use strict';
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PAGE = fs.readFileSync(path.join(__dirname, 'ui.html'), 'utf8');

function openBrowser(url) {
  const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url.replace(/&/g, '^&')]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true, windowsVerbatimArguments: true }).on('error', () => {}).unref(); } catch { /* user can open the URL by hand */ }
}

// The approval page. Bound to 127.0.0.1 only; every request needs the random token and a loopback Host
// header, so other websites open in your browser cannot approve anything on your behalf.
function startUi(gate, o = {}) {
  const token = crypto.randomBytes(16).toString('hex');
  const clients = new Set();
  let server, base, lastOpen = 0;

  const send = () => { const d = `data: ${JSON.stringify(gate.state())}\n\n`; for (const c of clients) c.write(d); };
  gate.on('change', send);

  const open = () => {
    if (o.open === false || Date.now() - lastOpen < 30000) return;
    lastOpen = Date.now(); openBrowser(base);
  };
  gate.on('pending', () => { if (clients.size === 0) open(); });

  const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const readBody = req => new Promise(r => { let b = ''; req.on('data', c => { b += c; if (b.length > 1e5) req.destroy(); }); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r({}); } }); });

  server = http.createServer(async (req, res) => {
    const host = String(req.headers.host || '').split(':')[0];
    if (host !== '127.0.0.1' && host !== 'localhost') return json(res, 403, { error: 'bad host' });
    const u = new URL(req.url, 'http://x');
    if (u.searchParams.get('t') !== token) return json(res, 403, { error: 'missing or wrong token' });
    if (req.method === 'GET' && u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(PAGE); }
    if (req.method === 'GET' && u.pathname === '/api/state') return json(res, 200, gate.state());
    if (req.method === 'GET' && u.pathname === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      clients.add(res); res.write(`data: ${JSON.stringify(gate.state())}\n\n`);
      return void req.on('close', () => clients.delete(res));
    }
    if (req.method === 'POST' && u.pathname === '/api/decide') {
      const b = await readBody(req);
      if (b.decision !== 'approve' && b.decision !== 'reject') return json(res, 400, { error: 'decision must be approve or reject' });
      const ok = gate.resolve(String(b.id), b.decision === 'approve' ? 'approved' : 'rejected', { remember: !!b.remember });
      return json(res, ok ? 200 : 404, { ok });
    }
    if (req.method === 'POST' && u.pathname === '/api/kill') { const b = await readBody(req); gate.setKill(!!b.on); return json(res, 200, { ok: true, killed: gate.killed }); }
    json(res, 404, { error: 'not found' });
  });

  return new Promise(resolve => {
    server.listen(o.port || 0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${server.address().port}/?t=${token}`;
      resolve({ url: base, token, open, close: () => { for (const c of clients) c.end(); server.close(); } });
    });
  });
}

module.exports = { startUi };
