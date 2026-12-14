> Install the CLI, review integrations and switch agents inside a project.

# Getting started

## Install a beta

Use Node.js 20 or later. For the CLI alone, install `turnweave@1.0.0-beta.1`. To include [MCP](./mcp.md), install both packages in the same prefix.

```bash
npm install --global turnweave@1.0.0-beta.1 turnweave-mcp@1.0.0-beta.1
turnweave --version
turnweave doctor
```

You can also download the two unscoped tarballs and `SHA256SUMS` from [GitHub Releases](https://github.com/huang-ml/turnweave/releases). Compare the files' SHA-256 hashes with the corresponding entries and install from their directory.

```bash
npm install --global ./turnweave-1.0.0-beta.1.tgz ./turnweave-mcp-1.0.0-beta.1.tgz
```

For GitHub Packages, follow [GitHub's npm registry setup](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry) for the `@huang-ml` scope. Use both scoped names together.

```bash
npm install --global @huang-ml/turnweave@1.0.0-beta.1 @huang-ml/turnweave-mcp@1.0.0-beta.1
```

## Set up a checkout

Install Git and Node.js 20 or later. Run these commands in a macOS or Linux terminal. If you already have a checkout, start with `npm ci` from the Turnweave root.

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave --version
turnweave doctor
```

The PATH change lasts for this terminal and its children. In a new terminal, repeat the `export` from the checkout. You can also run the absolute path to `scripts/turnweave`. The wrapper puts its directory on PATH for child agents so their hooks find the same checkout.

For a system-wide command, run `npm link` at the checkout root. This also creates a Windows command shim with npm. Check `turnweave --version` before installing hooks.

## Review integrations

`turnweave doctor --fix` asks before making changes. Depending on the agents installed, it offers the Claude Code plugin and session hooks, the OpenAI import plugin, the shared `$turnweave` skill and Codex configuration. Read any proposed allow rule before accepting it. In Codex, review hooks with `/hooks`.

To install just the Claude Code plugin from GitHub, first make sure `turnweave --version` works in the terminal where you start Claude Code. Skip these commands if you already installed the local marketplace through `doctor --fix`.

```bash
claude plugin marketplace add huang-ml/turnweave
claude plugin install turnweave@turnweave
```

Restart Claude Code after installation. The plugin supplies the skill and hooks. The hooks still need the Turnweave CLI on PATH.

Turnweave uses separate local settings and a separate runtime store. Existing native Claude and Codex conversations remain in their original locations. To reconnect one, follow the [session selection guide](./handoffs.md).

## Start a conversation

From your project's original working directory, run `turnweave claude` or `turnweave codex`. When you want to switch, use the command inside the current agent.

| Current agent | Example | Destination |
| --- | --- | --- |
| Claude Code | `/turnweave codex` | Codex |
| Codex | `$turnweave claude` | Claude Code |
| Grok, Antigravity or OpenCode | `$turnweave codex` | Codex |

The launcher waits for the departing agent to finish its turn. If you started the agent outside Turnweave, open the target yourself after preparing the handoff. Use `turnweave status` to check linked sessions and pending work.

## Agent options

Place agent options after the agent name, for example `turnweave claude --model sonnet`. Use `--tw-save-args` to keep launch options for this project and `--tw-clear-args` to forget them. Turnweave reserves session management flags and explains which options it drops.
