> A read-only MCP server over stdio, in a separate package, exposing metadata unless you opt into content.

# MCP companion

Use Node.js 20 or later. A development checkout installs `turnweave-mcp` from `packages/mcp` as a local development dependency. From the checkout root, run the following to start the server for a project.

```bash
npm ci --ignore-scripts
node bin/turnweave.mjs mcp --project /absolute/path/to/project
```

A standalone installation needs the companion package alongside the core CLI.
The npm CLI resolves `turnweave-mcp`. The GitHub Packages CLI resolves
`@huang-ml/turnweave-mcp`. Install the [matching pair](./getting-started.md#install-a-beta)
with the same version, registry and prefix.

## Metadata by default

`turnweave mcp` exposes metadata: what is linked, what lanes exist, what changed. It does **not** expose the content of your conversations unless you pass `--allow-content`, which enables a content search callback that otherwise does not exist at all.

The default is not a setting you can forget to check. Without the flag, the capability is absent.

## Identity is re-checked on every call

The server refuses to start without a verifiable directory creation identity, and compares device, inode and creation time **before each tool call** rather than trusting the check it made at startup. A server that has been up for six hours has had six hours for the ground to move underneath it.

If the project it was serving is replaced, results are withheld rather than reported from somewhere else.

## What it is not

The companion is trusted executable code running on your machine, not a sandbox. It is a way to let an MCP-speaking client read this project's turnweave state; it is not an isolation boundary, and nothing about installing it reduces what a client can do once it has your data.
