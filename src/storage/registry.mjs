import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createDirDurable, writeJsonAtomic, readOwnedFile, TurnweaveError } from "../util.mjs";
import { withKernelLockSync } from "../locking.mjs";
import { directoryIdentity as fileIdentity, isVerifiedDirectoryIdentity } from "../directory-identity.mjs";
import { storageHome, registryPath, PROJECT_UUID } from "./paths.mjs";
import { withRegistryLock } from "./locks.mjs";

export const PROJECT_ID_KEY = "turnweave.project-id";
const REGISTRY_VERSION = 1;

function git(projectDir, args) {
  try {
    return execFileSync("git", ["-C", projectDir, ...args], {
      encoding: "utf8",
      // Optional local metadata must not hold identity resolution indefinitely.
      timeout: 2000,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

export function gitRoot(projectDir) {
  const root = git(projectDir, ["rev-parse", "--show-toplevel"]);
  return root ? path.resolve(root) : null;
}

export function gitProjectId(projectDir) {
  return git(projectDir, ["config", "--local", "--get", PROJECT_ID_KEY]) || null;
}

export function gitMetadata(projectDir) {
  return { branch: git(projectDir, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
    sha: git(projectDir, ["rev-parse", "--verify", "HEAD"]) };
}

export function pathLocator(projectDir) {
  const canonical = fs.realpathSync.native(path.resolve(projectDir));
  return crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 32);
}

export function requireFileIdentity(identity) {
  if (!identity) throw new TurnweaveError("This filesystem does not provide a supported directory creation identity. Automatic project registration or adoption is unsafe here; use a filesystem with directory birth times or supported Linux tmpfs handles. No existing project context was selected.", {
    code: "TURNWEAVE_PROJECT_IDENTITY_UNAVAILABLE", operation: "identify project",
  });
}

export function readRegistry() {
  try {
    const raw = readOwnedFile(registryPath(), { encoding: "utf8", missing: true });
    if (raw === null) return { version: REGISTRY_VERSION, projects: {} };
    const parsed = JSON.parse(raw);
    if (parsed?.version !== REGISTRY_VERSION || !parsed.projects || typeof parsed.projects !== "object" ||
        Array.isArray(parsed.projects) || Object.entries(parsed.projects).some(([id, record]) =>
          !PROJECT_UUID.test(id) || !record || record.id !== id ||
          (record.fileIdentity != null && typeof record.fileIdentity !== "string") ||
          (record.lifecycle !== undefined && !["active", "retiring", "retired", "restoring", "purging", "purged"].includes(record.lifecycle)) ||
          typeof record.path !== "string" || !path.isAbsolute(record.path))) {
      throw new TurnweaveError("Global turnweave registry is invalid. Refusing to select a new project identity.", { code: "TURNWEAVE_REGISTRY_INVALID" });
    }
    return parsed;
  } catch (err) {
    if (err.code === "TURNWEAVE_REGISTRY_INVALID") throw err;
    throw new TurnweaveError("Global turnweave registry could not be read. Refusing to select a new project identity.", {
      code: "TURNWEAVE_REGISTRY_UNREADABLE", cause: err, operation: "read project registry",
    });
  }
}

export function writeRegistry(registry) {
  createDirDurable(storageHome());
  writeJsonAtomic(registryPath(), registry);
}

function newProjectId() {
  return crypto.randomUUID();
}

/**
 * Resolve a project without making Git a prerequisite. The registry is the
 * authority for runtime identity. A directory's creation fingerprint detects a
 * same-filesystem move; the path is retained as a human-facing locator. Git's
 * local config is an optional diagnostic annotation when a user or another tool has
 * already placed an id there, captured on registration rather than polled on
 * every runtime lookup, and never a required bootstrap step.
 */
export function projectIdentity(projectDir, { create = false } = {}) {
  const absolute = path.resolve(projectDir);
  const canonical = fs.realpathSync.native(absolute);
  const identity = fileIdentity(canonical);
  const verifyIdentity = () => {
    try {
      if (fs.realpathSync.native(canonical) !== canonical || fileIdentity(canonical) !== identity) throw new Error("Directory changed");
    } catch (cause) {
      throw new TurnweaveError("Project directory changed during registration or lookup. No registration was written; inspect the directory before retrying.", {
        code: "TURNWEAVE_PROJECT_IDENTITY_CHANGED", operation: "identify project", cause,
      });
    }
  };
  const resolve = (registry) => {
    // Ownership may have blocked, and even read-only registry I/O can race a move.
    verifyIdentity();
    const records = Object.values(registry.projects);
    // Never match by Git metadata or path alone. A copied `.git/config` can carry
    // the same optional marker to a different clone, and a recreated directory can
    // reuse a path after its old native sessions are gone. Filesystem identity is
    // the only automatic same-machine move signal; cross-device moves require an
    // explicit adoption operation.
    const legacy = records.find((record) => record.path === canonical &&
      !isVerifiedDirectoryIdentity(record.fileIdentity));
    if (legacy) throw new TurnweaveError("This project's older registration cannot distinguish a moved directory from a recycled inode. Verify the project UUID before explicitly adopting its stored context.", {
      code: "TURNWEAVE_PROJECT_IDENTITY_UNVERIFIED", nextCommand: `turnweave project adopt ${legacy.id}`,
    });
    if (!identity && records.some((record) => record.path === canonical)) requireFileIdentity(identity);
    const known = records.find((record) => identity && record.fileIdentity === identity);
    if (known) {
      if (known.lifecycle && known.lifecycle !== "active") throw new TurnweaveError("This project is not active. Inspect its lifecycle before writing runtime data; permanently purged stores cannot be restored.", {
        code: "TURNWEAVE_PROJECT_RETIRED", nextCommand: `turnweave project inspect ${known.id} --json`,
      });
      if (known.path !== canonical) {
        known.path = canonical;
        if (create) { verifyIdentity(); writeRegistry(registry); }
      }
      return { kind: known.gitId ? "git-clone" : "local", id: known.id, root: canonical, portable: false, fileIdentity: identity };
    }
    if (!create) return { kind: "path-locator", id: pathLocator(canonical), root: canonical, portable: false, fileIdentity: identity };
    requireFileIdentity(identity);
    const root = gitRoot(projectDir);
    const localId = root && gitProjectId(root);
    verifyIdentity(); // Optional subprocess probes must not make the captured identity stale.
    const id = newProjectId();
    registry.projects[id] = { id, path: canonical, fileIdentity: identity, gitId: localId || null, createdAt: new Date().toISOString() };
    writeRegistry(registry);
    return { kind: localId ? "git-clone" : "local", id, root: canonical, portable: false, fileIdentity: identity };
  };
  return create ? withRegistryLock(() => resolve(readRegistry())) : resolve(readRegistry());
}

export function projectStoreDir(projectDir, { createIdentity = false } = {}) {
  const root = path.join(storageHome(), "projects");
  const store = path.join(root, projectIdentity(projectDir, { create: createIdentity }).id);
  // Being inside storageHome is not enough: a link can alias another project's
  // valid store. Refuse links at both directory levels before any caller reads,
  // creates or prunes files through them.
  for (const entry of [root, store]) {
    let stat;
    try { stat = fs.lstatSync(entry); } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`Unsafe turnweave project storage directory: ${entry}`);
  }
  return store;
}

export function registeredProjects() {
  return Object.values(readRegistry().projects).map(({ id, path: root, createdAt, fileIdentity: recorded, lifecycle = "active" }) => {
    let availability;
    let errorCode = null;
    try {
      const stat = fs.lstatSync(root);
      if (stat.isSymbolicLink()) availability = "redirected";
      else if (!stat.isDirectory()) availability = "not-directory";
      else {
        const current = fileIdentity(root);
        availability = !isVerifiedDirectoryIdentity(recorded) || !current ? "unverified" :
          recorded !== current ? "replaced" : "present";
      }
    } catch (error) {
      availability = error.code === "ENOENT" || error.code === "ENOTDIR" ? "missing" : "unreadable";
      errorCode = error.code ?? "UNKNOWN";
    }
    // A missing path may be a move or an offline volume, never deletion consent.
    return { id, root, createdAt, availability, errorCode, lifecycle };
  });
}

/** Lifecycle publication runs after runtime ownership, never the inverse. */
export function withProjectRegistration(id, fn) {
  if (!PROJECT_UUID.test(id) || !readRegistry().projects[id]) throw new TurnweaveError("Unknown registered project UUID.");
  return withKernelLockSync(path.join(storageHome(), "locks", `${id}.runtime.guard`), () => withRegistryLock(() => {
    const registry = readRegistry();
    const record = registry.projects[id];
    if (!record) throw new TurnweaveError("Project registration disappeared while waiting.");
    return fn(record, () => writeRegistry(registry));
  }));
}

// A vendor may retain its old cwd after explicit project adoption. This only
// authorizes checking an already-linked session, never discovering other ones.
export function wasAdoptedProjectRoot(projectDir, previousRoot) {
  if (typeof previousRoot !== "string" || !path.isAbsolute(previousRoot)) return false;
  const current = projectIdentity(projectDir);
  const record = readRegistry().projects[current.id];
  if (!record || record.path !== current.root || !Array.isArray(record.previousPaths) ||
      !record.previousPaths.includes(path.resolve(previousRoot))) return false;
  try { fs.lstatSync(previousRoot); return false; }
  catch (error) { return error.code === "ENOENT"; }
}

export function runtimePath(projectDir, name, options = {}) {
  return path.join(projectStoreDir(projectDir, options), name);
}
