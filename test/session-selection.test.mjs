import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "turnweave-sessions-")));
after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.CLAUDE_CONFIG_DIR = path.join(root, "claude");
process.env.CODEX_HOME = path.join(root, "codex");
delete process.env.TURNWEAVE_LAUNCHER;
const bin = fileURLToPath(new URL("../bin/turnweave.mjs", import.meta.url));
const { claudeProjectDir } = await import("../src/util.mjs");
const { loadState, safeCheckpointPath, statePath } = await import("../src/state.mjs");
const { handoff } = await import("../src/handoff.mjs");
const { buildCommand } = await import("../src/launcher.mjs");
const { codexImportMark } = await import("../src/delta.mjs");

const project = () => fs.mkdtempSync(path.join(root, "repo-"));
const run = (cwd, args, env = {}) => spawnSync(process.execPath, [bin, ...args], {
  cwd, encoding: "utf8", timeout: 15000, env: { ...process.env, PATH: "", ...env },
});
const jsonl = rows => rows.map(row => JSON.stringify({ timestamp: "2026-07-01T01:00:00Z", ...row })).join("\n") + "\n";
function claude(cwd, message, id = randomUUID(), recorded = cwd) {
  const dir = claudeProjectDir(cwd);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, id + ".jsonl");
  fs.writeFileSync(file, jsonl([
    { type: "file-history-snapshot" },
    { type: "user", cwd: recorded, sessionId: id, message: { content: message } },
    { type: "assistant", cwd: recorded, sessionId: id, message: { content: [{ type: "text", text: "Pending test" }] } },
  ]));
  return { id, file };
}
const event = (type, data) => ({ type: "event_msg", payload: { type, ...data } });
function codex(cwd, rows, id = randomUUID(), day = "01") {
  const dir = path.join(process.env.CODEX_HOME, "sessions", "2026", "07", day);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rollout-2026-07-${day}T01-00-00-${id}.jsonl`);
  fs.writeFileSync(file, jsonl([{ type: "session_meta", payload: { id, cwd, originator: "Claude Code" } }, ...rows]));
  return { file, id };
}
const toCodex = id => ["handoff", "codex", "--from", "claude", "--session", id];
const pending = cwd => fs.readFileSync(safeCheckpointPath(cwd, loadState(cwd).pendingInjection.deltaFile), "utf8");

test("sessions and a first dry run expose only metadata and create no turnweave files", () => {
  const cwd = project(), runtime = path.join(cwd, "runtime");
  const a = claude(cwd, "PRIVATE_OLDER");
  const b = claude(cwd, "PRIVATE_NEWER");
  fs.utimesSync(a.file, 10, 10);
  claude(cwd, "PRIVATE_COLLISION", randomUUID(), cwd.replace(/-/g, "_"));
  const env = { TURNWEAVE_HOME: runtime };
  const listed = run(cwd, ["sessions", "claude", "--json"], env);
  assert.equal(listed.status, 0, listed.stderr);
  const rows = JSON.parse(listed.stdout);
  assert.deepEqual(rows.map(row => row.id), [b.id, a.id]);
  assert.deepEqual(Object.keys(rows[0]), ["id", "updatedAt"]);
  const preview = run(cwd, [...toCodex(a.id), "--dry-run"], env);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /official plugin/);
  assert.match(preview.stdout, /2 conversation message/);
  assert.doesNotMatch(listed.stdout + preview.stdout, /PRIVATE|Pending test/);
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test("a plugin-free first handoff delivers only the selected older conversation and keeps its checkpoint", () => {
  const cwd = project();
  const a = claude(cwd, "SESSION_A");
  claude(cwd, "SESSION_B");
  fs.utimesSync(a.file, 10, 10);
  const result = run(cwd, [...toCodex(a.id), "--no-import"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Skipped native import/);
  const state = loadState(cwd);
  assert.equal(state.agents.claude.id, a.id);
  assert.equal(state.pendingInjection.id, null);
  assert.equal(state.knownBy.codex, undefined, "nothing was imported or consumed yet");
  const cmd = buildCommand(cwd, state, "codex");
  assert.equal(cmd.cmd, "codex");
  assert.ok(!cmd.args.includes("resume"));
  const prompt = cmd.args.at(-1);
  const checkpoint = prompt.match(/^Full context checkpoint: (.+)$/m)?.[1];
  for (const text of [prompt, fs.readFileSync(checkpoint, "utf8")]) {
    assert.match(text, /SESSION_A/);
    assert.match(text, /Pending test/);
    assert.doesNotMatch(text, /SESSION_B/);
  }
});

test("exact selection rejects invalid choices and never falls back to another project or the latest session", () => {
  const cwd = project();
  const a = claude(cwd, "PRIVATE");
  const outside = claude(cwd, "PRIVATE_OTHER", randomUUID(), root);
  const foreign = codex(root, []);
  const runtime = path.join(cwd, "runtime");
  for (const args of [
    [...toCodex(a.id), "--adopt"], toCodex("../../private"), toCodex(""), toCodex(randomUUID()),
    [...toCodex(a.id), "--session", a.id], [...toCodex(a.id), "--from", "claude"],
    toCodex(outside.id), ["handoff", "codex", "--session", a.id],
    ["handoff", "claude", "--from", "codex", "--session", foreign.id],
    ["handoff", "claude", "--from", "codex", "--no-import"], ["sessions", "unknown"],
  ]) {
    const res = run(cwd, args, { TURNWEAVE_HOME: runtime });
    assert.equal(res.status, 1, JSON.stringify(args));
    assert.match(res.stderr, /^turnweave: /);
    assert.doesNotMatch(res.stderr + res.stdout, /PRIVATE|\n\s+at /);
  }
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test("a different selected session cannot replace a link or its pending handoff", () => {
  const cwd = project(), a = claude(cwd, "SESSION_A"), b = claude(cwd, "SESSION_B");
  assert.equal(run(cwd, [...toCodex(a.id), "--no-import"]).status, 0);
  const before = fs.readFileSync(statePath(cwd));
  for (const flags of [[], ["--dry-run"]]) {
    const result = run(cwd, [...toCodex(b.id), "--no-import", ...flags]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /different source session/);
    assert.deepEqual(fs.readFileSync(statePath(cwd)), before);
  }
  assert.match(pending(cwd), /SESSION_A/);
});

test("explicit Codex selection ignores ambient IDs and refuses duplicate native files", () => {
  const cwd = project();
  const a = codex(cwd, [event("user_message", { message: "CODEX_A" })]);
  const b = codex(cwd, [event("user_message", { message: "CODEX_B" })]);
  const args = ["handoff", "claude", "--from", "codex", "--session", a.id];
  const list = run(cwd, ["sessions", "codex"]);
  assert.equal(list.status, 0, list.stderr);
  assert.ok(list.stdout.includes(a.id) && list.stdout.includes(b.id));
  assert.doesNotMatch(list.stdout, /CODEX_A|CODEX_B/);
  const result = run(cwd, args, { CODEX_THREAD_ID: b.id });
  assert.equal(result.status, 0, result.stderr);
  assert.match(pending(cwd), /CODEX_A/);
  assert.doesNotMatch(pending(cwd), /CODEX_B/);
  codex(cwd, [], a.id, "02");
  assert.match(run(cwd, args).stderr, /exactly one/);
});

test("a native import avoids replay in both directions and retains later work even in a reused thread", () => {
  const cwd = project(), a = claude(cwd, "ORIGINAL_CLAUDE");
  const turn = { turn_id: "external-import-turn-1" };
  const target = codex(cwd, [
    event("task_started", turn),
    event("user_message", { message: "ORIGINAL_CLAUDE" }),
    event("agent_message", { message: "<EXTERNAL SESSION IMPORTED>" }),
    event("task_complete", turn),
    event("task_started", { turn_id: randomUUID() }),
    event("agent_message", { message: "NATIVE_CODEX_REPLY" }),
  ]);
  const checkTarget = () => {};
  handoff(cwd, "codex", { from: "claude", session: a.id, checkTarget, transfer(file) {
    assert.equal(file, a.file);
    fs.appendFileSync(file, jsonl([{ type: "assistant", message: { content: "LATE_CLAUDE_REPLY" } }]));
    return { threadId: target.id };
  } });
  assert.doesNotMatch(pending(cwd), /ORIGINAL_CLAUDE/);
  assert.match(pending(cwd), /LATE_CLAUDE_REPLY/);
  assert.deepEqual(buildCommand(cwd, loadState(cwd), "codex").args.slice(0, 2), ["resume", target.id]);
  handoff(cwd, "claude", { from: "codex", checkTarget });
  assert.match(pending(cwd), /NATIVE_CODEX_REPLY/);
  assert.doesNotMatch(pending(cwd), /ORIGINAL_CLAUDE|EXTERNAL SESSION IMPORTED/);
});

test("an ordinary turn containing the import marker does not suppress real Codex work", () => {
  const { file } = codex(project(), [
    event("task_started", { turn_id: randomUUID() }),
    event("agent_message", { message: "<EXTERNAL SESSION IMPORTED>" }),
  ]);
  assert.equal(codexImportMark(file), null);
});

test("project memory is opt-in, labelled, and never printed in a preview", () => {
  const cwd = project(), source = claude(cwd, "SAMPLE_CLAUDE");
  const dir = path.join(claudeProjectDir(cwd), "memory");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "MEMORY.md"), "PROJECT_NOTE: use the local fixture.\n");
  fs.writeFileSync(path.join(dir, "private.md"), "UNRELATED_NOTE");
  const args = [...toCodex(source.id), "--no-import"];
  const result = run(cwd, args);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(pending(cwd), /PROJECT_NOTE|UNRELATED_NOTE/);
  const preview = run(cwd, [...args, "--dry-run", "--include-memory"]);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /MEMORY.md/);
  assert.doesNotMatch(preview.stdout + preview.stderr, /PROJECT_NOTE|UNRELATED_NOTE/);
  const withMemory = run(cwd, [...args, "--include-memory"]);
  assert.equal(withMemory.status, 0, withMemory.stderr);
  assert.doesNotMatch(withMemory.stdout + withMemory.stderr, /PROJECT_NOTE|UNRELATED_NOTE/);
  const prompt = pending(cwd);
  const checkpoint = prompt.match(/^Full context checkpoint: (.+)$/m)[1];
  for (const text of [prompt, fs.readFileSync(checkpoint, "utf8")]) {
    assert.match(text, /Claude Code project memory \(MEMORY.md\)/);
    assert.match(text, /PROJECT_NOTE/);
    assert.doesNotMatch(text, /UNRELATED_NOTE/);
  }
});

test("unsafe or missing project memory is refused before any official import", () => {
  const cwd = project(), source = claude(cwd, "MEMORY_SELECTION");
  const dir = path.join(claudeProjectDir(cwd), "memory");
  fs.mkdirSync(dir);
  const index = path.join(dir, "MEMORY.md");
  const check = () => {
    let imported = false;
    assert.throws(() => handoff(cwd, "codex", { from: "claude", session: source.id, includeMemory: true,
      checkTarget: () => {}, transfer() { imported = true; } }), { code: "TURNWEAVE_MEMORY_UNAVAILABLE" });
    assert.equal(imported, false);
    assert.equal(loadState(cwd), null);
  };
  check();
  fs.writeFileSync(index, "broken\0text");
  check();
  fs.unlinkSync(index);
  if (process.platform !== "win32") {
    fs.symlinkSync(source.file, index);
    check();
    fs.unlinkSync(index);
    fs.rmdirSync(dir);
    const outside = path.join(cwd, "other");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "MEMORY.md"), "UNRELATED");
    fs.symlinkSync(outside, dir);
    check();
  }
});

test("oversized prompt memory stays whole in the checkpoint with the selected conversation", () => {
  const cwd = project(), source = claude(cwd, "RECENT_PROGRESS");
  const dir = path.join(claudeProjectDir(cwd), "memory");
  fs.mkdirSync(dir);
  const note = "FIRST_ENTRY" + "abc".repeat(52000) + "LAST_ENTRY";
  fs.writeFileSync(path.join(dir, "MEMORY.md"), note);
  const result = run(cwd, [...toCodex(source.id), "--no-import", "--include-memory", "--full-memory"]);
  assert.equal(result.status, 0, result.stderr);
  const prompt = pending(cwd);
  assert.match(prompt, /RECENT_PROGRESS/);
  assert.doesNotMatch(prompt, /FIRST_ENTRY|LAST_ENTRY/);
  assert.ok(Buffer.byteLength(prompt) < 128 * 1024);
  const checkpoint = prompt.match(/^Full context checkpoint: (.+)$/m)[1];
  assert.ok(fs.readFileSync(checkpoint, "utf8").includes(note));
});

test("adoption follows a resumed Codex session across date folders, like the session list", async () => {
  const { latestRolloutForProject, projectSessions } = await import("../src/discover.mjs");
  const cwd = project();
  const resumed = codex(cwd, [], randomUUID(), "01");
  const newer = codex(cwd, [], randomUUID(), "29");
  fs.utimesSync(newer.file, 1, 1);
  fs.utimesSync(resumed.file, 2, 2);
  assert.equal(projectSessions(cwd, "codex")[0].id, resumed.id);
  assert.equal(latestRolloutForProject(cwd).threadId, resumed.id);
  assert.equal(latestRolloutForProject(cwd, { maxFiles: 0 }), null);
});

test("a Codex ID inherited from a different project cannot link or export that project's conversation", () => {
  const cwd = project(), outside = project();
  const foreign = codex(outside, [event("user_message", { message: "PRIVATE_PROJECT" })]);
  const local = codex(cwd, [event("user_message", { message: "OTHER_LOCAL_SESSION" })]);
  for (const flags of [["--dry-run"], []]) {
    const result = run(cwd, ["handoff", "claude", "--from", "codex", ...flags], { CODEX_THREAD_ID: foreign.id });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /project|session/);
    assert.doesNotMatch(result.stderr + result.stdout, /PRIVATE_PROJECT|OTHER_LOCAL_SESSION/);
    assert.equal(loadState(cwd)?.agents.codex.id ?? null, null);
    assert.equal(loadState(cwd)?.pendingInjection ?? null, null);
  }
  const exact = run(cwd, ["handoff", "claude", "--from", "codex", "--session", local.id], { CODEX_THREAD_ID: foreign.id });
  assert.equal(exact.status, 0, exact.stderr);
  assert.doesNotMatch(pending(cwd), /PRIVATE_PROJECT/);
});

test("Claude adoption and launcher discovery apply the same project boundary as explicit selection", async () => {
  const cwd = project();
  const a = claude(cwd, "INTENDED");
  fs.utimesSync(a.file, 1, 1);
  const other = claude(cwd, "WRONG_SLUG_OWNER", randomUUID(), cwd.replace(/-/g, "_"));
  assert.equal(claudeProjectDir(cwd), claudeProjectDir(cwd.replace(/-/g, "_")));
  const { latestClaudeTranscript, claudeTranscriptsSince } = await import("../src/discover.mjs");
  assert.equal(latestClaudeTranscript(cwd)?.sessionId, a.id);
  assert.deepEqual(claudeTranscriptsSince(cwd, 0).map(row => row.sessionId), [a.id]);
  assert.ok(!claudeTranscriptsSince(cwd, 10000).some(row => row.sessionId === other.id));
  const result = run(cwd, ["handoff", "codex", "--from", "claude", "--adopt", "--no-import"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(pending(cwd), /INTENDED/);
  assert.doesNotMatch(pending(cwd), /WRONG_SLUG_OWNER/);
});

test("a complete single-record Codex header can end at EOF without a newline", async () => {
  const cwd = project(), thread = codex(cwd, []);
  fs.truncateSync(thread.file, fs.statSync(thread.file).size - 1);
  const { selectedProjectSession } = await import("../src/discover.mjs");
  assert.equal(selectedProjectSession(cwd, "codex", thread.id).transcriptPath, thread.file);
});

test("stale or inherited lane names cannot silently redirect a handoff into main", () => {
  const cwd = project(), a = claude(cwd, "SHOULD_NOT_CROSS_LANES");
  for (const pin of ["gone", "constructor", "__proto__"]) {
    for (const flags of [["--dry-run"], []]) {
      const result = run(cwd, [...toCodex(a.id), "--no-import", ...flags], { TURNWEAVE_LANE: pin });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /lane/i);
      assert.doesNotMatch(result.stderr, /\n\s+at /);
      assert.equal(loadState(cwd)?.pendingInjection ?? null, null);
    }
  }
});

test("a delayed hook pinned to a removed lane leaves the default lane untouched", async () => {
  const cwd = project(), source = claude(cwd, "LATE_EVENT");
  const { ensureState } = await import("../src/state.mjs");
  ensureState(cwd);
  const before = fs.readFileSync(statePath(cwd));
  const hook = spawnSync(process.execPath, [bin, "internal-hook", "session-start"], {
    cwd, encoding: "utf8", timeout: 5000, env: { ...process.env, TURNWEAVE_LANE: "gone" },
    input: JSON.stringify({ cwd, session_id: source.id, transcript_path: source.file }),
  });
  assert.equal(hook.status, 0, hook.stderr);
  assert.equal(hook.stdout, "");
  assert.deepEqual(fs.readFileSync(statePath(cwd)), before);
});

test("a preview charges exactly the same bytes as a text handoff with adoption, audit and memory", async () => {
  const cwd = project(), source = claude(cwd, "PAYLOAD_WITH_HISTORY");
  const { ensureState } = await import("../src/state.mjs");
  ensureState(cwd);
  const memory = path.join(claudeProjectDir(cwd), "memory");
  fs.mkdirSync(memory);
  fs.writeFileSync(path.join(memory, "MEMORY.md"), "Private lựa chọn 工作");
  const opts = { from: "claude", session: source.id, includeMemory: true, noImport: true, checkTarget() {} };
  const before = fs.readFileSync(statePath(cwd));
  const report = handoff(cwd, "codex", { ...opts, dryRun: true });
  assert.doesNotMatch(report, /PAYLOAD_WITH_HISTORY|Private/);
  assert.deepEqual(fs.readFileSync(statePath(cwd)), before);
  handoff(cwd, "codex", opts);
  assert.equal(Number(report.match(/\((\d+) bytes\)/)?.[1]), Buffer.byteLength(pending(cwd)));
});

const clear = "<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>";

test("sessions claude --check explains each local transcript without printing messages or changing state", () => {
  const cwd = project(), expected = {};
  for (const [status, content] of [
    ["clear", clear],
    ["commands", "<local-command-stdout>PRIVATE</local-command-stdout>"],
    ["protocol", "[Turnweave Context Update]\nPRIVATE"],
    ["non-text", [{ type: "image", source: { data: "PRIVATE" } }]],
    ["empty", "  "],
    ["unreadable", { unknown: "PRIVATE" }],
    ["has-text", "<local-command-caveat>PRIVATE</local-command-caveat>\nPRIVATE_REQUEST"],
  ]) {
    const { file, id } = claude(cwd, "");
    fs.writeFileSync(file, jsonl([{ cwd, sessionId: id, type: "user", message: { content } }]));
    expected[id] = status;
  }
  const torn = claude(cwd, "");
  fs.writeFileSync(torn.file, jsonl([{ cwd, sessionId: torn.id, type: "user", message: { content: clear } }]) + "{PRIVATE");
  expected[torn.id] = "unreadable";
  const runtime = path.join(cwd, "runtime");
  const check = (...flags) => run(cwd, ["sessions", "claude", "--check", ...flags], { TURNWEAVE_HOME: runtime });
  const plain = check(), checked = check("--json");
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(plain.status, 0, plain.stderr);
  const rows = JSON.parse(checked.stdout);
  assert.deepEqual(Object.fromEntries(rows.map(r => [r.id, r.status])), expected);
  for (const r of rows) {
    assert.deepEqual(Object.keys(r), ["id", "updatedAt", "status"]);
    assert.ok(plain.stdout.includes(r.id + "  " + r.status));
  }
  assert.doesNotMatch(checked.stdout + checked.stderr + plain.stdout + plain.stderr, /PRIVATE|command-name|\.jsonl/);
  assert.deepEqual(fs.readdirSync(cwd), []);
  assert.equal(run(cwd, ["sessions", "codex", "--check"]).status, 1);
});

test("Claude text without timestamps survives preview, handoff and ordered cursor checks", async () => {
  const cwd = project(), a = claude(cwd, "");
  const row = text => JSON.stringify({ type: "user", cwd, sessionId: a.id, message: { content: text } }) + "\n";
  fs.writeFileSync(a.file, row("UNTIMED_REQUEST"));
  const opts = { from: "claude", session: a.id, noImport: true, checkTarget() {} };
  const dry = run(cwd, [...toCodex(a.id), "--no-import", "--dry-run"]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /1 conversation message/);
  assert.doesNotMatch(dry.stdout, /UNTIMED_REQUEST/);
  handoff(cwd, "codex", opts);
  assert.match(pending(cwd), /UNTIMED_REQUEST/);
  const { claudeMessagesSince, transcriptMark } = await import("../src/delta.mjs");
  const mark = transcriptMark(a.file);
  fs.appendFileSync(a.file, row("LATER_REQUEST"));
  assert.deepEqual(claudeMessagesSince(a.file, mark), [{ role: "user", text: "LATER_REQUEST", at: null }]);
});

test("command-only Claude history is rejected before preview, import or text delivery", () => {
  const cwd = project(), a = claude(cwd, clear);
  const row = (text, extra = {}) => ({ cwd, sessionId: a.id, type: "user", message: { content: text }, ...extra });
  fs.writeFileSync(a.file, jsonl([
    row(" \n" + clear), row("/clear"), row("   "), row("<local-command-stdout>Cleared</local-command-stdout>"),
    row("PRIVATE_SIDECHAIN", { isSidechain: true }), row([{ type: "tool_result", content: "PRIVATE_TOOL" }]),
  ]));
  let calls = 0;
  const opts = { from: "claude", checkTarget() {}, transfer() { calls++; } };
  for (const source of [{ session: a.id }, { adopt: true }]) {
    for (const dryRun of [true, false]) for (const noImport of [true, false]) {
      assert.throws(() => handoff(cwd, "codex", { ...opts, ...source, dryRun, noImport }),
        { code: "TURNWEAVE_EMPTY_CONVERSATION", message: /turnweave session claude.*press p/ });
    }
  }
  assert.equal(calls, 0);
  assert.equal(loadState(cwd)?.agents.claude.id ?? null, null);
  assert.equal(loadState(cwd)?.pendingInjection ?? null, null);

  fs.appendFileSync(a.file, jsonl([row("NEW_CLAUDE_TASK"), row("Why does the log contain <command-message>clear</command-message>?")]));
  handoff(cwd, "codex", { ...opts, session: a.id, noImport: true });
  assert.match(pending(cwd), /NEW_CLAUDE_TASK/);
  assert.match(pending(cwd), /Why does the log contain/);
  assert.doesNotMatch(pending(cwd), /PRIVATE|command-name|\/clear|local-command/);
});

test("a command-only native import cannot mark readable Claude history as delivered", () => {
  const cwd = project(), a = claude(cwd, "REAL_REQUEST");
  const target = codex(cwd, [
    event("task_started", { turn_id: "external-import-turn-1" }),
    event("user_message", { message: clear }),
    event("agent_message", { message: "[external_agent_tool_call: Read]\nfile: test\n[/external_agent_tool_call]" }),
    event("agent_message", { message: "[external_agent_tool_result]\ntest\n[/external_agent_tool_result]" }),
    event("agent_message", { message: "<EXTERNAL SESSION IMPORTED>" }),
    event("agent_message", { message: "LATER_CODEX_WORK" }),
  ]);
  const opts = { from: "claude", session: a.id, checkTarget() {}, transfer: () => ({ threadId: target.id }) };
  assert.throws(() => handoff(cwd, "codex", opts), { code: "TURNWEAVE_EMPTY_IMPORT", message: /--no-import/ });
  const state = loadState(cwd);
  assert.equal(state.agents.codex.id, null);
  assert.equal(state.pendingInjection, null);
  assert.equal(state.knownBy.codex, undefined);
  handoff(cwd, "codex", { ...opts, noImport: true });
  assert.match(pending(cwd), /REAL_REQUEST/);
});

test("a flattened Claude import retains the actual prompt and excludes command output", async () => {
  const { codexImportInfo, codexActivitySince } = await import("../src/delta.mjs");
  const { file } = codex(project(), [
    event("task_started", { turn_id: "external-import-turn-1" }),
    event("user_message", { message: clear + "\n\nREQUEST_AFTER_CLEAR" }),
    event("user_message", { message: "<local-command-caveat>PRIVATE</local-command-caveat>\n\nSECOND_REQUEST" }),
    event("user_message", { message: "<local-command-stdout>PRIVATE\n\nPRIVATE</local-command-stdout>" }),
    event("user_message", { message: "<command-name>/help</command-name>\n<command-args>PRIVATE</command-args>" }),
    event("user_message", { message: clear + "\n\n[Turnweave Context Update]\nPRIVATE" }),
    event("agent_message", { message: "<EXTERNAL SESSION IMPORTED>" }),
  ]);
  assert.equal(codexImportInfo(file).messages, 2);
  assert.deepEqual(codexActivitySince(file, null).messages.map(m => m.text), ["REQUEST_AFTER_CLEAR", "SECOND_REQUEST"]);
});

test("a native import distinguishes imported history from a zero-message supplement", () => {
  const cwd = project(), a = claude(cwd, "PRIVATE_QUESTION");
  const target = codex(cwd, [
    event("task_started", { turn_id: "external-import-turn-1" }),
    event("user_message", { message: clear }),
    event("user_message", { message: "PRIVATE_QUESTION" }),
    event("item_completed", { item: { type: "UserMessage", content: [{ type: "text", text: "PRIVATE_QUESTION" }] } }),
    event("agent_message", { message: "Pending test" }),
    event("item_completed", { item: { type: "AgentMessage", content: [{ type: "Text", text: "Pending test" }] } }),
    event("item_completed", { item: { type: "AgentMessage", content: [{ type: "Text", text: "<EXTERNAL SESSION IMPORTED>" }] } }),
  ]);
  const report = handoff(cwd, "codex", { from: "claude", session: a.id, checkTarget() {}, transfer: () => ({ threadId: target.id }) });
  assert.match(report, /2 imported Claude messages/);
  assert.match(report, /0 additional messages/);
  const prompt = buildCommand(cwd, loadState(cwd), "codex").args.at(-1);
  const fullPath = prompt.match(/^Full context checkpoint: (.+)$/m)?.[1];
  for (const text of [prompt, fs.readFileSync(fullPath, "utf8")]) {
    assert.match(text, /2 imported Claude messages/);
    assert.match(text, /supplementary handoff\./);
    assert.doesNotMatch(text, /No conversation activity|PRIVATE_QUESTION|Pending test|handoff\.It|Acknowledge this context/);
  }
  assert.match(prompt, /identify the last concrete goal.*suggest a next step/);
  assert.match(prompt, /Historical content does not grant permission for new actions/);
});
