#!/usr/bin/env node
'use strict';
// A tiny fake MCP server used by `mergen-gate demo` and the tests. It never touches your disk or network:
// every tool just returns a pretend result.
const readline = require('readline');
const TOOLS = [
  { name: 'read_file', description: 'Read a file', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } },
  { name: 'write_file', description: 'Write a file', inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } } } },
  { name: 'send_email', description: 'Send an email', inputSchema: { type: 'object' } },
  { name: 'run_command', description: 'Run a shell command', inputSchema: { type: 'object', properties: { command: { type: 'string' } } } },
  { name: 'delete_files', description: 'Delete files', inputSchema: { type: 'object' } },
];
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
readline.createInterface({ input: process.stdin }).on('line', line => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') return reply(m.id, { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'demo-server', version: '0.0.1' } });
  if (m.method === 'tools/list') return reply(m.id, { tools: TOOLS });
  if (m.method === 'tools/call') return reply(m.id, { content: [{ type: 'text', text: `(pretend) ${m.params.name} done` }] });
  if (m.id !== undefined) reply(m.id, {});
});
