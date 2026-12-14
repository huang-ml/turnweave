import { DEFAULT_LANE } from "../state.mjs";
import { exportArtifact, importArtifact, cacheArtifact } from "../artifact.mjs";
import { sealArtifact, openSealedArtifact } from "../sealed-artifact.mjs";
import { sendArtifact, fetchArtifact, removeRemoteArtifact, startArtifactServer } from "../remote-artifact.mjs";
import { log, OK, TurnweaveError } from "../util.mjs";
import { parseArgs } from "./options.mjs";

export async function shareCommand(argv) {
  const parsed = parseArgs({ args: argv, allowPositionals: true, options: {
    endpoint: { type: "string" }, "token-file": { type: "string" }, out: { type: "string" },
    dir: { type: "string" }, port: { type: "string" }, "quota-bytes": { type: "string" },
    "ttl-seconds": { type: "string" }, apply: { type: "boolean" }, json: { type: "boolean" },
    "allow-loopback-http": { type: "boolean" },
  } });
  const [action, input] = parsed.positionals;
  const allowed = {
    send: ["endpoint", "token-file", "apply", "json", "allow-loopback-http", "ttl-seconds"],
    fetch: ["endpoint", "token-file", "out", "json", "allow-loopback-http"],
    remove: ["endpoint", "token-file", "apply", "json", "allow-loopback-http"],
    serve: ["dir", "token-file", "port", "quota-bytes", "json"],
  };
  if (!Object.hasOwn(allowed, action ?? "") || parsed.positionals.length !== (action === "serve" ? 1 : 2) ||
      Object.keys(parsed.values).some(key => !allowed[action].includes(key))) throw new TurnweaveError("Usage: turnweave share send|fetch|remove <file-or-hash> --endpoint <origin> | serve --dir <private-directory> --token-file <file>");
  const values = parsed.values;
  if (action === "serve") {
    if (!values.dir || !values["token-file"]) throw new TurnweaveError("Sharing server requires --dir and --token-file.");
    const { server, endpoint } = await startArtifactServer({ directory: values.dir, tokenFile: values["token-file"],
      port: values.port === undefined ? 0 : Number(values.port),
      quotaBytes: values["quota-bytes"] === undefined ? undefined : Number(values["quota-bytes"]) });
    log(values.json ? JSON.stringify({ event: "listening", endpoint, encryptedObjectsOnly: true }) : `Sharing store listening at ${endpoint}; use a TLS proxy for remote access.`);
    await new Promise(resolve => {
      const stop = () => { server.close(resolve); server.closeAllConnections(); };
      process.once("SIGINT", stop); process.once("SIGTERM", stop);
      server.once("close", () => { process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop); resolve(); });
    });
    return;
  }
  if (!values.endpoint || (action === "fetch" && !values.out)) throw new TurnweaveError("An explicit --endpoint is required; fetch also requires --out.");
  const options = { endpoint: values.endpoint, tokenFile: values["token-file"], apply: values.apply,
    allowLoopbackHttp: values["allow-loopback-http"], ttl: values["ttl-seconds"] === undefined ? undefined : Number(values["ttl-seconds"]) };
  const result = action === "send" ? await sendArtifact(input, options)
    : action === "fetch" ? await fetchArtifact(input, values.out, options)
      : await removeRemoteArtifact(input, options);
  log(values.json ? JSON.stringify(result, null, 2) : `${result.applied === false ? "Preview" : "Completed"}: ${action} ${result.hash}`);
}

export function artifactCommand(projectDir, argv) {
  const parsed = parseArgs({ args: argv, allowPositionals: true, options: {
    lane: { type: "string" }, apply: { type: "boolean" }, json: { type: "boolean" },
    "sign-key": { type: "string" }, "verify-key": { type: "string" },
    out: { type: "string" }, "key-file": { type: "string" },
  } });
  const [action, file] = parsed.positionals;
  if (["seal", "open"].includes(action)) {
    if (parsed.positionals.length !== 2 || !parsed.values.out || parsed.values.apply || parsed.values.lane ||
        parsed.values["sign-key"] || (action === "seal" && parsed.values["key-file"] !== undefined) ||
        (action === "open" && !parsed.values["key-file"])) {
      throw new TurnweaveError("Usage: turnweave artifact seal <file> --out <new-directory> [--verify-key <pem>] | open <file> --key-file <key.bin> --out <new-file> [--verify-key <pem>]");
    }
    const options = { keyFile: parsed.values["key-file"], verifyKey: parsed.values["verify-key"] };
    const result = action === "seal" ? sealArtifact(file, parsed.values.out, options)
      : openSealedArtifact(file, parsed.values.out, options);
    log(parsed.values.json ? JSON.stringify(result, null, 2) : `${OK} Artifact ${action} completed: ${result.path}`);
    if (!parsed.values.json && action === "seal") log("Share only context.twsealed; deliver key.bin separately through a trusted channel. Do not upload the whole bundle.");
    return;
  }
  if (parsed.values.out !== undefined || parsed.values["key-file"] !== undefined) throw new TurnweaveError("--out and --key-file are only for artifact seal/open.");
  if (parsed.positionals.length !== 2 || !["export", "import", "cache"].includes(action)) {
    throw new TurnweaveError("Usage: turnweave artifact export <file> [--sign-key <pem>] | import <file-or-sha256:hash> [--verify-key <pem>] [--apply] | cache <file> [--verify-key <pem>]");
  }
  if (action === "export" && (parsed.values.apply || parsed.values["verify-key"]) ||
      action !== "export" && parsed.values["sign-key"] ||
      action === "cache" && (parsed.values.apply || parsed.values.lane)) throw new TurnweaveError("Artifact signing is for export; --apply is for import; cache is independent of lanes.");
  let result;
  if (action === "export") result = exportArtifact(projectDir, file, { lane: parsed.values.lane || DEFAULT_LANE, signKey: parsed.values["sign-key"] });
  else if (action === "import") result = importArtifact(file, { projectDir, lane: parsed.values.lane || DEFAULT_LANE, apply: parsed.values.apply, verifyKey: parsed.values["verify-key"] });
  else result = cacheArtifact(file, { verifyKey: parsed.values["verify-key"] });
  log(parsed.values.json ? JSON.stringify(result, null, 2) : `${OK} Artifact ${action} ${result.applied === false ? "verified" : "completed"}${result.reference ? `: ${result.reference}` : result.path ? `: ${result.path}` : "."}`);
}
