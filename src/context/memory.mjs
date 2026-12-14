import fs from "node:fs";
import path from "node:path";
import { CLAUDE_DIR, HOME, claudeProjectSlug, sliceUtf8Start, TurnweaveError, tryExec } from "../util.mjs";
import { checkedPath, inside, MAX_TOTAL, readText, workspace } from "./files.mjs";

function primaryRoot(root) {
  if (!fs.lstatSync(path.join(root, ".git"), { throwIfNoEntry: false })?.isFile()) return root;
  const list = tryExec("git", ["worktree", "list", "--porcelain", "-z"], { cwd: root, timeout: 3000 });
  const trees = list?.split("\0").filter(line => line.startsWith("worktree ")).map(line => line.slice(9));
  if (!trees?.includes(root)) return root;
  return fs.realpathSync(trees[0]);
}

function configuredDirectory(root) {
  for (const [base, name, local] of [[root, ".claude/settings.local.json", true], [CLAUDE_DIR, "settings.json", false]]) {
    if (!fs.existsSync(base)) continue;
    const file = checkedPath(fs.realpathSync(base), name, { missing: true });
    if (!file) continue;
    const value = JSON.parse(readText(file))?.autoMemoryDirectory;
    if (value == null) continue;
    if (typeof value !== "string" || !value.trim()) throw new Error("Invalid memory directory");
    const dir = value.startsWith("~/") ? path.resolve(HOME, value.slice(2)) : path.resolve(root, value);
    // A checked-out project cannot redirect a read into another project or home.
    if (local && !inside(root, dir)) throw new Error("External local directory needs --memory-dir");
    return dir;
  }
  return null;
}

function memoryDirectory(projectDir, override) {
  const { cwd, root } = workspace(projectDir);
  const custom = override ? path.resolve(cwd, override) : configuredDirectory(root);
  if (custom) {
    const real = fs.realpathSync(custom);
    if (custom !== real || !fs.statSync(real).isDirectory()) throw new Error("Linked memory directory");
    return { dir: real, origin: override ? "explicit" : "configured" };
  }
  const config = fs.realpathSync(CLAUDE_DIR);
  const name = process.env.CLAUDE_CODE_PROJECT_DIR_NAME;
  if (name && !/^[\w.-]+$/.test(name)) throw new Error("Invalid configured project name");
  const projects = name ? [name] : [...new Set([primaryRoot(root), root, cwd].map(claudeProjectSlug))];
  for (const project of projects) {
    const dir = checkedPath(config, "projects/" + project + "/memory", { missing: true });
    if (dir && fs.lstatSync(path.join(dir, "MEMORY.md"), { throwIfNoEntry: false })) {
      return { dir, origin: name ? "named project" : project === claudeProjectSlug(cwd) ? "current directory" : "shared repository" };
    }
  }
  throw new Error("Missing index");
}

export function projectMemory(projectDir, { memoryDir, memoryNotes = [], fullMemory = false } = {}) {
  try {
    const { dir, origin } = memoryDirectory(projectDir, memoryDir);
    const index = readText(checkedPath(dir, "MEMORY.md"), MAX_TOTAL);
    if (!index.trim() || memoryNotes.length > 32) throw new Error("Invalid index or note count");
    const text = fullMemory ? index : sliceUtf8Start(index, 25 * 1024).split(/(?<=\n)/, 200).join("");
    const entries = [{ name: "MEMORY.md", text }];
    let total = Buffer.byteLength(text);
    for (const name of new Set(memoryNotes)) {
      if (!/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*\.md$/iu.test(name) || /^memory\.md$/i.test(name)) {
        throw new Error("Invalid memory note name");
      }
      const note = readText(checkedPath(dir, name));
      total += Buffer.byteLength(note);
      if (!note.trim() || total > MAX_TOTAL) throw new Error("Invalid memory note");
      entries.push({ name, text: note });
    }
    return { id: "claude", label: "Claude Code project memory (MEMORY.md)", origin,
      limited: text !== index, entries, messages: entries.map(({ name, text }) =>
        ({ role: "assistant", text: name === "MEMORY.md" ? text : "Memory note " + name + "\n" + text })) };
  } catch (cause) {
    throw new TurnweaveError("Could not read Claude's project memory. Check memory/MEMORY.md, selected notes and settings. Use --memory-dir for a trusted external directory or omit --include-memory.", {
      code: "TURNWEAVE_MEMORY_UNAVAILABLE", cause,
    });
  }
}
