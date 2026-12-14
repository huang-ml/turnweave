import { digest, problem, textReader, workspace, MAX_FILES, MAX_TOTAL } from "./files.mjs";
import { scopeFor, instructions, layout } from "./instructions.mjs";
import { inventory, compare, skillText } from "./compatibility.mjs";
import { projectMemory } from "./memory.mjs";

export function environment(projectDir, agent, options = {}) {
  layout(agent);
  const location = workspace(projectDir);
  return { ...location, agent, scope: scopeFor(location, options.paths), includeLocal: options.includeLocal,
    read: textReader(location.root), warnings: new Set() };
}

function metadata({ kind, path, text }) {
  return { kind, path, bytes: Buffer.byteLength(text), hash: digest(text) };
}

export function differences(before, after) {
  const left = new Map(before.map(f => [f.path, f.hash]));
  const right = new Map(after.map(f => [f.path, f.hash]));
  return {
    added: [...right.keys()].filter(k => !left.has(k)),
    removed: [...left.keys()].filter(k => !right.has(k)),
    changed: [...left.keys()].filter(k => right.has(k) && left.get(k) !== right.get(k)),
    common: [...left.keys()].filter(k => left.get(k) === right.get(k)),
  };
}

export function validateOptions(options) {
  const { includeProject, includeLocal, paths, contextFiles, memoryDir, fullMemory, memoryNotes, includeMemory, budget } = options;
  if ((includeLocal || paths?.length || contextFiles?.length) && !includeProject) throw problem("Select --include-project for path, file or local instructions.");
  if ((fullMemory || memoryNotes?.length || memoryDir != null) && !includeMemory) throw problem("Select --include-memory before adding memory options.");
  if (memoryDir != null && !memoryDir.trim()) throw problem("Expected a memory directory.");
  if (budget !== undefined && (!Number.isInteger(budget) || budget < 256 || budget > 131071)) throw problem("Use a project context budget between 256 and 131071 bytes.");
}

export function collectContext(projectDir, from, target, options = {}, inspect = false) {
  validateOptions(options);
  const { includeProject, includeMcp, includeMemory, skills = [], contextFiles = [], budget, contextHash } = options;
  if (!includeProject && !includeMemory && !includeMcp && !skills.length && !inspect) {
    if (contextHash || budget !== undefined) throw problem("Select context to apply a budget or a review hash.");
    return null;
  }
  if (!from) throw problem("Choose --from when including project context.");
  if (includeMemory && from !== "claude") throw problem("Use --include-memory with --from claude.");
  const env = environment(projectDir, from, options);
  const { selected, deferred } = includeProject ? instructions(env) : { selected: [], deferred: [] };
  const files = new Set(contextFiles);
  if (contextFiles.some(p => !selected.some(f => f.path === p))) throw problem("Requested context file is unavailable or outside the selected scope.");
  const docs = selected.filter(f => !files.size || files.has(f.path));
  const source = inspect || includeMcp || skills.length ? inventory(env) : null;
  for (const name of new Set(skills)) docs.push(skillText(env.read, source, name));
  if (includeMcp && source.servers.length) {
    docs.push({ kind: "mcp", path: "MCP server names", text: source.servers.join(", ") });
  }
  const memory = includeMemory ? projectMemory(projectDir, options) : null;
  if (memory?.limited) env.warnings.add("Memory uses the first 200 lines or 25 KiB. Use --full-memory only after reviewing the index.");
  const entries = [...docs, ...(memory?.entries ?? []).map(({ name, text }) => ({ kind: "memory", path: "memory/" + name, text }))];
  const records = entries.map(metadata);
  const bytes = records.reduce((n, file) => n + file.bytes, 0);
  if (records.length > MAX_FILES || bytes > MAX_TOTAL) throw problem("Combined context exceeds 256 files or 2 MiB.");
  if (!records.length && !inspect) throw problem("No matching context. Review available files with turnweave context scan.");
  const hash = digest(JSON.stringify({ from, target, records, budget }));
  if (contextHash !== undefined && contextHash !== hash) throw problem("The selected context or route changed. Review a fresh preview.");
  const snapshot = { from, target, hash, bytes, files: records };
  const result = { ...snapshot, deferred, ...(source ?? {}), warnings: [...env.warnings],
    ...(memory && { memory: { origin: memory.origin, limited: memory.limited } }) };
  if (inspect && target) {
    const dest = environment(projectDir, target, { paths: options.paths });
    const targetFiles = includeProject ? instructions(dest).selected.map(metadata) : [];
    result.compatibility = { ...compare(source, inventory(dest)), instructions: differences(targetFiles, selected.map(metadata)) };
    result.warnings.push(...dest.warnings);
  }
  if (inspect) return { ...result, ...(options.showContent ? { contents: entries } : {}) };
  const streams = [];
  if (docs.length) streams.push({ id: from, label: "Project references", reference: true,
    messages: docs.map(({ path, text }) => ({ role: "assistant", file: path, text: "Project reference [" + path + "]\n" + text })) });
  if (memory) streams.push({ ...memory, reference: true, messages: memory.messages.map((m, i) => ({ ...m, file: "memory/" + memory.entries[i].name })) });
  if (budget) for (const stream of streams) stream.limit = Math.floor(budget / streams.length);
  return { snapshot, streams, warnings: result.warnings, deferred, memory: result.memory };
}

export function contextLines(context, inline) {
  if (!context) return [];
  const { hash, bytes, files } = context.snapshot;
  return [
    "  Selected context (" + bytes + " bytes). Review hash " + hash,
    ...files.map(file => "  " + (inline.has(file.path) ? "Inline" : "Checkpoint only") + " · " + file.path + " (" + file.bytes + " bytes)"),
    ...context.deferred.map(file => "  Deferred · " + file.path + " (" + file.reason + ")"),
    ...context.warnings.map(msg => "  " + msg),
  ];
}
