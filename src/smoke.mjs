import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { stripVTControlCharacters } from "node:util";

const failure = (reason, detail) => ({ ok: false, reason, detail });

// Avoid adding a diagnostic conversation to the user's current project.
// Provider output can contain account details and login URLs. Only return
// fixed diagnostics, even when the CLI exits successfully with an error page.
export function runSmoke({ cmd, args }) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "turnweave-smoke-")));
  try {
    const env = { ...process.env, PWD: cwd, TURNWEAVE_HOME: path.join(cwd, "runtime") };
    for (const name of ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CODEX_THREAD_ID", "OPENCODE_SESSION_ID",
      "TURNWEAVE_LAUNCHER", "TURNWEAVE_LANE", "TURNWEAVE_STORAGE"]) delete env[name];
    const { status, error, stdout, stderr } = spawnSync(cmd, args, { cwd, env, encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"], timeout: 60000, killSignal: "SIGKILL", maxBuffer: 1024 * 1024 });
    if (error?.code === "ETIMEDOUT") return failure("timeout", "no reply within 60 seconds");
    if (error) return failure("process", "could not run the agent or capture its reply");
    const response = stripVTControlCharacters(stdout ?? "").trim();
    if (status === 0 && response === "turnweave-ok") return { ok: true, detail: "turnweave-ok" };
    const diagnostic = response + "\n" + (stderr ?? "");
    if (/PERMISSION_DENIED|service has been disabled|\b(?:HTTP|code)\s*403\b/i.test(diagnostic)) {
      return failure("permission", "access denied. Check provider access in the agent CLI");
    }
    if (/\b(?:unauthenticated|not logged in|login required|sign in required|authentication required)\b/i.test(diagnostic)) {
      return failure("auth", "authentication required. Sign in with the agent CLI");
    }
    if (/\b(?:rate limit|quota exceeded|resource_exhausted|(?:HTTP|code)\s*429)\b/i.test(diagnostic)) {
      return failure("limit", "provider limit reached. Check quota in the agent CLI");
    }
    return status === 0 ? failure("reply", "the agent did not return the exact expected reply")
      : failure("process", "agent command failed. Check the CLI and its connection");
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}
