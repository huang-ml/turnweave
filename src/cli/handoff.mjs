import { contextOptions, contextFlags } from "./context.mjs";
import { handoff } from "../handoff.mjs";
import { claudeSessionStatus, listSessions, SESSION_AGENTS } from "../sessions.mjs";
import { AGENT_IDS, adapterFor } from "../agents/index.mjs";
import { log, BAD, TurnweaveError } from "../util.mjs";
import { parseArgs } from "./options.mjs";

export function sessionsCommand(projectDir, argv) {
  const parsed = parseArgs({ args: argv, allowPositionals: true, strict: true,
    options: { json: { type: "boolean" }, check: { type: "boolean" } } });
  const [agent] = parsed.positionals;
  if (parsed.positionals.length !== 1 || !SESSION_AGENTS.includes(agent)) {
    throw new TurnweaveError("Usage: turnweave sessions <agent> [--json]");
  }
  if (parsed.values.check && agent !== "claude") {
    throw new TurnweaveError("Use turnweave sessions claude --check to check local Claude Code transcripts.");
  }
  const rows = listSessions(projectDir, agent).map(ref => {
    const row = { id: ref.id, updatedAt: ref.updatedAt };
    if (parsed.values.check) row.status = claudeSessionStatus(ref);
    return row;
  });
  if (parsed.values.json) log(JSON.stringify(rows, null, 2));
  else if (!rows.length) log(`No matching ${adapterFor(agent).displayName} sessions in this project.`);
  else for (const row of rows) log(`${row.updatedAt ?? "unknown date"}  ${row.id}${row.status ? "  " + row.status : ""}`);
}

export function handoffCommand(projectDir, argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true,
      options: { summary: { type: "string" }, decisions: { type: "string" }, next: { type: "string" },
        from: { type: "string", multiple: true }, session: { type: "string", multiple: true }, "no-import": { type: "boolean" },
        ...contextFlags, "include-project": { type: "boolean" }, "context-hash": { type: "string" },
        adopt: { type: "boolean" }, "dry-run": { type: "boolean" } } });
  } catch (cause) { throw new TurnweaveError("Invalid handoff options; no handoff was prepared.", { cause }); }
  if (parsed.positionals.length !== 1) throw new TurnweaveError("Handoff requires exactly one target agent; no handoff was prepared.");
  const target = parsed.positionals[0];
  // `--from` names the departing agent explicitly instead of inferring it.
  // The whole normal flow runs inside the departing agent, so it never needs
  // to say who it is. But when that agent has died — a quota 429, a crash —
  // it cannot run the command at all, and its work is stranded in its own
  // session with no way to carry it forward. This is the escape hatch: from
  // any healthy terminal, `turnweave handoff codex --from antigravity` rebuilds
  // the delta straight from the dead agent's transcript on disk, because the
  // agent being alive was never what the handoff actually needed.
  if (parsed.values.from?.length > 1 || parsed.values.session?.length > 1) {
    throw new TurnweaveError("Specify a single --from and --session per handoff.");
  }
  const from = parsed.values.from?.[0] ?? null;
  const opts = {
    summary: parsed.values.summary,
    decisions: parsed.values.decisions,
    next: parsed.values.next,
    session: parsed.values.session?.[0],
    noImport: parsed.values["no-import"] ?? false,
    ...contextOptions(parsed.values),
    adopt: parsed.values.adopt ?? false,
    dryRun: parsed.values["dry-run"] ?? false,
    from,
  };
  const usage =
    `Usage: turnweave handoff <${AGENT_IDS.join("|")}> [--summary "…"] [--decisions "…"] [--next "…"]` +
    " [--from <agent>] [--adopt | --session <id>] [--no-import] [--include-memory] [--include-project] [--dry-run]";
  if (!AGENT_IDS.includes(target)) {
    log(usage);
    process.exitCode = 1;
    return;
  }
  if (from !== null && !AGENT_IDS.includes(from)) {
    log(`${BAD} Unknown --from agent '${from}'. Known: ${AGENT_IDS.join(", ")}.`);
    process.exitCode = 1;
    return;
  }
  log(handoff(projectDir, target, opts));
}
