import {
  loadState,
  laneOf,
  ensureState,
  mutateProject,
  mutateState,
  createLane,
  emptyLane,
  switchActiveLane,
  removeLaneFromState,
  removeLane,
  unlinkAgent,
  laneSummaries,
  laneHasLiveLauncher,
  isValidLaneName,
  turnweaveDir,
  DEFAULT_LANE,
} from "../state.mjs";
import { prepareSeed, writeSeed } from "../seed.mjs";
import { createWorktreeLane } from "../worktree.mjs";
import { AGENT_IDS, adapterFor } from "../agents/index.mjs";
import { log, bold, dim, OK, BAD, NONE, WARN, TurnweaveError } from "../util.mjs";
import path from "node:path";
import { parseArgs } from "./options.mjs";
import { ago } from "./time.mjs";

export function laneCommand(projectDir, argv) {
  if (argv.some((arg) => arg === "--worktree" || arg.startsWith("--worktree="))) {
    const parsed = parseArgs({ args: argv, allowPositionals: true, strict: true,
      options: { worktree: { type: "string" }, branch: { type: "string" }, base: { type: "string" }, json: { type: "boolean" } } });
    const [action, name, ...extra] = parsed.positionals;
    if (!["new", "attach"].includes(action) || !name || extra.length ||
        (action === "attach" && (parsed.values.branch || parsed.values.base))) {
      throw new TurnweaveError("Usage: turnweave lane new <name> --worktree <path> [--branch <branch>] [--base <ref>] | lane attach <name> --worktree <path>");
    }
    const result = createWorktreeLane(projectDir, name, parsed.values.worktree, {
      attach: action === "attach", branch: parsed.values.branch, base: parsed.values.base,
    });
    log(parsed.values.json ? JSON.stringify(result, null, 2) : `${OK} Lane ${result.lane}: ${result.path}`);
    return;
  }
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true,
      options: { seed: { type: "string" }, yes: { type: "boolean" }, "dry-run": { type: "boolean" } } });
  } catch (cause) { throw new TurnweaveError("Invalid lane options; no lane operation was performed.", { cause }); }
  const action = parsed.positionals[0];
  const allowed = { new: ["seed"], seed: ["seed"], switch: [], rm: ["yes", "dry-run"] };
  if ((action === undefined && Object.keys(parsed.values).length) ||
      (action !== undefined && (!Object.hasOwn(allowed, action) || parsed.positionals.length !== 2 ||
        Object.keys(parsed.values).some(key => !allowed[action].includes(key))))) {
    throw new TurnweaveError("Invalid lane action or options; no lane operation was performed.");
  }
  process.exitCode = runLane(projectDir, parsed.positionals,
    new Set(Object.keys(parsed.values).map(key => `--${key}`)), parsed.values.seed);
}

export function unlinkCommand(projectDir, argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {} });
  } catch (cause) { throw new TurnweaveError("Invalid unlink options; no session was forgotten.", { cause }); }
  if (parsed.positionals.length !== 1) throw new TurnweaveError("Unlink requires exactly one agent; no session was forgotten.");
  process.exitCode = runUnlink(projectDir, parsed.positionals[0]);
}

/**
 * `turnweave lane` and its subcommands: the user-facing surface for lines of work.
 *   turnweave lane                 list every lane, the active one marked, newest first
 *   turnweave lane new <name>      create an empty lane and switch to it
 *   turnweave lane switch <name>   point the default lane at an existing one
 *   turnweave lane rm <name>       delete a lane and its checkpoints (guarded)
 * Returns a process exit code. `args` is the tail after `lane`.
 */
function runLane(projectDir, args, flags, seedSource) {
  const sub = args[0];
  const name = args[1];

  if (sub === undefined) {
    const s = loadState(projectDir, { readOnly: true });
    if (!s) {
      log(`${NONE} No turnweave state in this project yet. Run 'turnweave' to start.`);
      return 0;
    }
    const summaries = laneSummaries(projectDir, s);
    log(bold("Lanes") + dim(` · ${s.project}`));
    log("");
    const width = Math.max(...summaries.map((l) => l.name.length));
    for (const l of summaries) {
      const marker = l.active ? bold("* ") : "  ";
      const when = l.lastActive ? ago(new Date(l.lastActive)) : "no activity yet";
      const who = l.agents.length
        ? l.agents.map((id) => adapterFor(id)?.displayName ?? id).join(", ")
        : "no agents linked";
      const title = l.title ? dim(` (${l.title})`) : "";
      log(`  ${marker}${l.name.padEnd(width)}${title}  ${dim(when)}  ${dim(who)}`);
      if (Object.hasOwn(s.lanes[l.name], "worktree")) log(`      Worktree: ${s.lanes[l.name].worktree?.root ?? "invalid link"}`);
    }
    if (summaries.length === 1) {
      log("");
      log(dim("  One lane. 'turnweave lane new <name>' starts a second, separate line of work."));
    }
    return 0;
  }

  if (sub === "seed") {
    if (!isValidLaneName(name) || !seedSource || seedSource === name) {
      log(`${BAD} Usage: turnweave lane seed <existing-empty-lane> --seed <different-source-lane>`);
      return 1;
    }
    try {
      const prepared = prepareSeed(projectDir, seedSource);
      writeSeed(projectDir, name, prepared);
    } catch (e) {
      log(`${BAD} Could not seed existing lane '${name}': ${e.message}`);
      return 1;
    }
    log(`${OK} Seeded existing lane ${bold(name)} from the current briefing in ${bold(seedSource)}. The active lane was not changed.`);
    return 0;
  }

  if (sub === "new") {
    if (!name) {
      log("Usage: turnweave lane new <name> [--seed <source-lane>]");
      return 1;
    }
    if (!isValidLaneName(name)) {
      log(`${BAD} Invalid lane name '${name}'. Use letters, digits, dot, dash or underscore, starting with a letter or digit.`);
      return 1;
    }
    // --seed carries starter context from another lane. Validate the source and
    // build the whole seed BEFORE creating the new lane, so a bad or unbuildable
    // --seed leaves no half-made lane behind.
    const seeding = flags.has("--seed");
    let prepared = null;
    if (seeding) {
      if (!seedSource) {
        log(`${BAD} --seed needs a source lane: turnweave lane new ${name} --seed <lane>.`);
        return 1;
      }
      if (seedSource === name) {
        log(`${BAD} A lane cannot seed from itself.`);
        return 1;
      }
      const s = loadState(projectDir);
      if (!s?.lanes?.[seedSource]) {
        log(`${BAD} No lane named '${seedSource}' to seed from. 'turnweave lane' lists them.`);
        return 1;
      }
      try {
        prepared = prepareSeed(projectDir, seedSource);
      } catch (e) {
        log(`${BAD} Could not read lane '${seedSource}' to seed from: ${e.message}`);
        return 1;
      }
    }
    ensureState(projectDir);
    try {
      mutateProject(projectDir, (disk) => {
        createLane(disk, name);
        switchActiveLane(disk, name);
      });
    } catch (e) {
      log(`${BAD} ${e.message}`);
      return 1;
    }
    if (seeding) {
      try {
        writeSeed(projectDir, name, prepared);
      } catch (e) {
        const rolledBack = rollbackLane(projectDir, name, seedSource);
        log(`${BAD} Could not seed lane '${name}' (${e.message}); ${rolledBack ? "the empty lane record was rolled back" : "automatic rollback could not be completed"}.`);
        log(dim("  Existing files were preserved. Inspect 'turnweave lane' and 'turnweave status' before retrying."));
        return 1;
      }
      log(`${OK} Created lane ${bold(name)}, seeded from ${bold(seedSource)}, and switched to it.`);
      const carried = [
        prepared.report.decisions ? "decisions" : null,
        prepared.report.next ? "next" : null,
        prepared.report.gitLines ? `${prepared.report.gitLines} git line(s)` : null,
        prepared.report.touched ? `${prepared.report.touched} touched file(s)` : null,
        prepared.report.read ? `${prepared.report.read} read file(s)` : null,
      ].filter(Boolean);
      log(dim(`  Carried ${carried.length ? carried.join(", ") : "a briefing"}; no conversation or sessions. The first agent you open here receives it.`));
      return 0;
    }
    log(`${OK} Created lane ${bold(name)} and switched to it. The next 'turnweave' opens here.`);
    log(dim("  It starts empty on purpose: a new line of work carries no context from another."));
    return 0;
  }

  if (sub === "switch") {
    if (!name) {
      log("Usage: turnweave lane switch <name>");
      return 1;
    }
    try {
      mutateProject(projectDir, (disk) => switchActiveLane(disk, name));
    } catch (e) {
      log(`${BAD} ${e.message}`);
      return 1;
    }
    log(`${OK} Switched to lane ${bold(name)}. A bare 'turnweave' with no launcher running opens here.`);
    return 0;
  }

  if (sub === "rm") {
    if (!name) {
      log("Usage: turnweave lane rm <name> [--dry-run] [--yes]");
      return 1;
    }
    const s = loadState(projectDir, { readOnly: true });
    if (!s) {
      log(`${NONE} No turnweave state in this project yet.`);
      return 1;
    }
    if (name === DEFAULT_LANE) {
      log(`${BAD} The ${DEFAULT_LANE} lane cannot be removed.`);
      return 1;
    }
    if (!laneOf(s, name)) {
      log(`${BAD} No lane named '${name}'.`);
      return 1;
    }
    if (name === s.activeLane) {
      log(`${BAD} Lane '${name}' is active. Switch away first: turnweave lane switch <other>.`);
      return 1;
    }
    // Resurrection itself is blocked in mutateState (it refuses to recreate a
    // removed lane). This guard protects the live session's work: removing a lane a
    // launcher is actively driving would silently drop that session's later writes.
    // The per-lane launcher record makes it exact now — a launcher on ANOTHER lane
    // no longer blocks this removal, only one on the lane being removed does.
    if (laneHasLiveLauncher(s, name)) {
      log(`${BAD} A Turnweave launcher is running on lane '${name}'.`);
      log(dim("  Close that turnweave terminal first, so a live session's work is not lost under the removal."));
      return 1;
    }
    const laneDir = path.join(turnweaveDir(projectDir), "lanes", name);
    if (flags.has("--dry-run")) {
      log(`${WARN} Would remove lane ${bold(name)} and its checkpoints (${path.relative(projectDir, laneDir)}/).`);
      return 0;
    }
    if (!flags.has("--yes")) {
      log(`${WARN} Removing lane '${name}' deletes it and its checkpoints, and cannot be undone.`);
      log(dim("  Re-run with --yes to confirm, or --dry-run to preview."));
      return 1;
    }
    let removal;
    try {
      removal = removeLane(projectDir, name);
    } catch (e) {
      log(`${BAD} ${e.message}`);
      return 1;
    }
    log(`${OK} Removed lane ${bold(name)}.`);
    if (!removal.filesRemoved) log(`${WARN} Lane files were retained (${removal.reason}); inspect ${laneDir} before reusing the name.`);
    return 0;
  }

  log(`${BAD} Unknown 'turnweave lane' subcommand '${sub}'. Try: turnweave lane [new|switch|rm] <name>.`);
  return 1;
}

/**
 * `turnweave unlink <agent>`: forget one agent's session in the active lane. Clears
 * its slot and every watermark that names it, in both directions, so the next
 * switch links a fresh session instead of resuming a dead one. Replaces the old
 * `rm -rf .turnweave` sledgehammer, which took every agent's link, not just one.
 */
function runUnlink(projectDir, agentId) {
  if (!AGENT_IDS.includes(agentId)) {
    log(`Usage: turnweave unlink <${AGENT_IDS.join("|")}>`);
    return 1;
  }
  const s = loadState(projectDir);
  if (!s) {
    log(`${NONE} No turnweave state in this project yet.`);
    return 1;
  }
  const name = adapterFor(agentId)?.displayName ?? agentId;
  const lane = s.activeLane ?? DEFAULT_LANE;
  // Unlink is for a session you have finished with. If a launcher is live on this
  // lane, the session may still be running, and its next hook, or a handoff already
  // in flight, would re-link the very agent you just forgot from a pre-unlink
  // snapshot. Refuse while a launcher drives this lane; a launcher on another lane
  // no longer blocks it, now that the record is per-lane. The precise per-session
  // generation barrier is the deferred follow-up.
  if (laneHasLiveLauncher(s, lane)) {
    log(`${BAD} A Turnweave launcher is running on lane '${lane}'.`);
    log(dim("  Unlink is for a session you are done with. Close that turnweave terminal first, so a live session cannot re-link the agent you forget."));
    return 1;
  }
  let changed = false;
  mutateState(projectDir, null, (disk) => {
    changed = unlinkAgent(disk, agentId);
  });
  if (!changed) {
    log(`${NONE} ${name} is not linked in lane ${lane}; nothing to unlink.`);
    return 0;
  }
  log(`${OK} Unlinked ${name} from lane ${bold(lane)}. Its session and every watermark that named it are cleared.`);
  log(dim("  The next switch to it links a fresh session."));
  return 0;
}

/**
 * Undo only the still-empty lane record after a failed seed. Files may predate
 * this attempt, or the seed/state write may have published before reporting an
 * error. Preserve them; failed rollback must not delete recoverable evidence.
 */
function rollbackLane(projectDir, name, fallback) {
  try {
    mutateProject(projectDir, (disk) => {
      if (laneHasLiveLauncher(disk, name) || JSON.stringify(disk.lanes?.[name]) !== JSON.stringify(emptyLane())) {
        throw new Error("Lane changed during seed preparation; refusing automatic rollback.");
      }
      if (disk.activeLane === name) disk.activeLane = disk.lanes?.[fallback] ? fallback : DEFAULT_LANE;
      removeLaneFromState(disk, name);
    });
    return true;
  } catch {
    return false;
  }
}
