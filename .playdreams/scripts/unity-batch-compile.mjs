// Editor-CLOSED Unity compile check — the option when the Unity MCP editor bridge is not running.
//
//   node unity-batch-compile.mjs --project <unityProjectDir> [--unity <Unity binary>]
//        [--log <file>] [--expect-artifact <apk>] [--timeout-ms N] [--root <repoRoot>] [--no-record]
//
// 1. Refuses to start when THIS project is already open (unity-project-lock.mjs: EditorInstance.json
//    pid, then process command lines on the same -projectPath). Other projects never block.
// 2. Runs `Unity -batchmode -quit -nographics -projectPath P -logFile L` (no shell).
// 3. Reads the run's log: `error CS####` / "Scripts have compiler errors" FAIL the run whatever the
//    exit code (the patterns mirror the vendored ut_run.py scan_log); "another Unity instance is
//    running with this project open" is BLOCKED (the authoritative lock signal).
// 4. --expect-artifact fails when the artifact is missing or its mtime predates the run.
// 5. EVIDENCE OR UNVERIFIABLE: any prior log is deleted before launch, and a pass needs a log this
//    run wrote, read back successfully, carrying Unity's -quit completion marker. A missing, stale or
//    unreadable log (or one with no marker) is `unverifiable` — never a clean string read as a pass.
// The result is recorded through unity-verify-record.mjs (writeBatchCompileRecord).
// Exit (verdict.mjs EXIT): 0 pass, 1 fail, 2 unverifiable (usage, or no fresh log evidence), 3 blocked
// (absent: no compile ran).
import "./lib/script-run.mjs";
import { mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { projectTempFile } from "./lib/project-tmp.mjs";
import { LIMIT_HINT, spell, timeLimits } from "./lib/time-limits.mjs";
import { unityMismatchWarning } from "./lib/unity-mismatch.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { detectProjectLock } from "./unity-project-lock.mjs";
import { writeBatchCompileRecord } from "./unity-verify-record.mjs";
import { EXIT } from "./verdict.mjs";

const EXIT_FOR = {
  pass: EXIT.pass,
  fail: EXIT.fail,
  unverifiable: EXIT.unverifiable,
  blocked: EXIT.absent,
};

// Same shapes as ut_run.py _CS_ERR / _LOG_FLAGS (kept in step by hand — that file is vendored).
const CS_RE =
  /^(?<file>[^\s(:][^(\n]*?)\((?<line>\d+),(?<col>\d+)\): (?<sev>error|warning) (?<code>CS\d{4}): (?<msg>.*)$/gm;
const ASM_RE =
  /^(Assembly has duplicate references: .*|Assembly '.*' has reference to '.*' which is not found.*)$/gm;
const COMPILE_FAILED_RE =
  /Scripts have compiler errors|compilation errors? (?:was|were) found|Compilation failed/;
const PROJECT_OPEN_RE =
  /another Unity instance is running with this project open|Multiple Unity instances cannot open the same project/i;
// Package Manager could not resolve the manifest: Unity exits 1 before any compile runs.
const PACKAGE_RE = /An error occurred while resolving packages:\n((?:[ \t]+.*\n?)+)/;
const LICENSE_RE = /No valid Unity Editor license found|LicenseGroupOfflineValidityPeriodIsExpired/;
// What a -quit batch run writes when it finishes (ut_run.py EXIT_MARKERS, observed on 6000.3).
const COMPLETED_RE = /Exiting batchmode successfully now!|Batchmode quit successfully invoked/;

/** Compile facts out of an Editor log: deduplicated CS errors (+ asmdef reference errors). */
export function scanCompileLog(text) {
  const s = String(text ?? "").replace(/\r\n/g, "\n");
  const errors = [];
  const seen = new Set();
  for (const m of s.matchAll(CS_RE)) {
    if (m.groups.sev !== "error") continue;
    const key = `${m.groups.file}|${m.groups.line}|${m.groups.col}|${m.groups.code}|${m.groups.msg}`;
    if (seen.has(key)) continue;
    seen.add(key);
    errors.push({
      file: m.groups.file,
      line: Number(m.groups.line),
      col: Number(m.groups.col),
      code: m.groups.code,
      message: m.groups.msg.trim(),
    });
  }
  for (const m of s.matchAll(ASM_RE)) {
    const msg = m[1].trim();
    if (seen.has(msg)) continue;
    seen.add(msg);
    errors.push({ file: null, line: 0, col: 0, code: "ASMDEF", message: msg });
  }
  return {
    errors,
    compileFailed: COMPILE_FAILED_RE.test(s),
    projectOpenElsewhere: PROJECT_OPEN_RE.test(s),
    license: LICENSE_RE.test(s),
    packageError: PACKAGE_RE.exec(s)?.[1].trim().split("\n").at(-1).trim() ?? null,
    completed: COMPLETED_RE.test(s),
  };
}

/** Pure verdict over one run. artifact = { path, mtimeMs|null } when --expect-artifact was given.
 * logStatus: "ok" (a log this run wrote, read back) | "missing" | "stale" | "unreadable". */
export function evaluateRun({
  log,
  logStatus = log == null ? "missing" : "ok",
  exitCode,
  runStartedMs = null,
  artifact = null,
  spawnError = null,
}) {
  const scan = scanCompileLog(logStatus === "ok" ? log : "");
  const base = { errors: scan.errors, exitCode: exitCode ?? null, logStatus };
  if (logStatus !== "ok") {
    if (spawnError) return { ...base, status: "fail", reason: `Unity did not run: ${spawnError}` };
    return {
      ...base,
      status: "unverifiable",
      reason: `no evidence: the run's log is ${logStatus}`,
    };
  }
  if (scan.projectOpenElsewhere)
    return {
      ...base,
      status: "blocked",
      reason: "another Unity instance has this project open (batch log)",
    };
  if (scan.errors.length) {
    const codes = [...new Set(scan.errors.map((e) => e.code))].join(", ");
    return { ...base, status: "fail", reason: `${scan.errors.length} compile error(s): ${codes}` };
  }
  if (scan.compileFailed)
    return {
      ...base,
      status: "fail",
      reason: "Scripts have compiler errors (no error CS line: check asmdef references)",
    };
  if (spawnError) return { ...base, status: "fail", reason: `Unity did not run: ${spawnError}` };
  if (scan.license)
    return { ...base, status: "fail", reason: "Unity license refused (sign in to Unity Hub)" };
  if (scan.packageError)
    return {
      ...base,
      status: "fail",
      reason: `Package Manager could not resolve Packages/manifest.json: ${scan.packageError}`,
    };
  if (exitCode !== 0)
    return { ...base, status: "fail", reason: `Unity exited ${exitCode ?? "abnormally"}` };
  if (artifact) {
    if (artifact.mtimeMs == null)
      return { ...base, status: "fail", reason: `expected artifact missing: ${artifact.path}` };
    if (runStartedMs != null && artifact.mtimeMs < runStartedMs)
      return {
        ...base,
        status: "fail",
        reason: `artifact ${artifact.path} predates the run (stale build)`,
      };
  }
  if (!scan.completed)
    return {
      ...base,
      status: "unverifiable",
      reason: "the log carries no batchmode completion marker (run cut short, or not Unity's log)",
    };
  return { ...base, status: "pass", reason: "0 compile errors" };
}

const defaultReadLog = (f) => readFileSync(f, "utf8");
const defaultRemoveLog = (f) => rmSync(f, { force: true });

// Read the run's log back as evidence: { status, text }. A log that predates the launch (it could
// not be deleted and its mtime did not move) is stale; any read error is unreadable.
function readRunLog(logFile, { runStartedMs, priorMtimeMs, deps }) {
  const mtime = (deps.logMtime ?? defaultMtime)(logFile);
  if (mtime == null) return { status: "missing", text: null };
  if ((priorMtimeMs != null && mtime === priorMtimeMs) || mtime < runStartedMs - 2000)
    return { status: "stale", text: null };
  try {
    return { status: "ok", text: String((deps.readLog ?? defaultReadLog)(logFile)) };
  } catch {
    return { status: "unreadable", text: null };
  }
}
const defaultMtime = (f) => {
  try {
    return statSync(f).mtimeMs;
  } catch {
    return null;
  }
};

/** Lock check -> batch run -> verdict. `deps` injects lock/spawn/log/stat/clock for tests. */
export function runBatchCompile({
  unity,
  projectPath,
  logFile,
  expectArtifact = null,
  timeoutMs = timeLimits().totalMs,
  deps = {},
}) {
  const lock = detectProjectLock(projectPath, deps.lock ?? {});
  if (lock.blocked)
    return { status: "blocked", reason: `blocked: ${lock.reason}`, lock, projectPath, errors: [] };
  const now = deps.now ?? Date.now;
  const spawn = deps.spawn ?? spawnSync;
  // Delete any prior log so only this run can supply the evidence; if it cannot be deleted, remember
  // its mtime so an unchanged file is read as stale rather than as this run's output.
  let priorMtimeMs = null;
  try {
    (deps.removeLog ?? defaultRemoveLog)(logFile);
  } catch {
    priorMtimeMs = (deps.logMtime ?? defaultMtime)(logFile);
  }
  const runStartedMs = now();
  const args = [
    "-batchmode",
    "-quit",
    "-nographics",
    "-projectPath",
    projectPath,
    "-logFile",
    logFile,
  ];
  const res = spawn(unity, args, { stdio: "ignore", windowsHide: true, timeout: timeoutMs });
  const spawnError = res?.error ? String(res.error.message ?? res.error) : null;
  const log = readRunLog(logFile, { runStartedMs, priorMtimeMs, deps });
  const artifact = expectArtifact
    ? { path: expectArtifact, mtimeMs: (deps.mtime ?? defaultMtime)(expectArtifact) }
    : null;
  const verdict = evaluateRun({
    log: log.text,
    logStatus: log.status,
    exitCode: res?.status ?? null,
    runStartedMs,
    artifact,
    spawnError,
  });
  // A time limit says nothing about the project. Compile errors that are already in the log do.
  if (res?.error?.code === "ETIMEDOUT" && !verdict.errors.length) {
    verdict.status = "unverifiable";
    verdict.reason = `not finished: Unity reached the limit of ${spell(timeoutMs)} (${LIMIT_HINT})`;
  }
  if (verdict.status === "blocked") verdict.reason = `blocked: ${verdict.reason}`;
  return { ...verdict, projectPath, logFile, runStartedAt: new Date(runStartedMs).toISOString() };
}

function parseArgs(argv) {
  const get = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    project: get("project"),
    unity: get("unity") ?? process.env.UNITY_EDITOR,
    log: get("log"),
    expectArtifact: get("expect-artifact"),
    timeoutMs: get("timeout-ms") ? Number(get("timeout-ms")) : undefined,
    root: get("root"),
    record: !argv.includes("--no-record"),
  };
}

function main(argv) {
  loadEnvOrExit(repoRootFrom(import.meta.url)); // UNITY_EDITOR may live in .env (a Keys row)
  const a = parseArgs(argv);
  if (!a.project || !a.unity) {
    console.error(
      "usage: unity-batch-compile.mjs --project <dir> [--unity <Unity binary> | env UNITY_EDITOR] [--log <file>] [--expect-artifact <apk>] [--timeout-ms N] [--root <dir>] [--no-record]",
    );
    process.exit(EXIT.unverifiable);
    return;
  }
  const projectPath = path.resolve(a.project);
  let logFile = a.log ? path.resolve(a.log) : null;
  if (!logFile) {
    const dir = projectTempFile("unity-batch");
    mkdirSync(dir, { recursive: true });
    logFile = path.join(dir, `compile-${process.pid}-${Date.now()}.log`);
  }
  const warning = unityMismatchWarning({ project: projectPath, unity: a.unity });
  if (warning) console.error(`[unity-batch-compile] ${warning}`);
  const result = runBatchCompile({
    unity: a.unity,
    projectPath,
    logFile,
    expectArtifact: a.expectArtifact ? path.resolve(a.expectArtifact) : null,
    ...(a.timeoutMs ? { timeoutMs: a.timeoutMs } : {}),
  });
  if (a.record) {
    const w = writeBatchCompileRecord(result, { root: a.root ?? repoRootFrom(import.meta.url) });
    if (!w.ok) console.error(`[unity-batch-compile] WARNING: result not recorded: ${w.error}`);
  }
  for (const e of result.errors ?? [])
    console.error(`  ${e.file ?? "?"}(${e.line},${e.col}): ${e.code} ${e.message}`);
  console.error(`[unity-batch-compile] ${result.status.toUpperCase()}: ${result.reason}`);
  console.log(JSON.stringify(result));
  process.exit(EXIT_FOR[result.status] ?? EXIT.fail);
}

if (isEntrypoint(import.meta.url)) main(process.argv.slice(2));
