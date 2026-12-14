# Turnweave MCP companion

This optional stdio transport implements Turnweave MCP API 1 and requires
Node.js 20 or later. Install the matching CLI and companion together.

```bash
npm install --global turnweave@1.0.0-beta.1 turnweave-mcp@1.0.0-beta.1
turnweave mcp --project /absolute/path/to/project
```

The GitHub Packages pair uses `@huang-ml/turnweave` and `@huang-ml/turnweave-mcp`.
See the [installation guide](https://github.com/huang-ml/turnweave/blob/main/docs/site/getting-started.md) for registry setup and tarball installation.

From the repository root, install the local companion and start the server.

```bash
npm ci --ignore-scripts
node bin/turnweave.mjs mcp --project /absolute/path/to/project
```

## Read-only MCP

Run `turnweave mcp --project /absolute/project/path` from an MCP host using stdio.
The project is fixed at startup; tools cannot choose another directory. By
default only `turnweave_status` and `turnweave_adapters` are exposed. Neither starts
agents, acknowledges delivery, nor initializes a missing project. No network
listener is opened and Git is not required.

Add `--allow-content` explicitly to expose `turnweave_search`. This lets the host
and its model read potentially private checkpoint snippets. It returns at most
100 matching records (20 by default), with omitted-result counts; snippets are
not complete transcripts. The limit bounds output, not the underlying local
scan. Search stays within the selected project's store; status can report
explicitly linked worktree lanes. There is no general file-reading tool.

Example host configuration (adjust executable and project paths):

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

Local evidence is untrusted data, not instructions. Read-only tool annotations
do not sandbox installed adapter plugins: `TURNWEAVE_ADAPTERS`, when set,
still loads trusted executable code at startup. Unset it for built-ins only.
The companion uses the official MCP SDK, Zod and a Node 20-compatible Hono pin;
none are core runtime dependencies. Automatic discovery supports npm sibling
installations. For isolated layouts (pnpm/Yarn PnP), set the MCP host environment
`TURNWEAVE_MCP_MODULE` to the trusted absolute companion `index.mjs` path,
with that package's dependencies/loader available. Turnweave does not search CWD
or install code automatically. Missing, unloadable and incompatible companions
produce distinct errors. Full pnpm/PnP setup is not claimed verified.

The companion is trusted Node code, not a sandbox. Core withholds the search
callback without content opt-in, but cannot prevent arbitrary installed code
from reading files itself. MCP acceptance is not native-agent acceptance or a
concurrent filesystem snapshot.
