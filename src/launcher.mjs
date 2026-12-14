// Turnweave launcher loop. Process shape (proven in T4):
//   shell └── turnweave └── exactly one active agent child
// Auto-exit safety (spec §11): SIGTERM is sent ONLY to the exact child PID we
// spawned, ONLY when a persisted handoff is ready AND the agent is idle.
// Never SIGKILL the interactive agent. Never process-name matching. If idle is uncertain: tell the
// user instead of terminating.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { spawn, execFileSync } from "node:child_process";
import {
  ensureState, loadState, mutateState, mutateProject, agentSlot, commitKnown, laneOf,
  safeCheckpointPath, recordLauncher, liveLaunchers, CONSUMED_SUFFIX, DEFAULT_LANE,
} from "./state.mjs";
import { adapterFor, AGENT_IDS } from "./agents/index.mjs";
import { openSessionLane } from "./session-lane.mjs";
import { filterAgentArgs, argumentSummary } from "./agentargs.mjs";
import { resolveArgs, saveArgs, clearArgs, isDangerous } from "./config.mjs";
import {
  deltaWasConsumed,
  fullContextFor,
  deliverableBudget,
  closingWordsNotice,
  hookDeliveryEligible,
  HOOK_DELTA_BYTES,
  PROMPT_DELTA_BYTES,
} from "./delivery.mjs";
import { bindSeed, unbindSeed } from "./seed.mjs";
import { log, dim, bold, OK, WARN, BAD, nowIso, readOwnedFile, transcriptStamp, TurnweaveError } from "./util.mjs";
import { messageBlock } from "./delta.mjs";
import { laneWorkspace } from "./worktree.mjs";
import { withProjectRuntimeLock } from "./storage.mjs";
import { appendClosing, recoverClosing, requireClosingComplete } from "./closing.mjs";
import { buildCommand } from "./launcher/command.mjs";
import { linkStartedSession, watchForNewSession } from "./launcher/link.mjs";

export { buildCommand };

const POLL_MS = 500;
const IDLE_DEBOUNCE_MS = 1000;
const TERM_GRACE_MS = 10000;

// Pin each launcher to the lane it opened even if another terminal switches
// the project default while the agent is running.
let launcherLane = DEFAULT_LANE;

/** loadState, then re-point its view at the lane this launcher is driving. */
function loadPinned(projectDir) {
  const s = loadState(projectDir);
  if (s) s.activeLane = launcherLane;
  return s;
}

export async function runLoop(projectDir, startAgent = null, forward = []) {
  // Accepts either a bare array (older callers) or the split the CLI produces.
  const forwardArgs = Array.isArray(forward) ? forward : (forward?.agentArgs ?? []);
  const turnweaveFlags = Array.isArray(forward) ? {} : (forward?.turnweaveFlags ?? {});
  // `--resume <lane>` resolves to a lane this launcher pins for its whole life,
  // overriding the on-disk default. It has already been validated to exist and made
  // the active lane by the CLI, so here it is only the pin.
  const workspace = laneWorkspace(projectDir, Array.isArray(forward) ? null : (forward?.lane ?? null));
  if (forward?.sessionLane && (workspace.isolated || workspace.lane !== forward.sessionLane.name)) {
    throw new TurnweaveError("The selected lane moved to another workspace. Run turnweave session again.");
  }
  projectDir = workspace.projectDir;
  const wantLane = workspace.lane;
  let s = ensureState(projectDir);
  launcherLane = wantLane ?? s.activeLane ?? DEFAULT_LANE;
  // Command construction may read sessions or prepare native context. Protect
  // the lane before that work, not only immediately before spawning the agent.
  s = mutateProject(projectDir, disk => {
    if (forward?.sessionLane) openSessionLane(disk, forward.sessionLane);
    if (!laneOf(disk, launcherLane)) throw new Error("The selected lane disappeared before launcher startup; nothing was launched.");
    recordLauncher(disk, process.pid, launcherLane);
  });
  s.activeLane = launcherLane;
  let agent = startAgent || s.activeAgent || "claude";

  if (turnweaveFlags.clearArgs) {
    const gone = clearArgs(projectDir, agent);
    log(gone.length ? `${OK} Forgot the saved flags for ${agent}: ${argumentSummary(gone)}` : `${OK} ${agent} had no saved flags.`);
  }
  let justSaved = false;
  if (turnweaveFlags.saveArgs) {
    const saved = saveArgs(projectDir, agent, forwardArgs);
    justSaved = true; // they are in the config now, so do not also count them as typed
    log(`${OK} Saved for ${agent}, and used on every launch from now on: ${argumentSummary(saved)}`);
    log(dim(`  Undo with: turnweave ${agent} --tw-clear-args`));
  }

  // Flags belong to the agent named on the command line (or, when none was
  // named, to the one this loop starts with). They are never carried across a
  // switch: a Claude flag is meaningless or harmful to Codex. Saved defaults for
  // this project come first, and what was typed now comes last, so the moment
  // always has the final word over the default.
  const agentArgs = Object.fromEntries(AGENT_IDS.map((id) => [id, []]));
  for (const id of AGENT_IDS) {
    const typed = id === agent && !justSaved ? forwardArgs : [];
    const { all } = resolveArgs(projectDir, id, typed);
    if (!all.length) continue;
    const { kept, dropped } = filterAgentArgs(id, all);
    agentArgs[id] = kept;
    for (const d of dropped) {
      if (d.isValue) continue;
      log(`${WARN} Ignoring a conflicting argument (value hidden): ${d.why}.`);
    }
  }

  // Ctrl+C typed inside the child goes to the whole foreground process group —
  // the child handles it; the launcher must survive (proven in T4).
  process.on("SIGINT", () => {});

  log(bold("turnweave") + dim(" · Continue coding across agents."));
  warnAboutOtherLauncher(s);

  for (;;) {
    s = ensureState(projectDir);
    s.activeLane = launcherLane; // this launcher drives its own lane, not the on-disk default
    if (s.pendingInjection?.closing) { recoverClosing(projectDir, launcherLane); s = loadPinned(projectDir); }
    // A `lane new --seed` leaves an unbound seed injection for whichever agent opens
    // the lane first. Bind it to this agent under the lock (bindSeed re-checks inside
    // it, so two launchers racing one seeded lane give the seed to exactly one). If
    // this launcher LOST the race, stop cleanly rather than start a second session on
    // the lane: a hook agent would otherwise begin an untracked, seedless one. The
    // session that won runs with the seed; reopen this terminal once it is up.
    let boundSeedThisLaunch = false;
    const freshSeed = s.pendingInjection?.seed && s.pendingInjection.agent == null && !agentSlot(s, agent).id;
    const requiresStore = (freshSeed || s.pendingInjection?.agent === agent) && adapterFor(agent).requireDeliveryStore;
    if (requiresStore) requiresStore();
    if (freshSeed) {
      const won = bindSeed(projectDir, launcherLane, agent, hookDeliveryEligible(agent, agentSlot(s, agent)));
      if (!won) {
        log(`${WARN} Another session is opening the seeded lane '${launcherLane}' and took the seed.`);
        log(dim("  Nothing was started here. Reopen once that session is running."));
        return 0;
      }
      boundSeedThisLaunch = true;
      s = loadPinned(projectDir);
    }
    const { cmd, args, note, carries, preResume, fabricatedId } = buildCommand(projectDir, s, agent, agentArgs[agent]);
    if (requiresStore && !preResume) {
      if (boundSeedThisLaunch) unbindSeed(projectDir, launcherLane, agent);
      throw new TurnweaveError(`${adapterFor(agent).displayName} context is still pending. Check turnweave status before reopening.`);
    }
    if (agentArgs[agent]?.length) {
      const armed = agentArgs[agent].filter(isDangerous);
      // Dim for ordinary flags, plain for the ones that change what the agent may
      // do without asking. A permission bypass nobody notices is the failure this
      // whole project keeps finding in other places.
      if (armed.length) {
        log(`${WARN} ${adapterFor(agent)?.displayName ?? agent} is being launched with arguments that change approval or sandbox permissions (values hidden).`);
      }
      log(dim(`→ Forwarding to ${agent}: ${argumentSummary(agentArgs[agent])}`));
    }
    if (!cmd) {
      log(`${BAD} ${note}`);
      return 1;
    }

    // This launch consumes any pending handoff towards `agent`. Read-modify-write
    // under the lock so a hook writing the same lane in parallel is not clobbered.
    s = mutateState(projectDir, launcherLane, (st) => {
      if (st.pendingHandoff?.target === agent) st.pendingHandoff = null;
      st.activeAgent = agent;
      recordLauncher(st, process.pid, launcherLane);
      agentSlot(st, agent).set({ idle: false });
    });
    s.activeLane = launcherLane;

    if (note) log(dim(`→ ${note}`));
    // Pre-resume: agents like OpenCode cannot take a delta on the command line
    // and cannot receive one through a hook, so the launcher injects it into
    // their own store before the interactive session opens.
    //
    // For these agents the injection IS the delivery. `watchForDelivery` commits
    // when the target produces new activity after start, and a pre-inserted
    // message never produces any, so a successful injection would otherwise sit
    // pending forever and be re-injected on the next launch. So this commits on
    // success, right here, and leaves the delta pending on failure — never
    // renamed, so the next launch delivers it again, and the write is idempotent
    // so a retry cannot duplicate it. `watchForDelivery` is skipped entirely for
    // preResume agents below.
    if (preResume) {
      let injected = false;
      try {
        log(dim(`→ ${preResume.note}`));
        execFileSync(preResume.cmd, preResume.args, {
          stdio: preResume.input === undefined ? "ignore" : ["pipe", "ignore", "ignore"],
          input: preResume.input,
          cwd: projectDir,
          env: childEnv(launcherLane),
          timeout: preResume.timeout ?? 15000,
          // This bounded store helper is not the interactive agent. A helper
          // ignoring SIGTERM must not hold the synchronous launcher forever.
          killSignal: "SIGKILL",
        });
        injected = true;
      } catch (error) {
        const timedOut = error?.code === "ETIMEDOUT" || error?.signal === "SIGTERM";
        const operation = preResume.operation ?? `context injection into ${agent}`;
        const detail = timedOut
          ? `${operation} timed out after ${preResume.timeout ?? 15000}ms`
          : `${operation} failed`;
        log(`${WARN} ${detail}. Context stays pending. Retry with turnweave ${agent} --resume ${launcherLane}.`);
      }
      if (!injected) return 1;
      if (carries && !commitDelivery(projectDir, carries, fabricatedId)) {
        log(`${WARN} Session state changed during delivery. Check turnweave status before reopening.`);
        return 1;
      }
      if (fabricatedId) s = loadPinned(projectDir);
    }
    // A session we are about to create belongs to this project, and until it is
    // written into state it cannot be resumed: `turnweave <agent>` would start fresh and
    // the next handoff would mint yet another session. Claude records itself via
    // its SessionStart hook; every other agent needs the launcher to do it.
    const startedAt = nowIso();
    const needsLink = !agentSlot(s, agent).id;
    let deliveryBaseline = null;
    if (carries && !preResume) {
      const slot = agentSlot(s, agent);
      const adapter = adapterFor(agent);
      try {
        let ref = slot.id ? adapter.hydrate(projectDir, slot) : null;
        // Discovery may omit a path until the resumed process creates it. Read
        // the recorded path so absence can be distinguished from access failure.
        if (ref && !ref.transcriptPath && slot.transcriptPath) ref = { ...ref, transcriptPath: slot.transcriptPath };
        if (!slot.id || ref) deliveryBaseline = { id: slot.id ?? null, mark: ref ? adapter.currentMark(ref) : null };
      } catch {
        // Without a pre-spawn baseline, old transcript text cannot prove receipt.
      }
    }
    const child = spawn(cmd, args, { stdio: "inherit", cwd: projectDir, env: childEnv(launcherLane, agent) });
    // **A spawn is not a delivery.** This committed here, on the reasoning that a
    // process which started is a process carrying the delta — and a started process
    // only proves the CLI launched, not that the prompt reached the model. When it
    // does not, the delta has already been renamed `.consumed` and the pending item
    // cleared, so the handoff is gone with nothing to retry and no way to tell.
    // That is not hypothetical: a Claude→Codex handoff was lost exactly this way,
    // and the only evidence afterwards was a checkpoint that never appeared.
    //
    // Delivery is now committed when the target actually says something. If it
    // never does, the pending item survives and `turnweave` can hand it over again.
    // The cost of being wrong in this direction is a handoff delivered twice,
    // which is visible and recoverable; the cost in the other direction is one
    // delivered never, which is neither.
    // preResume agents committed above, at injection time; watching them for
    // after-start activity would never fire and would leave the delta pending.
    const delivery = carries && !preResume ? watchForDelivery(projectDir, agent, carries, deliveryBaseline) : null;
    const linker = needsLink ? watchForNewSession(projectDir, launcherLane, agent, startedAt, child.pid, POLL_MS * 4) : null;

    const termHandler = () => {
      try {
        child.kill("SIGTERM");
      } catch {}
    };
    process.once("SIGTERM", termHandler);

    const pendingBefore = s.pendingInjection?.agent === agent ? s.pendingInjection : null;
    const watcher = watchForHandoff(projectDir, agent, child);
    const exit = await waitForExit(child);
    watcher.stop();
    linker?.stop();
    // A short first session can finish before the linking poll. Delivery needs
    // its identity to read evidence, so settle linking before delivery, not after.
    delivery?.stop();
    process.removeListener("SIGTERM", termHandler);
    if (needsLink) linkStartedSession(projectDir, launcherLane, agent, startedAt, child.pid);
    // One last look before giving up on it. A short session — an agent that answered
    // and exited quickly — can finish between polls, and an uncommitted delta there
    // would be re-delivered on the next launch for no reason. If it still shows no
    // activity the delta stays pending on purpose: retryable beats lost.
    delivery?.settle();

    if (exit.error) {
      // A seed belongs to whoever actually OPENS the lane. This agent never started,
      // so hand the seed back: revert it to unbound, so the next agent can become the
      // first opener instead of it staying locked to a launch that never ran.
      if (boundSeedThisLaunch) unbindSeed(projectDir, launcherLane, agent);
      if (exit.error.code === "ENOENT") {
        log(`${BAD} '${cmd}' is not installed or not on PATH. Run: turnweave doctor`);
      } else {
        log(`${BAD} Failed to start '${cmd}': ${exit.error.message}`);
      }
      return 1;
    }

    s = loadPinned(projectDir);
    // Hook delivery is a judgement, not a certainty: hooks do not run until the
    // user trusts them and that trust can be withdrawn without telling anyone.
    // So the guess is checked rather than believed. Nothing is resent
    // automatically, because the next handoff supersedes this delta anyway; what
    // matters is that a delta which never arrived is never passed over quietly.
    if (pendingBefore && (pendingBefore.via === "hook" || adapterFor(agent).injection === "hook") && !deltaWasConsumed(projectDir, pendingBefore)) {
      log(`${WARN} Hook delivery of the context for ${agent} could not be confirmed.`);
      log(dim(`  Run turnweave status and turnweave inspect to check pending context and stored evidence before retrying.`));
      log(dim(`  Check the SessionStart hook in ${adapterFor(agent).displayName} with /hooks. Run turnweave doctor to check the installation.`));
    }
    // The agent's closing message is written after the handoff command runs, so
    // it is never in the delta the handoff produced. Now that the process has
    // exited it IS on disk: fold it in before the other agent reads anything.
    if (s) appendFinalWords(projectDir, s, agent);
    const pending = s?.pendingHandoff;
    if (pending?.target && pending.target !== agent) {
      log("");
      log(`${OK} Switching: ${bold(agent)} → ${bold(pending.target)}`);
      agent = pending.target;
      continue;
    }

    if (exit.code !== 0 && exit.code !== 143 && exit.signal !== "SIGTERM") {
      log(`${WARN} ${agent} exited with status ${exit.code ?? exit.signal}. Turnweave state is preserved — run 'turnweave' to continue.`);
      // The switch is normally driven by the departing agent running the handoff
      // itself. An agent that died — a quota 429, a crash — never got to, so its
      // work would sit stranded in its own session with nothing pointing at it.
      // The whole loop used to wait blind for a handoff that could never arrive.
      // Say plainly that the work survived and exactly how to carry it forward.
      warnStrandedWork(projectDir, agent);
      return exit.code ?? 1;
    }
    log(`${OK} Turnweave session ended. Run 'turnweave' anytime to continue where you left off.`);
    return 0;
  }
}

/**
 * After an agent dies without handing off, tell the user its work is not lost.
 *
 * The recovery already works, it was just never reachable: the delta is built
 * from the agent's own transcript, not from the live process, so a dead agent's
 * work is still on disk. This names the one command that carries it forward and
 * the agents it can go to, so nobody has to know the incantation to avoid losing
 * a session. Silent about a clean exit with nothing pending, because then there
 * is nothing stranded to recover.
 */
export function warnStrandedWork(projectDir, agent) {
  let hasWork = false;
  try {
    const s = loadPinned(projectDir);
    const slot = agentSlot(s, agent);
    if (!slot.id) return;
    const adapter = adapterFor(agent);
    const ref = adapter.hydrate(projectDir, slot);
    if (!ref) return;
    // Messages OR files. An agent that spent its last turn editing and said
    // nothing has left work worth recovering just the same, and counting only
    // what it SAID would stay silent on exactly that session. Found in review.
    const activity = adapter.activitySince(ref, slot.mark);
    hasWork = (activity.messages?.length ?? 0) > 0 || (activity.patchedFiles?.length ?? 0) > 0;
    if (!hasWork) return;
    const targets = AGENT_IDS.filter((id) => id !== agent && agentSlot(s, id).id);
    const pick = targets[0] ?? "<target>";
    log(`${OK} ${adapter.displayName}'s work is saved, not lost. Carry it forward from any terminal:`);
    log(dim(`  turnweave handoff ${pick} --from ${agent}`));
  } catch {
    // Best-effort help. Never let a recovery hint fail the exit path.
  }
}

/**
 * Commit a delta only once the receiving agent has actually said something.
 *
 * The distinction this exists for: `spawn` fires when the CLI process starts, and
 * a prompt handed to a CLI that ignores it produces exactly the same spawn as one
 * that reads it. Committing there marks a handoff delivered on the strength of an
 * event that cannot tell those apart.
 *
 * `activitySince` is vendor-specific by design (each adapter knows how to read its
 * own transcript), so this asks the adapter rather than guessing. An adapter that
 * cannot answer returns nothing, and then nothing is committed — which leaves the
 * delta pending and retryable, the safe direction.
 */
function watchForDelivery(projectDir, agent, carries, baseline) {
  const adapter = adapterFor(agent);
  if (!adapter || typeof adapter.activitySince !== "function" || !baseline) {
    // No way to observe. Committing blind would restore the bug this replaces, so
    // the delta simply stays pending until something can confirm it landed. Both
    // handles are present so the caller's `delivery?.settle()` never throws on an
    // adapter that cannot watch.
    return { stop: () => {}, settle: () => {} };
  }

  function check() {
    const s = loadPinned(projectDir);
    if (!s) return;
    const slot = agentSlot(s, agent);
    if (!slot.id) return;
    if (baseline.id && baseline.id !== slot.id) return;
    let delivered = false;
    try {
      const ref = adapter.hydrate(projectDir, slot) ?? { id: slot.id, transcriptPath: slot.transcriptPath };
      const activity = adapter.activitySince(ref, baseline.mark);
      // Explicit receipts may be independent of transcript quality. Otherwise
      // only a new assistant answer in a complete, unreplayed tail is evidence:
      // old answers replayed after a rewrite did not answer this delivery.
      delivered = activity?.deliveryObserved ?? (activity?.sourceComplete !== false &&
        activity?.sourceRewritten !== true && activity?.messages?.some(message => message.role === "assistant"));
    } catch {
      // A transcript we cannot read is not evidence of delivery.
      return;
    }
    if (delivered) {
      commitDelivery(projectDir, carries);
      stop();
    }
  }

  // A transient state read or lock error must not abandon the running child.
  // The synchronous settle on exit still surfaces persistent errors.
  const timer = setInterval(() => {
    try { check(); } catch { /* retry at the next poll */ }
  }, POLL_MS * 4);
  timer.unref?.();
  const stop = () => clearInterval(timer);
  return { stop, settle: check };
}

/**
 * Another launcher already running for this project is usually a forgotten tab,
 * and forgotten tabs accumulate: three were found alive on the author's machine,
 * two of them orphaned. It is only ever a warning. Launchers are tracked per pid
 * now, and dead ones are pruned on every launch, so a stale entry cannot scare
 * anyone; when the other launcher's lane is known, name it, since with lanes the
 * two are often meant to be separate rather than a forgotten duplicate.
 */
function warnAboutOtherLauncher(s) {
  const other = liveLaunchers(s).find((l) => l.pid !== process.pid);
  if (!other) return;
  const where = other.lane ? ` on lane ${other.lane}` : "";
  log(`${WARN} Another turnweave launcher (pid ${other.pid})${where} is already running for this project.`);
  log(dim("  Both will keep working, but they do not share one session. Close the one you are done with."));
}

/**
 * Has the agent finished the turn it was in when the handoff was requested?
 *
 * A turn ending is something an agent can simply tell us through its Stop hook,
 * and something we otherwise have to infer by re-reading its transcript looking
 * for a vendor-specific completion record.
 *
 * The marker is read first because it is both cheaper and truer: it costs
 * nothing, it arrives when the turn ends rather than whenever the file is next
 * flushed, and it does not depend on a field name a vendor may rename. It cannot
 * be stale either, since the launcher clears it before every launch, so a marker
 * found here belongs to this run.
 *
 * Parsing stays as the fallback, and that is not tidiness. Hooks do not run
 * until they are trusted, and a launcher that listened only for a hook would
 * wait for a switch that can never come.
 */
export function turnHasEnded(projectDir, s, agent, pending) {
  const slot = agentSlot(s, agent);
  if (slot.idle === true) return true;

  const adapter = adapterFor(agent);
  if (!adapter) return false;
  const ref = slot.id ? adapter.hydrate(projectDir, slot) : null;
  return ref ? adapter.idleAfter(ref, pending.requestedAt) === true : false;
}

/**
 * Record observed delivery only while this exact injection is still pending.
 * Rename precedes the state write; a crash between them leaves pending state
 * whose consumed file is replayed on retry. This is not an exactly-once receipt.
 */
function commitDelivery(projectDir, inj, fabricatedId = null) {
  if (!inj?.deltaFile) return false;
  return withProjectRuntimeLock(projectDir, () => commitDeliveryOwned(projectDir, inj, fabricatedId));
}

function commitDeliveryOwned(projectDir, inj, fabricatedId) {
  let acknowledged = false;
  mutateState(projectDir, launcherLane, (st) => {
    // The child can answer after a replacement handoff or unlink changed state.
    // Its old observation cannot acknowledge that newer delivery or rewind marks.
    if (JSON.stringify(st.pendingInjection) !== JSON.stringify(inj)) return;
    const slot = agentSlot(st, inj.agent);
    if (inj.id && slot.id !== inj.id) return;
    if (fabricatedId && slot.id && slot.id !== fabricatedId) return;
    requireClosingComplete(st.pendingInjection);
    const deltaPath = safeCheckpointPath(projectDir, inj.deltaFile);
    if (!deltaPath) return;
    try {
      fs.renameSync(deltaPath, deltaPath + CONSUMED_SUFFIX);
    } catch (error) {
      if (error.code !== "ENOENT") return;
      // Only the crash-recovery form is admissible, never absent/linked evidence.
      try { readOwnedFile(deltaPath + CONSUMED_SUFFIX); }
      catch { return; }
    }
    // The first native OpenCode ID and its delivery receipt are one state change.
    if (fabricatedId) slot.set({ id: fabricatedId, transcriptPath: null });
    commitKnown(st, inj);
    st.pendingInjection = null;
    acknowledged = true;
  });
  return acknowledged;
}

/**
 * Append whatever the departing agent said after it ran the handoff. Without
 * this its final answer, usually the substantive one, is silently dropped: the
 * handoff runs mid-turn, and the message is only persisted when the turn ends.
 */
export function appendFinalWords(projectDir, s, agent) {
  const inj = s.pendingInjection;
  if (!inj || inj.agent === agent) return;
  return withProjectRuntimeLock(projectDir, () => {
    // The caller read state before taking ownership. Delivery or a replacement
    // handoff may have won in between; never append or acknowledge that old view.
    const current = loadPinned(projectDir);
    if (current?.pendingInjection?.closing) {
      recoverClosing(projectDir, launcherLane);
      return;
    }
    const source = state => {
      const slot = agentSlot(state, agent);
      return { id: slot.id, transcriptPath: slot.transcriptPath, mark: slot.mark };
    };
    if (!current || !isDeepStrictEqual(current.pendingInjection, inj) ||
        !isDeepStrictEqual(source(current), source(s))) {
      log(`${WARN} Pending handoff changed before closing words could be added; nothing was appended.`);
      return;
    }
    return appendFinalWordsOwned(projectDir, current, agent);
  });
}

function appendFinalWordsOwned(projectDir, s, agent) {
  const inj = s.pendingInjection;
  const adapter = adapterFor(agent);
  const slot = agentSlot(s, agent);
  if (!adapter || !slot.id) return;

  let ref = adapter.hydrate(projectDir, slot);
  if (!ref) return;
  let tail, finalMark;
  try {
    const before = transcriptStamp(ref);
    if (adapter.snapshotSource) ref = adapter.snapshotSource(ref);
    if (!ref) throw new Error("Closing source snapshot unavailable");
    finalMark = adapter.currentMark(ref);
    if (adapter.parseProbe(ref).status !== "readable") {
      log(`${WARN} Closing words from ${adapter.displayName} could not be read completely; progress was not advanced.`);
      return;
    }
    tail = adapter.activitySince(ref, slot.mark);
    // The final mark must describe the same source that supplied the words,
    // including a separate event stream. Changed sources can be retried later.
    if (tail.sourceComplete === false || !isDeepStrictEqual(before, transcriptStamp(ref))) {
      log(`${WARN} Closing words from ${adapter.displayName} could not be read completely; progress was not advanced.`);
      return;
    }
  } catch {
    log(`${WARN} Closing words from ${adapter.displayName} could not be read completely; progress was not advanced.`);
    return;
  }
  if (!tail.messages.length) return;

  const deltaPath = safeCheckpointPath(projectDir, inj.deltaFile);
  if (!deltaPath) return; // a deltaFile that escapes .turnweave is never appended to
  // These used to be cut to their first 220 characters, by a second copy of a
  // rule written by hand in a file nobody was looking at. The departing agent's
  // last answer is the substantive one often enough that appending it at all was
  // a deliberate fix, and clipping it undid most of that fix in silence.
  const heading = `${tail.sourceRewritten ? "Replayed context" : "Closing words"} from ${adapter.displayName}`;
  const replayNotice = tail.sourceRewritten
    ? "The previously marked conversation changed after preparation. This is the current readable conversation, not only new closing words; earlier context may repeat.\n\n"
    : "";
  const verbatim = replayNotice + tail.messages.map((m) => messageBlock(m, adapter.displayName)).join("\n\n");

  // The full context checkpoint takes them first and always, because it has no
  // budget over it and because the delta may not be able to hold them.
  // Refuse an unsafe delta before changing its companion evidence. Missing full
  // evidence must not be recreated as a fragment containing only closing words.
  try { readOwnedFile(deltaPath); }
  catch (cause) {
    throw new TurnweaveError("The pending delta could not be read safely. Closing words were not appended and delivery progress was not advanced.", {
      code: "TURNWEAVE_CHECKPOINT_APPEND_FAILED", operation: "append closing words", cause,
    });
  }

  // Whether the delta can hold them is a real question and was never asked.
  //
  // The delta is composed to fill its road's budget, and this appends to it
  // afterwards with the process that decided that budget already finished. So a
  // full delta plus closing words exceeds the limit, and `fit` cuts the tail at
  // delivery — which is exactly these words, the last answer this whole function
  // exists to save. Measured before the fix: 130728 bytes composed against a
  // 131072 ceiling became 133690, and the closing words were what went.
  //
  // The room is known here, so it is checked here. When they fit they travel in
  // the delta as before. When they do not, the delta says where they are instead
  // of carrying a copy that will be cut off mid-sentence somewhere else.
  // Delivery appends its own pointer to this file on the way out, so the room
  // here is the road minus that line, not the road.
  const road = deliverableBudget(
    inj.via === "hook" ? HOOK_DELTA_BYTES : PROMPT_DELTA_BYTES,
    fullContextFor(projectDir, inj.deltaFile)
  );
  const block = `\n\n${heading}\n\n${verbatim}\n`;
  // The handoff reserved the longer of the normal and replay notices before
  // composing, so either wording fits without cutting the warning.
  const pointer = closingWordsNotice(adapter.displayName, tail.sourceRewritten);
  appendClosing(projectDir, launcherLane, s, agent, finalMark,
    `\n## ${heading}\n\n${verbatim}\n`,
    used => used + Buffer.byteLength(block) <= road ? block : pointer);
  log(dim(`→ Added ${tail.messages.length} ${tail.sourceRewritten ? "replayed" : "closing"} message(s) from ${agent} to the handoff.`));
}

/**
 * Watch machine-local turnweave state for a ready handoff away from the running agent,
 * then terminate the child — idle-safely.
 */
function watchForHandoff(projectDir, agent, child) {
  let stopped = false;
  let terminated = false;
  let idleSince = null;
  let warnedManual = false;
  let warnedUnreadable = false;

  const timer = setInterval(() => {
    if (stopped || terminated) return;
    let s;
    try {
      s = loadPinned(projectDir);
    } catch (e) {
      // Almost always: this launcher started before a state upgrade and can no
      // longer read the file. Silence here looks exactly like "no handoff is
      // pending", so the user sits waiting for a switch that can never come.
      if (!warnedUnreadable) {
        warnedUnreadable = true;
        process.stderr.write(
          `\n${WARN} turnweave: cannot read turnweave state — ${e.message}\n` +
            `   This launcher is running older code than the state file. Exit ${agent} and run 'turnweave' again;\n` +
            "   the pending handoff is saved and will be applied by the new launcher.\n"
        );
      }
      return;
    }
    const pending = s?.pendingHandoff;
    if (!pending?.ready || pending.target === agent) {
      idleSince = null;
      return;
    }

    const idle = turnHasEnded(projectDir, s, agent, pending);

    if (!idle) {
      // Uncertain/no idle signal: after a generous window, fall back to a
      // clear manual message rather than terminating (safety over magic).
      if (!warnedManual && Date.now() - Date.parse(pending.requestedAt) > 60000) {
        warnedManual = true;
        process.stderr.write(
          `\n${WARN} turnweave: handoff to ${pending.target} is ready but ${agent} did not report idle.\n` +
            `   Exit ${agent} normally and Turnweave will continue automatically.\n`
        );
      }
      return;
    }

    if (!idleSince) {
      idleSince = Date.now();
      return; // debounce: confirm idle persists across one more poll
    }
    if (Date.now() - idleSince < IDLE_DEBOUNCE_MS) return;

    // Final consistency re-check straight from disk before signaling.
    const fresh = loadPinned(projectDir);
    if (!fresh?.pendingHandoff?.ready || fresh.pendingHandoff.target === agent) return;

    terminated = true;
    process.stderr.write(`\n${OK} turnweave: ${agent} is idle — switching to ${fresh.pendingHandoff.target}…\n`);
    try {
      child.kill("SIGTERM"); // exact child PID only; never SIGKILL (proven safe in T4)
    } catch {}
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        process.stderr.write(
          `${WARN} turnweave: ${agent} did not exit after SIGTERM. Please exit it manually; state is safe.\n`
        );
      }
    }, TERM_GRACE_MS).unref();
  }, POLL_MS);

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}

function waitForExit(child) {
  return new Promise((resolve) => {
    child.once("error", (error) => resolve({ error }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}

export function childEnv(lane = null, agent = null) {
  const env = { ...process.env };
  // The curl installer can supply a private runtime. Claude's plugin hooks
  // invoke "node" by name, even when the login shell has no Node installation.
  const nodeDir = path.dirname(process.execPath);
  if (agent === "claude" && !(env.PATH ?? "").split(path.delimiter).includes(nodeDir)) {
    env.PATH = [env.PATH, nodeDir].filter(Boolean).join(path.delimiter);
  }
  // OpenCode 1.18.31's updater can leave its package-manager probe alive after
  // the TUI exits. Keep managed sessions stable; update outside Turnweave.
  if (agent === "opencode") env.OPENCODE_DISABLE_AUTOUPDATE = "true";
  // The lane this launcher is driving, so the agent's own hooks write the session
  // they belong to rather than whatever lane happens to be active project-wide.
  // The hook reads this first and falls back to matching the session id only when
  // it is absent, which is exactly the first-session case where no id exists yet.
  if (lane) env.TURNWEAVE_LANE = lane;
  // Never look like a nested Claude session to the child TUIs.
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  // Codex exports its thread id into the session, so without this it inherits
  // into whatever we spawn and makes a Grok or Antigravity session look like a
  // Codex one. Hygiene, not the guarantee: source detection prefers this
  // launcher's own record precisely so that a missed variable cannot mislead it.
  delete env.CODEX_THREAD_ID;
  // OpenCode: no known host-detection env var exported to children, but clean
  // any future ones for the same hygiene reason as Codex above.
  delete env.OPENCODE_SESSION_ID;
  // Mark agent children so `turnweave handoff` can tell whether the launcher is
  // actually watching (auto-switch) or the user started the agent bare (manual).
  env.TURNWEAVE_LAUNCHER = "1";
  return env;
}
