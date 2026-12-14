# ![Turnweave](docs/assets/turnweave.webp)

**English** · [Tiếng Việt](docs/i18n/README.vi.md) · [简体中文](docs/i18n/README.zh-CN.md) · [日本語](docs/i18n/README.ja.md) · [한국어](docs/i18n/README.ko.md) · [Español](docs/i18n/README.es.md) · [Português (BR)](docs/i18n/README.pt-BR.md) · [Français](docs/i18n/README.fr.md) · [Deutsch](docs/i18n/README.de.md) · [Türkçe](docs/i18n/README.tr.md)

**Continue a Claude Code task in Codex and bring the result back.** Each agent keeps its own session, plugins, credentials and permissions. Turnweave passes the conversation and decisions the next agent needs.

[1.0.0](https://github.com/huang-ml/turnweave/releases/tag/v1.0.0) · Claude Code · Codex · Grok · Antigravity · OpenCode

## Install

Use Node.js 20 or later. For the optional MCP server, install `turnweave-mcp@1.0.0` alongside the CLI.

```bash
npm install --global turnweave@1.0.0
turnweave --version
```

## Run from source

Use Git and Node.js 20+ on macOS or Linux. Sign in to your agents. If you already have a checkout, start with `npm ci` in its root directory. The PATH change lasts for this terminal.

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave doctor
```

In the same terminal, switch to the directory where you started Claude Code. List sessions by last update, newest first.

```bash
turnweave sessions claude
```

## Continue a saved session in Codex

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

---

[Guides](docs/README.md) · [Handoffs](docs/site/handoffs.md) · [Privacy](docs/site/privacy.md) · [Troubleshooting](docs/site/troubleshooting.md) · [Contributing](docs/DEVELOPMENT.md) · [MIT](LICENSE)
