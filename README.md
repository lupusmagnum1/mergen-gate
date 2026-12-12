<div align="center">

# Mergen Gate

### An approval wall for AI agents.
Put it in front of any MCP server (and Claude Code's own tools). Every risky call waits for your **Approve**, with a diff, a kill switch and receipts.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Node 18+](https://img.shields.io/badge/node-18%2B-339933)](package.json)
[![Dependencies: 0](https://img.shields.io/badge/dependencies-0-brightgreen)](package.json)
[![Windows · macOS · Linux](https://img.shields.io/badge/Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-supported-lightgrey)](#)

<img src="https://raw.githubusercontent.com/lupusmagnum1/mergen-gate/main/docs/demo.gif" alt="Mergen Gate: a write shows its diff, a risky email and rm -rf get rejected, kill switch and receipts" width="720">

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

### Easiest: Claude Code (MCP servers **and** built-in tools)

```bash
npx mergen-gate install            # dry run: shows what it would change, writes nothing
npx mergen-gate install --apply    # wraps your stdio MCP servers + adds the PreToolUse hook (backups kept)
npx mergen-gate install --undo --apply   # puts everything back
```

The hook puts the same approval card in front of Claude Code's own `Bash`, `Write` and `Edit` tools, which MCP wrapping alone cannot see. Everything shares **one approval page** (a small local daemon starts on first use).

### Wrap one MCP server by hand

Anything after `--` is the server's normal command.

```bash
claude mcp add files -- npx -y mergen-gate -- npx -y @modelcontextprotocol/server-filesystem ~/projects
```

Claude Desktop / Cursor / any client with a JSON config:

```json
{
  "mcpServers": {
    "files": {
      "command": "npx",
      "args": ["-y", "mergen-gate", "--shared", "--", "npx", "-y", "@modelcontextprotocol/server-filesystem", "/path/to/projects"]
    }
  }
}
```

`--shared` sends decisions to the one shared page instead of opening a page per server. Drop it for a standalone page.

### Remote (HTTP) MCP servers

```bash
npx mergen-gate http https://example.com/mcp      # prints a local URL: point your client at it
```

Streamable HTTP including SSE responses. Bearer tokens and other headers pass through untouched.

## What you get

| | |
|---|---|
| **Approval card** | what, who (client name), exact arguments, loud warnings |
| **Diff preview** | for file writes and edits you see the lines that change, not just a path (sensitive paths like `.env` are never read for the preview) |
| **Timed / folder approvals** | "allow this tool for 30 min" or "allow in this folder for 30 min". Critical calls are never remembered |
| **Rug-pull detection** | tool definitions are pinned on first sight. If a server later changes a description or schema, calls to that tool become critical until you accept the change |
| **Lethal-trifecta warning** | a session that read private data **and** untrusted content (web, mail, issues) and is now sending data out gets flagged critical |
| **Output injection scan** | tool results that tell the agent to ignore its instructions raise an alert and flag later risky calls. `--block-injection` refuses the output instead of warning |
| **Loop breaker + budget** | the same changing call 8x in a minute is blocked (`--repeat`); `--max-writes` caps a session |
| **Profiles** | `--profile paranoid` (ask for everything), `balanced` (default), `relaxed` (also auto-allow writes inside the project folder) |
| **Headless / CI** | `--headless`: reads pass, everything else is denied, nobody is waited for |
| **Reports** | `mergen-gate report --since 24h`, `--html report.html`, `--json`. `--webhook <url>` POSTs every receipt |
| **Notifications / phone** | `--notify` for a desktop notification; `--lan` also serves the page on your private network and prints a **QR code** to open it on your phone (token required, plain HTTP: trusted networks only) |
| **Kill switch + receipts** | one click refuses everything; every call logged with secrets replaced by `[hidden]` |

### Options

| Option | What it does |
|---|---|
| `--profile <p>` | `paranoid`, `balanced` (default), `relaxed` |
| `--ask-all` | same as `--profile paranoid` |
| `--shared` | use the shared approval page (starts it if needed) |
| `--headless` | never wait for a human (CI) |
| `--timeout <sec>` | reject if nobody answers (default 180, `0` = wait forever) |
| `--repeat <n>`, `--max-writes <n>` | loop breaker and session budget |
| `--block-injection` | refuse tool output that looks like an injection |
| `--webhook <url>`, `--notify`, `--lan` | outward channels (all opt-in) |
| `--port <n>`, `--no-open`, `--log <file>`, `--pin-file <file>` | housekeeping |

More setups (Cursor, Claude Desktop, CI, phone approval): [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md).

## How it works

Mergen Gate is a transparent proxy. The agent thinks it is talking to the real server; the real server thinks it is talking to the agent. Only `tools/call` requests are held for a decision. A call is classified from the tool name, its arguments and the server's own `readOnlyHint` / `destructiveHint` annotations (the stricter signal wins, so a server cannot talk its way past the gate). Approved calls are forwarded untouched. Rejected ones never reach the server; the agent receives a clear "Blocked by Mergen Gate" error so it can explain or try something else.

`npm run bench` runs the classifier against `bench/cases.json`. Those labels were written by the author, so the score measures consistency and regressions, **not** accuracy on tools nobody has seen. Add your own servers' tool names to the file.

## Honest limits

- It guards **tool calls that go through it**: servers you wrap and (with the hook) Claude Code's `Bash`/`Write`/`Edit`. Other built-in tools, other agents' built-ins, and servers you did not wrap are not covered.
- It is a gate, **not a sandbox**. Once you approve a call, the server does whatever it does.
- Classification and injection/trifecta detection are **heuristics** on names, arguments and text. They catch the common cases, not a determined attacker. A tool can still be misjudged. Use `--profile paranoid` for sensitive servers.
- The lethal-trifecta check is per wrapped session and name-based ("this tool looks like it reads the web"); it cannot know what a tool really touches.
- Pinning is trust-on-first-use: it detects a server *changing* its tools, not one that was malicious from the start.
- The legacy two-endpoint SSE transport is not supported (Streamable HTTP is). JSON-RPC batches that contain tool calls are allowed or blocked as a whole.
- `--lan` serves plain HTTP with a secret token. Use it on a network you trust.
- Desktop notifications and the hook rely on the OS and on Claude Code's hook protocol; if the shared page cannot be reached, the hook falls back to Claude Code's own prompt, and wrapped MCP calls are rejected (fail closed).
- Not built: OpenTelemetry export (use `--webhook` or the JSONL receipts), a hosted/cloud version.
- Early version (0.2). Feedback and bug reports are very welcome.

## Part of Mergen OS

Mergen Gate is the approval wall extracted from [Mergen OS](https://github.com/lupusmagnum1/mergen-os), a local-first AI assistant that asks before it acts.

## License

MIT
