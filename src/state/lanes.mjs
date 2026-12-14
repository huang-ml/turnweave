import fs from "node:fs";
import path from "node:path";
import { AGENT_IDS } from "../agents/index.mjs";
import { nowIso, processAlive, TurnweaveError } from "../util.mjs";
import { DEFAULT_LANE, STATE_VERSION, assertLaneName, emptyAgent, emptyLane, laneOf } from "./schema.mjs";
import { readableCheckpointsDir } from "./checkpoints.mjs";

/**
 * A lane's last activity: the mtime of its newest checkpoint, or 0 if it has none.
 * `turnweave lane` orders by this, because recency is what "which was I last in"
 * actually asks — a lane made yesterday but worked in an hour ago belongs above one
 * made this morning and abandoned. Read through the containment gate so a symlinked
 * lane directory cannot report an outside file's time as this project's.
 */
export function laneLastActive(projectDir, lane) {
  const dir = readableCheckpointsDir(projectDir, lane);
  if (!dir) return 0;
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  let newest = 0;
  for (const name of names) {
    try {
      newest = Math.max(newest, fs.statSync(path.join(dir, name)).mtimeMs);
    } catch {
      // a file that vanished between readdir and stat is simply not the newest
    }
  }
  return newest;
}

/**
 * Every lane summarised for `turnweave lane`: which agents are linked, which is the
 * active one, and when it was last touched. Newest activity first, ties broken by
 * name so the order is stable between reads.
 */
export function laneSummaries(projectDir, s) {
  return Object.keys(s?.lanes ?? {})
    .map((name) => {
      const lane = s.lanes[name];
      return {
        name,
        title: lane.title ?? null,
        active: name === s.activeLane,
        activeAgent: lane.activeAgent ?? null,
        agents: AGENT_IDS.filter((id) => lane.agents?.[id]?.id),
        lastActive: laneLastActive(projectDir, name),
      };
    })
    .sort((a, b) => b.lastActive - a.lastActive || a.name.localeCompare(b.name));
}

/**
 * Record this launcher process against the lane it is driving, and forget any
 * launcher whose process is gone. State tracks launchers per pid rather than one
 * project-wide, so `lane rm` and `unlink` can tell whether a live session is on the
 * lane they touch instead of refusing whenever any launcher at all is up. Dead pids
 * are pruned here, on every launch, so the map cannot grow without bound.
 */
export function recordLauncher(disk, pid, lane) {
  const launchers = {};
  for (const [key, rec] of Object.entries(disk.launchers ?? {})) {
    const other = Number(key);
    if (other !== pid && processAlive(other)) launchers[key] = rec; // keep other live launchers
  }
  // A pre-per-lane project carries a single legacy `launcher`. If its process is
  // still alive and is not this one, migrate it into the map as an unknown-lane
  // entry so it keeps guarding every lane, and ONLY THEN drop the legacy field.
  // Deleting it unconditionally (as the first version did) made a still-live old
  // launcher vanish the moment the first new launcher started, wrongly opening the
  // guards on its lane. A dead legacy record is simply forgotten.
  const legacy = disk.launcher;
  if (legacy?.pid && legacy.pid !== pid && processAlive(legacy.pid) && !launchers[String(legacy.pid)]) {
    launchers[String(legacy.pid)] = {
      pid: legacy.pid,
      lane: null,
      recordedAt: legacy.recordedAt ?? null,
      stateVersion: legacy.stateVersion ?? null,
    };
  }
  launchers[String(pid)] = { pid, lane, recordedAt: nowIso(), stateVersion: STATE_VERSION };
  disk.launchers = launchers;
  delete disk.launcher; // migrated above if it was live, forgotten if it was dead
  return disk.launchers;
}

/**
 * Every launcher whose process is still alive, as `{pid, lane}`. Reads the per-lane
 * map and folds in the legacy single `launcher` record (lane unknown) so an upgrade
 * in flight is not misread as "no launcher running".
 */
export function liveLaunchers(s) {
  const out = [];
  for (const [key, rec] of Object.entries(s?.launchers ?? {})) {
    const pid = Number(key);
    if (Number.isFinite(pid) && processAlive(pid)) out.push({ pid, lane: rec?.lane ?? null });
  }
  const legacy = s?.launcher?.pid;
  if (legacy && processAlive(legacy) && !out.some((l) => l.pid === legacy)) {
    out.push({ pid: legacy, lane: null }); // pre-per-lane record: its lane is not known
  }
  return out;
}

/**
 * Is a live launcher driving `lane` (other than `excludePid`)? A launcher whose
 * lane is unknown — a legacy record mid-upgrade — counts for every lane, because it
 * cannot be proven to be elsewhere. `lane rm` and `unlink` use this to refuse only
 * when a live session is actually on the lane they touch, and to allow the operation
 * on a lane no launcher holds.
 */
export function laneHasLiveLauncher(s, lane, excludePid = null) {
  return liveLaunchers(s).some((l) => l.pid !== excludePid && (l.lane === lane || l.lane === null));
}

/**
 * Add a new, empty lane to `disk` and return it. Throws on a bad or already-taken
 * name. A new lane starts empty on purpose: a different line of work inherits
 * nothing, which is the whole reason lanes exist (seeding, later, is the one
 * deliberate exception). Call inside `mutateProject` so it is written under the lock.
 */
export function createLane(disk, name) {
  assertLaneName(name);
  if (disk.lanes[name]) throw new Error(`Lane ${JSON.stringify(name)} already exists.`);
  disk.lanes[name] = emptyLane();
  return disk.lanes[name];
}

/**
 * Point `activeLane` at an existing lane. Throws if it does not exist. `activeLane`
 * is only "which lane a bare `turnweave` resumes when no launcher is running"; a
 * running launcher stays pinned to the lane it opened, so this never moves a lane
 * under a live terminal.
 */
export function switchActiveLane(disk, name) {
  if (!laneOf(disk, name)) throw new Error(`No lane named ${JSON.stringify(name)}.`);
  disk.activeLane = name;
  return name;
}

/**
 * Remove a lane from `disk` and return it. Refuses the default lane and the active
 * lane (switch away first), so a project always has a lane and the pointer never
 * dangles. The lane's checkpoint files are deleted by the caller, which owns the
 * filesystem containment checks.
 */
export function removeLaneFromState(disk, name) {
  if (name === DEFAULT_LANE) throw new Error(`The ${DEFAULT_LANE} lane cannot be removed.`);
  if (!laneOf(disk, name)) throw new Error(`No lane named ${JSON.stringify(name)}.`);
  if (name === disk.activeLane) {
    throw new Error(`Lane ${JSON.stringify(name)} is active; switch to another lane before removing it.`);
  }
  const removed = disk.lanes[name];
  delete disk.lanes[name];
  return removed;
}

/** How far SOURCE's stream has been packed for TARGET, or null if never. */
export function knownMark(s, target, source) {
  return s.knownBy?.[target]?.[source] ?? null;
}

/** An unfinished append plan must survive delivery and session changes. */
export function requireClosingComplete(injection) {
  if (injection?.closing) throw new TurnweaveError("Closing evidence is unfinished. Restart turnweave to recover it before delivery or another handoff.", {
    code: "TURNWEAVE_CLOSING_PENDING", nextCommand: "turnweave",
  });
}

/**
 * Commit what a finalised delta contained into the matrix. Called wherever a
 * delta becomes final — after closing words are appended, or when it is
 * consumed — and idempotent, so calling it twice is harmless.
 */
export function commitKnown(s, injection) {
  requireClosingComplete(injection);
  if (!injection?.agent || !injection.sources) return false;
  if (!s.knownBy) s.knownBy = {};
  const target = (s.knownBy[injection.agent] ??= {});
  let changed = false;
  for (const [source, mark] of Object.entries(injection.sources)) {
    if (JSON.stringify(target[source]) === JSON.stringify(mark)) continue;
    target[source] = mark;
    changed = true;
  }
  return changed;
}

/**
 * Unlink one agent from the active lane: forget its session and every watermark
 * that mentions it, in BOTH directions. Clearing the slot alone would leave marks
 * pointing at a session that no longer exists, and the next handoff could then read
 * "nothing new since that mark" and send nothing at all — the silent context loss
 * this project keeps designing out. So the knownBy matrix is cleared for the agent
 * both as a target (how far others were packed for it) and as a source (how far it
 * was packed for others), and any pending marker or active pointer that names it is
 * dropped so nothing dangles. `s` is the active-lane view. Returns true if anything
 * changed, false if the agent was not linked here.
 */
export function unlinkAgent(s, agentId) {
  requireClosingComplete(s.pendingInjection);
  let changed = false;
  const slot = s.agents?.[agentId];
  // Reset on ANY agent-owned metadata, not just id/transcriptPath/mark. A slot also
  // carries fields the adapters stamp lazily and independently of a session link:
  // Codex writes `hookSeen` the moment its hook fires, Claude leaves `pendingId`/
  // `pendingPath` mid-link, and `idle` flips on a stall. A slot holding only one of
  // those still keeps the agent hook-eligible or stale, so unlink must forget it
  // too, and count it as a change. Replacing the whole object with a fresh
  // `emptyAgent()` also drops those extra keys, which a field-by-field clear would
  // leave behind. `rejectedSessions` is the exception: it is the TOMBSTONE SET this
  // unlink leaves, not linked content, so it does not count as something to forget
  // and a re-unlink of an already-forgotten agent stays a no-op.
  const priorId = slot?.id ?? null;
  const priorRejected = Array.isArray(slot?.rejectedSessions) ? [...slot.rejectedSessions] : [];
  // Migrate the older single scalar `unlinked` (shipped briefly, unpublished) into
  // the set so an existing tombstone is not silently dropped on the first re-unlink.
  if (typeof slot?.unlinked === "string" && !priorRejected.includes(slot.unlinked)) priorRejected.push(slot.unlinked);
  const hasLinkContent =
    slot &&
    Object.entries(slot).some(
      ([k, v]) => k !== "rejectedSessions" && k !== "unlinked" && v !== null && v !== false && v !== undefined
    );
  if (hasLinkContent) {
    s.agents[agentId] = emptyAgent();
    // Tombstone the session id just forgotten, ACCUMULATING onto every earlier one, so
    // a stale hook from a directly-run agent cannot re-link ANY session that was
    // unlinked. A single scalar remembered only the last: unlink A, link B, unlink B,
    // and A's tombstone was overwritten so A's delayed hook could relink. A set keeps
    // them all. A deliberate re-link of a specific id retires just that one; the
    // launcher-alive guard covers turnweave-managed sessions, and this covers the rest.
    const rejected = new Set(priorRejected);
    if (priorId) rejected.add(priorId);
    if (rejected.size) s.agents[agentId].rejectedSessions = [...rejected];
    changed = true;
  }
  if (s.knownBy) {
    if (s.knownBy[agentId]) {
      delete s.knownBy[agentId]; // the agent as a target
      changed = true;
    }
    for (const target of Object.keys(s.knownBy)) {
      if (s.knownBy[target] && agentId in s.knownBy[target]) {
        delete s.knownBy[target][agentId]; // the agent as a source
        changed = true;
      }
    }
  }
  if (s.pendingInjection?.agent === agentId) {
    s.pendingInjection = null;
    changed = true;
  }
  if (s.pendingHandoff?.target === agentId) {
    s.pendingHandoff = null;
    changed = true;
  }
  if (s.activeAgent === agentId) {
    s.activeAgent = null;
    changed = true;
  }
  return changed;
}
