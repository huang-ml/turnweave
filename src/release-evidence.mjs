import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { storageHome } from "./storage.mjs";
import { createDirDurable, TurnweaveError, readOwnedFile, writeJsonAtomic } from "./util.mjs";
import { parsePackResult } from "./npm-pack.mjs";

// A local acceptance receipt, not a signature or a substitute for human review.
export const RELEASE_EVIDENCE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const commonGates = [
  ["tests", ["npm", "test"]],
  ["syntax", ["npm", "run", "check"]],
  ["context", ["npm", "run", "eval"]],
  ["installed-package", ["npm", "run", "test:package"]],
  ["dependencies", ["npm", "audit"]],
  ["release-ci", ["node", "bin/turnweave.mjs", "release-check", "--ci", "--json"]],
];
export const BETA_GATES = [
  ...commonGates,
  ["github-packages", ["npm", "run", "test:github-packages"]],
  ["native-import", ["npm", "run", "test:native"]],
];
export const RELEASE_GATES = [
  ...BETA_GATES,
  ["agents", ["node", "bin/turnweave.mjs", "verify", "--all", "--json"]],
  ["live-context", ["node", "bin/turnweave.mjs", "eval", "--live", "codex", "--json"]],
];

const digest = (value) => createHash("sha256").update(value).digest("hex");
function refusal(message) {
  return new TurnweaveError(message, { code: "TURNWEAVE_RELEASE_EVIDENCE", operation: "verify release acceptance",
    nextCommand: "turnweave release-prepare" });
}

// Opt in explicitly. A beta receipt must never authorize a stable version,
// a different package pair or a publication under the latest tag.
function requirePair(root, beta) {
  const tag = beta ? "beta" : "latest";
  const version = beta ? /^\d+\.\d+\.\d+-beta\.\d+$/ : /^\d+\.\d+\.\d+$/;
  const primary = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const companion = JSON.parse(fs.readFileSync(path.join(root, "packages/mcp/package.json"), "utf8"));
  if (primary.name !== "turnweave" || companion.name !== "turnweave-mcp" ||
      !version.test(primary.version) || primary.version !== companion.version ||
      primary.publishConfig?.tag !== tag || companion.publishConfig?.tag !== tag ||
      (process.env.npm_config_tag && process.env.npm_config_tag !== tag)) {
    throw refusal(beta ? "Beta acceptance requires matching Turnweave beta versions and the beta dist-tag for both packages."
      : "Stable acceptance requires matching Turnweave stable versions and the latest dist-tag for both packages.");
  }
}

function command(root, executable, args) {
  return execFileSync(executable, args, { cwd: root, encoding: "utf8", timeout: 120000, killSignal: "SIGKILL",
    maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export function releaseEvidencePath(root) {
  return path.join(storageHome(), "release-evidence", `${digest(fs.realpathSync(root))}.json`);
}

function fingerprint(root) {
  const git = (...args) => command(root, "git", args);
  const commit = git("rev-parse", "HEAD");
  if (git("status", "--porcelain", "--untracked-files=all")) throw refusal("Release acceptance requires a clean working tree.");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "turnweave-release-pack-"));
  try {
    const packages = [".", "packages/mcp"].map((directory) => {
      const location = path.join(root, directory);
      let pkg;
      try { pkg = JSON.parse(fs.readFileSync(path.join(location, "package.json"), "utf8")); }
      catch { throw refusal("Both core and MCP companion manifests are required for release acceptance."); }
      // Unseen publish-time rewrites would invalidate the accepted hashes.
      for (const hook of ["prepack", "prepare", "postpack"]) {
        if (pkg.scripts?.[hook]) throw refusal(`Release evidence does not permit a ${hook} lifecycle script; build before preparing acceptance.`);
      }
      // An outer npm publish --dry-run still needs real temporary bytes for verification.
      const pack = parsePackResult(command(location, "npm", ["pack", "--no-dry-run", "--ignore-scripts", "--json", "--pack-destination", temporary]), pkg.name);
      if (!pack?.filename || path.basename(pack.filename) !== pack.filename) throw refusal("npm returned an invalid package filename.");
      return { directory, name: pkg.name, version: pkg.version,
        packageSha256: digest(fs.readFileSync(path.join(temporary, pack.filename))) };
    });
    if (git("rev-parse", "HEAD") !== commit || git("status", "--porcelain", "--untracked-files=all")) {
      throw refusal("The release tree changed while its package was being measured.");
    }
    return { commit, packages,
      node: process.version, npm: command(root, "npm", ["--version"]), platform: process.platform, arch: process.arch };
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}

function runGate(root, [, [executable, ...args]]) {
  execFileSync(executable === "node" ? process.execPath : executable, args, {
    cwd: root, stdio: "inherit", timeout: 20 * 60 * 1000, killSignal: "SIGKILL",
    env: { ...process.env, TURNWEAVE_ADAPTERS: "" },
  });
}

export function prepareReleaseEvidence(root, { execute = runGate, beta = false } = {}) {
  root = fs.realpathSync(root);
  const file = releaseEvidencePath(root);
  // A failed recheck must not leave a previous success available for publishing.
  fs.rmSync(file, { force: true });
  requirePair(root, beta);
  const startedAt = new Date().toISOString();
  const binding = fingerprint(root);
  const gates = [];
  for (const gate of beta ? BETA_GATES : RELEASE_GATES) {
    try { execute(root, gate); }
    catch { throw refusal(`Release preparation failed at ${gate[0]}; no acceptance receipt was written.`); }
    gates.push({ name: gate[0], command: gate[1], completedAt: new Date().toISOString() });
  }
  if (JSON.stringify(fingerprint(root)) !== JSON.stringify(binding)) {
    throw refusal("Commit, package or toolchain changed during release preparation; rerun on the final candidate.");
  }
  const completedAt = new Date().toISOString();
  if (Date.parse(completedAt) - Date.parse(startedAt) > RELEASE_EVIDENCE_MAX_AGE_MS) {
    throw refusal("Release preparation exceeded the acceptance window; no receipt was written.");
  }
  const receipt = { schema: 2, profile: beta ? "beta" : "full", root, startedAt, completedAt, binding, gates };
  createDirDurable(path.dirname(file), { mode: 0o700 });
  writeJsonAtomic(file, receipt);
  return { passed: true, profile: receipt.profile, file, binding, completedAt };
}

export function verifyReleaseEvidence(root) {
  root = fs.realpathSync(root);
  const file = releaseEvidencePath(root);
  let receipt;
  try {
    receipt = JSON.parse(readOwnedFile(file, { encoding: "utf8" }));
  } catch { throw refusal("No readable release acceptance receipt. Run turnweave release-prepare on the final committed candidate."); }
  const start = Date.parse(receipt.startedAt), end = Date.parse(receipt.completedAt), now = Date.now();
  if (receipt.schema !== 2 || receipt.root !== root || !Number.isFinite(start) || !Number.isFinite(end) ||
      start > end || end > now || now - start > RELEASE_EVIDENCE_MAX_AGE_MS) {
    throw refusal("Release acceptance is invalid or older than 24 hours; rerun release-prepare.");
  }
  const profile = receipt.profile ?? "full"; // Receipts predating beta always required the live gates.
  if (!["full", "beta"].includes(profile)) throw refusal("Unknown release acceptance profile.");
  const required = profile === "beta" ? BETA_GATES : RELEASE_GATES;
  if (!Array.isArray(receipt.gates) || receipt.gates.length !== required.length ||
      required.some(([name, cmd], i) => {
        const gate = receipt.gates[i], at = Date.parse(gate?.completedAt);
        return gate?.name !== name || JSON.stringify(gate.command) !== JSON.stringify(cmd) ||
          !Number.isFinite(at) || at < start || at > end;
      })) throw refusal("Release acceptance is missing required gates or uses an older gate policy.");
  requirePair(root, profile === "beta");
  if (JSON.stringify(receipt.binding) !== JSON.stringify(fingerprint(root))) {
    throw refusal("Release acceptance belongs to a different commit, package or toolchain.");
  }
  return { passed: true, profile, file, binding: receipt.binding, completedAt: receipt.completedAt };
}
