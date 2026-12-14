import { loadState, isValidLaneName } from "../state.mjs";
import { pruneCheckpoints } from "../clean.mjs";
import { planLegacyMigration, migrateLegacyStorage, cleanupLegacyIgnore } from "../storage.mjs";
import { log, bold, OK, BAD, NONE, WARN, TurnweaveError } from "../util.mjs";
import { parseArgs } from "./options.mjs";

export function storageCommand(projectDir, argv) {
  const actionIndex = argv.findIndex(arg => !arg.startsWith("--"));
  const action = argv[actionIndex];
  const storageOptions = argv.filter((_, index) => index !== actionIndex);
  if (action === "migrate") {
    const { values } = parseArgs({ args: storageOptions, allowPositionals: false, options: {
      "retirement-dir": { type: "string" }, json: { type: "boolean" },
    } });
    const result = migrateLegacyStorage(projectDir, { retirementDir: values["retirement-dir"] ?? null });
    if (values.json) log(JSON.stringify(result || { migrated: false }, null, 2));
    else if (!result) log("No legacy migration is pending.");
    else {
      log(`${OK} Runtime storage: ${result.target}`);
      log(`Verified backup: ${result.backup}`);
      log(`Retired originals: ${result.retired}`);
    }
    return;
  }
  if (action === "cleanup-ignore") {
    const { values } = parseArgs({ args: storageOptions, allowPositionals: false, options: {
      apply: { type: "boolean" }, json: { type: "boolean" },
    } });
    const result = cleanupLegacyIgnore(projectDir, { apply: values.apply });
    if (values.json) log(JSON.stringify(result, null, 2));
    else {
      for (const match of result.matches) log(`Line ${match.line}: ${match.rule}`);
      if (result.blocked) log(`${BAD} ${result.blocked}`);
      else log(result.applied ? "Removed the listed legacy ignore rules." : "No files changed. Use --apply to remove listed rules.");
    }
    process.exitCode = result.blocked ? 1 : 0;
    return;
  }
  if (action !== "plan") throw new TurnweaveError("Usage: turnweave storage plan [--json]");
  const { values } = parseArgs({ args: storageOptions, allowPositionals: false, options: { json: { type: "boolean" } } });
  const plan = planLegacyMigration(projectDir);
  if (values.json) log(JSON.stringify(plan, null, 2));
  else {
    log(`Source: ${plan.source}`);
    log(`Target: ${plan.target ?? (plan.createsIdentity ? "assigned under the global store when migration runs" : "no migration needed")}`);
    log(`Files: ${plan.files.length}, ${plan.bytes} bytes`);
    if (plan.needed) log(`Backup directory: ${plan.backupRoot}`);
    if (plan.recovery) {
      log(`Resume verified source cleanup using backup: ${plan.recovery.backup}`);
      log(`Retired originals: ${plan.recovery.retired}`);
    }
    for (const receipt of plan.completed) {
      log(`Completed migration originals: ${receipt.retired ?? receipt.receipt}`);
      for (const change of receipt.changes) log(`  ${change.reason}: ${change.file}`);
    }
    if (plan.removedEntries.length) log(`Files removed after verified backup: ${plan.removedEntries.join(", ")}`);
    if (plan.retainedEntries.length) {
      log(`Kept in the project: ${plan.retainedEntries.join(", ")}`);
      log("These files are not deleted automatically. Review and move files you want to keep; remove .turnweave only when empty, then run turnweave storage cleanup-ignore.");
    }
    for (const candidate of plan.staging.removable) log(`Verified abandoned staging copy: ${candidate}`);
    for (const candidate of plan.staging.retained) log(`Staging copy retained: ${candidate.path} (${candidate.reason})`);
    for (const blocker of plan.blockers) log(`${BAD} ${blocker}`);
    log("Read-only plan; no files were changed.");
  }
  process.exitCode = plan.blockers.length ? 1 : 0;
}

export function cleanCommand(projectDir, argv) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, allowPositionals: false, strict: true,
      options: { staging: { type: "boolean" }, all: { type: "boolean" },
        "dry-run": { type: "boolean" }, keep: { type: "string" }, days: { type: "string" }, lane: { type: "string" } } }));
  } catch (cause) { throw new TurnweaveError("Invalid clean options; nothing was pruned.", { cause }); }
  for (const name of ["keep", "days"]) {
    if (values[name] === undefined) continue;
    if (!/^\d+$/.test(values[name]) || !Number.isSafeInteger(Number(values[name]))) {
      throw new TurnweaveError(`--${name} requires a nonnegative whole number; nothing was pruned.`);
    }
    values[name] = Number(values[name]);
  }
  if (values.lane !== undefined && !isValidLaneName(values.lane)) throw new TurnweaveError("Invalid --lane; nothing was pruned.");
  if (values.staging && ["all", "keep", "days"].some((name) => values[name] !== undefined)) {
    throw new TurnweaveError("Use clean --staging [--dry-run] [--lane NAME] separately from checkpoint retention options.");
  }
  // --lane scopes the prune to one lane; without it, every lane is pruned.
  // Read state through a guard: corrupt or unreadable state must NOT crash here,
  // it must fall through to pruneCheckpoints, whose fail-closed path reports it
  // clearly and deletes nothing. Only a readable state with the lane genuinely
  // absent is an 'unknown lane' error.
  const laneFlag = values.lane ?? null;
  if (laneFlag) {
    let known = null;
    try {
      known = loadState(projectDir, { readOnly: true });
    } catch {
      known = null; // corrupt: let pruneCheckpoints fail-close below
    }
    if (known && !known.lanes?.[laneFlag]) {
      log(`${BAD} No lane named '${laneFlag}'. 'turnweave lane' lists them.`);
      process.exitCode = 1;
      return;
    }
  }
  const res = pruneCheckpoints(projectDir, {
    staging: values.staging,
    keep: values.keep,
    days: values.days,
    all: values.all,
    dryRun: values["dry-run"],
    lane: laneFlag,
  });
  if (
    res.skippedCorruptState ||
    res.skippedNoState ||
    res.skippedUnreadableStore ||
    res.skippedEscapingTurnweave ||
    res.skippedMalformedPending ||
    res.skippedInvalidPreparation ||
    res.skippedInvalidLane
  ) {
    const why = res.skippedCorruptState
      ? "turnweave state could not be read"
      : res.skippedUnreadableStore
        ? "the runtime directory tree could not be inspected completely"
      : res.skippedEscapingTurnweave
        ? "the runtime tree contains a symlink escape"
        : res.skippedInvalidPreparation
          ? "a handoff preparation journal could not be identified safely"
        : res.skippedInvalidLane
          ? "state names a lane whose name could not be a real lane directory"
          : res.skippedMalformedPending
            ? "pendingInjection.deltaFile is malformed or points outside the checkpoint namespace"
            : "there are checkpoints but no turnweave state";
    log(
      `${WARN} ${why}, so nothing was pruned. Without readable state a pending delta cannot be told from an orphan, ` +
        `and deleting could take a handoff. Run 'turnweave doctor' to sort out the state, then clean.`
    );
    process.exitCode = 1;
    return;
  }
  const verb = values["dry-run"] ? "Would delete" : "Deleted";
  const scope = laneFlag ? ` in lane ${bold(laneFlag)}` : "";
  if (res.failedOperations) {
    const progress = values.staging
      ? `${res.deletedStagingFiles} staging files; checkpoint groups were not pruned`
      : `${res.deletedFiles} files; ${res.deletedGroups} checkpoint groups complete`;
    log(`${WARN} Cleanup incomplete${scope}: ${verb.toLowerCase()} ${progress}. An inspection or deletion failed; remaining files were not processed. Inspect permissions and retry.`);
    process.exitCode = 1;
    return;
  }
  if (values.staging) {
    log(`${OK} ${verb} ${res.deletedStagingFiles ?? 0} abandoned staging files${scope}; ${res.retainedStagingFiles ?? 0} retained (live, uncertain, changed or protected). Checkpoint groups were not pruned.`);
    return;
  }
  // There is one schedule now. This used to report two, because the full
  // context files were pruned on their own clock and counting groups alone
  // said "nothing to prune" while dozens of files were going.
  if (res.deletedGroups === 0) {
    log(`${NONE} Nothing to prune${scope} (${res.groups} checkpoint groups, all recent or protected).`);
  } else {
    log(`${OK} ${verb} ${res.deletedGroups} checkpoint groups (${res.deletedFiles} files)${scope}. ${res.groups - res.deletedGroups} kept.`);
  }
}
