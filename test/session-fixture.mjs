import { after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
export const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tw-picker-")));
after(() => fs.rmSync(root, { recursive: true, force: true }));
export const cli = new URL("../bin/turnweave.mjs", import.meta.url);
const child = `
  for (const stream of [process.stdin, process.stdout]) Object.defineProperty(stream, "isTTY", { value: true });
  process.stdin.setRawMode = enabled => { process.stdin.isRaw = enabled; };
  process.argv = [process.execPath, "turnweave", "session", ...process.argv.slice(1)];
  process.on("exit", () => {
    if (process.stdin.isRaw) throw new Error("terminal left in raw mode");
  });
  await import(${JSON.stringify(cli.href)});
`;
export function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode: 0o700 });
}
export function fixture() {
  const home = fs.mkdtempSync(path.join(root, "home-"));
  const cwd = path.join(home, "sample project");
  fs.mkdirSync(cwd);
  const bin = path.join(home, "bin");
  const env = { ...process.env, HOME: home, USERPROFILE: home, PATH: bin, NO_COLOR: "1",
    CLAUDE_CONFIG_DIR: path.join(home, ".claude"), CODEX_HOME: path.join(home, ".codex"),
    GROK_HOME: path.join(home, ".grok"), ANTIGRAVITY_HOME: path.join(home, ".agy"),
    OPENCODE_HOME: path.join(home, ".opencode"), TURNWEAVE_CODEX_COMPANION: "",
    TURNWEAVE_ADAPTERS: "", TURNWEAVE_LANE: "", TURNWEAVE_LAUNCHER: "" };
  for (const agent of ["claude", "codex", "grok", "agy", "opencode"]) {
    write(path.join(bin, agent), `#!/bin/sh
if [ "$1" = "--version" ] || [ "$1" = "login" ]; then echo ok; exit 0; fi
if [ "${agent}" = claude ]; then node --version || exit 7; fi
printf '%s\\n' "${agent}" "$TURNWEAVE_LANE" "$@" > "$HOME/received"
`);
  }
  const received = () => fs.readFileSync(path.join(home, "received"), "utf8").trim().split("\n");
  function run(args, input = null) {
    return spawnSync(process.execPath, input === null ? [fileURLToPath(cli), ...args] :
      ["--input-type=module", "-e", child, "--", ...args], { cwd, env, input, encoding: "utf8", timeout: 20000 });
  }
  function pick(input, ...args) {
    const result = run(args, input);
    assert.equal(result.status, 0, result.stderr + result.stdout.slice(-500));
    assert.ok(result.stdout.includes("\x1b[?25h\x1b[?1049l"));
    return stripVTControlCharacters(result.stdout);
  }
  function claude(text, at = 123, recorded = cwd) {
    const id = randomUUID();
    const file = path.join(env.CLAUDE_CONFIG_DIR, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), id + ".jsonl");
    write(file, JSON.stringify({ type: "user", timestamp: "2026-07-02T00:00:00Z", sessionId: id, cwd: recorded, message: { content: text } }) + "\n");
    fs.utimesSync(file, at, at);
    return id;
  }
  return { home, cwd, env, bin, received, run, pick, claude };
}
