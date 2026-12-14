> Check runtime, authentication and agent requirements for your setup.

# Requirements

- The [Bash installer](./getting-started.md) can supply a private Node.js runtime on macOS and glibc-based Linux on x64 and arm64. For manual installation, use Node.js **20 or later** for a checkout or the optional MCP package. The standalone core CLI requires Node.js **18.18 or later**.
- The source launcher targets macOS and Linux. Native integration coverage on Windows varies by agent.
- Sign in to the agents you intend to run. The text-only Claude Code to Codex path can start with a saved Claude transcript and a working Codex installation.

| Agent | Version | Authentication |
| --- | --- | --- |
| Claude Code | ≥ 2.1.x | your Claude subscription |
| Codex CLI | ≥ 0.143.0 | ChatGPT subscription, `codex login` |
| Grok CLI | Legacy JSONL or unified CLI with `grok export` | `grok login` |
| OpenCode | ≥ 1.18.x | any configured provider — a free model works, Turnweave never makes the call itself |
| Antigravity | agy 1.1.x | native CLI authenticated, session history available |

OpenCode additionally needs the `sqlite3` CLI to read a handoff snapshot or deliver into its store. macOS ships it; `turnweave doctor` says so if it is missing.

The core installs Koffi for native locking and exclusive publication — keep its platform dependencies available, and `turnweave doctor` will check the backend rather than assume it. MCP is a separate optional package.

Ordinary projects can run without Git. Worktrees and Git change summaries require it.

## What compatibility means here

Vendor session formats change independently of this tool, and they change in point releases without an announcement. That is the reason `turnweave doctor` parses each vendor's session files rather than only checking that a binary exists.

Three levels, and each is weaker than the next one down:

- **`turnweave doctor`** — installed, authenticated, configured, and the session still parses with this version.
- **`turnweave verify`** — the agents actually answer, and every directed route is configured.
- **A real handoff** — the only thing that proves a handoff works.

Neither of the first two is a substitute for the third, and a version that worked historically is not a guarantee for a later vendor release.
