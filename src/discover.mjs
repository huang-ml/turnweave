// Native session/thread discovery and explicit project-scoped selection.
import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { CODEX_HOME, claudeProjectDir, TurnweaveError, readTranscriptLines } from "./util.mjs";

function* rolloutFiles() {
  const root = path.join(CODEX_HOME, "sessions");
  // sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl — walk newest-first
  const years = safeList(root).sort().reverse();
  for (const y of years) {
    const months = safeList(path.join(root, y)).sort().reverse();
    for (const m of months) {
      const days = safeList(path.join(root, y, m)).sort().reverse();
      for (const d of days) {
        const dir = path.join(root, y, m, d);
        for (const f of safeList(dir)) {
          if (f.startsWith("rollout-") && f.endsWith(".jsonl")) yield { dir, f };
        }
      }
    }
  }
}

const NATIVE_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function matchesRollout(meta, project, id) {
  return Boolean(!meta?.subagent && meta?.cwd && path.isAbsolute(meta.cwd) && path.resolve(meta.cwd) === project &&
    (!meta.id || !id || meta.id === id));
}

/** An inherited ID identifies a thread, but its project must still match. */
export function findRolloutPath(threadId, projectDir = null) {
  if (!threadId || typeof threadId !== "string") return null;
  let result = null;
  for (const { dir, f } of rolloutFiles()) {
    if (!f.endsWith(`-${threadId}.jsonl`)) continue;
    const file = path.join(dir, f);
    const id = threadIdFromFilename(f);
    if (result || (id && id !== threadId) || !sessionFileStat(file) ||
        (projectDir && !matchesRollout(rolloutMeta(file), path.resolve(projectDir), threadId))) {
      throw new TurnweaveError("Cannot verify a unique Codex session in this project. Select one explicitly with --from codex --session <uuid>.", {
        code: "TURNWEAVE_SESSION_NOT_IDENTIFIED", nextCommand: "turnweave sessions codex",
      });
    }
    result = file;
  }
  return result;
}

// Claude's directory encoding can map different paths to the same slug.
// Ignore metadata rows and check the project on the conversation itself.
function claudeSessionMatches(file, project, id) {
  for (const line of readTranscriptLines(file)) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row?.isSidechain || !["user", "assistant"].includes(row?.type)) continue;
    return row.sessionId === id && typeof row.cwd === "string" && path.isAbsolute(row.cwd) &&
      path.resolve(row.cwd) === project;
  }
  return false;
}

/** Enumerate native files, never turn an untrusted session argument into a path. */
function* projectSessionFiles(projectDir, agent, wanted) {
  if (agent === "claude") {
    const dir = claudeProjectDir(projectDir);
    for (const f of safeList(dir)) {
      if (!f.endsWith(".jsonl")) continue;
      const id = f.slice(0, -6);
      if (NATIVE_ID.test(id) && (!wanted || id === wanted)) yield { id, file: path.join(dir, f) };
    }
  } else if (agent === "codex") {
    for (const { dir, f } of rolloutFiles()) {
      const id = threadIdFromFilename(f);
      if (id && (!wanted || id === wanted)) yield { id, file: path.join(dir, f) };
    }
  } else {
    throw new TurnweaveError("Session selection supports Claude Code and Codex. Specify claude or codex.");
  }
}

/** The listing and exact selection must agree, even when a launcher ID is inherited. */
export function projectSessions(projectDir, agent, wanted = null) {
  const project = path.resolve(projectDir);
  const sessions = [];
  for (const { id, file } of projectSessionFiles(project, agent, wanted)) {
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile()) continue;
      if (agent === "claude") {
        if (!claudeSessionMatches(file, project, id)) continue;
      } else {
        const meta = rolloutMeta(file);
        if (!matchesRollout(meta, project, id)) continue;
      }
      sessions.push({ id, transcriptPath: file, updatedAt: stat.mtime.toISOString() });
    } catch (error) {
      if (error.code === "ENOENT") continue;
      if (error.expected) throw error;
      throw incompleteDiscovery("A native session could not be inspected.");
    }
  }
  return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}

export function selectedProjectSession(projectDir, agent, id) {
  if (!NATIVE_ID.test(id)) throw new TurnweaveError("Use a full session UUID from 'turnweave sessions <agent>'.");
  return uniqueProjectSession(projectSessions(projectDir, agent, id), agent);
}

export function uniqueProjectSession(matches, agent) {
  if (matches.length !== 1) {
    throw new TurnweaveError("Could not identify exactly one matching session in this project.", {
      code: "TURNWEAVE_SESSION_NOT_IDENTIFIED", nextCommand: `turnweave sessions ${agent}`,
    });
  }
  return matches[0];
}

/**
 * Newest Codex rollout whose recorded cwd matches the project — the adopt
 * candidate when a session was started outside Turnweave and CODEX_THREAD_ID
 * is not available. Heuristic (cwd + recency), so callers must require user
 * confirmation before linking it.
 */
export function latestRolloutForProject(projectDir, { maxFiles = 300 } = {}) {
  const want = path.resolve(projectDir);
  // Date folders reflect creation, even when an older thread resumes today.
  // Rank by last write before spending the budget on session headers.
  const files = [];
  for (const { dir, f } of rolloutFiles()) {
    const file = path.join(dir, f);
    const stat = sessionFileStat(file);
    if (stat) files.push({ file, name: f, mtime: stat.mtimeMs });
  }
  files.sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name));
  let examined = 0;
  for (const { file, name, mtime } of files) {
    if (++examined > maxFiles) break;
    const meta = rolloutMeta(file);
    const id = threadIdFromFilename(name);
    if (!matchesRollout(meta, want, id)) continue;
    const threadId = meta.id || id;
    if (threadId) return { threadId, rolloutPath: file, mtime, startedAt: meta.timestamp };
  }
  return null;
}

/**
 * Every rollout for this project whose session_meta timestamp is at or after
 * `sinceIso`. Used to identify the session a launcher just started: unlike
 * `latestRolloutForProject` this never picks a winner, because "newest" is a
 * guess and the caller refuses to adopt when more than one candidate exists.
 */
export function rolloutsForProjectSince(projectDir, sinceIso, { maxFiles = 300 } = {}) {
  const want = path.resolve(projectDir);
  const out = [];
  let examined = 0;
  for (const { dir, f } of rolloutFiles()) {
    const p = path.join(dir, f);
    const stat = sessionFileStat(p);
    if (!stat) throw incompleteDiscovery("A Codex session is not a regular file.");
    // Old, untouched files cannot have been written by this launch. Count
    // only plausible headers against the scan budget, even in a large home.
    if (sinceIso && stat.mtimeMs < Date.parse(sinceIso) - 1000) continue;
    if (++examined > maxFiles) throw new TurnweaveError(
      "Codex session discovery reached its scan limit; no session was automatically linked. Hand off from inside the intended session.",
      { code: "TURNWEAVE_DISCOVERY_INCOMPLETE", operation: "discover started Codex session" }
    );
    const meta = rolloutMeta(p);
    if (meta?.subagent) continue;
    if (!meta?.cwd || !path.isAbsolute(meta.cwd)) throw incompleteDiscovery("A Codex session header could not be identified.");
    if (path.resolve(meta.cwd) !== want) continue;
    const id = threadIdFromFilename(f);
    if (id && meta.id && id !== meta.id) throw incompleteDiscovery("The Codex thread ID differs from its filename.");
    if (sinceIso && (!meta.timestamp || !Number.isFinite(Date.parse(meta.timestamp)))) {
      throw incompleteDiscovery("A matching Codex session has no valid start time.");
    }
    if (sinceIso && Date.parse(meta.timestamp) < Date.parse(sinceIso)) continue;
    const threadId = meta.id || id;
    if (!threadId) throw incompleteDiscovery("A matching Codex session has no usable identifier.");
    out.push({ threadId, rolloutPath: p, startedAt: meta.timestamp });
  }
  return out;
}

/**
 * Can the head-record parser still read rollouts at all?
 *
 * This asks a different question from every other check: not "is this project
 * linked" but "does our reader still understand the format on disk". It exists
 * because that reader died silently once already — a 16KB buffer against a 22KB
 * record — and the symptom of this class of bug is not an error, it is an empty
 * result, which looks exactly like having nothing to find.
 *
 * Deliberately ignores which project a rollout belongs to: a project with no
 * Codex session would otherwise look broken. Examines only the newest few.
 */
export function rolloutHeadHealth({ sample = 5 } = {}) {
  const found = [];
  for (const { dir, f } of rolloutFiles()) {
    found.push(path.join(dir, f));
    if (found.length >= sample) break;
  }
  return score(found);
}

function score(paths) {
  let recognised = 0;
  for (const p of paths) {
    const meta = rolloutMeta(p);
    if (meta?.cwd) recognised++;
  }
  return { examined: paths.length, recognised };
}

/** Directory slugs collide. Validate every auto-link candidate like an explicit selection. */
export function claudeTranscriptsSince(projectDir, sinceMs) {
  const project = path.resolve(projectDir);
  const matches = [];
  for (const { file, id } of projectSessionFiles(project, "claude")) {
    const stat = sessionFileStat(file);
    if (!stat || stat.mtimeMs < sinceMs) continue;
    try {
      if (claudeSessionMatches(file, project, id)) matches.push({ p: file, sessionId: id, mtime: stat.mtimeMs });
    } catch (error) {
      if (error.expected) throw error;
      throw incompleteDiscovery("A Claude session could not be inspected.");
    }
  }
  return matches;
}

// Read only the first nonblank record. A fully written final JSON record is
// valid without a newline, but a partial header at the byte limit is not.
function rolloutMeta(file) {
  const limit = 4 * 1024 * 1024;
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const decoder = new StringDecoder("utf8");
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0) | (fs.constants.O_NOFOLLOW ?? 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error("Expected a regular file");
    let text = "", offset = 0;
    while (offset < Math.min(limit, stat.size)) {
      const bytes = fs.readSync(fd, buffer, 0, Math.min(buffer.length, stat.size - offset, limit - offset), offset);
      if (!bytes) break;
      offset += bytes;
      text += decoder.write(buffer.subarray(0, bytes));
      const lines = text.split("\n");
      text = lines.pop();
      if (offset === stat.size) lines.push(text + decoder.end());
      const first = lines.find(line => line.trim());
      if (!first) continue;
      let row;
      try { row = JSON.parse(first); } catch { return null; }
      if (row?.type !== "session_meta") return null;
      const payload = row.payload ?? {};
      return {
        id: typeof payload.id === "string" && payload.id ? payload.id : null,
        cwd: typeof payload.cwd === "string" && payload.cwd ? payload.cwd : null,
        timestamp: typeof row.timestamp === "string" ? row.timestamp : null,
        subagent: payload.source === "subagent" || Boolean(payload.source?.subagent),
      };
    }
    return null;
  } catch {
    throw incompleteDiscovery("A Codex session header could not be read.");
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function threadIdFromFilename(f) {
  const m = f.match(/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\.jsonl$/);
  return m ? m[1] : null;
}

/** Newest Claude session transcript for a project cwd (fallback discovery only). */
export function latestClaudeTranscript(projectDir) {
  return claudeTranscriptsSince(projectDir, 0)
    .sort((a, b) => b.mtime - a.mtime || a.sessionId.localeCompare(b.sessionId))[0] ?? null;
}

function safeList(dir) {
  try {
    return fs.readdirSync(dir);
  } catch (error) {
    // Missing roots and ordinary files encountered in the date hierarchy are
    // not sessions. Permission/I/O failures cannot establish an empty store.
    if (["ENOENT", "ENOTDIR"].includes(error.code)) return [];
    throw incompleteDiscovery("The native session directory could not be listed.");
  }
}

function sessionFileStat(file) {
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() ? stat : null;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw incompleteDiscovery("A listed native session file could not be inspected.");
  }
}

function incompleteDiscovery(reason) {
  return new TurnweaveError(`${reason} Session discovery is incomplete; no automatic session selection is safe. Check native session storage access, then hand off from inside the intended session.`, {
    code: "TURNWEAVE_DISCOVERY_INCOMPLETE", operation: "read native sessions",
  });
}
