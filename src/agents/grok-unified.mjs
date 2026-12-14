// Grok 2 unified keeps per-session metadata in agent-host. Ask the official
// CLI for visible conversation text, without decoding the private database.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { execFileSync } from "node:child_process";
import {
  grokHome, MAX_TRANSCRIPT_BYTES, readOwnedFile, recordPrefixHash, transcriptStamp,
  transcriptRetentionBudget, TurnweaveError,
} from "../util.mjs";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const sessions = () => path.join(grokHome(), "agent-host", "sessions");
const snapshots = new WeakMap();

export function unifiedRef(projectDir, id) {
  if (typeof id !== "string" || !uuid.test(id)) return null;
  const dir = path.join(sessions(), id);
  try {
    if (!fs.lstatSync(dir).isDirectory()) return null;
    const meta = path.join(dir, "meta.json");
    const data = JSON.parse(readOwnedFile(meta, { encoding: "utf8", maxBytes: 128 * 1024 }));
    const workspace = data.workspacePaths?.[0];
    if (data.schemaVersion !== 1 || data.sessionId !== id || data.isArchived ||
        !Array.isArray(data.workspacePaths) || typeof workspace !== "string" ||
        !path.isAbsolute(workspace) || path.resolve(workspace) !== path.resolve(projectDir) ||
        !Number.isSafeInteger(data.createdAtMs) || !Number.isSafeInteger(data.updatedAtMs) ||
        !fs.lstatSync(path.join(dir, "session.sqlite")).isFile()) return null;
    return { id, transcriptPath: null, eventsPath: meta, unified: true, transcriptOnly: true,
      projectDir: path.resolve(projectDir), createdAt: new Date(data.createdAtMs).toISOString(),
      updatedAt: new Date(data.updatedAtMs).toISOString() };
  } catch { return null; }
}

export function unifiedSessions(projectDir) {
  let entries;
  try { entries = fs.readdirSync(sessions(), { withFileTypes: true }); }
  catch (error) {
    if (error.code === "ENOENT") return [];
    throw unavailable();
  }
  return entries.filter(entry => entry.isDirectory() && uuid.test(entry.name))
    .map(entry => unifiedRef(projectDir, entry.name)).filter(Boolean);
}

function unavailable(cause) {
  return new TurnweaveError("Grok conversation export could not be verified. Check grok export for this project.", {
    code: "TURNWEAVE_TRANSCRIPT_UNREADABLE", cause,
  });
}

// Export headings are presentation labels. They never prove that a tool ran
// or that a process is idle. Preserve normal Markdown inside each message.
export function parseGrokExport(raw) {
  const text = raw.replace(/\r\n/g, "\n").trim();
  if (!/^## (User|Assistant)(?:\n|$)/.test(text)) throw unavailable();
  const records = [];
  const retain = transcriptRetentionBudget();
  let role, start, fence;
  function finish(end) {
    if (role !== "User" && role !== "Assistant") return;
    const content = text.slice(start, end).trim();
    if (!content) throw unavailable();
    const row = { type: role.toLowerCase(), content };
    retain(row);
    records.push(row);
  }
  for (const match of text.matchAll(/^(?:## (User|Assistant|Tool|System|Reasoning)[ \t]*$| {0,3}(`{3,}|~{3,})([^\n]*))/gm)) {
    if (match[2]) {
      if (!fence) fence = match[2];
      else if (match[2].startsWith(fence) && !match[3].trim()) fence = null;
    } else if (!fence) {
      finish(match.index);
      role = match[1];
      start = match.index + match[0].length;
    }
  }
  finish(text.length);
  if (!records.length) throw unavailable();
  return records;
}

function readExport(ref) {
  const current = unifiedRef(ref.projectDir, ref.id);
  if (!current || current.eventsPath !== ref.eventsPath) throw unavailable();
  const stamp = transcriptStamp(current);
  let raw;
  try {
    raw = execFileSync("grok", ["export", ref.id], { cwd: current.projectDir, encoding: "utf8",
      timeout: 20000, killSignal: "SIGKILL", maxBuffer: MAX_TRANSCRIPT_BYTES, stdio: ["ignore", "pipe", "ignore"] });
  } catch (cause) {
    if (cause.code === "ENOBUFS") throw new TurnweaveError("Grok export exceeds the transcript read limit.", {
      code: "TURNWEAVE_TRANSCRIPT_TOO_LARGE",
    });
    throw unavailable();
  }
  if (!isDeepStrictEqual(stamp, transcriptStamp(current)) || !unifiedRef(ref.projectDir, ref.id)) throw unavailable();
  return parseGrokExport(raw);
}

export function snapshotUnified(ref) {
  const snapshot = { ...ref };
  snapshots.set(snapshot, readExport(ref));
  return snapshot;
}

const rowsFor = ref => snapshots.get(ref) ?? readExport(ref);

export function unifiedMark(ref) {
  const rows = rowsFor(ref);
  return { format: "grok-export", rows: rows.length, chatPrefixHash: recordPrefixHash(rows) };
}

export function unifiedActivity(ref, mark, visibleText) {
  const rows = rowsFor(ref);
  const sourceRewritten = mark != null && (mark.format !== "grok-export" || !Number.isSafeInteger(mark.rows) ||
    mark.rows < 0 || mark.rows > rows.length || recordPrefixHash(rows.slice(0, mark.rows)) !== mark.chatPrefixHash);
  const tail = rows.slice(sourceRewritten ? 0 : mark?.rows ?? 0);
  const messages = tail.flatMap(row => {
    const text = visibleText(row.type, row.content);
    return text ? [{ role: row.type, text, at: null }] : [];
  });
  return { messages, patchedFiles: [], turnsCompleted: 0, sourceRewritten, sourceComplete: true };
}

export function unifiedProbe(ref, visibleText) {
  try {
    const records = rowsFor(ref);
    const rows = records.length;
    const messages = records.filter(row => visibleText(row.type, row.content)).length;
    return { status: "readable", detail: "grok export (conversation only)", rows, known: rows, malformed: 0, messages };
  } catch {
    return { status: "unreadable", detail: "Grok text export unavailable" };
  }
}
