import assert from "node:assert/strict";
import test, { after } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tw-context-")));
after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.CLAUDE_CONFIG_DIR = path.join(root, "claude");
delete process.env.CLAUDE_CODE_PROJECT_DIR_NAME;
delete process.env.TURNWEAVE_LAUNCHER;
const bin = fileURLToPath(new URL("../bin/turnweave.mjs", import.meta.url));
const { collectContext } = await import("../src/context/index.mjs");
const { projectMemory } = await import("../src/context/memory.mjs");
const { claudeProjectDir } = await import("../src/util.mjs");
const { loadState, safeCheckpointPath } = await import("../src/state.mjs");
const { handoff } = await import("../src/handoff.mjs");

function write(dir, file, text) {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
}
function fixture() {
  const dir = fs.mkdtempSync(path.join(root, "project-"));
  const id = randomUUID();
  write(claudeProjectDir(dir), id + ".jsonl", JSON.stringify({
    sessionId: id, cwd: dir, type: "user", timestamp: new Date().toISOString(), message: { content: "FIXTURE_USER" },
  }) + "\n");
  return { dir, id, args: ["handoff", "codex", "--from", "claude", "--session", id, "--no-import"] };
}
function run(dir, args, success = true, env = {}) {
  const result = spawnSync(process.execPath, [bin, ...args], { cwd: dir,
    env: { ...process.env, ...env }, encoding: "utf8", timeout: 20000 });
  assert.equal(result.status === 0, success, result.stderr + result.stdout.slice(0, 150));
  return result.stdout + result.stderr;
}
const query = (dir, ...args) => JSON.parse(run(dir, ["context", ...args, "--json"]));
const inspect = (dir, opts = {}, agent = "claude") => collectContext(dir, agent, null,
  { includeProject: true, showContent: true, ...opts }, true);
const content = r => r.contents.map(x => x.text).join("\n");
const pending = dir => fs.readFileSync(safeCheckpointPath(dir, loadState(dir).pendingInjection.deltaFile), "utf8");

test("context scan is metadata only, imports respect scope and rules stay conditional", () => {
  const { dir } = fixture();
  write(dir, "CLAUDE.md", "ROOT_NOTE\n@guide.md\n@../outside.md\n");
  write(dir, "guide.md", "SHARED_TEXT\n@CLAUDE.md\n");
  write(dir, ".claude/CLAUDE.md", "NESTED_CONFIG\n@../guide.md");
  write(dir, "CLAUDE.local.md", "PRIVATE_OVERRIDE");
  write(dir, ".claude/rules/always.md", "ALL_FILES");
  write(dir, ".claude/rules/api/js.md", "---\npaths:\n  - src/**/*.{js,ts}\n---\nTYPESCRIPT");
  write(dir, "src/CLAUDE.md", "CHILD_TEXT");
  write(root, "outside.md", "OUTSIDE_NOTE");
  const meta = query(dir, "scan", "claude");
  assert.doesNotMatch(JSON.stringify(meta), /ROOT_NOTE|NESTED_CONFIG|SHARED_TEXT|OUTSIDE_NOTE|PRIVATE_OVERRIDE/);
  assert.equal(meta.deferred.length, 2);
  assert.equal(meta.warnings.length, 1);
  const plain = content(inspect(dir));
  for (const marker of ["ROOT_NOTE", "NESTED_CONFIG", "SHARED_TEXT", "ALL_FILES"]) assert.ok(plain.includes(marker));
  assert.equal(plain.match(/SHARED_TEXT/g).length, 1);
  assert.doesNotMatch(plain, /OUTSIDE_NOTE|PRIVATE_OVERRIDE|CHILD_TEXT|TYPESCRIPT/);
  const targeted = content(inspect(dir, { paths: ["src/main.ts"], includeLocal: true }));
  for (const marker of ["PRIVATE_OVERRIDE", "CHILD_TEXT", "TYPESCRIPT"]) assert.ok(targeted.includes(marker));
  assert.doesNotMatch(targeted, /paths:|OUTSIDE_NOTE/);
  assert.equal(loadState(dir), null);
});

test("review hash pins selected files before import, delivery and subsequent lane diff", () => {
  const { dir, args, id } = fixture();
  write(dir, "CLAUDE.md", "CURRENT_DESIGN");
  write(dir, ".claude/CLAUDE.md", "OTHER_POLICY");
  const select = ["--include-project", "--context-file", "CLAUDE.md"];
  const dry = run(dir, [...args, ...select, "--dry-run"]);
  assert.doesNotMatch(dry, /CURRENT_DESIGN|OTHER_POLICY|FIXTURE_USER/);
  const hash = dry.match(/Review hash ([a-f0-9]{64})/)[1];
  assert.match(run(dir, [...args, ...select, "--dry-run", "--show-content"]), /CURRENT_DESIGN/);
  run(dir, [...args, ...select, "--show-content"], false);
  const nativePreview = run(dir, [...args.slice(0, -1), ...select, "--dry-run"]);
  assert.match(nativePreview, /tool inputs, outputs/);
  write(dir, "CLAUDE.md", "UPDATED_DESIGN");
  let transferred = false;
  assert.throws(() => handoff(dir, "codex", { session: id, from: "claude", includeProject: true, contextHash: hash,
    contextFiles: ["CLAUDE.md"], transfer() { transferred = true; } }), /changed/);
  assert.equal(transferred, false);
  assert.equal(loadState(dir), null);
  write(dir, "CLAUDE.md", "CURRENT_DESIGN");
  run(dir, [...args, ...select, "--context-hash", hash]);
  assert.match(pending(dir), /CURRENT_DESIGN/);
  assert.doesNotMatch(pending(dir), /OTHER_POLICY/);
  assert.doesNotMatch(JSON.stringify(loadState(dir)), /CURRENT_DESIGN/);
  write(dir, "CLAUDE.md", "LATEST_DESIGN");
  const report = query(dir, "diff", "claude", "codex", "--prepared");
  assert.deepEqual(report.prepared.changed, ["CLAUDE.md"]);
  assert.deepEqual(report.prepared.added, [".claude/CLAUDE.md"]);
});

test("defaults never import project contents and a limited budget preserves the full snapshot", () => {
  const { dir, args } = fixture();
  write(dir, "CLAUDE.md", "SMALL_POLICY");
  write(dir, ".claude/rules/large.md", "LONG_POLICY" + "đ".repeat(16000));
  run(dir, args);
  assert.doesNotMatch(pending(dir), /SMALL_POLICY|LONG_POLICY/);
  const output = run(dir, [...args, "--include-project", "--context-budget", "512"]);
  assert.match(output, /Checkpoint only.*large\.md/);
  assert.match(pending(dir), /SMALL_POLICY/);
  assert.doesNotMatch(pending(dir), /LONG_POLICY/);
  const file = pending(dir).match(/^Full context checkpoint: (.+)$/m)[1];
  assert.ok(fs.readFileSync(file, "utf8").includes("LONG_POLICY" + "đ".repeat(16000)));
});

test("Claude shared repository memory works from subdirectories and linked worktrees", () => {
  const { dir } = fixture();
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "fixture");
  const worktree = path.join(root, "second");
  git("worktree", "add", "--detach", "-q", worktree);
  const sub = path.join(dir, "client");
  fs.mkdirSync(sub);
  write(claudeProjectDir(dir), "memory/MEMORY.md", "ROOT_MEMORY");
  for (const cwd of [sub, worktree]) assert.equal(projectMemory(cwd).entries[0].text, "ROOT_MEMORY");
});

test("memory startup boundary, explicit notes, full opt-in and trusted custom location", () => {
  const { dir, args } = fixture();
  const mem = path.join(root, "custom-memory");
  write(mem, "MEMORY.md", "LINE\n".repeat(200) + "AFTER_LIMIT");
  write(mem, "notes.md", "TOPIC_NOTES");
  const home = path.join(root, "configured");
  write(home, "settings.json", JSON.stringify({ autoMemoryDirectory: mem }));
  const env = { CLAUDE_CONFIG_DIR: home };
  const info = JSON.parse(run(dir, ["context","inspect","claude","--include-memory","--json","--show-content"], true, env));
  assert.equal(info.memory.limited, true);
  assert.doesNotMatch(content(info), /TOPIC_NOTES|AFTER_LIMIT/);
  const include = ["--include-memory","--memory-dir",mem];
  run(dir, [...args, ...include, "--memory-note", "notes.md", "--full-memory"]);
  assert.match(pending(dir), /TOPIC_NOTES/);
  assert.match(pending(dir), /AFTER_LIMIT/);
  write(mem, "MEMORY.md", "計".repeat(20000));
  const entry = projectMemory(dir, { memoryDir: mem }).entries[0];
  assert.ok(Buffer.byteLength(entry.text) <= 25 * 1024 && !entry.text.includes("�"));
  run(dir, [...args, ...include, "--memory-note", "../outside.md"], false);
  run(dir, [...args, "--memory-note", "notes.md"], false);
});

test("memory-only previews and prepared diffs use the exact handoff selection", () => {
  const { dir, args } = fixture();
  write(dir, ".claude/CLAUDE.md", "UNRELATED_INSTRUCTIONS");
  write(dir, "AGENTS.md", "OTHER_INSTRUCTIONS");
  const memory = path.join(root, "memory-only");
  write(memory, "MEMORY.md", "SELECTED_MEMORY");
  const flags = ["--include-memory", "--memory-dir", memory];
  const preview = query(dir, "inspect", "claude", "codex", "--no-project", ...flags);
  assert.deepEqual(preview.files.map(f => f.path), ["memory/MEMORY.md"]);
  run(dir, [...args, ...flags, "--context-hash", preview.hash]);
  assert.match(pending(dir), /SELECTED_MEMORY/);
  assert.doesNotMatch(pending(dir), /UNRELATED_INSTRUCTIONS|OTHER_INSTRUCTIONS/);
  write(memory, "MEMORY.md", "UPDATED_MEMORY");
  const report = query(dir, "diff", "claude", "codex", "--no-project", "--prepared", ...flags);
  assert.deepEqual(report.prepared, { added: [], changed: ["memory/MEMORY.md"], common: [], removed: [] });
});

test("compare MCP names without exporting settings, credentials or commands", () => {
  const { dir, args } = fixture();
  write(dir, ".mcp.json", JSON.stringify({ mcpServers: {
    example: { command: "PRIVATE_COMMAND", env: { KEY: "PRIVATE_VALUE" } }, common: { url: "PRIVATE_URL" },
  }}));
  write(dir, ".codex/config.toml", '[mcp_servers.common]\ncommand="LOCAL_SERVER"\n[mcp_servers.another]\ncommand="LOCAL_SERVER"');
  write(dir, "opencode.jsonc", '{// test\\n"mcp":{"common":{"enabled":true},"off":{"enabled":false}}}'.replace("\\n","\n"));
  const report = query(dir, "diff", "claude", "codex");
  assert.deepEqual(report.compatibility.missingMcp, ["example"]);
  assert.deepEqual(report.compatibility.commonMcp, ["common"]);
  assert.deepEqual(report.compatibility.targetOnlyMcp, ["another"]);
  assert.deepEqual(inspect(dir, {}, "opencode").servers, ["common"]);
  run(dir, [...args, "--include-mcp"]);
  assert.match(pending(dir), /common, example/);
  assert.doesNotMatch(JSON.stringify(report) + pending(dir), /PRIVATE_|LOCAL_SERVER/);
});

test("portable skill preview, opt-in transfer, install without vendor permissions, refusal to overwrite", () => {
  const { dir, args } = fixture();
  const skill = ".claude/skills/example/SKILL.md";
  write(dir, skill, "---\nname: example\ndescription: Example\nallowed-tools: PRIVATE_TOOL\n---\nPORTABLE_TEXT");
  const sync = ["context", "sync", "claude", "codex", "--skill", "example"];
  const dest = path.join(dir, ".agents/skills/example/SKILL.md");
  assert.doesNotMatch(run(dir, sync), /PRIVATE_TOOL|PORTABLE_TEXT/);
  assert.equal(fs.existsSync(dest), false);
  run(dir, [...args, "--include-skill", "example"]);
  assert.match(pending(dir), /PORTABLE_TEXT/);
  assert.doesNotMatch(pending(dir), /PRIVATE_TOOL/);
  run(dir, [...sync, "--apply"]);
  assert.match(fs.readFileSync(dest, "utf8"), /PORTABLE_TEXT/);
  assert.doesNotMatch(fs.readFileSync(dest, "utf8"), /PRIVATE_TOOL/);
  run(dir, [...sync, "--apply"], false);
  assert.equal(fs.readFileSync(path.join(dir, skill), "utf8").includes("PRIVATE_TOOL"), true);
});

test("reject linked files, traversal, malformed rules and ambiguous options before a handoff", () => {
  const { dir, args } = fixture();
  write(dir, ".claude/rules/bad.md", "---\npaths: [\n---\nBODY");
  const on = [...args, "--include-project"];
  run(dir, on, false);
  fs.unlinkSync(path.join(dir,".claude/rules/bad.md"));
  write(dir, "CLAUDE.md", "SAFE_SAMPLE");
  for (const extra of [["--path","../outside.md"], ["--context-file","../outside.md"], ["--context-budget","-2"]]) {
    run(dir, [...on, ...extra], false);
  }
  if (process.platform !== "win32") {
    fs.symlinkSync(path.join(dir, "CLAUDE.md"), path.join(dir, ".claude/CLAUDE.md"));
    run(dir, on, false);
  }
  assert.equal(loadState(dir), null);
});

test("all five built-in agents have context discovery and respect Codex override order", () => {
  const { dir } = fixture();
  write(dir, "AGENTS.md", "SHARED_TEXT");
  write(dir, "AGENTS.override.md", "OVERRIDE_TEXT");
  const scan = query(dir, "scan");
  assert.equal(scan.length, 5);
  for (const result of scan) assert.ok(result.files.length);
  assert.equal(content(inspect(dir, {}, "codex")), "OVERRIDE_TEXT");
});
