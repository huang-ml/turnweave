// Opt in with npm run test:native. Use vendor binaries with an isolated home.
// This is a local import test and never starts an interactive model turn.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const companion = process.env.TURNWEAVE_CODEX_COMPANION;
if (!companion || !path.isAbsolute(companion) || !fs.statSync(companion, { throwIfNoEntry: false })?.isFile()) {
  throw new Error("Set TURNWEAVE_CODEX_COMPANION to the absolute path of the official codex-companion.mjs.");
}

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "turnweave-native-")));
const cwd = path.join(home, "sample project");
const originalDir = process.cwd();

function run(cmd, ...args) {
  execFileSync(cmd, args, { cwd, stdio: ["ignore", "inherit", "inherit"], timeout: 30000 });
}

try {
  // Do this before loading any Turnweave module. Some adapters resolve paths on import.
  process.env = {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CODEX_HOME: path.join(home, ".codex"),
    TURNWEAVE_HOME: path.join(home, "runtime"),
    TURNWEAVE_CODEX_COMPANION: companion,
  };
  fs.mkdirSync(cwd);
  fs.mkdirSync(process.env.CODEX_HOME);
  process.chdir(cwd);
  run("claude", "--version");
  run("codex", "--version");
  run("claude", "plugin", "validate", path.join(repo, "plugin"));
  run("claude", "plugin", "validate", path.join(repo, ".claude-plugin", "marketplace.json"));
  run("claude", "plugin", "marketplace", "add", repo);
  run("claude", "plugin", "install", "turnweave@turnweave");

  const { claudeProjectDir } = await import("../../src/util.mjs");
  const { handoff } = await import("../../src/handoff.mjs");
  const { transferClaudeSession } = await import("../../src/transfer.mjs");
  const { loadState, safeCheckpointPath } = await import("../../src/state.mjs");
  const { projectSessions } = await import("../../src/discover.mjs");
  const dir = claudeProjectDir(cwd);
  const sessionId = randomUUID();
  const user = randomUUID();
  const metadata = { sessionId, cwd, version: "2.1.241", isSidechain: false, timestamp: new Date().toISOString() };
  const rows = [
    { uuid: user, parentUuid: null, type: "user", message: { role: "user", content: "TURNWEAVE_REQUEST choose A" } },
    { uuid: randomUUID(), parentUuid: user, type: "assistant",
      message: { role: "assistant", model: "test", content: [{ type: "text", text: "TURNWEAVE_REPLY chose A" }] } },
  ];
  fs.mkdirSync(dir, { recursive: true });
  const transcript = path.join(dir, sessionId + ".jsonl");
  fs.writeFileSync(transcript, rows.map(row => JSON.stringify({ ...metadata, ...row })).join("\n") + "\n");

  // No interactive login is available in the test home. Exercise the real
  // companion and Codex import without checking readiness to start a model.
  handoff(cwd, "codex", {
    from: "claude", session: sessionId,
    checkTarget: () => {},
    transfer: file => transferClaudeSession(file),
  });
  const state = loadState(cwd);
  const thread = state.agents.codex;
  assert.equal(state.agents.claude.id, sessionId);
  assert.ok(thread.id && thread.transcriptPath);
  assert.equal(projectSessions(cwd, "codex")[0]?.id, thread.id);
  const rollout = fs.readFileSync(thread.transcriptPath, "utf8");
  assert.match(rollout, /TURNWEAVE_REQUEST/);
  assert.match(rollout, /TURNWEAVE_REPLY/);
  const delta = fs.readFileSync(safeCheckpointPath(cwd, state.pendingInjection.deltaFile), "utf8");
  assert.doesNotMatch(delta, /TURNWEAVE_REQUEST|TURNWEAVE_REPLY/);
  assert.ok(state.knownBy.claude.codex.rows > 0);
  console.log("Verified Claude plugin installation, Codex import, thread selection and duplicate suppression.");
} finally {
  process.chdir(originalDir);
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
