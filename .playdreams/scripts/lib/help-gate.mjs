// help-gate — the `--help` / `-h` contract (lib/cli-help.mjs) as a first import, for the
// pipeline-wrapped CLIs that carry no script-run stamp (their run is recorded by withPipelineEvent,
// so the stamp would double it). `import "./lib/help-gate.mjs";` must be the FIRST import, so
// usage prints and the process exits 0 before any side-effecting import or the script body runs.
// A no-op unless the process entry is a harness CLI asked for help.
import { exitOnHelp } from "./cli-help.mjs";

exitOnHelp();
