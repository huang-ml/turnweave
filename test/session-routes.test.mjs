// Exercise the real picker, handoff, launcher and hook with isolated native
// stores. Only vendor UIs and exports are simulated. No model is contacted.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { cli, fixture, write } from "./session-fixture.mjs";
import { loadState } from "../src/state.mjs";

const agents = ["claude", "codex", "grok", "antigravity", "opencode"];
const timestamp = "2026-08-01T01:00:00Z";
const jsonl = rows => rows.map(r => JSON.stringify(r)).join("\n") + "\n";

function simulators(f, source, content) {
  const { bin, env, cwd, home } = f;
  const sqlite = execFileSync("/bin/sh", ["-c", "command -v sqlite3"], { encoding: "utf8" }).trim();
  fs.symlinkSync(sqlite, path.join(bin, "sqlite3"));
  env.OPENCODE_DB = path.join(home, "demo.db");
  execFileSync(sqlite, [env.OPENCODE_DB, `
    CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT);
    CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, slug TEXT, directory TEXT,
      title TEXT, version TEXT, time_created INT, time_updated INT);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INT, time_updated INT, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, session_id TEXT, message_id TEXT, time_created INT, time_updated INT, data TEXT);
  `]);
  const id = randomUUID();
  const sessionID = "ses_demo";
  write(path.join(home, "catalog"), JSON.stringify(source === "opencode" ? [{ id: sessionID, directory: cwd, created: 1, updated: 1 }] : []));
  write(path.join(home, "export"), JSON.stringify({ info: { id: sessionID }, messages: [
    { info: { role: "user", sessionID, time: { created: 1 } }, parts: [{ type: "text", text: content, sessionID }] },
  ] }));
  write(path.join(bin, "opencode"), `#!/bin/sh
case "$1" in
  --version) echo 1.19.6 ;;
  session) /bin/cat "$HOME/catalog" ;;
  export) /bin/cat "$HOME/export" ;;
  --session) printf '%s\\n' "$2" > "$HOME/opened" ;;
  *) exit 9 ;;
esac
`);
  if (source !== "claude") {
    const transcript = path.join(home, "new-claude.jsonl");
    write(transcript, "");
    write(path.join(home, "input"), JSON.stringify({ cwd, session_id: randomUUID(), source: "startup", transcript_path: transcript }));
    env.TEST_CLI = fileURLToPath(cli);
    write(path.join(bin, "claude"), `#!/bin/sh
if [ "$1" = "--version" ]; then echo claude; exit 0; fi
test "$1" = "--plugin-dir" && test -f "$2/hooks/hooks.json" || exit 6
exec node "$TEST_CLI" internal-hook session-start < "$HOME/input" > "$HOME/delivered"
`);
  }
  switch (source) {
    case "claude": return f.claude(content);
    case "codex":
      write(path.join(env.CODEX_HOME, "sessions/2026/08/01", `rollout-2026-08-01T01-00-00-${id}.jsonl`), jsonl([
        { type: "session_meta", payload: { id, cwd }, timestamp },
        { type: "event_msg", payload: { type: "user_message", message: content }, timestamp },
      ]));
      break;
    case "grok": {
      const dir = path.join(env.GROK_HOME, "agent-host/sessions", id);
      write(path.join(dir, "meta.json"), JSON.stringify({ sessionId: id, schemaVersion: 1, createdAtMs: 1, updatedAtMs: 2, workspacePaths: [cwd] }));
      write(path.join(dir, "session.sqlite"), "");
      write(path.join(home, "grok.md"), `## User\n\n${content}\n`);
      write(path.join(bin, "grok"), '#!/bin/sh\n[ "$1" = export ] && /bin/cat "$HOME/grok.md"\n');
      break;
    }
    case "antigravity":
      write(path.join(env.ANTIGRAVITY_HOME, "history.jsonl"), jsonl([{ workspace: cwd, conversationId: id, timestamp: Date.now() }]));
      write(path.join(env.ANTIGRAVITY_HOME, "brain", id, ".system_generated/logs/transcript.jsonl"),
        jsonl([{ type: "USER_INPUT", step_index: 0, content: `<USER_REQUEST>${content}</USER_REQUEST>` }]));
      break;
    case "opencode": return sessionID;
  }
  return id;
}

for (const source of agents) for (const target of agents) {
  if (source === target) continue;
  test(`interactive ${source} → ${target} delivers the selected text through the expected channel`,
    { skip: process.platform === "win32" }, () => {
      const f = fixture();
      const content = `Tín hiệu ${source} ${randomUUID()}`;
      const selected = simulators(f, source, content);
      const output = f.pick(`\r${agents.indexOf(target) + 1}\r`, source, "--no-import");
      assert.ok(!output.includes(content));
      const state = loadState(f.cwd);
      assert.equal(state.agents[source].id, selected);
      assert.equal(state.activeAgent, target);
      let delivered;
      if (target === "claude") {
        assert.match(output, /Use bundled plugin once/);
        assert.equal(state.pendingInjection, null);
        assert.ok(state.knownBy.claude[source]);
        delivered = fs.readFileSync(path.join(f.home, "delivered"), "utf8");
      } else if (target === "opencode") {
        assert.equal(state.pendingInjection, null);
        const opened = fs.readFileSync(path.join(f.home, "opened"), "utf8").trim();
        assert.equal(state.agents.opencode.id, opened);
        delivered = execFileSync("sqlite3", [f.env.OPENCODE_DB, "SELECT json_extract(data, '$.text') FROM part;"], { encoding: "utf8" });
      } else {
        // A CLI that exits silently must leave the handoff retryable.
        assert.equal(state.pendingInjection.agent, target);
        assert.equal(state.pendingInjection.via, "prompt");
        assert.equal(state.knownBy[target], undefined);
        delivered = f.received().slice(2).join("\n");
      }
      assert.equal(delivered.split(content).length - 1, 1, "exactly one copy should arrive");
    });
}

for (const source of agents) {
  test(`${source} refuses a new handoff containing only a previous Turnweave update`,
    { skip: process.platform === "win32" }, () => {
      const f = fixture();
      const selected = simulators(f, source, "[Turnweave Context Update]\nPREVIOUS_PRIVATE_TEXT");
      const target = source === "codex" ? "grok" : "codex";
      const keys = `p\r${agents.indexOf(target) + 1}\rq`;
      const output = f.pick(keys, source, "--no-import");
      assert.match(output, /No conversation text/);
      assert.match(output, /Handoff unavailable/);
      assert.doesNotMatch(output, /PREVIOUS_PRIVATE_TEXT/);
      assert.equal(loadState(f.cwd), null);
      const args = ["handoff", target, "--from", source, "--session", selected];
      if (source === "claude") args.push("--no-import");
      for (const flags of [["--dry-run"], []]) {
        const result = f.run([...args, ...flags]);
        assert.equal(result.status, 1, result.stdout + result.stderr);
        assert.match(result.stderr, /No conversation text.*press p/);
        assert.doesNotMatch(result.stderr + result.stdout, /PREVIOUS_PRIVATE_TEXT/);
        assert.equal(loadState(f.cwd)?.pendingInjection ?? null, null);
        assert.equal(loadState(f.cwd)?.agents[source].id ?? null, null);
      }
    });
}
