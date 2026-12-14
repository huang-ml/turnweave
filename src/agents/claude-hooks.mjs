// Check only indicators used for the local session picker. Claude remains the
// authority on effective settings, trust and managed policy.
import path from "node:path";
import { createRequire } from "node:module";
import { CLAUDE_DIR, REPO_ROOT, fileExists, readJson, readRegularFile } from "../util.mjs";

const require = createRequire(import.meta.url);
const pluginId = "turnweave@turnweave";
const bundled = path.join(REPO_ROOT, "plugin");

export function claudeHooks(projectDir) {
  const files = [path.join(CLAUDE_DIR, "settings.json"),
    path.join(projectDir, ".claude", "settings.json"), path.join(projectDir, ".claude", "settings.local.json")];
  let disabled = false, enabled, manual = false;
  for (const file of files) {
    let settings;
    try {
      const errors = [];
      const text = readRegularFile(file, "utf8", { maxBytes: 1024 * 1024 });
      // Keep diagnostics usable even for a partial installation.
      settings = require("jsonc-parser").parse(text, errors, { allowTrailingComma: true });
      if (errors.length) return { problem: "Check the Claude settings file before loading hooks." };
    } catch (error) {
      if (error.code === "ENOENT") continue;
      return { problem: "Cannot check Claude hook settings. Check turnweave doctor." };
    }
    disabled = settings?.disableAllHooks ?? disabled;
    enabled = settings?.enabledPlugins?.[pluginId] ?? enabled;
    const groups = settings?.hooks?.SessionStart;
    if (Array.isArray(groups) && groups.some(g => Array.isArray(g?.hooks) && g.hooks.some(h =>
      h?.type === "command" && typeof h.command === "string" && /\bturnweave internal-hook session-start\b/.test(h.command)
    ))) manual = true;
  }
  if (disabled || enabled === false) return { problem: "Claude hooks or the Turnweave plugin are disabled in settings." };
  const records = readJson(path.join(CLAUDE_DIR, "plugins", "installed_plugins.json"))?.plugins?.[pluginId];
  const installed = Array.isArray(records) && records.some(record => {
    if (typeof record?.installPath !== "string" || !path.isAbsolute(record.installPath)) return false;
    if (record.projectPath && record.projectPath !== projectDir) return false;
    return fileExists(path.join(record.installPath, "hooks", "hooks.json"));
  });
  if (installed || manual) return { installed, manual };
  if (!fileExists(path.join(bundled, "hooks", "hooks.json"))) return { problem: "Claude needs the Turnweave plugin. Run turnweave doctor --fix." };
  return { pluginDir: bundled };
}
