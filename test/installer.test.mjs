import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const installer = fs.readFileSync(new URL("../install.sh", import.meta.url), "utf8");
const version = installer.match(/^version=(\d+\.\d+\.\d+)$/m)[1];
const nodeVersion = installer.match(/^node_version=([\d.]+)$/m)[1];

// Only the download transport and pinned digests are substituted. Exercise the
// real shell, checksum utility, tar, npm (offline), Node and installed launcher.
function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "turnweave install-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const prefix = path.join(home, ".local");
  const cli = path.join(prefix, "bin/turnweave");
  const app = path.join(prefix, "lib/turnweave");
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode: 0o755 });
  };
  function archive(name, folder, files) {
    const cwd = path.join(home, name);
    for (const [file, text] of Object.entries(files)) write(path.join(cwd, folder, file), text);
    const output = path.join(home, name + ".tgz");
    execFileSync("tar", ["-czf", output, folder], { cwd });
    return createHash("sha256").update(fs.readFileSync(output)).digest("hex");
  }
  const core = archive("core", "package", {
    "package.json": JSON.stringify({ name: "turnweave", version, dependencies: { koffi: "1.0.0" },
      bundledDependencies: ["koffi"], scripts: { postinstall: "exit 1" } }),
    "bin/turnweave.mjs": 'console.log(process.argv[2] === "--version" ? "' + version + '" : JSON.stringify(process.argv.slice(2)));',
    "node_modules/koffi/package.json": '{"name":"koffi","version":"1.0.0"}',
    "node_modules/koffi/index.js": "module.exports = {};",
  });
  const mcp = archive("mcp", "package", {
    "package.json": JSON.stringify({ name: "turnweave-mcp", version, main: "index.mjs" }),
    "index.mjs": "export function runMcp() {}",
  });
  const runtime = archive("node", "node-v" + nodeVersion + "-linux-x64", {
    "bin/node": '#!/bin/sh\nexec "$TEST_NODE" "$@"\n',
    LICENSE: "test runtime license",
  });
  // The private runtime archive above represents Linux x64 on every CI host.
  write(path.join(home, "tools/uname"), '#!/bin/sh\ncase "$1" in -s) echo Linux ;; -m) echo x86_64 ;; esac\n');
  const script = installer.replace(/^cli_sha=[0-9a-f]{64}$/m, "cli_sha=" + core)
    .replace(/^mcp_sha=[0-9a-f]{64}$/m, "mcp_sha=" + mcp)
    .replace(/(platform=linux-x64; digest=)[0-9a-f]{64}/, "$1" + runtime);

  write(path.join(home, "tools/curl"), `#!/bin/sh
set -eu
while [ "$1" != --output ]; do shift; done
case "$3" in
  https://registry.npmjs.org/*) if [ -f "$HOME/missing" ]; then exit 22; fi ;;
  https://github.com/*) echo "$3" >> "$HOME/mirrors" ;;
esac
case "$3" in
  https://registry.npmjs.org/turnweave/-/turnweave-${version}.tgz) file=core ;;
  https://registry.npmjs.org/turnweave-mcp/-/turnweave-mcp-${version}.tgz) file=mcp ;;
  https://github.com/huang-ml/turnweave/releases/download/v${version}/turnweave-${version}.tgz) file=core ;;
  https://github.com/huang-ml/turnweave/releases/download/v${version}/turnweave-mcp-${version}.tgz) file=mcp ;;
  https://nodejs.org/dist/v${nodeVersion}/node-v${nodeVersion}-linux-x64.tar.gz) file=node ;;
  *) exit 22 ;;
esac
cp "$HOME/$file.tgz" "$2"
`);
  const run = (...args) => spawnSync("bash", ["-s", "--", ...args], {
    cwd: home, encoding: "utf8", input: script, timeout: 30000,
    env: { HOME: home, PATH: path.join(home, "tools") + ":" + process.env.PATH,
      npm_config_offline: "true", TEST_NODE: process.execPath },
  });
  return { home, prefix, app, cli, write, run };
}

test("piped installation handles spaces, forwards arguments and leaves the shell alone", t => {
  const { run, home, cli, app } = fixture(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /export PATH=/);
  assert.equal(fs.existsSync(path.join(app, "node_modules/turnweave-mcp")), false);
  assert.equal(fs.existsSync(path.join(home, ".bashrc")), false);
  const args = ["handoff", "one argument", "$HOME"];
  assert.deepEqual(JSON.parse(execFileSync(cli, args, { encoding: "utf8" })), args);
});

test("an incompatible Node triggers a private runtime and MCP survives a reinstall", t => {
  const { run, home, write } = fixture(t);
  write(path.join(home, "tools/node"), "#!/bin/sh\nexit 1\n");
  const prefix = path.join(home, "custom prefix");
  for (const args of [["--with-mcp"], []]) {
    const result = run("--prefix", prefix, ...args);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /MCP companion installed/);
    assert.equal(fs.existsSync(path.join(prefix, "bin/node")), false);
    assert.equal(fs.existsSync(path.join(prefix, "lib/turnweave/NODE_LICENSE")), true);
    assert.equal(fs.existsSync(path.join(prefix, "lib/.turnweave-install")), false);
  }
});

test("missing npm archives fall back to the matching GitHub release with the same pinned digests", t => {
  const { home, run, cli, write } = fixture(t);
  write(path.join(home, "missing"), "");
  const first = run("--with-mcp");
  assert.equal(first.status, 0, first.stderr);
  assert.equal(fs.readFileSync(path.join(home, "mirrors"), "utf8").trim().split("\n").length, 2);
  fs.appendFileSync(path.join(home, "mcp.tgz"), "damaged");
  const second = run();
  assert.notEqual(second.status, 0);
  assert.match(second.stderr, /SHA-256 mismatch for https:\/\/github\.com/);
  // Node 18 uses the private runtime fixture when installing the MCP companion.
  const env = { ...process.env, TEST_NODE: process.execPath };
  assert.equal(execFileSync(cli, ["--version"], { encoding: "utf8", env }).trim(), version);
});

test("a corrupted download leaves the installed command and existing files intact", t => {
  const { home, run, cli, prefix } = fixture(t);
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  fs.appendFileSync(path.join(home, "core.tgz"), "damaged");
  const result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /SHA-256 mismatch/);
  assert.equal(fs.existsSync(path.join(home, "mirrors")), false);
  assert.equal(execFileSync(cli, ["--version"], { encoding: "utf8" }).trim(), version);
  assert.equal(fs.existsSync(path.join(prefix, "lib/.turnweave-install")), false);
});

test("a failed activation restores a previous installation and cleans up a first install", t => {
  const { run, home, cli, app, write } = fixture(t);
  const installed = run();
  assert.equal(installed.status, 0, installed.stderr);
  const original = fs.statSync(app).ino;
  write(path.join(home, "tools/mv"), '#!/bin/sh\ncase "$1" in */new) exit 1 ;; esac\nexec /bin/mv "$@"\n');
  assert.notEqual(run().status, 0);
  assert.equal(fs.statSync(app).ino, original);
  assert.equal(execFileSync(cli, ["--version"], { encoding: "utf8" }).trim(), version);
  const fresh = path.join(home, "fresh");
  assert.notEqual(run("--prefix", fresh).status, 0);
  assert.deepEqual(fs.readdirSync(path.join(fresh, "bin")), []);
  assert.deepEqual(fs.readdirSync(path.join(fresh, "lib")), []);
});

test("usage, invalid options and conflicting installations never overwrite user files", t => {
  const { run, prefix, cli, write, home } = fixture(t);
  assert.equal(run("--help").status, 0);
  for (const args of [["--unknown"], ["--prefix"], ["--prefix", "relative"]]) {
    assert.notEqual(run(...args).status, 0);
  }
  assert.equal(fs.existsSync(prefix), false);
  write(cli, "existing command");
  assert.match(run().stderr, /Refusing to replace/);
  assert.equal(fs.readFileSync(cli, "utf8"), "existing command");
  const other = path.join(home, "other");
  write(path.join(other, "lib/turnweave/data"), "keep");
  assert.match(run("--prefix", other).stderr, /Refusing to replace/);
  assert.equal(fs.readFileSync(path.join(other, "lib/turnweave/data"), "utf8"), "keep");
});
