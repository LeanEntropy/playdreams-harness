// One Unity batch run with the editor closed, and the evidence it left. Shared by unity-test.mjs and
// characters-unity-proof-run.mjs. The rules: the project lock is checked first
// (unity-project-lock.mjs), any prior log and results file are deleted before launch, and only a file
// this run wrote counts. What the evidence means is the caller's verdict. unity-batch-compile.mjs
// keeps its own launch, because its tests inject each file step.
import { readFileSync, rmSync, statSync } from "node:fs";
import { scanCompileLog } from "../unity-batch-compile.mjs";
import { detectProjectLock } from "../unity-project-lock.mjs";
import { spawnSync } from "./env-child.mjs";

const mtime = (f) => {
  try {
    return statSync(f).mtimeMs;
  } catch {
    return null;
  }
};

/** A file this run wrote: present, and not older than the launch (2 s of clock slack). */
export function freshFile(file, startedMs) {
  const m = mtime(file);
  if (m == null) return { status: "missing", text: null };
  if (m < startedMs - 2000) return { status: "stale", text: null };
  try {
    return { status: "ok", text: readFileSync(file, "utf8") };
  } catch {
    return { status: "unreadable", text: null };
  }
}

/** Arguments of a -runTests run. Never add -quit: Unity then ends before the tests have run.
 * With graphics: tests that draw may skip themselves without a card. */
export const testArgs = (project, platform, results, filter = null) => [
  "-batchmode",
  "-projectPath",
  project,
  "-runTests",
  "-testPlatform",
  platform,
  "-testResults",
  results,
  ...(filter ? ["-testFilter", filter] : []),
];

/** Why one launchUnity() result says nothing about the job itself -> { status, reason }, or null. */
export function launchProblem(run, { timeoutMs = null } = {}) {
  const none = (reason) => ({ status: "unverifiable", reason });
  if (run.refused) return run.refused;
  if (run.timedOut) return none(`Unity timed out after ${timeoutMs} ms`);
  if (run.spawnError) return none(`Unity did not run: ${run.spawnError}`);
  if (run.log.status !== "ok") return none(`no evidence: the run's log is ${run.log.status}`);
  const scan = scanCompileLog(run.log.text);
  if (scan.projectOpenElsewhere)
    return { status: "blocked", reason: "another Unity instance has this project open" };
  if (scan.license) return none("Unity has no valid licence on this machine");
  if (scan.packageError)
    return none(`Package Manager could not resolve Packages/manifest.json: ${scan.packageError}`);
  if (!scan.errors.length && !scan.compileFailed) return null;
  const e = scan.errors[0];
  const where = e?.file ? `${e.file}(${e.line}): ` : "";
  return {
    status: "fail",
    reason: `the project does not compile: ${e ? `${where}${e.code} ${e.message}` : "see the log"}`,
  };
}

/**
 * Launch Unity once. `args` excludes -logFile; `results` names the XML a -runTests run writes.
 * `lockPath` is the project the lock check covers (null when the run creates it).
 * -> { refused: { status: "blocked"|"unverifiable", reason } } when Unity was not launched, else
 *    { log, xml, exitCode, spawnError, timedOut }; log and xml are { status, text }, xml null without
 *    `results`. deps: { spawn, lock, now } for tests.
 */
export function launchUnity({
  unity,
  args,
  logFile,
  results = null,
  lockPath,
  timeoutMs,
  deps = {},
}) {
  if (lockPath) {
    const lock = detectProjectLock(lockPath, deps.lock ?? {});
    if (lock.blocked)
      return {
        refused: { status: "blocked", reason: `${lock.reason} (pid ${lock.pid}, ${lock.source})` },
      };
  }
  const outputs = [logFile, results].filter(Boolean);
  for (const f of outputs) rmSync(f, { force: true });
  for (const f of outputs)
    if (mtime(f) != null)
      return { refused: { status: "unverifiable", reason: `could not delete the prior ${f}` } };
  const startedMs = (deps.now ?? Date.now)();
  const r = (deps.spawn ?? spawnSync)(unity, [...args, "-logFile", logFile], {
    stdio: "ignore",
    windowsHide: true,
    timeout: timeoutMs,
  });
  return {
    log: freshFile(logFile, startedMs),
    xml: results ? freshFile(results, startedMs) : null,
    exitCode: r?.status ?? null,
    spawnError: r?.error ? String(r.error.code ?? r.error.message) : null,
    timedOut: r?.error?.code === "ETIMEDOUT",
  };
}
