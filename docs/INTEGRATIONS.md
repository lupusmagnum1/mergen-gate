# Integrations

Until `mergen-gate` is published to npm, replace `npx -y mergen-gate` with `node /path/to/mergen-gate/bin/mergen-gate.js`.

## Claude Code
`mergen-gate install --apply` does both parts: wraps stdio servers in `~/.claude.json` / `.mcp.json` and adds this hook to `~/.claude/settings.json`:

```json
{ "hooks": { "PreToolUse": [ { "matcher": "Bash|Write|Edit|MultiEdit|NotebookEdit",
  "hooks": [ { "type": "command", "command": "npx -y mergen-gate hook", "timeout": 600 } ] } ] } }
```

Read-only calls produce no output (Claude Code's normal flow applies). Approved calls answer `allow`; rejected ones `deny` with the reason. If the shared page cannot be reached the hook answers `ask`.

## Claude Desktop / Cursor / Windsurf
Edit the client's MCP JSON and wrap each server (see README). `mergen-gate install` also handles Claude Desktop's config.

## Remote MCP servers
`mergen-gate http https://host/mcp`, then point the client's server URL at the printed `http://127.0.0.1:<port>/mcp`.

## CI / unattended runs
```bash
mergen-gate --headless -- npx -y some-mcp-server
```
Reads pass, everything else is denied and written to the receipts file. Check results with `mergen-gate report --json`.

## Phone approval
`mergen-gate serve --lan` prints a URL for your private network. Open it on your phone. Plain HTTP with a secret token: trusted networks only.

## Webhook
`--webhook https://example.com/hook` POSTs each receipt as JSON (fire-and-forget, 3 s timeout).

## README badge
```
[![Guarded by Mergen Gate](https://img.shields.io/badge/guarded%20by-Mergen%20Gate-28d9ec?style=flat&labelColor=05070b)](https://github.com/lupusmagnum1/mergen-gate)
```
(Replace the link once the repository exists.)
