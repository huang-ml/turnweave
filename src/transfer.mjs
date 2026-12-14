// First Claude -> Codex switch: use the OFFICIAL OpenAI codex-plugin-cc
// transfer machinery (never reimplement the import RPC).
import path from "node:path";
import { execFileSync } from "node:child_process";
import { CLAUDE_DIR, readJson, fileExists, TurnweaveError } from "./util.mjs";

/** Resolve the official codex-companion.mjs script. */
export function findCompanionScript() {
  // 1) explicit override
  if (process.env.TURNWEAVE_CODEX_COMPANION && fileExists(process.env.TURNWEAVE_CODEX_COMPANION)) {
    return process.env.TURNWEAVE_CODEX_COMPANION;
  }
  // 2) installed official plugin (codex@openai-codex)
  const installed = readJson(path.join(CLAUDE_DIR, "plugins", "installed_plugins.json"));
  const records = installed?.plugins?.["codex@openai-codex"];
  if (Array.isArray(records)) {
    for (const rec of records) {
      const p = rec.installPath && path.join(rec.installPath, "scripts", "codex-companion.mjs");
      if (p && fileExists(p)) return p;
    }
  }
  return null;
}

/** A missing import plugin still allows a text handoff. */
export function hasOfficialImport() {
  return !!findCompanionScript();
}

/**
 * Run the official transfer for a Claude transcript.
 * Returns {threadId, sessionId, sourcePath}. Throws with a readable message on failure.
 */
export function transferClaudeSession(transcriptPath) {
  const companion = findCompanionScript();
  if (!companion) {
    // Expected states throw TurnweaveError so the CLI prints one clear line. A raw
    // Error here handed the user an eight-line Node stack for a missing plugin,
    // which reads as "the tool is broken" rather than "install this".
    throw new TurnweaveError(
      "Official OpenAI Codex plugin not found. Install it with:\n" +
        "  claude plugin marketplace add openai/codex-plugin-cc\n" +
        "  claude plugin install codex@openai-codex\n" +
        "Or run `turnweave doctor --fix`. To start Codex with a text handoff, retry with --from claude --no-import."
    );
  }
  let stdout;
  try {
    // An IDE origin override masks the Claude import boundary in the new
    // rollout and makes Codex count its transfer marker as conversation.
    const env = { ...process.env };
    delete env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE;
    stdout = execFileSync(process.execPath, [companion, "transfer", "--json", "--source", transcriptPath], {
      env,
      encoding: "utf8",
      timeout: 120000,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (cause) {
    throw new TurnweaveError("Official Claude-to-Codex transfer failed. The helper may have created a session before failing; inspect Codex before retrying. Helper output was withheld because it can contain private conversation data.", {
      code: "TURNWEAVE_TRANSFER_FAILED", operation: "official session transfer", cause,
    });
  }
  const parsed = extractJson(stdout);
  if (typeof parsed?.threadId !== "string" || !parsed.threadId.trim()) {
    throw new TurnweaveError("Official transfer did not return a valid thread identity. The helper may have created a session; inspect Codex before retrying. Helper output was withheld because it can contain private conversation data.", {
      code: "TURNWEAVE_TRANSFER_INVALID_RESULT", operation: "official session transfer",
    });
  }
  return parsed;
}

function extractJson(text) {
  const start = text.indexOf("{");
  if (start === -1) return null;
  try {
    return JSON.parse(text.slice(start));
  } catch {
    return null;
  }
}
