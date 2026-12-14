import { inspectRegisteredProject } from "../project-inspect.mjs";
import { projectLifecycle, purgeProject } from "../project-lifecycle.mjs";
import { registeredProjects, adoptProject, recoverProjectOperations } from "../storage.mjs";
import { log, OK, WARN, TurnweaveError } from "../util.mjs";
import { parseArgs } from "./options.mjs";

export function projectCommand(projectDir, argv) {
  let projectOptions;
  try {
    projectOptions = parseArgs({ args: argv, allowPositionals: true, strict: true,
      options: { apply: { type: "boolean" }, confirm: { type: "string" }, json: { type: "boolean" } } });
  } catch (cause) {
    throw new TurnweaveError("Invalid project options. Use turnweave --help; no project operation was performed.", { cause });
  }
  const { positionals: [action, id], values } = projectOptions;
  const allowed = { list: ["json"], inspect: ["json"], adopt: ["json"],
    recover: ["apply", "json"], retire: ["apply", "json"], restore: ["apply", "json"],
    purge: ["apply", "confirm", "json"] };
  if (!Object.hasOwn(allowed, action ?? "") ||
      projectOptions.positionals.length !== (action === "list" ? 1 : 2) ||
      Object.keys(projectOptions.values).some(key => !allowed[action].includes(key))) {
    throw new TurnweaveError("Invalid project action or options. Use turnweave --help; no project operation was performed.");
  }
  if (action === "purge") {
    const report = purgeProject(id, values);
    if (values.json) log(JSON.stringify(report, null, 2));
    else {
      log(`${report.id}: ${report.lifecycle}; ${report.files} files, ${report.bytes} bytes${report.applied ? " removed" : " in archive"}.`);
      for (const blocker of report.blockers) log(`${WARN} ${blocker}`);
      if (!values.apply) log("Irreversible archive removal. Apply requires --apply --confirm followed by this UUID. Code, native sessions and external backups are not deleted.");
    }
    if (report.blockers.length) process.exitCode = 1;
  } else if (action === "list") {
    const projects = registeredProjects();
    if (values.json) log(JSON.stringify(projects, null, 2));
    else if (!projects.length) log("No registered turnweave projects.");
    else for (const project of projects) log(`${project.id}  [${project.lifecycle}; ${project.availability}${project.errorCode ? `: ${project.errorCode}` : ""}]  ${project.root}`);
  } else if (["retire", "restore"].includes(action)) {
    const report = projectLifecycle(id, action, { apply: values.apply });
    if (values.json) log(JSON.stringify(report, null, 2));
    else {
      log(`${report.id}: ${report.lifecycle}${report.applied ? " (applied)" : " (unchanged)"}.`);
      for (const blocker of report.blockers) log(`${WARN} ${blocker}`);
      if (!values.apply) log("Preview only. Use --apply to perform this transition; project code and native agent sessions are not removed.");
    }
    if (report.blockers.length) process.exitCode = 1;
  } else if (action === "inspect") {
    const report = inspectRegisteredProject(id);
    if (values.json) log(JSON.stringify(report, null, 2));
    else {
      log(`${report.id}  [${report.availability}]  ${report.root}`);
      log(`Store: ${report.store}; state: ${report.state}; ${report.files} files, ${report.bytes} bytes.`);
      log(`Pending: ${report.pending.length}; live launchers: ${report.launchers.length}; preparations: ${report.preparations.length}.`);
      log(`Unfinished operation records: ${report.operations.length} (may include interrupted processes).`);
      log(`Migration evidence entries: ${report.migrationEvidence.length} (metadata only; contents and external locations not verified).`);
      for (const issue of report.issues) log(`${WARN} ${issue.file}: ${issue.reason}`);
      log("Read-only observation, not authorization to remove this project store.");
    }
    if (!report.complete) process.exitCode = 1;
  } else if (action === "recover") {
    const report = recoverProjectOperations(id, { apply: values.apply });
    if (values.json) log(JSON.stringify(report, null, 2));
    else {
      log(`${report.recoverable.length} interrupted operation record(s); ${report.removed.length} removed; ${report.retained.length} retained.`);
      for (const entry of report.retained) log(`${WARN} ${entry.file}: ${entry.reason}`);
      if (!report.applied) log("Preview only. Use --apply to clear validated records whose owners have exited; handoff evidence is not removed.");
    }
    if (!report.complete) process.exitCode = 1;
  } else if (action === "adopt") {
    const result = adoptProject(projectDir, id);
    log(values.json ? JSON.stringify(result, null, 2) : `${OK} Reconnected ${result.root} to project ${result.id}.`);
  } else throw new TurnweaveError("Usage: turnweave project list [--json] | inspect <id> [--json] | recover|retire|restore <id> [--apply] [--json] | adopt <id> [--json]");
}
