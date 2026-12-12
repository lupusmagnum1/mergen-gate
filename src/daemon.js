'use strict';
// One shared approval page for every agent, hook and wrapped server on this machine.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { home, daemonFile, receiptsFile, pinsFile } = require('./home');
const { Core } = require('./core');
const { startUi } = require('./server');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const BIN = path.join(__dirname, '..', 'bin', 'mergen-gate.js');

function readInfo() { try { return JSON.parse(fs.readFileSync(daemonFile(), 'utf8')); } catch { return null; } }
async function ping(info) {
  if (!info) return false;
  try { return (await fetch(`http://127.0.0.1:${info.port}/api/ping?t=${info.token}`, { signal: AbortSignal.timeout(800) })).ok; } catch { return false; }
}

async function ensureDaemon() {
  let info = readInfo();
  if (await ping(info)) return info;
  const child = spawn(process.execPath, [BIN, 'serve', '--quiet'], { detached: true, stdio: 'ignore', windowsHide: true, env: process.env });
  child.on('error', () => {}); child.unref();
  for (let i = 0; i < 60; i++) {
    await sleep(100); info = readInfo();
    if (await ping(info)) return info;
  }
  throw new Error('could not start the Mergen Gate daemon');
}

async function runDaemon(o = {}) {
  const core = new Core({ label: 'shared approval page', logFile: receiptsFile(), pinFile: pinsFile(), ...o.core });
  const ui = await startUi(core, { port: o.port, open: o.open !== false, lan: o.lan });
  fs.mkdirSync(home(), { recursive: true });
  fs.writeFileSync(daemonFile(), JSON.stringify({ port: ui.port, token: ui.token, pid: process.pid }));
  const cleanup = () => { try { const i = readInfo(); if (i && i.pid === process.pid) fs.unlinkSync(daemonFile()); } catch { /* gone */ } };
  process.on('exit', cleanup);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
  // quit after a long idle period so a forgotten daemon does not linger forever
  let idleSince = Date.now(); const clientsProbe = setInterval(() => {
    if (core.pending.size) idleSince = Date.now();
    if (Date.now() - idleSince > (o.idleMs || 4 * 3600e3)) process.exit(0);
  }, 60000); clientsProbe.unref();
  core.on('receipt', () => { idleSince = Date.now(); });
  return { core, ui };
}

module.exports = { ensureDaemon, runDaemon, readInfo, ping };
