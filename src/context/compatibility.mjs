import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { checkedPath, digest, listFiles, problem } from "./files.mjs";
import { layout, frontmatter } from "./instructions.mjs";

const require = createRequire(import.meta.url);
const validName = name => typeof name === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(name);

function serverNames(file, text) {
  let config;
  if (file.endsWith(".toml")) config = require("smol-toml").parse(text);
  else {
    const errors = [];
    config = require("jsonc-parser").parse(text, errors, { allowTrailingComma: true });
    if (errors.length) throw new Error();
  }
  const servers = config?.mcpServers ?? config?.mcp_servers ?? config?.mcp ?? {};
  if (Array.isArray(servers) || !servers || typeof servers !== "object") throw new Error();
  const names = Object.keys(servers);
  if (names.length > 256 || names.some(name => !validName(name))) throw new Error();
  return names.filter(name => servers[name]?.enabled !== false && servers[name]?.disabled !== true);
}

export function inventory({ agent, root, read, scope, warnings }) {
  const profile = layout(agent);
  const skills = new Map(), servers = new Set(), manual = [];
  for (const base of scope.dirs) {
    for (const folder of profile.skills) {
      const directory = path.posix.join(base, folder);
      for (const file of listFiles(root, directory, f => f.endsWith("/SKILL.md"), 1)) {
        const name = path.posix.basename(path.posix.dirname(file));
        if (!validName(name) || file !== directory + "/" + name + "/SKILL.md") continue;
        const hash = digest(read(file));
        const earlier = skills.get(name);
        if (earlier && earlier.hash !== hash) {
          warnings.add("Multiple versions of the same skill were found. Resolve the conflict before sharing it.");
          skills.set(name, { name, conflict: true });
        } else if (!earlier) skills.set(name, { name, path: file, hash });
      }
    }
    if (agent === "claude") {
      for (const dir of [".claude/commands", ".claude/agents"]) {
        manual.push(...listFiles(root, path.posix.join(base, dir), f => /\.md$/i.test(f)));
      }
    }
  }
  for (const file of profile.mcp) {
    try {
      const text = read(file);
      if (text != null) for (const name of serverNames(file, text)) servers.add(name);
    } catch { warnings.add("Cannot determine MCP server names from " + file + ". Verify configuration manually."); }
  }
  return { skills: [...skills.values()], servers: [...servers].sort(), manual };
}

export function skillText(read, inventory, name) {
  const entry = inventory.skills.find(s => s.name === name);
  if (!entry || entry.conflict) throw problem("Select one unambiguous project skill from context scan.");
  const { fields, body } = frontmatter(read(entry.path));
  if (!body.trim()) throw problem("The selected skill is empty.");
  const description = typeof fields.description === "string" ? fields.description.trim() : "";
  return { path: entry.path, kind: "skill", name, description, text: body };
}

export function compare(source, target) {
  const skills = source.skills.map(({ name, hash, conflict }) => {
    const other = target.skills.find(s => s.name === name);
    return { name, status: conflict || other?.conflict ? "conflict" : !other ? "missing" : other.hash === hash ? "shared" : "different" };
  });
  return { skills, missingMcp: source.servers.filter(n => !target.servers.includes(n)),
    commonMcp: source.servers.filter(n => target.servers.includes(n)),
    targetOnlyMcp: target.servers.filter(n => !source.servers.includes(n)) };
}

// Installation is a separate, explicit operation. Only a reviewed Markdown
// body plus portable name/description fields can leave the source folder.
export function syncSkill(env, target, name, apply) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 64) throw problem("Select a lowercase, hyphenated skill name.");
  const source = inventory(env);
  const other = inventory({ ...env, agent: target });
  const skill = skillText(env.read, source, name);
  if (other.skills.some(s => s.name === name)) throw problem("The target already discovers a skill with this name. No files changed.");
  if (!skill.description || skill.description.length > 1024) throw problem("A portable skill needs a description of 1–1024 characters.");
  const dir = layout(target).skills[0];
  const relative = dir + "/" + name + "/SKILL.md";
  const content = "---\nname: " + name + "\ndescription: " + JSON.stringify(skill.description) + "\n---\n" + skill.text;
  const hash = digest(content);
  if (apply) {
    let current = env.root;
    for (const segment of [ ...dir.split("/"), name ]) {
      current = path.join(current, segment);
      try { fs.mkdirSync(current, { mode: 0o700 }); } catch (e) { if (e.code !== "EEXIST") throw e; }
      if (fs.realpathSync(current) !== current || !fs.lstatSync(current).isDirectory()) throw problem("Invalid skill destination.");
    }
    fs.writeFileSync(path.join(current, "SKILL.md"), content, { flag: "wx", mode: 0o600 });
  }
  return { from: skill.path, to: relative, hash, applied: apply, content,
    note: "Markdown only. Review referenced scripts and tool requirements separately. No MCP commands, hooks or permissions are installed." };
}
