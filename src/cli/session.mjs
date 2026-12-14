import fs from "node:fs";
import path from "node:path";
import { adapterFor, AGENT_IDS } from "../agents/index.mjs";
import { claudeHooks } from "../agents/claude-hooks.mjs";
import { inspectClaudeConversation } from "../delta.mjs";
import { handoff } from "../handoff.mjs";
import { runLoop } from "../launcher.mjs";
import { planSessionLane } from "../session-lane.mjs";
import { emptyConversationHint, listSessions, selectedProjectSession, SESSION_AGENTS } from "../sessions.mjs";
import { defaultState, loadState } from "../state.mjs";
import { hasOfficialImport } from "../transfer.mjs";
import { log, tryExec, TurnweaveError } from "../util.mjs";
import { parseArgs } from "./options.mjs";
import { REFRESH, withPicker } from "./picker.mjs";

export const SESSION_HELP = `turnweave session [agent] [--no-import]

Run in the directory where the original session started.
Choose a source, a session, then the agent to open.
Skip the first step with turnweave session claude.

  ↑ ↓ / Page Up / Page Down    Move through sessions
  /                            Filter by ID, date or lane
  p                            Preview the first user message locally
  r                            Reload saved sessions
  t                            Toggle Claude → Codex import or text when available
  Enter                        Select, then launch on the last screen
  Esc                          Clear filter or go back
  q / Ctrl+C                   Quit before launching

--no-import keeps Claude → Codex text-only for new transfers.
Use turnweave sessions <agent> --json for scripts.
Use turnweave sessions claude --check to find sessions with text.
Available sources: ${SESSION_AGENTS.join(", ")}.`;

const nameOf = agent => adapterFor(agent).displayName;
const noText = reason => `No conversation text. ${emptyConversationHint(reason)}`;
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

// Browsing the destination list shouldn't start five CLIs or probe accounts.
function onPath(cmd) {
  const dirs = path.isAbsolute(cmd) ? [""] : (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const extensions = process.platform === "win32" ? ["", ...(process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";")] : [""];
  return dirs.some(dir => extensions.some(ext => {
    const file = path.join(dir, cmd + ext);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch { return false; }
  }));
}

function sessionItem(ref, lane) {
  const date = ref.updatedAt ? new Date(ref.updatedAt) : null;
  const time = date ? dateFormat.format(date) : "Unknown date";
  const short = ref.id.length > 20 ? `${ref.id.slice(0, 8)}…${ref.id.slice(-6)}` : ref.id;
  const label = `${time}   ${short}${lane ? "   · " + lane : ""}`;
  return {
    search: [ref.id, ref.updatedAt?.slice(0, 10), time, lane].filter(Boolean).join(" ").toLowerCase(),
    get label() { return this.sourceProblem ? label + "   · Resume only" : label; },
    detail: ref.id,
    hint: "Press p to show the first user message locally.",
  };
}

// Keep the preview and the destination screen in agreement. Never include an
// export error in the terminal, since it may contain private conversation text.
function inspectSelection(source, ref, preview) {
  try {
    if (source === "claude") {
      const { hasText, firstUser, reason } = inspectClaudeConversation(ref.transcriptPath, { preview });
      return hasText ? { firstUser } : { problem: noText(reason) };
    }
    const adapter = adapterFor(source);
    const snapshot = adapter.snapshotSource ? adapter.snapshotSource(ref) : ref;
    const { messages, patchedFiles, sourceComplete } = adapter.activitySince(snapshot, null);
    if (!messages.length && !patchedFiles.length) {
      return { problem: sourceComplete === false
        ? "Incomplete transcript. Wait for the agent to finish and press r to reload."
        : noText() };
    }
    return { firstUser: messages.find(m => m.role === "user" && m.text.trim())?.text, filesOnly: !messages.length };
  } catch (error) {
    if (error.code === "TURNWEAVE_TRANSCRIPT_TOO_LARGE") return { problem: "Transcript exceeds the read limit. Resume in the original agent." };
    return { problem: "Cannot read this transcript. Check the original agent and press r to reload." };
  }
}

function preview(source, ref, item) {
  const { firstUser, problem, filesOnly } = inspectSelection(source, ref, true);
  item.sourceProblem = problem;
  if (problem) return problem;
  if (firstUser) return firstUser.trim().slice(0, 512).replace(/\s+/gu, " ");
  return filesOnly ? "File changes available. No user prompt to preview." : "Assistant text available. No user prompt to preview.";
}

function destination(source, target, lane, canImport, useText = false) {
  const label = nameOf(target);
  if (lane.pendingTarget && target !== lane.pendingTarget) {
    return { label, disabled: true, detail: `Pending handoff to ${nameOf(lane.pendingTarget)}. Open that agent first.` };
  }

  const same = source === target;
  if (!same && lane.sourceProblem) {
    return { label: `${label}   · Handoff unavailable`, disabled: true, detail: lane.sourceProblem, hint: "Esc to go back, then p to preview another session." };
  }
  const commands = [adapterFor(target).startCommand().cmd];
  if (lane.requiresExport && !same && !lane.pendingTarget) commands.push("grok");
  const usesStore = lane.pendingTarget ? target === "opencode" : !same && [target, source].includes("opencode");
  if (usesStore) commands.push("sqlite3");
  const missing = commands.find(cmd => !onPath(cmd));
  if (missing) return {
    label: `${label}   · ${missing} missing`, disabled: true,
    detail: `Install ${missing} or add it to PATH. Run turnweave doctor for details.`,
  };

  const linked = lane.original?.agents[target]?.id;
  const detail = `${lane.original ? "Lane" : "New lane"} ${lane.name}${linked ? "   · " + linked : ""}`;
  if (target === "claude" && (!same || lane.pendingTarget)) {
    if (lane.claudeHooks.problem) return { label: `${label}   · Hook unavailable`, disabled: true, detail: lane.claudeHooks.problem };
    if (lane.claudeHooks.pluginDir) return {
      label: `${label}   · ${lane.pendingTarget ? "Open pending handoff" : "Use bundled plugin once"}`,
      detail, hint: "Enter loads Turnweave hooks for this launch only. No installation.",
      pluginDir: lane.claudeHooks.pluginDir,
    };
  }
  if (lane.pendingTarget) return {
    label: `${label}   · Open pending handoff`, detail, hint: "Pending handoff. Enter opens the prepared context.",
  };
  if (same) return {
    label: `${label}   · Resume this session`, detail, hint: lane.sourceProblem ?? "Enter opens this session in its original agent.",
  };
  if (target === "codex" && canImport && !linked) return {
    label: `${label}   · ${useText ? "Start with text handoff" : "Import Claude history"}`, detail,
    hint: useText ? "t for official import. Enter sends extracted text." :
      "t for text only. Import may copy tool inputs and outputs.",
    noImport: useText, toggle: true,
  };
  return {
    label: `${label}   · ${linked ? "Continue in linked session" : "Start with text handoff"}`, detail,
    hint: target === "claude" ? "Delivery requires the Turnweave SessionStart hook in Claude Code." :
      "Enter sends the lane's context to this agent and starts it.",
    noImport: source === "claude" && target === "codex",
  };
}

async function pickTarget(projectDir, pick, source, ref, state, noImport, item) {
  let lane;
  try { lane = planSessionLane(state, source, ref); }
  catch (error) {
    if (!error.expected) throw error;
    await pick({ step: 3, title: "Session unavailable", subtitle: ref.id, items: [], empty: error.message });
    return null;
  }
  const options = { ...lane, requiresExport: source === "grok" && ref.unified };
  // Local files can be checked without launching a CLI. Grok unified and
  // OpenCode export only on an explicit preview or a confirmed handoff.
  if (!lane.pendingTarget) {
    if (ref.transcriptPath && ["claude", "codex", "antigravity", "grok"].includes(source)) {
      item.sourceProblem = inspectSelection(source, ref, false).problem;
    }
    options.sourceProblem = item.sourceProblem;
  }
  if (source !== "claude" || lane.pendingTarget === "claude") options.claudeHooks = claudeHooks(projectDir);
  const canImport = source === "claude" && !lane.pendingTarget && !noImport && hasOfficialImport();
  const items = AGENT_IDS.map(target => destination(source, target, options, canImport));
  const choice = await pick({
    step: 3, title: "Continue with which agent?", subtitle: `${nameOf(source)}   · ${ref.id}`,
    items, index: AGENT_IDS.indexOf(lane.pendingTarget ?? source),
    toggle(i) {
      if (items[i].toggle) items[i] = destination(source, AGENT_IDS[i], options, canImport, !items[i].noImport);
    },
  });
  return choice === null ? null : { source, id: ref.id, target: AGENT_IDS[choice], lane, noImport: items[choice].noImport, pluginDir: items[choice].pluginDir };
}

async function chooseSession(projectDir, pick, { initial, noImport }) {
  let sourceIndex = initial ? SESSION_AGENTS.indexOf(initial) : 0;
  let source = initial;
  for (;;) {
    if (!source) {
      sourceIndex = await pick({
        step: 1, title: "Where did you start?", subtitle: projectDir, index: sourceIndex,
        items: SESSION_AGENTS.map(agent => ({ label: nameOf(agent), detail: "Browse sessions in this directory." })),
      });
      if (sourceIndex === null) return null;
      source = SESSION_AGENTS[sourceIndex];
    }
    let refs = [];
    let empty = `No saved ${nameOf(source)} sessions here. Check the directory above.`;
    try { refs = listSessions(projectDir, source); }
    catch (error) {
      if (!error.expected) throw error;
      empty = error.message;
    }
    const state = loadState(projectDir, { readOnly: true }) ?? defaultState(projectDir);
    const links = new Map(Object.entries(state.lanes).map(([name, lane]) => [lane.agents[source]?.id, name]));
    const items = refs.map(ref => sessionItem(ref, links.get(ref.id)));
    let index = 0;
    for (;;) {
      index = await pick({
        step: 2, title: `${nameOf(source)} sessions (${refs.length})`, subtitle: projectDir, items, index,
        empty, search: true, refresh: true, preview: i => preview(source, refs[i], items[i]),
      });
      if (index === REFRESH) break;
      if (index === null) { source = null; break; }
      const result = await pickTarget(projectDir, pick, source, refs[index], state, noImport, items[index]);
      if (result) return result;
    }
  }
}

function checkLaunch(target) {
  const cmd = adapterFor(target).startCommand().cmd;
  if (tryExec(cmd, ["--version"], { timeout: 7000 }) === null) {
    throw new TurnweaveError(`Cannot start ${nameOf(target)}. Check ${cmd} --version and run turnweave doctor.`);
  }
}

export async function sessionCommand(projectDir, argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, strict: true,
    options: { "no-import": { type: "boolean" } } });
  const [initial] = positionals;
  if (positionals.length > 1 || (positionals.length && !SESSION_AGENTS.includes(initial))) {
    throw new TurnweaveError(`Choose one source agent from ${SESSION_AGENTS.join(", ")}. Run turnweave session --help.`);
  }
  const choice = await withPicker(pick => chooseSession(projectDir, pick, { initial, noImport: values["no-import"] }));
  if (!choice) return 0;
  const { source, id, target, lane, noImport, pluginDir } = choice;
  const agentArgs = pluginDir ? ["--plugin-dir", pluginDir] : [];
  if (target === "claude" && (target !== source || lane.pendingTarget)) {
    const hooks = claudeHooks(projectDir);
    if (hooks.problem || hooks.pluginDir !== pluginDir) {
      throw new TurnweaveError(hooks.problem ?? "Claude hook configuration changed. Run turnweave session again.");
    }
  }
  // A file on PATH can still be a broken native installation. Check only the
  // chosen target, after leaving raw mode and before publishing any handoff.
  let sessionLane = lane;
  if (source === target || lane.pendingTarget === target) {
    checkLaunch(target);
    const ref = selectedProjectSession(projectDir, source, id);
    if ((ref.transcriptPath ?? null) !== lane.transcriptPath) {
      throw new TurnweaveError("The selected session moved. Run turnweave session again.");
    }
  } else {
    const linked = lane.original?.agents[target];
    if (linked?.id && SESSION_AGENTS.includes(target)) {
      const destination = selectedProjectSession(projectDir, target, linked.id);
      if (linked.transcriptPath && linked.transcriptPath !== destination.transcriptPath) {
        throw new TurnweaveError("The linked destination moved. Check turnweave status.");
      }
    }
    const result = handoff(projectDir, target, { from: source, session: id, noImport, sessionLane: lane, checkTarget: checkLaunch });
    log(result.message);
    sessionLane = result.sessionLane;
  }
  log(`Opening ${nameOf(target)} in lane ${lane.name}.`);
  return runLoop(projectDir, target, { lane: lane.name, sessionLane, agentArgs });
}
