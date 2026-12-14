import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import {
  agentSlot, mutateState, mutateProject, withProjectStateReadLock, writeCheckpoint, safeCheckpointPath,
  CHECKPOINT_KINDS, CONSUMED_SUFFIX,
} from "../state.mjs";
import { composeFullContext, currentGitSha } from "../delta.mjs";
import { writeManifest } from "../audit.mjs";
import { beginPreparation, finishPreparation, recoverPreparations } from "../preparation.mjs";
import { TurnweaveError, WARN } from "../util.mjs";
import { resolveSessionLane } from "../session-lane.mjs";

function discardPreparation(projectDir, deltaRel, written) {
  if (!written.length) return;
  withProjectStateReadLock(projectDir, (disk) => {
    const delta = safeCheckpointPath(projectDir, deltaRel);
    if (!delta) throw new Error("Unsafe preparation path");
    // A write may have committed before a later error was reported. Never
    // remove evidence that a consumer can already see or has consumed.
    if (Object.values(disk?.lanes ?? {}).some((lane) =>
      lane.pendingInjection && safeCheckpointPath(projectDir, lane.pendingInjection.deltaFile) === delta)) return;
    if (fs.existsSync(`${delta}${CONSUMED_SUFFIX}`)) return;
    const files = written.map(({ rel, content, dev, ino }) => {
      const file = safeCheckpointPath(projectDir, rel);
      if (!file) throw new Error("Unsafe preparation path");
      let stat;
      try { stat = fs.lstatSync(file); } catch (error) { if (error.code === "ENOENT") return null; throw error; }
      if (!stat.isFile() || stat.dev !== dev || stat.ino !== ino || fs.readFileSync(file, "utf8") !== content) {
        throw new Error("Preparation evidence changed");
      }
      return file;
    });
    for (const file of files) if (file) fs.unlinkSync(file);
  });
}

/** Publish a complete checkpoint group before replacing the pending handoff. */
export function commitHandoff(projectDir, s, plan, { sourceId, target, now, originalLane, lines, sessionLane }) {
  const lane = s.activeLane;
  const sourceSlot = agentSlot(s, sourceId);
  const targetSlot = agentSlot(s, target);
  const { stem, manifest, auditRel, sections, via, delta, packed, deltaRel: intendedDeltaRel } = plan;
  // Keep the old evidence until the new pending state has committed. A disk or
  // permission failure while preparing its replacement must not destroy it.
  const previousInjection = s.pendingInjection?.agent === target ? s.pendingInjection : null;
  if (previousInjection && safeCheckpointPath(projectDir, previousInjection.deltaFile) ===
      safeCheckpointPath(projectDir, intendedDeltaRel)) {
    throw new TurnweaveError("A handoff with this timestamp is already pending. Retry without changing the existing handoff.");
  }

  let committedLane;
  const written = [];
  const remember = (rel, content) => {
    const { dev, ino } = fs.lstatSync(safeCheckpointPath(projectDir, rel));
    written.push({ rel, content, dev, ino });
  };
  const full = composeFullContext(sections);
  recoverPreparations(projectDir, lane);
  const journal = beginPreparation(projectDir, lane, stem, {
    ...(manifest && auditRel ? { [CHECKPOINT_KINDS.audit]: JSON.stringify(manifest, null, 2) } : {}),
    [CHECKPOINT_KINDS.fullContext]: full,
    [CHECKPOINT_KINDS.delta]: delta,
  });
  try {
    // The manifest is written beside the delta and stays out of it. It costs
    // nothing in tokens and everything it records is ground truth taken from the
    // agents' own files, never from what an agent says about itself: a self-report
    // is an interpretation, and the two turns Antigravity ended without writing a
    // word would have produced no audit trail at all under that design.
    if (manifest && auditRel) {
      const writtenAuditRel = writeManifest(projectDir, lane, stem, manifest);
      remember(writtenAuditRel, JSON.stringify(manifest, null, 2));
    }
    const writtenFullRel = writeCheckpoint(projectDir, lane, `${stem}${CHECKPOINT_KINDS.fullContext}`, full);
    remember(writtenFullRel, full);

    // A first switch is composed exactly like a repeat one. It used to dump the
    // whole conversation inline on the theory that a new agent knows nothing, so
    // clipping it would be a worse start. Two things made that wrong: the delta now
    // leads with the departing agent's summary, which is a better entry point than
    // raw scrollback, and the full context checkpoint survives to hold everything
    // the bounded delta could not. So the new agent gets the reading weighted
    // toward what is recent, as much conversation as the road allows, and a pointer
    // to the rest, instead of a payload too large for its own delivery channel.
    const deltaRel = writeCheckpoint(projectDir, lane, `${stem}${CHECKPOINT_KINDS.delta}`, delta);
    remember(deltaRel, delta);

    s.pendingInjection = {
      agent: target,
      // The road this delta takes, decided here and honoured by exactly one
      // deliverer. Inferring it later from the agent's injection mode looked
      // tempting and is fragile: seeding a first session, resuming one, and
      // resuming one whose hooks are live are three different cases that would
      // have to be told apart from the same field.
      via,
      // null = nothing to resume on that side: the delta seeds the first session
      // the target opens in this project.
      id: targetSlot.id ?? null,
      deltaFile: deltaRel,
      createdAt: now,
      // What this delta carries, per source. Committed to knownBy only once the
      // delta is final, which is after the launcher has added any closing words:
      // committing here would mark the departing agent's last answer as delivered
      // before it was even written.
      sources: packed,
    };
    sourceSlot.set({ ...(Object.hasOwn(packed, sourceId) ? { mark: packed[sourceId] } : {}), idle: false });

    // Preparation runs outside the state lock. Only apply the computed snapshot
    // if its lane is still unchanged; hooks and other commands may have written
    // meanwhile. Changes in another lane must not invalidate this handoff.
    const handoffLane = s.lanes[lane];
    const gitNow = { sha: currentGitSha(projectDir), recordedAt: now };
    const publish = (st) => {
      const laneObj = sessionLane ? resolveSessionLane(st, sessionLane) : st.lanes[lane];
      if (!isDeepStrictEqual(laneObj, originalLane)) {
        throw new TurnweaveError("The lane changed while preparing this handoff. Retry against the current state; no concurrent changes were overwritten.");
      }
      laneObj.agents = handoffLane.agents;
      laneObj.activeAgent = handoffLane.activeAgent;
      laneObj.knownBy = handoffLane.knownBy;
      laneObj.pendingInjection = s.pendingInjection;
      if (plan.snapshot) laneObj.lastContext = { ...plan.snapshot, createdAt: now };
      else delete laneObj.lastContext;
      laneObj.git = gitNow;
      laneObj.pendingHandoff = { target, ready: true, requestedAt: now };
    };
    // Only an explicit picker selection can create a new lane on publication.
    const committed = sessionLane ? mutateProject(projectDir, publish) : mutateState(projectDir, lane, publish);
    committedLane = committed.lanes[lane];
    // mutateState deliberately ignores writers to a lane removed during their
    // preparation. Such a no-op is not a successful handoff.
    if (!committed.lanes[lane]) {
      throw new TurnweaveError("The lane was removed while preparing this handoff. No pending handoff was created.");
    }
  } catch (error) {
    try {
      discardPreparation(projectDir, intendedDeltaRel, written);
      finishPreparation(projectDir, journal);
    }
    catch { error.message += " Preparation cleanup could not be verified; remaining evidence was retained."; }
    throw error;
  }
  // Committed evidence must not be rolled back if bookkeeping cleanup fails.
  try { finishPreparation(projectDir, journal); }
  catch { lines.push(`${WARN} Handoff committed; preparation journal cleanup will be retried after this process exits.`); }
  return { previousInjection, committedLane };
}
