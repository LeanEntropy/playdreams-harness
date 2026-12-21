// characters-unity-proof-run — one Unity batch run of characters-unity-proof.mjs, under the
// unity-batch-compile.mjs evidence rules: the project lock is checked first (unity-project-lock.mjs),
// any prior log and results XML are deleted before launch, and only a log (and results XML) this
// run wrote counts. The verdict over the run is characters-unity-proof-checks.mjs judgeRun.
import { readFileSync, rmSync, statSync } from "node:fs";
import { judgeRun, parseResults } from "./characters-unity-proof-checks.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { detectProjectLock } from "./unity-project-lock.mjs";

const mtime = (f) => {
  try {
    return statSync(f).mtimeMs;
  } catch {
    return null;
  }
};

// A file this run wrote: present, and not older than the launch (2 s of clock slack).
function fresh(file, startedMs) {
  const m = mtime(file);
  if (m == null) return { status: "missing", text: null };
  if (m < startedMs - 2000) return { status: "stale", text: null };
  try {
    return { status: "ok", text: readFileSync(file, "utf8") };
  } catch {
    return { status: "unreadable", text: null };
  }
}

export const quitArgs = (project, extra = []) => [
  "-batchmode",
  "-quit",
  "-nographics",
  "-projectPath",
  project,
  ...extra,
];
export const testArgs = (project, platform, results) => [
  "-batchmode",
  "-nographics",
  "-projectPath",
  project,
  "-runTests",
  "-testPlatform",
  platform,
  "-testResults",
  results,
];

/**
 * Run Unity once → { status, reason, log, exitCode, results? }. `args` excludes -logFile; `results`
 * names the XML a -runTests run writes. `lockPath` is the project the lock check covers (null when
 * the run creates it). deps: { spawn, lock, now } for tests.
 */
export function runUnity({ unity, args, logFile, results = null, lockPath, timeoutMs, deps = {} }) {
  if (lockPath) {
    const lock = detectProjectLock(lockPath, deps.lock ?? {});
    if (lock.blocked)
      return { status: "blocked", reason: `${lock.reason} (pid ${lock.pid}, ${lock.source})` };
  }
  for (const f of [logFile, results]) if (f) rmSync(f, { force: true });
  for (const f of [logFile, results])
    if (f && mtime(f) != null)
      return { status: "unverifiable", reason: `could not delete the prior ${f}` };
  const startedMs = (deps.now ?? Date.now)();
  const r = (deps.spawn ?? spawnSync)(unity, [...args, "-logFile", logFile], {
    stdio: "ignore",
    windowsHide: true,
    timeout: timeoutMs,
  });
  const log = fresh(logFile, startedMs);
  const xml = results ? fresh(results, startedMs) : null;
  const parsed = xml?.status === "ok" ? parseResults(xml.text) : null;
  const run = {
    kind: results ? "tests" : "quit",
    logStatus: log.status,
    log: log.text ?? "",
    exitCode: r?.status ?? null,
    spawnError: r?.error ? String(r.error.code ?? r.error.message) : null,
    results: parsed,
  };
  const v =
    r?.error?.code === "ETIMEDOUT"
      ? { status: "unverifiable", reason: `Unity timed out after ${timeoutMs} ms` }
      : judgeRun(run);
  return { ...v, log: run.log, exitCode: run.exitCode, results: parsed };
}
