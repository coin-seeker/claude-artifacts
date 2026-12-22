English | [한국어](README.ko.md)

# claude-artifacts

`claude-artifacts` is an MCP server and CLI for creating, refining and downloading Claude artifacts: 3D models, slides, documents, spreadsheets, designs and more. It drives [Artifacts on claude.ai](https://claude.ai/artifacts) through a dedicated Google Chrome profile, the Chrome DevTools Protocol (CDP) and `playwright-core`. You sign in with your own account. Generation counts against your plan's usage.

**Unofficial:** This project isn't affiliated with or endorsed by Anthropic. Changes to the live web app can break the automation. Follow Anthropic's terms and use it at your own risk.

## Features

- Create artifacts, refine them with follow-up prompts or generate several variants in parallel.
- Choose `3d`, `slides`, `doc`, `sheet`, `data`, `whiteboard` or `design` (default). Only Design requires exactly one of `designSystem` or `withoutDesignSystem: true`.
- Submit with `wait: false` and poll `artifact_check` instead of keeping a tool call open.
- Pull files locally with revision history or render a headless PNG preview. See [Preview and pull](docs/preview-and-pull.md).
- Sync a design-system package and verify its contents with SHA-256.
- Let the server choose an account based on available quota for new work, or specify an account yourself.
- Run common tasks from the CLI without an MCP client.

## Supported artifacts

| `type` | Creates | Default exports |
|---|---|---|
| `3d` | 3D models | STL, 3MF, STEP |
| `slides` | Presentations | PPTX, PDF |
| `doc` | Documents | Markdown, DOCX |
| `sheet` | Spreadsheets | CSV of the active sheet (UTF-8 BOM), XLSX |
| `design` (default) | Web and app designs | None, `artifact_pull` downloads the project files |
| `data`, `whiteboard` | Data artifacts and whiteboards (not tested live) | None |

Claude doesn't offer GLB export for 3D models. Docs and Sheets have no project files, so edit them with prompts through `artifact_iterate`.

## Requirements

- Node.js 22+, Git and either Bun (recommended, `bun.lock` included) or npm.
- Google Chrome and a claude.ai account with access to [Artifacts](https://claude.ai/artifacts).
- Tested on macOS. The default Chrome path is `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`.
- On Linux, set `CLAUDE_DESIGN_CHROME` to the Chrome executable. Design-system sync and ZIP pulls require `/usr/bin/zip`. Windows is untested.

## Install with your AI agent

Paste this into Claude Code, Codex, OpenCode, Cursor or another coding agent. The [installation guide](docs/llm-install.md) leaves sign-in to you.

```text
Install the claude-artifacts MCP server for me by following this guide step by step:
https://raw.githubusercontent.com/coin-seeker/claude-artifacts/main/docs/llm-install.md
Ask me before any step the guide marks as a human step (signing in to claude.ai).
```

## Manual install

```bash
git clone https://github.com/coin-seeker/claude-artifacts.git ~/.local/share/mcp-servers/claude-artifacts
cd ~/.local/share/mcp-servers/claude-artifacts
bun install --frozen-lockfile
pwd -P
```

If you use npm, substitute `npm install` for the Bun command. `playwright-core` doesn't download a browser.

Run the [browser-free smoke test in step 4](docs/llm-install.md) with `DIR="$(pwd -P)"`. Expect `claude-artifacts: 19 tools`. Then register the server in your client and sign in as described below.

## Client configuration

Replace `/ABS/PATH/claude-artifacts` with the absolute path printed by `pwd -P`. Merge the entry into your existing config, then restart the client. For a non-default Chrome path, see step 5 of the [installation guide](docs/llm-install.md).

### Claude Code

```bash
claude mcp add --scope user --transport stdio claude-artifacts -- node /ABS/PATH/claude-artifacts/src/server.mjs
claude mcp list
```

### Codex CLI

`~/.codex/config.toml`:

```toml
[mcp_servers.claude-artifacts]
command = "node"
args = ["/ABS/PATH/claude-artifacts/src/server.mjs"]
startup_timeout_sec = 30
tool_timeout_sec = 360
```

### OpenCode

Check `opencode --version`. Use one format in `~/.config/opencode/opencode.json` or `opencode.jsonc`.

V2 (`mcp.servers`): the default execution timeout is 12 hours. This example sets it to six minutes.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "claude-artifacts": {
        "type": "local",
        "command": ["node", "/ABS/PATH/claude-artifacts/src/server.mjs"],
        "timeout": { "execution": 360000 }
      }
    }
  }
}
```

V1 (legacy `mcp.<name>`):

```json
{ "mcp": { "claude-artifacts": { "type": "local", "command": ["node", "/ABS/PATH/claude-artifacts/src/server.mjs"], "enabled": true, "timeout": 360000 } } }
```

### Cursor

`~/.cursor/mcp.json`:

```json
{ "mcpServers": { "claude-artifacts": { "type": "stdio", "command": "node", "args": ["/ABS/PATH/claude-artifacts/src/server.mjs"] } } }
```

### Claude Desktop

On macOS, open `~/Library/Application Support/Claude/claude_desktop_config.json` or choose Settings > Developer > Edit Config.

```json
{ "mcpServers": { "claude-artifacts": { "command": "node", "args": ["/ABS/PATH/claude-artifacts/src/server.mjs"] } } }
```

If the app can't find Node.js, replace `node` with the absolute path from `which node`. Quit the app completely and relaunch it.

### Tool-call timeouts

Allow at least 360 seconds per tool call. `artifact_login` can wait up to 290 seconds for you to sign in, `artifact_check` accepts `waitSec` up to 240, and create, pull and preview can exceed 60 seconds. Startup timeouts are separate in most clients.

| Client | Tool-call timeout setting | Default | What to do |
|---|---|---|---|
| Claude Code | `MCP_TOOL_TIMEOUT` in ms, set for the `claude` process or in `~/.claude/settings.json` `env` | 100,000,000 ms | Nothing, unless you lowered it. Keep it at `360000` or more. |
| Codex CLI | `tool_timeout_sec` per server, in seconds | 60 s | Set `tool_timeout_sec = 360`. |
| OpenCode V2 | `timeout.execution` per server or `mcp.timeout.execution`, in ms | 12 hours | Nothing, unless you lowered it. |
| OpenCode V1 | Per-server `timeout` or `experimental.mcp_timeout`, in ms | 60,000 ms | Set `"timeout": 360000`. |
| Cursor | Not documented officially | - | - |
| Claude Desktop | Not documented officially | - | - |

## First sign-in

From the repository, run the following command or call `artifact_login` in your client:

```bash
node src/server.mjs login
```

A visible Chrome window opens only if the dedicated profile is signed out. Sign in to claude.ai yourself. The server then reuses the profile headlessly by default. To add another account, call `artifact_login({"account":"<name>"})`.

**AI agents must never enter credentials or verification codes, read cookies or open the Chrome profile directory.**

## Tools

| Tool | Purpose |
|---|---|
| `artifact_types` | Discover type keys, titles, slugs and creation capabilities. |
| `artifact_login` | Start human sign-in if needed and report the masked account email. |
| `artifact_accounts` | Check sign-in status, quota, blocked accounts and the recommended account. |
| `artifact_list` | List all types or filter by `type`, with optional file statistics. |
| `artifact_create` | Create or reuse by account, type and name. Accepts local attachments on creation. |
| `artifact_variants` | Submit variants asynchronously, up to three at a time. |
| `artifact_iterate` | Send a follow-up prompt, including live Docs and Sheets edits. |
| `artifact_pull` | Download project files and exports by ID or name. Plain pulls can save revisions. |
| `artifact_preview` | Render HTML as a PNG of a page or selected region. |
| `artifact_get` | Read one artifact file. |
| `artifact_status` | Get a conversation summary and the last speaker's role. |
| `artifact_check` | Check generation progress and whether the project needs input. |
| `artifact_answer` | Answer a pending `AskUserQuestion` on the same turn. Verified live on chat, not on Cowork. |
| `artifact_edit` | Apply and verify literal file edits in a turn that counts against usage. |
| `artifact_delete` | Delete a remote artifact. Requires an explicit user request and `confirm: true`. |
| `design_system_sync` | Sync and verify a package, or just check it with `verifyOnly: true`. |
| `design_system_list` | List the account's design systems. |
| `artifact_history` | Read prompt turns and costs, including prompts entered on claude.ai. |
| `artifact_usage` | Check today's artifact publish count and remaining allowance per account. |

### Typical workflow

1. Call `artifact_create` with `{"type":"3d","prompt":"Build a 40 mm cube","wait":false}`. Keep the returned `projectId`.
2. Poll `artifact_check` with that ID while `generating`. For `AskUserQuestion`, show the user `requiresAction[].questions` and send their answers with `artifact_answer`. If confirmation times out, check again before retrying.
3. On `done`, call `artifact_pull` with the ID. Check `files`, `exportedFiles` and any `exportErrors` separately.
4. Send feedback with `artifact_iterate` using the same ID and `wait: false`, then check again.

Set `exports: false` to skip the [default exports](#supported-artifacts) or `exports: ["stl"]` to select formats. See [reference](docs/reference.md) for revision rules and compatibility aliases.

## CLI

Run these from the repository. Replace `<projectId>` with an actual ID. Use `answer` only for a pending question, with the exact question text from `check`.

```bash
node src/server.mjs types
node src/server.mjs list --type 3d --details
node src/server.mjs create "Build a 40 mm cube" --type 3d --no-wait
node src/server.mjs list-systems
node src/server.mjs check <projectId>
node src/server.mjs answer <projectId> '{"Side length?":"40 mm"}'
node src/server.mjs pull <projectId> --export stl --export step
```

## Key environment variables

The variables and cache directories keep their `CLAUDE_DESIGN_` and `claude-design-mcp` names so existing profiles and settings continue to work.

| Variable | Default and purpose |
|---|---|
| `CLAUDE_DESIGN_CHROME` | `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`, the executable. |
| `CLAUDE_DESIGN_PROFILE` | `~/.cache/claude-design-mcp/chrome-profile`, the main account's dedicated profile. |
| `CLAUDE_DESIGN_CDP_PORT` | `9377`, the main account's debugging port. |
| `CLAUDE_DESIGN_STATE_DIR` | `~/.cache/claude-design-mcp`, session and artifact indexes and quota cache. |
| `CLAUDE_DESIGN_DIR` | Current working directory, the output root for pulls and previews. |
| `CLAUDE_DESIGN_HEADLESS` | On. Set `0` to use an off-screen Chrome window. |
| `CLAUDE_DESIGN_IDLE_CLOSE_MS` | `1200000` (20 minutes), MCP only. Set `0` to keep Chrome running. |
| `CLAUDE_DESIGN_HISTORY_DIR` | `~/.local/share/opencode-dashboard/claude-design-history`, local call history. |
| `CLAUDE_DESIGN_SELECTION_CONFIG` | `${XDG_DATA_HOME:-~/.local/share}/opencode-dashboard/auto-switch.json`, account selection rules. |
| `CLAUDE_DESIGN_AUTO_APPROVE` | On. Set `0` to disable automatic Cowork tool approvals and the switch to `bypassPermissions`. |

The author's `opencode-dashboard` integration is optional. The server works independently, uses defaults for missing settings files and lets you override these paths. See the [full operator reference](docs/reference.md) for all variables and options.

## Data and privacy

The Chrome profile holds your sign-in session. Account tools never return cookies or raw email addresses. Keep the profile, state directory and call history private: `events.ndjsonl` in the history directory records prompts verbatim.

Pulled files and previews normally go under `<CLAUDE_DESIGN_DIR>/<project>/`. Plain pulls save changed revisions under `<CLAUDE_DESIGN_DIR>/.revisions/<projectId>/<revisionId>/`. Passing `dir` or requesting a ZIP skips the snapshot.

## Troubleshooting

- **Chrome not found:** Set `CLAUDE_DESIGN_CHROME` to the absolute executable path in the server environment.
- **Port 9377 in use:** Set `CLAUDE_DESIGN_CDP_PORT` to a free port for both the CLI and the client.
- **Signed out or session expired:** Run `node src/server.mjs login` again.
- **Headless Chrome rejected:** Set `CLAUDE_DESIGN_HEADLESS=0` and restart the client.
- **Client times out:** Check the tool-call timeout, not just startup. Use `wait: false` and poll `artifact_check` for long generations.

## License

[MIT](LICENSE)
