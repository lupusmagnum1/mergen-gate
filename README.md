<div align="center">

# Mergen Gate

### An approval wall for AI agents.
Put it in front of any MCP server. Every risky tool call waits for your **Approve**. Kill switch and receipts included.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Node 18+](https://img.shields.io/badge/node-18%2B-339933)](package.json)
[![Dependencies: 0](https://img.shields.io/badge/dependencies-0-brightgreen)](package.json)
[![Windows · macOS · Linux](https://img.shields.io/badge/Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-supported-lightgrey)](#)

<img src="docs/approval.png" alt="Mergen Gate asking for approval before an agent runs rm -rf ~/Downloads/*" width="720">

</div>

---

## Why

Coding agents are great until one runs `rm -rf` in the wrong folder, emails the wrong person, or reads your `.env`. Most clients ask for permission in a tiny terminal prompt you learn to click through. Mergen Gate gives you one clear card instead: **what** the agent wants, the **exact arguments**, and a loud warning when it looks dangerous.

- **Reads pass, everything else asks.** `read_file`, `list_*`, `search_*` go through. Writes, deletes, commands and anything that sends or publishes wait for you.
- **Critical calls never auto-pass.** `rm -rf`, `sudo`, `curl | sh`, SSH keys, `.env`, `DROP TABLE`, force-push: shown in red, and "always allow" is disabled for them.
- **Kill switch.** One click refuses everything, now and until you turn it off.
- **Receipts.** Every call is logged to `~/.mergen-gate/receipts.jsonl` (secrets such as `api_key` and `password` are replaced with `[hidden]`). One button copies a shareable summary.
- **Local only.** The page listens on `127.0.0.1` with a random token. No account, no cloud, no telemetry, zero dependencies.

## Try it in 10 seconds (nothing real is touched)

```bash
npx mergen-gate demo
```

A pretend agent talks to a pretend server through the real gate. Approve or reject in the browser and watch the terminal.

## Use it with your agent

Wrap the MCP server you already use. Anything after `--` is the server's normal command.

**Claude Code**

```bash
claude mcp add files -- npx -y mergen-gate -- npx -y @modelcontextprotocol/server-filesystem ~/projects
```

**Claude Desktop / Cursor / any client with a JSON config**

```json
{
  "mcpServers": {
    "files": {
      "command": "npx",
      "args": ["-y", "mergen-gate", "--", "npx", "-y", "@modelcontextprotocol/server-filesystem", "/path/to/projects"]
    }
  }
}
```

The first time the agent asks for something risky, the approval page opens in your browser. The URL is also printed to stderr.

### Options

| Option | What it does |
|---|---|
| `--ask-all` | Ask for every call, even read-only ones |
| `--timeout <sec>` | Reject if nobody answers (default 180, `0` = wait forever) |
| `--port <n>` | Fixed port for the approval page |
| `--no-open` | Do not open the browser automatically |
| `--log <file>` | Where to write receipts |

## How it works

Mergen Gate is a transparent stdio proxy. The agent thinks it is talking to the real server; the real server thinks it is talking to the agent. Only `tools/call` requests are inspected. A call is classified from the tool name, its arguments and the server's own `readOnlyHint` / `destructiveHint` annotations (the stricter signal wins, so a server cannot talk its way past the gate). Approved calls are forwarded untouched. Rejected ones never reach the server; the agent receives a clear "Blocked by Mergen Gate" error so it can explain or try something else.

## Honest limits

- It guards **MCP tool calls through the servers you wrap**. It does not control an agent's built-in tools (for example a client's own shell or editor) or servers you did not wrap.
- It is a gate, **not a sandbox**. Once you approve a call, the server does whatever it does.
- Classification is a heuristic on names and arguments. Unknown tools ask by default, but a cleverly named tool can still be misjudged. Use `--ask-all` for sensitive servers.
- stdio servers only for now (no HTTP/SSE transport yet).
- Early version (0.1). Feedback and bug reports are very welcome.

## Part of Mergen OS

Mergen Gate is the approval wall extracted from [Mergen OS](https://github.com/lupusmagnum1/mergen-os), a local-first AI assistant that asks before it acts.

## License

MIT
