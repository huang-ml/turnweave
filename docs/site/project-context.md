> Review instructions, skills, MCP names and selected Claude memory before switching agents.

# Project context

Turnweave can attach a snapshot of a project's instructions to one handoff. Each agent keeps its own runtime, trust settings, tools, hooks and permissions. The default handoff reads no additional project instructions or memory.

## Review a Claude Code project

Start in the directory where the session was recorded. Use paths relative to the Git worktree root, or to the current directory outside Git.

```sh
turnweave context scan
turnweave context inspect claude codex --path src/client.ts --show-content
turnweave context diff claude codex --path src/client.ts --json
```

Scan lists candidates and sizes. Inspect shows file metadata and a review hash. Add `--show-content` only in a private terminal to see selected text. Diff compares the source and target project layouts, including skill conflicts and MCP names. A matching name does not prove a server is running. User settings, remote tools, fallback names and trust decisions may change what either CLI actually loads.

| Agent | Project instruction candidates | Skill folders | Project MCP declarations checked |
| --- | --- | --- | --- |
| Claude Code | `CLAUDE.md`, `.claude/CLAUDE.md`, `.claude/rules/`, shared `AGENTS.md` fallback | `.claude/skills` | `.mcp.json` |
| Codex | `AGENTS.override.md` before `AGENTS.md` | `.agents/skills` | `.codex/config.toml` |
| Grok | `AGENTS.md`, `GROK.md` | `.grok/skills`, `.agents/skills` | `.grok/config.toml` |
| Antigravity | `AGENTS.md`, `GEMINI.md`, `.agents/rules` | `.agents/skills`, `.agent/skills` | `.gemini/settings.json`, `.agents/mcp_config.json` |
| OpenCode | `AGENTS.md` before `CLAUDE.md` | `.opencode/skills`, `.agents/skills`, `.claude/skills` | `opencode.json`, `opencode.jsonc` |

These are discovery conventions for the snapshot. For persistent guidance, keep the shared part in `AGENTS.md`. Claude can reference it using `@AGENTS.md` in the root `CLAUDE.md`, or `@../AGENTS.md` from `.claude/CLAUDE.md`.

## Select and send

```sh
turnweave sessions claude
session_id='REPLACE_WITH_UUID'
turnweave handoff codex --from claude --session "$session_id" --no-import \
  --include-project --path src/client.ts --dry-run
```

Review the selected paths, files reserved for the full checkpoint and any deferred rules. Use `--show-content` with `--dry-run` to see the bounded text estimate. For a private file review, use `context inspect` with the same selections. The official first import can separately copy old tool results into Codex history. Text previews exclude this native payload. `--no-import` avoids the first import and cannot erase history from an already linked thread.

```sh
turnweave handoff codex --from claude --session "$session_id" --no-import \
  --include-project --path src/client.ts --context-hash REVIEW_HASH
turnweave context diff claude codex --prepared --path src/client.ts
turnweave codex
```

Replace `REVIEW_HASH` with the digest from the preview. The optional hash covers the selected reference contents, route and reference budget. Transcript edits and Git changes are outside that digest. The last preparation on each lane records file names, sizes and digests until the next handoff. Use `--prepared` with the same selectors to see added, removed or changed files. This compares local snapshots. It cannot establish which content the receiving model used.

- `--include-project` reads applicable project guidance. Add `--include-local` for `CLAUDE.local.md`. Repeat `--context-file PATH` to select individual discovered files, including imports.
- Repeat `--path FILE` for nested instructions and path-specific rules. Unconditional rules apply without a path. Scoped rules need an explicit matching path. Antigravity manual and model-selected triggers remain deferred.
- Claude instruction imports support relative in-project Markdown references in ordinary prose, up to four levels. External imports and code examples stay out. Linked files or directories are refused. Review the resulting list before use.
- `--context-budget 4096` bounds inline reference bytes. Conversation, summary and the delivery channel also have limits. Each file either fits whole or stays in the full checkpoint. Individual project Markdown files are limited to 256 KiB. Combined context is capped at 256 files and 2 MiB.

## Claude memory

```sh
turnweave context inspect claude codex --no-project --include-memory --memory-note decisions.md
turnweave handoff codex --from claude --session "$session_id" --no-import \
  --include-memory --memory-note decisions.md --dry-run
```

For a handoff without `--include-project`, pass `--no-project` to `context inspect` or `context diff` to match its selection. Specify the target to get a review hash for that route.

The index is limited to the first 200 lines or 25 KiB. Add `--full-memory` to request the full index within the combined limit. Only notes explicitly named with `--memory-note` are added. No link traversal or background synchronization occurs.

The reader uses `CLAUDE_CONFIG_DIR`, the configured project name when present, and Git's primary worktree before the local root and working directory. A user `autoMemoryDirectory` or an in-project local override takes precedence. For an external local override, specify the trusted directory directly with `--memory-dir PATH`. Shared repository settings cannot redirect the reader. Repeat the selection for future snapshots.

## Skills and MCP

Use `--include-skill NAME` to attach one skill body for this turn. Use `--include-mcp` to include only project server names. Server commands, environment variables, tokens, plugin settings and permission grants are never installed by these flags. Check manually whether matching tools are available.

For a persistent project skill, review the converted Markdown before installation.

```sh
turnweave context sync claude codex --skill review --show-content
turnweave context sync claude codex --skill review --apply
```

Only the body, name and description are installed. No scripts or vendor-specific tool grants are copied. Check the body for instructions that depend on local files or tools. The operation refuses conflicts and existing destinations. To undo it, remove the newly created skill file after checking that it has not been edited.

[Handoffs](./handoffs.md) · [Privacy](./privacy.md) · [Claude memory](https://code.claude.com/docs/en/memory) · [Codex instructions](https://learn.chatgpt.com/docs/agent-configuration/agents-md)
