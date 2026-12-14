import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { readOwnedFile, TurnweaveError } from "../util.mjs";

export const digest = value => createHash("sha256").update(value).digest("hex");
export const portable = value => value.split(path.sep).join("/");
export const problem = message => new TurnweaveError(message, { code: "TURNWEAVE_CONTEXT_INVALID" });
export const MAX_FILE = 256 * 1024;
export const MAX_TOTAL = 2 * 1024 * 1024;
export const MAX_FILES = 256;

export function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

export function workspace(projectDir) {
  const cwd = fs.realpathSync(projectDir);
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    const marker = fs.lstatSync(path.join(dir, ".git"), { throwIfNoEntry: false });
    if (marker?.isDirectory() || marker?.isFile()) return { cwd, root: dir };
    if (dir === path.dirname(dir)) return { cwd, root: cwd };
  }
}

// Use the real directory as the boundary, including on platforms with a linked /tmp.
export function checkedPath(root, relative, { missing = false } = {}) {
  if (!relative || /[\x00-\x1f\x7f:\\]/.test(relative) || path.isAbsolute(relative) ||
      relative.split("/").some(part => !part || part === ".." || part === "." || part === ".git")) {
    throw problem("Expected a project-relative path without traversal or control characters.");
  }
  const file = path.join(root, relative);
  if (!inside(root, file)) throw problem("Path is outside the selected directory.");
  let current = root;
  for (const part of relative.split("/")) {
    current = path.join(current, part);
    const entry = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!entry) {
      if (missing) return null;
      throw problem("The selected file is missing.");
    }
    if (entry.isSymbolicLink() || (current !== file && !entry.isDirectory())) {
      throw problem("Linked paths and non-directory parents cannot be used as context.");
    }
  }
  if (fs.realpathSync(file) !== file) throw problem("Context path changed during inspection.");
  return file;
}

export function readText(file, maxBytes = MAX_FILE) {
  try {
    const bytes = readOwnedFile(file, { maxBytes });
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.includes("\0")) throw new Error("Binary data");
    return text;
  } catch {
    throw problem("Context file must be an unlinked UTF-8 file within the size limit.");
  }
}

// Cap enumeration as well as the set of text files read. Never recurse through links.
export function listFiles(root, directory, match, depth = 6) {
  const start = checkedPath(root, directory, { missing: true });
  if (!start) return [];
  const files = [];
  let count = 0;
  function visit(dir, remaining) {
    const handle = fs.opendirSync(dir);
    try {
      for (let entry; (entry = handle.readSync()); ) {
        if (++count > 1024) throw problem("Too many entries in a context directory.");
        if (entry.name.startsWith(".")) continue;
        const file = path.join(dir, entry.name);
        const relative = portable(path.relative(root, file));
        if (entry.isSymbolicLink()) throw problem("A linked entry was found in a context directory.");
        if (entry.isDirectory() && remaining > 0) visit(checkedPath(root, relative), remaining - 1);
        else if (entry.isFile() && match(relative)) files.push(relative);
        if (files.length > MAX_FILES) throw problem("Too many project context files.");
      }
    } finally { handle.closeSync(); }
  }
  visit(start, depth);
  return files.sort();
}

export function textReader(root) {
  const cache = new Map();
  let total = 0;
  return relative => {
    if (!cache.has(relative)) {
      const file = checkedPath(root, relative, { missing: true });
      if (!file) return null;
      const text = readText(file);
      total += Buffer.byteLength(text);
      if (total > MAX_TOTAL || cache.size >= MAX_FILES) throw problem("Project context exceeds 256 files or 2 MiB.");
      cache.set(relative, text);
    }
    return cache.get(relative);
  };
}
