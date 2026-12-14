import fs from "node:fs";
import path from "node:path";
import { createDirDurable, processAlive as processIsAlive } from "../util.mjs";
import { withKernelLockSync, waitForLock } from "../locking.mjs";
import { storageHome, registryPath } from "./paths.mjs";

function createStampedLock(lock) {
  const fd = fs.openSync(lock, "wx");
  let closed = false;
  try {
    fs.writeFileSync(fd, Buffer.from(`${process.pid}\n`));
    fs.closeSync(fd);
    closed = true;
  } catch (error) {
    // Exclusive creation already acquired ownership, even if stamping failed.
    if (!closed) { try { fs.closeSync(fd); } catch {} }
    try { fs.rmSync(lock, { force: true }); } catch {}
    throw error;
  }
}

// Updated writers share a kernel guard. The PID marker coordinates older processes.
function withStampedLock(lock, fn) {
  createDirDurable(path.dirname(lock));
  for (;;) {
    try {
      createStampedLock(lock);
      break;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      let owner = null;
      try { owner = Number(fs.readFileSync(lock, "utf8").trim()); } catch {}
      let age = 0;
      try { age = Date.now() - fs.statSync(lock).mtimeMs; } catch {}
      // A just-created lock can be observed before its PID is stamped. Never
      // remove that uncertain lock immediately; only an old lock is eligible for
      // recovery when its owner is absent or provably dead.
      if (age > 15000 && !processIsAlive(owner)) {
        try { fs.rmSync(lock, { force: true }); } catch {}
      }
      waitForLock(lock);
    }
  }
  try {
    return fn();
  } finally {
    try { fs.rmSync(lock, { force: true }); } catch {}
  }
}

export function withRegistryLock(fn) {
  const guard = path.join(storageHome(), "locks", "registry.guard");
  return withKernelLockSync(guard, () => withStampedLock(`${registryPath()}.lock`, fn));
}

export function withMigrationLock(projectId, fn) {
  const guard = path.join(storageHome(), "locks", `${projectId}.migration.guard`);
  const lock = path.join(storageHome(), "migrations", `${projectId}.lock`);
  return withKernelLockSync(guard, () => withStampedLock(lock, fn));
}
