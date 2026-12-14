import { adapterFor } from "../agents/index.mjs";
import { agentSlot, safeCheckpointPath, CONSUMED_SUFFIX } from "../state.mjs";
import { promptBody, fullContextFor } from "../delivery.mjs";
import { requireClosingComplete } from "../closing.mjs";
import { log, WARN, readOwnedFile } from "../util.mjs";

export function buildCommand(projectDir, s, agent, extra = []) {
  const adapter = adapterFor(agent);
  if (!adapter) return { cmd: null, args: [], note: `Unknown agent '${agent}'.` };

  const slot = agentSlot(s, agent);
  const inj = s.pendingInjection;
  const seeding = !slot.id && inj?.agent === agent && inj.id == null;
  requireClosingComplete(inj);
  if (!slot.id) {
    // A direct first launch needs no incoming handoff. The launcher links the
    // new session through hooks or adoptStartedSession before the next resume.
    // A fresh session. Prompt-injecting agents get the delta as their opening
    // message; hook-injecting ones receive it through their own session hook.
    const { cmd, args } = adapter.startCommand(extra);
    const note = `Starting a new ${adapter.displayName} session for this project…`;
    if (!seeding || adapter.injection !== "prompt") {
      if (seeding) appendKickoff(adapter, args, inj?.via);
      return { cmd, args, note };
    }
    if (inj?.via === "hook") return { cmd, args, note };
    const seeded = readDelta(projectDir, inj);
    // An agent with no openable prompt and no session yet (OpenCode) cannot take a
    // first handoff the normal way: promptArgs is empty and there is nothing to
    // inject into. If it can fabricate its own session, create that session, inject
    // the delta into it, and resume it by id, so the first switch delivers like
    // every later one. The launcher runs the returned write, links the minted id
    // and commits on success; a failed write leaves the delta pending, unchanged.
    if (seeded && typeof adapter.fabricateSession === "function") {
      const fab = adapter.fabricateSession(projectDir, seeded);
      if (fab) {
        const resume = adapter.resumeCommand({ id: fab.id, transcriptPath: null }, extra);
        return { cmd: resume.cmd, args: resume.args, note, carries: inj, preResume: fab.preResume, fabricatedId: fab.id };
      }
    }
    // Carry the delta only if `promptArgs` actually put it on the command line.
    // An agent that returns nothing here (and cannot fabricate) leaves the delta
    // pending rather than letting a blank session mark it delivered; once a session
    // exists and is linked, the resume branch below injects it through preResume.
    const carried = seeded ? adapter.promptArgs(seeded) : [];
    args.push(...carried);
    return { cmd, args, note, carries: carried.length ? inj : null };
  }

  const ref = adapter.hydrate(projectDir, slot) ?? { id: slot.id, transcriptPath: slot.transcriptPath };
  const { cmd, args } = adapter.resumeCommand(ref, extra);
  const note = `Resuming your ${adapter.displayName} session…`;

  // Prompt-injecting agents receive a pending delta as the auto-submitted resume
  // prompt (proven in T2 for Codex). Hook-injecting agents get it from their own
  // session hook instead, so nothing is appended here.
  // `via` is the whole guard against delivering twice: a hook putting the delta
  // into the conversation while the prompt also carried it would repeat it word
  // for word.
  if (inj?.via !== "hook" && adapter.injection === "prompt" && inj?.agent === agent && (inj.id ?? slot.id) === slot.id) {
    const delta = readDelta(projectDir, inj);
    if (delta) {
      // Agents with preResume inject into their own store (e.g. OpenCode: write
      // the delta into its session db, then open the interactive TUI). For them
      // the injection is the only delivery path, so if it cannot be built here —
      // no store, missing tool — the delta stays pending rather than being marked
      // delivered by a session that never received it. The launcher runs the
      // returned command and commits on its success.
      if (typeof adapter.preResume === "function") {
        const pre = adapter.preResume(ref, delta, projectDir);
        return pre ? { cmd, args, note, carries: inj, preResume: pre } : { cmd, args, note };
      }
      const carried = adapter.promptArgs(delta);
      args.push(...carried);
      return { cmd, args, note, carries: carried.length ? inj : null };
    }
  }

  // Hook-injecting agents get the turn their hook cannot open. `carries` stays
  // unset on purpose: the hook still owns delivery, and claiming it here would
  // mark the delta delivered by something that never carried it.
  if ((adapter.injection === "hook" || inj?.via === "hook") && inj?.agent === agent && (inj.id ?? slot.id) === slot.id) {
    appendKickoff(adapter, args, inj.via);
  }
  return { cmd, args, note };
}

/**
 * Open a turn for an agent whose context arrives out of band.
 *
 * Guarded on the adapter implementing it, so an agent that has no way to accept an
 * opening prompt is simply left as it was rather than handed an argument its CLI
 * would treat as a file, a subcommand, or an error.
 */
function appendKickoff(adapter, args, via = null) {
  if (adapter.injection !== "hook" && via !== "hook") return;
  if (typeof adapter.kickoffArgs !== "function") return;
  args.push(...adapter.kickoffArgs());
}

// Reading a command must leave pending delivery retryable until the agent
// produces evidence or a native pre-resume write succeeds.
function readDelta(projectDir, inj) {
  if (!inj?.deltaFile) return null;
  const deltaPath = safeCheckpointPath(projectDir, inj.deltaFile);
  if (!deltaPath) {
    log(`${WARN} Pending delta path is not inside turnweave storage (${inj.deltaFile}); the agent starts without it.`);
    return null;
  }
  let delta;
  try {
    delta = readOwnedFile(deltaPath, { encoding: "utf8", missing: true });
    if (delta === null) {
      // Rename can succeed just before state publication fails. Pending state
      // still requires a delivery attempt; replay rather than acknowledge blind.
      delta = readOwnedFile(deltaPath + CONSUMED_SUFFIX, { encoding: "utf8" });
    }
  } catch {
    log(`${WARN} Pending delta could not be read (${inj.deltaFile}); the agent starts without it.`);
    return null;
  }
  return promptBody(delta, fullContextFor(projectDir, inj.deltaFile), { pointerFirst: inj.agent === "antigravity" });
}
