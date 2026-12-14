import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runSmoke } from "../src/smoke.mjs";

const probe = source => runSmoke({ cmd: process.execPath, args: ["-e", source] });

test("live probes require the exact reply and a successful exit", () => {
  assert.equal(probe("console.log('\\x1b[32mturnweave-ok\\x1b[0m')").ok, true);
  assert.equal(probe("console.log('Reply with exactly: turnweave-ok')").reason, "reply");
  assert.equal(probe("console.log('turnweave-ok'); process.exitCode = 1").ok, false);
  assert.equal(probe("console.error('turnweave-ok')").ok, false);
});

test("live probe failure reports are bounded and contain no provider output", () => {
  for (const [message, reason] of [["PERMISSION_DENIED (code 403)", "permission"], ["not logged in", "auth"],
    ["HTTP 429", "limit"], ["unknown error", "process"]]) {
    const result = probe("console.error(" + JSON.stringify(message + " PRIVATE_ACCOUNT") + "); process.exitCode = 3");
    assert.equal(result.reason, reason);
    assert.equal(result.ok, false);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_ACCOUNT/);
  }
  assert.doesNotMatch(JSON.stringify(probe("console.log('PRIVATE_ACCOUNT')")), /PRIVATE_ACCOUNT/);
});

test("diagnostic sessions run outside the project and clean up the temporary directory", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "tw-probe-"));
  const record = path.join(base, "cwd");
  try {
    const result = probe("require('fs').writeFileSync(" + JSON.stringify(record) + ", process.cwd());" +
      "if (!process.env.CODEX_THREAD_ID && !process.env.TURNWEAVE_LANE) console.log('turnweave-ok')");
    assert.ok(result.ok);
    const cwd = fs.readFileSync(record, "utf8");
    assert.notEqual(cwd, process.cwd());
    assert.equal(fs.existsSync(cwd), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
