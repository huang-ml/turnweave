import { parseArgs } from "./options.mjs";
import { log } from "../util.mjs";
import { loadState } from "../state.mjs";
import { assertHandoffWorkspace } from "../handoff/selection.mjs";
import { agents } from "../context/instructions.mjs";
import { problem } from "../context/files.mjs";
import { collectContext, differences, environment } from "../context/index.mjs";
import { syncSkill } from "../context/compatibility.mjs";

const repeat = { type: "string", multiple: true };
const toggle = { type: "boolean" };
export const contextFlags = {
  "include-local": toggle, "include-memory": toggle, "full-memory": toggle, "memory-dir": { type: "string" },
  "memory-note": repeat, "include-skill": repeat, "include-mcp": toggle, "context-file": repeat,
  path: repeat, "show-content": toggle, "context-budget": { type: "string" },
};

export function contextOptions(values) {
  return {
    includeProject: values["include-project"], includeLocal: values["include-local"],
    includeMemory: values["include-memory"], fullMemory: values["full-memory"],
    memoryDir: values["memory-dir"], memoryNotes: values["memory-note"],
    skills: values["include-skill"], includeMcp: values["include-mcp"], paths: values.path,
    contextFiles: values["context-file"], contextHash: values["context-hash"],
    budget: values["context-budget"] === undefined ? undefined : Number(values["context-budget"]),
    showContent: values["show-content"],
  };
}

function describe(report) {
  const list = items => items?.length ? items.join(", ") : "none";
  const lines = [report.from + (report.target ? " → " + report.target : "") + " · " + report.bytes + " bytes",
    ...report.files.map(f => "  " + f.kind + " · " + f.path + " (" + f.bytes + " bytes)"),
    ...report.deferred.map(f => "  Deferred · " + f.path + " (" + f.reason + ")"),
    "  Skills · " + list(report.skills.map(s => s.name + (s.conflict ? " (conflict)" : ""))),
    "  Project MCP declarations · " + list(report.servers), "  Manual review · " + list(report.manual)];
  if (report.memory) lines.push("  Memory · " + report.memory.origin + (report.memory.limited ? " (startup limit)" : ""));
  if (report.compatibility) {
    const c = report.compatibility;
    lines.push("  Source-only instructions · " + list(c.instructions.added), "  Target-only instructions · " + list(c.instructions.removed),
      "  Shared instructions · " + list(c.instructions.common),
      "  Skills at target · " + list(c.skills.map(s => s.name + " (" + s.status + ")")),
      "  Missing project MCP names · " + list(c.missingMcp), "  Shared MCP names · " + list(c.commonMcp),
      "  Target-only MCP names · " + list(c.targetOnlyMcp),
      "  Check tool availability and permissions separately. Hooks, credentials and plugins remain agent-specific.");
  }
  if (report.prepared) for (const kind of ["added", "removed", "changed", "common"]) {
    lines.push("  " + kind + " since preparation · " + list(report.prepared[kind]));
  }
  lines.push(...report.warnings.map(w => "  Warning · " + w), "  Review hash · " + report.hash);
  for (const f of report.contents ?? []) lines.push("\n" + f.path, f.text);
  return lines.join("\n");
}

export function contextCommand(projectDir, argv) {
  const [cmd, ...args] = argv;
  const usage = "Usage: turnweave context scan [agent] | inspect <agent> [target] | diff <from> <to> | sync <from> <to> --skill <name> [--apply]";
  if (!["scan", "inspect", "diff", "sync"].includes(cmd)) throw problem(usage);
  const { positionals, values } = parseArgs({ args, allowPositionals: true, strict: true, options: cmd === "sync"
    ? { skill: { type: "string" }, apply: toggle, json: toggle, "show-content": toggle }
    : { ...contextFlags, json: toggle, prepared: toggle, "no-project": toggle } });
  const [from, target] = positionals;
  if (positionals.length > (cmd === "scan" ? 1 : 2) || (cmd !== "scan" && !from) ||
      (["diff", "sync"].includes(cmd) && !target) || (target && target === from)) throw problem(usage);
  if (cmd === "sync") {
    if (!values.skill) throw problem(usage);
    const result = syncSkill(environment(projectDir, from), target, values.skill, values.apply ?? false);
    if (!values["show-content"]) delete result.content;
    return log(values.json ? JSON.stringify(result, null, 2) : [
      (result.applied ? "Installed " : "Would install ") + result.from + " → " + result.to,
      result.note, result.content, result.applied ? null : "Use --show-content to review and --apply to install.",
    ].filter(Boolean).join("\n"));
  }
  if (cmd === "scan" && values["show-content"]) throw problem("Use context inspect --show-content to read selected text.");
  if (values.prepared && cmd !== "diff") throw problem("Use context diff <from> <to> --prepared.");
  if (!from && Object.keys(values).some(k => k !== "json")) throw problem("Choose an agent before selecting context options.");
  const options = { ...contextOptions(values), includeProject: !values["no-project"] };
  const reports = (from ? [from] : Object.keys(agents)).map(agent => collectContext(projectDir, agent, target, options, true));
  if (values.prepared) {
    const lane = assertHandoffWorkspace(projectDir);
    const prior = loadState(projectDir, { readOnly: true })?.lanes[lane]?.lastContext;
    if (prior?.from !== from || prior.target !== target) throw problem("No previous context snapshot for this route on the current lane.");
    reports[0].prepared = differences(prior.files, reports[0].files);
  }
  log(values.json ? JSON.stringify(from ? reports[0] : reports, null, 2) : reports.map(describe).join("\n\n"));
}
