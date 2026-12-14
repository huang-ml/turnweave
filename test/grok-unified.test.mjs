import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import * as grok from "../src/agents/grok.mjs";
import { parseGrokExport } from "../src/agents/grok-unified.mjs";
import { handoff } from "../src/handoff.mjs";
import { loadState, safeCheckpointPath } from "../src/state.mjs";

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tw-grok-unified-")));
const previousHome = process.env.GROK_HOME, previousPath = process.env.PATH;
process.env.GROK_HOME = home;
after(() => {
  if (previousHome == null) delete process.env.GROK_HOME;
  else process.env.GROK_HOME = previousHome;
  process.env.PATH = previousPath;
  fs.rmSync(home, { recursive: true, force: true });
});

function fixture(project = fs.mkdtempSync(path.join(home, "project-")), extra = {}) {
  const id = randomUUID();
  const dir = path.join(home, "agent-host", "sessions", id);
  const meta = path.join(dir, "meta.json");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(meta, JSON.stringify({ schemaVersion: 1, sessionId: id, isArchived: false,
    createdAtMs: 1000, updatedAtMs: 2000, workspacePaths: [project], ...extra }));
  fs.writeFileSync(path.join(dir, "session.sqlite"), "Never use database contents as a transcript.");
  return { id, project, meta };
}

test("unified Grok discovery verifies UUID, primary project, archive state and creation time", () => {
  const { project, id } = fixture();
  const wrong = fixture(project, { workspacePaths: [home, project] });
  fixture(project, { isArchived: true });
  fixture(project, { sessionId: randomUUID() });
  fixture(project, { schemaVersion: 3 });
  assert.equal(grok.discover(project).id, id);
  assert.equal(grok.discover(project).deterministic, true);
  assert.equal(grok.refById(project, wrong.id), null);
  assert.equal(grok.hydrate(project, { id }).transcriptPath, null);
  assert.equal(grok.discoveryProbe(project).recognised, 1);
  assert.equal(grok.adoptStartedSession(project, { startedAt: new Date(1001).toISOString() }).length, 0);
  const recent = fixture(project, { updatedAtMs: 3000 });
  assert.equal(grok.discover(project).id, recent.id);
  assert.equal(grok.discover(project).deterministic, false);
  assert.equal(grok.idleAfter(grok.discover(project)), false);
});

test("official Markdown exports preserve normal headings and reject empty or unknown formats", () => {
  const text = "## User\r\n\r\nFirst\r\n## A heading\r\nText\r\n\r\n## Assistant\r\n\r\nSecond\r\n";
  assert.deepEqual(parseGrokExport(text), [
    { type: "user", content: "First\n## A heading\nText" }, { type: "assistant", content: "Second" },
  ]);
  const example = "~~~markdown\n## Assistant\nExample heading\n~~~";
  assert.deepEqual(parseGrokExport("## User\n\n" + example), [{ type: "user", content: example }]);
  for (const raw of ["", "## New format\nbody", "## User\n\n## Assistant\norphan"]) {
    assert.throws(() => parseGrokExport(raw), { code: "TURNWEAVE_TRANSCRIPT_UNREADABLE" });
  }
});

test("unified exports snapshot once, replay edited history and keep tool evidence separate",
  { skip: process.platform === "win32" }, () => {
    const { project, id, meta } = fixture();
    const output = path.join(project, "export.md");
    const transcript = "## User\n\nDECISION_REQUEST\n\n## Assistant\n\nDECISION_REPLY\n";
    const cli = path.join(home, "grok");
    fs.writeFileSync(cli, '#!/bin/sh\n[ "$1" = "--version" ] && { echo "fixture"; exit 0; }\n' +
      '[ "$1" = export ] && [ "$2" = "' + id + '" ] || exit 1\ncat export.md\n', { mode: 0o700 });
    process.env.PATH = home + path.delimiter + previousPath;
    fs.writeFileSync(output, transcript);
    const ref = grok.discover(project);
    const snap = grok.snapshotSource(ref), mark = grok.currentMark(snap);
    fs.writeFileSync(output, transcript + "\n## User\n\nADDED\n");
    assert.deepEqual(grok.activitySince(snap, mark).messages, []);
    assert.deepEqual(grok.activitySince(ref, mark).messages.map(r => r.text), ["ADDED"]);
    fs.writeFileSync(output, transcript.replace("REPLY", "EDIT"));
    assert.ok(grok.activitySince(ref, mark).sourceRewritten);
    const decision = handoff(project, "codex", { from: "grok", checkTarget() {} });
    assert.doesNotMatch(decision, /transcript file was not found/);
    const state = loadState(project);
    const delta = fs.readFileSync(safeCheckpointPath(project, state.pendingInjection.deltaFile), "utf8");
    assert.match(delta, /DECISION_EDIT/);
    assert.match(delta, /exported conversation text only/);
    assert.doesNotMatch(delta, /database contents|history could not be read/);
    assert.equal(state.pendingInjection.sources.grok.rows, 2);
    fs.writeFileSync(output, "## User\n\n[Turnweave Context Update]\n\n## Assistant\n\nReply\n");
    assert.equal(grok.parseProbe(ref).messages, 1, "report only the transferable messages");
    fs.writeFileSync(output, "invalid export");
    assert.equal(grok.parseProbe(ref).status, "unreadable");
    fs.writeFileSync(meta, JSON.stringify({}));
    assert.throws(() => grok.snapshotSource(ref), { code: "TURNWEAVE_TRANSCRIPT_UNREADABLE" });
  });

test("a newer Grok turn and an incomplete event keep the launcher waiting", () => {
  const eventsPath = path.join(home, "idle.jsonl");
  const ended = JSON.stringify({ type: "turn_ended", ts: "2026-12-14T11:00:00Z" }) + "\n";
  fs.writeFileSync(eventsPath, ended);
  assert.equal(grok.idleAfter({ eventsPath }), true);
  fs.appendFileSync(eventsPath, '{"type":"turn_started","ts":"2026-12-14T11:00:01Z"}\n');
  assert.equal(grok.idleAfter({ eventsPath }), false);
  fs.writeFileSync(eventsPath, ended + '{"type":');
  assert.equal(grok.idleAfter({ eventsPath }), false);
});
