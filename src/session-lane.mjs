// A picker selection belongs to a conversation, even if another terminal
// changes the project's default between drawing the menu and pressing Enter.
import { isDeepStrictEqual } from "node:util";
import { AGENT_IDS } from "./agents/index.mjs";
import { agentSlot, createLane, laneHasLiveLauncher, switchActiveLane } from "./state.mjs";
import { TurnweaveError } from "./util.mjs";

function matchingLanes(state, source, id) {
  return Object.keys(state.lanes).filter(name => state.lanes[name].agents?.[source]?.id === id);
}

export function planSessionLane(state, source, ref) {
  const pinned = process.env.TURNWEAVE_LANE || null;
  const matches = matchingLanes(state, source, ref.id);
  if (Object.values(state.lanes).some(lane => lane.agents[source]?.pendingId === ref.id)) {
    throw new TurnweaveError("This session is still being linked. Finish the first turn and reload.");
  }
  if (matches.length > 1) throw new TurnweaveError("Multiple lanes link this session. Use turnweave lane to check the links.");
  let name = matches[0] ?? pinned ?? state.activeLane;
  let lane = state.lanes[name];
  if (!Object.hasOwn(state.lanes, name) || !lane || Object.hasOwn(lane, "worktree")) {
    throw new TurnweaveError("Run turnweave session inside the intended lane's project directory.");
  }
  if (!matches.length && (Object.values(lane.agents).some(slot => slot.id || slot.pendingId) ||
      lane.pendingHandoff || lane.pendingInjection || laneHasLiveLauncher(state, name))) {
    // Keep other links, delivery cursors and any undelivered handoff together.
    let n = 2;
    do { name = `${source.slice(0, 48)}-${n++}`; } while (Object.hasOwn(state.lanes, name));
    lane = null;
  }
  if (pinned && pinned !== name) throw new TurnweaveError("This terminal is pinned to another lane. Open a separate terminal.");
  if (laneHasLiveLauncher(state, name)) throw new TurnweaveError(`Lane ${name} is open in another terminal. Close it first.`);
  // Reopening a prepared switch must not import twice or supersede delivery.
  const pending = lane?.pendingInjection;
  const target = pending?.agent;
  if ((lane?.pendingHandoff || pending) && (!AGENT_IDS.includes(target) || pending.closing ||
      (pending.id && lane.agents[target]?.id !== pending.id) ||
      (lane.pendingHandoff && lane.pendingHandoff.target !== target) ||
      (target !== source && !Object.hasOwn(pending.sources ?? {}, source)))) {
    throw new TurnweaveError(`Pending handoff. Run turnweave status to check lane ${name} first.`);
  }
  const previous = lane?.agents[source]?.transcriptPath;
  if (previous && previous !== ref.transcriptPath) throw new TurnweaveError("The linked session path has changed. Check turnweave status.");
  return { name, original: structuredClone(lane), pendingTarget: target ?? null, source, id: ref.id, transcriptPath: ref.transcriptPath ?? null };
}

// Called on a private handoff snapshot and again under the state lock. A new
// lane is published only together with its first link or prepared handoff.
export function resolveSessionLane(state, plan) {
  const { name, original, source, id } = plan;
  if (!isDeepStrictEqual(state.lanes[name] ?? null, original) || laneHasLiveLauncher(state, name) ||
      matchingLanes(state, source, id).some(other => other !== name) ||
      Object.values(state.lanes).some(lane => lane.agents[source]?.pendingId === id)) {
    throw new TurnweaveError("Session links changed while selecting. Run turnweave session again.");
  }
  return original ? state.lanes[name] : createLane(state, name);
}

export function openSessionLane(state, plan) {
  const lane = resolveSessionLane(state, plan);
  const slot = agentSlot(lane, plan.source);
  if (!slot.id) slot.set({ id: plan.id, transcriptPath: plan.transcriptPath, mark: null });
  switchActiveLane(state, plan.name);
}
