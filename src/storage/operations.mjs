import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createDirDurable, writeJsonAtomic, writeFileExclusive, readOwnedFile, processAlive as processIsAlive, TurnweaveError } from "../util.mjs";
import { withKernelLockSync, processCreationToken } from "../locking.mjs";
import { storageHome, PROJECT_UUID } from "./paths.mjs";
import { projectIdentity, readRegistry } from "./registry.mjs";

const runtimeOwners = new Set();

/** Own synchronous runtime work on a guard outside the movable project store. */
export function withProjectRuntimeLock(projectDir, fn) {
  if (process.env.TURNWEAVE_STORAGE === "project") return fn();
  const scope = JSON.stringify([storageHome(), fs.realpathSync.native(path.resolve(projectDir))]);
  // State callbacks write checkpoints and resolve storage again. Only this
  // project scope is reentrant; the lower-level kernel locks stay nonreentrant.
  if (runtimeOwners.has(scope)) return fn();
  const identity = projectIdentity(projectDir, { create: true });
  const guard = path.join(storageHome(), "locks", `${identity.id}.runtime.guard`);
  return withKernelLockSync(guard, () => {
    if (projectIdentity(projectDir).id !== identity.id) {
      throw new TurnweaveError("Project identity changed while waiting for runtime ownership. Retry after inspecting the project registry.", {
        code: "TURNWEAVE_PROJECT_IDENTITY_CHANGED", nextCommand: "turnweave project list --json",
      });
    }
    runtimeOwners.add(scope);
    try { return fn(); }
    finally { runtimeOwners.delete(scope); }
  });
}

/** Presence blocks identity changes, including uncertain/abandoned records. */
export function projectOperations(id) {
  if (!PROJECT_UUID.test(id)) throw new TurnweaveError("Invalid project UUID.");
  const base = path.join(storageHome(), "operations"), dir = path.join(base, id);
  for (const candidate of [base, dir]) {
    try {
      const stat = fs.lstatSync(candidate);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new TurnweaveError("Unsafe project operation directory; identity changes refused.");
    } catch (error) { if (error.code === "ENOENT") return []; throw error; }
  }
  return fs.readdirSync(dir).sort();
}

// PID reuse must not make a different Windows process own an old reservation.
function operationOwnerAlive(record) {
  if (!processIsAlive(record.pid)) return false;
  if (process.platform !== "win32" || !record.ownerCreationToken) return true;
  const current = processCreationToken(record.pid);
  return current === null || current === record.ownerCreationToken;
}

/** Recover bookkeeping only, never pending handoffs, checkpoints or sessions. */
export function recoverProjectOperations(id, { apply = false } = {}) {
  if (!PROJECT_UUID.test(id) || !readRegistry().projects[id]) throw new TurnweaveError("Unknown registered project UUID.");
  const scan = () => {
    const report = { id, applied: apply, recoverable: [], removed: [], retained: [], complete: true };
    for (const name of projectOperations(id)) {
      const file = path.join(storageHome(), "operations", id, name);
      try {
        if (!name.endsWith(".json") || !PROJECT_UUID.test(name.slice(0, -5))) throw new Error("Unknown operation record name.");
        const raw = readOwnedFile(file, { encoding: "utf8" });
        const record = JSON.parse(raw);
        if (record?.version !== 1 || record.project !== id || !["handoff", "aider"].includes(record.operation) ||
            (record.operation === "aider" && record.sessionId !== null && !PROJECT_UUID.test(record.sessionId ?? "")) ||
            !Number.isSafeInteger(record.pid) || record.pid <= 0 || !Number.isFinite(Date.parse(record.startedAt)) ||
            (record.ownerCreationToken !== undefined && (typeof record.ownerCreationToken !== "string" ||
              !/^[0-9a-f]{16}$/.test(record.ownerCreationToken)))) {
          throw new Error("Invalid operation record.");
        }
        if (operationOwnerAlive(record)) {
          report.retained.push({ file: name, reason: "owner-live-or-unverifiable" });
          continue;
        }
        const recover = () => {
          report.recoverable.push(name);
          if (!apply) return;
          if (readOwnedFile(file, { encoding: "utf8" }) !== raw || operationOwnerAlive(record)) throw new Error("Operation ownership changed.");
          fs.unlinkSync(file);
          report.removed.push(name);
        };
        if (record.operation === "aider" && record.sessionId) {
          if (!apply) {
            report.retained.push({ file: name, reason: "session-lock-verification-required-on-apply" });
            continue;
          }
          let dir = path.join(storageHome(), "projects");
          for (const segment of [null, id, "agents", "aider", record.sessionId]) {
            if (segment) dir = path.join(dir, segment);
            const stat = fs.lstatSync(dir);
            if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe Aider session directory.");
          }
          // The child checks this reservation after taking the same session lock.
          // A late child therefore cannot write after recovery deletes the record.
          withKernelLockSync(path.join(dir, "session.lock"), recover);
        } else {
          recover();
        }
      } catch (error) {
        report.complete = false;
        report.retained.push({ file: name, reason: error.code === "TURNWEAVE_LOCK_TIMEOUT"
          ? "session-writer-live-or-unverifiable" : "unsafe-unreadable-or-changed-record" });
      }
    }
    return report;
  };
  return apply ? withKernelLockSync(path.join(storageHome(), "locks", `${id}.runtime.guard`), scan) : scan();
}

/** Reserve an operation through completion, including a returned promise. */
export function withProjectOperation(projectDir, operation, fn) {
  if (!["handoff", "aider"].includes(operation)) throw new TurnweaveError("Unsupported project operation.");
  if (process.env.TURNWEAVE_STORAGE === "project") return fn();
  const owned = withProjectRuntimeLock(projectDir, () => {
    const { id } = projectIdentity(projectDir);
    projectOperations(id); // validate existing parents before creating anything
    const dir = path.join(storageHome(), "operations", id);
    createDirDurable(dir);
    const file = path.join(dir, `${crypto.randomUUID()}.json`);
    const ownerCreationToken = processCreationToken(process.pid);
    if (process.platform === "win32" && !ownerCreationToken) {
      throw new TurnweaveError("Cannot establish Windows process ownership; operation refused before reservation.", {
        code: "TURNWEAVE_PROCESS_IDENTITY_UNAVAILABLE", nextCommand: "turnweave doctor --json",
      });
    }
    const record = { version: 1, project: id, operation, pid: process.pid, startedAt: new Date().toISOString(),
      ...(ownerCreationToken ? { ownerCreationToken } : {}),
      ...(operation === "aider" ? { sessionId: null } : {}) };
    writeFileExclusive(file, JSON.stringify(record));
    return { id, file, record };
  });
  const cleanup = (failure) => {
    try {
      withKernelLockSync(path.join(storageHome(), "locks", `${owned.id}.runtime.guard`), () => fs.unlinkSync(owned.file));
    } catch (cause) {
      if (failure) failure.message += " Operation reservation remains; inspect the project before retrying.";
      else throw new TurnweaveError("Operation completed, but its reservation could not be cleared. Inspect the project before repeating the operation.", {
        code: "TURNWEAVE_OPERATION_CLEANUP_FAILED", cause, nextCommand: `turnweave project inspect ${owned.id} --json`,
      });
    }
  };
  const reservation = {
    file: owned.file,
    bindSession(id) {
      if (operation !== "aider" || !PROJECT_UUID.test(id)) throw new TurnweaveError("Invalid operation session identity.");
      withProjectRuntimeLock(projectDir, () => {
        if (owned.record.sessionId !== null) throw new TurnweaveError("Operation session is already bound.");
        owned.record.sessionId = id;
        writeJsonAtomic(owned.file, owned.record);
      });
    },
  };
  let result;
  try { result = fn(reservation); }
  catch (error) { cleanup(error); throw error; }
  if (result && typeof result.then === "function") {
    return Promise.resolve(result).then(value => { cleanup(); return value; }, error => { cleanup(error); throw error; });
  }
  cleanup();
  return result;
}
