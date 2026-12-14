import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readOwnedFile, processAlive as processIsAlive, TurnweaveError } from "../util.mjs";
import { CHECKPOINT_KINDS, CONSUMED_SUFFIX } from "../checkpoint-kinds.mjs";
import { storageHome } from "./paths.mjs";

export function copyTree(source, destination) {
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink()) throw new Error(`Refusing to migrate a symlinked turnweave path: ${source}`);
  if (stat.isDirectory()) {
    fs.mkdirSync(destination, { recursive: true });
    for (const name of fs.readdirSync(source)) copyTree(path.join(source, name), path.join(destination, name));
    return;
  }
  if (!stat.isFile()) throw new Error(`Refusing to migrate an unsupported turnweave entry: ${source}`);
  fs.copyFileSync(source, destination);
}

export function syncMigrationPath(file) {
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) {
    throw new TurnweaveError("Unsafe migration evidence during durability check.", { nextCommand: "turnweave storage plan" });
  }
  // Node cannot portably flush Windows directories; do not claim that guarantee.
  if (stat.isDirectory() && process.platform === "win32") return;
  let fd;
  try {
    // Windows FlushFileBuffers requires write access, even when only flushing
    // bytes already copied. r+ preserves the existing file without truncation.
    fd = fs.openSync(file, process.platform === "win32" ? "r+" : "r");
    fs.fsyncSync(fd);
  } catch (cause) {
    const error = new TurnweaveError("Migration evidence could not be flushed to storage. Copies and any retired originals are preserved; inspect the migration before retrying.", {
      code: "TURNWEAVE_MIGRATION_SYNC_FAILED", operation: "flush migration evidence", nextCommand: "turnweave storage plan",
    });
    error.cause = cause;
    throw error;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function syncMigrationTree(root) {
  if (fs.lstatSync(root).isDirectory()) {
    for (const entry of fs.readdirSync(root)) syncMigrationTree(path.join(root, entry));
  }
  syncMigrationPath(root);
}

export function syncMigrationAncestors(directory) {
  // Include newly created parents, not only the directory containing the file.
  for (let dir = fs.realpathSync(directory);; dir = path.dirname(dir)) {
    syncMigrationPath(dir);
    if (dir === path.dirname(dir)) break;
  }
}

export function syncMigrationCopies(target, backup) {
  syncMigrationTree(target);
  syncMigrationTree(backup);
  syncMigrationAncestors(path.dirname(target));
  syncMigrationAncestors(path.dirname(backup));
}

export function treeEntries(root, prefix = "") {
  const result = [];
  for (const name of fs.readdirSync(root)) {
    const rel = path.join(prefix, name);
    const full = path.join(root, name);
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) throw new Error(`Refusing to inspect a symlinked turnweave path: ${full}`);
    if (stat.isDirectory()) result.push(...treeEntries(full, rel));
    else if (stat.isFile()) {
      const bytes = readOwnedFile(full);
      const digest = crypto.createHash("sha256").update(bytes).digest("hex");
      result.push([rel, bytes.length, digest]);
    }
    else throw new Error(`Refusing to inspect an unsupported turnweave entry: ${full}`);
  }
  return result.sort((a, b) => a[0].localeCompare(b[0]));
}

export function ownedLegacyFile(name) {
  if (["state.json", "state.json.lock", "config.json"].includes(name) || /^state\.json\.v\d+\.backup$/.test(name)) return true;
  const parts = name.split(path.sep);
  const checkpoint = parts.length === 2 && parts[0] === "checkpoints" ||
    parts.length === 4 && parts[0] === "lanes" && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(parts[1]) && parts[2] === "checkpoints";
  if (!checkpoint) return false;
  let filename = parts.at(-1);
  if (filename.endsWith(CONSUMED_SUFFIX)) filename = filename.slice(0, -CONSUMED_SUFFIX.length);
  return Object.values(CHECKPOINT_KINDS).some((suffix) => filename.endsWith(suffix) &&
    /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-z]+-to-[a-z]+$/.test(filename.slice(0, -suffix.length)));
}

export function removeEmptyLegacyDirs(root, relative = "") {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory() && /^(?:checkpoints|logs|lanes|lanes\/[A-Za-z0-9][A-Za-z0-9._-]*(?:\/checkpoints)?)$/.test(child)) {
      removeEmptyLegacyDirs(path.join(root, entry.name), child);
    }
  }
  if (fs.readdirSync(root).length === 0) fs.rmdirSync(root);
}

export function hasLegacyRuntime(legacy) {
  let stat;
  try { stat = fs.lstatSync(legacy); } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`Refusing to migrate a non-directory or symlinked turnweave path: ${legacy}`);
  }
  return treeEntries(legacy).some(([name]) => ownedLegacyFile(name));
}

export function assertLegacyInactive(legacy) {
  const lock = path.join(legacy, "state.json.lock");
  const lockText = readOwnedFile(lock, { encoding: "utf8", missing: true });
  if (lockText !== null) {
    const pid = Number(lockText.trim().split(/\s+/)[0]);
    if (!Number.isInteger(pid) || pid <= 0 || processIsAlive(pid)) {
      throw new Error("Legacy turnweave state is locked by a live or unknown writer. Stop the writer before migrating storage.");
    }
  }
  const stateFile = path.join(legacy, "state.json");
  let state;
  try {
    const text = readOwnedFile(stateFile, { encoding: "utf8", missing: true });
    if (text === null) return;
    state = JSON.parse(text);
    // Unknown ownership is not evidence that an old writer has stopped.
    if (!state || typeof state !== "object" || Array.isArray(state)) throw new Error("Invalid legacy state.");
    if (state.launchers != null) {
      if (typeof state.launchers !== "object" || Array.isArray(state.launchers)) throw new Error("Invalid launcher map.");
      for (const [key, record] of Object.entries(state.launchers)) {
        const pid = Number(key);
        if (!Number.isSafeInteger(pid) || pid <= 0 || String(pid) !== key ||
            !record || typeof record !== "object" || Array.isArray(record) ||
            (record.pid !== undefined && record.pid !== pid)) throw new Error("Invalid launcher owner.");
      }
    }
    if (state.launcher != null && (typeof state.launcher !== "object" || Array.isArray(state.launcher) ||
        !Number.isSafeInteger(state.launcher.pid) || state.launcher.pid <= 0)) throw new Error("Invalid legacy launcher owner.");
  } catch (cause) {
    throw new TurnweaveError("Cannot verify legacy launcher state; repair or restore its evidence before migration.", {
      code: "TURNWEAVE_LEGACY_STATE_UNREADABLE", cause, nextCommand: "turnweave storage plan",
    });
  }
  const pids = [...Object.keys(state?.launchers ?? {}).map(Number), Number(state?.launcher?.pid)];
  if (pids.some(processIsAlive)) {
    throw new Error("Legacy turnweave has a running launcher. Stop it before migrating storage, then restart it with the updated turnweave.");
  }
}

export function inspectMigrationStaging(id, target, entries) {
  const result = { removable: [], retained: [] };
  const expected = new Map(entries.map(([name, size, hash]) => [name, `${size}:${hash}`]));
  const locations = [
    [path.dirname(target), new RegExp(`^${id}\\.migrating-(\\d+)-\\d+$`)],
    [path.join(storageHome(), "migrations"), new RegExp(`^${id}-\\d+\\.migrating-(\\d+)$`)],
  ];
  for (const [directory, pattern] of locations) {
    if (!fs.existsSync(directory)) continue;
    for (const name of fs.readdirSync(directory)) {
      const match = name.match(pattern);
      if (!match) continue;
      const candidate = path.join(directory, name);
      try {
        if (processIsAlive(Number(match[1]))) throw new Error("owner process is still alive");
        const stat = fs.lstatSync(candidate);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("not a regular staging directory");
        const staged = treeEntries(candidate);
        if (staged.some(([file, size, hash]) => expected.get(file) !== `${size}:${hash}`)) {
          throw new Error("contents are not verified duplicates");
        }
        result.removable.push(candidate);
      } catch (error) {
        result.retained.push({ path: candidate, reason: error.message });
      }
    }
  }
  return result;
}

export function cleanupMigrationStaging(id, target, backup) {
  const result = inspectMigrationStaging(id, target, treeEntries(backup));
  const removed = [];
  for (const candidate of result.removable) {
    try {
      fs.rmSync(candidate, { recursive: true });
      removed.push(candidate);
    } catch (error) { result.retained.push({ path: candidate, reason: error.message }); }
  }
  return { removed, retained: result.retained };
}