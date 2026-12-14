// `turnweave internal-hook <event>` — invoked by the Claude Code plugin hooks.
// Reads the hook input JSON from stdin. Silently no-ops for projects that
// have no turnweave state (the plugin may be installed user-wide).
import fs from "node:fs";
import {
  laneOf, sessionWasUnlinked, loadState, mutateState, commitKnown, agentSlot, checkpointsDir,
  safeCheckpointPath, CONSUMED_SUFFIX, DEFAULT_LANE, SKIP_STATE_WRITE,
} from "./state.mjs";
import { fileExists, nowIso, TurnweaveError, readOwnedFile } from "./util.mjs";
import { adapterFor } from "./agents/index.mjs";
import { hookBody, fullContextFor, frameHandoffRecords } from "./delivery.mjs";
import { requireClosingComplete } from "./closing.mjs";

/**
 * Is this hook running inside an agent that is not Claude?
 *
 * The question is not academic. Grok loads Claude's own `~/.claude/settings.json`
 * hooks by default, for compatibility, so a turnweave hook can fire inside a Grok
 * session and write Claude's slot from another agent's conversation. The
 * corruption would be silent: an id that looks perfectly valid, pointing at the
 * wrong session.
 *
 * Only Grok is detected, and only by `GROK_HOOK_EVENT`, which its documentation
 * says the hook runner injects into every hook process. That is a marker of a
 * hook, not of a session, which is exactly the distinction that matters here.
 *
 * Codex is deliberately NOT guarded against, and the first attempt at this got it
 * wrong. `CODEX_THREAD_ID` looked like a Codex marker but it is ambient session
 * environment: it inherits into every child process, so any hook running without
 * `CLAUDECODE` beside it was refused, including Claude's own. Review caught it and
 * a test reproduces it. Guarding Codex needs a real hook-runner marker, which we
 * do not have yet and will not invent; the exposure is small in the meantime,
 * because Codex only runs a hook someone configured in its own files and we never
 * write ours there.
 *
 * Requiring positive proof of Claude instead was considered and refused. Making
 * every state write depend on `CLAUDECODE` means the day Claude stops exporting
 * it, Turnweave stops recording sessions and says nothing. A guard should fail
 * towards working.
 */
function observedHost(env = process.env) {
  // Only hook-runner markers count, and only ones that exist. Two attempts got
  // this wrong in opposite directions: refusing on CODEX_THREAD_ID, which is
  // ambient session environment inherited by every child, made Claude's own hook
  // refuse itself; then a CODEX_HOOK_EVENT was added that simply does not exist,
  // checked against the shipped binary after review asked for proof. Codex
  // therefore has no marker here, which is the honest state rather than a
  // convenient one.
  return env.GROK_HOOK_EVENT ? "grok" : null;
}

/**
 * Is this hook running inside the agent it was installed for?
 *
 * Each hook command names its own agent (`internal-hook session-start --agent
 * codex`), so the question is a comparison rather than a guess. It has to be
 * asked because Grok loads Claude's own `~/.claude/settings.json` hooks by
 * default: a turnweave hook can fire in the wrong agent and write the wrong
 * conversation into a project's state, and the result would look healthy.
 *
 * Only a positively identified foreign host refuses. An unknown environment is
 * allowed through, because a guard that demands proof of identity stops the
 * turnweave working the day a vendor renames a variable, and it should fail
 * towards working.
 */
function foreignHost(declaredAgent = "claude", env = process.env) {
  const observed = observedHost(env);
  if (!observed || observed === declaredAgent) return null;
  return observed;
}

/**
 * Which lane does this hook's session belong to?
 *
 * A hook writes one session's state, and that session lives in one lane, which is
 * not necessarily the project's active lane: another launcher may have switched it.
 *
 * A session already linked in a lane belongs to that lane, whatever else says so:
 * the link is the current truth, while `TURNWEAVE_LANE` in the environment can
 * be stale or set by hand. So the id is matched against every lane's slot first. A
 * review raised exactly this: trusting the env over a live link could file a
 * session under the wrong lane. Only an unlinked session — the first one, before
 * any id is recorded — has no link to go on, and it falls to the lane the launcher
 * pinned in the environment, then to the active lane.
 */
function resolveHookLane(s, agent, sessionId) {
  if (sessionId) {
    for (const [name, lane] of Object.entries(s.lanes ?? {})) {
      const slot = lane.agents?.[agent];
      if (slot && (slot.id === sessionId || slot.pendingId === sessionId)) return name;
    }
  }
  const pinned = process.env.TURNWEAVE_LANE;
  if (pinned) return laneOf(s, pinned) ? pinned : null;
  return s.activeLane ?? DEFAULT_LANE;
}

export async function runHook(event, agent = "claude") {
  const host = foreignHost(agent);
  if (host) {
    // stderr, never stdout: stdout is the hook's protocol channel with the agent.
    const name = (id) => adapterFor(id)?.displayName ?? id;
    process.stderr.write(
      `turnweave: ignoring the '${event}' hook installed for ${name(agent)}, because it is running inside ` +
        `${name(host)}. It would write the wrong conversation into this project's state.\n`
    );
    return 0;
  }
  const input = await readStdinJson();
  const sessionId = input?.session_id ?? input?.sessionId;
  if (typeof sessionId !== "string" || !sessionId.trim()) return 0;
  input.session_id = sessionId;
  const projectDir = input.cwd || process.cwd();
  let s;
  try {
    s = loadState(projectDir);
  } catch {
    return 0; // unreadable/foreign state — never break the user's session
  }
  if (!s) return 0;
  // Resolve the lane this session belongs to, then run the hook as a read-modify
  // -write under the lock: the hook and a launcher writing the same lane at the
  // same moment (a launcher spawns the agent, its SessionStart hook fires) each see
  // the file as it is and neither overwrites the other's fields. The hook handlers
  // mutate the state they are handed and no longer save themselves; the one write
  // is here.
  const lane = resolveHookLane(s, agent, sessionId);
  if (!lane) return 0; // The pinned lane was removed. Do not attach to the default.
  let code = 0;
  mutateState(projectDir, lane, (st) => {
    // A second terminal may have linked or unlinked this session since the
    // initial read. Ignore other recipients before changing idle or hook status.
    if (resolveHookLane(st, agent, sessionId) !== lane) return SKIP_STATE_WRITE;
    const slot = st.agents?.[agent];
    if (sessionWasUnlinked(slot, sessionId)) return SKIP_STATE_WRITE;
    if (slot?.id && slot.id !== sessionId) return SKIP_STATE_WRITE;
    const pending = st.pendingInjection;
    if (pending?.agent === agent && pending.id != null && pending.id !== sessionId) return SKIP_STATE_WRITE;
    if (agent === "codex") code = codexHook(projectDir, st, event, input);
    else if (event === "session-start") code = hookSessionStart(projectDir, st, input);
    else if (event === "stop") code = hookStop(projectDir, st, input);
    else if (event === "user-prompt-submit") code = hookUserPromptSubmit(projectDir, st, input);
  });
  return code;
}

/**
 * Link Claude's session to the project, but only once there is something to link
 * TO. Claude names the transcript at SessionStart and writes it at the first
 * message, so a session opened and closed without a word leaves state pointing at
 * a file that never existed — seen live in a fresh-install test, where the
 * project ended up linked to nothing and the next handoff died on it.
 *
 * The id itself is not thrown away: SessionStart is the one moment we learn it
 * for certain, so it is held as a candidate and promoted the moment the file
 * appears. Every Claude hook calls this, because any of them may be the first to
 * run after the transcript lands.
 */
function linkClaudeSession(s, input) {
  const slot = s.agents.claude;
  const id = input.session_id;
  const transcriptPath = input.transcript_path || null;
  if (slot.id === id) {
    if (transcriptPath) slot.transcriptPath = transcriptPath;
    return;
  }
  if (!transcriptPath || !fileExists(transcriptPath)) {
    slot.pendingId = id;
    slot.pendingPath = transcriptPath;
    return;
  }
  slot.id = id;
  slot.transcriptPath = transcriptPath;
  delete slot.pendingId;
  delete slot.pendingPath;
}

function hookSessionStart(projectDir, s, input) {
  linkClaudeSession(s, input);

  // Inject a pending Codex→Claude delta under the state lock. Two delivery modes:
  //  - id set: on resume of that original session (proven in T1)
  //  - id null: Codex-first project — deliver to the first Claude
  //    session that starts here, whatever its source.
  const inj = s.pendingInjection;
  const injectHere =
    inj?.agent === "claude" &&
    (inj.id == null || (input.source === "resume" && inj.id === input.session_id));
  if (injectHere) {
    if (consumeForHook(projectDir, s, inj, { raw: true })) return 0;
    reportUnreadableHook(projectDir, s);
    return 0;
  }

  return 0;
}

function reportUnreadableHook(projectDir, s) {
  writeHookOutput("[Turnweave] A context delta is pending but its file could not be read. " +
    "Context is incomplete. The pending handoff has been retained for retry, not acknowledged. " +
    `Inspect the stored evidence before resuming again:\n${checkpointsDir(projectDir, s.activeLane)}`);
}

/**
 * Output precedes acknowledgement under the state lock. A crash between them
 * may repeat delivery; it must not mark unseen output as delivered. Native
 * consumers do not acknowledge receipt, so exactly-once is not a valid promise.
 */
function consumeForHook(projectDir, s, inj, { raw = false } = {}) {
  requireClosingComplete(inj);
  const deltaPath = safeCheckpointPath(projectDir, inj.deltaFile);
  if (!deltaPath) return null; // a deltaFile that escapes .turnweave is never ours to deliver
  let delta, alreadyRenamed = false;
  try {
    delta = readOwnedFile(deltaPath, { encoding: "utf8" });
  } catch (error) {
    if (error.code !== "ENOENT") return null;
    // A previous process may have renamed the file then died before saving state.
    const consumed = safeCheckpointPath(projectDir, inj.deltaFile + CONSUMED_SUFFIX);
    if (!consumed) return null;
    try { delta = readOwnedFile(consumed, { encoding: "utf8" }); alreadyRenamed = true; }
    catch { return null; }
  }
  if (!delta) return null;
  writeHookOutput(raw ? frameHandoffRecords(delta) : hookBody(delta, fullContextFor(projectDir, inj.deltaFile)));
  try {
    if (!alreadyRenamed) fs.renameSync(deltaPath, deltaPath + CONSUMED_SUFFIX);
  } catch {
    throw new TurnweaveError("Hook output was written but delivery could not be recorded. Context remains pending and may be repeated on retry.", { code: "TURNWEAVE_HOOK_ACK_FAILED" });
  }
  commitKnown(s, inj);
  s.pendingInjection = null;
  return true;
}

function writeHookOutput(context) {
  const data = Buffer.from(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } }));
  const deadline = Date.now() + 5000;
  const wait = new Int32Array(new SharedArrayBuffer(4));
  let offset = 0;
  while (offset < data.length) {
    try {
      const count = fs.writeSync(1, data, offset, data.length - offset);
      if (!count) throw new Error("stdout accepted no bytes");
      offset += count;
    } catch (error) {
      if (["EAGAIN", "EWOULDBLOCK", "EINTR"].includes(error.code) && Date.now() < deadline) {
        Atomics.wait(wait, 0, 0, 10);
        continue;
      }
      throw new TurnweaveError("Hook output failed before acknowledgement. Pending context was preserved for retry.", { code: "TURNWEAVE_HOOK_OUTPUT_FAILED" });
    }
  }
}

function hookStop(projectDir, s, input) {
  // A turn just ended, so the transcript exists now if it ever will.
  linkClaudeSession(s, input);

  // A Claude turn finished. Only meaningful while a handoff away from claude
  // is pending — flip the idle marker the launcher waits for.
  if (s.pendingHandoff?.ready && s.pendingHandoff.target !== "claude" && s.activeAgent === "claude") {
    if (!s.agents.claude.id || s.agents.claude.id === input.session_id) {
      s.agents.claude.idle = true;
    }
  }
  // One write per hook: both changes belong to the same turn ending.
  return 0;
}

function hookUserPromptSubmit(projectDir, s, input) {
  // The user just spoke, which is what brings the transcript into being.
  linkClaudeSession(s, input);
  if (s.agents.claude.idle) {
    s.agents.claude.idle = false;
  }
  return 0;
}

function readStdinJson() {
  return new Promise((resolve) => {
    let raw = "";
    process.stdin.on("data", (d) => (raw += d));
    process.stdin.on("end", () => {
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(null);
      }
    });
    setTimeout(() => resolve(null), 3000).unref();
  });
}

/**
 * Codex's side of the same job. Its hook input carries `session_id` and
 * `transcript_path`, which makes linking a fact rather than the filesystem
 * guesswork `adoptStartedSession` has to do, and every run stamps `hookSeen` so
 * a later version can tell whether hooks are actually live in this project
 * instead of assuming it.
 */
function codexHook(projectDir, s, event, input) {
  const slot = agentSlot(s, "codex");

  if (!s.agents.codex.hookSeen || s.agents.codex.hookSeen < nowIso().slice(0, 10)) {
    s.agents.codex.hookSeen = nowIso();
  }

  const id = input?.session_id;
  const transcriptPath = input?.transcript_path || null;
  if (id && !slot.id && transcriptPath && fileExists(transcriptPath)) {
    slot.set({ id, transcriptPath }); // agentSlot.set retires any tombstone on a real link
  } else if (id && slot.id === id && transcriptPath && slot.transcriptPath !== transcriptPath) {
    slot.set({ transcriptPath });
  }

  // Deliver a delta that was routed this way. Only `via: "hook"` is taken: a
  // delta addressed to the prompt path is already riding in the resume command,
  // and taking it here as well would hand the agent the same text twice.
  const inj = s.pendingInjection;
  // Hooks can also fire in unrelated Codex sessions in the same directory.
  // A route names an agent; the pending id and linked slot name its recipient.
  const addressedHere = id && slot.id === id && (inj?.id == null || inj.id === id);
  if (event === "session-start" && inj?.agent === "codex" && inj.via === "hook" && addressedHere) {
    if (!consumeForHook(projectDir, s, inj)) reportUnreadableHook(projectDir, s);
  }

  // A finished turn is what the launcher waits for before switching away.
  if (event === "stop" && s.pendingHandoff?.ready && s.pendingHandoff.target !== "codex" && s.activeAgent === "codex") {
    if (!slot.id || slot.id === id) {
      slot.set({ idle: true });
    }
  }
  if (event === "user-prompt-submit" && slot.idle) {
    slot.set({ idle: false });
  }

  return 0;
}
