> Let an AI app inspect a project's handoff status and available agents through a read-only MCP server.

# MCP companion

[Model Context Protocol (MCP)](https://modelcontextprotocol.io/docs/getting-started/intro) is an open standard that lets AI apps use external tools. The optional `turnweave-mcp` package lets a compatible app answer questions like “Is anything waiting for Codex?” or “Which agents does Turnweave support?”

For a [session handoff](./handoffs.md), use the Turnweave CLI alone. You can also check the project yourself with `turnweave status`.

## Install the server

On macOS or Linux, use the [Bash installer](./getting-started.md) with `--with-mcp`. If you have already used the installer, rerun it with the same prefix.

```bash
curl -fsSL https://raw.githubusercontent.com/huang-ml/turnweave/main/install.sh | bash -s -- --with-mcp
```

For an npm installation, use Node.js 20 or later. Install the CLI and companion at the same version, from the same registry and in the same npm prefix.

```bash
npm install --global turnweave@1.1.2 turnweave-mcp@1.1.2
```

For GitHub Packages, use the [matching scoped packages](./getting-started.md). A source checkout already includes the companion after `npm ci --ignore-scripts`.

## Connect an AI app

The app starts `turnweave mcp` as a local process and communicates over standard input and output (stdio). For clients that use an `mcpServers` JSON object, replace the example project path with the absolute path to your own project.

```json
{
  "mcpServers": {
    "turnweave": {
      "command": "turnweave",
      "args": ["mcp", "--project", "/absolute/path/to/project"]
    }
  }
}
```

If the app cannot find `turnweave` on its PATH, set `command` to the absolute path of the executable. For a source checkout on macOS or Linux, use the absolute path to `scripts/turnweave`. After connecting, ask the app to call `turnweave_status`. A result of `{"state":"absent"}` means Turnweave has no saved state for the selected project yet.

## What the app can read

| Tool | Availability | Result |
| --- | --- | --- |
| `turnweave_status` | Default | Linked agents, lanes, pending work and recent switches |
| `turnweave_adapters` | Default | Supported agents and their declared capabilities |
| `turnweave_search` | Requires `--allow-content` | Matching snippets from saved checkpoints, up to 20 by default and 100 per call |

The default tools omit conversation text. Append `--allow-content` to the server's `args` only if the app and its model may read potentially private snippets. The server cannot switch agents, launch a session or acknowledge delivery through these tools.

The separate [handoff option](./project-context.md) `--include-mcp` passes only the names of MCP servers declared in the source project. It leaves each agent's server configuration, credentials and permissions in place.

## Project scope

The server fixes the project at startup and verifies the directory identity before and after each read. It refuses to start if the directory identity cannot be verified and withholds results if the directory is replaced.

The companion and any installed adapter plugins run as local code with your account's permissions. Only use packages and clients you trust. Treat any returned text as data.
