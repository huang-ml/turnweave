import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("syntax checks fail for nested source errors and skip installed dependencies", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "turnweave check "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const check = path.join(root, "scripts", "check.mjs");
  for (const dir of ["bin", "scripts", "src/nested", "packages/mcp/node_modules", "test"]) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  fs.copyFileSync(new URL("../scripts/check.mjs", import.meta.url), check);
  const invalid = "export const = 1;";
  fs.writeFileSync(path.join(root, "packages/mcp/node_modules/bad.mjs"), invalid);
  const run = () => spawnSync(process.execPath, [check], { encoding: "utf8", timeout: 10000 });
  const clean = run();
  assert.equal(clean.status, 0, clean.stderr);
  fs.writeFileSync(path.join(root, "src/nested/broken.mjs"), invalid);
  const broken = run();
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /broken\.mjs/);
  assert.match(broken.stderr, /SyntaxError/);
});
