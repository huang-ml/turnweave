# Turnweave MCP companion

Use this optional [Model Context Protocol (MCP)](https://modelcontextprotocol.io/docs/getting-started/intro)
server to let an AI app check pending handoffs and list supported agents.
For a Claude Code to Codex handoff in the terminal, the Turnweave CLI alone is enough.

## Install

On macOS or Linux, the [Bash installer](https://github.com/huang-ml/turnweave/blob/main/install.sh) can install both packages for your account.

```bash
curl -fsSL https://raw.githubusercontent.com/huang-ml/turnweave/main/install.sh | bash -s -- --with-mcp
```

For npm, use Node.js 20 or later and install matching versions together.

```bash
npm install --global turnweave@1.0.0 turnweave-mcp@1.0.0
```

The GitHub Packages pair uses `@huang-ml/turnweave` and `@huang-ml/turnweave-mcp`.
See the [installation guide](https://github.com/huang-ml/turnweave/blob/main/docs/site/getting-started.md) for registry setup and tarball installation.

## Connect an AI app

Configure the app to start `turnweave mcp --project /absolute/path/to/project`
over standard input and output (stdio). The process waits for the app's requests.
If your app uses `mcpServers`, replace both paths in this example.

```json
{
  "mcpServers": {
    "turnweave": {
      "command": "/absolute/path/to/turnweave",
      "args": ["mcp", "--project", "/absolute/path/to/project"]
    }
  }
}
```

For a source checkout, run `npm ci --ignore-scripts` in the repository root.
On macOS or Linux, use the absolute path to `scripts/turnweave` as the command.

## Read-only MCP

The project is fixed at startup. Tools cannot choose another directory. By
default only `turnweave_status` and `turnweave_adapters` are exposed. Neither starts
agents, acknowledges delivery, nor initializes a missing project. No network
listener is opened and Git is not required.

Add `--allow-content` explicitly to expose `turnweave_search`. This lets the host
and its model read potentially private checkpoint snippets. It returns at most
100 matching records (20 by default) and the number of omitted results.
The limit bounds the returned snippets. The underlying local scan can read
more records. Search stays within the selected project's store. Status can report
explicitly linked worktree lanes. There is no general file-reading tool.

## Runtime and trust

Treat local evidence as untrusted data. Adapter plugins specified in
`TURNWEAVE_ADAPTERS` run as local code at startup. Unset it for built-ins only.

The companion implements Turnweave MCP API 1. It uses the official MCP SDK,
Zod and a Node 20-compatible Hono pin. These dependencies are isolated from
the CLI runtime. Automatic discovery supports npm sibling
installations. For isolated layouts (pnpm/Yarn PnP), set the MCP host environment
`TURNWEAVE_MCP_MODULE` to the trusted absolute companion `index.mjs` path,
with that package's dependencies/loader available. Turnweave does not search CWD
or install code automatically. Missing, unloadable and incompatible companions
produce distinct errors. Full pnpm/PnP setup is not claimed verified.

The companion runs with your local account's permissions. The CLI supplies
the search callback only with `--allow-content`. That setting controls what
the server exposes to the app. Installed code still has local file access.
