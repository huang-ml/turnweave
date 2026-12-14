import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const translations = fs.readdirSync(path.join(root, "docs/i18n"))
  .filter(name => /^README\..+\.md$/.test(name))
  .map(name => "docs/i18n/" + name);
const readmes = ["README.md", ...translations];
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const links = text => [...text.matchAll(/\]\(([^)\s]+)\)/g)].map(match => match[1]);
const commands = text => [...text.matchAll(/^```bash\n([\s\S]*?)^```$/gm)].map(match => match[1]);

test("each translated quick start uses the same commands, banner and language links", () => {
  const expected = commands(read("README.md"));
  assert.ok(expected.length && translations.length);
  for (const file of readmes) {
    const text = read(file);
    assert.deepEqual(commands(text), expected, file);
    const targets = links(text).map(link => path.posix.join(path.posix.dirname(file), link));
    for (const target of [...readmes, "docs/assets/turnweave.webp"]) {
      if (target !== file) assert.ok(targets.includes(target), file + " is missing " + target);
    }
  }
});

test("local links and images resolve from each README and topic guide", () => {
  const guides = fs.readdirSync(path.join(root, "docs/site")).filter(name => name.endsWith(".md"));
  for (const file of [...readmes, "docs/README.md", ...guides.map(name => "docs/site/" + name)]) {
    for (const link of links(read(file))) {
      if (/^(?:https?:|#)/.test(link)) continue;
      const target = path.resolve(root, path.dirname(file), link.split("#")[0]);
      assert.ok(target.startsWith(root) && fs.existsSync(target), file + " has a broken link to " + link);
    }
  }
});

test("the reference covers every CLI command without contacting a publishing service", () => {
  const output = execFileSync(process.execPath, ["scripts/publish-docs.mjs", "--dry-run"], {
    cwd: root, encoding: "utf8", env: { ...process.env, CONTENT_API_URL: "", CONTENT_API_TOKEN: "" },
  });
  assert.match(output, /Dry run: nothing published\./);
  assert.match(output, /^project-context: 4 commands,/m);
});
