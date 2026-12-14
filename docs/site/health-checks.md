> Check a project's setup, interpret route status and choose when to send live test prompts.

# Doctor, verify and adapters

## Check a project

Run this command in the directory where you started the original session.

```bash
turnweave doctor
```

The report checks agent CLIs, sign-in indicators, plugins, hooks, storage and session readability. The default check leaves configuration unchanged and sends no model prompts.

When a session is available, Turnweave tries to parse it using the installed version's reader. A new project can have no sessions yet. A session with zero messages has no conversation text to transfer yet. For OpenCode, the report checks for `sqlite3` and a compatible local store. Some CLIs offer no reliable local sign-in check. An unknown sign-in status means you may need to verify access in the agent itself.

Under `Available routes`, find the direction you want, such as `claude->codex`. The terminal shows routes between installed agents. `turnweave doctor --json` includes all directed routes and diagnostics for missing agents.

| Status | What to do |
| --- | --- |
| `CONFIGURED` | The route passed the local checks. [Preview the session](./handoffs.md) to check which conversation you selected. |
| `NOT CONFIGURED` | Review the missing items under each agent. If only a plugin or skill is missing, you can still preview a saved Claude transcript with `--no-import --dry-run`. |
| `SESSION UNREADABLE` | Check the session warning, original project directory and transcript location. Confirm Turnweave can still read the agent's session format. |

The first Claude Code → Codex switch has a separate import check. If the official plugin is missing, `turnweave session claude` offers a text handoff. For the manual command, use `--no-import` or install the official import plugin.

## Choose a diagnostic

| Command | When to use it |
| --- | --- |
| `turnweave doctor --fix` | Review missing [integrations](./getting-started.md) in an interactive terminal. Turnweave asks before installing plugins, skills, hooks or a Codex allow rule. |
| `turnweave doctor --deep` | Test whether available agents answer a real prompt. Look for `LIVE` or `BROKEN` under each agent. These calls can consume provider quota. |
| `turnweave doctor --json` | Read the report from a script. Inspect the specific route you need, since a different route can pass. |

## Verify the installation

`turnweave verify` sends live prompts and checks session readers, native locking, storage and every directed route between installed agents. It requires at least two agents. `--all` requires all five built-in agents and 20 routes. A failed check produces a nonzero exit code. Use `--json` for a machine-readable report.

Live probes run in a separate temporary directory to keep the project's latest session intact. Each CLI must exit successfully and return the requested answer. The report gives a short failure category and omits raw provider output. Check access errors in the provider's CLI. To confirm that the destination received the right context, test a [handoff](./handoffs.md) separately.

## Evaluation

`turnweave eval` runs deterministic context-quality tests without calling agents. Add `--live` for synthetic recall tests that use provider quota. The `--scenario decision` option checks decisions, reasons and omitted context. The `--scenario summary` option evaluates an agent-written summary in a second fresh session.

For the capabilities declared by each adapter, see the [adapter contract](./adapters.md).
