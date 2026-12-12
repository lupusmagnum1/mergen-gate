'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const readline = require('readline');
const { PassThrough } = require('stream');
const { Gate } = require('../src/proxy');
const { startUi } = require('../src/server');

function req(url, { method = 'GET', body, host } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: { host: host || u.host, 'content-type': 'application/json' } }, res => {
      let b = ''; res.on('data', c => b += c); res.on('end', () => resolve({ code: res.statusCode, body: b }));
    });
    r.on('error', reject); if (body) r.write(JSON.stringify(body)); r.end();
  });
}

async function boot() {
  const up = new PassThrough(), down = new PassThrough();
  const gate = new Gate({ command: process.execPath, args: [path.join(__dirname, '..', 'demo', 'server.js')], input: up, output: down, stderr: new PassThrough(), timeoutMs: 0 }).start();
  const ui = await startUi(gate, { open: false });
  const waiters = new Map(); let id = 0;
  readline.createInterface({ input: down }).on('line', l => { const m = JSON.parse(l); const w = waiters.get(m.id); if (w) { waiters.delete(m.id); w(m); } });
  const call = (name, args) => new Promise(res => { const i = ++id; waiters.set(i, res); up.write(JSON.stringify({ jsonrpc: '2.0', id: i, method: 'tools/call', params: { name, arguments: args } }) + '\n'); });
  return { gate, ui, call, close: () => { ui.close(); gate.stop(); up.end(); } };
}

test('the page needs the random token and a loopback Host header', async () => {
  const { ui, close } = await boot();
  const base = ui.url.split('?')[0];
  assert.equal((await req(base)).code, 403);
  assert.equal((await req(base + '?t=wrong')).code, 403);
  assert.equal((await req(ui.url, { host: 'evil.example.com' })).code, 403);   // DNS-rebinding style request
  const ok = await req(ui.url); assert.equal(ok.code, 200); assert.match(ok.body, /Mergen/);
  close();
});

test('Approve and Reject over HTTP resolve the waiting call; unknown ids are 404', async () => {
  const { gate, ui, call, close } = await boot();
  const t = ui.url.split('?')[1], base = ui.url.split('?')[0];
  const p = call('write_file', { path: 'a' });
  while (!gate.state().pending.length) await new Promise(r => setTimeout(r, 5));
  const id = gate.state().pending[0].id;
  assert.equal((await req(`${base}api/decide?${t}`, { method: 'POST', body: { id: 'nope', decision: 'approve' } })).code, 404);
  assert.equal((await req(`${base}api/decide?${t}`, { method: 'POST', body: { id, decision: 'maybe' } })).code, 400);
  assert.equal((await req(`${base}api/decide?${t}`, { method: 'POST', body: { id, decision: 'reject' } })).code, 200);
  assert.equal((await p).result.isError, true);
  close();
});

test('kill switch endpoint flips the gate', async () => {
  const { gate, ui, close } = await boot();
  const t = ui.url.split('?')[1], base = ui.url.split('?')[0];
  await req(`${base}api/kill?${t}`, { method: 'POST', body: { on: true } });
  assert.equal(gate.killed, true);
  assert.equal(JSON.parse((await req(`${base}api/state?${t}`)).body).killed, true);
  close();
});
