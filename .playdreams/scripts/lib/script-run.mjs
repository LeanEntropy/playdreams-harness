// The script-run stamp: `import "./lib/script-run.mjs";` in every agent-invocable CLI records one
// `tool-run` row (via:script) when that CLI is the process entry. Side-effect only — see
// recordEntryScriptRun in pipeline-event.mjs for what is recorded and what is not.
//
// CHEAP BY CONSTRUCTION: many stamped scripts are also libraries a HOOK imports on every tool
// call. This module statically imports only node builtins and decides from argv[1] alone; the
// telemetry graph (pipeline-event -> telemetry -> env-layers) is loaded, synchronously via
// require(esm), ONLY when the process entry is a harness script. A hook pays one regex test.
// Telemetry never changes a script's behaviour: any failure (an old Node without require(esm)
// included) is swallowed and the run simply goes unrecorded.
//
// It is also where the `--help` contract fires (lib/cli-help.mjs): this is the first import of every
// stamped CLI, so `--help`/`-h` prints usage and exits 0 before any other module or the script body
// runs — and before the telemetry row, so a help call writes nothing. Loaded only for a CLI entry.
// argv[1] is resolved first, so a relative entry path (either slash style) is still recognised.
import { createRequire } from "node:module";
import { resolve } from "node:path";

const { argv } = process; // destructured: this module is not a CLI (scripts-index keys on that token)
const entry = argv[1] ? resolve(argv[1]).replaceAll("\\", "/") : "";
if (/\/\.playdreams\/scripts\/.+\.mjs$/i.test(entry) && !/\.test\.mjs$/i.test(entry)) {
  try {
    // helpRequested(argv.slice(2)) inside: --help/-h before any `--` exits here; one after `--`
    // belongs to a forwarded command and the run proceeds (and is recorded) as a real run.
    createRequire(import.meta.url)("./cli-help.mjs").exitOnHelp(entry, argv.slice(2));
  } catch {
    /* an old Node without require(esm): the script handles its own argv, as before */
  }
  try {
    createRequire(import.meta.url)("./pipeline-event.mjs").recordEntryScriptRun();
  } catch {
    /* best-effort */
  }
}
