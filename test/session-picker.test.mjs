import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { defaultState, loadState, statePath } from "../src/state.mjs";
import { planSessionLane, openSessionLane } from "../src/session-lane.mjs";
import { fixture, root, write } from "./session-fixture.mjs";

const up = "\x1b[A", down = "\x1b[B", back = "\x7f", enter = "\r";
const posix = { skip: process.platform === "win32" };

test("noninteractive use and unknown options are rejected without starting a picker", () => {
  const f = fixture();
  for (const args of [["session"], ["session", "--bad-option"], ["session", "claude"]]) {
    const result = f.run(args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /interactive terminal|Invalid command options/);
    assert.equal(result.stdout, "");
  }
  assert.equal(fs.existsSync(statePath(f.cwd)), false);
});

test("browsing, backing out and cancelling leave no links, imports or project files", () => {
  const f = fixture();
  const id = f.claude("PRIVATE_TEXT\x1b[2J", 10);
  const wrong = f.claude("OTHER_TEXT", 20, root);
  const output = f.pick(down + enter + back + up + enter + enter + back + "q");
  assert.match(output, /No saved Codex sessions/);
  assert.match(output, /Continue with which agent/);
  assert.ok(output.includes(id));
  assert.ok(!output.includes(wrong));
  assert.doesNotMatch(output, /PRIVATE_TEXT|OTHER_TEXT/);
  assert.match(f.pick(enter + "p\x03"), /PRIVATE_TEXT/);
  assert.equal(fs.existsSync(statePath(f.cwd)), false);
  assert.equal(fs.existsSync(path.join(f.home, "received")), false);
  assert.deepEqual(fs.readdirSync(f.cwd), []);
});

test("choosing an older Claude session resumes it and isolates a second conversation", posix, () => {
  const f = fixture();
  const a = f.claude("FIRST_OLD", 20), b = f.claude("SECOND_NEW", 40);
  f.pick(enter + down + enter + enter);
  assert.deepEqual(f.received(), ["claude", "main", "--resume", a]);
  f.pick(enter + enter + down + enter);
  const [agent, lane, separator, ...prompt] = f.received();
  assert.deepEqual([agent, lane, separator], ["codex", "claude-2", "--"]);
  assert.match(prompt.join("\n"), /SECOND_NEW/);
  assert.doesNotMatch(prompt.join("\n"), /FIRST_OLD/);
  const state = loadState(f.cwd);
  assert.equal(state.lanes.main.agents.claude.id, a);
  assert.equal(state.activeLane, "claude-2");
  assert.equal(state.agents.claude.id, b);
  assert.equal(state.pendingInjection.agent, "codex");
  const saved = fs.readFileSync(statePath(f.cwd));
  assert.match(f.pick(enter + enter + "q"), /Pending handoff/);
  assert.deepEqual(fs.readFileSync(statePath(f.cwd)), saved);
  const reopened = f.pick(enter + enter + enter);
  assert.match(reopened, /Open pending handoff/);
  assert.doesNotMatch(reopened, /Prepared Claude Code/);
  const after = loadState(f.cwd);
  assert.equal(after.pendingInjection.deltaFile, state.pendingInjection.deltaFile);
  f.pick(enter + down + enter + enter);
  assert.equal(loadState(f.cwd).activeLane, "main");
  assert.deepEqual(loadState(f.cwd).lanes["claude-2"], after.lanes["claude-2"]);
});

test("Claude to Codex imports the chosen transcript and --no-import bypasses the companion", posix, () => {
  for (const useImport of [true, false]) {
    const f = fixture();
    const id = f.claude("OLDER_REQUEST", 10);
    f.claude("NEWER_REQUEST", 20);
    const thread = randomUUID();
    const helper = path.join(f.home, "companion.mjs");
    f.env.TURNWEAVE_CODEX_COMPANION = helper;
    write(helper, `import fs from "node:fs";
      import path from "node:path";
      fs.writeFileSync(path.join(process.env.HOME, "imported"), path.basename(process.argv.at(-1)));
      console.log(JSON.stringify({threadId: "${thread}"}));`);
    const output = f.pick(enter + down + enter + down + enter, ...(useImport ? [] : ["--no-import"]));
    const imported = path.join(f.home, "imported");
    if (useImport) {
      assert.match(output, /Import Claude history/);
      assert.equal(fs.readFileSync(imported, "utf8"), id + ".jsonl");
      assert.deepEqual(f.received().slice(0, 4), ["codex", "main", "resume", thread]);
    } else {
      assert.equal(fs.existsSync(imported), false);
      assert.match(f.received().join("\n"), /OLDER_REQUEST/);
      assert.doesNotMatch(f.received().join("\n"), /NEWER_REQUEST/);
    }
  }
});

test("a disabled target cannot be opened and an empty catalog can be left", posix, () => {
  const f = fixture();
  f.claude("PRIVATE");
  fs.unlinkSync(path.join(f.bin, "codex"));
  assert.match(f.pick(enter + enter + down + enter + "q"), /codex missing/);
  assert.equal(fs.existsSync(statePath(f.cwd)), false);
});

test("stale, ambiguous, moved or busy lane selections cannot replace an existing link", () => {
  const ref = { id: randomUUID(), transcriptPath: "/example" };
  const state = defaultState(root);
  const plan = planSessionLane(state, "claude", ref);
  state.lanes.main.agents.grok.id = "different";
  assert.throws(() => openSessionLane(state, plan), /links changed/);
  assert.equal(state.agents.claude.id, null);
  state.lanes.main.agents.claude.id = ref.id;
  state.lanes.other = structuredClone(state.lanes.main);
  assert.throws(() => planSessionLane(state, "claude", ref), /Multiple lanes/);
  delete state.lanes.other;
  state.launcher = { pid: process.pid };
  assert.throws(() => planSessionLane(state, "claude", ref), /another terminal/);
  delete state.launcher;
  state.lanes.main.worktree = { root };
  assert.throws(() => planSessionLane(state, "claude", ref), /project directory/);
});

test("Codex opens the exact project thread even with a different inherited ID", posix, () => {
  const f = fixture();
  const session = randomUUID();
  f.env.CODEX_THREAD_ID = randomUUID();
  for (const id of [session, f.env.CODEX_THREAD_ID]) {
    write(path.join(f.env.CODEX_HOME, "sessions/2026/06/20", `rollout-2026-06-20T10-05-12-${id}.jsonl`),
      JSON.stringify({ type: "session_meta", payload: { id, cwd: id === session ? f.cwd : root } }) + "\n");
  }
  f.pick(down + enter + enter + enter);
  assert.deepEqual(f.received(), ["codex", "main", "resume", session]);
});

test("Grok indexes verified legacy and unified sessions together, newest first", posix, () => {
  const f = fixture();
  const legacy = randomUUID(), modern = randomUUID();
  for (const id of [legacy, "wrong-workspace", "mismatch"]) {
    const dir = path.join(f.env.GROK_HOME, "sessions", encodeURIComponent(f.cwd), id);
    write(path.join(dir, "summary.json"), JSON.stringify({
      info: { id: id === "mismatch" ? "unknown" : id, cwd: id === "wrong-workspace" ? root : f.cwd },
      updated_at: new Date(1000).toISOString(),
    }));
    write(path.join(dir, "chat_history.jsonl"), '{"type":"user","content":"PRIVATE_LEGACY"}\n');
    write(path.join(dir, "events.jsonl"), '{"type":"turn_ended","ts":"2026-07-01T12:00:00Z"}\n');
  }
  const dir = path.join(f.env.GROK_HOME, "agent-host", "sessions", modern);
  write(path.join(dir, "meta.json"), JSON.stringify({ schemaVersion: 1, sessionId: modern,
    createdAtMs: 1000, updatedAtMs: 2000, workspacePaths: [f.cwd] }));
  write(path.join(dir, "session.sqlite"), "");
  const rows = JSON.parse(f.run(["sessions", "grok", "--json"]).stdout);
  assert.deepEqual(rows, [{ id: modern, updatedAt: new Date(2000).toISOString() },
    { id: legacy, updatedAt: new Date(1000).toISOString() }]);
  f.pick("3" + enter + down + enter + enter);
  assert.deepEqual(f.received(), ["grok", "main", "--resume", legacy]);
  f.pick("3" + enter + down + enter + up + enter);
  assert.deepEqual(f.received().slice(0, 3), ["codex", "main", "--"]);
  assert.match(f.received().join("\n"), /PRIVATE_LEGACY/);
});

test("Antigravity deduplicates history and excludes missing or foreign conversations", posix, () => {
  const f = fixture();
  const id = randomUUID();
  const history = [
    { workspace: f.cwd, timestamp: 3000, conversationId: id, display: "PRIVATE" },
    { workspace: f.cwd, timestamp: 2000, conversationId: id },
    { workspace: root, timestamp: 4000, conversationId: "outside" },
    { workspace: f.cwd, timestamp: 5000, conversationId: "missing" },
    { workspace: f.cwd, timestamp: 6000, conversationId: "../invalid" },
    { workspace: {}, timestamp: 7000, conversationId: "bad" },
  ];
  write(path.join(f.env.ANTIGRAVITY_HOME, "history.jsonl"), history.map(r => JSON.stringify(r)).join("\n") + "\n");
  for (const name of [id, "outside"]) {
    write(path.join(f.env.ANTIGRAVITY_HOME, "brain", name, ".system_generated/logs/transcript.jsonl"),
      JSON.stringify({ step_index: 0, type: "USER_INPUT", status: "DONE", content: "PRIVATE" }) + "\n");
  }
  const listed = f.run(["sessions", "antigravity", "--json"]);
  assert.deepEqual(JSON.parse(listed.stdout), [{ id, updatedAt: new Date(3000).toISOString() }]);
  f.pick("4" + enter + enter + enter);
  assert.deepEqual(f.received(), ["agy", "main", "--conversation", id]);
  f.pick("4" + enter + enter + "3" + enter);
  assert.deepEqual(f.received().slice(0, 3), ["grok", "main", "--"]);
  assert.match(f.received().join("\n"), /PRIVATE/);
});

test("OpenCode picker lists project metadata without serving, exporting or probing accounts", posix, () => {
  const f = fixture();
  const catalog = [
    { id: "ses_new", directory: f.cwd, updated: 2000, title: "PRIVATE" },
    { id: "ses_old", location: { directory: f.cwd }, time: { updated: 1000 } },
    { id: "ses_foreign", directory: root, updated: 3000 },
    { id: "--bad", directory: f.cwd, updated: 4000 },
  ];
  write(path.join(f.home, "catalog"), JSON.stringify(catalog));
  write(path.join(f.bin, "opencode"), `#!/bin/sh
if [ "$1" = "--version" ]; then echo version; exit 0; fi
if [ "$*" = "session list --format json" ]; then
  /bin/cat "$HOME/catalog"
elif [ "$1" = "--session" ]; then
  printf '%s\\n' "$@" > "$HOME/received"
else
  echo "$1" >> "$HOME/unexpected"
fi
`);
  const rows = JSON.parse(f.run(["sessions", "opencode", "--json"]).stdout);
  assert.deepEqual(rows, [{ id: "ses_new", updatedAt: new Date(2000).toISOString() },
    { id: "ses_old", updatedAt: new Date(1000).toISOString() }]);
  const output = f.pick("5" + enter + down + enter + enter);
  assert.doesNotMatch(output, /PRIVATE|ses_foreign/);
  assert.deepEqual(f.received(), ["--session", "ses_old"]);
  assert.equal(fs.existsSync(path.join(f.home, "unexpected")), false);
  write(path.join(f.home, "catalog"), JSON.stringify([...catalog, catalog[0]]));
  assert.match(f.run(["handoff", "codex", "--from", "opencode", "--session", "ses_new"]).stderr, /exactly one/);
});

test("a failed import leaves no empty lane when another conversation is active", posix, () => {
  const f = fixture();
  f.claude("KEEP", 10);
  f.pick(enter + enter + enter);
  const previous = fs.readFileSync(statePath(f.cwd));
  f.claude("IMPORT", 20);
  f.env.TURNWEAVE_CODEX_COMPANION = path.join(f.home, "failed.mjs");
  write(f.env.TURNWEAVE_CODEX_COMPANION, 'throw new Error("PRIVATE_FAILURE");\n');
  const result = f.run([], enter + enter + down + enter);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /transfer failed/);
  assert.doesNotMatch(result.stderr + result.stdout, /PRIVATE_FAILURE/);
  assert.deepEqual(fs.readFileSync(statePath(f.cwd)), previous);
});

test("paged lists keep the selection when going back and preview cannot control the terminal", () => {
  const f = fixture();
  const id = f.claude("VERY_OLD\x1b[2J\x1b]0;TITLE\x07\nNEXT_LINE", 1);
  for (let i = 0; i < 24; i++) f.claude("NEWER", 10 + i);
  const result = f.run([], enter + "\x1b[6~\x1b[F" + "p" + enter + back + "q");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes("VERY_OLD"));
  assert.ok(!result.stdout.includes("TITLE"));
  assert.ok(!result.stdout.includes("\x1b[2J"));
  assert.ok(result.stdout.split("\x1b[H").at(-1).includes(id));
  assert.equal(fs.existsSync(statePath(f.cwd)), false);
});

test("source shortcut, reload and filtering open the displayed ID, never the same row number in the original list", posix, () => {
  const f = fixture();
  const older = f.claude("FILTER_TARGET", 5);
  f.claude("DIFFERENT", 20);
  const out = f.pick("r/" + older + enter + enter, "claude");
  assert.doesNotMatch(out, /Where did you start/);
  assert.match(out, /1 of 2/);
  assert.doesNotMatch(out, /FILTER_TARGET|DIFFERENT/);
  assert.deepEqual(f.received(), ["claude", "main", "--resume", older]);
  assert.match(f.pick("/nonexistent" + enter + "\x03", "claude"), /No matching session/);
  assert.match(f.pick("/nonexistent", "claude"), /No matching session/, "EOF while filtering cancels the picker");
  assert.match(f.run(["session", "--help"]).stdout, /Filter by ID/);
  assert.match(f.run(["session", "noagent"]).stderr, /Choose one source/);
});

test("interactive text mode overrides native import and an explicit --no-import stays locked", posix, () => {
  for (const options of [["claude"], ["claude", "--no-import"]]) {
    const f = fixture();
    f.claude("TEXT_REQUEST");
    const helper = path.join(f.home, "never.mjs");
    f.env.TURNWEAVE_CODEX_COMPANION = helper;
    write(helper, "process.exit(9)");
    const out = f.pick(enter + down + "t" + enter, ...options);
    assert.match(out, /Skipped native import/);
    assert.match(f.received().join("\n"), /TEXT_REQUEST/);
  }
});

test("a broken target executable is detected before any session or handoff is saved", posix, () => {
  const f = fixture();
  f.claude("PRIVATE");
  write(path.join(f.bin, "codex"), "#!/bin/sh\nexit 8\n");
  const result = f.run(["claude"], enter + down + enter);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /codex --version/);
  assert.equal(fs.existsSync(statePath(f.cwd)), false);
});

test("a failed list is distinguishable from an empty project and does not leak CLI output", posix, () => {
  const f = fixture();
  write(path.join(f.bin, "opencode"), "#!/bin/sh\necho PRIVATE_PROVIDER_DIAGNOSTIC >&2\nexit 7\n");
  const out = f.pick("q", "opencode");
  assert.match(out, /could not list sessions/);
  assert.doesNotMatch(out, /PRIVATE_PROVIDER|No saved/);
  assert.equal(fs.existsSync(statePath(f.cwd)), false);
});

test("Codex worker rollouts cannot replace a parent conversation in the picker", posix, () => {
  const f = fixture();
  const parent = randomUUID(), worker = randomUUID();
  for (const id of [parent, worker]) {
    const source = id === worker ? { subagent: { thread_spawn: { parent_thread_id: parent } } } : "cli";
    write(path.join(f.env.CODEX_HOME, "sessions/2026/06/20", `rollout-2026-06-20T10-05-12-${id}.jsonl`),
      JSON.stringify({ type: "session_meta", payload: { id, cwd: f.cwd, source } }) + "\n");
  }
  assert.deepEqual(JSON.parse(f.run(["sessions", "codex", "--json"]).stdout).map(s => s.id), [parent]);
  f.pick(enter + enter, "codex");
  assert.deepEqual(f.received(), ["codex", "main", "resume", parent]);
});

test("Claude hook settings and installed plugins take precedence over temporary loading", posix, () => {
  const f = fixture();
  const id = randomUUID();
  write(path.join(f.env.CODEX_HOME, "sessions/2026/06/20", `rollout-2026-06-20T10-05-12-${id}.jsonl`),
    JSON.stringify({ type: "session_meta", payload: { id, cwd: f.cwd, source: "cli" } }) + "\n" +
    JSON.stringify({ type: "event_msg", timestamp: "2026-06-20T10:05:12Z",
      payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "Resume the task" }] } } }) + "\n");
  const local = path.join(f.cwd, ".claude", "settings.local.json");
  for (const settings of [{ disableAllHooks: true }, { enabledPlugins: { "turnweave@turnweave": false } }]) {
    write(local, JSON.stringify(settings));
    assert.match(f.pick(enter + "1" + enter + "q", "codex"), /disabled in settings/);
    assert.equal(fs.existsSync(statePath(f.cwd)), false);
    assert.equal(fs.existsSync(path.join(f.home, "received")), false);
  }
  fs.unlinkSync(local);
  const installPath = path.join(f.home, "claude-plugin");
  write(path.join(installPath, "hooks/hooks.json"), "{}");
  const registry = path.join(f.env.CLAUDE_CONFIG_DIR, "plugins/installed_plugins.json");
  for (const projectPath of [root, f.cwd]) {
    write(registry, JSON.stringify({ plugins: { "turnweave@turnweave": [{ projectPath, installPath }] } }));
    const output = f.pick(enter + "1q", "codex");
    assert.equal(output.includes("Use bundled plugin once"), projectPath !== f.cwd);
  }
});

test("old Codex sessions do not exhaust discovery when adopting a fresh thread", posix, () => {
  const f = fixture();
  const rollout = id => path.join(f.env.CODEX_HOME, "sessions/2026/07/11", `rollout-2026-07-11T11-05-12-${id}.jsonl`);
  for (let i = 0; i < 301; i++) {
    const file = rollout(randomUUID());
    write(file, "{}\n");
    fs.utimesSync(file, 1, 1);
  }
  const id = randomUUID();
  const timestamp = new Date().toISOString();
  write(rollout(id), JSON.stringify({ type: "session_meta", payload: { id, timestamp, cwd: f.cwd }, timestamp }) + "\n");
  const module = new URL("../src/discover.mjs", import.meta.url);
  const result = execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { rolloutsForProjectSince } from ${JSON.stringify(module.href)};
    console.log(JSON.stringify(rolloutsForProjectSince(process.cwd(), ${JSON.stringify(timestamp)}).map(s => s.threadId)));
  `], { cwd: f.cwd, env: f.env, encoding: "utf8" });
  assert.deepEqual(JSON.parse(result), [id]);
});

test("Antigravity can reopen a linked seeded session even before its second user prompt", posix, () => {
  const f = fixture();
  const id = randomUUID();
  f.claude("selected request");
  const transcript = path.join(f.env.ANTIGRAVITY_HOME, "brain", id, ".system_generated/logs/transcript.jsonl");
  // Write native-shaped evidence only for an incoming handoff.
  write(path.join(f.bin, "agy"), `#!/bin/sh
if [ "$1" = "--version" ]; then echo agy; exit 0; fi
if [ "$1" = "--prompt-interactive" ]; then
  exec "${process.execPath}" -e '
    const fs = require("fs");
    const file = process.env.TEST_TRANSCRIPT;
    fs.mkdirSync(require("path").dirname(file), { recursive: true });
    const messages = [{ type: "USER_INPUT", content: process.argv[1] }, { type: "PLANNER_RESPONSE", content: "done" }];
    fs.writeFileSync(file, messages.map((m, step_index) => JSON.stringify({...m, step_index, status: "DONE"})).join("\\n"));
  ' "$2"
fi
printf '%s\\n' "$@" > "$HOME/received"
`);
  f.env.TEST_TRANSCRIPT = transcript;
  f.pick(enter + "4" + enter, "claude");
  assert.equal(loadState(f.cwd).agents.antigravity.id, id);
  const list = () => JSON.parse(f.run(["sessions", "antigravity", "--json"]).stdout).map(r => r.id);
  assert.deepEqual(list(), [id]);
  f.pick(enter + enter, "antigravity");
  assert.deepEqual(f.received(), ["--conversation", id]);
  write(path.join(f.env.ANTIGRAVITY_HOME, "history.jsonl"),
    JSON.stringify({ workspace: root, timestamp: Date.now(), conversationId: id }) + "\n");
  assert.deepEqual(list(), [], "an explicit different workspace overrides a previous link");
});

test("a /clear-only session can resume in Claude but cannot start an empty handoff", posix, () => {
  const f = fixture();
  f.claude("OLDER_PRIVATE_REQUEST", 10);
  const cleared = f.claude("<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>", 20);
  f.env.TURNWEAVE_CODEX_COMPANION = path.join(f.home, "companion.mjs");
  write(f.env.TURNWEAVE_CODEX_COMPANION, 'throw new Error("unexpected import");\n');
  for (const flags of [[], ["--no-import"]]) {
    const output = f.pick("p" + enter + down + enter + "q", "claude", ...flags);
    assert.match(output, /No conversation text/);
    assert.match(output, /Found \/clear\. Choose an earlier session/);
    assert.match(output, /Resume only/);
    assert.match(output, /Codex +· Handoff unavailable/);
    assert.doesNotMatch(output, /OLDER_PRIVATE_REQUEST|command-name|Import Claude history/);
    assert.equal(fs.existsSync(statePath(f.cwd)), false);
    assert.equal(fs.existsSync(path.join(f.home, "received")), false);
  }
  f.pick(enter + enter, "claude");
  assert.deepEqual(f.received(), ["claude", "main", "--resume", cleared]);
  f.pick(enter + back + down + enter + down + enter, "claude", "--no-import");
  assert.match(f.received().join("\n"), /OLDER_PRIVATE_REQUEST/);
  assert.equal(loadState(f.cwd).lanes.main.agents.claude.id, cleared);
});

test("Claude previews distinguish non-text records from command and handoff text", () => {
  for (const [content, hint] of [
    [[{ type: "image", source: { data: "PRIVATE" } }], /Non-text records/],
    [[{ type: "tool_result", content: "PRIVATE" }], /Non-text records/],
    ["<command-name>/help</command-name><command-args>PRIVATE</command-args>", /Local commands/],
    ["[Turnweave Context Update]\nPRIVATE", /setup or handoff text/],
  ]) {
    const f = fixture();
    f.claude(content);
    const result = f.pick("p" + enter + down + back + "q", "claude");
    assert.match(result, hint);
    assert.match(result, /Handoff unavailable/);
    assert.match(result, /Resume only/);
    assert.doesNotMatch(result, /PRIVATE/);
    assert.equal(fs.existsSync(statePath(f.cwd)), false);
  }
});

test("a Claude command notice does not hide a separate user text block", posix, () => {
  const f = fixture();
  f.claude([
    { type: "text", text: "<local-command-caveat>PRIVATE</local-command-caveat>" },
    { type: "text", text: "<command-name>/clear</command-name>" },
    { type: "text", text: "<command-args>PRIVATE</command-args>" },
    { type: "tool_result", content: "PRIVATE" },
    { type: "text", text: "REAL_TASK" },
  ]);
  const result = f.pick("p" + enter + down + enter, "claude", "--no-import");
  assert.match(result, /REAL_TASK/);
  assert.doesNotMatch(result, /PRIVATE|Resume only|Handoff unavailable/);
  const prompt = f.received().join("\n");
  assert.match(prompt, /REAL_TASK/);
  assert.doesNotMatch(prompt, /PRIVATE|command-args|\/clear/);
});
