import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic, readOwnedFile, TurnweaveError } from "../util.mjs";
import { legacyTurnweaveDir, storageHome } from "./paths.mjs";
import { withProjectRuntimeLock } from "./operations.mjs";
import { projectIdentity, projectStoreDir } from "./registry.mjs";
import { withMigrationLock } from "./locks.mjs";
import {
  copyTree, syncMigrationPath, syncMigrationAncestors, syncMigrationCopies, treeEntries, ownedLegacyFile,
  removeEmptyLegacyDirs, hasLegacyRuntime, assertLegacyInactive, inspectMigrationStaging, cleanupMigrationStaging,
} from "./legacy-files.mjs";

/** Inspect migration inputs without registering a project or writing any files. */
export function planLegacyMigration(projectDir) {
  const source = legacyTurnweaveDir(projectDir);
  const plan = {
    needed: false, source, target: null, createsIdentity: false, recovery: null,
    backupRoot: path.join(storageHome(), "migrations"),
    staging: { removable: [], retained: [] }, completed: [],
    files: [], bytes: 0, removedEntries: [], retainedEntries: [], blockers: [],
  };
  try {
    plan.completed = inspectMigrationReceipts(projectDir);
    for (const receipt of plan.completed) if (receipt.error) plan.blockers.push(receipt.error);
    plan.needed = hasLegacyRuntime(source);
    if (plan.needed) assertLegacyInactive(source);
    const identity = projectIdentity(projectDir);
    const journal = path.join(storageHome(), "migrations", `${identity.id}.json`);
    const recoveryRecord = identity.kind === "path-locator" ? null
      : readMigrationJournal(journal, identity.id, source, projectStoreDir(projectDir));
    const recovering = recoveryRecord !== null;
    if (!plan.needed && !recovering) {
      if (identity.kind !== "path-locator") {
        plan.target = projectStoreDir(projectDir);
        if (fs.existsSync(plan.target)) plan.staging = inspectMigrationStaging(identity.id, plan.target, treeEntries(plan.target));
      }
      return plan;
    }
    plan.needed = true;
    plan.createsIdentity = identity.kind === "path-locator";
    // A provisional path hash is not the future UUID. Do not advertise a path
    // that the actual migration will never use.
    plan.target = plan.createsIdentity ? null : projectStoreDir(projectDir);
    let entries;
    if (recovering) {
      const record = recoveryRecord;
      plan.recovery = { backup: record.backup, retired: record.retired, action: "finish-source-cleanup" };
      entries = inspectLegacyCleanup(source, plan.target, record.backup, record.retired);
    } else entries = treeEntries(source);
    plan.files = entries.map(([name, bytes, sha256]) => ({ name, bytes, sha256 }));
    plan.bytes = entries.reduce((total, [, bytes]) => total + bytes, 0);
    plan.removedEntries = entries.map(([name]) => name).filter(ownedLegacyFile);
    plan.retainedEntries = entries.map(([name]) => name).filter((name) => !ownedLegacyFile(name));
    if (plan.target) plan.staging = inspectMigrationStaging(identity.id, plan.target,
      recovering ? treeEntries(plan.recovery.backup) : entries);
    if (!recovering && plan.target && fs.existsSync(plan.target) && JSON.stringify(entries) !== JSON.stringify(treeEntries(plan.target))) {
      plan.blockers.push("Global storage has different contents; migration will refuse to merge it.");
    }
  } catch (error) {
    plan.blockers.push(error.message);
  }
  return plan;
}

/** Stage and verify both destination and backup before journaled source cleanup. */
export function migrateLegacyStorage(projectDir, { retirementDir = null } = {}) {
  if (process.env.TURNWEAVE_STORAGE === "project") return false;
  const legacy = legacyTurnweaveDir(projectDir);
  const retirementRoot = retirementDir === null ? null : validateRetirementRoot(retirementDir, legacy);
  const hasLegacy = hasLegacyRuntime(legacy);
  if (hasLegacy) assertLegacyInactive(legacy);
  const identity = projectIdentity(projectDir, { create: hasLegacy });
  if (identity.kind === "path-locator") return false;
  const journal = path.join(storageHome(), "migrations", `${identity.id}.json`);
  const target = projectStoreDir(projectDir);
  if (!hasLegacy && readMigrationJournal(journal, identity.id, legacy, target) === null) return false;
  return withProjectRuntimeLock(projectDir, () => withMigrationLock(identity.id, () => {
    if (hasLegacyRuntime(legacy)) assertLegacyInactive(legacy);
    const record = readMigrationJournal(journal, identity.id, legacy, target);
    if (record !== null) {
      if (retirementRoot !== null) {
        const selected = path.join(retirementRoot, path.basename(record.backup));
        if (selected !== record.retired) {
          if (fs.existsSync(record.retired) && treeEntries(record.retired).length) {
            throw new TurnweaveError("Source retirement has already started at the recorded location; refusing to change its recovery path.", { nextCommand: "turnweave storage plan" });
          }
          inspectLegacyCleanup(legacy, target, record.backup, record.retired);
          record.retired = selected;
          writeJsonAtomic(journal, record);
        }
      }
      syncMigrationCopies(target, record.backup);
      syncMigrationPath(journal);
      syncMigrationAncestors(path.dirname(journal));
      finishLegacyCleanup(legacy, target, record.backup, record.retired);
      const stagingCleanup = cleanupMigrationStaging(identity.id, target, record.backup);
      writeMigrationReceipt(identity.id, record.backup, record.retired);
      syncMigrationAncestors(path.join(storageHome(), "migration-receipts"));
      fs.unlinkSync(journal);
      syncMigrationPath(path.dirname(journal));
      return { identity, target, backup: record.backup, retired: record.retired, recovered: true, stagingCleanup };
    }
    // Re-read after acquiring the lock. Another process may have completed the
    // migration while this process was waiting.
    if (!hasLegacyRuntime(legacy)) return false;
    const targetExists = fs.existsSync(target);
    const targetEntries = targetExists ? treeEntries(target) : [];
    const staging = `${target}.migrating-${process.pid}-${Date.now()}`;
    let backupStaging = null;
    try {
    const sourceEntries = treeEntries(legacy);
    if (targetExists) {
      if (JSON.stringify(sourceEntries) !== JSON.stringify(targetEntries)) {
        throw new Error(`Global turnweave storage already exists for this project with different contents; refusing to merge legacy ${legacy}.`);
      }
    } else {
      copyTree(legacy, staging);
      const copiedEntries = treeEntries(staging);
      if (JSON.stringify(sourceEntries) !== JSON.stringify(copiedEntries)) {
        throw new Error("Legacy turnweave storage changed or could not be verified during migration.");
      }
      fs.renameSync(staging, target);
    }
    // Copying to a staging directory makes the final backup safe across filesystems;
    // renameSync alone would fail with EXDEV and leave the migration half-complete.
    const backup = path.join(storageHome(), "migrations", `${identity.id}-${Date.now()}`);
    backupStaging = `${backup}.migrating-${process.pid}`;
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    copyTree(legacy, backupStaging);
    const finalSourceEntries = treeEntries(legacy);
    if (JSON.stringify(sourceEntries) !== JSON.stringify(finalSourceEntries) ||
        JSON.stringify(finalSourceEntries) !== JSON.stringify(treeEntries(backupStaging))) {
      throw new Error("Legacy turnweave storage changed or could not be verified before backup.");
    }
    fs.renameSync(backupStaging, backup);
    syncMigrationCopies(target, backup);
    const retired = retirementRoot === null ? retiredMigrationDir(backup) : path.join(retirementRoot, path.basename(backup));
    writeJsonAtomic(journal, { version: 1, source: legacy, target, backup, retired });
    syncMigrationAncestors(path.dirname(journal));
    finishLegacyCleanup(legacy, target, backup, retired);
    const stagingCleanup = cleanupMigrationStaging(identity.id, target, backup);
    writeMigrationReceipt(identity.id, backup, retired);
    syncMigrationAncestors(path.join(storageHome(), "migration-receipts"));
    fs.unlinkSync(journal);
    syncMigrationPath(path.dirname(journal));
    return { identity, target, backup, retired, stagingCleanup };
    } catch (err) {
      try { fs.rmSync(staging, { recursive: true, force: true }); } catch {}
      try { if (backupStaging) fs.rmSync(backupStaging, { recursive: true, force: true }); } catch {}
      // A failed backup copy must not leave a misleading partial backup around.
      // The original legacy tree and any verified global target remain intact.
      throw err;
    }
  }));
}

// The verified backup is the recovery inventory. A restart may see a subset of
// the original source, but never accept changed or newly added source files.
function readMigrationJournal(journal, id, source, target) {
  let raw;
  try { raw = readOwnedFile(journal, { encoding: "utf8", missing: true }); }
  catch (cause) {
    throw new TurnweaveError("Migration recovery journal could not be read safely; recovery refused.", {
      code: "TURNWEAVE_MIGRATION_JOURNAL_UNREADABLE", cause, nextCommand: "turnweave storage plan",
    });
  }
  if (raw === null) return null;
  const record = JSON.parse(raw);
  const sameSource = typeof record?.source === "string" && path.basename(record.source) === ".turnweave" &&
    fs.realpathSync(path.dirname(record.source)) === fs.realpathSync(path.dirname(source));
  if (!record || record.version !== 1 || !sameSource || record.target !== target ||
      typeof record.backup !== "string" || path.dirname(record.backup) !== path.dirname(journal) ||
      !path.basename(record.backup).startsWith(`${id}-`) ||
      !/^\d+$/.test(path.basename(record.backup).slice(id.length + 1))) {
    throw new Error("Invalid legacy migration recovery journal; refusing cleanup.");
  }
  if (record.retired === undefined) record.retired = retiredMigrationDir(record.backup);
  if (record.retired !== retiredMigrationDir(record.backup)) {
    if (typeof record.retired !== "string" || !path.isAbsolute(record.retired) ||
        path.basename(record.retired) !== path.basename(record.backup) ||
        path.join(validateRetirementRoot(path.dirname(record.retired), source), path.basename(record.backup)) !== record.retired) {
      throw new Error("Invalid migration retirement location; refusing cleanup.");
    }
  }
  return record;
}

function inspectLegacyCleanup(legacy, target, backup, retired = retiredMigrationDir(backup)) {
  for (const root of [backup, target]) {
    const stat = fs.lstatSync(root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Unsafe migration recovery directory: ${root}`);
  }
  const entries = treeEntries(backup);
  if (JSON.stringify(entries) !== JSON.stringify(treeEntries(target))) {
    throw new Error("Migration recovery target differs from its verified backup; refusing cleanup.");
  }
  if (fs.existsSync(retired)) {
    if (!fs.lstatSync(retired).isDirectory() || fs.lstatSync(retired).isSymbolicLink()) {
      throw new Error(`Unsafe migration retirement directory: ${retired}`);
    }
    const expected = new Map(entries.map(([name, size, hash]) => [name, `${size}:${hash}`]));
    for (const [name, size, hash] of treeEntries(retired)) {
      if (expected.get(name) !== `${size}:${hash}`) {
        throw new TurnweaveError(`A legacy writer changed retired evidence. Stop old turnweave processes and recover the newer data from ${retired}; automatic migration is refused.`, { code: "TURNWEAVE_MIGRATION_CHANGED", nextCommand: "turnweave storage plan" });
      }
    }
  }
  if (!fs.existsSync(legacy)) return [];
  const stat = fs.lstatSync(legacy);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe legacy migration recovery source.");
  const remaining = treeEntries(legacy);
  const expected = new Map(entries.map(([name, size, hash]) => [name, `${size}:${hash}`]));
  for (const [name, size, hash] of remaining) {
    if (expected.get(name) !== `${size}:${hash}`) throw new Error(`Legacy turnweave file changed before removal: ${name}`);
  }
  return remaining;
}

function retiredMigrationDir(backup) {
  return path.join(storageHome(), "retired-migrations", path.basename(backup));
}

function writeMigrationReceipt(projectId, backup, retired) {
  const root = path.join(storageHome(), "migration-receipts");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(root).isDirectory() || fs.lstatSync(root).isSymbolicLink()) throw new Error("Unsafe migration receipt directory.");
  writeJsonAtomic(path.join(root, `${path.basename(backup)}.json`), {
    version: 1, projectId, backup, retired, completedAt: new Date().toISOString(),
    files: treeEntries(backup).filter(([name]) => ownedLegacyFile(name)),
  });
}

/** Compare preserved source originals, not the actively changing global state. */
export function inspectMigrationReceipts(projectDir) {
  const identity = projectIdentity(projectDir);
  if (identity.kind === "path-locator") return [];
  const root = path.join(storageHome(), "migration-receipts");
  let stat;
  try { stat = fs.lstatSync(root); } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe migration receipt directory.");
  return fs.readdirSync(root).filter((name) => name.startsWith(`${identity.id}-`) && /^\d+\.json$/.test(name.slice(identity.id.length + 1))).sort().map((name) => {
    const file = path.join(root, name);
    const result = { receipt: file, backup: null, retired: null, completedAt: null, changes: [], error: null };
    try {
      const record = JSON.parse(readOwnedFile(file, { encoding: "utf8" }));
      const basename = name.slice(0, -5);
      if (record.version !== 1 || record.projectId !== identity.id ||
          record.backup !== path.join(storageHome(), "migrations", basename) ||
          typeof record.retired !== "string" || !path.isAbsolute(record.retired) || path.basename(record.retired) !== basename ||
          !Number.isFinite(Date.parse(record.completedAt)) || !Array.isArray(record.files) ||
          record.files.some((entry) => !Array.isArray(entry) || entry.length !== 3 || typeof entry[0] !== "string" ||
            !ownedLegacyFile(entry[0]) || !Number.isSafeInteger(entry[1]) || entry[1] < 0 || !/^[a-f0-9]{64}$/.test(entry[2])) ||
          new Set(record.files.map(([entry]) => entry)).size !== record.files.length) throw new Error("Invalid migration receipt.");
      Object.assign(result, { backup: record.backup, retired: record.retired, completedAt: record.completedAt });
      const retiredStat = fs.lstatSync(record.retired);
      if (!retiredStat.isDirectory() || retiredStat.isSymbolicLink()) throw new Error("Retired originals are unavailable or unsafe.");
      const expected = new Map(record.files.map(([entry, size, hash]) => [entry, `${size}:${hash}`]));
      const actual = new Map(treeEntries(record.retired).map(([entry, size, hash]) => [entry, `${size}:${hash}`]));
      for (const [entry, value] of expected) {
        if (actual.get(entry) !== value) result.changes.push({ file: entry, reason: actual.has(entry) ? "changed" : "missing" });
      }
      for (const entry of actual.keys()) if (!expected.has(entry)) result.changes.push({ file: entry, reason: "added" });
      if (result.changes.length) result.error = `Retired originals changed after migration: ${record.retired}. Stop old turnweave processes and reconcile the preserved evidence; nothing was merged or deleted.`;
    } catch (error) {
      result.error = `Cannot verify migration evidence ${file}: ${error.code === "ENOENT" ? "recorded originals are missing or the volume is unavailable" : error.message}`;
    }
    return result;
  });
}

function validateRetirementRoot(root, legacy) {
  if (typeof root !== "string" || !path.isAbsolute(root)) throw new TurnweaveError("--retirement-dir must name an existing absolute directory outside the project.");
  const resolved = fs.realpathSync(root);
  const project = fs.realpathSync(path.dirname(legacy));
  if (!fs.statSync(resolved).isDirectory() || resolved === project || resolved.startsWith(project + path.sep)) {
    throw new TurnweaveError("The retirement directory must be outside the project; source originals must not remain in the working tree.");
  }
  return resolved;
}

function retirementDirectory(retired, relative = "") {
  let dir = path.dirname(retired);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(dir).isDirectory() || fs.lstatSync(dir).isSymbolicLink()) throw new Error(`Unsafe migration retirement directory: ${dir}`);
  for (const part of [path.basename(retired), ...relative.split(path.sep).filter(Boolean)]) {
    dir = path.join(dir, part);
    try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Unsafe migration retirement directory: ${dir}`);
  }
  return dir;
}

function finishLegacyCleanup(legacy, target, backup, retired = retiredMigrationDir(backup)) {
  if ([legacy, target, backup].some((root) => retired === root || retired.startsWith(root + path.sep) || root.startsWith(retired + path.sep))) {
    throw new TurnweaveError("The retirement vault must not overlap the source, global runtime or verified backup.");
  }
  const remaining = inspectLegacyCleanup(legacy, target, backup, retired);
  // Keep the source inode, not just an earlier copy. An old binary can replace
  // state after our hash check, or keep an append descriptor open across rename.
  // These originals are never automatically pruned as duplicate backups.
  retirementDirectory(retired);
  for (const [name, , hash] of remaining) {
    if (!ownedLegacyFile(name)) continue;
    const file = path.join(legacy, name);
    if (!fs.lstatSync(file).isFile() || crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") !== hash) {
      throw new Error(`Legacy turnweave file changed before removal: ${name}`);
    }
    const destination = path.join(retired, name);
    retirementDirectory(retired, path.dirname(name) === "." ? "" : path.dirname(name));
    try {
      fs.lstatSync(destination);
      throw new TurnweaveError(`Legacy data reappeared after retirement: ${file}. Both copies are preserved; stop old turnweave processes before recovery.`, { code: "TURNWEAVE_MIGRATION_CHANGED", nextCommand: "turnweave storage plan" });
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    try { fs.renameSync(file, destination); } catch (error) {
      if (error.code !== "EXDEV") throw error;
      throw new TurnweaveError("Safe legacy retirement requires an atomic move on the source filesystem. Source files and verified backups are preserved. Choose an existing directory outside the project on its filesystem, then run turnweave storage migrate --retirement-dir <absolute-directory>.", { code: "TURNWEAVE_MIGRATION_CROSS_DEVICE", operation: "migrate legacy storage", nextCommand: "turnweave storage plan" });
    }
    if (!fs.lstatSync(destination).isFile() || crypto.createHash("sha256").update(fs.readFileSync(destination)).digest("hex") !== hash) {
      throw new TurnweaveError(`A legacy writer changed ${name} during retirement. The newer file is preserved at ${destination}; stop old turnweave processes before recovery.`, { code: "TURNWEAVE_MIGRATION_CHANGED", nextCommand: "turnweave storage plan" });
    }
    syncMigrationPath(destination);
    syncMigrationAncestors(path.dirname(destination));
    syncMigrationPath(path.dirname(file));
  }
  inspectLegacyCleanup(legacy, target, backup, retired);
  if (hasLegacyRuntime(legacy)) throw new TurnweaveError("Legacy runtime files reappeared during migration. Stop old turnweave processes; all source and retired files are preserved.", { code: "TURNWEAVE_MIGRATION_CHANGED", nextCommand: "turnweave storage plan" });
  if (fs.existsSync(legacy)) removeEmptyLegacyDirs(legacy);
  syncMigrationPath(path.dirname(legacy));
}
