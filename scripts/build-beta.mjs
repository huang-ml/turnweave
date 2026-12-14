// Package only a reviewed, still-clean commit. npm publication is separate.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyReleaseEvidence } from "../src/release-evidence.mjs";
import { parsePackResult } from "../src/npm-pack.mjs";
import { packGitHubVariant } from "./github-package.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const { binding } = verifyReleaseEvidence(root);
const version = binding.packages[0].version;
assert.match(version, /^\d+\.\d+\.\d+-beta\.\d+$/);
const destination = path.join(root, "dist", `v${version}`);
fs.mkdirSync(destination, { recursive: true });
const digest = file => createHash("sha256").update(fs.readFileSync(path.join(destination, file))).digest("hex");
const files = [];
for (const accepted of binding.packages) {
  const cwd = path.join(root, accepted.directory);
  const output = execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", destination],
    { cwd, timeout: 120000, encoding: "utf8" });
  const pack = parsePackResult(output, accepted.name);
  assert.equal(pack.version, version);
  assert.equal(digest(pack.filename), accepted.packageSha256);
  const scoped = packGitHubVariant(pack, destination);
  files.push(pack.filename, scoped.filename);
}
const zip = `turnweave-${version}.zip`;
execFileSync("git", ["archive", "--format=zip", `--prefix=turnweave-${version}/`,
  "-o", path.join(destination, zip), binding.commit], { cwd: root });
files.push(zip);
assert.deepEqual(verifyReleaseEvidence(root).binding, binding);
fs.writeFileSync(path.join(destination, "SHA256SUMS"), files.map(file => `${digest(file)}  ${file}\n`).join(""));
console.log(`Verified beta artifacts for ${binding.commit} in ${destination}`);
