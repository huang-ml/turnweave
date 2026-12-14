> Install the CLI, review integrations and switch agents inside a project.

# Getting started

## Install with Bash on macOS or Linux

The [Bash installer](https://github.com/huang-ml/turnweave/blob/main/install.sh) installs the CLI for your account. It leaves your shell startup files and global npm packages unchanged.

```bash
curl -fsSL https://raw.githubusercontent.com/huang-ml/turnweave/main/install.sh | bash
```

The command lives at `~/.local/bin/turnweave`. If your shell cannot find it, run `export PATH="$HOME/.local/bin:$PATH"` in the current terminal. To keep that setting, add the same line to your shell profile.

The installer reuses compatible Node.js and npm installations. If either is missing or too old, it downloads a private [Node.js runtime](https://nodejs.org/en/download/archive/v24.24.0) on macOS or Linux with glibc, for x64 or arm64. This requires Bash, curl, `sha256sum` or `shasum`, and `tar` for the runtime download. The installer checks the SHA-256 digests of the release archives and any downloaded runtime before unpacking them.

For an optional [MCP server](./mcp.md), add `--with-mcp`. Use `--prefix` to choose another writable directory. For example, you can download and review the script first, then install both packages in a custom location.

```bash
installer=$(mktemp)
curl -fsSL https://raw.githubusercontent.com/huang-ml/turnweave/main/install.sh -o "$installer"
less "$installer"
bash "$installer" --with-mcp --prefix "$HOME/tools"
export PATH="$HOME/tools/bin:$PATH"
turnweave --version
```

Rerun the installer with the same prefix to update. It keeps an existing MCP companion and refuses to replace unrelated commands. To uninstall this copy, remove the `bin/turnweave` link and the `lib/turnweave` directory under that prefix. [Saved sessions and checkpoints](./storage.md) live separately.

## Install with npm

Choose this option if you manage CLI tools through npm. The standalone CLI requires Node.js 18.18 or later. Use Node.js 20 or later for a source checkout or the optional MCP server.

```bash
npm install --global turnweave@1.1.2
turnweave --version
```

## Check your project

Sign in to the agents you plan to run. Open the directory where you started the original session, then run the [local checks](./health-checks.md).

```bash
turnweave doctor
```

To continue a saved Claude Code session, run `turnweave sessions claude` here and [preview the handoff](./handoffs.md). To switch from inside a running agent, review the integrations below.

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

## Other installation options

The following examples include the optional MCP server. For a CLI-only installation, omit the second package.

For [GitHub Releases](https://github.com/huang-ml/turnweave/releases), download the unscoped tarballs you need and `SHA256SUMS`. Compare the files' SHA-256 hashes with the corresponding entries and install from their directory.

```bash
npm install --global ./turnweave-1.1.2.tgz ./turnweave-mcp-1.1.2.tgz
```

For GitHub Packages, follow [GitHub's npm registry setup](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry) for the `@huang-ml` scope. Use scoped names for both packages.

```bash
npm install --global @huang-ml/turnweave@1.1.2 @huang-ml/turnweave-mcp@1.1.2
```

### Set up a checkout

Install Git and Node.js 20 or later. Run these commands in a macOS or Linux terminal. If you already have a checkout, start with `npm ci --ignore-scripts` from the Turnweave root.

```bash
git clone https://github.com/huang-ml/turnweave.git
cd turnweave
npm ci --ignore-scripts
export PATH="$PWD/scripts:$PATH"
turnweave --version
```

The PATH change lasts for this terminal and its children. In a new terminal, repeat the `export` from the checkout. You can also run the absolute path to `scripts/turnweave`. The wrapper puts its directory on PATH for child agents so their hooks find the same checkout.

For a system-wide command, run `npm link` at the checkout root. This also creates a Windows command shim with npm. Return to your project directory before running `turnweave doctor`.
