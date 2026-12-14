---
name: turnweave
description: Hand this session off to another coding agent (turnweave)
argument-hint: codex | grok | antigravity | opencode
allowed-tools: Bash(turnweave handoff:*), Bash(turnweave doctor:*), Bash(turnweave status:*)
disable-model-invocation: true
---

The user wants to hand this session off to another coding agent via turnweave.
Target agent: $ARGUMENTS

Follow these steps exactly:

1. If no target was given, ask which agent to hand off to and stop until they
   answer. Otherwise take the target as written.

2. Write a SUMMARY of this conversation for the agent taking over, covering only
   what happened since the last turnweave point.

   Turnweave already carries the transcript, the git changes and a record of
   every command that ran. What it cannot carry is which of that mattered, and
   you are the only thing that knows. So do not list what happened; say what it
   means.

   Cover what was decided and why, what was tried and rejected, what is in
   flight, and what is unresolved. Say what the next agent should verify first.
   Where you are not certain, say so rather than writing it as settled: a summary
   that sounds equally sure of everything is worse than one that marks its own
   soft spots, because the reader cannot tell which parts to check.

   Length is yours to judge. There is no item count and no sentence limit. The
   only limit is a byte budget, and the command will tell you the number if you
   go past it. Do not summarise the whole project, only what happened since the
   turnweave brought you here; if nothing of substance happened, say that in a line.

3. Compose two short notes as well:
   - DECISIONS: the concrete decisions made, including rejected approaches and why.
   - NEXT: the current objective and any unresolved questions.
   Both semicolon-separated. These are the scannable form of what the summary
   says at length, not a replacement for it.

4. Run this command with the Bash tool (single call), with the requested agent as
   the target:

   turnweave handoff <target> --summary "<SUMMARY>" --decisions "<DECISIONS>" --next "<NEXT>"

   For requests to carry project instructions, use the explicit source agent
   with `--from` and add `--include-project`. Select matching rules with
   `--path <repo-relative-file>`. Use `--dry-run` to check the file list first.
   Carry private overrides, memory, skill text or MCP names only when requested.
   Never install skills or change permissions as part of a handoff.
   For Claude to Codex, mention that the first native import can preserve
   old tool results. For text-only requests use `--from claude --no-import`.
   Otherwise let Turnweave choose the route and keep the default flags.

5. If the command fails because the summary is too large, it says so and gives
   both numbers. Shorten it yourself and run the same command again, ONCE. Do not
   loop: if the second attempt is refused as well, show the user the error and
   stop. Turnweave will not shorten it for you, deliberately, because cutting
   from the front keeps your opening and drops your reasoning.

6. If the command fails AND its error output mentions `--adopt`, this session
   was not recorded by the plugin hook and was discovered heuristically: relay
   the error's timestamps to the user (never IDs), ask them to confirm the
   found transcript belongs to this conversation, and ONLY after an explicit
   yes rerun the exact same command with `--adopt` appended. For any other
   failure, show the user the exact error output and stop. Do not improvise
   other workarounds.

7. If it succeeds, reply with exactly one short sentence like
   "Handing off to Codex — Turnweave will switch automatically." and END YOUR
   TURN immediately. Do not run any further tools. Turnweave launcher detects
   the completed turn and performs the switch; never mention session or thread IDs.
