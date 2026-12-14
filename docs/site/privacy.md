> Know which records stay on this computer, which may reach a provider and how to remove old checkpoints.

# Privacy and retention

Turnweave runs locally without telemetry or a required hosted service. Each agent uses its configured account and provider. Any context delivered to that agent can become part of a model request.

## Local records

The [runtime store](./storage.md) lives outside the project by default. It holds native session references, progress markers, recovery journals, launch options and pending handoffs. Native history remains in each agent's own storage.

| Record | What it may contain |
| --- | --- |
| Full checkpoint | Conversation text, decisions and any project memory explicitly included |
| Audit | Commands, arguments, exit codes, file names and project paths |
| Saved launch options | Values supplied with `--tw-save-args` |
| Startup prompt | Bounded context that may be visible in local process arguments |

Keep credentials out of launch flags and project memory. When using `--include-memory`, read the project's `MEMORY.md` before preparing the handoff. This flag controls the additional file read. Sensitive text already present in the transcript can still be transferred.

## Outside this computer

- The receiving agent can send context to its provider. Live checks such as `turnweave verify`, `turnweave doctor --deep` and `turnweave eval --live codex` use real provider requests and can consume quota.
- [Artifact export](./artifacts.md) creates a local file. Review the result carefully because automatic redaction can miss sensitive content. [Sharing](./sharing.md) contacts a server you choose. Deliver decryption keys separately.
- The optional [MCP companion](./mcp.md) exposes metadata by default. Enabling content search lets the client read excerpts from saved checkpoints.

## Clean up

Run `turnweave clean --dry-run` to inspect the proposed removals before running `turnweave clean`. Default retention keeps the newest twenty handoff groups and anything younger than seven days. Pending deliveries are protected. Use `--lane NAME` to limit the scope. Abandoned staging files have a separate preview with `turnweave clean --staging --dry-run`.

Cleaning checkpoints leaves native conversation history and any copies already sent to providers or shared elsewhere intact.
