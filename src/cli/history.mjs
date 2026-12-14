import { loadState } from "../state.mjs";
import { searchProject } from "../search.mjs";
import { projectStatus, switchHistory } from "../status.mjs";
import { argumentSummary } from "../agentargs.mjs";
import { loadConfig, savedArgs, isDangerous } from "../config.mjs";
import { AGENT_IDS, adapterFor } from "../agents/index.mjs";
import { log, bold, dim, BAD, NONE, WARN } from "../util.mjs";
import { parseArgs } from "./options.mjs";
import { ago } from "./time.mjs";

export function statusCommand(projectDir, argv) {
  const { values } = parseArgs({ args: argv, allowPositionals: false, options: {
    json: { type: "boolean" }, debug: { type: "boolean" },
  } });
  if (values.json) {
    log(JSON.stringify(projectStatus(projectDir), null, 2));
    return;
  }
  const s = loadState(projectDir, { readOnly: true });
  if (!s) {
    log(`${NONE} No turnweave state in this project yet. Run 'turnweave' to start.`);
    return;
  }
  if (Object.hasOwn(s.lanes[s.activeLane], "worktree")) {
    const report = projectStatus(projectDir);
    log(`Lane ${s.activeLane}: isolated worktree`);
    log(`  Workspace: ${s.lanes[s.activeLane].worktree?.root ?? "invalid link"}`);
    log(`  Available: ${report.workspace.available ? "yes" : "no (invalid, missing or changed identity)"}`);
    log(`  Active agent: ${report.activeAgent ?? "none"}`);
    log(`  Pending: ${report.pending ? JSON.stringify(report.pending) : "none recorded"}`);
    return;
  }
  // What this used to print was true and unreadable. Every agent's progress
  // was shown as its raw watermark, and a watermark is opaque by design:
  // Claude's is an ISO instant, Grok's a {rows, ts} object printed as JSON,
  // Antigravity's a bare step number. Each adapter has its own opaque mark shape; one column
  // labelled "synced", and nobody could say synced from what, to whom, or
  // when. The fix is not to format the watermark better. It is to stop
  // showing it: what a person wants is who handed to whom and how recently,
  // and that was already on disk in the checkpoint filenames, unread.
  const debug = values.debug;
  const history = switchHistory(projectDir, s?.activeLane);
  const lastOut = new Map(); // agent -> when it last handed its work onward
  for (const h of history) if (!lastOut.has(h.source)) lastOut.set(h.source, h.at);

  log(bold("turnweave") + dim(` · ${s.project}`));
  log("");
  const here = s.activeAgent ? (adapterFor(s.activeAgent)?.displayName ?? s.activeAgent) : dim("nobody yet");
  log(`  You are in     ${here}`);
  const pending = s.pendingHandoff
    ? `handoff → ${adapterFor(s.pendingHandoff.target)?.displayName ?? s.pendingHandoff.target}`
    : s.pendingInjection?.seed
      ? "seed waiting for the first agent opened here"
      : s.pendingInjection
        ? `context waiting for ${adapterFor(s.pendingInjection.agent)?.displayName ?? s.pendingInjection.agent}`
      : dim("nothing");
  log(`  Pending        ${pending}`);

  if (history.length) {
    log("");
    log("  Recent switches");
    // Both columns are padded, not just the timestamp: agent names differ in
    // length, so aligning only the stamp leaves the arrows staggered and the
    // list stops being scannable at a glance, which was the whole complaint.
    const recent = history.slice(0, 5).map((h) => ({
      when: clock(h.at),
      from: adapterFor(h.source)?.displayName ?? h.source,
      to: adapterFor(h.target)?.displayName ?? h.target,
    }));
    const stampW = Math.max(...recent.map((h) => h.when.length));
    const fromW = Math.max(...recent.map((h) => h.from.length));
    for (const h of recent) {
      log(`    ${dim(h.when.padEnd(stampW))}  ${h.from.padEnd(fromW)} → ${h.to}`);
    }
  }

  // Outside the block on purpose. The list is only as long as the
  // checkpoints that survive, and when pruning takes all of them there is no
  // list at all — which is precisely when saying so matters most. Keeping
  // this inside the branch meant the notice appeared for a partly-trimmed
  // history and vanished for a completely erased one, telling the least
  // where there was least to see. Found in review.
  const forgotten = AGENT_IDS.some((id) => s.agents?.[id]?.mark && !lastOut.has(id));
  if (forgotten) {
    if (!history.length) {
      log("");
      log("  Recent switches");
    }
    log(dim("    older switches are no longer kept: their checkpoints have been pruned"));
  }

  log("");
  log("  Agents");
  const width = Math.max(...AGENT_IDS.map((a) => (adapterFor(a)?.displayName ?? a).length)) + 3;
  for (const agentId of AGENT_IDS) {
    const slot = s.agents?.[agentId] ?? {};
    const name = (adapterFor(agentId)?.displayName ?? agentId).padEnd(width);
    if (!slot.id) {
      log(`    ${name}${dim("not linked")}`);
      continue;
    }
    const when = lastOut.get(agentId);
    // A mark is only ever set by handing off, so an agent that carries one
    // has handed off whether or not a checkpoint still proves it. Retention
    // deletes those checkpoints, and the first version of this read their
    // absence as "has never handed off" — not incomplete but false, about an
    // agent that had handed off many times. The state knew all along.
    const state =
      agentId === s.activeAgent
        ? "you are here"
        : when
          ? `handed off ${ago(when)}`
          : slot.mark
            ? dim("handed off before the kept history")
            : dim("has never handed off");
    log(`    ${name}${state}${debug ? dim(`   ${slot.id}  mark ${JSON.stringify(slot.mark)}`) : ""}`);
  }

  // Saved launch flags. Listed even when empty for the agents that have them,
  // because a saved permission bypass that nobody can find is one nobody can
  // undo, and `--tw-clear-args` is only useful if you know there is something
  // to clear.
  const config = loadConfig(projectDir);
  const armedAgents = AGENT_IDS.filter((agentId) => savedArgs(config, agentId).length);
  if (armedAgents.length) {
    log("");
    log("  saved launch flags");
    for (const agentId of armedAgents) {
      const args = savedArgs(config, agentId);
      const loud = args.some(isDangerous);
      log(`  ${agentId.padEnd(14)} ${argumentSummary(args)}${loud ? "   (changes what it may do without asking)" : ""}`);
    }
    log(dim(`  forget them with: turnweave <agent> --tw-clear-args`));
  }
  // Work that never made it out of an agent, and the command that frees it.
  //
  // This lives here rather than only in the launcher because the launcher can
  // only speak at the moment an agent exits, and the case it was written for
  // never produces one: an agent out of quota does not die, it sits in its
  // own interface and eventually says the quota is gone. Nothing exits,
  // nothing fires, and the work waits with nobody mentioning it. Status reads
  // the disk instead, so it answers the same whether the agent crashed, hung,
  // stalled on a limit, or was closed days ago — and status is where a
  // confused person actually looks.
  //
  // Only agents that are NOT the active one count. The one you are working in
  // is supposed to have unsent work; saying so every time would be noise, and
  // noise is how a real warning gets ignored.
  for (const agentId of AGENT_IDS) {
    if (agentId === s.activeAgent) continue;
    const slot = s.agents?.[agentId];
    if (!slot?.id) continue;
    let stranded = false;
    try {
      const adapter = adapterFor(agentId);
      const ref = adapter.hydrate(projectDir, slot);
      if (!ref) continue;
      const activity = adapter.activitySince(ref, slot.mark);
      stranded = (activity.messages?.length ?? 0) > 0 || (activity.patchedFiles?.length ?? 0) > 0;
    } catch {
      continue; // an unreadable session is doctor's problem, not this line's
    }
    if (!stranded) continue;
    const target = AGENT_IDS.find((id) => id !== agentId && s.agents?.[id]?.id) ?? "<target>";
    log("");
    log(`  ${adapterFor(agentId).displayName} has work that was never handed off. It is saved, not lost:`);
    log(dim(`    turnweave handoff ${target} --from ${agentId}`));
  }

  // Only the gaps. This was a full matrix of who had caught up with whom,
  // which is exact and unreadable: on a healthy project every cell says the
  // same thing and the one cell that matters is buried among them. A pair
  // that has never exchanged anything is worth a sentence; a pair that is up
  // to date is worth nothing, and printing it anyway is how the one real line
  // gets skipped.
  const linked = AGENT_IDS.filter((a) => s.agents?.[a]?.id);
  const gaps = [];
  for (const target of linked) {
    for (const src of linked) {
      if (src === target || s.knownBy?.[target]?.[src]) continue;
      gaps.push(
        `${adapterFor(target)?.displayName ?? target} has never received ` +
          `${adapterFor(src)?.displayName ?? src}'s work`
      );
    }
  }
  if (gaps.length) {
    log("");
    log("  Not yet shared");
    for (const g of gaps) log(`    ${g}`);
  }
}

export async function inspectCommand(projectDir, argv) {
  const parsed = parseArgs({ args: argv, allowPositionals: false, options: {
    json: { type: "boolean" }, lane: { type: "string" },
  } });
  const { latestManifest, renderManifest } = await import("../audit.mjs");
  let s = null;
  let corrupt = false;
  try {
    s = loadState(projectDir, { readOnly: true });
  } catch {
    corrupt = true;
  }
  // --lane inspects a specific lane's newest audit; without it, the active lane's.
  // Resolving a named lane needs readable state, so corrupt state is its own clear
  // error rather than a misleading 'unknown lane'. Plain inspect stays lenient.
  const wantLane = parsed.values.lane || null;
  if (wantLane) {
    if (corrupt) {
      log(`${BAD} Turnweave state could not be read, so a lane cannot be resolved. Run 'turnweave doctor'.`);
      process.exitCode = 1;
      return;
    }
    if (!s?.lanes?.[wantLane]) {
      log(`${BAD} No lane named '${wantLane}'. 'turnweave lane' lists them.`);
      process.exitCode = 1;
      return;
    }
  }
  const lane = wantLane || s?.activeLane;
  const found = latestManifest(projectDir, lane);
  if (!found) {
    log(`${NONE} No audit manifest yet. One is written beside the delta on the next handoff.`);
    return;
  }
  if (parsed.values.json) {
    log(JSON.stringify(found.manifest, null, 2));
    return;
  }
  log(dim(found.rel));
  log(renderManifest(found.manifest));
}

export function searchCommand(projectDir, argv) {
  const parsed = parseArgs({ args: argv, allowPositionals: true, options: {
    lane: { type: "string" }, agent: { type: "string" }, branch: { type: "string" }, since: { type: "string" }, until: { type: "string" }, json: { type: "boolean" },
  } });
  const query = parsed.positionals.join(" ");
  const report = searchProject(projectDir, query, parsed.values);
  const { results, incomplete, issues } = report;
  if (parsed.values.json) log(JSON.stringify(report, null, 2));
  else if (!results.length) log(`${NONE} No matches in the evidence that could be searched for ${JSON.stringify(query)}.`);
  else for (const result of results) {
    log(`${result.lane} ${result.kind} ${result.file}`);
    for (const match of result.matches) log(`  ${match.line}: ${match.text}`);
  }
  if (incomplete) {
    if (!parsed.values.json) {
      log(`${WARN} Search incomplete: ${issues.length} access or metadata issue(s). Results are not exhaustive.`);
      for (const issue of issues) log(`  ${issue.lane ?? "lanes"}${issue.file ? `/${issue.file}` : ""}: ${issue.reason}`);
    }
    process.exitCode = 1;
  }
}

function clock(date) {
  // Keep status output stable across Node/ICU versions: some runtimes render
  // September as "Sep", others as "Sept" for the same en-GB request.
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const day = `${String(date.getDate()).padStart(2, "0")} ${months[date.getMonth()]}`;
  return `${day} ${date.toTimeString().slice(0, 5)}`;
}
