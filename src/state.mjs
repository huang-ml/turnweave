// The public state API owns on-disk transactions and composes the state modules.
import fs from "node:fs";
import path from "node:path";
import { createDirDurable, writeJsonAtomic, writeFileExclusive, readOwnedFile, nowIso, fileExists, log, dim, OK, processAlive, TurnweaveError } from "./util.mjs";
import { withKernelLockSync, waitForLock } from "./locking.mjs";
import { ensureProjectStore, ensureRuntimeStore, migrateLegacyStorage, withProjectRuntimeLock } from "./storage.mjs";
import { STATE_VERSION, DEFAULT_LANE, assertLaneName, defaultState, emptyLane, withActiveLaneView, upgradeState } from "./state/schema.mjs";
import { statePath, turnweaveDir, safeCheckpointsDir, logsDir, isInsideDir } from "./state/checkpoints.mjs";
import { removeLaneFromState, laneHasLiveLauncher } from "./state/lanes.mjs";

export { CHECKPOINT_KINDS, CONSUMED_SUFFIX } from "./checkpoint-kinds.mjs";
export {
  STATE_VERSION, DEFAULT_LANE, isValidLaneName, emptyAgent,
  emptyLane, defaultState, agentSlot, laneOf, lanes, sessionWasUnlinked,
} from "./state/schema.mjs";
export {
  laneDirsOnDisk, isInsideDir, turnweaveDir, isLexicallyInside,
  safeCheckpointPath, statePath, checkpointReference, checkpointsDir,
  checkpointRel, logsDir, safeCheckpointsDir, readableCheckpointsDir,
  latestCheckpoint, writeCheckpoint,
} from "./state/checkpoints.mjs";
export {
  laneLastActive, laneSummaries, recordLauncher, liveLaunchers,
  laneHasLiveLauncher, createLane, switchActiveLane, removeLaneFromState,
  knownMark, requireClosingComplete, commitKnown, unlinkAgent,
} from "./state/lanes.mjs";

/**
 * Read and parse `state.json`: null when it does not exist, throw when it exists
 * but will not parse.
 *
 * Only ENOENT means a fresh project. Read failures and malformed content must
 * not be treated alike with absence. A missing file is safe to create; a present-but
 * unparseable one is state that recreating would erase. Writes are atomic (temp +
 * rename), so a reader never catches a half-written file, which means an
 * unparseable one is real corruption. Both the load path and every lane-scoped
 * write go through here, so a bad byte is refused rather than quietly taking every
 * lane with it — the read that returned it, and the splice that would overwrite it.
 */
function readStateFile(projectDir) {
  const p = statePath(projectDir);
  let text;
  try { text = readOwnedFile(p, { encoding: "utf8", missing: true }); } catch (error) {
    throw new TurnweaveError("Turnweave state could not be read. Refusing to overwrite existing state.", {
      cause: error, code: "TURNWEAVE_STATE_UNREADABLE", operation: "read state",
    });
  }
  if (text === null) return null;
  let s;
  try { s = JSON.parse(text); } catch {
    throw new Error("Turnweave state exists but could not be parsed. Refusing to overwrite it so no lane is lost; repair or remove it.");
  }
  if (s) {
    // Parseable is not the same as valid. `{}` is legal JSON with no version, and
    // treating it as state would skip migration (undefined < 5 is false) and write
    // an empty object back, taking every lane with it. A file present but without a
    // numeric version is refused for the same reason a corrupt one is.
    if (typeof s.version !== "number") {
      throw new Error(
        "Turnweave state is present but has no version and is not valid turnweave state. Refusing to overwrite it so no lane is lost; repair or remove it."
      );
    }
    return s;
  }
  throw new Error(
    "Turnweave state exists but could not be parsed. Refusing to overwrite it so no lane is lost; repair or remove it."
  );
}

function preserveSchemaBackup(projectDir, version) {
  if (version > STATE_VERSION) throw new Error(`Turnweave state is version ${version}, newer than this turnweave understands (${STATE_VERSION}). Update turnweave.`);
  if (version === STATE_VERSION) return null;
  const file = statePath(projectDir);
  const backup = `${file}.v${version}.backup`;
  const original = readOwnedFile(file);
  if (JSON.parse(original).version !== version) {
    throw new Error("Turnweave state changed before schema backup; retry the operation.");
  }
  try {
    writeFileExclusive(backup, original);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    let existing;
    try { existing = readOwnedFile(backup); }
    catch (cause) {
      throw new TurnweaveError("Existing schema backup does not match a safe source copy. Refusing to overwrite either file.", { cause });
    }
    if (!existing.equals(original)) throw new Error("Existing schema backup does not match the source state. Refusing to overwrite either file.");
  }
  return backup;
}

export function loadState(projectDir, options = {}) {
  if (options.readOnly) return readAndUpgradeState(projectDir, options);
  let current;
  try { current = readStateFile(projectDir); }
  catch (error) {
    if (error.code !== "TURNWEAVE_STATE_UNREADABLE" || error.cause?.replaced !== true) throw error;
    // An atomic writer can unlink our open snapshot. Discard it and retry once
    // under ownership; disappearance must not become permission to initialize.
    return withStateLock(projectDir, () => {
      const state = readAndUpgradeState(projectDir, options);
      if (!state) throw error;
      return state;
    });
  }
  if (!current) return null;
  if (current.version === STATE_VERSION) return withActiveLaneView(current);
  if (current.version > STATE_VERSION) return readAndUpgradeState(projectDir, options);
  // Migration is a write: re-read under the same lock as lane/project writers.
  return withStateLock(projectDir, () => readAndUpgradeState(projectDir, options));
}

function readAndUpgradeState(projectDir, { write = writeJsonAtomic, readOnly = false } = {}) {
  const p = statePath(projectDir);
  let s = readStateFile(projectDir);
  if (!s) return null;
  if (s.version === STATE_VERSION) return withActiveLaneView(s);
  const from = s.version;
  s = upgradeState(s);
  if (readOnly) return withActiveLaneView(s);
  const backup = preserveSchemaBackup(projectDir, from);
  write(p, s);
  if (backup) {
    log(
      `${OK} Upgraded ${p} from v${from} to v${STATE_VERSION}. ` +
        `The original is kept at ${backup}.`
    );
    log(dim("  Older versions of turnweave cannot read the new file; restore that copy to go back."));
  }
  return withActiveLaneView(s);
}

/** Load or create state (creates the machine-local runtime layout on first use). */
export function ensureState(projectDir) {
  return withProjectRuntimeLock(projectDir, () => ensureStateOwned(projectDir));
}

function ensureStateOwned(projectDir) {
  if (process.env.TURNWEAVE_STORAGE !== "project") migrateLegacyStorage(projectDir);
  let s = loadState(projectDir);
  if (!s) {
    // Refuse to initialise a project through a symlinked `.turnweave`. Everything
    // below (the state file, the checkpoints and logs directories) is created
    // under `.turnweave`, so if the root is a symlink pointing away, the very first
    // `turnweave` run would write this project's state and checkpoints outside it.
    // lstat, not exists, so a symlink to a not-yet-existing target is caught too.
    if (process.env.TURNWEAVE_STORAGE !== "project") ensureProjectStore(projectDir);
    const turnweave = turnweaveDir(projectDir);
    let linkStat = null;
    try {
      linkStat = fs.lstatSync(turnweave);
    } catch {
      // no .turnweave yet: a normal fresh project
    }
    if (linkStat?.isSymbolicLink()) {
      throw new Error(`.turnweave is a symlink; refusing to initialise a project through it: ${turnweave}`);
    }
    s = defaultState(projectDir);
    saveState(projectDir, s);
    createDirDurable(safeCheckpointsDir(projectDir, DEFAULT_LANE));
    createDirDurable(logsDir(projectDir));
    // Global runtime storage has no project-tree footprint, so it must not
    // modify the user's Git configuration as a side effect of first use.
    if (process.env.TURNWEAVE_STORAGE === "project") ensureGitignore(projectDir);
  }
  return s;
}

export function saveState(projectDir, s) {
  return withStateLock(projectDir, () => {
    const existing = readStateFile(projectDir);
    if (existing) preserveSchemaBackup(projectDir, existing.version);
    s.updatedAt = nowIso();
    writeJsonAtomic(statePath(projectDir), s);
    return s;
  });
}

/**
 * Serialise the read-modify-write of `state.json` across processes.
 *
 * Two launchers in two terminals, each driving a different lane, both rewrite the
 * whole file; without this the second write is computed from a copy taken before
 * the first and silently drops the first lane's change. An exclusive lock file
 * (`O_EXCL`, so creating it is the acquire) turns the read-modify-write into a
 * critical section.
 *
 * The wait never gives up and writes unsynchronised, because that is the exact
 * race the lock exists to prevent. It only proceeds by acquiring, which means a
 * lock has to be steal-safe from a crashed holder: the writer records its pid, and
 * a lock is stolen ONLY when its owner is provably gone — a dead pid, or a file
 * with no readable pid that is older than `staleMs`. A living owner is never
 * stolen, at any age: a review found that stealing a slow-but-live holder let its
 * own `finally` delete the new owner's fresh lock, so a stuck live process is
 * waited on until the retry budget expires rather than raced. The stable kernel guard serializes the entire
 * PID-lock acquire/recovery/callback/release sequence among updated writers.
 * Old binaries do not take that guard: stop them before upgrading. The PID
 * marker remains for compatibility, not as a standalone race-safe protocol.
 */
function withStateLock(projectDir, fn, { staleMs = 15000 } = {}) {
  // Resolve/migrate before choosing the lock path. Otherwise a direct hook or
  // project mutation can lock the legacy store and then write a different one.
  return withProjectRuntimeLock(projectDir, () => {
    ensureRuntimeStore(projectDir);
    const lock = statePath(projectDir) + ".lock";
    return withKernelLockSync(lock + ".guard", () => withStatePidLock(lock, fn, staleMs));
  });
}

function withStatePidLock(lock, fn, staleMs) {
  createDirDurable(path.dirname(lock));
  let held = false;
  for (;;) {
    let fd;
    try {
      fd = fs.openSync(lock, "wx"); // creating it exclusively IS the acquire
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      if (stealableLock(lock, staleMs)) stealLock(lock);
      waitForLock(lock);
      continue;
    }
    // We own the lock the instant the create succeeds. Set `held` before writing
    // the pid, so a failure stamping metadata cannot leave the file orphaned: the
    // finally still removes it, and until then others fall back to mtime staleness.
    held = true;
    try {
      fs.writeFileSync(fd, Buffer.from(`${process.pid} ${nowIso()}`));
    } catch {
      // couldn't stamp the pid; we still hold the lock
    } finally {
      try {
        fs.closeSync(fd);
      } catch {}
    }
    break;
  }
  try {
    return fn();
  } finally {
    if (held) {
      try {
        fs.rmSync(lock, { force: true });
      } catch {}
    }
  }
}

/** Does the lock's owner look gone: a dead pid, or a file too old or unreadable to trust? */
function stealableLock(lock, staleMs) {
  let raw, mtimeMs;
  try {
    raw = fs.readFileSync(lock, "utf8");
    mtimeMs = fs.statSync(lock).mtimeMs;
  } catch {
    return false; // vanished under us: the acquire retry will just take it
  }
  const pid = Number(String(raw).trim().split(/\s+/)[0]);
  if (pid) return !processAlive(pid); // a living owner is never stolen; a dead one always is
  return Date.now() - mtimeMs > staleMs; // no readable pid: fall back to age
}

/** Rename the observed stale path; this does not protect against replacement races. */
function stealLock(lock) {
  const mine = `${lock}.steal.${process.pid}.${Date.now()}`;
  try {
    fs.renameSync(lock, mine);
  } catch {
    return; // another stealer moved it first; the acquire retry will sort it out
  }
  fs.rmSync(mine, { force: true });
}

// A conditional writer can decline a stale update after inspecting locked state.
// Return this before making changes so updatedAt and the file remain untouched.
export const SKIP_STATE_WRITE = Symbol("skip state write");

/**
 * Read-modify-write one lane under the lock. The write primitive everything goes
 * through.
 *
 * The earlier "load a copy, mutate it, write it back" lost updates whenever two
 * writers touched the same lane, which is the common case, not a corner: a
 * launcher and its agent's hooks both write the active lane, and the second
 * wholesale write erased the first. Here the read AND the mutation both happen
 * inside the lock, against the file as it is at that instant, so nothing computed
 * from a stale snapshot can overwrite a neighbour's field. The mutator is handed
 * the state through the usual active-lane view (`s.agents`, `s.pendingInjection`,
 * `agentSlot(s, …)`) pinned to `laneName`, so call sites keep the shape they had.
 *
 * `activeLane` on disk is restored after the mutation: which lane is the project
 * default is `lane switch`'s decision, never a side effect of one writer saving.
 * A file that is present but corrupt or versionless aborts the write (readStateFile
 * throws) rather than being flattened to a skeleton that drops every lane.
 */
export function mutateState(projectDir, laneName, fn) {
  return withStateLock(projectDir, () => {
    const existing = readStateFile(projectDir);
    if (existing) preserveSchemaBackup(projectDir, existing.version);
    let disk = existing ?? {
      version: STATE_VERSION,
      project: projectDir,
      activeLane: laneName ?? DEFAULT_LANE,
      lanes: {},
      launcher: null,
      updatedAt: null,
    };
    disk = upgradeState(disk);
    if (!disk.lanes) disk.lanes = {};
    const key = laneName ?? disk.activeLane ?? DEFAULT_LANE;
    assertLaneName(key);
    if (!Object.hasOwn(disk.lanes, key)) {
      // A lane absent from an EXISTING project was removed by `lane rm`. Do not
      // recreate it. A launcher still pinned to it, or a hook that fires after the
      // removal, would otherwise write the deleted lane back empty on its next
      // mutate and silently undo the removal — the resurrection a review found. The
      // write is dropped, because its lane is gone and there is nowhere it belongs.
      // Auto-create is only for the one legitimate case: bootstrapping the very
      // first lane of a brand-new project, which has no state file at all yet.
      if (existing) return disk;
      disk.lanes[key] = emptyLane();
    }
    const originalActive = disk.activeLane ?? key;
    disk.activeLane = key; // point the view at the lane being mutated
    withActiveLaneView(disk);
    const result = fn(disk);
    disk.activeLane = originalActive; // a mutate never moves the project default
    if (result === SKIP_STATE_WRITE) return disk;
    disk.updatedAt = nowIso();
    writeJsonAtomic(statePath(projectDir), disk);
    return disk;
  });
}

/** Inspect current state under the writer lock without replacing it. */
export function withProjectStateReadLock(projectDir, fn) {
  return withStateLock(projectDir, () => fn(readStateFile(projectDir)));
}

/** Read-modify-write the active lane, under the lock. A thin alias for
 * `mutateState` on the active lane, kept for callers that read as "update". */
export function updateState(projectDir, fn) {
  ensureState(projectDir); // create the .turnweave/ layout on first use
  return mutateState(projectDir, null, fn);
}

/**
 * Read-modify-write the WHOLE state under the lock, for project-level changes that
 * are not scoped to one lane: creating, switching or removing a lane. Unlike
 * `mutateState` it neither pins a lane view nor restores `activeLane` afterwards,
 * because moving the active lane IS the point here, and it never auto-creates the
 * lane it is handed. The same exclusive lock makes it safe against a launcher's
 * concurrent per-lane writes.
 */
export function mutateProject(projectDir, fn) {
  return withStateLock(projectDir, () => mutateProjectLocked(projectDir, fn));
}

function mutateProjectLocked(projectDir, fn) {
  let disk = readStateFile(projectDir);
  if (!disk) throw new Error("No turnweave state in this project yet. Run 'turnweave' first.");
  preserveSchemaBackup(projectDir, disk.version);
  disk = upgradeState(disk);
  if (!disk.lanes) disk.lanes = {};
  fn(disk);
  disk.updatedAt = nowIso();
  writeJsonAtomic(statePath(projectDir), disk);
  return disk;
}

/** Keep lane recreation excluded until the removed lane's files are gone. */
export function removeLane(projectDir, name) {
  assertLaneName(name);
  return withStateLock(projectDir, () => {
    const root = turnweaveDir(projectDir);
    const dir = path.join(root, "lanes", name);
    if (!isInsideDir(dir, root)) throw new TurnweaveError("Unsafe lane directory; lane and files were not removed.");
    for (const entry of [path.join(root, "lanes"), dir]) {
      let stat;
      try { stat = fs.lstatSync(entry); }
      catch (cause) {
        if (cause.code === "ENOENT") break;
        throw new TurnweaveError("Lane directory could not be inspected; lane and files were not removed.", { cause });
      }
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw new TurnweaveError("Unsafe lane directory; lane and files were not removed.");
      }
    }
    mutateProjectLocked(projectDir, (disk) => {
      if (laneHasLiveLauncher(disk, name)) throw new Error(`A Turnweave launcher is running on lane '${name}'.`);
      removeLaneFromState(disk, name);
    });
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return { filesRemoved: true };
    } catch (error) {
      return { filesRemoved: false, reason: error.code ?? "directory removal failed" };
    }
  });
}

/** Make sure .turnweave/ is git-ignored; append if repo exists and entry missing. */
export function ensureGitignore(projectDir) {
  if (!fileExists(path.join(projectDir, ".git"))) return { action: "no-git" };
  const gi = path.join(projectDir, ".gitignore");
  let content = "";
  try {
    content = fs.readFileSync(gi, "utf8");
  } catch {}
  const lines = content.split("\n").map((l) => l.trim());
  if (lines.includes(".turnweave/") || lines.includes(".turnweave")) return { action: "already" };
  const next = content.length && !content.endsWith("\n") ? content + "\n.turnweave/\n" : content + ".turnweave/\n";
  fs.writeFileSync(gi, next);
  return { action: "added" };
}
