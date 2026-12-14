import { collectContext } from "../context/index.mjs";
import path from "node:path";
import { selectedProjectSession } from "../discover.mjs";
import { agentSlot, laneOf, DEFAULT_LANE } from "../state.mjs";
import { adapterFor, AGENT_IDS } from "../agents/index.mjs";
import { laneWorkspace } from "../worktree.mjs";
import { requireClosingComplete } from "../closing.mjs";
import { TurnweaveError, fileExists, log, OK, WARN } from "../util.mjs";

export function assertHandoffWorkspace(projectDir) {
  const workspace = laneWorkspace(projectDir, process.env.TURNWEAVE_LANE || null);
  if (workspace.isolated) throw new TurnweaveError(`Run the handoff from the lane's worktree directory: ${workspace.projectDir}`);
  return workspace.lane ?? DEFAULT_LANE;
}

// Keep the original lane even if another terminal switches the project default.
export function pinHandoffLane(s, lane) {
  const current = laneOf(s, lane);
  if (!current || Object.hasOwn(current, "worktree")) {
    throw new TurnweaveError("The selected lane is missing or has moved. Reopen the intended lane before handing off.", {
      code: "TURNWEAVE_LANE_UNAVAILABLE", nextCommand: "turnweave lane",
    });
  }
  s.activeLane = lane;
  requireClosingComplete(s.pendingInjection);
}

// The launcher's active agent outranks inherited environment markers.
export function detectSource(projectDir, s, target) {
  const underLauncher = !!process.env.TURNWEAVE_LAUNCHER;
  const fromEnv = underLauncher ? null : hostFromEnv();
  const candidate = (underLauncher ? s.activeAgent : (fromEnv ?? s.activeAgent)) ?? null;
  if (candidate && candidate !== target) return candidate;

  const others = AGENT_IDS.filter((agentId) => agentId !== target);
  // Only one other agent is linked: it must be the one handing off.
  const linked = others.filter((agentId) => agentSlot(s, agentId).id);
  if (linked.length === 1) return linked[0];
  if (linked.length > 1) {
    throw new TurnweaveError(
      `Cannot tell which agent is handing off to ${target}: ${linked.join(" and ")} are both linked. ` +
        "Run this from inside an agent started by Turnweave."
    );
  }
  // Nothing linked yet: only one agent has a session in this project, so a
  // first handoff from a bare session still works (adoption rules still apply).
  // Source detection must stay bounded and side-effect-free. OpenCode's normal
  // discovery may start a temporary server when its CLI cannot list sessions;
  // probing every unlinked agent here would start that server on every handoff
  // and can leave a child behind when the vendor CLI is unavailable. Full
  // discovery still runs when the source is known and needs to be adopted.
  const discovered = others.filter((agentId) => adapterFor(agentId).discover(projectDir, {
    allowServerFallback: false,
    timeout: 1000,
  }));
  if (discovered.length === 1) return discovered[0];
  throw new TurnweaveError(
    `Cannot tell which agent is handing off to ${target}: no linked or discoverable ` +
      `${others.join(" or ")} session in this project. ` +
      "Run this from inside an agent started in this directory."
  );
}

/**
 * The only place an environment variable may name the running agent, and only for
 * sessions Turnweave did not start. Two adapters claiming the environment at once
 * means the markers are ambient rather than proof, so nothing is claimed at all.
 */
function hostFromEnv(env = process.env) {
  const claimed = AGENT_IDS.filter((agentId) => adapterFor(agentId).detectHost?.(env) === agentId);
  return claimed.length === 1 ? claimed[0] : null;
}

/**
 * A session we hold an id for, whose file is not there, is a broken link rather
 * than an empty one. Naming it here means the reason travels with the handoff
 * instead of surfacing later as somebody else's error.
 */
export function warnIfSourceUnreadable(projectDir, sourceId, sourceSlot) {
  if (!sourceSlot?.id) return; // nothing linked yet is a different, handled case
  const adapter = adapterFor(sourceId);
  let ref = null;
  try {
    ref = adapter?.hydrate?.(projectDir, sourceSlot) ?? null;
  } catch {}
  const transcriptPath = ref?.transcriptPath ?? sourceSlot.transcriptPath ?? null;
  // Two kinds of readable. Most agents keep a transcript file, and readable means
  // the file is there. OpenCode keeps its session in a database and is read
  // through `opencode export`, so it has no transcript file by design; warning
  // that it has "no transcript on disk" was wrong on every OpenCode handoff.
  // For those, readability is whether the export parses, which parseProbe answers.
  if (transcriptPath) {
    if (fileExists(transcriptPath)) return;
  } else if (typeof adapter?.parseProbe === "function" && ref) {
    const probe = adapter.parseProbe(ref);
    if (probe?.status === "readable" || probe?.status === "partial") return;
  }
  log(
    `${WARN} The linked ${adapter?.displayName ?? sourceId} session could not be read` +
      `${transcriptPath ? ` (no transcript at ${path.basename(transcriptPath)})` : ""}; ` +
      "this handoff can only carry your notes and the git delta."
  );
}

export function sourceOptions(projectDir, target, { from, session, adopt, noImport, includeMemory, ...options }) {
  if (noImport && (from !== "claude" || target !== "codex")) {
    throw new TurnweaveError("Use --no-import with 'turnweave handoff codex --from claude'.");
  }
  if (includeMemory && from !== "claude") {
    throw new TurnweaveError("Use --include-memory with --from claude.");
  }
  if (session !== null && (adopt || !["claude", "codex"].includes(from))) {
    throw new TurnweaveError("Use --session with --from claude or --from codex. Omit --adopt when selecting an exact session.");
  }
  return {
    selected: session === null ? null : selectedProjectSession(projectDir, from, session),
    context: collectContext(projectDir, from, target, { ...options, includeMemory }),
  };
}

/**
 * Make sure the source agent is linked, adopting its running session when needed.
 * Deterministic identity adopts silently; a heuristic match needs --adopt.
 */
export function ensureSourceLinked(projectDir, s, sourceId, adopt, lines, selected, preview = false) {
  const slot = agentSlot(s, sourceId);
  if (selected && slot.id && (slot.id !== selected.id || slot.transcriptPath && slot.transcriptPath !== selected.transcriptPath)) {
    throw new TurnweaveError("This lane already links a different source session. Use a separate lane to keep both conversations.", {
      code: "TURNWEAVE_SESSION_CONFLICT", nextCommand: "turnweave lane",
    });
  }
  if (selected && slot.id) slot.set({ transcriptPath: selected.transcriptPath });
  if (slot.id) return false;

  const adapter = adapterFor(sourceId);
  const found = selected ?? adapter.discover(projectDir, preview ? { allowServerFallback: false } : undefined);
  if (!found) {
    throw new TurnweaveError(
      `No ${adapter.displayName} session found for this project, and none is linked. ` +
        `Start ${adapter.displayName} in this directory, or hand off from an agent that is linked.`,
      { operation: `link ${adapter.displayName} source session`, path: projectDir, nextCommand: `turnweave ${sourceId}` }
    );
  }
  if (!selected && found.deterministic !== true && !adopt) {
    throw new TurnweaveError(
      `No ${adapter.displayName} session is linked for this project, but an unlinked one working in this directory was found. ` +
        "Confirm with the user that it is the right session, then rerun the same command with --adopt.",
      { exitCode: 2, code: "adopt-confirmation-needed" }
    );
  }
  slot.set({ id: found.id, transcriptPath: found.transcriptPath ?? null, mark: null });
  lines.push(selected
    ? `${OK} Linked the selected ${adapter.displayName} session.`
    : found.deterministic === true
      ? `${OK} Adopted this ${adapter.displayName} session (started outside Turnweave) as the project's linked one.`
      : `${OK} Adopted the most recent ${adapter.displayName} session of this project (user-confirmed).`
  );
  if (!found.transcriptPath && !found.transcriptOnly && !adapter.snapshotSource) {
    // Never silent: without the transcript the delta loses the conversation and
    // carries only git and decision truth.
    lines.push(
      `${WARN} Its transcript file was not found, so the delta will carry git and decision truth only, ` +
        "not the conversation."
    );
  }
  return true; // adopted: the whole session is new to the other side
}
