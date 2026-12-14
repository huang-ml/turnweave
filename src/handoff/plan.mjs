import { adapterFor } from "../agents/index.mjs";
import { checkpointRel, checkpointReference, agentSlot, CHECKPOINT_KINDS } from "../state.mjs";
import { buildManifest } from "../audit.mjs";
import { gitDelta, planDelta, composeForRoad, budgetAfterTrailing, checkSummaryFits, summaryBudgetFor } from "../delta.mjs";
import { hookDeliveryEligible, deliverableBudget, HOOK_DELTA_BYTES, PROMPT_DELTA_BYTES } from "../delivery.mjs";
import { collectSources, discloseAuditLimits } from "./sources.mjs";
import { emptyConversationError } from "../sessions.mjs";

function splitNotes(s) {
  return String(s || "")
    .split(/;|\n/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** Preview and commit must reserve the same bytes for paths, audit and adoption notes. */
export function planHandoff(projectDir, s, {
  sourceId, target, adopted, importing, importNotice, context, requireSource, summary, decisions, nextNotes, now,
}) {
  const lane = s.activeLane;
  const sourceAdapter = adapterFor(sourceId);
  const targetSlot = agentSlot(s, target);
  const { streams, work, warnings, auditRefs, auditMarks, sourceStamps, messageCount, packed } =
    collectSources(projectDir, s, target, sourceId, {
      fresh: adopted && !importing, context, requireSource,
    });
  const git = gitDelta(projectDir, s.git.sha);
  const sections = {
    summary,
    importNotice,
    warnings,
    sources: streams.length ? streams : [{ id: sourceId, label: sourceAdapter.displayName, messages: [] }],
    decisions: splitNotes(decisions),
    work: [...work, ...git.lines],
    next: splitNotes(nextNotes),
  };
  // A zero delta is fine after delivery. A newly selected conversation made
  // entirely of protocol records cannot seed a fresh agent on its own.
  if (requireSource && !importing && !auditMarks[sourceId] && !messageCount && !work.length &&
      !context && !summary?.trim() && !sections.decisions.length && !sections.next.length) {
    throw emptyConversationError(sourceId);
  }

  const stem = `${now.replace(/[:.]/g, "-")}-${sourceId}-to-${target}`;
  const fullRel = checkpointRel(projectDir, lane, `${stem}${CHECKPOINT_KINDS.fullContext}`);
  const fullReference = checkpointReference(projectDir, fullRel);
  const firstSwitch = !targetSlot.id;
  const sourceRef = auditRefs[sourceId] ?? null;
  const via = hookDeliveryEligible(target, targetSlot) ? "hook" : "prompt";
  // Minus what delivery will add on the way out. The full context file always
  // exists, so `fit` will always append its pointer; composing to the road
  // itself means composing to a limit that is already spent.
  const roadBudget = deliverableBudget(
    via === "hook" ? HOOK_DELTA_BYTES : PROMPT_DELTA_BYTES,
    fullReference,
    sourceAdapter.displayName
  );
  const deltaRel = checkpointRel(projectDir, lane, `${stem}${CHECKPOINT_KINDS.delta}`);
  const manifest = buildManifest(projectDir, { source: sourceId, target, via, sources: auditRefs, sourceStamps }, auditMarks);
  discloseAuditLimits(manifest, warnings, packed);
  const auditRel = Object.keys(manifest.agents).length || manifest.readerErrors?.length
    ? checkpointRel(projectDir, lane, `${stem}${CHECKPOINT_KINDS.audit}`)
    : null;
  const auditReference = auditRel && checkpointReference(projectDir, auditRel);

  const trailingFor = (lost) => {
    let out = "";
    out +=
      `\n\nFull context checkpoint: ${fullReference}\n` +
      (warnings.length
        ? "This checkpoint contains only successfully extracted source content; the source limitations above also apply to it. "
        : importing
        ? "This file contains only the supplementary handoff. "
        : firstSwitch
        ? "This is the first switch, so the summary above is your entry point and the whole conversation to date is in that file. "
        : lost
          ? "What did not fit above is whole there. "
          : "Nothing above was left out, so it holds the same conversation in its original form. ") +
      "It is kept with this handoff's other checkpoints until they are pruned together.";
    if (context) {
      out += "\n\nProject references are snapshots. Respect the receiving agent's instructions, verify live files and consult the checkpoint for omitted references.";
    }
    if (adopted && (!sourceRef || sourceRef.transcriptPath)) {
      out += sourceRef?.transcriptPath
        ? `\n\nFull transcript of the adopted ${sourceAdapter.displayName} session: ${sourceRef.transcriptPath}` +
          "\nRead it if you need more detail than this bounded delta."
        : `\n\n[Turnweave warning] The adopted ${sourceAdapter.displayName} session's history could not be read, ` +
          "so this delta carries git and decision truth only. Ask the user to fill in anything that seems missing.";
    }
    if (auditRel) {
      out += `\n\nAudit of what was actually run is at ${auditReference}, or run: turnweave inspect`;
    }
    return out;
  };

  const { effective } = budgetAfterTrailing(roadBudget, trailingFor);
  const summaryBudget = summaryBudgetFor(sections, effective);
  checkSummaryFits(summary, summaryBudget);
  sections.summaryBudget = summaryBudget;
  const delta = composeForRoad(sections, roadBudget, trailingFor);
  const inline = new Set(context ? planDelta(sections, effective).flatMap(part => part.kept.map(m => m.file).filter(Boolean)) : []);
  return {
    inline, snapshot: context?.snapshot, stem, deltaRel, fullRel, auditRel, manifest, via, delta, sections, messageCount, packed,
    otherSources: streams.filter(stream => stream.id !== sourceId).map(stream => stream.label),
  };
}
