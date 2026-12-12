'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');
const readline = require('readline');
const { PassThrough } = require('stream');
const { Gate } = require('../src/proxy');

const SERVER = path.join(__dirname, '..', 'demo', 'server.js');

function setup(o = {}) {
  const up = new PassThrough(), down = new PassThrough(), err = new PassThrough();
  const gate = new Gate({ command: process.execPath, args: [SERVER], input: up, output: down, stderr: err, timeoutMs: 0, ...o }).start();
  const waiters = new Map(); let id = 0;
  readline.createInterface({ input: down }).on('line', l => { const m = JSON.parse(l); const w = waiters.get(m.id); if (w) { waiters.delete(m.id); w(m); } });
  const rpc = (method, params) => new Promise(res => { const i = ++id; waiters.set(i, res); up.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); });
  const call = (name, args = {}) => rpc('tools/call', { name, arguments: args });
  const pending = () => new Promise(res => { const t = () => { const p = gate.state().pending; if (p.length) res(p[0]); else setTimeout(t, 5); }; t(); });
  return { gate, rpc, call, pending, up, close: () => { gate.stop(); up.end(); } };
}

test('non-tool messages and read-only calls pass through untouched', async () => {
  const { gate, rpc, call, close } = setup();
  const init = await rpc('initialize', {});
  assert.equal(init.result.serverInfo.name, 'demo-server');
  const list = await rpc('tools/list', {});
  assert.equal(list.result.tools.length, 5);
  const r = await call('read_file', { path: 'a' });
  assert.equal(r.result.isError, undefined); assert.match(r.result.content[0].text, /read_file done/);
  assert.equal(gate.state().counts.auto, 1);
  close();
});

test('a risky call waits, and Approve forwards it to the real server', async () => {
  const { gate, call, pending, close } = setup();
  const p = call('write_file', { path: 'x.txt', content: 'hi' });
  const rec = await pending();
  assert.equal(rec.tool, 'write_file'); assert.equal(rec.status, 'pending');
  assert.equal(gate.resolve(rec.id, 'approved'), true);
  const r = await p;
  assert.match(r.result.content[0].text, /write_file done/);
  assert.equal(gate.state().counts.approved, 1);
  close();
});

test('Reject never reaches the server and tells the agent why', async () => {
  const { gate, call, pending, close } = setup();
  const p = call('run_command', { command: 'ls' });
  gate.resolve((await pending()).id, 'rejected');
  const r = await p;
  assert.equal(r.result.isError, true); assert.match(r.result.content[0].text, /Blocked by Mergen Gate.*rejected/);
  assert.equal(gate.state().counts.rejected, 1);
  close();
});

test('kill switch rejects everything waiting and refuses every new call until it is turned off', async () => {
  const { gate, call, pending, close } = setup();
  const p = call('send_email', { to: 'a@b.c' });
  await pending();
  gate.setKill(true);
  assert.match((await p).result.content[0].text, /kill switch/);
  assert.match((await call('delete_files', {})).result.content[0].text, /kill switch/);
  gate.setKill(false);
  const p2 = call('write_file', {}); gate.resolve((await pending()).id, 'approved'); assert.equal((await p2).result.isError, undefined);
  close();
});

test('always-allow is remembered per tool, but never for critical calls', async () => {
  const { gate, call, pending, close } = setup();
  const p = call('write_file', { path: 'a' }); gate.resolve((await pending()).id, 'approved', { remember: true }); await p;
  const again = await call('write_file', { path: 'b' });                 // no pending: passes straight through
  assert.equal(again.result.isError, undefined); assert.equal(gate.state().pending.length, 0);
  const c = call('write_file', { path: '~/.ssh/id_rsa' });               // critical: asks again
  const rec = await pending(); assert.equal(rec.critical, true);
  gate.resolve(rec.id, 'rejected'); await c;
  close();
});

test('--ask-all asks even for reads', async () => {
  const { gate, call, pending, close } = setup({ mode: 'ask-all' });
  const p = call('read_file', { path: 'a' });
  gate.resolve((await pending()).id, 'approved'); await p;
  assert.equal(gate.state().counts.auto, 0);
  close();
});

test('nobody answers: the call times out and is blocked', async () => {
  const { call, close } = setup({ timeoutMs: 80 });
  const r = await call('write_file', {});
  assert.equal(r.result.isError, true); assert.match(r.result.content[0].text, /in time/);
  close();
});

test('pending records never contain secrets; receipts are written to the log file', async () => {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gate-')), 'r.jsonl');
  const { gate, call, pending, close } = setup({ logFile: log });
  const p = call('send_email', { to: 'a@b.c', api_key: 'sk-live-SECRET' });
  const rec = await pending();
  assert.equal(rec.args.api_key, '[hidden]'); assert.ok(!JSON.stringify(gate.state()).includes('SECRET'));
  gate.resolve(rec.id, 'rejected'); await p;
  const line = JSON.parse(fs.readFileSync(log, 'utf8').trim());
  assert.equal(line.tool, 'send_email'); assert.equal(line.status, 'rejected'); assert.ok(!JSON.stringify(line).includes('SECRET'));
  close();
});
