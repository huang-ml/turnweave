// Coordinate native import, planning, and publication for every handoff route.
import { contextLines } from "./context/index.mjs";
import { defaultState, ensureState, loadState, agentSlot, STATE_VERSION, DEFAULT_LANE } from "./state.mjs";
import { adapterFor, AGENT_IDS } from "./agents/index.mjs";
import { withProjectOperation } from "./storage.mjs";
import { transferClaudeSession } from "./transfer.mjs";
import { codexImportInfo, hasClaudeConversation, inspectClaudeConversation, checkSummaryFits } from "./delta.mjs";
import { pruneCheckpoints, supersedePending } from "./clean.mjs";
import { HOOK_DELTA_BYTES, PROMPT_DELTA_BYTES } from "./delivery.mjs";
import { nowIso, tryExec, OK, WARN, TurnweaveError, processAlive, debugLog } from "./util.mjs";
import {
  assertHandoffWorkspace, pinHandoffLane, sourceOptions, detectSource, ensureSourceLinked, warnIfSourceUnreadable,
} from "./handoff/selection.mjs";
import { planHandoff } from "./handoff/plan.mjs";
import { commitHandoff } from "./handoff/commit.mjs";
import { resolveSessionLane } from "./session-lane.mjs";
import { emptyConversationError } from "./sessions.mjs";

export { auditErrorsByAgent } from "./handoff/sources.mjs";

const IMPORT_WARNING = "The official plugin may copy tool inputs, outputs and outdated file contents into Codex history. The preview covers the Turnweave text only. Use --no-import for a text handoff.";

function underLauncher() {
  return process.env.TURNWEAVE_LAUNCHER === "1";
}

/** Auto-prune after a handoff writes its checkpoints. Never fails the handoff, never silent. */
function autoPrune(projectDir, lines) {
  try {
    const res = pruneCheckpoints(projectDir);
    if (res.failedOperations || Object.entries(res).some(([key, value]) => key.startsWith("skipped") && value)) {
      lines.push(`${WARN} Handoff committed, but automatic checkpoint cleanup was incomplete or refused (${res.deletedFiles} files removed). Inspect storage and run turnweave clean; the new handoff remains prepared.`);
    } else if (res.deletedGroups > 0) {
      lines.push(`${OK} Pruned ${res.deletedGroups} old checkpoint groups (older than 7 days, beyond the newest 20).`);
    }
  } catch {
    lines.push(`${WARN} Handoff committed, but automatic checkpoint cleanup failed. Inspect storage and run turnweave clean; the new handoff remains prepared.`);
  }
}

function kb(bytes) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// A /clear record is enough for the official importer to create a thread.
// Check the whole source, never just the delta since a previous delivery.
function checkClaudeSource(s, sourceId, target, { selected, adopted, summary, decisions, nextNotes, context }) {
  if (sourceId !== "claude") return;
  if (!selected && !adopted && (target !== "codex" || agentSlot(s, target).id)) return;
  if (context || [summary, decisions, nextNotes].some(note => note?.trim())) return;
  const source = inspectClaudeConversation(agentSlot(s, sourceId).transcriptPath);
  if (!source.hasText) throw emptyConversationError(sourceId, source.reason);
}

/**
 * Preview a handoff without linking, importing, pruning, or writing anything.
 * This deliberately reports the plan rather than pretending a dry run is a
 * transaction: vendor discovery and git inspection are read-only, while the
 * official Claude→Codex import and checkpoint creation are not performed.
 */
export function previewHandoff(projectDir, target, {
  summary = "", decisions = "", next: nextNotes = "", from = null, session = null, adopt = false, noImport = false, includeMemory = false, ...options
} = {}) {
  const targetAdapter = adapterFor(target);
  if (!targetAdapter) throw new TurnweaveError(`Unknown agent '${target}'. Known: ${AGENT_IDS.join(", ")}.`);
  checkSummaryFits(summary);
  const lane = assertHandoffWorkspace(projectDir);
  const { selected, context } = sourceOptions(projectDir, target, { from, session, adopt, noImport, includeMemory, ...options });
  const s = loadState(projectDir, { readOnly: true }) ?? defaultState(projectDir);
  pinHandoffLane(s, lane);
  const sourceId = from ?? detectSource(projectDir, s, target);
  if (sourceId === target) throw new TurnweaveError(`Already in ${targetAdapter.displayName}; nothing to hand off.`);
  const sourceAdapter = adapterFor(sourceId);
  const adopted = ensureSourceLinked(projectDir, s, sourceId, adopt, [], selected, true);
  checkClaudeSource(s, sourceId, target, { selected, adopted, summary, decisions, nextNotes, context });
  const targetSlot = agentSlot(s, target);
  const firstClaudeImport = sourceId === "claude" && target === "codex" && !targetSlot.id;
  const { sections, inline, delta, via, messageCount, deltaRel, fullRel, auditRel } = planHandoff(projectDir, s, {
    sourceId, target, adopted, importing: false, context, requireSource: selected || noImport,
    summary, decisions, nextNotes, now: nowIso(),
  });
  return [
    `${OK} Dry run: would prepare ${sourceAdapter.displayName}→${targetAdapter.displayName} context delta.`,
    ...(context?.memory ? ["  The prompt and local checkpoint may contain Claude’s project MEMORY.md."] : []),
    ...(firstClaudeImport ? [noImport
      ? "  A fresh Codex session would receive the conversation through Turnweave prompt and checkpoint."
      : "  The official plugin would import Claude history. The estimate below includes that history before import. " + IMPORT_WARNING] : []),
    `  Road: ${via} (${kb(via === "hook" ? HOOK_DELTA_BYTES : PROMPT_DELTA_BYTES)} limit), estimated delta ${kb(Buffer.byteLength(delta))} (${Buffer.byteLength(delta)} bytes).`,
    `  Content: ${messageCount} conversation message(s), ${sections.work.length} work item(s), ${sections.decisions.length} decision note(s), ${sections.next.length} next note(s).`,
    ...contextLines(context, inline),
    ...sections.warnings.map(warning => `  Source limitation: ${warning}`),
    `  Files: ${deltaRel}, ${fullRel}${auditRel ? `, ${auditRel}` : ""}.`,
    ...(options.showContent ? ["  Turnweave text preview", delta] : []),
    "  No state, checkpoint, pending marker, prune, or vendor session/import was changed.",
    `  Run without --dry-run to create the handoff for ${targetAdapter.displayName}.`,
  ].join("\n");
}

/**
 * A handoff only records state; the launcher is what starts the target later.
 * So a missing target binary is a warning, not a failure — the work is still
 * saved, and the launcher reports the missing command clearly when it tries.
 */
function preflight(agentId, lines = []) {
  const adapter = adapterFor(agentId);
  // Ask the adapter what it runs. An agent's id and its binary are not the same
  // thing: Antigravity is launched as `agy`, and assuming otherwise reported a
  // perfectly installed agent as missing.
  const cmd = adapter?.startCommand?.()?.cmd ?? agentId;
  if (!tryExec(cmd, ["--version"])) {
    lines.push(
      `${WARN} ${adapter?.displayName ?? agentId} is not installed or not on PATH (${cmd}), ` +
        "so the switch will fail until it is. Run: turnweave doctor"
    );
  }
}

/**
 * The official import is different: it runs right now, inside this command, and
 * it cannot work without a usable Codex. Failing early beats failing halfway.
 */
function preflightOfficialImport() {
  if (!tryExec("codex", ["--version"])) {
    throw new TurnweaveError("Codex CLI is not installed. Install with: npm install -g @openai/codex, then try again", {
      operation: "official Claude to Codex import",
      nextCommand: "npm install -g @openai/codex",
    });
  }
  if (tryExec("codex", ["login", "status"]) === null) {
    throw new TurnweaveError(
      "Codex is installed but not authenticated. Run: codex login  (your ChatGPT subscription can be used), then try again",
      { operation: "official Claude to Codex import", nextCommand: "codex login" }
    );
  }
}

/**
 * A launcher records the state version it understands before it spawns an agent.
 * A mismatch means the process watching for this handoff cannot read the file we
 * are about to write, so the switch will not fire. Say which way round it is:
 * "older launcher" is wrong when the launcher is in fact the newer one.
 */
function launcherIsStale(s, lines) {
  if (!underLauncher()) return false;
  // The process watching for this switch is the launcher on this handoff's lane.
  // Launchers are tracked per lane now; fall back to the legacy single record so an
  // old launcher that predates per-lane tracking (the exact upgrade case this warns
  // about) is still seen.
  const lane = s.activeLane ?? DEFAULT_LANE;
  const rec = Object.values(s.launchers ?? {}).find((r) => r?.lane === lane) ?? s.launcher ?? null;
  const seen = rec?.stateVersion ?? null;
  const pid = rec?.pid ?? null;
  // A marker describes a process. If that process is gone, the marker describes
  // nobody, and a matching version proves nothing: something has to be watching
  // for the switch to happen at all.
  const markerAlive = pid ? processAlive(pid) : null;
  if (seen === STATE_VERSION && markerAlive !== false) return false;

  const which =
    seen === null
      ? "a launcher that predates this check"
      : seen === STATE_VERSION
        ? "a launcher that has since exited"
        : seen < STATE_VERSION
          ? `an older turnweave launcher (understands state v${seen}, this turnweave writes v${STATE_VERSION})`
          : `a newer turnweave launcher (understands state v${seen}, this turnweave writes v${STATE_VERSION})`;
  const gone = markerAlive === false && seen !== STATE_VERSION ? ", and that launcher process is no longer running" : "";
  lines.push(
    `${WARN} This agent is running under ${which}${gone}. ` +
      "The handoff is saved either way, but automatic switching may not fire."
  );
  return true;
}

/** Hand the current session off to `target`. Returns a short user-facing report. */
export function handoff(
  projectDir,
  target,
  // `transfer` and `checkTarget` are injectable so the official-import path can be
  // exercised without shelling out to the OpenAI plugin or a real login.
  {
    summary = "",
    decisions = "",
    next: nextNotes = "",
    adopt = false,
    from = null,
    session = null,
    noImport = false,
    includeMemory = false,
    dryRun = false,
    transfer = transferClaudeSession,
    checkTarget = preflight,
    sessionLane = null,
    ...options
  } = {}
) {
  const targetAdapter = adapterFor(target);
  if (!targetAdapter) throw new TurnweaveError(`Unknown agent '${target}'. Known: ${AGENT_IDS.join(", ")}.`);
  debugLog("handoff.start", { target, source: from, operation: "prepare handoff" });

  if (dryRun) return previewHandoff(projectDir, target, {
    summary, decisions, next: nextNotes, from, session, adopt, noImport, includeMemory, ...options,
  });
  if (options.showContent) throw new TurnweaveError("Use --show-content only with --dry-run.");

  // Reject oversized notes before an official import can create a thread.
  checkSummaryFits(summary);
  const lane = sessionLane?.name ?? assertHandoffWorkspace(projectDir);
  const { selected, context } = sourceOptions(projectDir, target, { from, session, adopt, noImport, includeMemory, ...options });
  if (sessionLane && (sessionLane.source !== from || sessionLane.id !== selected?.id ||
      sessionLane.transcriptPath !== (selected.transcriptPath ?? null))) {
    throw new TurnweaveError("The selected session changed. Run turnweave session again.");
  }
  if (sessionLane) {
    // A failed interactive launch must not initialize or attach an empty lane.
    checkTarget(target, []);
    targetAdapter.requireDeliveryStore?.();
  }
  return withProjectOperation(projectDir, "handoff", () => handoffOwned(projectDir, target, {
    summary, decisions, nextNotes, adopt, from, transfer, checkTarget, targetAdapter, selected, noImport, context, lane, sessionLane,
  }));
}

function handoffOwned(projectDir, target, { summary, decisions, nextNotes, adopt, from, transfer, checkTarget, targetAdapter, selected, noImport, context, lane, sessionLane }) {
  const s = ensureState(projectDir);
  if (sessionLane) resolveSessionLane(s, sessionLane);
  pinHandoffLane(s, lane);
  const originalLane = structuredClone(s.lanes[lane]);
  const lines = [];
  const sourceId = from ?? detectSource(projectDir, s, target);
  if (sourceId === target) throw new TurnweaveError(`Already in ${targetAdapter.displayName}; nothing to hand off.`);
  const sourceAdapter = adapterFor(sourceId);

  if (!sessionLane) checkTarget(target, lines);
  const staleLauncher = launcherIsStale(s, lines);
  const adopted = ensureSourceLinked(projectDir, s, sourceId, adopt, lines, selected);
  checkClaudeSource(s, sourceId, target, { selected, adopted, summary, decisions, nextNotes, context });
  const sourceSlot = agentSlot(s, sourceId);
  const targetSlot = agentSlot(s, target);
  const now = nowIso();
  warnIfSourceUnreadable(projectDir, sourceId, sourceSlot);

  // Only the Claude to Codex route can seed a native thread. Other linked
  // sources, decisions and late Claude messages still belong in the plan.
  const firstClaudeSwitch = !targetSlot.id && sourceId === "claude" && target === "codex";
  const importing = firstClaudeSwitch && !noImport;
  let importNotice;
  if (importing) {
    if (transfer === transferClaudeSession) process.stderr.write(IMPORT_WARNING + "\n");
    const sourceMark = sourceAdapter.currentMark(sourceAdapter.hydrate(projectDir, sourceSlot));
    if (transfer === transferClaudeSession) preflightOfficialImport();
    const res = transfer(sourceSlot.transcriptPath);
    const targetRef = targetAdapter.hydrate(projectDir, { id: res.threadId });
    const imported = targetRef?.transcriptPath && codexImportInfo(targetRef.transcriptPath);
    if (imported?.messages === 0 && hasClaudeConversation(sourceSlot.transcriptPath)) {
      throw new TurnweaveError(
        "Codex returned a thread with no imported conversation text. Turnweave did not link it. " +
        "Check the thread in Codex, then retry with --no-import to send the selected Claude text.",
        { code: "TURNWEAVE_EMPTY_IMPORT", nextCommand: "turnweave session claude --no-import" }
      );
    }
    targetSlot.set({ id: res.threadId, transcriptPath: targetRef?.transcriptPath ?? null });
    const importedPrefix = imported?.mark;
    targetSlot.set({ mark: importedPrefix || (targetRef?.transcriptPath ? targetAdapter.currentMark(targetRef) : now) });
    sourceSlot.set({ mark: sourceMark });
    // Each direction has a separate cursor. A slot's own mark alone cannot
    // prevent the return trip from replaying Claude's history.
    s.knownBy ??= {};
    (s.knownBy[target] ??= {})[sourceId] = sourceMark;
    if (importedPrefix) {
      (s.knownBy[sourceId] ??= {})[target] = importedPrefix;
      importNotice = `Codex history contains ${imported.messages} imported Claude message${imported.messages === 1 ? "" : "s"}.`;
      lines.push(`${OK} First switch: ${importNotice}`);
    } else {
      importNotice = "The official transfer returned a Codex thread. Turnweave could not verify its imported history.";
      lines.push(`${WARN} ${importNotice} The return to Claude may repeat earlier messages.`);
    }
    sourceSlot.set({ idle: false });
  } else if (firstClaudeSwitch) {
    lines.push(`${OK} Skipped native import. Codex will receive the conversation through Turnweave prompt and checkpoint.`);
  }

  const plan = planHandoff(projectDir, s, {
    sourceId, target, adopted, importing, importNotice, context, requireSource: !importing && (selected || noImport),
    summary, decisions, nextNotes, now,
  });
  const { previousInjection, committedLane } = commitHandoff(projectDir, s, plan, {
    sourceId, target, now, originalLane, lines, sessionLane,
  });
  const { delta, sections, messageCount, otherSources: others } = plan;
  lines.push(...contextLines(context, plan.inline));
  if (context?.memory) lines.push(`${OK} Included Claude's project MEMORY.md in this handoff.`);

  if (previousInjection) {
    const dropped = supersedePending(projectDir, previousInjection);
    if (dropped.failedOperations) {
      lines.push(`${WARN} New handoff committed, but previous handoff cleanup was incomplete (${kb(dropped.bytes)} freed). Remaining files were retained; inspect permissions before running turnweave clean.`);
    } else if (dropped.files) {
      lines.push(`${OK} Replaced the previous undelivered handoff to ${targetAdapter.displayName} (${kb(dropped.bytes)} freed).`);
    }
  }

  lines.push(
    `${OK} Prepared ${sourceAdapter.displayName}→${targetAdapter.displayName} context delta ` +
      `(${messageCount} ${importing ? "additional " : ""}messages, ${sections.work.length} work items, ${kb(Buffer.byteLength(delta))}` +
      `${others.length ? `, including catch-up from ${others.join(" and ")}` : ""}).`
  );

  autoPrune(projectDir, lines);
  if (sessionLane) return { message: lines.join("\n"), sessionLane: { ...sessionLane, original: committedLane } };
  lines.push(...switchNote(targetAdapter, targetSlot, sourceAdapter, staleLauncher));
  if (!decisions && !nextNotes) {
    lines.push(`${WARN} No --decisions/--next notes were provided; the delta contains conversation + git truth only.`);
  }
  return lines.join("\n");
}

/** The one honest sentence about what happens next, launcher or not. */
function switchNote(targetAdapter, targetSlot, sourceAdapter, staleLauncher = false) {
  const what = targetSlot.id
    ? `resume your ${targetAdapter.displayName} session`
    : `start a fresh ${targetAdapter.displayName} session seeded with this context`;
  if (underLauncher() && !staleLauncher) {
    return [`${OK} Handoff is ready. Turnweave launcher will close ${sourceAdapter.displayName} and ${what} automatically.`];
  }
  if (underLauncher() && staleLauncher) {
    return [
      `${OK} Handoff is ready.`,
      `${WARN} If the switch stalls, exit ${sourceAdapter.displayName} and run 'turnweave ${targetAdapter.id}' to ${what}. ` +
        `Nothing is lost: this ${sourceAdapter.displayName} session stays linked and resumes next time.`,
    ];
  }
  return [
    `${OK} Handoff is ready.`,
    `${WARN} This session is not running under Turnweave launcher, so nothing switches automatically: ` +
      `exit ${sourceAdapter.displayName} and run 'turnweave ${targetAdapter.id}' to ${what}. ` +
      `Nothing is lost: this ${sourceAdapter.displayName} session stays linked and resumes next time.`,
  ];
}

/** Kept for the existing skills and CLI wiring. */
export function handoffCodex(projectDir, opts = {}) {
  return handoff(projectDir, "codex", { ...opts, from: opts.from ?? "claude" });
}

export function handoffClaude(projectDir, opts = {}) {
  return handoff(projectDir, "claude", opts);
}
