import fs from "node:fs";
import path from "node:path";
import { createDirDurable, writeFileExclusive, readOwnedFile, TurnweaveError } from "../util.mjs";
import { ensureRuntimeStore, runtimeStorageBase, runtimeStoreDir, withProjectRuntimeLock } from "../storage.mjs";
import { CHECKPOINT_KINDS, assertCheckpointName } from "../checkpoint-kinds.mjs";
import { DEFAULT_LANE, assertLaneName, isValidLaneName } from "./schema.mjs";

/** Lane directories present on disk under `.turnweave/lanes/`, whatever state says.
 *
 * Symlinks are not followed. A `lanes` root that is itself a symlink is refused
 * outright, and each entry is taken only when it is a real directory (`isDirectory`
 * on a `Dirent` is false for a symlink, so a lane entry pointing elsewhere is
 * skipped). Retention deletes what this returns, so a symlink here would let a
 * `clean --all` reach outside the project — a review reached exactly that.
 */
export function laneDirsOnDisk(projectDir, { onUnavailable = () => {} } = {}) {
  const lanesRoot = path.join(turnweaveDir(projectDir), "lanes");
  try {
    if (fs.lstatSync(lanesRoot).isSymbolicLink()) { onUnavailable("unsafe-lanes-root"); return []; }
    return fs
      .readdirSync(lanesRoot, { withFileTypes: true })
      .filter((d) => {
        if (d.isSymbolicLink() && isValidLaneName(d.name)) onUnavailable("unsafe-lane", d.name);
        return d.isDirectory() && isValidLaneName(d.name);
      })
      .map((d) => d.name);
  } catch (error) {
    if (error.code !== "ENOENT") onUnavailable("unreadable-lanes-root");
    return [];
  }
}

/**
 * Is `child` really inside `parent`, following every symlink first? Retention uses
 * it to refuse to delete through a checkpoints directory that resolves outside the
 * project's own `.turnweave`, whatever the path looks like before resolution.
 */
export function isInsideDir(child, parent) {
  let c, p;
  try {
    c = fs.realpathSync(child);
  } catch (error) {
    return error.code === "ENOENT"; // absent is not the same as unresolvable
  }
  try {
    p = fs.realpathSync(parent);
  } catch {
    return false;
  }
  return c === p || c.startsWith(p + path.sep);
}

export function turnweaveDir(projectDir) {
  return runtimeStoreDir(projectDir);
}

/**
 * Is `child` inside `parent` by path arithmetic alone, ignoring symlinks and
 * whether either exists? Used on read/rename/delete boundaries, where a `..` that
 * escapes must be refused even when its target is not present — realpath resolves a
 * missing path to nothing and would wave it through.
 */
export function isLexicallyInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Resolve a state-derived checkpoint path (a `pendingInjection.deltaFile`, or a
 * full-context path derived from one) to an absolute path, or null if it does not
 * safely belong to this project's own checkpoint storage.
 *
 * State can be corrupt or hostile, and its `deltaFile` is joined onto the project
 * and then read, renamed to `.consumed`, appended to, or deleted. Every one of
 * those is a trust boundary, and they were each guarding it differently (or not at
 * all): a `..` or a symlinked directory component could read or mutate a file
 * outside `.turnweave`. This is the one gate they all pass through now, so the answer
 * to "can a bad deltaFile escape" is "does the caller use this", asked once.
 *
 * Four checks, because each catches what the others miss:
 *   - lexical containment refuses a `..` that climbs out, target present or not;
 *   - the parent directory must be a `checkpoints/` directory, so a contained but
 *     wrong path (`.turnweave/state.json`) cannot be read or renamed;
 *   - realpath containment of `.turnweave` itself refuses a symlinked root;
 *   - realpath containment of the file's directory refuses a symlinked directory
 *     component that points outside. (A symlinked leaf file is left to the caller:
 *     unlink and rename act on the link, not its target; readers must separately
 *     reject linked leaf files before reading.)
 */
export function safeCheckpointPath(projectDir, rel) {
  if (typeof rel !== "string" || rel === "") return null;
  const turnweave = turnweaveDir(projectDir);
  const virtualRoot = path.resolve(projectDir, ".turnweave");
  const supplied = path.resolve(projectDir, rel);
  if (!isLexicallyInside(supplied, virtualRoot)) return null;
  const abs = path.resolve(turnweave, path.relative(virtualRoot, supplied));
  if (
    path.basename(path.dirname(abs)) !== "checkpoints" ||
    !isInsideDir(turnweave, runtimeStorageBase(projectDir)) ||
    !isInsideDir(path.dirname(abs), turnweave)
  ) {
    return null;
  }
  return abs;
}

export function statePath(projectDir) {
  return path.join(turnweaveDir(projectDir), "state.json");
}

/** A directly readable reference for text delivered to agents or people. */
export function checkpointReference(projectDir, rel) {
  const absolute = safeCheckpointPath(projectDir, rel);
  if (!absolute) throw new Error("Cannot reference a checkpoint outside this project's storage.");
  return absolute === path.resolve(projectDir, rel) ? rel : absolute;
}

/**
 * A lane's checkpoints live under it, so deleting a lane removes a directory and
 * `clean`, `inspect` and `status` look in the one lane they are about.
 *
 * `main` is the exception, on purpose. Its checkpoints stay in the flat
 * `.turnweave/checkpoints/` they have always used, and are never moved. A checkpoint
 * path is not only stored in state, it is written into the delta's own text and
 * the audit manifest ("Full context checkpoint: .turnweave/checkpoints/…"), and a
 * human and `turnweave inspect` both read those; moving the files would leave every
 * one of those references pointing at nothing. Not moving them keeps them true. A
 * three-agent review agreed this asymmetry is the safe choice over a migration
 * that would have to rewrite embedded paths transactionally. New lanes have no
 * such history, so they start clean under `.turnweave/lanes/<lane>/checkpoints/`.
 */
export function checkpointsDir(projectDir, lane = DEFAULT_LANE) {
  if (lane === DEFAULT_LANE) return path.join(turnweaveDir(projectDir), "checkpoints");
  assertLaneName(lane); // a name reaching the filesystem must not climb out of it
  return path.join(turnweaveDir(projectDir), "lanes", lane, "checkpoints");
}

/** A checkpoint's path relative to the project, for storing in state and text. */
export function checkpointRel(projectDir, lane, name) {
  return path.join(".turnweave", path.relative(turnweaveDir(projectDir), path.join(checkpointsDir(projectDir, lane), name)));
}

export function logsDir(projectDir) {
  return path.join(turnweaveDir(projectDir), "logs");
}

/**
 * Assert a lane's checkpoints directory can be written to without escaping the
 * project, and return its absolute path. `safeCheckpointPath` is the read/rename/
 * delete gate for an existing delta; this is its symmetric twin for CREATING
 * checkpoint files. A symlinked lane directory (or a symlinked `.turnweave`) would
 * otherwise let writeCheckpoint / writeManifest create files outside the project —
 * reproduced in review with a `lanes/<lane>/checkpoints` symlink. Every existing
 * path component from `.turnweave` down must be a real directory; a missing one is
 * fine, since mkdir creates it as a real directory inside `.turnweave`.
 */
export function safeCheckpointsDir(projectDir, lane) {
  const turnweave = turnweaveDir(projectDir);
  if (!isInsideDir(turnweave, runtimeStorageBase(projectDir))) {
    throw new Error("turnweave storage does not resolve inside its runtime root; refusing to write checkpoints.");
  }
  const dir = checkpointsDir(projectDir, lane); // also validates the lane name
  let cur = turnweave;
  for (const seg of path.relative(turnweave, dir).split(path.sep)) {
    cur = path.join(cur, seg);
    let st;
    try {
      st = fs.lstatSync(cur);
    } catch (cause) {
      if (cause.code === "ENOENT") break; // mkdir may create absent components
      throw new TurnweaveError("Checkpoint directory could not be inspected safely; no evidence was written.", {
        code: "TURNWEAVE_CHECKPOINT_DIRECTORY_UNREADABLE", cause,
      });
    }
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing to write through a symlinked path component: ${path.relative(projectDir, cur)}`);
    }
    if (!st.isDirectory()) throw new TurnweaveError("Checkpoint path contains a non-directory component; no evidence was written.", {
      code: "TURNWEAVE_CHECKPOINT_DIRECTORY_UNREADABLE",
    });
  }
  return dir;
}

/**
 * A lane's checkpoints directory, but only if it can be READ without escaping the
 * runtime storage root — null otherwise. The read counterpart to
 * `safeCheckpointsDir` (which is for writes and throws): `status` and `inspect` list
 * this directory, and a symlinked lane checkpoints dir would let them enumerate or
 * read files outside this project's own store. Returns null rather than throwing,
 * because a read for display must degrade quietly, not crash.
 */
export function readableCheckpointsDir(projectDir, lane) {
  const turnweave = turnweaveDir(projectDir);
  const dir = checkpointsDir(projectDir, lane);
  if (!isInsideDir(turnweave, runtimeStorageBase(projectDir)) || !isInsideDir(dir, turnweave)) return null;
  return dir;
}

/** Missing history is normal; unsafe or unreadable history is not empty. */
export function latestCheckpoint(projectDir, lane = DEFAULT_LANE, kind = "fullContext") {
  const suffix = CHECKPOINT_KINDS[kind];
  if (!suffix) throw new Error("Unknown checkpoint kind.");
  const fail = (cause) => new TurnweaveError("The latest checkpoint could not be read safely. Check stored evidence before retrying; no older checkpoint was substituted.", {
    code: "TURNWEAVE_CHECKPOINT_UNREADABLE", operation: "read latest checkpoint",
    cause,
  });
  const dir = readableCheckpointsDir(projectDir, lane);
  if (!dir) throw fail();
  let names;
  try { names = fs.readdirSync(dir).filter(name => name.endsWith(suffix)).sort(); }
  catch (error) { if (error.code === "ENOENT") return null; throw fail(error); }
  if (!names.length) return null;
  const name = names.at(-1);
  const rel = checkpointRel(projectDir, lane, name);
  const file = safeCheckpointPath(projectDir, rel);
  if (!file) throw fail();
  try {
    const text = readOwnedFile(file, { encoding: "utf8" });
    return { rel, text };
  } catch (error) {
    if (error.code === "TURNWEAVE_CHECKPOINT_UNREADABLE") throw error;
    throw fail(error);
  }
}

/** Create a checkpoint without replacing evidence; returns its logical path. */
export function writeCheckpoint(projectDir, lane, name, content) {
  assertCheckpointName(name);
  return withProjectRuntimeLock(projectDir, () => {
    if (process.env.TURNWEAVE_STORAGE !== "project") ensureRuntimeStore(projectDir);
    const dir = safeCheckpointsDir(projectDir, lane);
    createDirDurable(dir);
    const file = path.join(dir, name);
    writeFileExclusive(file, content);
    return checkpointRel(projectDir, lane, name);
  });
}
