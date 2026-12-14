import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createDirDurable, TurnweaveError } from "./util.mjs";
import { withKernelLockSync } from "./locking.mjs";
import { directoryIdentity as fileIdentity, isVerifiedDirectoryIdentity } from "./directory-identity.mjs";
import { storageHome, legacyTurnweaveDir, PROJECT_UUID } from "./storage/paths.mjs";
import { withRegistryLock } from "./storage/locks.mjs";
import { projectStoreDir, requireFileIdentity, readRegistry, writeRegistry } from "./storage/registry.mjs";
import { projectOperations, withProjectRuntimeLock } from "./storage/operations.mjs";
import { hasLegacyRuntime } from "./storage/legacy-files.mjs";
import { migrateLegacyStorage } from "./storage/migration.mjs";

// Public storage API. Select the correct project store before accessing state.
export { storageHome, legacyTurnweaveDir } from "./storage/paths.mjs";
export {
  PROJECT_ID_KEY, gitRoot, gitProjectId, gitMetadata, pathLocator, projectIdentity, projectStoreDir,
  registeredProjects, withProjectRegistration, wasAdoptedProjectRoot, runtimePath,
} from "./storage/registry.mjs";
export {
  projectOperations, recoverProjectOperations, withProjectOperation, withProjectRuntimeLock,
} from "./storage/operations.mjs";
export { planLegacyMigration, migrateLegacyStorage, inspectMigrationReceipts } from "./storage/migration.mjs";

/** Explicitly associate a moved directory with its existing machine-local store. */
export function adoptProject(projectDir, id) {
  if (typeof id !== "string" || !PROJECT_UUID.test(id)) {
    throw new Error("Project adoption requires a project UUID from 'turnweave project list'.");
  }
  const canonical = fs.realpathSync.native(path.resolve(projectDir));
  if (!fs.statSync(canonical).isDirectory()) throw new Error("Project adoption requires a directory.");
  const destinationIdentity = fileIdentity(canonical);
  requireFileIdentity(destinationIdentity);
  const existing = readRegistry().projects[id];
  if (!existing) throw new Error(`Unknown turnweave project '${id}'.`);
  // Confirming an old registration in place changes only its fingerprint.
  // Migration still owns conflict detection, backups and source retirement.
  const upgradingInPlace = (record) => record.path === canonical &&
    !isVerifiedDirectoryIdentity(record.fileIdentity);
  if (hasLegacyRuntime(legacyTurnweaveDir(canonical)) && !upgradingInPlace(existing)) {
    throw new Error("This directory contains legacy turnweave state; refusing to merge it with another project.");
  }
  // Adoption names the existing UUID, not the new directory's provisional id.
  // Never hold registry ownership while waiting for the runtime owner.
  return withKernelLockSync(path.join(storageHome(), "locks", `${id}.runtime.guard`), () => withRegistryLock(() => {
    const registry = readRegistry();
    const record = registry.projects[id];
    if (!record || record.id !== id) throw new Error(`Unknown turnweave project '${id}'.`);
    if (record.lifecycle && record.lifecycle !== "active") throw new TurnweaveError("Restore the retired project before adopting a new directory.", { code: "TURNWEAVE_PROJECT_RETIRED" });
    if (projectOperations(id).length) throw new TurnweaveError("Project has an unfinished operation; adoption refused. Inspect its operation records before retrying.", {
      code: "TURNWEAVE_PROJECT_BUSY", nextCommand: `turnweave project inspect ${id} --json`,
    });
    const identity = fileIdentity(canonical);
    if (!identity || identity !== destinationIdentity || fs.realpathSync.native(canonical) !== canonical ||
        (hasLegacyRuntime(legacyTurnweaveDir(canonical)) && !upgradingInPlace(record))) {
      throw new TurnweaveError("Adoption destination changed while waiting for ownership; refusing to reconnect sessions. Inspect the destination and retry.", {
        code: "TURNWEAVE_ADOPTION_CHANGED",
      });
    }
    const other = Object.values(registry.projects).find((entry) => entry.id !== id &&
      (entry.path === canonical || (identity && entry.fileIdentity === identity)));
    if (other) throw new Error("This directory is already registered to another turnweave project; refusing to merge their sessions.");
    if (record.path !== canonical) {
      try {
        fs.lstatSync(record.path);
        throw new Error("The previous project directory still exists; refusing to link a copy to its sessions.");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    const previousRoot = record.path;
    if (record.path !== canonical || record.fileIdentity !== identity) {
      record.previousPaths = [...new Set([...(record.previousPaths ?? []), record.path])];
      record.path = canonical;
      record.fileIdentity = identity;
      record.adoptedAt = new Date().toISOString();
      writeRegistry(registry);
    }
    return { id, root: canonical, previousRoot, store: path.join(storageHome(), "projects", id) };
  }));
}

/** The runtime directory. Tests may opt into the legacy layout to isolate old fixtures. */
export function runtimeStoreDir(projectDir, { createIdentity = false } = {}) {
  if (process.env.TURNWEAVE_STORAGE === "project") return legacyTurnweaveDir(projectDir);
  // A legacy project remains readable until ensureState performs the explicit
  // migration. This keeps status/doctor useful before the first mutating command.
  const legacy = legacyTurnweaveDir(projectDir);
  const global = projectStoreDir(projectDir);
  if (fs.existsSync(path.join(global, "state.json"))) {
    if (hasLegacyRuntime(legacy)) {
      throw new TurnweaveError("Both legacy and global runtime data exist. Refusing to choose one or merge them silently. Stop old turnweave processes and inspect the migration before continuing.", { code: "TURNWEAVE_STORAGE_DIVERGED", nextCommand: "turnweave storage plan" });
    }
    return global;
  }
  if (fs.existsSync(path.join(legacy, "state.json"))) return legacy;
  return projectStoreDir(projectDir, { createIdentity });
}

/** Create the global registry entry explicitly, at the first mutating boundary. */
export function ensureProjectStore(projectDir) {
  return withProjectRuntimeLock(projectDir, () => {
    const dir = projectStoreDir(projectDir, { createIdentity: true });
    createDirDurable(dir);
    return dir;
  });
}

/** Prepare a mutating runtime boundary, including one-time legacy migration. */
export function ensureRuntimeStore(projectDir) {
  if (process.env.TURNWEAVE_STORAGE === "project") {
    const dir = legacyTurnweaveDir(projectDir);
    createDirDurable(dir);
    return dir;
  }
  return withProjectRuntimeLock(projectDir, () => {
    migrateLegacyStorage(projectDir);
    return ensureProjectStore(projectDir);
  });
}

export function runtimeStorageBase(projectDir) {
  return runtimeStoreDir(projectDir) === legacyTurnweaveDir(projectDir) ? path.resolve(projectDir) : storageHome();
}

/** Remove only exact legacy turnweave ignore rules, and only on explicit request. */
export function cleanupLegacyIgnore(projectDir, { apply = false } = {}) {
  const file = path.join(path.resolve(projectDir), ".gitignore");
  const result = { file, matches: [], applied: false, blocked: null };
  let stat;
  try { stat = fs.lstatSync(file); } catch (error) {
    if (error.code === "ENOENT") return result;
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Refusing to edit a non-file or symlinked .gitignore.");
  const original = fs.readFileSync(file);
  const text = original.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(original)) throw new Error("Refusing to rewrite a non-UTF-8 .gitignore.");
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const kept = lines.filter((line, index) => {
    const rule = line.replace(/\r?\n$/, "");
    if (![".turnweave", ".turnweave/", "/.turnweave", "/.turnweave/"].includes(rule)) return true;
    result.matches.push({ line: index + 1, rule });
    return false;
  });
  if (!result.matches.length) return result;
  try {
    fs.lstatSync(legacyTurnweaveDir(projectDir));
    result.blocked = "Project-local .turnweave still exists. Run turnweave storage plan to inspect retained files; move user files you want to keep, remove the directory only when empty, then rerun turnweave storage cleanup-ignore. No files were deleted.";
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  if (!apply || result.blocked) return result;
  const temporary = `${file}.turnweave-${crypto.randomUUID()}.tmp`;
  let fd;
  try {
    fd = fs.openSync(temporary, "wx", stat.mode & 0o777);
    fs.fchmodSync(fd, stat.mode & 0o777);
    fs.writeFileSync(fd, kept.join(""));
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    const current = fs.lstatSync(file);
    if (!current.isFile() || current.isSymbolicLink() || current.ino !== stat.ino ||
        current.dev !== stat.dev || !fs.readFileSync(file).equals(original)) {
      throw new Error(".gitignore changed during cleanup; refusing to overwrite it.");
    }
    fs.renameSync(temporary, file);
    result.applied = true;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(temporary, { force: true });
  }
  return result;
}
