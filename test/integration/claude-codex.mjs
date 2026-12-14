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
  const { claudeHooks } = await import("../../src/agents/claude-hooks.mjs");
  const { pluginDir } = claudeHooks(cwd);
  assert.equal(pluginDir, path.join(repo, "plugin"));
  const localPlugins = JSON.parse(execFileSync("claude", ["--plugin-dir", pluginDir, "plugin", "list", "--json"],
    { cwd, encoding: "utf8", timeout: 30000 }));
  assert.ok(localPlugins.some(p => p.scope === "session" && p.enabled && p.installPath === pluginDir));
  run("claude", "plugin", "marketplace", "add", repo);
  run("claude", "plugin", "install", "turnweave@turnweave");
  assert.equal(claudeHooks(cwd).installed, true);

  const { claudeProjectDir } = await import("../../src/util.mjs");
  const { handoff } = await import("../../src/handoff.mjs");
  const { transferClaudeSession } = await import("../../src/transfer.mjs");
  const { loadState, safeCheckpointPath } = await import("../../src/state.mjs");
  const { projectSessions } = await import("../../src/discover.mjs");
  const dir = claudeProjectDir(cwd);
  const sessionId = randomUUID();
  const user = randomUUID();
  const metadata = { sessionId, cwd, version: "2.1.241", isSidechain: false, timestamp: new Date().toISOString() };
  const tool = randomUUID();
  const instruction = path.join(cwd, ".claude", "CLAUDE.md");
  fs.mkdirSync(path.dirname(instruction));
  fs.writeFileSync(instruction, "TURNWEAVE_CURRENT_INSTRUCTIONS");
  const rows = [
    { uuid: user, parentUuid: null, type: "user", message: { role: "user", content: "TURNWEAVE_REQUEST choose A" } },
    { uuid: randomUUID(), parentUuid: user, type: "assistant",
      message: { role: "assistant", model: "test", content: [{ type: "text", text: "TURNWEAVE_REPLY chose A" }] } },
    { uuid: tool, parentUuid: user, type: "assistant",
      message: { role: "assistant", model: "test", content: [{ type: "tool_use", name: "Read", id: "read_fixture", input: { file_path: instruction } }] } },
    { uuid: randomUUID(), parentUuid: tool, type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "read_fixture", content: "TURNWEAVE_PAST_INSTRUCTIONS" }] } },
  ];
  rows[2].parentUuid = rows[1].uuid;
  fs.mkdirSync(dir, { recursive: true });
  const transcript = path.join(dir, sessionId + ".jsonl");
  const clear = { uuid: randomUUID(), parentUuid: null, type: "user",
    message: { role: "user", content: "<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>" } };
  fs.writeFileSync(transcript, JSON.stringify({ ...metadata, ...clear }) + "\n");
  assert.throws(() => handoff(cwd, "codex", {
    from: "claude", session: sessionId, checkTarget() {}, transfer: file => transferClaudeSession(file),
  }), { code: "TURNWEAVE_EMPTY_CONVERSATION" });
  assert.equal(projectSessions(cwd, "codex").length, 0);
  rows[0].parentUuid = clear.uuid;
  fs.appendFileSync(transcript, rows.map(row => JSON.stringify({ ...metadata, ...row })).join("\n") + "\n");

  // No interactive login is available in the test home. Exercise the real
  // companion and Codex import without checking readiness to start a model.
  const opts = { from: "claude", session: sessionId, includeProject: true, checkTarget() {} };
  const preview = handoff(cwd, "codex", { ...opts, dryRun: true });
  assert.match(preview, /tool inputs, outputs/);
  assert.doesNotMatch(preview, /TURNWEAVE_(CURRENT|PAST)_INSTRUCTIONS/);
  handoff(cwd, "codex", { ...opts, noImport: true });
  const prepared = loadState(cwd).pendingInjection;
  const textDelta = fs.readFileSync(safeCheckpointPath(cwd, prepared.deltaFile), "utf8");
  assert.match(textDelta, /TURNWEAVE_CURRENT_INSTRUCTIONS/);
  assert.doesNotMatch(textDelta, /TURNWEAVE_PAST_INSTRUCTIONS/);
  handoff(cwd, "codex", {
    ...opts,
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
  assert.match(rollout, /TURNWEAVE_PAST_INSTRUCTIONS/);
  assert.match(delta, /TURNWEAVE_CURRENT_INSTRUCTIONS/);
  assert.match(delta, /2 imported Claude messages/);
  assert.doesNotMatch(delta, /TURNWEAVE_REQUEST|TURNWEAVE_REPLY|TURNWEAVE_PAST_INSTRUCTIONS/);
  assert.ok(state.knownBy.claude.codex.rows > 0);

  // A Codex IDE terminal can set an origin override. The child importer still
  // needs to record Claude's origin, including a prompt after a command block.
  const { codexImportInfo, codexActivitySince } = await import("../../src/delta.mjs");
  const mixedId = randomUUID();
  const mixedFile = path.join(dir, mixedId + ".jsonl");
  const content = [clear.message.content, "TASK_AFTER_COMMAND"].map(text => ({ type: "text", text }));
  fs.writeFileSync(mixedFile, JSON.stringify({ ...metadata, sessionId: mixedId, uuid: randomUUID(),
    parentUuid: null, type: "user", message: { role: "user", content } }) + "\n");
  process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE = "codex_vscode";
  const { threadId } = transferClaudeSession(mixedFile);
  assert.equal(process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE, "codex_vscode");
  const imported = projectSessions(cwd, "codex", threadId)[0].transcriptPath;
  assert.equal(codexImportInfo(imported)?.messages, 1);
  assert.deepEqual(codexActivitySince(imported, null).messages.map(m => m.text), ["TASK_AFTER_COMMAND"]);
  console.log("Verified Claude plugin installation, Codex import, thread selection and duplicate suppression.");
} finally {
  process.chdir(originalDir);
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
