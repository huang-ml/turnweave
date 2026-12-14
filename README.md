# ![Turnweave](docs/assets/turnweave.webp)

**English** · [Tiếng Việt](docs/i18n/README.vi.md) · [简体中文](docs/i18n/README.zh-CN.md) · [日本語](docs/i18n/README.ja.md) · [한국어](docs/i18n/README.ko.md) · [Español](docs/i18n/README.es.md) · [Português (BR)](docs/i18n/README.pt-BR.md) · [Français](docs/i18n/README.fr.md) · [Deutsch](docs/i18n/README.de.md) · [Türkçe](docs/i18n/README.tr.md)

**Continue a Claude Code task in Codex and bring the result back.** Each agent keeps its own session, plugins, credentials and permissions. Turnweave passes the conversation and decisions the next agent needs.

[1.1.2](https://github.com/huang-ml/turnweave/releases/tag/v1.1.2) · Claude Code · Codex · Grok · Antigravity · OpenCode

## Install

Sign in to Codex to continue a saved Claude Code session. You can skip MCP for this workflow.

**macOS / Linux** · [Review the installer](https://github.com/huang-ml/turnweave/blob/main/install.sh)

```bash
curl -fsSL https://raw.githubusercontent.com/huang-ml/turnweave/main/install.sh | bash
```

Installs to `~/.local/bin` without `sudo`. If needed, the installer downloads a private copy of Node.js. Follow the printed `PATH` instructions if your shell cannot find `turnweave`.

**Or use npm**

The CLI requires Node.js 18.18 or later.

```bash
npm install --global turnweave@1.1.2
turnweave --version
```

## [Check your setup](docs/site/health-checks.md)

Open the project directory where you started Claude Code. Run `doctor` to check the installed agents, sign-in status, plugins and session files without changing your settings.

```bash
turnweave doctor
```

Under `Available routes`, look for `claude->codex`. `CONFIGURED` means the local checks passed for that route. `turnweave doctor --deep` sends a real prompt to each available agent and may use your quota.

If a plugin or skill is missing, you may see `NOT CONFIGURED`. You can still preview a saved transcript with `--no-import --dry-run`.

## Interactive session picker

Run this command in the directory where you started the conversation.

```bash
turnweave session
```

Start with `turnweave session claude` to see Claude Code sessions directly. Press `/` to filter by ID, date or lane and `r` to refresh. For the first switch to Codex, `t` toggles between importing history and sending text when both are available.

Use ↑/↓ and Enter to choose the original agent, a session, then the agent to continue with. Press `p` to preview the first user message, Esc to go back or `q` to quit. The last Enter starts the agent.

Run `turnweave sessions claude --check` to [check which sessions contain text](docs/site/troubleshooting.md#the-picker-reports-no-conversation-text) without printing messages. Look for `has-text` and press `p` in the picker to confirm the task.

If [Codex shows only `/clear`](docs/site/troubleshooting.md#codex-shows-only-clear-and-waits-for-a-task), run `turnweave session claude --no-import` and preview an earlier session with `p`. Choose the one that contains your task.

## Continue a saved session in Codex

List the project's Claude Code sessions, newest update first.

```bash
turnweave sessions claude
```

Replace `UUID` with the full session ID. Previewing reads the transcript without linking a session or starting Codex.

```bash
session_id='UUID'
turnweave handoff codex --from claude --session "$session_id" --no-import --dry-run
```

Check the preview, then run the handoff from the same directory to keep your uncommitted edits.

```bash
turnweave handoff codex --from claude --session "$session_id" --no-import && turnweave codex
```

- **`--no-import`** starts Codex with a limited prompt and a path to the full extracted text. Omit it from both commands to use the official OpenAI import plugin on the first switch.
- **`--include-memory`** adds up to 200 lines or 25 KiB of Claude’s project `MEMORY.md` for this handoff. Use `--full-memory` for the full index. Review it first. Its contents can appear in process arguments, local checkpoints and requests to the receiving provider.

## [Project instructions](docs/site/project-context.md)

Review the project files before switching. Use `--include-project` with `--from claude` to add the selected instructions and matching rules. Repeat `--path` for other files. A first native import may copy historical tool results. Use `--no-import` for a text handoff.

```bash
turnweave context scan claude
turnweave context diff claude codex --path src/main.ts
```

## Switch inside an agent

Run `turnweave doctor --fix` to review the hooks and skills before installing them. Start with `turnweave claude`, type `/turnweave codex` in Claude Code and use `$turnweave claude` in Codex to return. Each lane links one session per agent.

## [Do I need MCP?](docs/site/mcp.md)

Model Context Protocol (MCP) lets AI apps call external tools. The optional `turnweave-mcp` package lets an app check for pending handoffs and list supported agents. Searching saved text requires `--allow-content`.

## Run from source

Use Git and Node.js 20+ on macOS or Linux. Sign in to your agents. If you already have a checkout, start with `npm ci --ignore-scripts` in its root directory. The PATH change lasts for this terminal.

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave --version
```

---

[Guides](docs/README.md) · [Handoffs](docs/site/handoffs.md) · [Privacy](docs/site/privacy.md) · [Troubleshooting](docs/site/troubleshooting.md) · [Contributing](docs/DEVELOPMENT.md) · [MIT](LICENSE)
