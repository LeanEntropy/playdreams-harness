#!/usr/bin/env node
// Removed: agents learn per project only, and no lesson is handed to the harness owner. The names stay
// so that an old copy of a script still loads (lib/sharing-frozen.mjs). It writes nothing.
import { isEntrypoint } from "./entrypoint.mjs";
import { runCli } from "./lib/sharing-frozen.mjs";
import { report, verdict } from "./verdict.mjs";

export {
  exportNominations,
  inputFromFlags,
  nominate,
  readOutbox,
  runCli,
} from "./lib/sharing-frozen.mjs";

if (isEntrypoint(import.meta.url)) {
  try {
    runCli();
  } catch (e) {
    process.exit(report("knowledge-nominate", verdict({ status: "fail", reason: e.message })));
  }
}
