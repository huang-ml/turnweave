import fs from "node:fs";
import { checkpointsDir, loadState } from "./state.mjs";
import { uniqueProjectSession } from "./discover.mjs";
import { adapterFor, AGENT_IDS } from "./agents/index.mjs";
import { inspectClaudeConversation } from "./delta.mjs";
import { TurnweaveError } from "./util.mjs";

export const SESSION_AGENTS = AGENT_IDS.filter(id => adapterFor(id).listProjectSessions);

/** Only expose a fixed category to the listing, never prompts or parser errors. */
export function claudeSessionStatus(ref) {
  try {
    const { hasText, reason } = inspectClaudeConversation(ref.transcriptPath);
    return hasText ? "has-text" : reason;
  } catch (error) {
    return error.code === "TURNWEAVE_TRANSCRIPT_TOO_LARGE" ? "too-large" : "unreadable";
  }
}

export function emptyConversationHint(reason) {
  switch (reason) {
    case "clear": return "Found /clear. Choose an earlier session for that task.";
    case "commands": return "Local commands found. Choose a session with a prompt.";
    case "protocol": return "Only setup or handoff text. Send a new message first.";
    case "non-text": return "Non-text records found. Send a text message first.";
    default: return "Resume the session and send a message, or choose another.";
  }
}

export function emptyConversationError(agent, reason) {
  const label = adapterFor(agent).displayName;
  const command = `turnweave session ${agent}`;
  return new TurnweaveError(
    `No conversation text in this ${label} session. ` +
    emptyConversationHint(reason) + ` Run ${command} and press p to preview a session.`,
    { code: "TURNWEAVE_EMPTY_CONVERSATION", nextCommand: command }
  );
}

const validId = id => typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id);

function timestamp(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

// Some native indexes omit a new conversation until its second prompt.
// Offer linked IDs lazily so the adapter can check additional evidence.
function linkedSessions(projectDir, agent, wanted) {
  const state = loadState(projectDir, { readOnly: true });
  const linked = [];
  for (const [name, lane] of Object.entries(state?.lanes ?? {})) {
    const slot = lane.agents[agent];
    if (!validId(slot?.id) || (wanted && slot.id !== wanted) || lane.worktree) continue;
    linked.push({ id: slot.id, transcriptPath: slot.transcriptPath, checkpoints: checkpointsDir(projectDir, name) });
  }
  return linked;
}

// Adapters verify the project. Never build a path or a resume command from a
// typed ID. The picker and the non-interactive commands use this same index.
export function listSessions(projectDir, agent, wanted = null) {
  if (!SESSION_AGENTS.includes(agent)) throw new TurnweaveError("This agent cannot list project sessions.");
  const rows = adapterFor(agent).listProjectSessions(projectDir, wanted, () => linkedSessions(projectDir, agent, wanted));
  const matches = [];
  for (const ref of rows) {
    if (!validId(ref.id) || (wanted !== null && wanted !== ref.id)) continue;
    if (ref.transcriptPath && !fs.lstatSync(ref.transcriptPath, { throwIfNoEntry: false })?.isFile()) continue;
    matches.push({ ...ref, updatedAt: timestamp(ref.updatedAt) });
  }
  return matches.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") || a.id.localeCompare(b.id));
}

export function selectedProjectSession(projectDir, agent, id) {
  if (!validId(id)) throw new TurnweaveError("Use a full session ID from 'turnweave sessions <agent>'.");
  return uniqueProjectSession(listSessions(projectDir, agent, id), agent);
}
