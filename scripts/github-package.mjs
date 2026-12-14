// Build the GitHub Packages variant from a locally packed npm artifact.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parsePackResult } from "../src/npm-pack.mjs";

export function packGitHubVariant(pack, destination) {
  assert.ok(["turnweave", "turnweave-mcp"].includes(pack.name));
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "turnweave-scoped-"));
  const cwd = path.join(temporary, "package");
  const unpack = (archive, dir) => execFileSync("tar", ["-xzf", path.join(destination, archive), "-C", dir]);
  try {
    unpack(pack.filename, temporary);
    const file = path.join(cwd, "package.json");
    const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(pkg.name, pack.name);
    assert.equal(pkg.version, pack.version);
    pkg.name = `@huang-ml/${pkg.name}`;
    pkg.publishConfig.registry = "https://npm.pkg.github.com";
    fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
    const args = ["pack", "--ignore-scripts", "--json", "--pack-destination", destination];
    const raw = execFileSync("npm", args, { cwd, encoding: "utf8", timeout: 120000 });
    const scoped = parsePackResult(raw, pkg.name);
    assert.equal(scoped.version, pack.version);
    const paths = result => result.files.map(entry => entry.path).sort();
    assert.deepEqual(paths(scoped), paths(pack));
    const check = path.join(temporary, "check");
    fs.mkdirSync(check);
    unpack(scoped.filename, check);
    for (const name of paths(pack)) {
      const actual = fs.readFileSync(path.join(check, "package", name));
      if (name === "package.json") assert.deepEqual(JSON.parse(actual), pkg);
      else assert.deepEqual(actual, fs.readFileSync(path.join(cwd, name)), name);
    }
    return scoped;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
