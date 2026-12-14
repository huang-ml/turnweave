import { fullContextFor } from "../delivery.mjs";
import { adapterFor } from "../agents/index.mjs";
import { agentSlot, laneOf, loadState, mutateState, sessionWasUnlinked, SKIP_STATE_WRITE } from "../state.mjs";
import { dim, log, WARN } from "../util.mjs";

// A hook or another terminal can claim a session while discovery scans the
// filesystem. Only an unclaimed session may fill an empty slot under the lock.
export function linkDiscoveredSession(projectDir, lane, agent, ref) {
  let linked = false;
  mutateState(projectDir, lane, state => {
    const current = state.agents[agent];
    if (current?.id || sessionWasUnlinked(current, ref.id)) return SKIP_STATE_WRITE;
    if (current?.pendingId && current.pendingId !== ref.id) return SKIP_STATE_WRITE;
    for (const [name, other] of Object.entries(state.lanes)) {
      if (name === lane) continue;
      const slot = other.agents?.[agent];
      if (slot?.id === ref.id || slot?.pendingId === ref.id) return SKIP_STATE_WRITE;
    }

    // Keep the initial mark empty so the first handoff covers this entire session.
    agentSlot(state, agent).set({ id: ref.id, transcriptPath: ref.transcriptPath ?? null });
    delete state.agents[agent].pendingId;
    delete state.agents[agent].pendingPath;
    linked = true;
  });
  return linked;
}

export function linkStartedSession(projectDir, lane, agent, startedAt, childPid) {
  const adapter = adapterFor(agent);
  if (!adapter?.adoptStartedSession) return false;
  const current = laneOf(loadState(projectDir), lane);
  if (!current || current.agents?.[agent]?.id) return false;

  let candidates = [];
  try {
    const pending = current.pendingInjection;
    const checkpoint = pending?.agent === agent ? fullContextFor(projectDir, pending.deltaFile) : null;
    candidates = adapter.adoptStartedSession(projectDir, { startedAt, childPid, checkpoint }) ?? [];
  } catch (error) {
    if (error.code === "TURNWEAVE_DISCOVERY_INCOMPLETE") log(`${WARN} ${error.message}`);
    return false;
  }
  if (candidates.length !== 1) {
    if (candidates.length > 1) {
      log(
        `${WARN} Found ${candidates.length} new ${adapter.displayName} sessions for this project; ` +
          "not linking any of them. Hand off from inside the one you want."
      );
    }
    return false;
  }
  if (!linkDiscoveredSession(projectDir, lane, agent, candidates[0])) return false;
  log(dim(`→ Linked this ${adapter.displayName} session to the project.`));
  return true;
}

/** Poll for the started session while the child runs, then stop at the first link. */
export function watchForNewSession(projectDir, lane, agent, startedAt, childPid, pollMs) {
  const timer = setInterval(() => {
    try {
      if (linkStartedSession(projectDir, lane, agent, startedAt, childPid)) stop();
    } catch { /* retry state I/O while the agent runs, then check synchronously on exit */ }
  }, pollMs);
  timer.unref?.();
  const stop = () => clearInterval(timer);
  return { stop };
}
