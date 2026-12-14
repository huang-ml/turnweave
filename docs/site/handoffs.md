> Pick a conversation, preview what the next agent will receive and check delivery.

# Handoffs

A handoff connects two native conversations in the same lane. It can carry the departing agent's summary, decisions, open questions and conversation excerpts. Each agent keeps its own session ID, credentials, tools, plugins and permissions. Use the same working directory for both agents to keep uncommitted edits visible.

## Grok sessions

Turnweave reads legacy Grok JSONL files and detects unified Grok 2 sessions by ID and primary workspace. For a unified session it calls `grok export` to read conversation text. Check the handoff with `--dry-run --show-content` in a private terminal. The Markdown export uses headings to indicate speakers. A message with the same headings can be ambiguous.

Unified exports lack the legacy tool events, per-file audit and reliable end-of-turn signal. Exit Grok manually when prompted. The next agent can still receive your summary, conversation and Git changes.

## Choose an existing Claude Code session

Open a terminal in the directory where you ran Claude Code. A saved transcript is enough for the text-only path, even if Claude has stopped working.

```bash
turnweave sessions claude
```

The list contains full session IDs and modification times, most recent first. Use `--json` for scripts. Replace `UUID` below with the ID you chose.

```bash
session_id='UUID'
turnweave handoff codex --from claude --session "$session_id" --no-import --dry-run
```

The preview reports the delivery method, estimated size in bytes and planned files. It leaves project registration, session links, imports and checkpoints untouched. The estimate includes the checkpoint links and any adoption and audit notes. A first native import can reduce the final size because the preview still counts the history that Codex will import. A new project's storage paths and new conversation messages can also change the size.

After reviewing the preview, remove only `--dry-run`.

```bash
turnweave handoff codex --from claude --session "$session_id" --no-import && turnweave codex
```

On the first switch, `--no-import` opens a Codex thread with a bounded prompt and a path to the complete extracted conversation. For the native import path, omit `--no-import` in both commands. Turnweave then uses the official OpenAI Codex plugin for Claude Code. Later switches resume the linked thread with the changes it missed.

## Return to Claude Code

In a Codex session launched by Turnweave, use `$turnweave claude`. To start from a particular saved Codex thread, run `turnweave sessions codex` and use its ID below. Check that the Claude plugin and hooks are installed with `turnweave doctor`.

```bash
session_id='UUID'
turnweave handoff claude --from codex --session "$session_id" --dry-run
```

After reviewing the preview, run the following in the same shell.

```bash
turnweave handoff claude --from codex --session "$session_id" && turnweave claude
```

## Select a lane

Each lane can link one session per agent. Turnweave checks the recorded project directory and requires one matching transcript. If a different session is already linked, run `turnweave lane new another-task` first. See [lanes and worktrees](./lanes.md) for file isolation.

A handoff stays on the lane selected at the start, even when a second terminal switches the project's default lane. If that lane has been removed or moved to a worktree, reopen the intended lane in its working directory and preview again. Automatic discovery respects explicit unlinks and sessions already linked in another lane.

`--from` can recover work from an agent that hit a quota limit or crashed. For an unlinked session, `--adopt` accepts a discovered candidate. Use `--session` when you know the specific ID. The two options are mutually exclusive.

## Review project guidance

Use [project context](./project-context.md) to inspect instructions, review scoped rules, compare skills and MCP server names, or attach selected Markdown. Native imports may include old file contents returned by tools. Use `--no-import` for text-only preparation before the first switch.

## Include project memory

Add `--include-memory` to both the preview and handoff with `--from claude`. The first 200 lines or 25 KiB of the project index are included by default. Add `--full-memory` for the whole index or repeat `--memory-note NAME.md` to include individual notes. The reader respects `CLAUDE_CONFIG_DIR` and rejects missing, linked or empty files. Linked notes are never followed automatically. Repeat the flag for a later snapshot.

Review the file first. Its contents may appear in process arguments, local checkpoints and model requests. A long snapshot may only fit in the full checkpoint. See [privacy and retention](./privacy.md).

## Inspect delivery

Turnweave marks transferred text as untrusted historical material. Review unexpected instructions or commands before acting. The receiving model may still follow misleading text.

- `turnweave status` shows links, recent switches and pending delivery.
- `turnweave inspect` shows the last handoff's audit with failures first. Use `--lane NAME` to inspect another lane.
- `turnweave clean --dry-run` previews checkpoint removal. Pending work is protected.
- `turnweave unlink <agent>` forgets a link after the lane's launcher exits. The native session stays on disk.
