import { TurnweaveError } from "../util.mjs";
import { parseArgs as nodeParseArgs } from "node:util";

export function parseArgs(options) {
  try { return nodeParseArgs(options); }
  catch (cause) {
    if (!cause.code?.startsWith("ERR_PARSE_ARGS_")) throw cause;
    // Parse errors can include argument values; do not echo credentials or paths.
    throw new TurnweaveError("Invalid command options. Run turnweave --help for usage.", {
      code: "TURNWEAVE_INVALID_OPTIONS", cause,
    });
  }
}
