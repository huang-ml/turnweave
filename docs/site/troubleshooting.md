> Recover an interrupted handoff, check the runtime for Claude hooks and understand current limitations.

# When something goes wrong

## Claude reports `/bin/sh: node: not found`

The shell running a Claude hook could not find Node.js. With the default curl installation, Turnweave can use its own runtime even when your shell cannot find `node`. In a terminal where you start Claude directly, check the private runtime and add it to the current shell if present.

```bash
if [ -x "$HOME/.local/lib/turnweave/node" ]; then
  export PATH="$HOME/.local/lib/turnweave:$PATH"
fi
node --version
turnweave doctor
```

If Node.js is still missing, install a supported runtime or use the directory for your custom install prefix. Restart Claude from this terminal. The Turnweave launcher adds the runtime directory for Claude children automatically. It cannot change a shell or Claude session that was already running.

## The Claude session is missing from Codex

Codex lists its own conversations. Run `turnweave session claude` from the directory where the Claude conversation started, choose the session and select Codex. The first transfer can import the history or send extracted text. A session with no user or assistant text cannot supply a conversation yet. Try a message in Claude and press `r` to reload. See [Handoffs](./handoffs.md) for the manual workflow.

## The picker reports `No conversation text`

Claude Code can save a session ID for a local command, including `/clear`. The session still opens in Claude. To find the previous task, run `turnweave session claude`, use ↑/↓ to select an earlier session and press `p` to check its first user prompt. After sending a new message in Claude, press `r` to reload the list. Switching to `--no-import` cannot supply missing messages.

To check the whole list at once, use `turnweave sessions claude --check`. This option is available in 1.1.2 and later. To try it from a source checkout, stay in your Claude project and run `node /path/to/turnweave/bin/turnweave.mjs sessions claude --check`.

The check reads local Claude transcripts for the current project. It prints IDs, update times and a status. Add `--json` for the same fields in JSON. No prompts are printed, no agent is launched and session links stay unchanged.

| Status | What to do |
| --- | --- |
| `has-text` | Preview the session with `p`. The check stops at the first transferable message. |
| `clear`, `commands` | Choose an earlier conversation or send a new request in Claude. |
| `protocol`, `non-text`, `empty` | Only setup, handoff, non-text or empty records were found. Send a text message in Claude. |
| `unreadable`, `too-large` | Reopen the session in Claude and check that the transcript has finished writing. Keep the original file. |

## Codex shows only `/clear` and waits for a task

`<EXTERNAL SESSION IMPORTED>` marks the end of the native import. Check what appears above it. The Turnweave update below it contains only supplementary context, so zero additional messages can be normal. The supplementary checkpoint also omits the imported history.

If you see only `/clear`, exit Codex and run the following in the original project directory with the same OS account you used for Claude.

```bash
turnweave session claude --no-import
```

Press `p` to preview a session's first user message. Choose the conversation that shows the task you recognize, press Enter, then choose Codex. Use Esc to go back or `r` to reload. Turnweave leaves the previous session in place. The flag sends extracted text on a new transfer. It cannot restore messages from another session or reimport an already linked thread.

If the expected messages are already visible above the marker, tell Codex which task to continue. For example, ask it to identify the last unfinished change and suggest the next test.

## An agent crashed or ran out of quota before handing off

Its work is not lost. Turnweave builds a delta from the agent's own session files on disk, not from the running process — the agent being alive was never what a handoff needed.

`turnweave status` names any agent holding work that never made it out, with the command to free it:

```
Antigravity has work that was never handed off. It is saved, not lost:
turnweave handoff claude --from antigravity
```

That works from any terminal, with the stuck agent open, closed, or hours in the past. `--from` names the departing agent explicitly instead of inferring it, which is the entire point: the agent that would normally announce itself is the one that cannot.

## A delta was routed to a hook that never fired

The launcher says so when the session ends, and names the file the context is still sitting in. Nothing is lost and the next handoff carries it again.

For Codex this usually means its hooks have not been trusted yet. Review them once with `/hooks`.

## You want to know what the previous agent actually did

`turnweave inspect` renders the audit written beside the last delta: commands with their outcomes, failures first, files changed and read.

Each agent contributes what its own record can yield, and the output says plainly where an agent is **blind** rather than leaving an empty column that reads as "nothing happened". That distinction is deliberate and it runs through the whole tool.

## Mutations refuse with a locking error

If the native backend cannot load, writes refuse and reads keep working:

```
Native locking is unavailable on <platform>/<arch>; mutation refused.
… Read-only inspection remains available.
```

There is no degraded PID-only mode, because a degraded lock is not a slower lock — it is an absent one. Reinstall with optional dependencies enabled for your platform, then run `turnweave doctor --json`.

## A command exits 2

That is not a failure. Code `2` means the operation needs explicit confirmation, and the command prints the exact form to retry with. See [exit codes](./configuration.md).

## Known limits

Worth knowing before you hit them:

- Vendor session formats can change in a point release without warning. `turnweave doctor` checks compatibility; it cannot prevent the change.
- OpenCode has no supported API, so Turnweave writes into its internal SQLite store and checks the schema first. An incompatible OpenCode release fails closed with a diagnostic.
- Locks, ordered writes and flushes survive process death and interruption. They are not a claim about power-loss durability on every filesystem and controller.
- Experimental adapters are candidates, not supported agents, and release acceptance deliberately ignores them.
