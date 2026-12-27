// characters-unity-proof-run — one Unity batch run of characters-unity-proof.mjs. The launch and the
// evidence rules (project lock, only fresh files) are lib/unity-batch.mjs; the verdict over the run is
// characters-unity-proof-checks.mjs judgeRun.
import { judgeRun, parseResults } from "./characters-unity-proof-checks.mjs";
import { launchUnity } from "./lib/unity-batch.mjs";

export { testArgs } from "./lib/unity-batch.mjs";

export const quitArgs = (project, extra = []) => [
  "-batchmode",
  "-quit",
  "-nographics",
  "-projectPath",
  project,
  ...extra,
];

/**
 * Run Unity once → { status, reason, log, exitCode, results? }. The options are launchUnity's;
 * `results` names the XML a -runTests run writes. deps: { spawn, lock, now } for tests.
 */
export function runUnity({ results = null, timeoutMs, ...o }) {
  const r = launchUnity({ ...o, results, timeoutMs });
  if (r.refused) return r.refused;
  const parsed = r.xml?.status === "ok" ? parseResults(r.xml.text) : null;
  const run = {
    kind: results ? "tests" : "quit",
    logStatus: r.log.status,
    log: r.log.text ?? "",
    exitCode: r.exitCode,
    spawnError: r.spawnError,
    results: parsed,
  };
  const v = r.timedOut
    ? { status: "unverifiable", reason: `Unity timed out after ${timeoutMs} ms` }
    : judgeRun(run);
  return { ...v, log: run.log, exitCode: run.exitCode, results: parsed };
}
