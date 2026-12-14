import { contextCommand } from "./cli/context.mjs";
import { runDoctor, runVerify } from "./doctor.mjs";
import { runHook } from "./hooks.mjs";
import { runEvaluation } from "./eval.mjs";
import { runLiveEvaluation } from "./live-eval.mjs";
import { releaseChecks } from "./release.mjs";
import { prepareReleaseEvidence, verifyReleaseEvidence } from "./release-evidence.mjs";
import { ADAPTER_API_VERSION, adapterDescriptor } from "./adapter-contract.mjs";
import { AGENT_IDS, adapterFor } from "./agents/index.mjs";
import { log, OK, BAD, TurnweaveError } from "./util.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HELP, VERSION } from "./cli/help.mjs";
import { parseArgs } from "./cli/options.mjs";
import { launchAgent } from "./cli/launch.mjs";
import { projectCommand } from "./cli/projects.mjs";
import { storageCommand, cleanCommand } from "./cli/storage.mjs";
import { shareCommand, artifactCommand } from "./cli/sharing.mjs";
import { searchCommand, statusCommand, inspectCommand } from "./cli/history.mjs";
import { sessionsCommand, handoffCommand } from "./cli/handoff.mjs";
import { laneCommand, unlinkCommand } from "./cli/lanes.mjs";

export { HELP };
export { extractResume, parseChoice, resolveResumeLane } from "./cli/launch.mjs";

export async function main(argv) {
  const args = argv.filter((a) => !a.startsWith("--"));
  const flags = new Set(argv.filter((a) => a.startsWith("--")));
  const cmd = args[0];
  const commandIndex = argv.indexOf(cmd);
  const commandOptions = argv.filter((_, index) => index !== commandIndex);
  const projectDir = process.cwd();

  // --help and --version belong to Turnweave only until an agent is named.
  // After `turnweave claude` they are Claude's own flags, like every other flag.
  if (!AGENT_IDS.includes(cmd)) {
    if (flags.has("--version") || cmd === "version") {
      log(VERSION);
      return;
    }
    if (flags.has("--help") || cmd === "help") {
      if (cmd === "session" || (cmd === "help" && args[1] === "session")) {
        const { SESSION_HELP } = await import("./cli/session.mjs");
        log(SESSION_HELP);
        return;
      }
      log(HELP);
      return;
    }
  }

  if (AGENT_IDS.includes(cmd)) {
    process.exitCode = await launchAgent(projectDir, cmd, argv);
    return;
  }

  switch (cmd) {
    case "watch": {
      const parsed = parseArgs({ args: argv.slice(1), strict: true, allowPositionals: false,
        options: { policy: { type: "string" }, interval: { type: "string" }, project: { type: "string" } } });
      const { runWatch } = await import("./watch.mjs");
      await runWatch(parsed.values.project ? path.resolve(projectDir, parsed.values.project) : projectDir,
        { policy: parsed.values.policy, interval: parsed.values.interval === undefined ? 1000 : Number(parsed.values.interval) });
      return;
    }
    case "mcp": {
      const parsed = parseArgs({ args: argv.slice(1), strict: true, allowPositionals: false,
        options: { "allow-content": { type: "boolean", default: false }, project: { type: "string" } } });
      const { runMcp } = await import("./mcp.mjs");
      await runMcp(parsed.values.project ? path.resolve(projectDir, parsed.values.project) : projectDir,
        { allowContent: parsed.values["allow-content"] });
      return;
    }
    case "adapters": {
      parseArgs({ args: commandOptions, allowPositionals: false, options: { json: { type: "boolean" } } });
      const descriptors = AGENT_IDS.map((id) => adapterDescriptor(adapterFor(id)));
      if (flags.has("--json")) log(JSON.stringify({ apiVersion: ADAPTER_API_VERSION, adapters: descriptors }, null, 2));
      else for (const entry of descriptors) log(`${entry.id}: ${entry.displayName} (${entry.injection}, API ${entry.apiVersion})`);
      return;
    }
    case undefined:
      // Anything after the agent name is the agent's own flag, forwarded as-is.
      process.exitCode = await launchAgent(projectDir, null, argv);
      return;

    case "doctor":
      parseArgs({ args: commandOptions, allowPositionals: false, options: {
        fix: { type: "boolean" }, json: { type: "boolean" }, deep: { type: "boolean" },
      } });
      process.exitCode = await runDoctor(projectDir, {
        fix: flags.has("--fix"),
        json: flags.has("--json"),
        deep: flags.has("--deep"),
      });
      return;

    case "verify":
      parseArgs({ args: commandOptions, allowPositionals: false, options: {
        json: { type: "boolean" }, all: { type: "boolean" },
      } });
      process.exitCode = await runVerify(projectDir, { json: flags.has("--json"), all: flags.has("--all") });
      return;

    case "context":
      return contextCommand(projectDir, argv.slice(1));
    case "project":
      return projectCommand(projectDir, argv.slice(1));
    case "storage":
      return storageCommand(projectDir, commandOptions);

    case "eval": {
      const { values } = parseArgs({ args: argv.slice(1), allowPositionals: false, options: {
        live: { type: "string" }, scenario: { type: "string" }, json: { type: "boolean" },
      } });
      if (values.live !== undefined) {
        const agent = values.live;
        if (!agent || agent.startsWith("--")) throw new TurnweaveError("eval --live requires an agent: codex");
        const report = await runLiveEvaluation(agent, { scenario: values.scenario ?? "recall" });
        if (values.json) log(JSON.stringify(report, null, 2));
        else {
          log(`${report.passed ? OK : BAD} ${agent}: ${report.recall.satisfied}/${report.recall.total} live ${report.scenario} checks passed.`);
          log(report.scope);
        }
        process.exitCode = report.passed ? 0 : 1;
        return;
      }
      if (values.scenario !== undefined) throw new TurnweaveError("eval --scenario requires --live codex");
      const report = runEvaluation();
      if (flags.has("--json")) log(JSON.stringify(report, null, 2));
      else {
        for (const result of report.results) {
          log(`${result.passed ? OK : BAD} ${result.id} (${result.bytes}/${result.budget} bytes, ${result.kept} kept, ${result.omitted} omitted)`);
          for (const m of result.metrics) log(`  ${m.passed ? OK : BAD} ${m.name}: ${m.detail}`);
        }
        log(`${report.passed ? OK : BAD} ${report.total} deterministic context evaluations ${report.passed ? "passed" : "failed"}.`);
      }
      process.exitCode = report.passed ? 0 : 1;
      return;
    }

    case "release-prepare": {
      const report = prepareReleaseEvidence(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), { beta: flags.has("--beta") });
      log(`${OK} Release acceptance (${report.profile}) recorded at ${report.file}. Valid for this candidate for 24 hours from preparation start.`);
      return;
    }

    case "release-check": {
      if (flags.has("--evidence")) {
        if (flags.has("--ci")) throw new TurnweaveError("Use --ci for live verification or --evidence for recorded acceptance, not both.");
        const report = verifyReleaseEvidence(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
        log(flags.has("--json") ? JSON.stringify(report, null, 2) : `${OK} Recorded acceptance matches this commit and package.`);
        return;
      }
      const report = releaseChecks(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), { verifyCI: flags.has("--ci") });
      if (flags.has("--json")) log(JSON.stringify(report, null, 2));
      else {
        for (const item of report.checks) log(`${item.passed ? OK : BAD} ${item.name}: ${item.detail}`);
        log(`${report.passed ? OK : BAD} release checks ${report.passed ? "passed" : "failed"} for ${report.version}.`);
      }
      process.exitCode = report.passed ? 0 : 1;
      return;
    }

    case "share":
      return shareCommand(argv.slice(1));
    case "artifact":
      return artifactCommand(projectDir, argv.slice(1));
    case "search":
      return searchCommand(projectDir, argv.slice(1));
    case "status":
      return statusCommand(projectDir, commandOptions);
    case "inspect":
      return inspectCommand(projectDir, commandOptions);
    case "session": {
      const { sessionCommand } = await import("./cli/session.mjs");
      process.exitCode = await sessionCommand(projectDir, commandOptions);
      return;
    }
    case "sessions":
      return sessionsCommand(projectDir, commandOptions);
    case "handoff":
      return handoffCommand(projectDir, argv.slice(1));
    case "clean":
      return cleanCommand(projectDir, argv.slice(1));
    case "lane":
      return laneCommand(projectDir, argv.slice(1));
    case "unlink":
      return unlinkCommand(projectDir, argv.slice(1));

    case "internal-hook": {
      // The hook command names the agent it was installed for, so the identity
      // guard can compare that against the environment it actually woke up in.
      const forIndex = argv.indexOf("--agent");
      const hookAgent = forIndex >= 0 ? argv[forIndex + 1] : "claude";
      process.exitCode = await runHook(args[1], AGENT_IDS.includes(hookAgent) ? hookAgent : "claude");
      return;
    }

    default:
      // A flag's value lands here when no agent was named: `turnweave --model opus`
      // makes 'opus' look like a command. Say so instead of just "unknown".
      if (flags.size) {
        log(
          `Unknown command (value hidden). If it was a value for an agent flag, name the agent first:\n` +
            `  turnweave claude <agent arguments>\n\n${HELP}`
        );
      } else {
        log(`Unknown command (value hidden).\n\n${HELP}`);
      }
      process.exitCode = 1;
  }
}
