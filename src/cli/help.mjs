import { DEFAULT_KEEP_GROUPS, DEFAULT_MAX_AGE_DAYS } from "../clean.mjs";
import { AGENT_IDS, adapterFor } from "../agents/index.mjs";
import { bold } from "../util.mjs";
import fs from "node:fs";

export const VERSION = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;

// Wide enough for the longest command label there actually is. This was a fixed
// 16, which fitted every agent until one was called antigravity and its
// description ran into its name. A fifth agent would have found it again.
const LABEL_WIDTH = Math.max(
  ...AGENT_IDS.map((a) => a.length + " [flags]".length),
  "doctor [--fix]".length,
  "verify [--all] [--json]".length,
  "eval --live codex [--json]".length,
  "release-check [--json]".length,
  "artifact export <file>".length,
  "artifact import <file>".length,
  "artifact cache <file>".length,
  "search <text>".length,
  "storage plan [--json]".length,
  "project adopt <id>".length,
  "status [--json]".length,
  "lane attach <name> --worktree <path>".length,
  "handoff <agent> [flags]".length,
  "internal-hook <event>".length
) + 2;
/** Column the descriptions start in: "  " + "turnweave " + the widest label. */
const COL = 2 + "turnweave ".length + LABEL_WIDTH;
const cmd = (label) => `  ${`turnweave ${label}`.padEnd(COL - 2)}`;
const cont = " ".repeat(COL);

export const HELP = `${bold("Turnweave")} ${VERSION} — Continue coding across agents.

Usage:
${cmd("")}Resume the active lane or start one in Claude Code
${AGENT_IDS.map((a) => `${cmd(`${a} [flags]`)}Launch ${adapterFor(a).displayName} with its own flags`).join("\n")}
${cmd("doctor [--fix]")}Check agents, auth, plugins and routes ( --fix bootstraps,
${cont}--deep asks each agent a real one-line question )
${cmd("verify [--all] [--json]")}Smoke-test installed agents; --all requires every supported agent
${cmd("eval [--json]")}Evaluate deterministic context-quality fixtures (no agent calls)
${cmd("eval --live codex [--json]")}Run opt-in synthetic live recall (provider usage applies)
${cont}--scenario decision tests final decisions, reasons and omitted context
${cont}--scenario summary measures an agent-written summary in a second fresh session
${cmd("release-check [--json]")}Check release gates; --ci verifies HEAD on GitHub
${cmd("release-prepare [--beta]")}Run full or beta acceptance for this commit and package pair
${cmd("release-check --evidence")}Verify local acceptance without calling agents or GitHub
${cmd("artifact export <file>")}Export redacted context; --sign-key <pem> adds an Ed25519 signature
${cmd("artifact import <file>")}Verify; --verify-key <pem> requires trusted signing, --apply stages it
${cmd("artifact cache <file>")}Verify and store by content hash outside the project; accepts --verify-key
${cmd("artifact seal <file>")}Create a private encrypted bundle: --out <new-directory> [--verify-key <pem>]
${cmd("artifact open <file>")}Decrypt without importing: --key-file <key.bin> --out <new-file>
${cmd("share send <file>")}Preview sealed upload; --endpoint <origin> --apply sends with --token-file
${cmd("share fetch <hash>")}Download ciphertext only; --endpoint --token-file --out are required
${cmd("share remove <hash>")}Preview remote removal; --endpoint --token-file --apply removes
${cmd("share serve")}Run a loopback opaque store; --dir <private-directory> --token-file required
${cmd("search <text>")}Search local summaries, checkpoints and audits
${cmd("storage plan [--json]")}Preview legacy storage migration without changing files
${cmd("storage migrate")}Migrate legacy storage; --retirement-dir selects an external source-filesystem vault
${cmd("storage cleanup-ignore")}Preview obsolete .gitignore rules (--apply to remove, --json)
${cmd("project list")}List machine-local project identities ( --json supported )
${cmd("project adopt <id>")}Reconnect this moved directory to an existing project store
${cmd("project inspect <id>")}Inspect retained state by UUID, including missing projects (--json)
${cmd("project recover <id>")}Preview interrupted operation records (--apply to clear; --json)
${cmd("project retire <id>")}Preview archiving a quiescent project store (--apply; --json)
${cmd("project restore <id>")}Preview restoring its archived store (--apply; --json)
${cmd("project purge <id>")}Preview permanent archive removal (--apply --confirm <id>; --json)
${cmd("status [--json]")}Show linked sessions and pending handoffs
${cmd("lane new <name> --worktree <path>")}Create an isolated Git worktree lane (optional)
${cmd("lane seed <name> --seed <source>")}Seed an existing empty lane after interrupted creation
${cmd("lane attach <name> --worktree <path>")}Connect an existing worktree without copying sessions
${cmd("adapters [--json]")}List registered adapters and their declared capabilities
${cmd("mcp [--allow-content]")}Serve read-only MCP over stdio for this project
${cmd("watch --policy read-only")}Stream status changes as JSON lines; no automatic actions
${cmd("context scan [agent]")}List project references, skills and MCP names without content
${cmd("context inspect <agent> [target]")}Inspect files and sizes. Use --show-content to review selected text
${cmd("context diff <from> <to>")}Compare project support. Add --prepared to compare with the last snapshot
${cont}Use --no-project to match a handoff without project instructions
${cmd("context sync <from> <to>")}Review a --skill NAME conversion. Add --apply to install Markdown
${cont}Use --json for machine-readable context reports
${cmd("session [agent] [--no-import]")}Pick a saved session and where to continue
${cont}Use / to filter, p to preview and r to refresh
${cmd("sessions <agent> [--json]")}List project session IDs and modification times
${cont}Use sessions claude --check to identify sessions with text
${cmd("handoff <agent> [flags]")}Prepare a handoff; --dry-run previews without changing state
${cont}--from <agent> --session <id> selects an exact project session
${cont}--no-import seeds Codex from Claude text without the import plugin
${cont}--include-project uses --from and reads matching project instructions
${cont}--path FILE selects nested guidance and conditional rules (repeatable)
${cont}--context-file PATH selects a discovered file. --include-local adds local guidance
${cont}--include-skill NAME adds reviewed skill text. --include-mcp adds names only
${cont}--include-memory adds Claude's project index (200 lines or 25 KiB)
${cont}--full-memory includes the full index. --memory-note NAME.md selects a note
${cont}--memory-dir DIR explicitly chooses a trusted Claude memory directory
${cont}--context-budget BYTES limits inline references. --context-hash SHA256 pins selection
${cont}--dry-run --show-content displays the bounded text. Native imports may include tool results
${cmd("inspect")}Show what the last handoff's agents actually ran ( failures first;
${cont}--json for the raw manifest; --lane <name> for another lane )
${cmd("clean")}Prune old checkpoints (keeps newest ${DEFAULT_KEEP_GROUPS} handoffs and
${cont}everything younger than ${DEFAULT_MAX_AGE_DAYS} days; --dry-run, --keep N,
${cont}--days N, --all, --lane <name>; a pending injection is never deleted)
${cont}--staging cleans only abandoned evidence staging files; supports --dry-run
${cmd("lane")}List lines of work in this project ( lane new <name> starts a
${cont}separate one, --seed <lane> gives it another lane's decisions and git
${cont}state to start from, lane switch <name> moves the default, lane rm
${cont}<name> --yes deletes one; lanes share files, not sessions )
${cmd("unlink <agent>")}Forget one agent's session in the active lane, and every
${cont}watermark that named it, so the next switch links it fresh

Agent flags:
  turnweave claude --model sonnet
  Put the agent name first, then its flags. They are forwarded untouched and reused
  every time Turnweave reopens it in this launcher run. Nothing is written to
  disk: the next 'turnweave' starts from the agent's own defaults again.

  --tw-save-args         Keep the flags typed with this launch in the machine-local store
                         and use them every time this agent opens in this project
  --tw-clear-args        Forget them again
  --resume [lane]        Open a specific lane; with no name, pick one from a list
                         ( a bare 'turnweave' resumes the lane you were last in )

Recovering a dead agent:
  If an agent hits a quota limit or crashes mid-switch, it cannot run the handoff
  itself and its work is left in its own session. From any healthy terminal:
    turnweave handoff <target> --from <the-dead-agent>
  rebuilds the delta straight from that agent's transcript on disk.

Inside the agents:
  ${adapterFor("claude").displayName}:  /turnweave <agent>   hand off to another agent
  ${AGENT_IDS.filter((a) => a !== "claude")
    .map((a) => adapterFor(a).displayName)
    .join(", ")}:  $turnweave <agent>   hand off to another agent

See README.md and docs/README.md for guides and examples.
`;
