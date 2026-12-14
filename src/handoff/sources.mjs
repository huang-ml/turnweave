import { isDeepStrictEqual } from "node:util";
import { agentSlot, knownMark } from "../state.mjs";
import { adapterFor, AGENT_IDS } from "../agents/index.mjs";
import { AdapterResultError } from "../adapter-contract.mjs";
import { TurnweaveError, debugLog, transcriptStamp } from "../util.mjs";

function readHandoffSource(adapter, projectDir, slot, since, warnings) {
  const unavailable = () => {
    warnings.push(`${adapter.displayName}: source could not be read reliably. Its conversation is not included and its delivery watermark was not advanced.`);
    return null;
  };
  try {
    let ref = adapter.hydrate(projectDir, slot);
    if (!ref) return unavailable();
    const before = transcriptStamp(ref);
    // Anything arriving during extraction may be repeated, never acknowledged
    // by a mark taken after the content it was supposed to describe.
    if (adapter.snapshotSource) {
      ref = adapter.snapshotSource(ref);
      if (!ref) return unavailable();
    }
    const mark = adapter.currentMark(ref);
    const probe = adapter.parseProbe(ref);
    if (!["readable", "partial"].includes(probe.status)) return unavailable();
    const activity = adapter.activitySince(ref, since);
    if (activity.sourceRewritten) warnings.push(`${adapter.displayName}: previously marked conversation changed. The current readable conversation is replayed and may repeat earlier context.`);
    // This detects ordinary rewrites/appends across these reads, not an atomic
    // vendor snapshot. Conservatively repeat changed sources on the next handoff.
    const unchanged = isDeepStrictEqual(before, transcriptStamp(ref));
    const complete = unchanged && probe.status === "readable" && activity.sourceComplete !== false;
    if (!complete) warnings.push(`${adapter.displayName}: source was only partially readable. Readable messages are included, but its delivery watermark was not advanced.`);
    return { ref, activity, mark, complete, stamp: before };
  } catch (error) {
    if (error instanceof AdapterResultError || error.code === "TURNWEAVE_TRANSCRIPT_TOO_LARGE") throw error;
    debugLog("handoff.source.unavailable", { agent: adapter.id, code: error.code, causeCode: error.cause?.code });
    return unavailable();
  }
}

export function collectSources(projectDir, s, target, sourceId, { fresh, context, requireSource }) {
  // Gather from EVERY agent the target has not caught up with, not only from the
  // one handing off. Without this a chain loses history at each hop: what Claude
  // told Grok never reaches Codex, because Grok's own stream is all that travels.
  const packed = {};
  // Kept so the manifest can be built from exactly the same sessions and marks
  // the delta was gathered from, rather than resolving them a second time and
  // risking a different answer.
  const auditRefs = {};
  const auditMarks = {};
  const sourceStamps = {};
  const streams = [];
  const work = [];
  const warnings = [];
  let messageCount = 0;
  for (const otherId of AGENT_IDS) {
    if (otherId === target) continue;
    const slot = agentSlot(s, otherId);
    if (!slot.id) continue;
    const adapter = adapterFor(otherId);
    // Even a newly adopted session has a delivered prefix after native import.
    // Keep any rows appended while the helper was running.
    const since = otherId === sourceId && fresh ? null : knownMark(s, target, otherId);
    const read = readHandoffSource(adapter, projectDir, slot, since, warnings);
    if (!read) {
      if (otherId === sourceId && requireSource) {
        throw new TurnweaveError("Cannot read the requested source conversation. Check the transcript before retrying.");
      }
      continue;
    }
    const { ref, activity, mark, complete } = read;
    if (ref.transcriptOnly) warnings.push(`${adapter.displayName}: exported conversation text only. Tool events and file changes are unavailable.`);
    auditRefs[otherId] = ref;
    sourceStamps[otherId] = read.stamp;
    auditMarks[otherId] = since;
    if (complete) packed[otherId] = mark;
    if (!activity.messages.length && !activity.patchedFiles.length) continue;
    streams.push({ id: otherId, label: adapter.displayName, messages: activity.messages });
    messageCount += activity.messages.length;
    work.push(...activity.patchedFiles.map((f) => `Modified via ${adapter.displayName}: ${f}`));
  }
  // Memory is an explicit snapshot. It has no transcript cursor and participates
  // in the same prompt budget and checkpoint retention as other source text.
  if (context) streams.push(...context.streams);
  return { streams, work, warnings, auditRefs, auditMarks, sourceStamps, messageCount, packed };
}

export function auditErrorsByAgent(readerErrors = []) {
  const errors = new Map();
  for (const error of readerErrors) {
    const previous = errors.get(error.agent);
    if (!previous || (!previous.code && error.code) || error.code === "TURNWEAVE_SOURCE_CHANGED") {
      errors.set(error.agent, error);
    }
  }
  return errors;
}

export function discloseAuditLimits(manifest, warnings, packed = {}) {
  const errors = auditErrorsByAgent(manifest.readerErrors ?? []);
  for (const [agent, error] of errors) {
    delete packed[agent];
    const code = error.code ? ` (${error.code})` : "";
    warnings.push(`${adapterFor(agent).displayName}: audit evidence is incomplete or changed during collection${code}. Its delivery watermark was not advanced.`);
  }
}
