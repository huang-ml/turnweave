import path from "node:path";
import { createRequire } from "node:module";
import { checkedPath, inside, listFiles, portable, problem } from "./files.mjs";

const require = createRequire(import.meta.url);
export const agents = {
  claude: { docs: ["CLAUDE.md", ".claude/CLAUDE.md"], rules: ".claude/rules", skills: [".claude/skills"], mcp: [".mcp.json"] },
  codex: { docs: ["AGENTS.override.md", "AGENTS.md"], skills: [".agents/skills"], mcp: [".codex/config.toml"] },
  grok: { docs: ["AGENTS.md", "GROK.md"], skills: [".grok/skills", ".agents/skills"], mcp: [".grok/config.toml"] },
  antigravity: { docs: ["AGENTS.md", "GEMINI.md"], rules: ".agents/rules", skills: [".agents/skills", ".agent/skills"], mcp: [".gemini/settings.json", ".agents/mcp_config.json"] },
  opencode: { docs: ["AGENTS.md", "CLAUDE.md"], skills: [".opencode/skills", ".agents/skills", ".claude/skills"], mcp: ["opencode.json", "opencode.jsonc"] },
};

export function layout(agent) {
  if (!Object.hasOwn(agents, agent)) throw problem("Choose claude, codex, grok, antigravity or opencode for project context.");
  return agents[agent];
}

export function scopeFor({ root, cwd }, paths = []) {
  if (paths.length > 64) throw problem("Use at most 64 project paths per handoff.");
  const dirs = new Set();
  function add(dir) {
    const chain = [];
    while (dir !== root) {
      if (!inside(root, dir) || chain.length >= 32) throw problem("Path exceeds the project boundary or depth limit.");
      chain.unshift(dir);
      dir = path.dirname(dir);
    }
    for (const base of [root, ...chain]) dirs.add(portable(path.relative(root, base)));
  }
  add(cwd);
  for (const file of paths) {
    if (file.length > 1024) throw problem("Project path is too long.");
    checkedPath(root, file, { missing: true });
    add(path.dirname(path.join(root, file)));
  }
  return { dirs: [...dirs].sort((a, b) => a.length - b.length || a.localeCompare(b)), paths };
}

export function frontmatter(text) {
  if (!/^---[ \t]*\r?\n/.test(text)) return { fields: {}, body: text };
  const header = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!header || header[1].length > 8192) throw problem("Invalid or oversized Markdown frontmatter.");
  try {
    const fields = require("yaml").parse(header[1], { maxAliasCount: 0, logLevel: "silent" }) ?? {};
    if (typeof fields !== "object" || Array.isArray(fields)) throw new Error();
    return { fields, body: text.slice(header[0].length) };
  } catch { throw problem("Could not parse Markdown frontmatter."); }
}

function applies(agent, fields, base, paths) {
  if (agent === "antigravity" && fields.trigger !== "always_on") {
    if (fields.trigger !== "glob") return false;
  }
  const patterns = agent === "claude" ? fields.paths : fields.globs;
  if (patterns === undefined) return agent === "claude" || fields.trigger === "always_on";
  const globs = Array.isArray(patterns) ? patterns : [patterns];
  if (!globs.length || globs.length > 64 || globs.some(g => typeof g !== "string" ||
      !g || g.length > 512 || g.startsWith("!") || g.includes("..") || g.includes("\\"))) {
    throw problem("Use a short list of relative glob patterns in scoped rules.");
  }
  const match = require("picomatch")(globs, { dot: true, noext: true, nonegate: true, regex: false });
  return paths.some(file => (!base || file.startsWith(base + "/")) && match(file.slice(base ? base.length + 1 : 0)));
}

// Resolve only in-repository Markdown imports from prose. Never interpret commands,
// read arbitrary file types, or expand a second project's settings or private files.
function imports(text) {
  const links = [];
  let fence;
  for (const line of text.split(/\r?\n/)) {
    const marker = /^\s*([~\x60]{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker[0];
      else if (marker[0] === fence) fence = null;
      continue;
    }
    if (fence || /^    /.test(line)) continue;
    const prose = line.replace(/\x60+[^\x60]*\x60+/g, "");
    for (const m of prose.matchAll(/(?:^|\s)@((?:\\ |[^\s\x60])+?\.md)(?=$|[\s,.;)])/gi)) {
      links.push(m[1].replaceAll("\\ ", " "));
      if (links.length > 64) throw problem("Too many Markdown imports in a single file.");
    }
  }
  return links;
}

export function instructions({ root, read, scope, agent, includeLocal, warnings }) {
  const profile = layout(agent);
  const selected = new Map(), deferred = [];
  function add(relative, kind, text, depth = 0) {
    if (selected.has(relative) || !text?.trim()) return;
    selected.set(relative, { path: relative, kind, text });
    if (agent !== "claude" || kind === "rule") return;
    for (const ref of imports(text)) {
      const dest = path.resolve(root, path.dirname(relative), ref);
      const file = portable(path.relative(root, dest));
      if (depth >= 4 || path.isAbsolute(ref) || !inside(root, dest) || ref.startsWith("~") ||
          file.split("/").some(part => part.startsWith(".") && part !== ".claude") ||
          /(^|\/)\.claude\/(skills|rules|agents|commands)\//i.test(file) ||
          (!includeLocal && /\.local\.md$/i.test(file))) {
        warnings.add("An import outside the supported Markdown scope was skipped.");
        continue;
      }
      const content = read(file);
      if (content == null) warnings.add("A Markdown import could not be found.");
      else add(file, "import", content, depth + 1);
    }
  }
  for (const base of scope.dirs) {
    const at = file => path.posix.join(base, file);
    for (const name of profile.docs) {
      const file = at(name);
      const text = read(file);
      if (!text?.trim()) continue;
      add(file, "instruction", text);
      if (agent === "codex" || agent === "opencode") break;
    }
    if (agent === "claude") {
      if (includeLocal) add(at("CLAUDE.local.md"), "local", read(at("CLAUDE.local.md")));
      if (checkedPath(root, at("CLAUDE.local.md"), { missing: true }) && !includeLocal) {
        deferred.push({ path: at("CLAUDE.local.md"), reason: "requires --include-local" });
      }
    }
    if (!profile.rules) continue;
    for (const file of listFiles(root, at(profile.rules), f => /\.md$/i.test(f))) {
      const { fields, body } = frontmatter(read(file));
      if (applies(agent, fields, base, scope.paths)) add(file, "rule", body);
      else deferred.push({ path: file, reason: "conditional rule outside the requested scope" });
    }
  }
  if (agent === "claude" && ![...selected.values()].some(e => ["instruction","local"].includes(e.kind))) {
    for (const dir of scope.dirs) {
      const file = path.posix.join(dir, "AGENTS.md");
      add(file, "shared", read(file));
    }
  }
  return { selected: [...selected.values()], deferred };
}
