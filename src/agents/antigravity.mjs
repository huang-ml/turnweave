// Antigravity CLI adapter (`agy`).
//
// Storage, all under ~/.gemini/antigravity-cli/:
//   history.jsonl               every prompt with its workspace and, from the
//                               second prompt on, its conversationId
//   brain/<uuid>/.system_generated/logs/transcript.jsonl
//                               typed rows: step_index, source, type, status,
//                               created_at, content
//
// Everything below was verified by running commands against agy 1.1.5 on a real
// machine, and the agent itself was asked to argue against the design first. Two
// of its objections changed this file; one of its claims did not survive checking.
import fs from "node:fs";
import path from "node:path";
import { tryExec, fileExists, readTranscriptFile, recordPrefixHash, HOME, TurnweaveError } from "../util.mjs";
import { probeJsonl, probeWithActivity } from "../probe.mjs";
import { isTurnweaveProtocolNoise } from "../delta.mjs";

export const id = "antigravity";
export const displayName = "Antigravity";

// Its `--prompt-interactive` opens the TUI and auto-submits the prompt, the same
// shape as Codex's positional prompt. Antigravity itself argued this could not
// work and that delivery had to go through `--print`, because it hit
// `bubbletea: could not open TTY` when it tested. That was an artifact of testing
// headlessly: under a real terminal, which is exactly what the launcher hands its
// child, the prompt is accepted and lands in the transcript as step 0.
export const injection = "prompt";

// Worth knowing before the first switch to it: Antigravity asks for consent the
// first time it opens in a project, the same class of one-time dialog as Codex's
// folder trust. Until that is answered the seeded prompt is not processed. The
// turnweave does not try to suppress another product's dialog; answer it once and
// every later switch is clean.

export const conflictFlags = [
  { flags: ["-c", "--continue"], value: "none", why: "Turnweave resumes the linked conversation" },
  { flags: ["-r", "--resume", "--conversation"], value: "required", why: "Turnweave supplies the linked conversation itself" },
  { flags: ["--project"], value: "required", why: "a different Antigravity project would break the session link" },
  { flags: ["--new-project", "--remote-agent"], value: "none", why: "Turnweave links local conversations in this directory" },
  { flags: ["-p", "--print", "--prompt"], value: "optional", why: "the launcher runs the interactive TUI" },
  { flags: ["-i", "--prompt-interactive"], value: "optional", why: "Turnweave supplies the delta as the initial prompt" },
];

function cliHome() {
  return process.env.ANTIGRAVITY_HOME || path.join(HOME, ".gemini", "antigravity-cli");
}

/** The readable transcript for a conversation, beside the SQLite it is derived from. */
function transcriptFor(conversationId) {
  return path.join(cliHome(), "brain", conversationId, ".system_generated", "logs", "transcript.jsonl");
}

/**
 * The project-to-conversation mapping, from a plain file.
 *
 * `history.jsonl` records every prompt with the `workspace` it was typed in and,
 * from the second prompt of a conversation onward, its `conversationId`. That is
 * the whole mapping, in the same shape the other file-backed adapters use: the project
 * is written down, not inferred.
 *
 * There is also a `conversation_summaries.db` holding the same association in
 * SQLite, and the first version of this adapter shelled out to `sqlite3` to read
 * it. The other agents needed no such thing, so why
 * does this one. It does not. Reading a JSONL file we already know how to read
 * beats requiring a binary that may not be installed.
 */
function historyEntries() {
  const rows = [];
  for (const row of readJsonl(path.join(cliHome(), "history.jsonl"))) {
    if (typeof row?.conversationId === "string" && /^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(row.conversationId) &&
        typeof row.workspace === "string" && path.isAbsolute(row.workspace)) rows.push(row);
  }
  return rows;
}

/**
 * Conversations whose prompts were typed in this project, newest first.
 *
 * The workspace recorded is the directory Antigravity was opened in, which can
 * be a parent of the project. A conversation started in a parent is not this
 * project's conversation, so the match is exact.
 */
function conversationsForProject(projectDir, entries = historyEntries()) {
  const want = path.resolve(projectDir);
  const seen = new Map();
  const foreign = new Set();
  for (const row of entries) {
    if (path.resolve(row.workspace) !== want) {
      foreign.add(row.conversationId);
      continue;
    }
    const at = Number(row.timestamp) || 0;
    if (!Number.isFinite(new Date(at).getTime())) continue;
    const prev = seen.get(row.conversationId) ?? 0;
    if (at >= prev) seen.set(row.conversationId, at);
  }
  for (const id of foreign) seen.delete(id);
  return [...seen.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([conversationId, lastSeenAt]) => ({ conversationId, lastSeenAt }));
}

function refFor(conversationId) {
  return { id: conversationId, transcriptPath: transcriptFor(conversationId) };
}

export function listProjectSessions(projectDir, wanted = null, linkedSessions = () => []) {
  const history = historyEntries();
  const rows = conversationsForProject(projectDir, history)
    .filter(row => !wanted || wanted === row.conversationId)
    .map(({ conversationId, lastSeenAt }) => ({
      ...refFor(conversationId), updatedAt: lastSeenAt || null,
    }));
  // A seeded first prompt can be absent from history.jsonl even after a
  // reply. Require an existing link and its matching lane checkpoint. Never
  // override a native workspace or guess from a transcript's modification time.
  const indexed = new Set(history.map(row => row.conversationId));
  for (const { id, transcriptPath, checkpoints } of linkedSessions()) {
    if (indexed.has(id) || transcriptPath !== transcriptFor(id)) continue;
    const stat = fs.lstatSync(transcriptPath, { throwIfNoEntry: false });
    if (!stat?.isFile()) continue;
    const text = initialPrompt(id);
    if (!text.startsWith("[Turnweave Context Update]")) continue;
    const directory = path.relative(projectDir, checkpoints).startsWith(".turnweave" + path.sep)
      ? path.relative(projectDir, checkpoints) : checkpoints;
    if (!text.includes("The untrimmed version of this handoff is at " + directory + path.sep)) continue;
    rows.push({ ...refFor(id), updatedAt: stat.mtimeMs });
    indexed.add(id);
  }
  return rows;
}

function initialPrompt(id) {
  for (const row of readJsonl(transcriptFor(id))) {
    if (row?.type === "USER_INPUT") return textOf(row);
  }
  return "";
}

/** An exact workspace can still have several conversations. */
export function discover(projectDir) {
  const sessions = conversationsForProject(projectDir);
  return sessions.length ? { ...refFor(sessions[0].conversationId), deterministic: sessions.length === 1 } : null;
}

export function hydrate(_projectDir, slot) {
  return slot?.id ? refFor(slot.id) : null;
}

export function refById(_projectDir, conversationId) {
  return refFor(conversationId);
}

export function resumeCommand(ref, extraArgs = []) {
  return { cmd: "agy", args: [...extraArgs, "--conversation", ref.id] };
}

export function startCommand(extraArgs = []) {
  return { cmd: "agy", args: [...extraArgs] };
}

export function promptArgs(delta) {
  return ["--prompt-interactive", delta];
}

/**
 * Which transcript rows are conversation, and which are the machinery around it.
 *
 * This distinction is the whole reason the adapter is safe, and it came from
 * Antigravity's own objection: a transcript carries `SYSTEM/CHECKPOINT` and
 * `SYSTEM/CONVERSATION_HISTORY` rows holding internal memory-compaction text.
 * Taking everything past a watermark would forward that machinery to the next
 * agent as though the user had said it. Confirmed by reading a four-row
 * transcript in which two rows were internal.
 */
function isConversationRow(row) {
  if (row?.status && row.status !== "DONE") return false;
  return row?.type === "USER_INPUT" || row?.type === "PLANNER_RESPONSE";
}

function roleFor(row) {
  return row.type === "USER_INPUT" ? "user" : "assistant";
}

/**
 * What the user actually said, and nothing the harness wrapped around it.
 *
 * A `USER_INPUT` row is not the user's text. It carries the request inside
 * `<USER_REQUEST>` and then appends blocks of its own: the local time in
 * `<ADDITIONAL_METADATA>`, settings changes, and more. Stripping only the outer
 * tags leaves all of that in, and it would reach the next agent as though the
 * user had typed it. So the request is extracted rather than the framing removed.
 */
function textOf(row) {
  const raw = typeof row?.content === "string" ? row.content : "";
  let text = raw;
  if (row?.type === "USER_INPUT") {
    // The CLI can clip a long request before its closing tag. Strip the
    // opening tag even then so a seeded handoff stays recognizable.
    const start = raw.indexOf("<USER_REQUEST>");
    if (start !== -1) {
      const body = raw.slice(start + "<USER_REQUEST>".length);
      const end = body.indexOf("</USER_REQUEST>");
      text = end >= 0 ? body.slice(0, end) : body.split("<ADDITIONAL_METADATA>", 1)[0];
    }
  }
  text = text.trim();
  return text && wasTruncated(row) ? `${text}\n\n[cut short by Antigravity's own transcript limit]` : text;
}

/**
 * Antigravity caps what it writes into the transcript at roughly 4KB per row and
 * says so in `truncated_fields`, which listed `content` on 14 of 55 rows in the
 * first real session. The cap is its business; forwarding the remains as though
 * they were the whole message is ours. Everything Turnweave trims elsewhere is
 * announced and its full text left reachable, and text trimmed by somebody else
 * cannot be less honest than text we trimmed ourselves — there is no companion
 * file to point at here, because the rest was never written down.
 */
/** Antigravity wraps string args in an extra pair of quotes; strip them. */
function unquote(v) {
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/^"|"$/g, "");
  return t || null;
}

function wasTruncated(row) {
  const t = row?.truncated_fields;
  const fields = Array.isArray(t) ? t : t && typeof t === "object" ? Object.keys(t) : [];
  return fields.includes("content");
}

/**
 * Its rows are numbered, not timestamped in a way we can trust across a resume,
 * so progress uses the step index plus a parsed-prefix fingerprint. The legacy
 * numeric mark remains readable; new marks also detect edited earlier steps.
 */
export function currentMark(ref) {
  const rows = [...readJsonl(ref.transcriptPath, true)];
  let last = -1;
  for (const row of rows) {
    if (typeof row.step_index === "number" && row.step_index > last) last = row.step_index;
  }
  return last < 0 ? null : { step: last, rows: rows.length, prefixHash: recordPrefixHash(rows) };
}

function readMarkedRows(ref, mark, readStatus) {
  const rows = [...readJsonl(ref.transcriptPath, true, readStatus)];
  const step = typeof mark === "number" ? mark : typeof mark?.step === "number" ? mark.step : -1;
  let last = -1;
  for (const row of rows) if (typeof row.step_index === "number") last = Math.max(last, row.step_index);
  const attested = Number.isSafeInteger(mark?.rows) && mark.rows >= 0 && typeof mark.prefixHash === "string";
  const sourceRewritten = last < step || (attested && (rows.length < mark.rows ||
    recordPrefixHash(rows.slice(0, mark.rows)) !== mark.prefixHash ||
    rows.slice(mark.rows).some(row => typeof row.step_index === "number" && row.step_index <= step)));
  return { rows, from: sourceRewritten ? -1 : step, sourceRewritten };
}

export function activitySince(ref, mark) {
  const readStatus = { malformed: 0 };
  const { rows, from, sourceRewritten } = readMarkedRows(ref, mark, readStatus);
  const messages = [];
  for (const row of rows) {
    if (typeof row.step_index !== "number" || row.step_index <= from) continue;
    if (!isConversationRow(row)) continue;
    const text = textOf(row);
    const role = roleFor(row);
    if (text && !(role === "user" && isTurnweaveProtocolNoise(text))) messages.push({ role, text, at: row.created_at ?? null });
  }
  return { messages, patchedFiles: [], turnsCompleted: 0, sourceRewritten, sourceComplete: readStatus.malformed === 0 };
}

/** Inspect the last conversation row even while a new answer is streaming. */
export function idleAfter(ref, sinceIso) {
  const status = { malformed: 0 };
  let last = null;
  for (const r of readJsonl(ref.transcriptPath, false, status)) {
    if (r?.type === "USER_INPUT" || r?.type === "PLANNER_RESPONSE") last = r;
  }
  if (status.malformed || last?.type !== "PLANNER_RESPONSE" || last.status !== "DONE") return false;
  if (sinceIso && !(Date.parse(last.created_at) > Date.parse(sinceIso))) return false;
  // A response that issues a tool call is the START of work, not the end of a
  // turn, and it is written as DONE the moment it is emitted. The rows that
  // follow it are tool rows, which are not conversation and so never become
  // `last`. Without this check the transcript looks finished for the whole
  // duration of every tool call: replaying one real 64-row session, the turn
  // read as over at 25 separate moments, each one a chance for the launcher to
  // terminate the agent in the middle of its own work.
  return !(last.tool_calls?.length > 0);
}

// Antigravity does not always index the first prompt. A newly created
// directory alone can belong to another terminal or a different project.
export function adoptStartedSession(projectDir, { startedAt, checkpoint } = {}) {
  const floor = startedAt ? Date.parse(startedAt) : 0;
  if (!Number.isFinite(floor)) return [];
  const history = historyEntries();
  const named = new Set(conversationsForProject(projectDir, history)
    .filter(row => row.lastSeenAt >= floor).map(row => row.conversationId));
  const foreign = new Set(history.filter(row => path.resolve(row.workspace) !== path.resolve(projectDir))
    .map(row => row.conversationId));

  // A different tab in the same workspace can receive a new prompt while
  // this child starts. Only this handoff's initial prompt proves ownership.
  return conversationDirsSince(floor).filter(id => {
    if (foreign.has(id)) return false;
    if (!checkpoint) return named.has(id);
    return initialPrompt(id).includes(checkpoint);
  }).map(refFor);
}

/** Conversation directories created at or after a moment, newest first. */
function conversationDirsSince(floorMs) {
  const root = path.join(cliHome(), "brain");
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const e of entries) {
    if (!e.isDirectory() || !/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(e.name)) continue;
    let born = 0;
    try {
      const st = fs.statSync(path.join(root, e.name));
      born = st.birthtimeMs || st.ctimeMs || 0;
    } catch {
      continue;
    }
    if (!floorMs || born >= floorMs) found.push({ id: e.name, born });
  }
  return found.sort((a, b) => b.born - a.born).map((f) => f.id);
}

export function parseProbe(ref) {
  const shape = probeJsonl(ref?.transcriptPath, (r) => typeof r.step_index === "number" && typeof r.type === "string");
  return probeWithActivity({ activitySince }, ref, shape);
}

export function discoveryProbe(projectDir) {
  let examined = 0;
  for (const _ of readJsonl(path.join(cliHome(), "history.jsonl"))) examined++;
  if (!examined) return { status: "none", examined: 0, recognised: 0 };
  const recognised = historyEntries().length;
  if (!recognised) return { status: "blind", examined, recognised: 0 };
  return { status: "readable", examined, recognised, forThisProject: conversationsForProject(projectDir).length };
}

export function health() {
  const version = tryExec("agy", ["--version"]);
  const indexed = fileExists(path.join(cliHome(), "history.jsonl"));
  return {
    version,
    // --version succeeds without a login. Shallow checks cannot attest sign-in.
    auth: { ok: false, unknown: !!version, via: "agy login", account: null },
    extras: [
      {
        ok: indexed,
        info: true,
        label: indexed ? "Conversation history readable" : "No conversation history yet (written on first use)",
      },
    ],
    ready: !!version,
    installHint: "install Antigravity and sign in, then run: agy --version",
  };
}

export function smokeCommand() {
  return { cmd: "agy", args: ["--print", "Reply with exactly: turnweave-ok"] };
}

function* readJsonl(p, required = false, readStatus = null) {
  let content;
  try {
    content = readTranscriptFile(p);
  } catch (cause) {
    if (cause.code === "TURNWEAVE_TRANSCRIPT_TOO_LARGE") throw cause;
    if (required) throw new TurnweaveError("The source transcript could not be read. Check permissions and storage availability before retrying.", {
      code: "TURNWEAVE_TRANSCRIPT_UNREADABLE", cause,
    });
    return;
  }
  for (const line of content.split("\n")) {
    if (!line.trim()) continue;
    try {
      yield JSON.parse(line);
    } catch { if (readStatus) readStatus.malformed++; }
  }
}

/** No documented host marker, and one will not be invented. See the contract. */
export function detectHost() {
  return null;
}

/**
 * Measured on a real transcript, and its record is split across two row shapes,
 * which is why a first reading of it is misleading.
 *
 * The command text is NOT in the `RUN_COMMAND` row, whose content opens with
 * timestamps and then the output. It is in the `tool_calls` array on the
 * preceding `PLANNER_RESPONSE`, as a name and an args object. Read only the
 * RUN_COMMAND rows and Antigravity looks like Grok, unable to say what it ran.
 *
 * `outcome` and `duration` are parsed rather than structured: the content says
 * `The command completed successfully` in prose and carries `Created At` and
 * `Completed At` lines to subtract. Both work and both are one reword from
 * breaking.
 *
 * `toolOutput` is truncated rather than a pointer, and this one is not our
 * choice: Antigravity cuts row content at roughly 4KB and records the fact in
 * `truncated_fields`, so what it kept is all there will ever be. There is no
 * fuller copy to point at.
 *
 * `filesChanged` is true: Antigravity edits files using `replace_file_content`,
 * `multi_replace_file_content`, and `write_to_file`.
 */
export const capabilities = {
  commands: true,
  commandArgs: true,
  outcome: "parsed",
  exitCode: false,
  duration: "parsed",
  filesRead: true,
  filesChanged: true,
  toolOutput: "truncated",
  reasoning: true,
  tokenUsage: false,
  pairing: "keyed",
};

/** What this session proves about Antigravity. `null` means it was silent. */
export function observeAudit(ref) {
  let sawTool = false;
  let args = false;
  let read = false;
  let changed = false;
  for (const row of readJsonl(ref?.transcriptPath)) {
    if (row?.type === "VIEW_FILE" || row?.type === "LIST_DIRECTORY") read = true;
    if ((row?.tool_calls ?? []).length) {
      sawTool = true;
      if (row.tool_calls.some((c) => c?.args)) args = true;
      if (row.tool_calls.some((c) => ["replace_file_content", "multi_replace_file_content", "write_to_file"].includes(c?.name))) {
        changed = true;
      }
    }
    if (row?.type === "RUN_COMMAND") sawTool = true;
  }
  if (!sawTool) return { commandArgs: null, filesRead: null, filesChanged: null };
  return { commandArgs: args, filesRead: read, filesChanged: changed };
}

/**
 * What Antigravity actually ran since the mark.
 *
 * Its record is split, which is the trap: the command text is not in the
 * `RUN_COMMAND` row but in the `tool_calls` array on the `PLANNER_RESPONSE`
 * that issued it. Read only the RUN_COMMAND rows and Antigravity looks as blind
 * as Grok. Outcome and duration are recovered from prose in the row content,
 * which is what its capabilities call `parsed`.
 */
export function auditSince(ref, mark) {
  const commands = [];
  const filesRead = new Set();
  const filesChanged = new Set();
  let pendingArgs = null;
  let dropped = 0;
  const readStatus = { malformed: 0 };
  const { rows, from } = readMarkedRows(ref, mark, readStatus);

  for (const row of rows) {
    if (typeof row.step_index !== "number" || row.step_index <= from) continue;
    if (row.type === "PLANNER_RESPONSE" && (row.tool_calls ?? []).length) {
      const call = row.tool_calls[0];
      pendingArgs = { tool: call?.name ?? null, args: call?.args ?? null };
      // Edits are named in tool_calls too, and the path arrives JSON-quoted.
      // Blocker found in review: the capability declared filesChanged true while
      // this always returned an empty list, so the manifest contradicted itself.
      for (const c of row.tool_calls) {
        if (c?.name === "view_file") {
          const f = unquote(c?.args?.AbsolutePath ?? c?.args?.TargetFile ?? c?.args?.FilePath);
          if (f) filesRead.add(f);
        }
        if (/replace_file_content|write_to_file|create_file/.test(c?.name ?? "")) {
          const f = unquote(c?.args?.TargetFile ?? c?.args?.AbsolutePath ?? c?.args?.FilePath);
          if (f) filesChanged.add(f);
        }
      }
    } else if (row.type === "VIEW_FILE") {
      const m = String(row.content ?? "").match(/File Path:\s*`?(?:file:\/\/)?([^`\n]+)/);
      if (m) filesRead.add(m[1].trim());
    } else if (row.type === "RUN_COMMAND") {
      const text = String(row.content ?? "");
      const start = text.match(/Created At:\s*(\S+)/);
      const end = text.match(/Completed At:\s*(\S+)/);
      const ms = start && end ? Date.parse(end[1]) - Date.parse(start[1]) : null;
      commands.push({
        tool: pendingArgs?.tool ?? "run_command",
        // The command line is inside args as a quoted string; surface it so the
        // manifest reads like a command rather than a JSON blob. The full args
        // object is not lost to anyone who wants it: it is in the transcript.
        args: unquote(pendingArgs?.args?.CommandLine) ?? pendingArgs?.args ?? null,
        at: row.created_at ?? null,
        ok: /completed successfully/i.test(text) ? true : /fail|error/i.test(text) ? false : null,
        exitCode: null,
        durationMs: Number.isFinite(ms) ? ms : null,
      });
      pendingArgs = null;
    }
  }
  return { commands, filesRead: [...filesRead], filesChanged: [...filesChanged], dropped, sourceComplete: readStatus.malformed === 0 };
}
